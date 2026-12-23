// The link's Settings part on page stand-ins: the switch, a device removed after a question, the pairing command, and
// nothing to press when shown read only.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type EpochMs } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { type Device, LinkKind, type LinkStatus } from "../contract.ts";
import { LinkSettings, SETTINGS_READ } from "../link-settings.tsx";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const link = ids.thing("link", LinkKind);
const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };
const PHONE: Device = { id: "a".repeat(64), name: "Phone", pairedAt: 0 as EpochMs, connected: true };

function Settings({ readOnly }: { readonly readOnly: boolean }) {
	const hold = useThing(LinkKind, pi, link, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<LinkSettings held={hold.held} readOnly={readOnly} kept={null} route={NO_ROUTE} thing={link} workspace={pi} />
	) : null;
}

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

async function open(readOnly = false) {
	const on = standInValue<boolean>(false);
	const status = standInValue<LinkStatus>({ state: "off" });
	const devices = standInValue<Device[]>([PHONE]);
	const phonePage = standInValue<string | null>("https://link.example/#pair=");
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: link, kind: LinkKind.name, name: "Iroh link", ticks: ["manage"] }],
			},
			serve: [
				standIn(LinkKind, ({ self }) => ({
					on: () => on.watch(self),
					status: () => status.watch(self),
					devices: () => devices.watch(self),
					phonePage: () => phonePage.watch(self),
					setOn: async (args) => {
						on.set(args.on);
						status.set({ state: args.on ? "online" : "off" });
						return null;
					},
					pair: async () => ({ code: "endpointabc.secret", expiresAt: 0 as EpochMs }),
					remove: async ({ device }) => {
						devices.set(devices.value.filter(({ id }) => id !== device));
						return null;
					},
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "leandro.iroh-link", facet: web }],
			address: `/w/${pi}`,
		},
		context,
	);
	page.render(<Settings readOnly={readOnly} />);
	await page.screen.findByText("Phone");
	return page;
}

it("offers pairing only while on, and shows the command to run", async () => {
	const { screen, user } = await open();
	assert.equal(screen.queryByRole("button", { name: "Pair a device" }), null);
	await user.click(screen.getByRole("switch"));
	await user.click(await screen.findByRole("button", { name: "Pair a device" }));
	await screen.findByText("pi-iroh pair endpointabc.secret");
	await user.click(screen.getByRole("switch"));
	await waitFor(() => assert.equal(screen.queryByText(/pi-iroh pair/), null));
});

it("shows a phone's code to scan, in place of the command", async () => {
	const { screen, user } = await open();
	await user.click(screen.getByRole("switch"));
	await user.click(await screen.findByRole("button", { name: "Pair a phone" }));
	const code = await screen.findByRole("img", { name: "Pairing code for a phone" });
	const shown = code.closest("[data-iroh-link-phone]");
	assert.equal(shown?.getAttribute("data-iroh-link-phone"), "https://link.example/#pair=endpointabc.secret");
	await user.click(screen.getByRole("button", { name: "Pair a device" }));
	await screen.findByText("pi-iroh pair endpointabc.secret");
	assert.equal(screen.queryByRole("img", { name: "Pairing code for a phone" }), null);
});

it("removes a device after asking", async () => {
	const { screen, user } = await open();
	await user.click(screen.getByRole("button", { name: "Remove Phone" }));
	await user.click(await screen.findByRole("button", { name: "Remove" }));
	await screen.findByText("None yet.");
});

it("shows the state and no control when read only", async () => {
	const { screen } = await open(true);
	assert.equal(screen.queryByRole("button", { name: "Remove Phone" }), null);
	assert.equal(screen.queryByRole("button", { name: "Pair a device" }), null);
});
