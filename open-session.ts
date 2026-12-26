// Opens what a tapped notification is about in the tab that is open already: `pi-iroh`'s service worker
// (`connector/push-sw.js`) controls no page of Pi's, so it can't move one and asks it to. On a phone the link page does it.

import { navigate } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { ARRIVAL } from "./arrival.ts";
import { SCOPE } from "./this-device.ts";

/** Hears the worker for the page's life; draws nothing. */
export function OpenSessionHold(): null {
	useEffect(() => {
		if (!("serviceWorker" in navigator)) return;
		const workers = navigator.serviceWorker;
		const heard = ({ data, ports }: MessageEvent) => {
			const path: unknown = data?.piIrohOpen;
			// Within Pi alone, whoever asks.
			if (typeof path !== "string" || !(/^\/(at\/w\/[^/?#\\]+)?$/.test(path) || ARRIVAL.test(path))) return;
			if (path !== "/") navigate(path);
			ports[0]?.postMessage(true);
		};
		workers.addEventListener("message", heard);
		// No page is in its scope, so nothing else has the browser look for a newer one.
		void workers
			.getRegistration(SCOPE)
			.then((worker) => (worker?.scope.endsWith(SCOPE) ? worker.update() : undefined))
			.catch(() => {});
		return () => workers.removeEventListener("message", heard);
	}, []);
	return null;
}
