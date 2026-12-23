// The link itself (`Link`, server code of this plugin only): the switch, the paired devices, and the iroh endpoint
// that runs while the switch is on. A device pairs with a one-time code; from then on its key is what lets it in.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
	arr,
	bool,
	type Context,
	checkValue,
	contribute,
	EpochMs,
	type FacetHost,
	int,
	invalid,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	reportError,
	str,
	ThingId,
	union,
	until,
} from "@earendil-works/pi-roam/v1";
import { Http, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { RelayedIdentities, SignInFlow, SignInProviders } from "@earendil-works/pi-roam/v1/server/sign-in";
import iroh, { type Connection, type Endpoint, type Incoming, type WatchHandle } from "@number0/iroh";
import { serveDevice, within } from "./bridge.ts";
import { DEVICES_MAX, Device, DeviceId, LinkStatus, PairingCode } from "./contract.ts";
import { messages } from "./messages.ts";
import { irohLinkPlugin } from "./plugin.ts";
import { DEVICE_PROVIDER, DeviceSignIn, LinkRelay } from "./relay.ts";
import { LINK_ALPN, NOT_PAIRED, PAIR_ALPN, readFrame, relayMode, writeFrame } from "./wire.mjs";

/**
 * The switch, the endpoint key's token in Secrets and the thing it is bound to (`null`: none yet), the UDP port it first
 * had (0: none yet; kept, so an address a device knows, or a router forwards, holds across restarts), the devices.
 */
const Stored = irohLinkPlugin.document("link", {
	schema: obj({
		on: bool(),
		key: union([obj({ thing: ThingId, token: str() }), nul()]),
		port: int({ min: 0, max: 65_535 }),
		devices: arr(obj({ id: DeviceId, name: str(), pairedAt: EpochMs }), { max: DEVICES_MAX }),
	}),
	version: 1,
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ on: false, key: null, port: 0, devices: [] }),
});

/** The link: what its thing shows and changes. It checks no caller; the thing does (`server.ts`). */
export const Link = irohLinkPlugin.local("link-state", {
	version: 1,
	params: {},
	members: {
		on: bool(),
		status: LinkStatus,
		devices: arr(Device),
		/** Turns the link on or off; the endpoint's key is kept for `thing`. */
		setOn: method(obj({ on: bool(), thing: ThingId })),
		pair: method(obj({}), PairingCode),
		remove: method(obj({ device: DeviceId })),
	},
});

/** What a pairing device sends. */
const PairRequest = obj({ secret: str({ max: 100 }), name: str({ min: 1, max: 100 }) });

const PAIRING_MS = 10 * 60_000;

/** Wrong codes one pairing code survives. */
const PAIRING_TRIES = 5;

/** How long a new connection may take to finish its handshake or its pairing. */
const HANDSHAKE_MS = 15_000;

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;

/** A pairing code waiting for its device. */
type Pairing = { readonly secret: Buffer; readonly expiresAt: number; tries: number };

