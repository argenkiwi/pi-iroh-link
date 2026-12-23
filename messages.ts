// The plugin's texts people read.

import { irohLinkPlugin } from "./plugin.ts";

export const messages = irohLinkPlugin.messages({
	en: {
		kindTitle: "Iroh link",
		tickManage: "Manage",
		signInTitle: "Paired device (iroh)",
		help: "Opens this Pi from your other devices over an encrypted iroh connection, direct where the network allows it.",
		switch: "Allow paired devices to connect",
		off: "Off",
		starting: "Starting…",
		local: "On, without a relay: devices on other networks may not reach it",
		online: "On",
		failed: (why: string) => `Not working, trying again: ${why}`,
		devices: "Paired devices",
		none: "None yet.",
		connected: "Connected",
		notConnected: "Not connected",
		pair: "Pair a device",
		pairHelp: "On the other device, run this within 10 minutes. It works once.",
		pairPhone: "Pair a phone",
		phoneHelp: (time: string) => `Scan this with the phone's camera before ${time}. It works once.`,
		phoneCode: "Pairing code for a phone",
		copy: "Copy",
		copied: "Copied",
		remove: (name: string) => `Remove ${name}`,
		removeTitle: (name: string) => `Remove ${name}?`,
		removeText: "It is disconnected and signed out at once. To use it again, pair it again.",
		removeAct: "Remove",
		ownerNote: "A paired device opens this Pi as you, its owner, with everything your agents can do.",
		ownerOnly: "Only an owner of this Pi may change the Iroh link.",
		turnOnFirst: "Turn the link on first.",
		tooMany: "At most 32 paired devices: remove one first.",
	},
});
