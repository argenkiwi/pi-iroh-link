// The link on a real Pi server, with real iroh endpoints (no relays): who may change it, pairing codes, a paired
// device's sign-in as the owner, removing a device, and coming back after the link was down.

import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	AllPeople,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type EpochMs,
	idOf,
	int,
	method,
	obj,
	type PersonId,
	type PiRoamPrincipal,
	str,
	until,
	type WithTicks,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeWorkspace, OneThing, setRowFacts, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import iroh from "@number0/iroh";
import { Connector, pair, SIGN_IN } from "../connector/connector.mjs";
import { Announcement, Announcements } from "../contract.server.ts";
import { LinkKind } from "../contract.ts";
import { MyDevices } from "../own.ts";
import { irohLinkPlugin } from "../plugin.ts";
import { SETTLE_MS } from "../turns.ts";

process.env.PI_IROH_RELAYS = "off";
/** What a plugin written for 0.4.0 holds. */
const AnnouncementsV1 = irohLinkPlugin.local("announcements", {
	version: 1,
	params: {},
	members: {
		announce: method(
			obj({ title: str({ min: 1, max: 200 }), body: str({ max: 500 }), tag: str({ min: 1, max: 100 }) }),
			obj({ sent: int({ min: 0 }) }),
		),
	},
});
/** The same of version 2, declared on its own as another plugin's copy is. */
const AnnouncementsCopy = irohLinkPlugin.local("announcements", {
	version: 2,
	params: {},
	members: { announce: method(Announcement, obj({ sent: int({ min: 0 }) })) },
});
type Manage = WithTicks<typeof LinkKind.contract, ["manage"]>;

/** A copy of this plugin with its runtime dependency alone: a Pi refuses a plugin holding Pi's own plugins inside it. */
async function installed(): Promise<string> {
	const from = fileURLToPath(new URL("../", import.meta.url));
	const to = join(await mkdtemp(join(tmpdir(), "iroh-link-")), "iroh-link");
	await cp(join(from, "host"), join(to, "host"), { recursive: true });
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
	await turnOn();
	await managing(me, (link, ctx) =>
		until(link.devices, (all) => all.some((d) => d.id === id && d.connected), within("back", ctx)),
	);
	const again = await signIn(base);
	assert.equal(again.status, 200);
	const left = await signOut(base, again.token);
	assert.deepEqual(await left.json(), { leave: "/__pi-iroh/signed-out" });

	await managing(me, (link, ctx) => link.remove({ device: id }, ctx));
	assert.match(await connector.ended, /no longer knows/);
	assert.equal((await fetch(base + SIGN_IN)).status, 502);
	const local = `http://127.0.0.1:${t.port}`;
	assert.equal((await signOut(local, token)).status, 401, "its sign-in ended everywhere");
});

