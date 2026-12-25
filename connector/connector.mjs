// The other device's side: a loopback HTTP server whose every request travels to the Pi over iroh. It answers only
// requests naming its own address, so a website can't reach the Pi through it by pointing a name at 127.0.0.1.

import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import iroh from "@number0/iroh";
import {
	headerPairs,
	LINK_ALPN,
	NOT_PAIRED,
	PAIR_ALPN,
	pumpIn,
	pumpOut,
	readFrame,
	relayMode,
	writeFrame,
} from "../wire.mjs";

/** The Pi's sign-in page for this link. */
export const SIGN_IN = "/_pi-roam/sign-in/leandro.iroh-link/";

const SIGNED_OUT = "/__pi-iroh/signed-out";
/** The service worker showing notifications (`push-sw.js`), registered by the link's Settings part. */
const PUSH_WORKER = "/__pi-iroh/push-sw.js";
const CONNECT_MS = 20_000;
const RETRY_MAX_MS = 30_000;

/**
 * @typedef {{ secretKey: string, host: string, name: string, port: number }} State
 *   This device's key (hex), the Pi's last known address (an endpoint ticket), its name, and the local port.
 * @typedef {import("@number0/iroh").Connection} Connection
 */

/**
 * @param {Uint8Array} secretKey
 */
async function bind(secretKey) {
	const builder = iroh.Endpoint.builder();
	builder.applyN0();
	builder.secretKey(secretKey);
	builder.relayMode(relayMode(iroh));
	return builder.bind();
}

/**
 * `work`, failed after `ms`.
 * @template T
 * @param {number} ms
 * @param {Promise<T>} work
 * @returns {Promise<T>}
 */
async function within(ms, work) {
	const stop = new AbortController();
	const late = sleep(ms, undefined, { signal: stop.signal }).then(() => {
		throw new Error("The Pi did not answer in time.");
	});
	late.catch(() => {});
	try {
		return await Promise.race([work, late]);
	} finally {
		stop.abort();
	}
}

/**
 * Pairs this device with the Pi that made `code`, as `name`; answers what to keep.
 * @param {string} code
 * @param {{ name: string, port: number, secretKey?: string }} options
 * @returns {Promise<State>}
 */
export async function pair(code, { name, port, secretKey }) {
	const dot = code.lastIndexOf(".");
	const ticket = code.slice(0, dot);
	let addr;
	try {
		addr = iroh.EndpointTicket.fromString(ticket).endpointAddr();
	} catch {
		throw new Error("That is not a pairing code. Copy the whole command from Pi's Iroh link settings.");
	}
	const key = secretKey === undefined ? iroh.SecretKey.generate().toBytes() : Buffer.from(secretKey, "hex");
	const endpoint = await bind(key);
	try {
		const connection = await within(CONNECT_MS, endpoint.connect(addr, PAIR_ALPN));
		const { send, recv } = await connection.openBi();
		await writeFrame(send, { secret: code.slice(dot + 1), name });
		await send.finish();
		const answer = /** @type {{ paired?: unknown, name?: unknown }} */ (await within(CONNECT_MS, readFrame(recv)));
		connection.close(0n, Buffer.from("done"));
		if (answer.paired !== true)
			throw new Error("The Pi refused the code: it was used, or has expired. Make a new one.");
		return { secretKey: Buffer.from(key).toString("hex"), host: ticket, name: String(answer.name ?? "Pi"), port };
	} finally {
		await endpoint.close();
	}
}

/** The connector: `start` listens and connects, `close` ends both; `ended` settles when the Pi unpaired this device. */
export class Connector {
	/** @type {State} */
	#state;
	/** @type {(line: string) => void} */
	#log;
	/** @type {import("@number0/iroh").Endpoint | undefined} */
	#endpoint;
	/** @type {Promise<Connection> | undefined} */
	#connection;
	/** @type {import("node:http").Server | undefined} */
	#server;
	#port = 0;
	/** @type {number} */
	#connectMs;
	#closed = false;
	#stop = new AbortController();
	#unpaired = false;
	/** @type {(reason: string) => void} */
	#end = () => {};
	/** @type {Promise<string>} */
	ended = new Promise((resolve) => {
		this.#end = resolve;
	});

	/**
	 * @param {State} state
	 * @param {(line: string) => void} [log]
	 * @param {number} [connectMs] How long one attempt to reach the Pi may take: what a page waits before it is told.
	 */
	constructor(state, log = () => {}, connectMs = 10_000) {
		this.#state = state;
		this.#connectMs = connectMs;
		this.#log = log;
	}

