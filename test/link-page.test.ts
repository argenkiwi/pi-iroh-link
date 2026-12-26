// The link page's scripts (`web-client/site`) on stand-ins for the browser: the WebSockets `shim.js` speaks over a raw
// stream, the frames it stands in for, and what the service worker answers itself, keeps, and asks the Pi.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createContext, runInContext } from "node:vm";
import { ARRIVAL } from "../arrival.ts";

const HERE = "https://link.example";
const script = (name: string) => readFile(new URL(`../web-client/site/${name}`, import.meta.url), "utf8");
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A frame as a server sends it: unmasked. */
function served(opcode: number, body: Uint8Array | string, last = true): Buffer {
	const bytes = Buffer.from(body as string);
	const head = Buffer.alloc(bytes.length > 125 ? 4 : 2);
	head[0] = (last ? 128 : 0) | opcode;
	head[1] = bytes.length > 125 ? 126 : bytes.length;
	if (bytes.length > 125) head.writeUInt16BE(bytes.length, 2);
	return Buffer.concat([head, bytes]);
}

/** What a client's one masked frame holds. */
function sent(frame: Uint8Array): { opcode: number; body: Buffer } {
	const bytes = Buffer.from(frame);
	assert.ok((bytes[1] ?? 0) & 128, "masked");
	const short = (bytes[1] ?? 0) & 127;
	const at = short === 126 ? 4 : short === 127 ? 10 : 2;
	const length = short === 126 ? bytes.readUInt16BE(2) : short === 127 ? Number(bytes.readBigUInt64BE(2)) : short;
	const body = bytes.subarray(at + 4).map((byte, i) => byte ^ (bytes[at + (i & 3)] ?? 0));
	assert.equal(body.length, length);
	return { opcode: (bytes[0] ?? 0) & 15, body: Buffer.from(body) };
}

/** Pi's page with `shim.js` run in it, and the Pi's end of its one socket. */
async function page(status = 101) {
	const waiting: ((chunk: Uint8Array | undefined) => void)[] = [];
	const queued: (Uint8Array | undefined)[] = [];
	const written: Uint8Array[] = [];
	const asked: { path: string; headers: [string, string][] }[] = [];
	let ended = false;
	const push = (chunk: Uint8Array | undefined) => {
		const take = waiting.shift();
		if (take === undefined) queued.push(chunk);
		else take(chunk);
	};
	const stream = {
		read: () =>
			queued.length > 0
				? Promise.resolve(queued.shift())
				: new Promise<Uint8Array | undefined>((resolve) => waiting.push(resolve)),
		write: async (bytes: Uint8Array) => void written.push(bytes),
		end: () => {
			ended = true;
			push(undefined);
		},
	};
	class Element {
		attributes = new Map<string, string>();
		getAttribute(name: string) {
			return this.attributes.get(name) ?? null;
		}
		setAttribute(name: string, value: string) {
			this.attributes.set(name, value);
		}
	}
	class HTMLIFrameElement extends Element {
		posted: { piIrohLinkPage: string }[] = [];
		contentWindow = { postMessage: (message: { piIrohLinkPage: string }) => this.posted.push(message) };
	}
	const loads: ((event: unknown) => void)[] = [];
	const window: Record<string, unknown> = {
		WebSocket: class Native {},
		piIrohLink: {
			upgrade: async (path: string, headers: [string, string][]) => {
				asked.push({ path, headers });
				return { head: { status, headers: [["Sec-WebSocket-Protocol", "chord"]] }, stream };
			},
		},
		location: new URL(`${HERE}/w/1`),
		document: { addEventListener: (_type: string, heard: (event: unknown) => void) => loads.push(heard) },
		addEventListener: () => {},
		navigator: { userAgent: "test" },
		fetch: async () => new Response(null, { status: 500 }),
		Element,
		HTMLIFrameElement,
	};
	for (const name of [
		...["EventTarget", "Event", "MessageEvent", "CloseEvent", "DOMException", "Blob", "URL", "TextEncoder"],
		...["TextDecoder", "crypto", "btoa", "setTimeout", "Uint8Array", "ArrayBuffer", "DataView"],
	])
		window[name] = (globalThis as Record<string, unknown>)[name];
	window.window = window;
	window.top = window;
	runInContext(await script("__link/shim.js"), createContext(window));
	return { window, push, written, asked, loads, HTMLIFrameElement, hasEnded: () => ended };
}

