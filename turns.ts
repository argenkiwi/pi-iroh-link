// Which sessions just ended a turn, told from their rows alone: what every list of Pi's shows of a session.

import type { SessionSummary } from "@earendil-works/pi-roam/v1/sessions";

/** A session as a list shows it. */
export type SessionRow = {
	readonly row: string;
	readonly name: string;
	readonly summary: Pick<SessionSummary, "run" | "answeredAt"> | null;
};

/** A turn that ended: the agent finished (or asks something), or failed. */
export type Ended = { readonly session: string; readonly name: string; readonly how: "finished" | "failed" };

/** How long a session must stay ended before it is told: a queued message starts the next turn at once. */
export const SETTLE_MS = 2_000;

type Seen = { readonly run: SessionSummary["run"]; readonly answeredAt: number };

/** Tells `ended` of each turn that ends between two readings of the sessions' rows; nothing of the first reading. */
export class Turns {
	readonly #ended: (turn: Ended) => void;
	readonly #settleMs: number;
	#seen: ReadonlyMap<string, Seen> | undefined;
	readonly #waiting = new Map<string, NodeJS.Timeout>();

	constructor(ended: (turn: Ended) => void, settleMs: number = SETTLE_MS) {
		this.#ended = ended;
		this.#settleMs = settleMs;
	}

	/** The sessions' rows now, all of them. */
	read(rows: readonly SessionRow[]): void {
		const before = this.#seen;
		const now = new Map<string, Seen>();
		for (const { row, name, summary } of rows) {
			if (summary === null) continue;
			const { run, answeredAt } = summary;
			now.set(row, { run, answeredAt });
			const was = before?.get(row);
			// Another turn began, or a person stopped it: they know.
			if (run === "busy" || run === "stopped") this.#forget(row);
			else if (was !== undefined && endedSince(was, { run, answeredAt }))
				this.#wait(row, { session: row, name, how: run === "failed" ? "failed" : "finished" });
		}
		// Archived or removed meanwhile.
		for (const row of this.#waiting.keys()) if (!now.has(row)) this.#forget(row);
		this.#seen = now;
	}

	/** Tells nothing more. */
	stop(): void {
		for (const timer of this.#waiting.values()) clearTimeout(timer);
		this.#waiting.clear();
	}

	#wait(row: string, turn: Ended): void {
		this.#forget(row);
		const timer = setTimeout(() => {
			this.#waiting.delete(row);
			this.#ended(turn);
		}, this.#settleMs);
		this.#waiting.set(row, timer);
	}

	#forget(row: string): void {
		clearTimeout(this.#waiting.get(row));
		this.#waiting.delete(row);
	}
}

/** Whether a turn ended between `was` and `now`, which is no longer busy: a short one may never have been seen busy. */
function endedSince(was: Seen, now: Seen): boolean {
	return was.run === "busy" || (now.run === "failed" && was.run !== "failed") || now.answeredAt > was.answeredAt;
}
