#!/usr/bin/env node
// `pi-iroh pair <code>` and `pi-iroh connect`: opens a Pi running elsewhere on this device (see README.md).

import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { Connector, pair } from "./connector.mjs";

const USAGE = `Usage:
  pi-iroh pair <code> [--port <n>] [--name <this device's name>]
             Pair this device with a Pi: the code is in Pi's Iroh link settings
  pi-iroh connect
             Connect to the paired Pi and print the address to open; runs until stopped`;

const FILE = process.env.PI_IROH_STATE ?? join(homedir(), ".config", "pi-iroh", "state.json");
const DEFAULT_PORT = 8798;

/** @returns {Promise<import("./connector.mjs").State | undefined>} */
async function kept() {
	try {
		return JSON.parse(await readFile(FILE, "utf8"));
	} catch (error) {
		if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return undefined;
		throw error;
	}
}

/** Keeps `state`, readable by this user alone: its key opens the Pi. @param {import("./connector.mjs").State} state */
async function keep(state) {
	await mkdir(dirname(FILE), { recursive: true, mode: 0o700 });
	const next = `${FILE}.new`;
	await writeFile(next, `${JSON.stringify(state, null, "\t")}\n`, { mode: 0o600 });
	await chmod(next, 0o600);
	await rename(next, FILE);
}

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: { port: { type: "string" }, name: { type: "string" }, help: { type: "boolean", short: "h" } },
	});
	const [command, code] = positionals;
	const before = await kept();
	if (command === "pair" && code !== undefined && !values.help) {
		const port = values.port === undefined ? (before?.port ?? DEFAULT_PORT) : Number(values.port);
		if (!Number.isInteger(port) || port < 1 || port > 65_535)
			throw new Error("--port takes a number from 1 to 65535.");
		const name = (values.name ?? hostname()).slice(0, 100);
		const state = await pair(code, { name, port, ...(before && { secretKey: before.secretKey }) });
		await keep(state);
		console.log(`Paired with ${state.name}. Now run: pi-iroh connect`);
		return;
	}
	if (command === "connect" && !values.help) {
		if (before === undefined)
			throw new Error("This device isn't paired yet. Run the pair command from Pi's Iroh link settings.");
		const connector = new Connector(before, console.log);
		console.log(`Open ${await connector.start()}`);
		const stopped = new Promise((resolve) => {
			for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => resolve(undefined));
		});
		const reason = await Promise.race([connector.ended, stopped]);
		await connector.close();
		if (reason !== undefined) throw new Error(String(reason));
		return;
	}
	console.log(USAGE);
	if (!values.help) process.exitCode = 2;
}

main().then(
	() => process.exit(),
	(error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	},
);