/** A socket opened in `on`, with what it heard. */
function socket(on: Awaited<ReturnType<typeof page>>) {
	const made = new (on.window.WebSocket as typeof WebSocket)(`wss://link.example/chord?x=1`, ["chord", "token.t"]);
	made.binaryType = "arraybuffer";
	const heard: unknown[] = [];
	made.onopen = () => heard.push("open");
	made.onerror = () => heard.push("error");
	made.onmessage = ({ data }) => heard.push(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer));
	made.onclose = ({ code, reason, wasClean }) => heard.push({ code, reason, wasClean });
	return { made, heard };
}

it("opens a WebSocket over the link and carries messages, whole, split and in pieces", async () => {
	const on = await page();
	const { made, heard } = socket(on);
	await tick();
	assert.equal(made.protocol, "chord");
	assert.equal(on.asked[0]?.path, "/chord?x=1");
	const headers = new Map(on.asked[0]?.headers);
	assert.equal(headers.get("origin"), HERE);
	assert.equal(headers.get("sec-websocket-protocol"), "chord, token.t");
	// One byte at a time, then a message in two frames with a ping between them.
	for (const byte of served(1, "slow")) on.push(Uint8Array.of(byte));
	const long = Buffer.alloc(40_000, 7);
	on.push(Buffer.concat([served(2, long.subarray(0, 100), false), served(9, "hey"), served(0, long.subarray(100))]));
	await tick();
	assert.deepEqual(heard, ["open", "slow", long]);
	assert.deepEqual(sent(on.written[0] as Uint8Array), { opcode: 10, body: Buffer.from("hey") });

	made.send("text");
	made.send(new Blob(["blob"]));
	made.send(long);
	made.send(Buffer.alloc(70_000, 1));
	await tick();
	assert.deepEqual(
		on.written.slice(1).map((frame) => [sent(frame).opcode, sent(frame).body.length]),
		[
			[1, 4],
			[2, 4],
			[2, 40_000],
			[2, 70_000],
		],
	);
	assert.equal(made.bufferedAmount, 0);
});

it("closes a WebSocket cleanly from either end, and says when it was cut or refused", async () => {
	const theirs = await page();
	const one = socket(theirs);
	await tick();
	theirs.push(served(8, Buffer.concat([Buffer.from([0x0f, 0xa1]), Buffer.from("bye")])));
	await tick();
	assert.deepEqual(one.heard.at(-1), { code: 4001, reason: "bye", wasClean: true });
	assert.equal(sent(theirs.written[0] as Uint8Array).opcode, 8, "answered");
	assert.ok(theirs.hasEnded());

	const ours = await page();
	const two = socket(ours);
	await tick();
	two.made.close(4000, "done");
	await tick();
	const close = sent(ours.written[0] as Uint8Array);
	assert.equal(close.body.readUInt16BE(0), 4000);
	ours.push(served(8, close.body));
	await tick();
	assert.deepEqual(two.heard.at(-1), { code: 4000, reason: "done", wasClean: true });

	const cut = await page();
	const three = socket(cut);
	await tick();
	cut.push(served(1, "half").subarray(0, 3));
	cut.push(undefined);
	await tick();
	assert.deepEqual(three.heard, ["open", "error", { code: 1006, reason: "", wasClean: false }]);

	const refused = socket(await page(401));
	await tick();
	assert.deepEqual(refused.heard, ["error", { code: 1006, reason: "", wasClean: false }]);
});

