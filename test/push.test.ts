// What a notification is sent with (the RFCs' own examples) and when one is due.

import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { encrypted, hasKeys, isPushService, newVapidKey, publicKeyOf, vapid } from "../push.ts";
import { type Ended, type SessionRow, Turns } from "../turns.ts";

const bytes = (text: string) => Buffer.from(text, "base64url");

it("encrypts RFC 8291's example to its very bytes", () => {
	const target = {
		endpoint: "https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV",
		p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
		auth: "BTBZMqHH6r4Tts7J_aSIgg",
	};
	const once = { salt: bytes("DGv6ra1nlYgDCS1FRnbzlw"), key: bytes("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") };
	assert.equal(
		encrypted("When I grow up, I want to be a watermelon", target, once).toString("base64url"),
		"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
	);
	assert.ok(hasKeys(target));
	assert.ok(!hasKeys({ ...target, auth: "AAAA" }));
});

it("signs as this Pi, for the push service alone", () => {
	const secret = newVapidKey();
	const said = vapid("https://fcm.googleapis.com/fcm/send/x", secret, 0);
	const [, head = "", claims = "", signature = "", key = ""] =
		/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(said) ?? [];
	assert.equal(key, publicKeyOf(secret));
	const point = bytes(key);
	const x = point.subarray(1, 33).toString("base64url");
	const y = point.subarray(33).toString("base64url");
	const checks = createPublicKey({ key: { kty: "EC", crv: "P-256", x, y }, format: "jwk" });
	const signed = Buffer.from(`${head}.${claims}`);
	assert.ok(verify("sha256", signed, { key: checks, dsaEncoding: "ieee-p1363" }, bytes(signature)));
	const { aud, exp } = JSON.parse(bytes(claims).toString());
	assert.deepEqual([aud, exp], ["https://fcm.googleapis.com", 12 * 60 * 60]);
});

it("sends to the browser makers' push services alone", () => {
	for (const good of ["https://fcm.googleapis.com/x", "https://updates.push.services.mozilla.com/x"])
		assert.ok(isPushService(good), good);
	assert.ok(isPushService("https://web.push.apple.com/x"));
	for (const bad of [
		...["http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x"],
		...["https://fcm.googleapis.com.example/x", "https://evilpush.apple.com/x", "https://127.0.0.1/x", "nonsense"],
	])
		assert.ok(!isPushService(bad), bad);
});

const row = (run: "idle" | "busy" | "failed" | "stopped", answeredAt = 0, id = "a"): SessionRow => ({
	row: id,
	name: id,
	summary: { run, answeredAt: answeredAt as never },
});

/** What is told of `readings`, one after another at once, then a wait. */
async function told(...readings: SessionRow[][]): Promise<string[]> {
	const heard: Ended[] = [];
	const turns = new Turns((turn) => heard.push(turn), 5);
	for (const rows of readings) turns.read(rows);
	await sleep(30);
	turns.stop();
	return heard.map(({ session, how }) => `${session} ${how}`);
}

it("tells of each turn that ends, once, and of nothing found at the start", async () => {
	assert.deepEqual(await told([row("idle", 5), row("failed", 0, "b")]), []);
	assert.deepEqual(await told([row("busy")], [row("idle", 1)], [row("idle", 1)]), ["a finished"]);
	assert.deepEqual(await told([row("busy")], [row("failed")]), ["a failed"]);
	assert.deepEqual(await told([row("idle", 1)], [row("idle", 2)]), ["a finished"], "too short to be seen");
	assert.deepEqual(await told([row("busy")], [row("stopped")]), [], "a person stopped it");
	assert.deepEqual(await told([row("busy")], [row("idle", 1)], [row("busy", 1)]), [], "the next turn began");
	assert.deepEqual(await told([row("busy")], [row("idle", 1)], []), [], "archived");
	assert.deepEqual(await told([], [row("idle")]), [], "a new session");
});
