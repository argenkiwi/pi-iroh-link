// The link's Settings part: its switch and how it stands, the notifications, the paired devices, and a one-time command pairing another.

import { Button, Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	usePerson,
} from "@earendil-works/pi-roam/v1/web";
import { QrCode } from "@earendil-works/pi-roam/v1/web/things";
import { useState } from "react";
import type { LinkKind, PersonDevice } from "./contract.ts";
import { DeviceRow } from "./device-row.tsx";
import { messages } from "./messages.ts";
import { NotifySettings } from "./notify-settings.tsx";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["on", "status", "devices", "phonePage", "notify", "people", "peopleDevices"] as const;

export function LinkSettings({ held, readOnly }: ThingSettingsProps<typeof LinkKind, typeof SETTINGS_READ>) {
	const { on, status, devices, phonePage, notify, people, peopleDevices } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [command, setCommand] = useState<string>();
	const [phone, setPhone] = useState<{ readonly url: string; readonly until: string }>();
	const [copied, setCopied] = useState(false);
	const running = status.state === "local" || status.state === "online";
	const pair = () =>
		action.run(async (ctx) => {
			if (manage === undefined) return;
			const { code } = await manage.pair({}, ctx);
			setCopied(false);
			setPhone(undefined);
			setCommand(`pi-iroh pair ${code}`);
		});
	const pairPhone = (page: string) =>
		action.run(async (ctx) => {
			if (manage === undefined) return;
			const { code, expiresAt } = await manage.pair({}, ctx);
			setCommand(undefined);
			const until = new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
			setPhone({ url: page + code, until });
		});
	return (
		<Stack align="stretch" gap="small" data-iroh-link="">
			<RowNote>{t("help")}</RowNote>
			<RowList>
				<SwitchRow
					checked={on}
					data={{ "data-iroh-link-on": "" }}
					description={status.state === "failed" ? t("failed", status.detail ?? "") : t(status.state)}
					disabled={action.pending}
					label={t("switch")}
					onChange={
						manage === undefined
							? undefined
							: (next) => {
									setCommand(undefined);
									setPhone(undefined);
									void action.run((ctx) => manage.setOn({ on: next }, ctx));
								}
					}
				/>
			</RowList>
			<RowNote>{t("ownerNote")}</RowNote>
			<NotifySettings action={action} manage={manage} notify={notify} />
			<RowHeading>{t("devices")}</RowHeading>
			{devices.length === 0 ? <RowNote>{t("none")}</RowNote> : null}
			<RowList>
				{devices.map((device) => (
					<DeviceRow key={device.id} device={device} remove={manage?.remove} />
				))}
			</RowList>
			{manage !== undefined && running ? (
				<Button hierarchy="secondary" data-iroh-link-pair="" pending={action.pending} onClick={() => void pair()}>
					{t("pair")}
				</Button>
			) : null}
			{manage !== undefined && running && phonePage !== null ? (
				<Button
					hierarchy="secondary"
					data-iroh-link-pair-phone=""
					pending={action.pending}
					onClick={() => void pairPhone(phonePage)}
				>
					{t("pairPhone")}
				</Button>
			) : null}
			{phone !== undefined && running ? (
				<Stack align="start" gap="small" data-iroh-link-phone={phone.url}>
					<RowNote>{t("phoneHelp", phone.until)}</RowNote>
					<QrCode label={t("phoneCode")} text={phone.url} />
				</Stack>
			) : null}
			{command !== undefined && running ? (
				<Stack align="stretch" gap="small">
					<RowNote>{t("pairHelp")}</RowNote>
					<Text data-iroh-link-command="" style={{ overflowWrap: "anywhere" }}>
						{command}
					</Text>
					<Button
						hierarchy="secondary"
						onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true))}
					>
						{t(copied ? "copied" : "copy")}
					</Button>
				</Stack>
			) : null}
			<RowList>
				<SwitchRow
					checked={people}
					data={{ "data-iroh-link-people": "" }}
					description={t("peopleHelp")}
					disabled={action.pending}
					label={t("people")}
					onChange={
						manage === undefined ? undefined : (on) => void action.run((ctx) => manage.setPeople({ on }, ctx))
					}
				/>
			</RowList>
			{peopleDevices.length === 0 ? null : (
				<>
					<RowHeading>{t("peopleDevices")}</RowHeading>
					<RowList>
						{peopleDevices.map((device) => (
							<PersonDeviceRow key={device.id} device={device} remove={manage?.remove} />
						))}
					</RowList>
				</>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}

const INFO = ["info"] as const;

/** Another person's device, with their name once it is known. */
function PersonDeviceRow({
	device,
	remove,
}: {
	readonly device: PersonDevice;
	readonly remove: Parameters<typeof DeviceRow>[0]["remove"];
}) {
	const hold = usePerson(device.person, INFO);
	return (
		<DeviceRow device={device} remove={remove} whose={hold.kind === "ready" ? hold.held.data.info.name : undefined} />
	);
}
