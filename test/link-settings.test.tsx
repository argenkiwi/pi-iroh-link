// The link's Settings part in a page of a real browser, on a link standing in for the server's: the switch, a device
// removed after a question, the pairing command, and nothing to press when shown read only.

import assert from "node:assert/strict";
import { it } from "node:test";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import type { ThingSettingsProps } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { useState } from "react";
import { type Browser, type Device, LinkKind, type LinkStatus, type ThisDevice } from "../contract.ts";
import { LinkSettings, type SETTINGS_READ } from "../link-settings.tsx";
import { OpenSessionHold } from "../open-session.ts";

type Props = ThingSettingsProps<typeof LinkKind, typeof SETTINGS_READ>;

const pi = ids.workspace("pi");
const link = ids.thing("link", LinkKind);
const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };
const PHONE: Device = { id: "a".repeat(64), name: "Phone", pairedAt: 0 as EpochMs, connected: true };

type SettingsProps = {
	readonly readOnly: boolean;
	readonly device: ThisDevice;
	readonly subscribed: (Browser | null)[];
};

/** The part on a link held in the page: a real one would start iroh, and only a paired device's page has a device. */
function Settings({ readOnly, device, subscribed }: SettingsProps) {
	const [on, setOn] = useState(false);
	const [notify, setNotify] = useState(false);
	const [devices, setDevices] = useState<readonly Device[]>([PHONE]);
	const status: LinkStatus = { state: on ? "online" : "off" };
	const manage = {
		setOn: async (args: { on: boolean }) => setOn(args.on),
		pair: async () => ({ code: "endpointabc.secret", expiresAt: 0 as EpochMs }),
		remove: async (args: { device: string }) => setDevices((all) => all.filter(({ id }) => id !== args.device)),
		setNotify: async (args: { on: boolean }) => setNotify(args.on),
		thisDevice: async () => device,
		subscribe: async (browser: Browser) => void subscribed.push(browser),
		unsubscribe: async () => void subscribed.push(null),
	};
	const data = { on, status, devices, phonePage: "https://link.example/#pair=", notify };
	const held = { data, can: { manage } } as unknown as Props["held"];
	return <LinkSettings held={held} readOnly={readOnly} kept={null} route={NO_ROUTE} thing={link} workspace={pi} />;
}

async function open(readOnly = false, device: ThisDevice = { device: null, key: null, endpoint: null }) {
	const subscribed: (Browser | null)[] = [];
	const page = await componentPage({ as: "owner" });
	page.render(<Settings device={device} readOnly={readOnly} subscribed={subscribed} />);
	await page.screen.findByText("Phone");
	return { ...page, subscribed };
}

it("offers pairing only while on, and shows the command to run", async () => {
	const { screen, user } = await open();
	assert.equal(screen.queryByRole("button", { name: "Pair a device" }), null);
	await user.click(screen.getByRole("switch", { name: /^Allow paired devices/ }));
	await user.click(await screen.findByRole("button", { name: "Pair a device" }));
	await screen.findByText("pi-iroh pair endpointabc.secret");
	await user.click(screen.getByRole("switch", { name: /^Allow paired devices/ }));
	await waitFor(() => assert.equal(screen.queryByText(/pi-iroh pair/), null));
});

it("shows a phone's code to scan, in place of the command", async () => {
	const { screen, user } = await open();
	await user.click(screen.getByRole("switch", { name: /^Allow paired devices/ }));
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

const HERE = { name: /^Notifications on this device/ };
const PUSH = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "p", auth: "a" } };

