// Matched event-rule alerts on their way to the table, and what becomes of a
// batch the database would not take (2026-11-28). Pure apart from the upsert
// it is handed, so tools/test-event-writer.ts decides it offline.
//
// WHAT IT REPLACES. The ingest worker's flush took the map of pending
// matches, put an empty one in its place and awaited the upsert. A lane
// REFUSAL came back as an answer, and the batch was merged back. A THROWN
// error - a refused or dropped connection, the database restarting under the
// service - was nobody's: the batch already taken out was gone, and with it
// every alert the log rules had matched in that second. It is the moment the
// sample writer was built for (sample-writer.ts), and the worse thing to lose
// in it: a sample is one reading among many, and a line that matched a rule
// once is the only notice there will ever be. Found by an outside review
// reading the code; no installed box is known to have lost one.
//
// So a batch that fails for the DATABASE'S reasons - thrown or refused - is
// put back under whatever has matched since, and the next flush writes both.
// Three things keep that from being a new way to fail.
//
//   * BOUNDED, AS THE MAP ALWAYS WAS. matchMessage folds a new host into its
//     rule's overflow key once `max` keys wait (events.ts, review F11). The
//     old merge on a refusal did not: the batch went back whole into a map
//     that had refilled while the write was in flight, so a database that
//     refused while invented host names arrived grew it by a capful a
//     second. Putting back applies the same fold (mergePendingBack).
//
//   * A MATCH REFUSED ON ITS CONTENT IS LEFT OUT, NOT A WEDGE. A value the
//     database cannot store would be refused at every try, and everything
//     put back with it. The batch is written in halves until what is refused
//     is single matches (copy-isolate.ts), and those are dropped by name.
//
//   * NOT TOLD EVERY SECOND. The flush runs each second and so does the
//     retry; the log says the first three failures, then every fifteenth,
//     and one line when it is over (flush-gate.ts).
//
// NO AGE LIMIT, unlike a sample. A late alert is still the alert: its row
// carries the time of the last matching line, and the rule's own
// clear-after decides what an old one is worth.
//
// ONE WRITE AT A TIME. A flush that finds one in flight returns that one;
// what matches meanwhile waits in the map for the next. drain() is for the
// way out: the write in flight, then one more for what gathered behind it.

import type { PendingEvent } from '../alerts/events.ts';
import { overflowKey } from '../alerts/events.ts';
import { copyIsolating, isDataError } from './copy-isolate.ts';
import { shouldLogFailure } from './flush-gate.ts';

/** What the store answers for an upsert that did not throw. */
export type UpsertOutcome = { ok: true } | { ok: false; reason: string };

/**
 * Put back what a failed write was carrying, under what has matched since.
 *
 * `items` are OLDER than anything in `pending`. A key waiting in both keeps
 * the older sample - the first matching line is the evidence - and the sum of
 * the counts. A key that is not waiting takes a place while there is one;
 * past `max` it folds into its rule's overflow key, as a new host does in
 * matchMessage, so the map holds at most `max` keys and an overflow key a
 * rule.
 */
export function mergePendingBack(
    pending: Map<string, PendingEvent>, items: readonly PendingEvent[], max: number,
): void {
    for (const p of items) {
        const cur = pending.get(p.alertKey);
        if (cur !== undefined) {
            cur.count += p.count;
            if (p.lastTs > cur.lastTs) cur.lastTs = p.lastTs;
            cur.sample = p.sample;
            continue;
        }
        if (pending.size < max) { pending.set(p.alertKey, p); continue; }
        const key = overflowKey(p.ruleId);
        const over = pending.get(key);
        if (over !== undefined) {
            over.count += p.count;
            if (p.lastTs > over.lastTs) over.lastTs = p.lastTs;
        } else {
            pending.set(key, { ...p, alertKey: key, host: '*' });
        }
    }
}

export interface EventWriterCounts {
    /** Alert rows the upsert was handed and took. */
    written: number;
    /** Write attempts that failed: refused or thrown. Their matches were put back. */
    failures: number;
    /** Matches the database refused on their content, left out alone. Lost. */
    refused: number;
}

export interface EventWriter {
    /** The map matchMessage folds into. Ask each time: a flush replaces it. */
    pending: () => Map<string, PendingEvent>;
    /** Write what is waiting. Never throws. */
    flush: () => Promise<void>;
    /** The write in flight if there is one, then one more for what gathered. */
    drain: () => Promise<void>;
    size: () => number;
    /** Whether the last attempt failed. */
    failing: () => boolean;
    counts: () => EventWriterCounts;
}

const short = (err: unknown): string => String((err as Error | null)?.message ?? err).slice(0, 160);

export function makeEventWriter(o: {
    upsert: (items: PendingEvent[]) => Promise<UpsertOutcome>;
    /** The most keys that wait (PENDING_EVENTS_MAX). */
    max: number;
    log: (line: string) => void;
    /** A match, for a log line. */
    describe: (p: PendingEvent) => string;
}): EventWriter {
    let pending = new Map<string, PendingEvent>();
    let inFlight: Promise<void> | null = null;
    let streak = 0;
    const c: EventWriterCounts = { written: 0, failures: 0, refused: 0 };

    async function write(): Promise<void> {
        const items = [...pending.values()];
        pending = new Map();
        // Why the search stopped, for the line; copyIsolating keeps the rows
        // and not the reason.
        let why = '';
        let refusal = '';
        const res = await copyIsolating(items, async (part) => {
            try {
                const r = await o.upsert(part);
                if (!r.ok) { why = `the lane refused it: ${r.reason}`; return { ok: false, rowCount: 0 }; }
                return { ok: true, rowCount: part.length };
            } catch (err) {
                if (!isDataError(err)) why = short(err);
                else if (part.length === 1 && refusal === '') refusal = short(err);
                throw err;
            }
        });
        c.written += res.written;
        if (res.dropped.length > 0) {
            c.refused += res.dropped.length;
            o.log(`ALARM the database refused ${res.dropped.length} matched event alert(s) on their content `
                + `(${refusal}) - dropped; the lines themselves are stored as ever. `
                + `First: ${o.describe(res.dropped[0] as PendingEvent)}`);
        }
        if (res.requeue.length > 0) {
            c.failures++;
            streak++;
            mergePendingBack(pending, res.requeue, o.max);
            if (shouldLogFailure(streak)) {
                o.log(`event alert write failed (${why}) - ${res.requeue.length} matched alert(s) kept for the next try; `
                    + `attempt ${streak}`);
            }
            return;
        }
        if (streak > 0) {
            o.log(`event alert write recovered after ${streak} failed attempt(s) - wrote ${res.written} alert row(s), `
                + 'the kept ones among them');
            streak = 0;
        }
    }

    function flush(): Promise<void> {
        if (inFlight !== null) return inFlight;
        if (pending.size === 0) return Promise.resolve();
        inFlight = write().finally(() => { inFlight = null; });
        return inFlight;
    }

    return {
        pending: () => pending,
        flush,
        drain: async () => {
            if (inFlight !== null) await inFlight;
            await flush();
        },
        size: () => pending.size,
        failing: () => streak > 0,
        counts: () => ({ ...c }),
    };
}
