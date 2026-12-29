// The link itself (`Link`, server code of this plugin only): the switch, the paired devices, and the iroh process
// (`process.ts`) that runs while the switch is on. A device pairs with a one-time code; from then on its key is what lets it in.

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
	forbidden,
	int,
	invalid,
	method,
	nul,
	obj,
	PersonId,
	type PiRoamPrincipal,
	reportError,
	str,
	ThingId,
	union,
	until,
} from "@earendil-works/pi-roam/v1";
import { Http, PersonsRemoved, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { RelayedIdentities, SignInFlow, SignInProviders } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	DEVICES_MAX,
	Device,
	DeviceId,
	LinkStatus,
	PairingCode,
	PERSON_DEVICES_MAX,
	PersonDevice,
	PhonePage,
} from "./contract.ts";
import { linkPage } from "./host/marks.mjs";
import type { Start } from "./host/peer.mjs";
import { messages } from "./messages.ts";
import { MyDevices } from "./own.ts";
import { irohLinkPlugin } from "./plugin.ts";
import { type IrohProcess, NoNode, startIroh } from "./process.ts";
import { DEVICE_SIGN_INS, identityOf, LinkRelay } from "./relay.ts";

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

/**
 * Whether people may pair devices of their own, and those. Apart from the owner's: a version of this plugin that knows
 * no people takes every device it finds in `Stored` for the owner's.
 */
const StoredPeople = irohLinkPlugin.document("people", {
	schema: obj({
		on: bool(),
		devices: arr(obj({ id: DeviceId, name: str(), pairedAt: EpochMs, person: PersonId }), { max: DEVICES_MAX }),
	}),
	version: 1,
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ on: false, devices: [] }),
});

/** Whose a device is or becomes: a person's, or the owner's (`null`). */
const Whose = union([PersonId, nul()]);

/** The link: what its thing shows and changes. It checks no caller; the thing does (`server.ts`). */
export const Link = irohLinkPlugin.local("link-state", {
	version: 1,
	params: {},
	members: {
		on: bool(),
		status: LinkStatus,
		/** The owner's. */
		devices: arr(Device),
		people: bool(),
		peopleDevices: arr(PersonDevice),
		phonePage: PhonePage,
		/** Turns the link on or off; the endpoint's key is kept for `thing`. */
		setOn: method(obj({ on: bool(), thing: ThingId })),
		setPeople: method(obj({ on: bool() })),
		/** A code pairing a device for `person`. */
		pair: method(obj({ person: Whose }), PairingCode),
		remove: method(obj({ device: DeviceId })),
		/** Unpairs every device of people removed from the Pi. */
		forgetPersons: method(obj({ persons: arr(PersonId) })),
	},
});

/** What a pairing device sends. */
const PairRequest = obj({ secret: str({ max: 100 }), name: str({ min: 1, max: 100 }) });

const PAIRING_MS = 10 * 60_000;

/** Wrong codes one pairing code survives. */
const PAIRING_TRIES = 5;

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;

/** A pairing code waiting for its device. */
type Pairing = { readonly secret: Buffer; readonly expiresAt: number; tries: number };

