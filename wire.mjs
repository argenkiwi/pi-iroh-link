// What both ends of the link speak over iroh streams. Plain JavaScript, since the connector runs from node_modules,
// where Node strips no types. One stream per HTTP request: a frame (4-byte length, JSON) for the head, then raw bytes
// until the stream's end; the answer the same way back. An upgraded request's raw bytes are the socket's, both ways.

import { once } from "node:events";

/** The protocol of a paired device's connection. */
export const LINK_ALPN = Buffer.from("pi-iroh-link/1");

/** The protocol of a device pairing with a one-time code. */
export const PAIR_ALPN = Buffer.from("pi-iroh-link/pair/1");

/** Why the host closed a connection: sent as its close reason. */
export const NOT_PAIRED = "pi-iroh-link: not paired";

/** The largest frame: above Node's own limit on a request's headers. */
const FRAME_MAX = 64 * 1024;

const READ_BYTES = 256 * 1024;

/**
 * @typedef {import("@number0/iroh").SendStream} SendStream
 * @typedef {import("@number0/iroh").RecvStream} RecvStream
 * @typedef {{ method: string, path: string, port: number, headers: [string, string][], upgrade: boolean }} RequestHead
 * @typedef {{ status: number, headers: [string, string][] }} ResponseHead
 */

/**
 * Sends `value` as one frame.
 * @param {SendStream} send
 * @param {unknown} value
 */
export async function writeFrame(send, value) {
	const body = Buffer.from(JSON.stringify(value));
	if (body.length > FRAME_MAX) throw new Error("pi-iroh-link: frame too large");
	const frame = Buffer.allocUnsafe(4 + body.length);
	frame.writeUInt32BE(body.length);
	body.copy(frame, 4);
	await send.writeAll(frame);
}

/**
 * The next frame's value, unchecked: the caller validates what it reads.
 * @param {RecvStream} recv
 * @returns {Promise<unknown>}
 */
export async function readFrame(recv) {
	const length = Buffer.from(await recv.readExact(4)).readUInt32BE();
	if (length > FRAME_MAX) throw new Error("pi-iroh-link: frame too large");
	return JSON.parse(Buffer.from(await recv.readExact(length)).toString("utf8"));
}

/**
 * Sends everything `readable` gives, then ends the stream. A failure resets it, so the other end never takes a cut
 * body for a whole one.
 * @param {import("node:stream").Readable} readable
 * @param {SendStream} send
 */
export async function pumpOut(readable, send) {
	try {
		for await (const chunk of readable) await send.writeAll(chunk);
		await send.finish();
	} catch (error) {
		readable.destroy();
		await send.reset(1n).catch(() => {});
		throw error;
	}
}

/**
 * Writes the stream to `writable` until its end, no faster than `writable` takes it; at most `limit` bytes.
 * @param {RecvStream} recv
 * @param {import("node:stream").Writable} writable
 * @param {number} [limit]
 */
export async function pumpIn(recv, writable, limit = Number.POSITIVE_INFINITY) {
	const gone = new AbortController();
	const close = () => gone.abort();
	writable.once("close", close);
	try {
		let left = limit;
		for (;;) {
			const chunk = await recv.read(READ_BYTES);
			if (chunk.length === 0) break;
			left -= chunk.length;
			if (left < 0) throw new Error("pi-iroh-link: body longer than its content-length");
			if (writable.destroyed) throw new Error("pi-iroh-link: the reader left");
			if (!writable.write(chunk)) await once(writable, "drain", { signal: gone.signal });
		}
		writable.end();
	} catch (error) {
		writable.destroy();
		await recv.stop(1n).catch(() => {});
		throw error;
	} finally {
		writable.off("close", close);
	}
}

/**
 * A raw header list (name, value, name, value…) as pairs.
 * @param {readonly string[]} raw
 * @returns {[string, string][]}
 */
export function headerPairs(raw) {
	/** @type {[string, string][]} */
	const pairs = [];
	for (let at = 0; at + 1 < raw.length; at += 2) pairs.push([raw[at] ?? "", raw[at + 1] ?? ""]);
	return pairs;
}

/**
 * Which relays an endpoint uses: n0's public ones, or `PI_IROH_RELAYS`: `off`, or relay URLs separated by commas.
 * @param {typeof import("@number0/iroh")} iroh
 * @param {string | undefined} [setting]
 */
export function relayMode(iroh, setting = process.env.PI_IROH_RELAYS) {
	if (setting === undefined || setting === "") return iroh.RelayMode.defaultMode();
	if (setting === "off") return iroh.RelayMode.disabled();
	return iroh.RelayMode.customFromUrls(setting.split(",").map((url) => url.trim()));
}
