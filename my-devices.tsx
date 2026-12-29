// "My devices" in a person's own settings: their paired devices and a one-time code pairing another, as a link for the
// device this page is on, a QR code for another phone and a command for a computer. An owner's are in the link's Settings.

import { Button, Link, Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	type Held,
	NotAvailable,
	RowList,
	RowNote,
	useAction,
	useHeld,
	useMe,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { QrCode } from "@earendil-works/pi-roam/v1/web/things";
import { useState } from "react";
import { DeviceRow } from "./device-row.tsx";
import { messages } from "./messages.ts";
import { MyDevices as Mine } from "./own.ts";
import { linkPage } from "./this-device.ts";

const READ = ["open", "devices", "phonePage"] as const;

export function MyDevices() {
	const { t } = useMessages(messages);
	const me = useMe();
	if (me === undefined) return null;
	return me.kind === "person" && me.owner ? <RowNote>{t("myOwner")}</RowNote> : <Devices />;
}

function Devices() {
	const hold = useHeld(Mine, {}, READ);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <NotAvailable />;
	return <DevicesOf held={hold.held} />;
}

/** The person's devices as `held` has them. */
export function DevicesOf({ held }: { readonly held: Held<typeof Mine, typeof READ> }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [made, setMade] = useState<{ readonly code: string; readonly until: string }>();
	const { open, devices, phonePage } = held.data;
	const connect = () =>
		action.run(async (ctx) => {
			const { code, expiresAt } = await held.plain.pair({}, ctx);
			const until = new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
			setMade({ code, until });
		});
	return (
		<Stack align="stretch" gap="small" data-iroh-link-mine="">
			<RowNote>{t("myHelp")}</RowNote>
			<RowList>
				{devices.map((device) => (
					<DeviceRow key={device.id} device={device} remove={held.plain.remove} />
				))}
			</RowList>
			{open ? (
				<Button hierarchy="secondary" pending={action.pending} onClick={() => void connect()}>
					{t("connect")}
				</Button>
			) : (
				<RowNote>{t("myClosed")}</RowNote>
			)}
			{open && made !== undefined ? <Code {...made} page={phonePage} /> : null}
			<ErrorLine text={action.error} />
		</Stack>
	);
}

/** The ways to use pairing code `code`; `page`: the link page's address, where there is one. */
function Code({ code, until, page }: { readonly code: string; readonly until: string; readonly page: string | null }) {
	const { t } = useMessages(messages);
	return (
		<Stack align="start" gap="small">
			<RowNote>{t("connectHelp", until)}</RowNote>
			{page === null ? null : (
				<>
					{/* On the link page this device is connected already. */}
					{linkPage() === undefined ? (
						<Link href={page + code} rel="noopener noreferrer" target="_blank">
							{t("connectHere")}
						</Link>
					) : null}
					<RowNote>{t("connectScan")}</RowNote>
					<QrCode label={t("phoneCode")} text={page + code} />
				</>
			)}
			<RowNote>{t("connectComputer")}</RowNote>
			<Text style={{ overflowWrap: "anywhere" }}>{`pi-iroh pair ${code}`}</Text>
		</Stack>
	);
}
