// A person's own devices on the Iroh link: this plugin's facets' alone, no other plugin's API.

import { arr, bool, method, obj, Server } from "@earendil-works/pi-roam/v1";
import { Device, DeviceId, PairingCode, PERSON_DEVICES_MAX, PhonePage } from "./contract.ts";
import { irohLinkPlugin } from "./plugin.ts";

/**
 * The caller's own devices: each comes in as them, with their roles and no more. A person's only, one object per person;
 * `open`: whether one can be paired now (an owner lets people, and the link is up).
 */
export const MyDevices = irohLinkPlugin.remote("my-devices", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { open: bool(), devices: arr(Device, { max: PERSON_DEVICES_MAX }), phonePage: PhonePage },
	methods: {
		/** Makes a new pairing code of the caller's, ending their one before. */
		pair: method(obj({}), PairingCode),
		/** Unpairs a device of the caller's; another's is left alone. */
		remove: method(obj({ device: DeviceId })),
	},
});