	/** Listens on the kept port (0: a free one) and starts connecting; answers the address to open. */
	async start() {
		const server = createServer((request, response) => {
			this.#request(request, response).catch((error) => {
				if (response.headersSent) return response.destroy();
				answer(response, 502, `This device can't reach ${this.#state.name} now: ${messageOf(error)}`);
			});
		});
		server.on("upgrade", (request, socket, early) => {
			socket.on("error", () => socket.destroy());
			this.#upgrade(request, socket, early).catch(() => socket.destroy());
		});
		// Long answers and quiet sockets are normal here.
		server.requestTimeout = 0;
		server.listen(this.#state.port, "127.0.0.1");
		await once(server, "listening");
		this.#server = server;
		this.#port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
		this.#endpoint = await bind(Buffer.from(this.#state.secretKey, "hex"));
		void this.#stayConnected();
		return `http://127.0.0.1:${this.#port}${SIGN_IN}`;
	}

	async close() {
		this.#closed = true;
		this.#stop.abort();
		this.#server?.close();
		this.#server?.closeAllConnections();
		await this.#endpoint?.close();
	}

	/** The connection to the Pi, made when there is none; every request at once shares one attempt. */
	#connected() {
		if (this.#unpaired) return Promise.reject(new Error("The Pi removed this device."));
		if (this.#connection !== undefined) return this.#connection;
		const endpoint = this.#endpoint;
		if (endpoint === undefined) return Promise.reject(new Error("Still starting."));
		const addr = iroh.EndpointTicket.fromString(this.#state.host).endpointAddr();
		const made = within(this.#connectMs, endpoint.connect(addr, LINK_ALPN));
		this.#connection = made;
		const forget = () => {
			if (this.#connection === made) this.#connection = undefined;
		};
		made
			.then((connection) =>
				connection.closed().then((reason) => {
					if (reason.includes(NOT_PAIRED)) {
						this.#unpaired = true;
						this.#end("The Pi no longer knows this device. Pair it again.");
					}
				}),
			)
			.then(forget, forget);
		return made;
	}

	/** Connects, and again whenever the connection ends (sleep, another network, the Pi restarting). */
	async #stayConnected() {
		let wait = 500;
		while (!this.#closed && !this.#unpaired) {
			try {
				const connection = await this.#connected();
				this.#log(`Connected to ${this.#state.name}.`);
				const since = Date.now();
				await connection.closed();
				if (Date.now() - since > RETRY_MAX_MS) wait = 500;
				if (!this.#closed && !this.#unpaired) this.#log("Connection lost, reconnecting…");
			} catch (error) {
				if (!this.#closed) this.#log(`Not connected: ${messageOf(error)}`);
			}
			if (this.#closed) return;
			await sleep(wait, undefined, { signal: this.#stop.signal }).catch(() => {});
			wait = Math.min(wait * 2, RETRY_MAX_MS);
		}
	}

	/**
	 * Opens a stream for `request` and sends its head.
	 * @param {import("node:http").IncomingMessage} request
	 * @param {boolean} upgrade
	 */
	async #ask(request, upgrade) {
		const connection = await this.#connected();
		const { send, recv } = await connection.openBi();
		await writeFrame(send, {
			method: request.method ?? "GET",
			path: request.url ?? "/",
			port: this.#port,
			headers: headerPairs(request.rawHeaders),
			upgrade,
		});
		return { send, recv };
	}

	/** @param {import("node:http").IncomingMessage} request */
	#isOurs(request) {
		return request.headers.host === `127.0.0.1:${this.#port}`;
	}

	/**
	 * @param {import("node:http").IncomingMessage} request
	 * @param {import("node:http").ServerResponse} response
	 */
	async #request(request, response) {
		if (!this.#isOurs(request))
			return answer(response, 421, `Open http://127.0.0.1:${this.#port}${SIGN_IN} instead.`);
		if (request.url === SIGNED_OUT)
			return answer(response, 200, `Signed out. To sign in again, open http://127.0.0.1:${this.#port}${SIGN_IN}`);
		if (request.url === PUSH_WORKER) {
			const script = await readFile(new URL("push-sw.js", import.meta.url));
			response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
			return void response.end(script);
		}
		const { send, recv } = await this.#ask(request, false);
		const sending = pumpOut(request, send);
		// The Pi may answer before it read the whole body; what matters is its answer.
		sending.catch(() => {});
		// The browser left before the answer: the Pi's side hears of it.
		const left = () => void recv.stop(1n).catch(() => {});
		response.once("close", left);
		const head = headOf(await readFrame(recv));
		response.writeHead(head.status, head.headers.flat());
		response.flushHeaders();
		await pumpIn(recv, response);
	}

	/**
	 * @param {import("node:http").IncomingMessage} request
	 * @param {import("node:stream").Duplex} socket
	 * @param {Buffer} early
	 */
	async #upgrade(request, socket, early) {
		if (!this.#isOurs(request))
			return void socket.end("HTTP/1.1 421 Misdirected Request\r\nconnection: close\r\n\r\n");
		const { send, recv } = await this.#ask(request, true);
		const head = headOf(await readFrame(recv));
		if (head.status !== 101) {
			await recv.stop(1n).catch(() => {});
			return void socket.end(`HTTP/1.1 ${head.status} Refused\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
		}
		const lines = head.headers.map(([name, value]) => `${name}: ${value}\r\n`).join("");
		socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines}\r\n`);
		socket.unshift(early);
		await Promise.all([pumpOut(socket, send), pumpIn(recv, socket)]);
	}
}

/**
 * @param {unknown} value
 * @returns {import("../wire.mjs").ResponseHead}
 */
function headOf(value) {
	return /** @type {import("../wire.mjs").ResponseHead} */ (value);
}

/** @param {unknown} error */
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * @param {import("node:http").ServerResponse} response
 * @param {number} status
 * @param {string} text
 */
function answer(response, status, text) {
	response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
	response.end(`${text}\n`);
}
