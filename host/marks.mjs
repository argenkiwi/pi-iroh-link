// The headers that mark a request as the link's: written by the iroh process (`bridge.mjs`), read back by the relay in
// Pi's server (`relay.ts`).

const PREFIX = "x-pi-iroh-link-";
export const SECRET = `${PREFIX}secret`;
export const ORIGIN = `${PREFIX}origin`;
export const DEVICE = `${PREFIX}device`;

/**
 * Never passed on: hop-by-hop headers, the host (loopback's own goes instead) and cookies (shared by every port).
 * @type {ReadonlySet<string>}
 */
const DROPPED = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
	"expect",
	"host",
	"cookie",
	"forwarded",
]);

/** The port of a request made by the link page (`web-client/`): its page is at `linkPage()`, not on the device. */
export const LINK_PAGE_PORT = 0;

/** Where `web-client/site` is published. */
const LINK_PAGE = "https://pi-iroh-link.github.io";

/**
 * The link page's origin, the one website whose paired browsers may open the Pi: `PI_IROH_PAGE`'s, or this plugin's
 * own. `undefined`: none (`off`).
 * @param {string | undefined} [setting]
 */
export function linkPage(setting = process.env.PI_IROH_PAGE) {
	if (setting === undefined || setting === "") return LINK_PAGE;
	if (setting === "off") return undefined;
	const { protocol, hostname, origin } = new URL(setting);
	if (protocol !== "https:" && hostname !== "localhost") throw new Error("PI_IROH_PAGE takes an https address");
	return origin;
}

/**
 * The loopback request's headers for `sent`, a request of `device` whose page is at 127.0.0.1:`port` there (or is the
 * link page: `LINK_PAGE_PORT`); `host` is Pi's own address, `secret` the relay's. An upgrade keeps the two headers that
 * make it one.
 * @param {string} secret
 * @param {readonly (readonly [string, string])[]} sent
 * @param {{ readonly device: string, readonly port: number, readonly upgrade: boolean }} from
 * @param {string} host
 * @returns {string[]}
 */
export function markedHeaders(secret, sent, from, host) {
	const headers = ["host", host];
	for (const [name, value] of sent) {
		const lower = name.toLowerCase();
		if (DROPPED.has(lower) || lower.startsWith("x-forwarded-") || lower.startsWith(PREFIX)) continue;
		headers.push(lower, value);
	}
	if (from.upgrade) headers.push("connection", "Upgrade", "upgrade", "websocket");
	else headers.push("connection", "close");
	const origin = from.port === LINK_PAGE_PORT ? linkPage() : `http://127.0.0.1:${from.port}`;
	if (origin === undefined) throw new Error("iroh-link: no link page is set");
	headers.push("x-forwarded-host", new URL(origin).host, SECRET, secret, ORIGIN, origin, DEVICE, from.device);
	return headers;
}
