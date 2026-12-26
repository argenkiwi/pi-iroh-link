// What other plugins' server code may ask of the link: a notification of their own on the paired devices.

import { int, method, obj, str } from "@earendil-works/pi-roam/v1";
import { irohLinkPlugin } from "./plugin.ts";

/** A notification: its title and text, and what it is about (`tag`): a newer one with the same tag replaces it. */
export const Announcement = obj({
	title: str({ min: 1, max: 200 }),
	body: str({ max: 500 }),
	tag: str({ min: 1, max: 100 }),
});

/** Sends notifications to the paired devices that asked for them. Server code only: it checks no caller. */
export const Announcements = irohLinkPlugin.local("announcements", {
	version: 1,
	params: {},
	members: {
		/** Sends one now; `sent`: how many devices' push services took it, 0 while notifications are off. */
		announce: method(Announcement, obj({ sent: int({ min: 0 }) })),
	},
});
