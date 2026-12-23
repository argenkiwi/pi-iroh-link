// The link on a real Pi server, with real iroh endpoints (no relays): who may change it, pairing codes, a paired
// device's sign-in as the owner, removing a device, and coming back after the link was down.

import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	until,
	type WithTicks,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { owner, person, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import iroh from "@number0/iroh";
import { Connector, pair, SIGN_IN } from "../connector/connector.mjs";
import { LinkKind } from "../contract.ts";

process.env.PI_IROH_RELAYS = "off";
type Manage = WithTicks<typeof LinkKind.contract, ["manage"]>;

/** A copy of this plugin with its runtime dependency alone: a Pi refuses a plugin holding Pi's own plugins inside it. */
async function installed(): Promise<string> {
	const from = fileURLToPath(new URL("../", import.meta.url));
	const to = join(await mkdtemp(join(tmpdir(), "iroh-link-")), "iroh-link");
	for (const name of await readdir(from))
		if (/\.(ts|tsx|mjs)$/.test(name) || name === "package.json" || name === "plugin.json")
			await cp(join(from, name), join(to, name));
	await cp(join(from, "node_modules/@number0"), join(to, "node_modules/@number0"), { recursive: true });
	return to;
}

let folder: string;
let t: TestServer;
let pi: WorkspaceId;
let me: PiRoamPrincipal;
let thing: NonNullable<ReturnType<typeof idOf<typeof LinkKind>>>;
const connectors: Connector[] = [];

before(async () => {
	folder = await installed();
	t = await testServer({ plugins: [folder] }, context);
	pi = (await thingsStore(t.host, context)).pi;
	me = await owner(t, context);
	const one = await t.host.get(OneThing, { kind: LinkKind.name }, context);
	const made = await until(one.thing, (id) => id !== "", within("the link", context));
	thing = idOf(LinkKind, { thing: made, kind: LinkKind.name })!;
	one.release();
	// Secrets take a value only once the Pi's vault is made, just after its start.
	const vault = await t.host.get(OneThing, { kind: FileVaultKind.name }, context);
	await until(vault.thing, (id) => id !== "", within("the vault", context));
	vault.release();
});

after(async () => {
	await Promise.all(connectors.map((each) => each.close()));
	await t?.close(context);
	if (folder !== undefined) await rm(join(folder, ".."), { recursive: true, force: true });
});

function managing<T>(as: PiRoamPrincipal, fn: (link: Manage, ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return t.host.root(
		async (ctx) => {
			const held = withTicks(await ctx.get(LinkKind.contract, { workspace: pi, thing }), "manage");
			assert.ok(held, "held with Manage");
			return fn(held, ctx);
		},
		context,
		{ principal: as },
	);
}

const turnOn = () =>
	managing(me, async (link, ctx) => {
		await link.setOn({ on: true }, ctx);
		await until(link.status, ({ state }) => state === "local" || state === "online", within("the endpoint", ctx));
	});

const newCode = () => managing(me, async (link, ctx) => (await link.pair({}, ctx)).code);

async function connected(
	state: ConstructorParameters<typeof Connector>[0],
): Promise<{ connector: Connector; base: string }> {
	const connector = new Connector(state, undefined, 1_500);
	connectors.push(connector);
	return { connector, base: new URL(await connector.start()).origin };
}

/** Signs in at `base`: the status, and the token when there is one. */
async function signIn(base: string): Promise<{ status: number; token: string }> {
	const answer = await fetch(base + SIGN_IN, { method: "POST", headers: { origin: base } });
	const body = (await answer.json().catch(() => ({}))) as { token?: string };
	return { status: answer.status, token: body.token ?? "" };
}

it("is off until an owner turns it on; an Admin who is no owner can change nothing", async () => {
	const ada = await person(t, { name: "Ada", in: [pi], role: "admin" }, context);
	await managing(ada, async (link, ctx) => {
		assert.equal(link.on.value, false);
		await assert.rejects(link.setOn({ on: true }, ctx));
		await assert.rejects(link.pair({}, ctx));
		await assert.rejects(link.remove({ device: "0".repeat(64) }, ctx));
	});
	await assert.rejects(newCode(), "no code while off");
	await turnOn();
	await managing(ada, (link, ctx) => assert.rejects(link.pair({}, ctx)) as Promise<void>);
});

it("pairs with a code once; a wrong, replaced, guessed or expired code pairs nothing", async () => {
	const options = { name: "Laptop", port: 0 };
	const old = await newCode();
	const code = await newCode();
	await assert.rejects(pair(old, options), /refused/, "replaced");
	await assert.rejects(pair(`${code.slice(0, -4)}AAAA`, options), /refused/, "wrong");
	await assert.rejects(pair("nonsense", options), /not a pairing code/);
	const state = await pair(code, options);
	await assert.rejects(pair(code, options), /refused/, "used");

	const guessed = await newCode();
	for (let i = 0; i < 5; i++) await assert.rejects(pair(`${guessed.slice(0, -4)}AAA${i}`, options), /refused/);
	await assert.rejects(pair(guessed, options), /refused/, "ended by wrong guesses");

	const late = await newCode();
	const now = Date.now;
	Date.now = () => now() + 11 * 60_000;
	try {
		await assert.rejects(pair(late, options), /refused/, "expired");
	} finally {
		Date.now = now;
	}
	const id = iroh.SecretKey.fromBytes(Buffer.from(state.secretKey, "hex")).public().toString();
	await managing(me, async (link) =>
		assert.deepEqual(
			link.devices.value.map((device) => device.id),
			[id],
		),
	);
});

it("signs a paired device in as the owner, back after the link was off, and out for good once removed", async () => {
	const state = await pair(await newCode(), { name: "Phone\u0007", port: 0 });
	const id = iroh.SecretKey.fromBytes(Buffer.from(state.secretKey, "hex")).public().toString();
	const { connector, base } = await connected(state);
	const page = await fetch(base + SIGN_IN);
	assert.equal(page.status, 200);
	const { status, token } = await signIn(base);
	assert.equal(status, 200);
	const signOut = (at: string, bearer: string) =>
		fetch(`${at}/_pi-roam/sign-out`, { method: "POST", headers: { origin: at, authorization: `Bearer ${bearer}` } });
	assert.equal((await signOut(base, "nobody.nothing")).status, 401);

	await managing(me, async (link, ctx) => {
		const listed = await until(link.devices, (all) => all.some((d) => d.id === id && d.connected), within("it", ctx));
		assert.equal(listed.find((device) => device.id === id)?.name, "Phone");
		await link.setOn({ on: false }, ctx);
		await until(link.status, ({ state: now }) => now === "off", within("off", ctx));
	});
	assert.equal((await fetch(base + SIGN_IN)).status, 502, "nothing gets through while off");
	await connector.close();
	await turnOn();
	// Still paired. Without a relay it needs the Pi's new address (link.ts, `bindEndpoint`): here, a new code's.
	const code = await newCode();
	const back = await connected({ ...state, host: code.slice(0, code.lastIndexOf(".")) });
	const again = await signIn(back.base);
	assert.equal(again.status, 200);
	const left = await signOut(back.base, again.token);
	assert.deepEqual(await left.json(), { leave: "/__pi-iroh/signed-out" });

	await managing(me, (link, ctx) => link.remove({ device: id }, ctx));
	assert.match(await back.connector.ended, /no longer knows/);
	assert.equal((await fetch(back.base + SIGN_IN)).status, 502);
	const local = `http://127.0.0.1:${t.port}`;
	assert.equal((await signOut(local, token)).status, 401, "its sign-in ended everywhere");
});

it("lets in no device that never paired", async () => {
	const paired = await pair(await newCode(), { name: "One", port: 0 });
	const secretKey = Buffer.from(iroh.SecretKey.generate().toBytes()).toString("hex");
	const { connector } = await connected({ ...paired, secretKey });
	assert.match(await connector.ended, /no longer knows/);
});

it("refuses a local request claiming to be the link's", async () => {
	const answer = await fetch(`http://127.0.0.1:${t.port}${SIGN_IN}`, {
		method: "POST",
		headers: { "x-forwarded-host": "127.0.0.1:1", "x-pi-iroh-link-secret": "0".repeat(64) },
	});
	assert.equal(answer.status, 403);
	assert.equal((await fetch(`http://127.0.0.1:${t.port}${SIGN_IN}`, { method: "POST" })).status, 403);
});
