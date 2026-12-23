// Every relay contract of Pi Roam's this plugin builds on (Pi Roam is in alpha: a change there lands here). Requests
// from a paired device reach Pi's loopback port marked with a secret only this process knows, so Pi classifies them as
// relayed and honours only sign-ins made for that device. Without the mark Pi would refuse them; without the forwarded
// header it would take them for local ones.

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { HttpRelay, HttpRequest } from "@earendil-works/pi-roam/v1/server";
import type { RelayedIdentitySource, SignInProvider } from "@earendil-works/pi-roam/v1/server/sign-in";
import { messages } from "./messages.ts";
import { irohLinkPlugin } from "./plugin.ts";

/** The relay's name, and its sign-in route's: `/_pi-roam/sign-in/<ROUTE>/`. */
export const ROUTE: string = irohLinkPlugin.name;

/** The identities' provider: the subject is a paired device's id. */
export const DEVICE_PROVIDER = irohLinkPlugin.id("device");

/** Where a page goes once signed out; the connector answers it. */
const LEAVE = "/__pi-iroh/signed-out";

const PREFIX = "x-pi-iroh-link-";
const SECRET = `${PREFIX}secret`;
const ORIGIN = `${PREFIX}origin`;
const DEVICE = `${PREFIX}device`;

/** Never passed on: hop-by-hop headers, the host (loopback's own goes instead) and cookies (shared by every port). */
const DROPPED: ReadonlySet<string> = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
	"expect",
	"host",
	"cookie",
	"forwarded",
]);

/** The title of the sign-ins made for paired devices. */
export const DeviceSignIn = {
	name: DEVICE_PROVIDER,
	title: messages.message("signInTitle"),
	routes: {},
} satisfies SignInProvider;

/** The marks on the link's requests, the relay that recognizes them and who stands behind each. */
export class LinkRelay {
	readonly #secret = Buffer.from(randomBytes(32).toString("hex"));
	readonly #paired: (device: string) => boolean;

	readonly relay: HttpRelay = {
		name: ROUTE,
		verify: ({ headers }) => {
			const presented = Buffer.from(headers.get(SECRET) ?? "");
			if (presented.length !== this.#secret.length || !timingSafeEqual(presented, this.#secret)) return undefined;
			return { origin: headers.get(ORIGIN) ?? "" };
		},
	};

	readonly identities: RelayedIdentitySource = {
		relay: ROUTE,
		route: ROUTE,
		leave: LEAVE,
		joined: async () => {},
		// Asked only of a request the relay above verified.
		identityOf: (request: HttpRequest) => {
			const device = request.headers.get(DEVICE);
			if (device === null || !this.#paired(device)) return undefined;
			return { kind: "owner", provider: DEVICE_PROVIDER, subject: device };
		},
	};

	/** `paired`: whether a device id is a paired device's now. */
	constructor(paired: (device: string) => boolean) {
		this.#paired = paired;
	}

	/**
	 * The loopback request's headers for `sent`, a request of `device` whose page is at 127.0.0.1:`port` there; `host`
	 * is Pi's own address. An upgrade keeps the two headers that make it one.
	 */
	headers(
		sent: readonly (readonly [string, string])[],
		from: { readonly device: string; readonly port: number; readonly upgrade: boolean },
		host: string,
	): string[] {
		const headers = ["host", host];
		for (const [name, value] of sent) {
			const lower = name.toLowerCase();
			if (DROPPED.has(lower) || lower.startsWith("x-forwarded-") || lower.startsWith(PREFIX)) continue;
			headers.push(lower, value);
		}
		if (from.upgrade) headers.push("connection", "Upgrade", "upgrade", "websocket");
		else headers.push("connection", "close");
		const page = `127.0.0.1:${from.port}`;
		headers.push(
			"x-forwarded-host",
			page,
			SECRET,
			this.#secret.toString(),
			ORIGIN,
			`http://${page}`,
			DEVICE,
			from.device,
		);
		return headers;
	}
}
