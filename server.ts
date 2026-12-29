// The Iroh link on the server: the link itself (`link.ts`), its notifications (`notify.ts`) and their thing, whose every change is an owner's.

import {
	type Ctx,
	defineFacet,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	type SignInId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, OwnerAccess, thingServer } from "@earendil-works/pi-roam/v1/server";
import { LinkKind } from "./contract.ts";
import { Link, serveLink } from "./link.ts";
import { messages } from "./messages.ts";
import { Notifications, serveNotifications } from "./notify.ts";

export default defineFacet((host) => {
	serveLink(host);
	serveNotifications(host);
	thingServer(host, LinkKind, {
		implement: ({ thing, caller, self }) => {
			const link = self.get(Link, {});
			const notifications = self.get(Notifications, {});
			/** Refuses anyone but an owner: an Admin who paired a device would come in as the owner. */
			const ownerOnly = async (ctx: Ctx<PiRoamPrincipal>) => {
				const refused = forbidden("iroh-link: only an owner may", { message: messages.message("ownerOnly") });
				if (caller.kind !== "person") throw refused;
				const key = callerKey({ kind: "person", person: caller.person, name: "" });
				if (!(await ctx.get(OwnerAccess, { callerKey: key })).owner.value) throw refused;
			};
			/** The sign-in an owner's call came with: a paired device's is that device's alone. */
			const signInOf = async (ctx: Ctx<PiRoamPrincipal>): Promise<SignInId | undefined> => {
				await ownerOnly(ctx);
				const { principal } = ctx;
				return principal?.kind === "person" ? principal.signIn : undefined;
			};
			return {
				on: () => link.on,
				status: () => link.status,
				devices: () => link.devices,
				phonePage: () => link.phonePage,
				setOn: async ({ on }, ctx) => {
					await ownerOnly(ctx);
					return link.setOn({ on, thing }, ctx);
				},
				people: () => link.people,
				peopleDevices: () => link.peopleDevices,
				setPeople: async (args, ctx) => {
					await ownerOnly(ctx);
					return link.setPeople(args, ctx);
				},
				pair: async (_args, ctx) => {
					await ownerOnly(ctx);
					return link.pair({ person: null }, ctx);
				},
				remove: async (args, ctx) => {
					await ownerOnly(ctx);
					await link.remove(args, ctx);
					return notifications.forget(args, ctx);
				},
				notify: () => notifications.on,
				setNotify: async ({ on }, ctx) => {
					await ownerOnly(ctx);
					return notifications.setOn({ on, thing }, ctx);
				},
				thisDevice: async (_args, ctx) => {
					const signIn = await signInOf(ctx);
					if (signIn === undefined) return { device: null, key: null, endpoint: null };
					return notifications.thisDevice({ signIn }, ctx);
				},
				subscribe: async (browser, ctx) => {
					const signIn = await signInOf(ctx);
					if (signIn === undefined)
						throw invalid("args", "iroh-link: no sign-in", { message: messages.message("notDevice") });
					return notifications.subscribe({ signIn, browser }, ctx);
				},
				unsubscribe: async (_args, ctx) => {
					const signIn = await signInOf(ctx);
					return signIn === undefined ? null : notifications.unsubscribe({ signIn }, ctx);
				},
			};
		},
	});
});