it("stands in for sandboxed frames, writing the page's policy ahead of all it holds", async () => {
	const on = await page();
	const make = (sandbox: string | undefined, src: string) => {
		const frame = new on.HTMLIFrameElement();
		if (sandbox !== undefined) frame.setAttribute("sandbox", sandbox);
		frame.setAttribute("src", src);
		return frame;
	};
	assert.equal(make(undefined, "/file.pdf").getAttribute("src"), "/file.pdf");
	assert.equal(make("allow-same-origin", "/x").getAttribute("src"), "/x");
	assert.equal(make("", "https://other.example/x").getAttribute("src"), "https://other.example/x");

	const frame = make("", "/x/page");
	assert.equal(frame.getAttribute("src"), "/__link/frame.html");
	assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
	const policy = "default-src 'none'; img-src \"x\"; sandbox allow-scripts; frame-ancestors 'self'";
	const html = "<!-- a --><!doctype html><script>1</script>";
	on.window.fetch = async (url: string) => {
		assert.equal(url, `${HERE}/x/page`);
		return new Response(html, { headers: { "content-security-policy": policy } });
	};
	let stopped = 0;
	const load = () => on.loads[0]?.({ target: frame, stopImmediatePropagation: () => stopped++ });
	load();
	await tick();
	const meta = `<meta http-equiv="content-security-policy" content="default-src 'none'; img-src &quot;x&quot;">`;
	assert.equal(frame.posted.length, 1);
	assert.equal(frame.posted[0]?.piIrohLinkPage, `<!-- a --><!doctype html>${meta}<script>1</script>`);
	load();
	assert.equal(stopped, 1, "the written page's own load is Pi's to hear");

	// Without a policy to hold it, a page is not shown.
	const bare = make("allow-scripts", "/x/bare");
	on.window.fetch = async () => new Response(html);
	on.loads[0]?.({ target: bare, stopImmediatePropagation: () => {} });
	await tick();
	assert.doesNotMatch(bare.posted[0]?.piIrohLinkPage ?? "", /script/);
});

type Asked = { method: string; path: string; headers: [string, string][] };

/** The service worker with one tab holding the connection, whose Pi answers with `pi`. */
async function worker(
	pi: (asked: Asked) => { status?: number; headers?: Record<string, string>; body?: string },
	{ visible = false, tabbed = true } = {},
) {
	const heard: Record<string, (event: unknown) => void> = {};
	const kept = new Map<string, Map<string, Response>>();
	const asked: Asked[] = [];
	const keyOf = (key: string | Request) => new URL(typeof key === "string" ? key : key.url, HERE).href;
	const told: unknown[] = [];
	const tab = (holds: boolean) => ({
		visibilityState: visible ? "visible" : "hidden",
		focus: async () => void told.push("focus"),
		id: holds ? "holder" : "other",
		frameType: "top-level",
		postMessage: (message: { link: string; head: Asked }, [port]: [MessagePort?] = []) => {
			if (port === undefined) return void told.push(message);
			if (message.link === "holds") return port.postMessage(holds);
			assert.ok(holds, "asked of the tab that holds the connection");
			asked.push(message.head);
			const { status = 200, headers = {}, body = "" } = pi(message.head);
			const chunks = [new TextEncoder().encode(body).buffer, undefined];
			port.onmessage = ({ data }) => (data === "pull" ? port.postMessage({ chunk: chunks.shift() }) : port.close());
			port.postMessage({ status, headers: Object.entries(headers) });
		},
	});
	const tabs = tabbed ? [tab(false), tab(true)] : [];
	const shown: { title: string; body: string; data: unknown }[] = [];
	const opened: string[] = [];
	const self = {
		addEventListener: (type: string, on: (event: unknown) => void) => {
			heard[type] = on;
		},
		location: new URL(`${HERE}/sw.js`),
		clients: {
			matchAll: async () => tabs,
			get: async (id: string) => tabs.find((each) => each.id === id),
			openWindow: async (url: string) => void opened.push(url),
		},
		registration: {
			showNotification: async (title: string, { body, data }: { body: string; data: unknown }) =>
				void shown.push({ title, body, data }),
		},
	};
	const caches = {
		open: async (name: string) => {
			const cache = kept.get(name) ?? new Map<string, Response>();
			kept.set(name, cache);
			return {
				match: async (key: string | Request) => cache.get(keyOf(key))?.clone(),
				put: async (key: string | Request, value: Response) => {
					// Read whole, as a browser's cache does: both copies of a body must be taken.
					cache.set(keyOf(key), new Response(await value.arrayBuffer(), { headers: value.headers }));
				},
				keys: async () => [...cache.keys()],
				delete: async (key: string) => cache.delete(key),
			};
		},
	};
	const site = async (path: string) => new Response(`site ${path}`);
	const globals = { self, caches, fetch: site, URL, Response, Headers, ReadableStream, MessageChannel, Uint8Array };
	runInContext(await script("sw.js"), createContext({ ...globals, setTimeout, clearTimeout }));
	const get = async (path: string, init: RequestInit = {}, navigates = "") => {
		const request = new Request(new URL(path, HERE), init);
		if (navigates !== "") Object.defineProperty(request, "mode", { value: "navigate" });
		if (navigates !== "") Object.defineProperty(request, "destination", { value: navigates });
		let answer: Promise<Response> | undefined;
		const work: Promise<unknown>[] = [];
		heard.fetch?.({
			request,
			respondWith: (given: Promise<Response>) => {
				answer = given;
			},
			waitUntil: (given: Promise<unknown>) => work.push(given),
		});
		const text = await (await answer)?.text();
		await Promise.all(work);
		return { text, response: await answer };
	};
	/** Tells the worker of an event and waits for its work. */
	const tell = async (type: string, event: object) => {
		const work: Promise<unknown>[] = [];
		heard[type]?.({ ...event, waitUntil: (given: Promise<unknown>) => work.push(given) });
		await Promise.all(work);
	};
	return { get, asked, tell, shown, opened, told };
}

