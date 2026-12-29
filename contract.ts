// The Iroh link (`leandro.iroh-link.link`), one per Pi: its switch, how it stands, its paired devices. People's alone
// (no agent holds it), and every change is an owner's, since a device paired here comes in as the owner. Other people pair
// their own through `MyDevices` (`own.ts`).

import {
	arr,
	bool,
	EpochMs,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { irohLinkPlugin } from "./plugin.ts";

/** At most this many paired devices of the owner's, and as many of everyone else's together. */
export const DEVICES_MAX = 32;

/** At most this many paired devices of one person who is no owner. */
export const PERSON_DEVICES_MAX = 5;

/** A device's id: its iroh public key. */
export const DeviceId = str({ pattern: "^[0-9a-f]{64}$" });

/** A paired device, and whether it is connected now. */
export const Device = obj({ id: DeviceId, name: str({ max: 100 }), pairedAt: EpochMs, connected: bool() });

/** A paired device (see `Device`). */
export type Device = Static<typeof Device>;

/** Another person's paired device: it comes in as `person`. */
export const PersonDevice = obj({
	id: DeviceId,
	name: str({ max: 100 }),
	pairedAt: EpochMs,
	connected: bool(),
	person: PersonId,
});

/** Another person's paired device (see `PersonDevice`). */
export type PersonDevice = Static<typeof PersonDevice>;

/** How the link stands: `local` is up without a relay so far; `failed` says why in `detail` and tries again. */
export const LinkStatus = obj({ state: oneOf("off", "starting", "local", "online", "failed"), detail: opt(str()) });

/** How the link stands (see `LinkStatus`). */
export type LinkStatus = Static<typeof LinkStatus>;

/** A one-time pairing code and when it ends. */
export const PairingCode = obj({ code: str(), expiresAt: EpochMs });

/** Where a phone pairs: the link page's address up to the pairing code, which goes at its end; `null`: none is set. */
export const PhonePage = union([str(), nul()]);

/** Where a browser takes Web Push messages, and its keys (base64url). */
export const Browser = obj({ endpoint: str({ max: 2_000 }), p256dh: str({ max: 200 }), auth: str({ max: 100 }) });

/** Where a browser takes Web Push messages (see `Browser`). */
export type Browser = Static<typeof Browser>;

/**
 * The paired device a page is open on (`null`: it came without the link), the key its browser subscribes with (`null`:
 * notifications were never on), and where its notifications go now (`null`: nowhere).
 */
export const ThisDevice = obj({
	device: union([DeviceId, nul()]),
	key: union([str(), nul()]),
	endpoint: union([str(), nul()]),
});

/** The paired device a page is open on (see `ThisDevice`). */
export type ThisDevice = Static<typeof ThisDevice>;

/** The Iroh link as version 0.2 had it. */
const LinkKindV1 = irohLinkPlugin.thing("link", {
	version: 1,
	seed: { name: "Iroh link", input: {} },
	input: obj({}),
	state: { on: bool(), status: LinkStatus, devices: arr(Device, { max: DEVICES_MAX }), phonePage: PhonePage },
	methods: {
		/** Turns the link on or off; off closes every connection. */
		setOn: method(obj({ on: bool() })),
		/** Makes a new pairing code, ending the one before. */
		pair: method(obj({}), PairingCode),
		/** Unpairs a device: its connections close and its sign-ins end. */
		remove: method(obj({ device: DeviceId })),
	},
	ticks: {
		manage: {
			label: messages.message("tickManage"),
			for: "people",
			gives: ["on", "status", "devices", "phonePage", "setOn", "pair", "remove"],
		},
	},
});

/** The Iroh link as version 0.3 had it: also the notifications on its devices. */
const LinkKindV2 = LinkKindV1.evolve((edit) =>
	edit
		.addState("notify", bool())
		/** Turns the notifications on every device on or off. */
		.addMethod("setNotify", obj({ on: bool() }), nul())
		/** The device the caller's page is open on. */
		.addMethod("thisDevice", obj({}), ThisDevice)
		/** Sends the notifications to the caller's browser; the device is the one its sign-in was made for. */
		.addMethod("subscribe", Browser, nul())
		.addMethod("unsubscribe", obj({}), nul())
		.changeTick("manage", {
			gives: [
				...(["on", "status", "devices", "phonePage", "setOn", "pair", "remove"] as const),
				...(["notify", "setNotify", "thisDevice", "subscribe", "unsubscribe"] as const),
			],
		}),
);

/** The Iroh link: since version 3 also other people's devices; `devices` are the owner's alone. */
export const LinkKind = LinkKindV2.evolve((edit) =>
	edit
		/** Whether people may pair devices of their own, and those connect. */
		.addState("people", bool())
		.addState("peopleDevices", arr(PersonDevice, { max: DEVICES_MAX }))
		/** Lets people's own devices in or not; not, they are disconnected and stay paired. */
		.addMethod("setPeople", obj({ on: bool() }), nul())
		.changeTick("manage", {
			gives: [
				...(["on", "status", "devices", "phonePage", "setOn", "pair", "remove"] as const),
				...(["notify", "setNotify", "thisDevice", "subscribe", "unsubscribe"] as const),
				...(["people", "peopleDevices", "setPeople"] as const),
			],
		}),
);