/** A browser that answers a request for its permission with `permission`; what its push worker was asked. */
function browser(permission: NotificationPermission) {
	const asked: string[] = [];
	const subscription = {
		endpoint: PUSH.endpoint,
		options: { applicationServerKey: null },
		toJSON: () => PUSH,
		unsubscribe: async () => asked.push("unsubscribe"),
	};
	let kept: typeof subscription | null = null;
	const registration = {
		active: {},
		installing: null,
		waiting: null,
		pushManager: {
			getSubscription: async () => kept,
			subscribe: async () => {
				asked.push("subscribe");
				kept = subscription;
				return subscription;
			},
		},
	};
	Object.assign(window, { PushManager: class {} });
	const Asked = Object.assign(class {}, { permission, requestPermission: async () => permission });
	Object.assign(window, { Notification: Asked });
	Object.assign(globalThis, { Notification: Asked });
	Object.defineProperty(navigator, "serviceWorker", {
		configurable: true,
		value: {
			register: async (url: string) => {
				asked.push(url);
				return registration;
			},
			getRegistration: async () => registration,
			addEventListener: () => {},
			removeEventListener: () => {},
		},
	});
	return asked;
}

const PAIRED = { device: PHONE.id, key: "BAAA", endpoint: null };

it("offers a paired device its own notifications once they are on, and subscribes its browser", async () => {
	const on = await open(false, PAIRED);
	const asked = browser("granted");
	assert.equal(on.screen.queryByRole("switch", HERE), null);
	await on.user.click(on.screen.getByRole("switch", { name: /^Notify paired devices/ }));
	await on.user.click(await on.screen.findByRole("switch", HERE));
	await waitFor(() => assert.equal(on.subscribed.length, 1));
	assert.deepEqual(on.subscribed, [{ endpoint: PUSH.endpoint, p256dh: "p", auth: "a" }]);
	assert.deepEqual(asked, ["/__pi-iroh/push-sw.js", "subscribe"]);
	await waitFor(() => assert.equal(on.screen.getByRole("switch", HERE).getAttribute("aria-checked"), "true"));
	await on.user.click(on.screen.getByRole("switch", HERE));
	await waitFor(() => assert.deepEqual([on.subscribed.at(-1), asked.at(-1)], [null, "unsubscribe"]));
});

it("says so when the browser blocks notifications, and subscribes nothing", async () => {
	const on = await open(false, PAIRED);
	browser("denied");
	await on.user.click(on.screen.getByRole("switch", { name: /^Notify paired devices/ }));
	await on.user.click(await on.screen.findByRole("switch", HERE));
	await on.screen.findByText(/blocks notifications/);
	assert.deepEqual(on.subscribed, []);
});

it("offers no device's notifications on a page that came without the link", async () => {
	const { screen, user } = await open();
	await user.click(screen.getByRole("switch", { name: /^Notify paired devices/ }));
	await waitFor(() =>
		assert.equal(screen.getByRole("switch", { name: /^Notify paired devices/ }).getAttribute("aria-checked"), "true"),
	);
	assert.equal(screen.queryByRole("switch", HERE), null);
});

it("goes to a tapped notification's session in the open tab, and nowhere else", async () => {
	const heard = new Set<(event: unknown) => void>();
	const workers = {
		addEventListener: (_type: string, on: (event: unknown) => void) => heard.add(on),
		removeEventListener: (_type: string, on: (event: unknown) => void) => heard.delete(on),
		getRegistration: async () => undefined,
	};
	const on = await open();
	Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: workers });
	on.render(<OpenSessionHold />);
	await waitFor(() => assert.equal(heard.size, 1));
	const answers: unknown[] = [];
	const ask = (piIrohOpen: unknown) => {
		const ports = [{ postMessage: (answer: unknown) => answers.push(answer) }];
		for (const on of heard) on({ data: { piIrohOpen }, ports });
	};
	const before = location.href;
	for (const bad of ["//evil.example", "https://evil.example", "/at/w/a/../b", "/x/y", 1]) ask(bad);
	assert.deepEqual([answers, location.href], [[], before]);
	ask("/at/w/s1");
	assert.deepEqual(answers, [true]);
	assert.equal(location.pathname, "/at/w/s1");
	ask("/at/w/w1/t/t1/-/42?view=acme.cam.camera");
	assert.deepEqual(answers, [true, true]);
	assert.equal(location.pathname + location.search, "/at/w/w1/t/t1/-/42?view=acme.cam.camera");
});
