// Web Push, the sender's side, on `node:crypto` alone: a message encrypted for one browser (RFC 8291, RFC 8188) and
// signed as this Pi's (VAPID, RFC 8292). The browser's maker carries it and can't read it.

import {
	createCipheriv,
	createECDH,
	createHmac,
	createPrivateKey,
	type ECDH,
	hkdfSync,
	randomBytes,
	sign,
} from "node:crypto";

/** Where one browser takes messages, and the keys to encrypt them with (base64url), as its `PushSubscription` says. */
export type PushTarget = { readonly endpoint: string; readonly p256dh: string; readonly auth: string };

/** The makers' push services: a paired browser names its own address, and the Pi's machine must ask no other. */
const SERVICES = [
	/^fcm\.googleapis\.com$/,
	/^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
	/^([a-z0-9-]+\.)*push\.apple\.com$/,
	/^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

/** Who a push service may ask about these messages (VAPID's `sub`). */
const CONTACT = "https://pi-iroh-link.github.io";

/** How long a push service keeps a message for a device that is off, in seconds. */
const KEEP_S = 4 * 60 * 60;
const TOKEN_S = 12 * 60 * 60;
const SEND_MS = 15_000;
const RECORD_BYTES = 4096;
/** The largest message: one record less its tag and the byte ending the text. */
const TEXT_MAX = RECORD_BYTES - 17;

const url64 = (bytes: Uint8Array | string) => Buffer.from(bytes as string).toString("base64url");

/** Whether `endpoint` is an address of a browser maker's push service. */
export function isPushService(endpoint: string): boolean {
	const url = URL.parse(endpoint);
	return (
		url !== null &&
		url.protocol === "https:" &&
		url.port === "" &&
		url.username === "" &&
		url.password === "" &&
		SERVICES.some((service) => service.test(url.hostname))
	);
}

/** Whether `target`'s keys are ones a message can be encrypted with. */
export function hasKeys({ p256dh, auth }: PushTarget): boolean {
	if (Buffer.from(auth, "base64url").length !== 16) return false;
	const ours = createECDH("prime256v1");
	ours.generateKeys();
	try {
		ours.computeSecret(Buffer.from(p256dh, "base64url"));
		return true;
	} catch {
		// Not a point on the curve.
		return false;
	}
}

/** The public half (base64url, what a browser subscribes with) of the VAPID key `secret`. */
export function publicKeyOf(secret: Uint8Array): string {
	return url64(pairOf(secret).getPublicKey());
}

/** A new VAPID key: its 32 secret bytes. */
export function newVapidKey(): Uint8Array {
	const pair = createECDH("prime256v1");
	pair.generateKeys();
	// Node drops leading zeros.
	return Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32);
}

function pairOf(secret: Uint8Array): ECDH {
	const pair = createECDH("prime256v1");
	pair.setPrivateKey(Buffer.from(secret));
	return pair;
}

/** `text` encrypted for `target`: the body of a push request. `once`: its one-time salt and key, for a test alone. */
export function encrypted(
	text: string,
	target: PushTarget,
	once: { readonly salt: Uint8Array; readonly key: Uint8Array } = { salt: randomBytes(16), key: newVapidKey() },
): Buffer {
	const plain = Buffer.from(text);
	if (plain.length > TEXT_MAX) throw new Error("iroh-link: the notification is too large");
	const theirs = Buffer.from(target.p256dh, "base64url");
	const pair = pairOf(once.key);
	const ours = pair.getPublicKey();
	const about = Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]);
	const input = hkdfSync("sha256", pair.computeSecret(theirs), Buffer.from(target.auth, "base64url"), about, 32);
	const derive = (name: string, size: number) =>
		Buffer.from(hkdfSync("sha256", Buffer.from(input), once.salt, `Content-Encoding: ${name}\0`, size));
	const cipher = createCipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
	const head = Buffer.alloc(5);
	head.writeUInt32BE(RECORD_BYTES);
	head[4] = ours.length;
	// The byte 2 ends the text of the last record.
	const body = [cipher.update(plain), cipher.update(Uint8Array.of(2)), cipher.final(), cipher.getAuthTag()];
	return Buffer.concat([once.salt, head, ours, ...body]);
}

/** The `authorization` header saying a message to `endpoint` is from the holder of the VAPID key `secret`. */
export function vapid(endpoint: string, secret: Uint8Array, now = Date.now()): string {
	const point = pairOf(secret).getPublicKey();
	const jwk = {
		kty: "EC",
		crv: "P-256",
		x: url64(point.subarray(1, 33)),
		y: url64(point.subarray(33)),
		d: url64(secret),
	};
	const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + TOKEN_S, sub: CONTACT };
	const said = `${url64(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${url64(JSON.stringify(claims))}`;
	const key = createPrivateKey({ key: jwk, format: "jwk" });
	const signature = sign("sha256", Buffer.from(said), { key, dsaEncoding: "ieee-p1363" });
	return `vapid t=${said}.${url64(signature)}, k=${url64(point)}`;
}

/** A push service's name for what a message is about: a newer one replaces it while it waits. */
function topicOf(about: string): string {
	return createHmac("sha256", "pi-iroh-link").update(about).digest("base64url").slice(0, 32);
}

/**
 * Sends `text`, about `about`, to `target`, signed with the VAPID key `secret`: `gone` when the browser takes no more
 * messages there. Throws when the push service can't be reached or refuses.
 */
export async function sendPush(
	target: PushTarget,
	text: string,
	about: string,
	secret: Uint8Array,
): Promise<"sent" | "gone"> {
	const answer = await fetch(target.endpoint, {
		method: "POST",
		headers: {
			authorization: vapid(target.endpoint, secret),
			"content-encoding": "aes128gcm",
			"content-type": "application/octet-stream",
			ttl: String(KEEP_S),
			topic: topicOf(about),
			urgency: "normal",
		},
		body: new Uint8Array(encrypted(text, target)),
		// Another address would be one nobody checked.
		redirect: "error",
		signal: AbortSignal.timeout(SEND_MS),
	});
	await answer.body?.cancel();
	if (answer.status === 404 || answer.status === 410) return "gone";
	if (!answer.ok) throw new Error(`iroh-link: the push service answered ${answer.status}`);
	return "sent";
}