it("answers the top document and its own files itself, and asks the Pi for the rest", async () => {
	const { get, asked } = await worker(({ path }) => ({ body: `pi ${path}` }));
	assert.equal((await get("/w/1", {}, "document")).text, "site /");
	assert.equal((await get("/__link/shim.js")).text, "site /__link/shim.js");
	assert.equal(asked.length, 0);
	assert.equal((await get("/x?y=1")).text, "pi /x?y=1");
	assert.equal((await get("/x", { method: "POST", body: "b" })).text, "pi /x");
	const headers = new Map(asked[1]?.headers);
	assert.equal(headers.get("origin"), HERE);
});

it("keeps the files Pi says never change, and nothing else", async () => {
	let answers = 0;
	const { get, asked } = await worker(({ path }) => ({
		headers: {
			"cache-control": path.startsWith("/_chord/web/a") ? "private, max-age=31536000, immutable" : "no-store",
		},
		body: String(++answers),
	}));
	assert.deepEqual([(await get("/_chord/web/a.js")).text, (await get("/_chord/web/a.js")).text], ["1", "1"]);
	assert.deepEqual([(await get("/_chord/web/base")).text, (await get("/_chord/web/base")).text], ["2", "3"]);
	assert.ok(asked[0]?.headers.some(([name, value]) => name === "accept-encoding" && value === "br"));
});

it("puts the shim first in Pi's own pages alone", async () => {
	const html = "<!doctype html><html lang=en><head><script nonce=n>1</script>";
	const { get } = await worker(({ path }) => ({
		headers: {
			"content-type": "text/html; charset=utf-8",
			"content-security-policy": path === "/pi" ? "script-src 'nonce-n'" : "default-src 'none'",
		},
		body: html,
	}));
	const shim = `<script nonce="n" src="/__link/shim.js"></script>`;
	assert.equal(
		(await get("/pi", {}, "iframe")).text,
		`<!doctype html><html lang=en><head>${shim}<script nonce=n>1</script>`,
	);
	assert.equal((await get("/file", {}, "iframe")).text, html);
});

const PUSHED = { data: { json: () => ({ session: "s/1", name: "Fix it", how: "finished" }) } };
const tapped = { notification: { close: () => {}, data: { session: "s/1" } } };