/** Serves `Link` on `host` and keeps it for the plugin's life. */
export function serveLink(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Link, (_params, self) => {
		const stored = self.document(Stored);
		const people = self.document(StoredPeople);
		const runtime = self.registry(ServerRuntime);
		const secrets = self.get(Secrets, {});
		const signInFlow = self.get(SignInFlow, {});
		const status = self.writable<LinkStatus>({ state: "off" });
		/** The devices connected now, once per connection. */
		const connected = self.writable<readonly string[]>([]);
		let running: IrohProcess | undefined;
		/** The codes waiting, one for each person at most (`null`: the owner). */
		const pairings = new Map<PersonId | null, Pairing>();

		/** Whose device `device` is, when it may come in now (`null`: the owner's). */
		const personOf = (device: string): PersonId | null | undefined => {
			if (stored.value.devices.some(({ id }) => id === device)) return null;
			return people.value.on ? people.value.devices.find(({ id }) => id === device)?.person : undefined;
		};
		const relay = new LinkRelay(personOf);
		self.contribute(Http, { relays: [relay.relay] });
		self.contribute(RelayedIdentities, relay.identities);
		const port = () => runtime.value.listening()?.port;

		/** Pairs `device` when it sent the current code, which is then used up; what to answer it. */
		const pairDevice = async (device: string, asked: unknown, ctx: Context) => {
			const reason = checkValue(PairRequest, asked);
			const { secret, name } = reason === undefined ? (asked as { secret: string; name: string }) : NO_REQUEST;
			const person = taken(secret);
			if (person === undefined || (person !== null && !people.value.on)) return { paired: false };
			// Its place as someone else's goes first: between the two it is no one's.
			await unpair(({ id, person: whose }) => id === device && whose !== person, ctx);
			const paired = { id: device, name: oneLine(name), pairedAt: Date.now() as EpochMs };
			if (person === null) {
				await stored.change((draft) => {
					const others = draft.devices.filter((each) => each.id !== device);
					if (others.length >= DEVICES_MAX) throw new Error("iroh-link: too many paired devices");
					draft.devices = [...others, paired];
				}, ctx);
			} else {
				const { provider, subject } = identityOf(device, person);
				await signInFlow.identify({ provider, subject, person }, ctx);
				await people.change((draft) => {
					const others = draft.devices.filter((each) => each.id !== device);
					if (tooMany(others, person)) throw new Error("iroh-link: too many paired devices");
					draft.devices = [...others, { ...paired, person }];
				}, ctx);
			}
			return { paired: true, name: runtime.value.machine.hostname };
		};

		/** Whose pairing code `secret` is: right, it is used up; wrong too often or too late, a code ends. */
		const taken = (secret: string): PersonId | null | undefined => {
			const presented = Buffer.from(secret, "base64url");
			for (const [person, now] of pairings) {
				const late = Date.now() >= now.expiresAt;
				if (!late && presented.length === now.secret.length && timingSafeEqual(presented, now.secret)) {
					pairings.delete(person);
					return person;
				}
				// No telling whose code a wrong one was meant for: it counts against each.
				if (late || ++now.tries >= PAIRING_TRIES) pairings.delete(person);
			}
			return undefined;
		};

		/** Closes the connections of `device`; its process gone, so are they. */
		const drop = async (device: string) => void (await running?.call("drop", device).catch(() => {}));

		/** Unpairs each device `which` takes: its connections close and its sign-ins end. */
		const unpair = async (which: (device: { id: string; person: PersonId | null }) => boolean, ctx: Context) => {
			const owned = stored.value.devices.map(({ id }) => ({ id, person: null }));
			const gone = [...owned, ...people.value.devices].filter(which);
			if (gone.length === 0) return;
			const goes = (id: string, person: PersonId | null) =>
				gone.some((each) => each.id === id && each.person === person);
			if (gone.some(({ person }) => person === null))
				await stored.change((draft) => {
					draft.devices = draft.devices.filter(({ id }) => !goes(id, null));
				}, ctx);
			if (gone.some(({ person }) => person !== null))
				await people.change((draft) => {
					draft.devices = draft.devices.filter(({ id, person }) => !goes(id, person));
				}, ctx);
			for (const { id, person } of gone) {
				await drop(id);
				const { provider, subject } = identityOf(id, person);
				await signInFlow.revokeIdentity({ provider, subject }, ctx);
			}
		};

		/** The endpoint's secret key, kept in Secrets: the Pi's address stays the same across restarts. */
		const secretKey = async (ctx: Context): Promise<string> => {
			const { key } = stored.value;
			if (key === null) throw new Error("iroh-link: no key kept");
			return withSecret(secrets, key, (bytes) => Buffer.from(bytes).toString("hex"), ctx);
		};

		/** Runs one iroh process until `signal` aborts; throws when it can't start or ends by itself. */
		const runIroh = async (signal: AbortSignal, ctx: Context) => {
			let online = false;
			let started = false;
			const show = () => {
				const state = online ? "online" : "local";
				if (started && !signal.aborted && status.value.state !== state) status.set({ state });
			};
			const iroh = await startIroh({
				port,
				status: (now: boolean) => {
					online = now;
					show();
				},
				// Checked and counted in one step: a removal later tells the process to drop the device.
				admit: (device: string) => {
					if (personOf(device) === undefined) return false;
					connected.set([...connected.value, device]);
					return true;
				},
				gone: (device: string) => {
					const at = connected.value.indexOf(device);
					if (at >= 0) connected.set(connected.value.toSpliced(at, 1));
				},
				pair: ({ device, asked }: { device: string; asked: unknown }) => pairDevice(device, asked, ctx),
			});
			const stop = () => void iroh.end();
			signal.addEventListener("abort", stop, { once: true });
			try {
				if (signal.aborted) return;
				const start: Start = { key: await secretKey(ctx), port: stored.value.port, secret: relay.secret };
				const bound = (await iroh.call("start", start)) as number;
				// The first port stays the one to come back to.
				if (stored.value.port === 0)
					await stored.change((draft) => {
						draft.port = bound;
					}, ctx);
				running = iroh;
				started = true;
				show();
				await iroh.ended;
				if (!signal.aborted) throw new Error("iroh-link: the iroh process ended");
			} finally {
				signal.removeEventListener("abort", stop);
				running = undefined;
				pairings.clear();
				await iroh.end();
				if (connected.value.length > 0 && !ctx.abortSignal?.aborted) connected.set([]);
			}
		};

		/** Keeps an iroh process running until `signal` aborts, trying again after a failure. */
		const keep = async (signal: AbortSignal, ctx: Context) => {
			for (let wait = RETRY_MIN_MS; !signal.aborted; wait = Math.min(wait * 2, RETRY_MAX_MS)) {
				status.set({ state: "starting" });
				try {
					await runIroh(signal, ctx);
				} catch (error) {
					if (signal.aborted) return;
					reportError("iroh-link: the iroh process", error, ctx);
					const why = error instanceof Error ? error.message : String(error);
					status.set({ state: "failed", detail: error instanceof NoNode ? NO_NODE : why });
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
			people: self.derive([people], ([now]) => now.on),
			peopleDevices: self.derive([people, connected], ([{ devices }, now]) =>
				devices.map((device) => ({ ...device, connected: now.includes(device.id) })),
			),
			phonePage: self.derive([stored], () => phonePage()),
			setOn: async ({ on: next, thing }, ctx) => {
				let made: { thing: ThingId; token: string } | undefined;
				if (next && stored.value.key === null) {
					// Any 32 random bytes are an iroh (ed25519) secret key.
					const key = Uint8Array.from(randomBytes(32));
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
			setPeople: async ({ on: next }, ctx) => {
				await people.change((draft) => {
					draft.on = next;
				}, ctx);
				if (next) return null;
				for (const person of pairings.keys()) if (person !== null) pairings.delete(person);
				for (const { id } of people.value.devices) await drop(id);
				return null;
			},
			pair: async ({ person }, _ctx) => {
				if (person !== null && !people.value.on)
					throw forbidden("iroh-link: people's devices are off", { message: messages.message("peopleOff") });
				if (running === undefined)
					throw invalid("args", "iroh-link: turned off", { message: messages.message("turnOnFirst") });
				if (person === null ? stored.value.devices.length >= DEVICES_MAX : tooMany(people.value.devices, person))
					throw invalid("args", "iroh-link: too many devices", {
						message: messages.message(person === null ? "tooMany" : "tooManyOwn"),
					});
				const ticket = await running.call("ticket");
				const secret = randomBytes(16);
				const expiresAt = Date.now() + PAIRING_MS;
				pairings.set(person, { secret, expiresAt, tries: 0 });
				return { code: `${ticket}.${secret.toString("base64url")}`, expiresAt: expiresAt as EpochMs };
			},
			remove: async ({ device }, ctx) => {
				await unpair(({ id }) => id === device, ctx);
				return null;
			},
			forgetPersons: async ({ persons }, ctx) => {
				for (const person of persons) pairings.delete(person);
				await unpair(({ person }) => person !== null && persons.includes(person), ctx);
				return null;
			},
		};
	});
	host.serve(MyDevices, (_params, principal, self) => {
		if (principal.kind !== "person") throw forbidden("iroh-link: `MyDevices` is a person's own");
		const { person } = principal;
		const link = self.get(Link, {});
		return {
			open: self.derive(
				[link.people, link.status],
				([on, { state }]) => on && (state === "local" || state === "online"),
			),
			devices: self.derive([link.peopleDevices], ([all]) =>
				all.filter((device) => device.person === person).map(({ person: _, ...device }) => device),
			),
			phonePage: link.phonePage,
			pair: (_args, ctx) => link.pair({ person }, ctx),
			remove: async ({ device }, ctx) => {
				if (!link.peopleDevices.value.some((each) => each.id === device && each.person === person)) return null;
				return link.remove({ device }, ctx);
			},
		};
	});
	// An object gives a registry one value.
	for (const provider of DEVICE_SIGN_INS)
		contribute(host, `${provider.name}-sign-in`, (self) => self.contribute(SignInProviders, provider));
	contribute(host, irohLinkPlugin.id("holder"), (self) => {
		const link = self.get(Link, {});
		self.contribute(PersonsRemoved, async (persons, ctx) => {
			await link.forgetPersons({ persons: [...persons] }, ctx);
		});
	});
}

/** Whether `person` can pair no other device beside `devices`, everyone's but the owner's. */
function tooMany(devices: readonly { readonly person: PersonId }[], person: PersonId): boolean {
	const own = devices.filter((device) => device.person === person).length;
	return devices.length >= DEVICES_MAX || own >= PERSON_DEVICES_MAX;
}

/** The link page's address up to the pairing code (`PhonePage`); a browser reaches the Pi through a relay alone. */
function phonePage(): string | null {
	const page = linkPage();
	const relays = process.env.PI_IROH_RELAYS ?? "";
	if (page === undefined || relays === "off") return null;
	return `${page}/#${relays === "" ? "" : `relays=${encodeURIComponent(relays)}&`}pair=`;
}

/** What the thing says when no Node here can run iroh. */
const NO_NODE = "install Node 26 on this machine, or set PI_IROH_NODE to its path";

/** What a malformed pairing request counts as: a wrong code. */
const NO_REQUEST = { secret: "", name: "" } as const;

/** `name` without control characters, so a device can't draw outside its row. */
function oneLine(name: string): string {
	return name.replace(/\p{Cc}|\p{Cf}/gu, " ").trim() || "?";
}
