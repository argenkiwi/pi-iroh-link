// `pi-iroh`'s service worker (`connector/push-sw.js`) on stand-ins: which tab a tapped notification opens.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createContext, runInContext } from "node:vm";

/** Taps a notification of session `s/1` over `tabs`, each answering or silent; what happened. */
async function tap(tabs: { name: string; answers: boolean; frameType?: string }[]) {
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
		notification: { close: () => {}, data: { session: "s/1" } },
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
