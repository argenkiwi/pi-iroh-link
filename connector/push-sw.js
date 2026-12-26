// Shows Pi's notifications on a computer: a service worker `pi-iroh connect` serves itself (`connector.mjs`), beside
// Pi's own, which shows none. It answers no requests. Its browser wakes it; `pi-iroh` need not run for that.
// `web-client/site/sw.js` does the same on a phone.

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => event.waitUntil(show(event.data?.json() ?? {})));

async function show(said) {
	const { session, name, how, body, tag, path } = said;
	// Another plugin's notification says what no page of Pi's shows: it comes also while Pi is on screen.
	if (body === undefined) {
		const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
		if (pages.some(({ visibilityState }) => visibilityState === "visible")) return;
	}
	const text = body ?? (how === "failed" ? "Failed" : "Finished, or waiting for you");
	const about = tag === undefined ? session : `announcement ${tag}`;
	await self.registration.showNotification(name || "Pi", {
		body: text,
		tag: about,
		renotify: true,
		data: { session, path },
	});
}

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	event.waitUntil(open(event.notification.data ?? {}));
});

/** How long a tab may take to answer: a browser lets a tap open or focus something for a moment only. */
const ANSWER_MS = 500;

/**
 * Shows `session`, or what another plugin's notification leads to (`at`; without one, Pi), in the tab used last, else
 * the next that answers (`open-session.ts`), else in a new one.
 */
async function open({ session, path: at }) {
	const path = session ? `/at/w/${encodeURIComponent(session)}` : (at ?? "/");
	const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
	for (const page of pages) {
		// Asked before it is focused: focusing uses the tap up, and a tab asleep, or of an older Pi, can't move.
		if (page.frameType === "top-level" && (await moved(page, path))) return page.focus();
	}
	return self.clients.openWindow(path);
}

/** Whether `page` says it went to `path`. */
function moved(page, path) {
	return new Promise((resolve) => {
		const { port1, port2 } = new MessageChannel();
		const done = (answer) => {
			clearTimeout(timer);
			port1.close();
			resolve(answer);
		};
		const timer = setTimeout(done, ANSWER_MS, false);
		port1.onmessage = ({ data }) => done(data === true);
		page.postMessage({ piIrohOpen: path }, [port2]);
	});
}
