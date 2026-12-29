// A paired device's row, in the link's Settings and in a person's own: its name, how it stands, and its removal.

import { IconButton } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import { CloseIcon, ConfirmPopover, PublicIcon, useMessages, ValueRow } from "@earendil-works/pi-roam/v1/web";
import type { Device } from "./contract.ts";
import { messages } from "./messages.ts";

/** `whose`: the name of the person it is, where that isn't plain; `remove`: absent when it can't be removed here. */
export function DeviceRow({
	device: { id, name, connected },
	whose,
	remove,
}: {
	readonly device: Device;
	readonly whose?: string | undefined;
	readonly remove: ((args: { device: string }, ctx: Context) => Promise<unknown>) | undefined;
}) {
	const { t } = useMessages(messages);
	const facts = [whose, t(connected ? "connected" : "notConnected"), id.slice(0, 10)];
	return (
		<ValueRow
			data={{ "data-iroh-link-device": id }}
			Icon={PublicIcon}
			label={name}
			description={facts.filter((fact) => fact !== undefined).join(" · ")}
			control={
				remove === undefined ? undefined : (
					<ConfirmPopover
						data={{ "data-iroh-link-remove": id }}
						trigger={
							<IconButton aria-label={t("remove", name)} semantic="negative">
								<CloseIcon />
							</IconButton>
						}
						title={t("removeTitle", name)}
						text={t("removeText")}
						act={t("removeAct")}
						onConfirm={async (ctx) => {
							await remove({ device: id }, ctx);
						}}
					/>
				)
			}
		/>
	);
}
