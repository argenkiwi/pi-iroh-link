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

/**
 * The loopback request's headers for `sent`, a request of `device` whose page is at 127.0.0.1:`port` there; `host` is
 * Pi's own address, `secret` the relay's. An upgrade keeps the two headers that make it one.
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
	const page = `127.0.0.1:${from.port}`;
	headers.push("x-forwarded-host", page, SECRET, secret, ORIGIN, `http://${page}`, DEVICE, from.device);
	return headers;
}
