// Every relay contract of Pi Roam's this plugin builds on (Pi Roam is in alpha: a change there lands here). Requests
// from a paired device reach Pi's loopback port marked with a secret only this process and its iroh process know, so Pi classifies them as
// relayed and honours only sign-ins made for that device. Without the mark Pi would refuse them; without the forwarded
// header it would take them for local ones.

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { HttpRelay, HttpRequest } from "@earendil-works/pi-roam/v1/server";
import type { RelayedIdentitySource, SignInProvider } from "@earendil-works/pi-roam/v1/server/sign-in";
import { DEVICE, linkPage, ORIGIN, SECRET } from "./host/marks.mjs";
import { messages } from "./messages.ts";
import { irohLinkPlugin } from "./plugin.ts";

/** The relay's name, and its sign-in route's: `/_pi-roam/sign-in/<ROUTE>/`. */
export const ROUTE: string = irohLinkPlugin.name;

/** The identities' provider: the subject is a paired device's id. */
export const DEVICE_PROVIDER = irohLinkPlugin.id("device");

/** Where a page goes once signed out; the connector answers it. */
const LEAVE = "/__pi-iroh/signed-out";

/** The title of the sign-ins made for paired devices. */
export const DeviceSignIn = {
	name: DEVICE_PROVIDER,
	title: messages.message("signInTitle"),
	routes: {},
} satisfies SignInProvider;

/** The marks on the link's requests, the relay that recognizes them and who stands behind each. */
export class LinkRelay {
	/** What the iroh process marks the link's requests with (`host/marks.mjs`). */
	readonly secret: string = randomBytes(32).toString("hex");
	readonly #paired: (device: string) => boolean;

	readonly relay: HttpRelay = {
		name: ROUTE,
		verify: ({ headers }) => {
			const presented = Buffer.from(headers.get(SECRET) ?? "");
			const own = Buffer.from(this.secret);
			if (presented.length !== own.length || !timingSafeEqual(presented, own)) return undefined;
			const origin = headers.get(ORIGIN) ?? "";
			// The link page shows Pi in a frame of its own origin.
			return origin === linkPage() ? { origin, framer: origin } : { origin };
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
}
