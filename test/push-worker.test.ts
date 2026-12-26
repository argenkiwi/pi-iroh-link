// `pi-iroh`'s service worker (`connector/push-sw.js`) on stand-ins: which tab a tapped notification opens.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createContext, runInContext } from "node:vm";

/** Taps a notification keeping `data` over `tabs`, each answering or silent; what happened. */
async function tap(tabs: { name: string; answers: boolean; frameType?: string }[], data: object = { session: "s/1" }) {
	const did: string[] = [];
	const heard: Record<string, (event: unknown) => void> = {};
	const pages = tabs.map(({ name, answers, frameType = "top-level" }) => ({
		frameType,
		postMessage: ({ piIrohOpen }: { piIrohOpen: string }, [port]: [MessagePort]) => {
			did.push(`${name} asked ${piIrohOpen}`);
			if (answers) port.postMessage(true);
		},
		focus: async () => void did.push(`${name} focused`),
	}));
	const self = {
		addEventListener: (type: string, on: (event: unknown) => void) => {
			heard[type] = on;
		},
		clients: { matchAll: async () => pages, openWindow: async (url: string) => void did.push(`new ${url}`) },
	};
	const script = await readFile(new URL("../connector/push-sw.js", import.meta.url), "utf8");
	runInContext(script, createContext({ self, MessageChannel, setTimeout, clearTimeout }));
	let work: Promise<unknown> | undefined;
	heard.notificationclick?.({
		notification: { close: () => {}, data },
		waitUntil: (given: Promise<unknown>) => {
			work = given;
		},
	});
	await work;
	return did;
}

it("opens a tapped session in the tab used last, and in a new one when none answers", async () => {
	const path = "/at/w/s%2F1";
	const last = { name: "last", answers: true };
	assert.deepEqual(await tap([last, { name: "older", answers: true }]), [`last asked ${path}`, "last focused"]);
	assert.deepEqual(await tap([{ name: "asleep", answers: false }, last]), [
		`asleep asked ${path}`,
		`last asked ${path}`,
		"last focused",
	]);
	assert.deepEqual(await tap([{ name: "old", answers: false }]), [`old asked ${path}`, `new ${path}`]);
	assert.deepEqual(await tap([{ name: "frame", answers: true, frameType: "nested" }]), [`new ${path}`]);
	assert.deepEqual(await tap([]), [`new ${path}`]);
});

it("opens what another plugin's notification leads to, and Pi when it leads nowhere", async () => {
	const path = "/at/w/w1/t/t1/-/1798317260868?view=acme.cam.camera";
	const tab = { name: "tab", answers: true };
	assert.deepEqual(await tap([tab], { path }), [`tab asked ${path}`, "tab focused"]);
	assert.deepEqual(await tap([], { path }), [`new ${path}`]);
	assert.deepEqual(await tap([tab], {}), ["tab asked /", "tab focused"]);
});

/** What `file`'s worker shows of a push saying `said`, with Pi `visible` on screen or not. */
async function shown(file: string, said: object, visible: boolean) {
	const heard: Record<string, (event: unknown) => void> = {};
	const showed: unknown[] = [];
	const self = {
		location: { origin: "https://link.example" },
		addEventListener: (type: string, on: (event: unknown) => void) => {
			heard[type] = on;
		},
		clients: { matchAll: async () => [{ visibilityState: visible ? "visible" : "hidden" }] },
		registration: {
			showNotification: async (title: string, { body, tag }: { body: string; tag: string }) =>
				void showed.push([title, body, tag]),
		},
	};
	runInContext(await readFile(new URL(file, import.meta.url), "utf8"), createContext({ self }));
	let work: Promise<unknown> | undefined;
	heard.push?.({
		data: { json: () => said },
		waitUntil: (given: Promise<unknown>) => {
			work = given;
		},
	});
	await work;
	return showed;
}

for (const file of ["../connector/push-sw.js", "../web-client/site/sw.js"])
	it(`shows a turn's end while Pi is away, and another plugin's notification always: ${file}`, async () => {
		const turn = { session: "s1", name: "Errands", how: "finished" };
		assert.deepEqual(await shown(file, turn, false), [["Errands", "Finished, or waiting for you", "s1"]]);
		assert.deepEqual(await shown(file, turn, true), []);
		const solar = { name: "Solar", body: "3 kW", tag: "solar" };
		for (const visible of [true, false])
			assert.deepEqual(await shown(file, solar, visible), [["Solar", "3 kW", "announcement solar"]]);
	});
