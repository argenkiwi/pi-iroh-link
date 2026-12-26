// Runs the page tests (`*.test.tsx`) from a copy of the plugin that has its node_modules beside it, not inside: a page
// test starts a Pi with this plugin, and a Pi refuses a plugin holding Pi's own files (`installed` in link.test.ts).

import { spawn } from "node:child_process";
import { cp, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const from = fileURLToPath(new URL("../", import.meta.url));
const top = await realpath(await mkdtemp(join(tmpdir(), "iroh-link-page-")));
const plugin = join(top, "iroh-link");
const SKIPPED = ["node_modules", ".git", ".azk", "web-client"];

try {
	await cp(from, plugin, { recursive: true, filter: (path) => !SKIPPED.includes(basename(path)) });
	await symlink(join(from, "node_modules"), join(top, "node_modules"), "junction");
	const args = ["--disable-warning=ExperimentalWarning", "--import", "@earendil-works/pi-roam/v1/testing/register"];
	args.push("--test", "--test-force-exit", ...process.argv.slice(2), "test/*.test.tsx");
	// A wait for what never comes lasts as long as its case may: about a second is enough for each of these.
	const env = { PI_ROAM_CASE_MS: "20000", ...process.env };
	const tests = spawn(process.execPath, args, { cwd: plugin, env, stdio: "inherit" });
	process.exitCode = await new Promise((resolve, reject) => {
		tests.once("error", reject);
		tests.once("close", (code) => resolve(code ?? 1));
	});
} finally {
	await rm(top, { recursive: true, force: true });
}
