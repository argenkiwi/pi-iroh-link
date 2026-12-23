// A paired device's connection on the host: each stream is one request, replayed on Pi's loopback port with the link's
// marks (`relay.ts`). Heads are checked here: they come from another machine.

import { type IncomingMessage, request } from "node:http";
import { arr, bool, checkValue, int, obj, type Static, str } from "@earendil-works/pi-roam/v1";
import type { BiStream, Connection } from "@number0/iroh";
import type { LinkRelay } from "./relay.ts";
import { headerPairs, pumpIn, pumpOut, readFrame, writeFrame } from "./wire.mjs";

const RequestHead = obj({
	method: str({ pattern: "^[A-Z]{1,16}$" }),
	path: str({ pattern: "^/", max: 16_384 }),
	port: int({ min: 1, max: 65_535 }),
	headers: arr(arr(str(), { min: 2, max: 2 }), { max: 256 }),
	upgrade: bool(),
});

/** How long a stream may take to say what it asks. */
const HEAD_MS = 10_000;

/** Response headers that concern one hop alone; cookies too (the page signs in with a token). */
const NOT_ANSWERED: ReadonlySet<string> = new Set([
	"connection",
	"keep-alive",
	"proxy-connection",
	"transfer-encoding",
	"trailer",
	"set-cookie",
]);

/** Serves `device`'s requests on `connection` until it closes. `port`: Pi's own, once it listens. */
export async function serveDevice(
	connection: Connection,
	device: string,
	relay: LinkRelay,
	port: () => number | undefined,
): Promise<void> {
	for (;;) {
		const stream = await connection.acceptBi().catch(() => undefined);
		if (stream === undefined) return;
		// One request's failure is its own: the stream is reset, the device's others go on.
		void serveRequest(stream, device, relay, port()).catch(async () => {
			await stream.send.reset(1n).catch(() => {});
			await stream.recv.stop(1n).catch(() => {});
		});
	}
}

/** The head `value` is, or a refusal. */
function headOf(value: unknown): Static<typeof RequestHead> {
	const reason = checkValue(RequestHead, value);
	if (reason !== undefined) throw new Error(`iroh-link: bad request head: ${reason}`);
	return value as Static<typeof RequestHead>;
}

async function serveRequest(
	{ send, recv }: BiStream,
	device: string,
	relay: LinkRelay,
	port: number | undefined,
): Promise<void> {
	const head = headOf(await within(HEAD_MS, readFrame(recv)));
	if (port === undefined) throw new Error("iroh-link: Pi is not listening yet");
	const sent = head.headers.map(([name = "", value = ""]) => [name, value] as const);
	const length = bodyLength(sent);
	const upstream = request({
		host: "127.0.0.1",
		port,
		method: head.method,
		path: head.path,
		headers: relay.headers(sent, { device, port: head.port, upgrade: head.upgrade }, `127.0.0.1:${port}`),
		setHost: false,
		// A connection per request: bytes past a body can never be read as another, unmarked request.
		agent: false,
	});
	const answered = new Promise<void>((resolve, reject) => {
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

/** How many body bytes `headers` announce: 0 for none, no limit for a chunked one. */
function bodyLength(headers: readonly (readonly [string, string])[]): number {
	const named = headers.filter(([name]) => name.toLowerCase() === "content-length");
	const chunked = headers.some(([name]) => name.toLowerCase() === "transfer-encoding");
	if (named.length === 0) return chunked ? Number.POSITIVE_INFINITY : 0;
	const [, value = ""] = named[0]!;
	if (chunked || named.length > 1 || !/^\d{1,15}$/.test(value)) throw new Error("iroh-link: ambiguous body length");
	return Number(value);
}

function answerHead(response: IncomingMessage) {
	const headers = headerPairs(response.rawHeaders).filter(
		([name]) => response.statusCode === 101 || !NOT_ANSWERED.has(name.toLowerCase()),
	);
	return { status: response.statusCode ?? 502, headers };
}

/** `work`, failed after `ms`. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error("iroh-link: timed out")), ms);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}
