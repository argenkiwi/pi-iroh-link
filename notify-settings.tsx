// The notifications in the link's Settings part: the switch for every device, and on a paired device its own.

import { RowList, RowNote, SwitchRow, type useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Browser, ThisDevice } from "./contract.ts";
import { messages } from "./messages.ts";
import { type NoPush, subscribedHere, subscribeHere, unsubscribeHere } from "./this-device.ts";

type Action = ReturnType<typeof useAction>;
type Ctx = Parameters<Parameters<Action["run"]>[0]>[0];

/** What the part calls of the link's thing. */
type Manage = {
	setNotify(args: { on: boolean }, ctx: Ctx): Promise<unknown>;
	thisDevice(args: Record<never, never>, ctx: Ctx): Promise<ThisDevice>;
	subscribe(browser: Browser, ctx: Ctx): Promise<unknown>;
	unsubscribe(args: Record<never, never>, ctx: Ctx): Promise<unknown>;
};

const WHY = { blocked: "notifyBlocked", unsupported: "notifyUnsupported", outdated: "notifyOutdated" } as const;

export function NotifySettings({
	action,
	manage,
	notify,
}: {
	readonly action: Action;
	readonly manage: Manage | undefined;
	readonly notify: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<RowList>
				<SwitchRow
					checked={notify}
					data={{ "data-iroh-link-notify": "" }}
					description={t("notifyHelp")}
					disabled={action.pending}
					label={t("notify")}
					onChange={
						manage === undefined ? undefined : (on) => void action.run((ctx) => manage.setNotify({ on }, ctx))
					}
				/>
			</RowList>
			{notify && manage !== undefined ? <Here action={action} manage={manage} /> : null}
		</>
	);
}

/** This device's own switch: nothing where the page came without the link. */
function Here({ action, manage }: { readonly action: Action; readonly manage: Manage }) {
	const { t } = useMessages(messages);
	const [here, setHere] = useState<{ readonly key: string; readonly on: boolean }>();
	const [why, setWhy] = useState<NoPush>();
	const { overlap } = action;
	// biome-ignore lint/correctness/useExhaustiveDependencies: asked once, when the switch appears; the call that made it appear may still be out
	useEffect(() => {
		void overlap(async (ctx) => {
			const { device, key, endpoint } = await manage.thisDevice({}, ctx);
			if (device === null || key === null) return;
			// Both ends must know: a browser drops its subscription when its site data is cleared.
			setHere({ key, on: endpoint !== null && endpoint === (await subscribedHere()) });
		});
	}, []);
	if (here === undefined) return null;
	const turn = (on: boolean) =>
		action.run(async (ctx) => {
			setWhy(undefined);
			if (on) {
				const browser = await subscribeHere(here.key);
				if (typeof browser === "string") return setWhy(browser);
				await manage.subscribe(browser, ctx);
			} else {
				await manage.unsubscribe({}, ctx);
				await unsubscribeHere();
			}
			setHere({ ...here, on });
		});
	return (
		<>
			<RowList>
				<SwitchRow
					checked={here.on}
					data={{ "data-iroh-link-notify-here": "" }}
					description={t(here.on ? "notifyHereOn" : "notifyHereOff")}
					disabled={action.pending}
					label={t("notifyHere")}
					onChange={(on) => void turn(on)}
				/>
			</RowList>
			{why === undefined ? null : <RowNote>{t(WHY[why])}</RowNote>}
		</>
	);
}
