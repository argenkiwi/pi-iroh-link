// The Iroh link on the page: its title, icon and Settings part, a person's own devices, and a tapped notification's session. It has no view of its own.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { PublicIcon, pageHold, thingPage } from "@earendil-works/pi-roam/v1/web";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { LinkKind } from "./contract.ts";
import { LinkSettings, SETTINGS_READ } from "./link-settings.tsx";
import { messages } from "./messages.ts";
import { MyDevices } from "./my-devices.tsx";
import { OpenSessionHold } from "./open-session.ts";

export default defineFacet((_host, self) => {
	thingPage(self, LinkKind, {
		title: messages.message("kindTitle"),
		icon: PublicIcon,
		views: [],
		configuration: true,
		settings: { component: LinkSettings, read: SETTINGS_READ },
	});
	preferenceSection(self, {
		name: "iroh-devices",
		title: messages.message("myDevices"),
		icon: PublicIcon,
		component: MyDevices,
	});
	pageHold(self, OpenSessionHold);
	self.contribute(Translations, messages.translations);
});
