// The browser's side of notifications: its permission and its subscription. Pi's own service worker shows none, so they
// come to the link's: on a phone the link page's (`web-client/site/sw.js`), on a computer the one `pi-iroh` serves
// (`connector/push-sw.js`), beside Pi's and with nothing of Pi's page to answer.

import type { Browser } from "./contract.ts";

const WORKER = "/__pi-iroh/push-sw.js";
/** What `pi-iroh`'s worker is registered for: none of Pi's pages. */
export const SCOPE = "/__pi-iroh/";

/** Why this browser gets no notifications: the user's or their browser's no, no Web Push here, or an old client. */
export type NoPush = "blocked" | "unsupported" | "outdated";

/** The link page around this one (`web-client/site/__link/shell.js`), if any; `push`: its worker shows notifications. */
type LinkPage = { readonly push?: true };

/** Whether this browser can show notifications at all. */
export function supported(): boolean {
	return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** Subscribes this browser with the Pi's public key `key`, asking the user first; call it from their click. */
export async function subscribeHere(key: string): Promise<Browser | NoPush> {
	if (!supported()) return "unsupported";
	// First of all: a browser asks only right after a click.
	if ((await Notification.requestPermission()) !== "granted") return "blocked";
	const worker = await pushWorker();
	if (worker === undefined) return "outdated";
	const wanted = bytesOf(key);
	const before = await worker.pushManager.getSubscription();
	// One made for another Pi's key takes nothing of this one's.
	if (before !== null && !same(before.options.applicationServerKey, wanted)) await before.unsubscribe();
	const made = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
	const { endpoint, keys } = made.toJSON();
	if (endpoint === undefined || keys?.p256dh === undefined || keys.auth === undefined) return "unsupported";
	return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

/** Where this browser's notifications go now; `undefined` when it takes none. */
export async function subscribedHere(): Promise<string | undefined> {
	if (!supported() || Notification.permission !== "granted") return undefined;
	const worker = await navigator.serviceWorker.getRegistration(linkPage() === undefined ? SCOPE : "/");
	return (await worker?.pushManager.getSubscription())?.endpoint;
}

/** Ends this browser's subscription. */
export async function unsubscribeHere(): Promise<void> {
	if (!supported()) return;
	const worker = await navigator.serviceWorker.getRegistration(linkPage() === undefined ? SCOPE : "/");
	await (await worker?.pushManager.getSubscription())?.unsubscribe();
}

/** The link page around this one, when Pi is shown in it. */
export function linkPage(): LinkPage | undefined {
	try {
		return (window.top as (Window & { piIrohLink?: LinkPage }) | null)?.piIrohLink;
	} catch {
		// Framed by another origin.
		return undefined;
	}
}

/** The worker showing the notifications, running; `undefined` when this device's side is too old to have one. */
async function pushWorker(): Promise<ServiceWorkerRegistration | undefined> {
	const page = linkPage();
	if (page !== undefined) return page.push === true ? navigator.serviceWorker.ready : undefined;
	const registered = await navigator.serviceWorker.register(WORKER, { scope: SCOPE }).catch(() => undefined);
	const starting = registered?.installing ?? registered?.waiting;
	if (registered === undefined || registered.active !== null || !starting) return registered;
	await new Promise<void>((resolve) => {
		starting.addEventListener("statechange", () => {
			if (starting.state === "activated" || starting.state === "redundant") resolve();
		});
	});
	return registered;
}

function bytesOf(text: string): Uint8Array<ArrayBuffer> {
	const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
	return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

function same(kept: ArrayBuffer | null, wanted: Uint8Array): boolean {
	if (kept === null || kept.byteLength !== wanted.length) return false;
	return new Uint8Array(kept).every((byte, at) => byte === wanted[at]);
}