it("notifies a paired device's browser when a session's turn ends, and no longer once it is removed", async () => {
	const state = await pair(await newCode(), { name: "Phone", port: 0 });
	const id = iroh.SecretKey.fromBytes(Buffer.from(state.secretKey, "hex")).public().toString();
	const { base } = await connected(state);
	const worker = await fetch(`${base}/__pi-iroh/push-sw.js`);
	assert.match(worker.headers.get("content-type") ?? "", /javascript/);
	assert.match(await worker.text(), /showNotification/);

	const { token } = await signIn(base);
	const device = await t.host.root(async (ctx) => (await ctx.get(SignIns, {})).verify(token, ctx), context);
	assert.ok(device?.kind === "person");
	const receiver = createECDH("prime256v1");
	const browser = {
		endpoint: "https://fcm.googleapis.com/fcm/send/one",
		p256dh: receiver.generateKeys().toString("base64url"),
		auth: randomBytes(16).toString("base64url"),
	};
	const ada = await person(t, { name: "Bea", in: [pi], role: "admin" }, context);
	await managing(ada, (link, ctx) => assert.rejects(link.setNotify({ on: true }, ctx)) as Promise<void>);
	await managing(me, async (link, ctx) => {
		await link.setNotify({ on: true }, ctx);
		assert.equal((await link.thisDevice({}, ctx)).device, null, "the owner at the Pi itself is no device");
		await assert.rejects(link.subscribe(browser, ctx));
	});
	await managing(device, async (link, ctx) => {
		const before = await link.thisDevice({}, ctx);
		assert.deepEqual([before.device, before.endpoint], [id, null]);
		assert.equal(Buffer.from(before.key ?? "", "base64url").length, 65);
		await assert.rejects(link.subscribe({ ...browser, endpoint: "https://127.0.0.1/x" }, ctx), "not a push service");
		await assert.rejects(link.subscribe({ ...browser, p256dh: "AAAA" }, ctx), "not a key");
		await link.subscribe(browser, ctx);
		assert.equal((await link.thisDevice({}, ctx)).endpoint, browser.endpoint);
	});

	const real = globalThis.fetch;
	const pushed: string[] = [];
	let status = 201;
	globalThis.fetch = async (to, init) => {
		if (!String(to).startsWith("https://fcm.googleapis.com/")) return real(to, init);
		pushed.push(String(to));
		return new Response(null, { status });
	};
	try {
		const turn = await t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const by = { kind: "person", person: (me as { person: PersonId }).person } as const;
			const { workspace } = await makeWorkspace(
				things,
				SessionWorkspace,
				{ workspace: pi, name: "Errands", input: {}, by },
				ctx,
			);
			return async (run: "busy" | "idle", answeredAt: number) => {
				const summary = { run, busy: run === "busy" ? 1 : 0, answeredAt: answeredAt as EpochMs, main: ROOT_MAIN };
				const attention = run === "busy" ? "working" : "none";
				await t.host.root(
					async (inner) =>
						void (await setRowFacts(
							await inner.get(Things, {}),
							SessionWorkspace,
							{ row: workspace, touchedAt: Date.now() as EpochMs, attention, summary },
							inner,
						)),
					context,
				);
			};
		}, context);
		const settled = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS + 700));
		await turn("busy", 0);
		await settled();
		assert.deepEqual(pushed, [], "nothing while it works");
		await turn("idle", 1);
		await settled();
		assert.deepEqual(pushed, [browser.endpoint]);

		const announce = () =>
			t.host.root(
				async (ctx) =>
					(await ctx.get(Announcements, {})).announce({ title: "Solar", body: "3 kW", tag: "solar" }, ctx),
				context,
			);
		assert.deepEqual(await announce(), { sent: 1 }, "another plugin's");
		assert.equal(pushed.splice(1).length, 1);
		await t.host.root(async (ctx) => {
			const said = { title: "Motion", body: "Something moved", tag: "cam" };
			const now = await ctx.get(AnnouncementsCopy, {});
			assert.deepEqual(await now.announce({ ...said, path: "/at/w/w1/t/t1?view=a.b.c" }, ctx), { sent: 1 });
			await assert.rejects(now.announce({ ...said, path: "https://evil.example/" }, ctx), "no address of Pi's");
			// As a plugin with a copy of version 1 has it.
			const older = await ctx.get(AnnouncementsV1, {});
			assert.deepEqual(await older.announce(said, ctx), { sent: 1 }, "version 1 is still served");
		}, context);
		assert.equal(pushed.splice(1).length, 2);
		await managing(me, (link, ctx) => link.setNotify({ on: false }, ctx));
		assert.deepEqual(await announce(), { sent: 0 }, "none while off");
		await managing(me, (link, ctx) => link.setNotify({ on: true }, ctx));
		status = 500;
		assert.deepEqual(await announce(), { sent: 0 }, "refused by the push service");
		assert.equal(pushed.splice(1).length, 1);

		status = 410;
		await turn("busy", 1);
		await turn("idle", 2);
		await settled();
		assert.equal(pushed.length, 2);
		await managing(device, async (link, ctx) => {
			assert.equal((await link.thisDevice({}, ctx)).endpoint, null, "a browser that is gone is dropped");
			await link.subscribe(browser, ctx);
		});
		await managing(me, (link, ctx) => link.remove({ device: id }, ctx));
		await turn("busy", 2);
		await turn("idle", 3);
		await settled();
		assert.equal(pushed.length, 2, "nothing to a removed device");
	} finally {
		globalThis.fetch = real;
	}
});

