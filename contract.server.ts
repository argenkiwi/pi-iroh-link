// What other plugins' server code may ask of the link: a notification of their own on the paired devices.

import { evolve, int, method, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { ARRIVAL } from "./arrival.ts";
import { irohLinkPlugin } from "./plugin.ts";

const said = { title: str({ min: 1, max: 200 }), body: str({ max: 500 }), tag: str({ min: 1, max: 100 }) };

/**
 * A notification: its title and text, and what it is about (`tag`): a newer one with the same tag replaces it. `path` is
 * what a tap opens, an arrival address of Pi's (`/at/w/<workspace>/t/<thing>/-/<piece>?view=<view>`); without it, Pi.
 */
export const Announcement = obj({ ...said, path: opt(str({ max: 500, pattern: ARRIVAL.source })) });

const AnnouncementsV1 = irohLinkPlugin.local("announcements", {
	version: 1,
	params: {},
	members: {
		/** Sends one now; `sent`: how many devices' push services took it, 0 while notifications are off. */
		announce: method(obj(said), obj({ sent: int({ min: 0 }) })),
	},
});

/**
 * Sends notifications to the paired devices that asked for them. Server code only: it checks no caller. Version 2 added
 * `path`; a plugin with version 1 is still served.
 */
export const Announcements = evolve(AnnouncementsV1, (e) => e.args("announce", Announcement));
