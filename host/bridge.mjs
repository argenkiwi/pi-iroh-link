// A paired device's connection on the host: each stream is one request, replayed on Pi's loopback port with the link's
// marks (`marks.mjs`). Heads are checked here: they come from another machine.

import { request } from "node:http";
import { headerPairs, pumpIn, pumpOut, readFrame, writeFrame } from "../wire.mjs";
import { LINK_PAGE_PORT, markedHeaders } from "./marks.mjs";

/**
 * @typedef {import("../wire.mjs").RequestHead} RequestHead
 * @typedef {{ readonly secret: string, readonly port: () => Promise<number | undefined> }} Pi
 *   `secret`: the relay's mark; `port`: Pi's own, once it listens.
 */

/** How long a stream may take to say what it asks. */
const HEAD_MS = 10_000;

/**
 * Response headers that concern one hop alone; cookies too (the page signs in with a token).
 * @type {ReadonlySet<string>}
 */
const NOT_ANSWERED = new Set([
	"connection",
	"keep-alive",
	"proxy-connection",
	"transfer-encoding",
	"trailer",
	"set-cookie",
]);

/**
 * Serves `device`'s requests on `connection` until it closes.
 * @param {import("@number0/iroh").Connection} connection
 * @param {string} device
 * @param {Pi} pi
 */
export async function serveDevice(connection, device, pi) {
	for (;;) {
		const stream = await connection.acceptBi().catch(() => undefined);
		if (stream === undefined) return;
		// One request's failure is its own: the stream is reset, the device's others go on.
		void serveRequest(stream, device, pi).catch(async () => {
			await stream.send.reset(1n).catch(() => {});
			await stream.recv.stop(1n).catch(() => {});
		});
	}
}

/**
 * The head `value` is, or a refusal.
 * @param {unknown} value
 * @returns {RequestHead}
 */
function headOf(value) {
	const head = /** @type {Partial<RequestHead> | null} */ (value);
	const good =
		typeof head === "object" &&
		head !== null &&
		typeof head.method === "string" &&
		/^[A-Z]{1,16}$/.test(head.method) &&
		typeof head.path === "string" &&
		head.path.startsWith("/") &&
		head.path.length <= 16_384 &&
		Number.isInteger(head.port) &&
		Number(head.port) >= LINK_PAGE_PORT &&
		Number(head.port) <= 65_535 &&
		typeof head.upgrade === "boolean" &&
		Array.isArray(head.headers) &&
		head.headers.length <= 256 &&
		head.headers.every(
			(pair) => Array.isArray(pair) && pair.length === 2 && pair.every((each) => typeof each === "string"),
		);
	if (!good) throw new Error("iroh-link: bad request head");
	return /** @type {RequestHead} */ (head);
}

/**
 * @param {import("@number0/iroh").BiStream} stream
 * @param {string} device
 * @param {Pi} pi
 */
async function serveRequest({ send, recv }, device, pi) {
	const head = headOf(await within(HEAD_MS, readFrame(recv)));
	const port = await pi.port();
	if (port === undefined) throw new Error("iroh-link: Pi is not listening yet");
	const length = bodyLength(head.headers);
	const upstream = request({
		host: "127.0.0.1",
		port,
		method: head.method,
		path: head.path,
		headers: markedHeaders(
			pi.secret,
			head.headers,
			{ device, port: head.port, upgrade: head.upgrade },
			`127.0.0.1:${port}`,
		),
		setHost: false,
		// A connection per request: bytes past a body can never be read as another, unmarked request.
		agent: false,
	});
	/** @type {Promise<void>} */
	const answered = new Promise((resolve, reject) => {
		upstream.on("error", reject);
		upstream.on("close", () => resolve());
		upstream.on("response", (response) => {
			writeFrame(send, answerHead(response))
				.then(() => pumpOut(response, send))
				.then(resolve, reject);
		});
		upstream.on("upgrade", (response, socket, early) => {
			socket.on("error", () => socket.destroy());
			socket.unshift(early);
			writeFrame(send, answerHead(response))
				.then(() => Promise.all([pumpOut(socket, send), pumpIn(recv, socket)]))
				.then(() => resolve(), reject);
		});
	});
	// The device stopped reading (a tab closed during a long answer): Pi's side ends too.
	void send.stopped().then(
		() => upstream.destroy(),
		() => upstream.destroy(),
	);
	try {
		if (head.upgrade || length === 0) upstream.end();
		// A failed body fails the request itself, through `upstream`'s error.
		else pumpIn(recv, upstream, length).catch((error) => upstream.destroy(error));
		await answered;
	} finally {
		upstream.destroy();
	}
}

/**
 * How many body bytes `headers` announce: 0 for none, no limit for a chunked one.
 * @param {readonly (readonly [string, string])[]} headers
 */
function bodyLength(headers) {
	const named = headers.filter(([name]) => name.toLowerCase() === "content-length");
	const chunked = headers.some(([name]) => name.toLowerCase() === "transfer-encoding");
	if (named.length === 0) return chunked ? Number.POSITIVE_INFINITY : 0;
	const value = named[0]?.[1] ?? "";
	if (chunked || named.length > 1 || !/^\d{1,15}$/.test(value)) throw new Error("iroh-link: ambiguous body length");
	return Number(value);
}

/** @param {import("node:http").IncomingMessage} response */
function answerHead(response) {
	const headers = headerPairs(response.rawHeaders).filter(
		([name]) => response.statusCode === 101 || !NOT_ANSWERED.has(name.toLowerCase()),
	);
	return { status: response.statusCode ?? 502, headers };
}

/**
 * `work`, failed after `ms`.
 * @template T
 * @param {number} ms
 * @param {Promise<T>} work
 * @returns {Promise<T>}
 */
export async function within(ms, work) {
	/** @type {NodeJS.Timeout | undefined} */
	let timer;
	/** @type {Promise<never>} */
	const late = new Promise((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error("iroh-link: timed out")), ms);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}