/** Runs `fn` on the devices of `as`, as their page holds them. */
const mine = <T>(
	as: PiRoamPrincipal,
	fn: (own: Awaited<ReturnType<typeof ownOf>>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
) => t.host.root(async (ctx) => fn(await ownOf(ctx), ctx), context, { principal: as });
const ownOf = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(MyDevices, {});

const codeOf = (as: PiRoamPrincipal) => mine(as, async (own, ctx) => (await own.pair({}, ctx)).code);
const idOfState = (state: { secretKey: string }) =>
	iroh.SecretKey.fromBytes(Buffer.from(state.secretKey, "hex")).public().toString();
const whoIs = (token: string) => t.host.root(async (ctx) => (await ctx.get(SignIns, {})).verify(token, ctx), context);
const personOf = (as: PiRoamPrincipal) => (as as { person: PersonId }).person;

it("signs a person's own device in as them, and never as the owner", async () => {
	const cleo = await person(t, { name: "Cleo", in: [pi], role: "editor" }, context);
	const dan = await person(t, { name: "Dan", in: [pi], role: "admin" }, context);
	await assert.rejects(codeOf(cleo), "an owner has to let people first");
	await managing(dan, (link, ctx) => assert.rejects(link.setPeople({ on: true }, ctx)) as Promise<void>);
	await managing(me, (link, ctx) => link.setPeople({ on: true }, ctx));

	// Two people pairing at once: neither's code ends the other's.
	const code = await codeOf(cleo);
	const dansCode = await codeOf(dan);
	const state = await pair(code, { name: "Cleo's phone", port: 0 });
	const dans = await pair(dansCode, { name: "Dan's phone", port: 0 });
	const id = idOfState(state);
	const { connector, base } = await connected(state);
	const { status, token } = await signIn(base);
	assert.equal(status, 200);
	const who = await whoIs(token);
	assert.ok(who?.kind === "person");
	assert.equal(who.person, personOf(cleo));

	await mine(cleo, async (own, ctx) => {
		const seen = await until(own.devices, (all) => all.some((d) => d.connected), within("connected", ctx));
		assert.deepEqual(
			seen.map((device) => [device.id, device.name]),
			[[id, "Cleo's phone"]],
			"their own alone",
		);
		await own.remove({ device: idOfState(dans) }, ctx);
	});
	await managing(me, async (link) => {
		assert.deepEqual(link.peopleDevices.value.map((d) => d.person).sort(), [personOf(cleo), personOf(dan)].sort());
		assert.ok(!link.devices.value.some((device) => device.id === id), "not the owner's");
	});
	await assert.rejects(
		managing(who, async () => {}),
		"the owner's devices, and notifications of everyone's sessions, are out of reach",
	);

	await managing(me, (link, ctx) => link.setPeople({ on: false }, ctx));
	await connector.ended;
	assert.equal((await fetch(base + SIGN_IN)).status, 502, "nothing gets through while people's are off");
	await managing(me, (link, ctx) => link.setPeople({ on: true }, ctx));
	const back = await connected(state);
	assert.equal((await signIn(back.base)).status, 200, "still paired");

	await mine(cleo, (own, ctx) => own.remove({ device: id }, ctx));
	assert.match(await back.connector.ended, /no longer knows/);
	assert.equal(await whoIs(token), null, "its sign-in ended");
});

it("keeps nothing of the owner on a device paired again as someone else", async () => {
	const eve = await person(t, { name: "Eve", in: [pi], role: "viewer" }, context);
	const state = await pair(await newCode(), { name: "Old phone", port: 0 });
	const id = idOfState(state);
	const first = await connected(state);
	const owners = (await signIn(first.base)).token;
	await pair(await codeOf(eve), { name: "Eve's phone", port: 0, secretKey: state.secretKey });
	assert.equal(await whoIs(owners), null, "the owner's sign-in ended");
	await first.connector.ended;
	const now = await connected(state);
	const who = await whoIs((await signIn(now.base)).token);
	assert.ok(who?.kind === "person");
	assert.equal(who.person, personOf(eve));
	await managing(me, async (link) => {
		assert.ok(!link.devices.value.some((device) => device.id === id));
		assert.ok(link.peopleDevices.value.some((device) => device.id === id));
	});

	await t.host.root(
		async (ctx) => (await ctx.get(AllPeople, {})).removePerson({ person: personOf(eve) }, ctx),
		context,
		{ principal: me },
	);
	assert.match(await now.connector.ended, /no longer knows/);
	await managing(me, async (link) =>
		assert.ok(!link.peopleDevices.value.some((device) => device.id === id), "unpaired with its person"),
	);
});

it("stops a person at their fifth device", async () => {
	const flo = await person(t, { name: "Flo", in: [pi], role: "viewer" }, context);
	for (let i = 0; i < 5; i++) await pair(await codeOf(flo), { name: `Device ${i}`, port: 0 });
	await assert.rejects(codeOf(flo));
	await newCode();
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
