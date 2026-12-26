// The bridge between two real iroh endpoints (no relays) and a stand-in for Pi: bodies whole both ways, a slow reader
// holding the sender back, a reader that leaves, upgraded sockets, and heads and marks a device can't forge.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { after, before, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import iroh, { type Connection, type Endpoint } from "@number0/iroh";
import { Connector } from "../connector/connector.mjs";
import { serveDevice } from "../host/bridge.mjs";
import { LINK_ALPN, readFrame, writeFrame } from "../wire.mjs";

process.env.PI_IROH_RELAYS = "off";
const BIG = randomBytes(12 * 1024 * 1024);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

let pi: Server;
let host: Endpoint;
let connector: Connector;
let base: string;
let port: number;
let requests = 0;
let endlessSent = 0;
let endlessClosed = false;
let direct: Connection;
const accepted: Connection[] = [];
/** Kept: an endpoint no one refers to is collected, and closes. */
let device: Endpoint;

before(async () => {
	pi = createServer(async (request, response) => {
		requests++;
		if (request.url === "/big") return void response.end(BIG);
		if (request.url === "/headers")
			return void response.setHeader("set-cookie", "a=b").end(JSON.stringify(request.headers));
		if (request.url === "/endless") {
			response.on("close", () => {
				endlessClosed = true;
			});
			const more = () => {
				do endlessSent += 65_536;
				while (!response.destroyed && response.write(BIG.subarray(0, 65_536)));
			};
			response.on("drain", more);
			more();
			return;
		}
		const parts: Buffer[] = [];
		for await (const part of request) parts.push(part as Buffer);
		response.end(sha(Buffer.concat(parts)));
	});
	pi.on("upgrade", (_request, socket) => {
		socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\nhello");
		socket.pipe(socket);
	});
	pi.listen(0, "127.0.0.1");
	await once(pi, "listening");
	const piPort = (pi.address() as AddressInfo).port;
	const bind = async () => {
		const builder = iroh.Endpoint.builder();
		builder.applyMinimal();
		builder.relayMode(iroh.RelayMode.disabled());
		builder.alpns([LINK_ALPN]);
		return builder.bind();
	};
	host = await bind();
	const served = { secret: randomBytes(32).toString("hex"), port: async () => piPort };
	void (async () => {
		for (let next = await host.acceptNext(); next !== null; next = await host.acceptNext()) {
			const connection = await (await next.accept()).connect();
			accepted.push(connection);
			void serveDevice(connection, connection.remoteId().toString(), served);
		}
	})();
	const ticket = iroh.EndpointTicket.fromAddr(host.addr()).toString();
	const secretKey = Buffer.from(iroh.SecretKey.generate().toBytes()).toString("hex");
	connector = new Connector({ secretKey, host: ticket, name: "test", port: 0 });
	base = new URL(await connector.start()).origin;
	port = Number(new URL(base).port);
	device = await bind();
	direct = await device.connect(host.addr(), LINK_ALPN);
});

after(async () => {
	await connector?.close();
	await Promise.all([device?.close(), host?.close()]);
	pi?.closeAllConnections();
	pi?.close();
});

it("carries large bodies whole, both ways and at once", async () => {
	const [down, up] = await Promise.all([
		fetch(`${base}/big`).then((answer) => answer.arrayBuffer()),
		fetch(`${base}/upload`, { method: "POST", body: BIG }).then((answer) => answer.text()),
	]);
	assert.equal(sha(new Uint8Array(down)), sha(BIG));
	assert.equal(up, sha(BIG));
});

it("holds the sender back for a slow reader, and ends it when the reader leaves", async () => {
	const asked = httpRequest(`${base}/endless`);
	asked.end();
	const [answer] = await once(asked, "response");
	answer.pause();
	await sleep(1_500);
	const held = endlessSent;
	await sleep(1_000);
	assert.ok(endlessSent - held < 1024 * 1024, `still sending to a paused reader: ${endlessSent - held}`);
	answer.destroy();
	for (let i = 0; i < 50 && !endlessClosed; i++) await sleep(100);
	assert.ok(endlessClosed, "Pi's side ended");
});

it("passes an upgraded socket's bytes both ways, those sent with the answer too", async () => {
	const socket = connect(port, "127.0.0.1");
	socket.write(`GET /ws HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n`);
	let seen = "";
	socket.on("data", (chunk) => {
		seen += chunk;
	});
	while (!seen.endsWith("hello")) await once(socket, "data");
	assert.match(seen, /^HTTP\/1\.1 101 /);
	seen = "";
	socket.write("ping");
	while (seen !== "ping") await once(socket, "data");
	socket.destroy();
});