/** Serves `Link` on `host` and keeps it for the plugin's life. */
export function serveLink(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Link, (_params, self) => {
		const stored = self.document(Stored);
		const runtime = self.registry(ServerRuntime);
		const secrets = self.get(Secrets, {});
		const signInFlow = self.get(SignInFlow, {});
		const status = self.writable<LinkStatus>({ state: "off" });
		const connected = self.writable<readonly string[]>([]);
		const open = new Map<string, Set<Connection>>();
		let endpoint: Endpoint | undefined;
		let pairing: Pairing | undefined;

		const isPaired = (device: string) => stored.value.devices.some(({ id }) => id === device);
		const relay = new LinkRelay(isPaired);
		self.contribute(Http, { relays: [relay.relay] });
		self.contribute(RelayedIdentities, relay.identities);
		self.contribute(SignInProviders, DeviceSignIn);
		const port = () => runtime.value.listening()?.port;

		/** Serves a paired device's connection until it closes; closes any other's. */
		const link = async (connection: Connection) => {
			const device = connection.remoteId().toString();
			// Checked and recorded in one step, so a removal either refuses the connection or finds and closes it.
			if (!isPaired(device)) return connection.close(1n, Buffer.from(NOT_PAIRED));
			const theirs = open.get(device) ?? new Set();
			open.set(device, theirs.add(connection));
			connected.set([...open.keys()]);
			try {
				await serveDevice(connection, device, relay, port);
			} finally {
				theirs.delete(connection);
				if (theirs.size === 0 && open.get(device) === theirs) open.delete(device);
				connected.set([...open.keys()]);
			}
		};

		/** Pairs the device on `connection` when it sends the current code, which is then used up. */
		const pairWith = async (connection: Connection, ctx: Context) => {
			const { send, recv } = await connection.acceptBi();
			const asked = await readFrame(recv);
			const reason = checkValue(PairRequest, asked);
			const { secret, name } = reason === undefined ? (asked as { secret: string; name: string }) : NO_REQUEST;
			if (!taken(secret)) {
				await writeFrame(send, { paired: false });
				return send.finish();
			}
			const id = connection.remoteId().toString();
			await stored.change((draft) => {
				const others = draft.devices.filter((each) => each.id !== id);
				if (others.length >= DEVICES_MAX) throw new Error("iroh-link: too many paired devices");
				draft.devices = [...others, { id, name: oneLine(name), pairedAt: Date.now() as EpochMs }];
			}, ctx);
			await writeFrame(send, { paired: true, name: runtime.value.machine.hostname });
			await send.finish();
		};

		/** Whether `secret` is the current pairing code's: right, it is used up; wrong too often or too late, ended. */
		const taken = (secret: string): boolean => {
			const now = pairing;
			if (now === undefined) return false;
			if (Date.now() >= now.expiresAt || ++now.tries > PAIRING_TRIES) {
				pairing = undefined;
				return false;
			}
			const presented = Buffer.from(secret, "base64url");
			if (presented.length !== now.secret.length || !timingSafeEqual(presented, now.secret)) return false;
			pairing = undefined;
			return true;
		};

		const admit = async (incoming: Incoming, ctx: Context) => {
			const connection = await within(
				HANDSHAKE_MS,
				incoming.accept().then((accepting) => accepting.connect()),
			);
			if (!Buffer.from(connection.alpn()).equals(PAIR_ALPN)) return link(connection);
			try {
				await within(HANDSHAKE_MS, pairWith(connection, ctx));
				// The device closes once it read the answer.
				await within(HANDSHAKE_MS, connection.closed());
			} finally {
				connection.close(0n, Buffer.from("done"));
			}
		};

		/** The endpoint's secret key, kept in Secrets: the Pi's address stays the same across restarts. */
		const secretKey = async (ctx: Context): Promise<Uint8Array> => {
			const { key } = stored.value;
			if (key === null) throw new Error("iroh-link: no key kept");
			return withSecret(secrets, key, (bytes) => Uint8Array.from(bytes), ctx);
		};

		/** Runs one endpoint until `signal` aborts; throws when it can't start or stops by itself. */
		const runEndpoint = async (signal: AbortSignal, ctx: Context) => {
			const running = await bindEndpoint(await secretKey(ctx), stored.value.port);
			const stop = () => void running.close().catch(() => {});
			signal.addEventListener("abort", stop, { once: true });
			let watch: WatchHandle | undefined;
			try {
				if (signal.aborted) return;
				const bound = Number(
					running
						.boundSockets()
						.find((each) => !each.startsWith("["))
						?.split(":")
						.at(-1) ?? 0,
				);
				// The first port stays the one to come back to.
				if (stored.value.port === 0)
					await stored.change((draft) => {
						draft.port = bound;
					}, ctx);
				endpoint = running;
				// The watcher only says when to look: its callback's arguments are not what its types say, and an error thrown
				// in it would end Pi's whole server.
				const show = () => {
					if (endpoint !== running || running.isClosed()) return;
					try {
						const online = running.homeRelayStatus().some(({ isConnected }) => isConnected);
						const state = online ? "online" : "local";
						if (status.value.state !== state) status.set({ state });
					} catch (error) {
						reportError("iroh-link: the relay's status", error, ctx);
					}
				};
				show();
				watch = running.watchHomeRelay(show);
				for (;;) {
					const incoming = await running.acceptNext();
					if (incoming === null) break;
					// A stranger's failed handshake is no news: anyone may try.
					void admit(incoming, ctx).catch(() => {});
				}
				if (!signal.aborted) throw new Error("iroh-link: the endpoint closed");
			} finally {
				signal.removeEventListener("abort", stop);
				endpoint = undefined;
				pairing = undefined;
				await watch?.stop().catch(() => {});
				await running.close().catch(() => {});
			}
		};

		/** Keeps an endpoint running until `signal` aborts, trying again after a failure. */
		const keep = async (signal: AbortSignal, ctx: Context) => {
			for (let wait = RETRY_MIN_MS; !signal.aborted; wait = Math.min(wait * 2, RETRY_MAX_MS)) {
				status.set({ state: "starting" });
				try {
					await runEndpoint(signal, ctx);
				} catch (error) {
					if (signal.aborted) return;
					reportError("iroh-link: the endpoint", error, ctx);
					status.set({ state: "failed", detail: error instanceof Error ? error.message : String(error) });
					await sleep(wait, undefined, { signal }).catch(() => {});
				}
			}
		};

		const on = self.derive([stored], ([now]) => now.on);
		self.onLive(async (ctx) => {
			for (;;) {
				const now = on.value;
				const stop = new AbortController();
				const running = now ? keep(stop.signal, ctx) : Promise.resolve();
				try {
					await until(on, (next) => next !== now, ctx);
				} catch {
					// The object ended.
					return;
				} finally {
					stop.abort();
					await running;
					if (!ctx.abortSignal?.aborted) status.set({ state: "off" });
				}
			}
		});

		return {
			on,
			status: self.derive([status], ([now]) => now),
			devices: self.derive([stored, connected], ([{ devices }, now]) =>
				devices.map((device) => ({ ...device, connected: now.includes(device.id) })),
			),
			setOn: async ({ on: next, thing }, ctx) => {
				let made: { thing: ThingId; token: string } | undefined;
				if (next && stored.value.key === null) {
					const key = Uint8Array.from(iroh.SecretKey.generate().toBytes());
					made = { thing, token: await secrets.put({ thing, value: key }, ctx) };
					key.fill(0);
				}
				await stored.change((draft) => {
					draft.on = next;
					// Two owners turning it on at once: the first key stays.
					if (made !== undefined && draft.key === null) draft.key = made;
				}, ctx);
				return null;
			},
			pair: async (_args, _ctx) => {
				if (endpoint === undefined)
					throw invalid("args", "iroh-link: turned off", { message: messages.message("turnOnFirst") });
				if (stored.value.devices.length >= DEVICES_MAX)
					throw invalid("args", "iroh-link: too many devices", { message: messages.message("tooMany") });
				const secret = randomBytes(16);
				const expiresAt = Date.now() + PAIRING_MS;
				pairing = { secret, expiresAt, tries: 0 };
				const ticket = iroh.EndpointTicket.fromAddr(endpoint.addr()).toString();
				return { code: `${ticket}.${secret.toString("base64url")}`, expiresAt: expiresAt as EpochMs };
			},
			remove: async ({ device }, ctx) => {
				await stored.change((draft) => {
					draft.devices = draft.devices.filter(({ id }) => id !== device);
				}, ctx);
				for (const connection of open.get(device) ?? []) connection.close(1n, Buffer.from(NOT_PAIRED));
				await signInFlow.revokeIdentity({ provider: DEVICE_PROVIDER, subject: device }, ctx);
				return null;
			},
		};
	});
	contribute(host, irohLinkPlugin.id("holder"), (self) => {
		self.get(Link, {});
	});
}

/**
 * An endpoint with secret key `key` (cleared after) on UDP port `port`, or on another while that one is taken: iroh's
 * Node objects hold a closed endpoint's port until they are garbage-collected, so turning the link off and on may move
 * it until Pi restarts. Devices find it again through a relay.
 */
async function bindEndpoint(key: Uint8Array, port: number): Promise<Endpoint> {
	const bind = (at: number) => {
		const builder = iroh.Endpoint.builder();
		builder.applyN0();
		builder.secretKey(key);
		builder.alpns([LINK_ALPN, PAIR_ALPN]);
		builder.relayMode(relayMode(iroh));
		if (at !== 0) builder.bindAddr(`0.0.0.0:${at}`);
		return builder.bind();
	};
	try {
		return await bind(port).catch((error) => {
			if (port === 0) throw error;
			return bind(0);
		});
	} finally {
		key.fill(0);
	}
}

/** What a malformed pairing request counts as: a wrong code. */
const NO_REQUEST = { secret: "", name: "" } as const;

/** `name` without control characters, so a device can't draw outside its row. */
function oneLine(name: string): string {
	return name.replace(/\p{Cc}|\p{Cf}/gu, " ").trim() || "?";
}
