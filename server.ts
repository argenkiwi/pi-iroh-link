// The Iroh link on the server: the link itself (`link.ts`) and its thing, whose every change is an owner's.

import { type Ctx, defineFacet, forbidden, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { callerKey, OwnerAccess, thingServer } from "@earendil-works/pi-roam/v1/server";
import { LinkKind } from "./contract.ts";
import { Link, serveLink } from "./link.ts";
import { messages } from "./messages.ts";

export default defineFacet((host) => {
	serveLink(host);
	thingServer(host, LinkKind, {
		implement: ({ thing, caller, self }) => {
			const link = self.get(Link, {});
			/** Refuses anyone but an owner: an Admin who paired a device would come in as the owner. */
			const ownerOnly = async (ctx: Ctx<PiRoamPrincipal>) => {
				const refused = forbidden("iroh-link: only an owner may", { message: messages.message("ownerOnly") });
				if (caller.kind !== "person") throw refused;
				const key = callerKey({ kind: "person", person: caller.person, name: "" });
				if (!(await ctx.get(OwnerAccess, { callerKey: key })).owner.value) throw refused;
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
				pair: async (args, ctx) => {
					await ownerOnly(ctx);
					return link.pair(args, ctx);
				},
				remove: async (args, ctx) => {
					await ownerOnly(ctx);
					return link.remove(args, ctx);
				},
			};
		},
	});
});