it("drops marks, forwarded headers and cookies a device sends, and Pi's cookies", async () => {
	const forged = {
		cookie: "a=b",
		forwarded: "host=evil",
		"x-forwarded-host": "evil",
		"X-Forwarded-For": "1.2.3.4",
		"x-pi-iroh-link-secret": "forged",
		"x-pi-iroh-link-device": "forged",
		"x-kept": "yes",
	};
	const answer = await fetch(`${base}/headers`, { headers: forged });
	const got = (await answer.json()) as IncomingHttpHeaders;
	assert.equal(got.cookie, undefined);
	assert.equal(got.forwarded, undefined);
	assert.equal(got["x-forwarded-for"], undefined);
	assert.equal(got["x-forwarded-host"], `127.0.0.1:${port}`);
	assert.equal(got["x-pi-iroh-link-origin"], base);
	assert.match(String(got["x-pi-iroh-link-device"]), /^[0-9a-f]{64}$/);
	assert.match(String(got["x-pi-iroh-link-secret"]), /^[0-9a-f]{64}$/);
	assert.equal(got["x-kept"], "yes");
	assert.equal(answer.headers.get("set-cookie"), null);
});

it("comes back by itself after the connection drops", async () => {
	const own = device.id().toString();
	accepted.find((each) => each.remoteId().toString() !== own)?.close(9n, Buffer.from("dropped"));
	await sleep(1_500);
	assert.equal((await fetch(`${base}/headers`)).status, 200);
	assert.equal(accepted.length, 3, "the connector's, the hand-driven one's, and the new one");
});

it("refuses a request naming another host (a name pointed at 127.0.0.1)", async () => {
	const asked = httpRequest({ host: "127.0.0.1", port, path: "/headers", headers: { host: `evil.example:${port}` } });
	asked.end();
	const [answer] = await once(asked, "response");
	answer.resume();
	assert.equal(answer.statusCode, 421);
});

/** What a device speaking the protocol by hand gets for `head` and `body`: the answer's status, or `refused`. */
async function raw(head: unknown, body = ""): Promise<number | "refused"> {
	const { send, recv } = await direct.openBi();
	await writeFrame(send, head);
	if (body !== "") await send.writeAll(Buffer.from(body)).catch(() => {});
	await send.finish().catch(() => {});
	return readFrame(recv).then(
		(answer) => (answer as { status: number }).status,
		() => "refused",
	);
}

it("never lets bytes past a body become a request of their own", async () => {
	const head = { method: "POST", path: "/upload", port: 1234, upgrade: false };
	const second = "GET /headers HTTP/1.1\r\nhost: 127.0.0.1\r\n\r\n";
	const seen = requests;
	assert.equal(await raw({ ...head, headers: [["content-length", "3"]] }, `abc${second}`), "refused");
	await sleep(200);
	assert.ok(requests - seen <= 1, "at most the one request reached Pi");
	const both = [
		["content-length", "3"],
		["transfer-encoding", "chunked"],
	];
	assert.equal(await raw({ ...head, headers: both }, "abc"), "refused");
	const twice = [
		["content-length", "3"],
		["Content-Length", "50"],
	];
	assert.equal(await raw({ ...head, headers: twice }, "abc"), "refused");
	assert.equal(await raw({ ...head, headers: [["content-length", "3"]] }, "abc"), 200);
});

it("takes the link page's requests as that page's own, and none while it is off", async () => {
	const head = { method: "GET", path: "/headers", port: 0, headers: [["x-forwarded-host", "evil"]], upgrade: false };
	process.env.PI_IROH_PAGE = "off";
	try {
		assert.equal(await raw(head), "refused");
		process.env.PI_IROH_PAGE = "https://link.example/";
		const { send, recv } = await direct.openBi();
		await writeFrame(send, head);
		await send.finish();
		assert.equal(((await readFrame(recv)) as { status: number }).status, 200);
		const got = JSON.parse(Buffer.from(await recv.readToEnd(65_536)).toString()) as IncomingHttpHeaders;
		assert.equal(got["x-pi-iroh-link-origin"], "https://link.example");
		assert.equal(got["x-forwarded-host"], "link.example");
	} finally {
		delete process.env.PI_IROH_PAGE;
	}
});

it("refuses heads that are no request", async () => {
	const good = { method: "GET", path: "/headers", port: 1234, headers: [], upgrade: false };
	assert.equal(await raw(good), 200);
	for (const bad of [
		null,
		{ ...good, path: "http://evil/" },
		{ ...good, port: "1 evil" },
		{ ...good, headers: [["x", "a\r\nb: c"]] },
		{ ...good, method: "GET / HTTP/1.1\r\n" },
	])
		assert.equal(await raw(bad), "refused", JSON.stringify(bad));
});
