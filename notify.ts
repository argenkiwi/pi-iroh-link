// Notifications on the paired devices (`Notifications`, server code of this plugin only): the switch, one browser per
// device that asked for them, and the watch over Pi's sessions that sends them. By Web Push and not over the link: a
// phone's page, and the connection it holds, ends soon after the phone is put away.

import { setTimeout as sleep } from "node:timers/promises";
import {
	anyOf,
	arr,
	attention,
	bool,
	type Context,
	type Ctx,
	contribute,
	type FacetHost,
	int,
	invalid,
	method,
	nul,
	obj,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	reportError,
	SelectionList,
	type SelectionRow,
	SignInId,
	str,
	ThingId,
	touchedWithin,
	union,
	until,
	untilAborted,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Announcement, Announcements } from "./contract.server.ts";
import { Browser, DEVICES_MAX, DeviceId, ThisDevice } from "./contract.ts";
import { Link } from "./link.ts";
import { messages } from "./messages.ts";
import { irohLinkPlugin } from "./plugin.ts";
import { hasKeys, isPushService, newVapidKey, publicKeyOf, sendPush } from "./push.ts";
import { DEVICE_PROVIDER } from "./relay.ts";
import { type Ended, Turns } from "./turns.ts";

const DAY_MS = 24 * 60 * 60_000;
/** How long after the watch failed it starts again. */
const RETRY_MS = 30_000;

/** The sessions at work and those of the last days: one that ends a turn is still among them. */
const RecentSessions = irohLinkPlugin.selection("recent-sessions", {
	kinds: [SessionWorkspace],
	depth: "everything",
	where: anyOf(attention("working"), touchedWithin(2 * DAY_MS)),
	sort: [{ by: "touchedAt", dir: "desc" }],
});

/** What a device's service worker is sent: a session's turn that ended, or another plugin's notification. */
type Shown =
	| { readonly session: string; readonly name: string; readonly how: Ended["how"] }
	| { readonly name: string; readonly body: string; readonly tag: string; readonly path?: string };

/** The switch, the VAPID key's token in Secrets with its public half (`null`: none yet), each device's browser. */
const Stored = irohLinkPlugin.document("notifications", {
	schema: obj({
		on: bool(),
		key: union([obj({ thing: ThingId, token: str(), public: str() }), nul()]),
		browsers: arr(obj({ device: DeviceId, browser: Browser }), { max: DEVICES_MAX }),
	}),
	version: 1,
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ on: false, key: null, browsers: [] }),
});

/** The notifications: what the link's thing shows and changes. It checks no caller; the thing does (`server.ts`). */
export const Notifications = irohLinkPlugin.local("notifications-state", {
	version: 1,
	params: {},
	members: {
		on: bool(),
		/** Turns them on or off; their key is kept for `thing`. */
		setOn: method(obj({ on: bool(), thing: ThingId })),
		/** The paired device whose sign-in `signIn` is. */
		thisDevice: method(obj({ signIn: SignInId }), ThisDevice),
		subscribe: method(obj({ signIn: SignInId, browser: Browser })),
		unsubscribe: method(obj({ signIn: SignInId })),
		/** Drops what is kept of a device that was removed. */
		forget: method(obj({ device: DeviceId })),
		/** Sends another plugin's notification (`Announcements`). */
		announce: method(Announcement, obj({ sent: int({ min: 0 }) })),
	},
});

