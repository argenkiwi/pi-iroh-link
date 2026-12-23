// The link's iroh process, started by the plugin (`process.ts`): it carries the traffic and decides nothing. Who may
// connect or pair is asked of the plugin in Pi's server each time. A process of its own because the desktop app's Node
// loads no native module but its own, and because ending it is what frees iroh's UDP port at once.

import { LINK_ALPN, NOT_PAIRED, PAIR_ALPN, readFrame, relayMode, writeFrame } from "../wire.mjs";
import { serveDevice, within } from "./bridge.mjs";
import { peer } from "./peer.mjs";

/**
 * @typedef {typeof import("@number0/iroh")} Iroh
 * @typedef {import("@number0/iroh").Connection} Connection
 * @typedef {import("@number0/iroh").Endpoint} Endpoint
 */

/** How long a new connection may take to finish its handshake or its pairing. */
const HANDSHAKE_MS = 15_000;

/** How long ending may take: devices are told in that time. */
const CLOSE_MS = 1_500;

/** @type {Iroh | undefined} */
let iroh;
/** @type {Endpoint | undefined} */
let endpoint;
/** Kept here: iroh's objects stop once no one refers to them. @type {Set<unknown>} */
const kept = new Set();
/** @type {Map<string, Set<Connection>>} */
const open = new Map();

const plugin = peer(process, {
	/** Loads iroh: fails where this Node can't. */
	load: async () => {
		iroh = (await import("@number0/iroh")).default;
	},
	/** Starts the endpoint; its UDP port. @param {import("./peer.mjs").Start} start */
	start: async ({ key, port, secret }) => {
		if (iroh === undefined) throw new Error("iroh-link: iroh is not loaded");
		const running = await bind(iroh, Buffer.from(key, "hex"), port);
		endpoint = running;
		watch(running);
		void accept(running, secret).finally(() => process.exit(1));
		const own = running.boundSockets().find((each) => !each.startsWith("["));
		return Number(own?.split(":").at(-1) ?? 0);
	},
	/** The endpoint's address now, for a pairing code. */
	ticket: () => {
		if (iroh === undefined || endpoint === undefined) throw new Error("iroh-link: no endpoint");
		return iroh.EndpointTicket.fromAddr(endpoint.addr()).toString();
	},
	/** Closes every connection of a device no longer paired. @param {string} device */
	drop: (device) => {
		for (const connection of open.get(device) ?? []) connection.close(1n, Buffer.from(NOT_PAIRED));
	},
});

// The plugin let go, or Pi's server is gone, however it ended.
process.on("disconnect", async () => {
	await within(CLOSE_MS, endpoint?.close() ?? Promise.resolve()).catch(() => {});
	process.exit(0);
});
// A Ctrl+C in Pi's terminal reaches this process too: Pi ends it in its own time.
process.on("SIGINT", () => {});

/**
 * An endpoint with secret key `key` on UDP port `port`, or on another while that one is taken.
 * @param {Iroh} iroh
 * @param {Uint8Array} key
 * @param {number} port
 * @returns {Promise<Endpoint>}
 */
async function bind(iroh, key, port) {
	const at = (/** @type {number} */ wanted) => {
		const builder = iroh.Endpoint.builder();
		builder.applyN0();
		builder.secretKey(Uint8Array.from(key));
		builder.alpns([LINK_ALPN, PAIR_ALPN]);
		builder.relayMode(relayMode(iroh));
		if (wanted !== 0) builder.bindAddr(`0.0.0.0:${wanted}`);
		return builder.bind();
	};
	return at(port).catch((error) => {
		if (port === 0) throw error;
		return at(0);
	});
}

/**
 * Tells the plugin whether a relay is connected, now and at each change. The watcher only says when to look: its
 * callback's arguments are not what its types say, and an error thrown in it would end the process.
 * @param {Endpoint} running
 */
function watch(running) {
	const show = () => {
		try {
			if (running.isClosed()) return;
			const online = running.homeRelayStatus().some(({ isConnected }) => isConnected);
			void plugin("status", online).catch(() => {});
		} catch {}
	};
	show();
	kept.add(running.watchHomeRelay(show));
}

/** @param {Endpoint} running @param {string} secret */
async function accept(running, secret) {
	/** @type {number | undefined} */
	let known;
	const pi = {
		secret,
		port: async () => {
			known ??= await plugin("port");
			return known;
		},
	};
	for (;;) {
		const incoming = await running.acceptNext();
		if (incoming === null) return;
		// A stranger's failed handshake is no news: anyone may try.
		void admit(incoming, pi).catch(() => {});
	}
}

/** @param {import("@number0/iroh").Incoming} incoming @param {import("./bridge.mjs").Pi} pi */
async function admit(incoming, pi) {
	const connection = await within(
		HANDSHAKE_MS,
		incoming.accept().then((accepting) => accepting.connect()),
	);
	if (!Buffer.from(connection.alpn()).equals(PAIR_ALPN)) return link(connection, pi);
	try {
		await within(HANDSHAKE_MS, pairWith(connection));
		// The device closes once it read the answer.
		await within(HANDSHAKE_MS, connection.closed());
	} finally {
		connection.close(0n, Buffer.from("done"));
	}
}

/**
 * Serves a paired device's connection until it closes; closes any other's.
 * @param {Connection} connection
 * @param {import("./bridge.mjs").Pi} pi
 */
async function link(connection, pi) {
	const device = connection.remoteId().toString();
	// Recorded before it is asked about, so a removal at any moment either refuses it or finds and closes it.
	const theirs = open.get(device) ?? new Set();
	open.set(device, theirs.add(connection));
	try {
		if (!(await plugin("admit", device))) return connection.close(1n, Buffer.from(NOT_PAIRED));
		try {
			await serveDevice(connection, device, pi);
		} finally {
			void plugin("gone", device).catch(() => {});
		}
	} finally {
		theirs.delete(connection);
		if (theirs.size === 0 && open.get(device) === theirs) open.delete(device);
	}
}

/** Passes a device's pairing request to the plugin, and its answer back. @param {Connection} connection */
async function pairWith(connection) {
	const { send, recv } = await connection.acceptBi();
	const asked = await readFrame(recv);
	await writeFrame(send, await plugin("pair", { device: connection.remoteId().toString(), asked }));
	await send.finish();
}