it("shows a pushed notification unless Pi is on screen, and a tap opens its session", async () => {
	const nothing = () => ({});
	const away = await worker(nothing);
	await away.tell("push", PUSHED);
	assert.deepEqual(JSON.parse(JSON.stringify(away.shown)), [
		{ title: "Fix it", body: "Finished, or waiting for you", data: { session: "s/1" } },
	]);
	await away.tell("notificationclick", tapped);
	assert.deepEqual(JSON.parse(JSON.stringify(away.told)), [{ link: "open", session: "s/1" }, "focus"]);
	assert.deepEqual(away.opened, []);

	const looking = await worker(nothing, { visible: true });
	await looking.tell("push", PUSHED);
	assert.deepEqual(looking.shown, []);

	const closed = await worker(nothing, { tabbed: false });
	await closed.tell("push", PUSHED);
	assert.equal(closed.shown.length, 1);
	await closed.tell("notificationclick", tapped);
	assert.deepEqual(closed.opened, ["/#open=s%2F1"]);
});

const CAMERA = "/at/w/w1/t/t1/-/1798317260868?view=acme.cam.camera";

it("opens what another plugin's notification leads to, and Pi as it is when it leads nowhere", async () => {
	const nothing = () => ({});
	const said = { name: "Motion", body: "Something moved", tag: "cam", path: CAMERA };
	const away = await worker(nothing);
	await away.tell("push", { data: { json: () => said } });
	const data = JSON.parse(JSON.stringify(away.shown[0]?.data));
	assert.deepEqual(data, { path: CAMERA });
	const tap = (data: object) => ({ notification: { close: () => {}, data } });
	await away.tell("notificationclick", tap(data));
	await away.tell("notificationclick", tap({}));
	assert.deepEqual(JSON.parse(JSON.stringify(away.told)), [{ link: "open", path: CAMERA }, "focus", "focus"]);

	const closed = await worker(nothing, { tabbed: false });
	await closed.tell("notificationclick", tap(data));
	await closed.tell("notificationclick", tap({}));
	assert.deepEqual(closed.opened, [`/#at=${encodeURIComponent(CAMERA)}`, "/"]);
});

/** Where the link page's frame starts when it is opened at `hash`, and what `said` by its worker then shows in it. */
async function opens(hash: string, said?: object) {
	const frame = { hidden: false, src: "" };
	let heard: ((event: object) => void) | undefined;
	const source = (await script("__link/shell.js")).replace(/^import .*$/m, "");
	const page = {
		URLSearchParams,
		addEventListener: () => {},
		document: { addEventListener: () => {}, getElementById: (id: string) => (id === "pi" ? frame : {}) },
		history: { replaceState: () => {} },
		location: { hash },
		navigator: {
			locks: {},
			serviceWorker: {
				addEventListener: (_type: string, on: (event: object) => void) => {
					heard = on;
				},
				register: () => new Promise(() => {}),
				startMessages: () => {},
			},
		},
		window: {},
	};
	const context = createContext(page);
	runInContext(source, context);
	const starts = runInContext("opens", context) as string;
	if (said !== undefined) heard?.({ data: { link: "open", ...said } });
	return { starts, src: frame.src };
}

it("starts at a session or an arrival address, and at nothing else a link names", async () => {
	assert.equal((await opens("")).starts, "/");
	assert.equal((await opens("#open=s%2F1")).starts, "/at/w/s%2F1");
	assert.equal((await opens(`#at=${encodeURIComponent(CAMERA)}`)).starts, CAMERA);
	for (const bad of [
		...["https://evil.example/", "//evil.example", "/_pi-roam/x", "/at/w/", "/at/w/../../_pi-roam/x"],
		...["/at/w/%2e%2e/x", "/at/w/a\\b", "/at/w/a?view=b&app=c", "/at/w/a#b", "/at/w/a//b"],
	]) {
		assert.equal((await opens(`#at=${encodeURIComponent(bad)}`)).starts, "/", bad);
		assert.equal((await opens("", { path: bad })).src, "", bad);
	}
	assert.equal((await opens("", { path: CAMERA })).src, CAMERA);
	assert.equal((await opens("", { session: "s1" })).src, "/at/w/s1");
	assert.ok((await script("__link/shell.js")).includes(`const ARRIVAL = ${ARRIVAL};`), "the same as the plugin's");
});
