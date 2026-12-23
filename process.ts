// Starts the link's iroh process (`host/main.mjs`) under a Node that can load iroh: Pi's own where it can (Pi from npm),
// else one installed on this machine (the desktop app's Node refuses native modules signed by others).

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { peer } from "./host/peer.mjs";

/** How long a Node may take to load iroh, and the process to end once let go. */
const LOAD_MS = 15_000;
const END_MS = 3_000;

/** A running iroh process with iroh loaded. */
export type IrohProcess = {
	readonly call: (name: string, args?: unknown) => Promise<unknown>;
	/** Resolves once it is gone, by itself or by `end`. */
	readonly ended: Promise<unknown>;
	readonly end: () => Promise<void>;
};

/** No Node on this machine could load iroh. */
export class NoNode extends Error {}

/** Starts the process under the first Node that loads iroh; it answers the process's calls with `handlers`. */
export async function startIroh(handlers: Record<string, (args: never) => unknown>): Promise<IrohProcess> {
	let why = "none found";
	for (const node of await nodes()) {
		const started = run(node, handlers);
		try {
			await started.call("load");
			return started;
		} catch (error) {
			why = `${node}: ${error instanceof Error ? error.message : String(error)}`;
			await started.end();
		}
	}
	throw new NoNode(`iroh-link: no Node here loads iroh (${why})`);
}

/** The Nodes to try, in order: `PI_IROH_NODE` alone when set. The app starts with a bare PATH, so usual places too. */
async function nodes(): Promise<string[]> {
	const chosen = process.env.PI_IROH_NODE;
	if (chosen) return [chosen];
	const folders = [
		...(process.env.PATH ?? "").split(delimiter).filter((each) => each.startsWith("/")),
		"/opt/homebrew/bin",
		"/usr/local/bin",
		join(homedir(), ".volta/bin"),
		join(homedir(), ".local/share/mise/shims"),
	];
	const found = [process.execPath];
	for (const path of new Set(folders.map((folder) => join(folder, "node"))))
		if (
			await access(path, constants.X_OK).then(
				() => true,
				() => false,
			)
		)
			found.push(path);
	return [...new Set(found)];
}

function run(node: string, handlers: Record<string, (args: never) => unknown>): IrohProcess {
	// Options meant for Pi's own Node are not this one's.
	const { NODE_OPTIONS: _options, NODE_TEST_CONTEXT: _test, ...env } = process.env;
	const child = spawn(node, [pluginFile("host/main.mjs")], { env, stdio: ["ignore", "inherit", "inherit", "ipc"] });
	const ended = new Promise((resolve) => {
		child.once("exit", resolve);
		child.once("error", resolve);
	});
	const call = peer(child, handlers);
	const timed = async (name: string, args?: unknown) => {
		const timer = setTimeout(() => child.kill("SIGKILL"), LOAD_MS);
		try {
			return await call(name, args);
		} finally {
			clearTimeout(timer);
		}
	};
	return { call: timed, ended, end: () => end(child) };
}

/** Lets the process go: it tells its devices and exits, or is killed. */
async function end(child: ChildProcess): Promise<void> {
	if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
	const gone = once(child, "exit");
	if (child.connected) child.disconnect();
	const timer = setTimeout(() => child.kill("SIGKILL"), END_MS);
	await gone;
	clearTimeout(timer);
}
