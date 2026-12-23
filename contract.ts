// The Iroh link (`leandro.iroh-link.link`), one per Pi: its switch, how it stands, its paired devices. People's alone
// (no agent holds it), and every change is an owner's, since a paired device comes in as the owner.

import { arr, bool, EpochMs, method, nul, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { irohLinkPlugin } from "./plugin.ts";

/** At most this many paired devices. */
export const DEVICES_MAX = 32;

/** A device's id: its iroh public key. */
export const DeviceId = str({ pattern: "^[0-9a-f]{64}$" });

/** A paired device, and whether it is connected now. */
export const Device = obj({ id: DeviceId, name: str({ max: 100 }), pairedAt: EpochMs, connected: bool() });

/** A paired device (see `Device`). */
export type Device = Static<typeof Device>;

/** How the link stands: `local` is up without a relay so far; `failed` says why in `detail` and tries again. */
export const LinkStatus = obj({ state: oneOf("off", "starting", "local", "online", "failed"), detail: opt(str()) });

/** How the link stands (see `LinkStatus`). */
export type LinkStatus = Static<typeof LinkStatus>;

/** A one-time pairing code and when it ends. */
export const PairingCode = obj({ code: str(), expiresAt: EpochMs });

/** Where a phone pairs: the link page's address up to the pairing code, which goes at its end; `null`: none is set. */
export const PhonePage = union([str(), nul()]);

/** The Iroh link. */
export const LinkKind = irohLinkPlugin.thing("link", {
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
