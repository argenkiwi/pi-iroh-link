// Shows Pi's notifications on a computer: a service worker `pi-iroh connect` serves itself (`connector.mjs`), beside
// Pi's own, which shows none. It answers no requests. Its browser wakes it; `pi-iroh` need not run for that.
// `web-client/site/sw.js` does the same on a phone.

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => event.waitUntil(show(event.data?.json() ?? {})));

async function show({ session, name, how }) {
	const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
	if (pages.some(({ visibilityState }) => visibilityState === "visible")) return;
	const body = how === "failed" ? "Failed" : "Finished, or waiting for you";
	await self.registration.showNotification(name || "Pi", { body, tag: session, renotify: true, data: { session } });
}

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const { session } = event.notification.data ?? {};
	event.waitUntil(self.clients.openWindow(session ? `/at/w/${encodeURIComponent(session)}` : "/"));
});