/** Serves `Notifications` on `host` and keeps it for the plugin's life. */
export function serveNotifications(host: FacetHost<PiRoamPrincipal>): void {
	serveSelections(host, [RecentSessions]);
	host.serve(Notifications, (_params, self) => {
		const stored = self.document(Stored);
		const link = self.get(Link, {});
		const secrets = self.get(Secrets, {});
		const signIns = self.get(SignIns, {});

		const isPaired = (device: string) => link.devices.value.some(({ id }) => id === device);

		/** The paired device sign-in `signIn` was made for: Pi honours it on that device's requests alone. */
		const deviceOf = async (signIn: SignInId, ctx: Context): Promise<string | undefined> => {
			for (const { id: subject } of link.devices.value) {
				let after: string | undefined;
				do {
					const from = after === undefined ? {} : { after };
					const page = await signIns.rows.ofIdentity.page({ provider: DEVICE_PROVIDER, subject }, 100, ctx, from);
					if (page.items.some((row) => row.signIn === signIn)) return subject;
					after = page.next;
				} while (after !== undefined);
			}
			return undefined;
		};

		const forget = (device: string, ctx: Context, endpoint?: string) =>
			stored.change((draft) => {
				draft.browsers = draft.browsers.filter(
					(each) => each.device !== device || (endpoint !== undefined && each.browser.endpoint !== endpoint),
				);
			}, ctx);

		/** Sends `shown`, about `about`, to every device that asked: how many took it; one device's failure is its own. */
		const sendAll = async (shown: Shown, about: string, ctx: Context): Promise<number> => {
			const { on, key, browsers } = stored.value;
			if (!on || key === null) return 0;
			const text = JSON.stringify(shown);
			let took = 0;
			await withSecret(
				secrets,
				{ thing: key.thing, token: key.token },
				async (secret) => {
					const send = async ({ device, browser }: (typeof browsers)[number]) => {
						if (!isPaired(device)) return;
						if ((await sendPush(browser, text, about, secret)) === "sent") took += 1;
						else await forget(device, ctx, browser.endpoint);
					};
					const sent = await Promise.allSettled(browsers.map(send));
					for (const each of sent)
						if (each.status === "rejected")
							reportError("iroh-link: a notification was not sent", each.reason, ctx);
				},
				ctx,
			);
			return took;
		};

		/** Tells every device that asked of `turn`. */
		const tell = ({ session, name, how }: Ended, ctx: Context) =>
			sendAll({ session, name: name.slice(0, 200), how }, session, ctx);

		/** Watches Pi's sessions until `running` ends, holding their list in `ctx`. */
		const watch = async (ctx: Ctx<PiRoamPrincipal>, running: Context) => {
			const turns = new Turns((turn) => {
				tell(turn, running).catch((error) => {
					if (!running.abortSignal?.aborted) reportError("iroh-link: the notifications", error, ctx);
				});
			});
			const list = await ctx.get(SelectionList, {
				screen: irohLinkPlugin.id("notifications"),
				selection: RecentSessions.name,
				workspace: PI_WORKSPACE,
			});
			try {
				// All of them: a window's end moves, and a session moving out of it would look archived.
				const followed = await list.list.watch(running);
				const read = async () => {
					if (followed.value.moreAfter) await list.more(running);
					else turns.read(followed.value.rows.map(sessionRow));
				};
				followed.start(read);
				try {
					await read();
					await untilAborted(running);
				} finally {
					await followed.stop();
				}
			} finally {
				turns.stop();
				list.release();
			}
		};

		const active = self.derive([stored, link.on], ([now, linked]) => now.on && linked);
		self.onLive(async (ctx) => {
			while (!ctx.abortSignal?.aborted) {
				const stop = new AbortController();
				let watching: Promise<void> | undefined;
				try {
					await until(active, (now) => now, ctx);
					watching = watch(ctx, withAbortSignal(stop.signal, ctx)).catch(async (error) => {
						if (stop.signal.aborted || ctx.abortSignal?.aborted) return;
						reportError("iroh-link: watching the sessions", error, ctx);
						await sleep(RETRY_MS, undefined, { signal: stop.signal }).catch(() => {});
					});
					await Promise.race([until(active, (now) => !now, ctx), watching]);
				} catch {
					// The object ended.
					return;
				} finally {
					stop.abort();
					await watching;
				}
			}
		});

		return {
			on: self.derive([stored], ([now]) => now.on),
			setOn: async ({ on, thing }, ctx) => {
				let made: { thing: ThingId; token: string; public: string } | undefined;
				if (on && stored.value.key === null) {
					const secret = newVapidKey();
					const shown = publicKeyOf(secret);
					made = { thing, token: await secrets.put({ thing, value: secret }, ctx), public: shown };
					secret.fill(0);
				}
				await stored.change((draft) => {
					draft.on = on;
					// Two owners turning them on at once: the first key stays.
					if (made !== undefined && draft.key === null) draft.key = made;
				}, ctx);
				return null;
			},
			thisDevice: async ({ signIn }, ctx) => {
				const device = await deviceOf(signIn, ctx);
				const kept = stored.value.browsers.find((each) => each.device === device);
				return {
					device: device ?? null,
					key: stored.value.key?.public ?? null,
					endpoint: kept?.browser.endpoint ?? null,
				};
			},
			subscribe: async ({ signIn, browser }, ctx) => {
				const device = await deviceOf(signIn, ctx);
				if (device === undefined) throw refused("notDevice");
				if (!isPushService(browser.endpoint) || !hasKeys(browser)) throw refused("unknownPush");
				await stored.change((draft) => {
					const others = draft.browsers.filter((each) => each.device !== device && isPaired(each.device));
					draft.browsers = [...others, { device, browser }];
				}, ctx);
				return null;
			},
			unsubscribe: async ({ signIn }, ctx) => {
				const device = await deviceOf(signIn, ctx);
				if (device !== undefined) await forget(device, ctx);
				return null;
			},
			forget: async ({ device }, ctx) => {
				await forget(device, ctx);
				return null;
			},
			// `name`: a device whose worker is older shows the title at least.
			announce: async ({ title, body, tag, path }, ctx) => ({
				sent: await sendAll(
					{ name: title, body, tag, ...(path === undefined ? {} : { path }) },
					`announcement ${tag}`,
					ctx,
				),
			}),
		};
	});
	host.serve(
		Announcements,
		(_params, self) => {
			const notifications = self.get(Notifications, {});
			return { announce: (args, ctx) => notifications.announce(args, ctx) };
		},
		{ accepts: { 1: { methods: { announce: { args: (old) => old } } } } },
	);
	contribute(host, irohLinkPlugin.id("notifications-holder"), (self) => {
		self.get(Notifications, {});
	});
}

const refused = (key: "notDevice" | "unknownPush") =>
	invalid("args", `iroh-link: no notifications there (${key})`, { message: messages.message(key) });

function sessionRow({ row, name, summary }: SelectionRow) {
	return { row, name, summary: summary as SessionSummary | null };
}
