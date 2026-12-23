// Calls between the plugin in Pi's server and its iroh process (`main.mjs`), over Node's channel between the two.

/**
 * What the plugin tells its iroh process to use.
 * @typedef {{ key: string, port: number, secret: string }} Start
 *   `key`: the endpoint's secret key, hex; `port`: the UDP port to take if free (0: any); `secret`: the relay's mark.
 */

/**
 * Answers the other end's calls with `handlers` and returns what calls it. A call fails once the other end is gone.
 * @param {Pick<NodeJS.Process, "on" | "send" | "connected"> | import("node:child_process").ChildProcess} end
 * @param {Record<string, (args: never) => unknown>} handlers
 * @returns {(name: string, args?: unknown) => Promise<any>}
 */
export function peer(end, handlers) {
	/** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void }>} */
	const waiting = new Map();
	let last = 0;
	const channel = /** @type {import("node:child_process").ChildProcess} */ (end);
	const failAll = () => {
		for (const { reject } of waiting.values()) reject(new Error("iroh-link: the iroh process ended"));
		waiting.clear();
	};
	/** @param {import("node:child_process").Serializable} message */
	const send = (message) => {
		if (channel.connected) channel.send(message, () => {});
	};
	channel.on("message", async (/** @type {any} */ message) => {
		if (message.answers !== undefined) {
			const call = waiting.get(message.answers);
			waiting.delete(message.answers);
			if (message.error === undefined) call?.resolve(message.value);
			else call?.reject(new Error(message.error));
			return;
		}
		try {
			send({ answers: message.id, value: await handlers[message.name]?.(/** @type {never} */ (message.args)) });
		} catch (error) {
			send({ answers: message.id, error: error instanceof Error ? error.message : String(error) });
		}
	});
	channel.on("disconnect", failAll);
	channel.on("error", failAll);
	return (name, args) =>
		new Promise((resolve, reject) => {
			if (!channel.connected) return reject(new Error("iroh-link: the iroh process ended"));
			const id = ++last;
			waiting.set(id, { resolve, reject });
			send({ id, name, args });
		});
}
