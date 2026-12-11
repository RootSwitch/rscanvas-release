// The collector's sample rows on their way to the table, and what becomes of
// a batch the database would not take (2026-11-27). Pure apart from the copy
// it is handed, so tools/test-sample-writer.ts decides it offline.
//
// WHAT IT REPLACES. The collector's flush dropped a batch whose write failed,
// under a rule written beside it: "these samples cannot be recovered - a
// sample is a measurement of a moment." It is, and it carries its moment with
// it: a row written two seconds late is the same row. Found on an installed
// box whose host upgraded a library and restarted PostgreSQL under the
// service. The database was away a fifth of a second, the one write of
// samples that met the refused connection lost its ten rows - two devices, a
// poll each - and the write a second later would have taken them.
//
// So a batch that fails for a reason that is the DATABASE'S - a refused or
// dropped connection, a shutdown, a lane refusal, a missing partition, a full
// disk - goes back to the front of the queue and is written by the next flush
// that works. Four things keep that from being a new way to fail.
//
//   * NOT PAST THE ROLLUP'S MARGIN. The hourly rollup closes an hour once it
//     is settle-minutes old and never opens it again (sql/slice5.sql,
//     roll_up_chunk, "the settling margin"): a row written into an hour
//     after that is in the raw table and in no rollup, and is gone from both
//     when raw expires. That margin was sized against a writer that held a
//     row a second, and it says so: "if the collector ever gains a queue
//     deeper than five minutes, this number has to grow with it." So this
//     queue is never that deep. A row that has failed a write and is older
//     than keepMaxAgeMs - the margin less a minute, which the collector
//     works out from the same setting - is given up before the next write is
//     tried, counted and said. A restart is seconds; this is for those.
//     Through a long outage what is kept is its last minutes, and of those
//     there is little (below). A row is always tried once, whatever its age.
//
//   * A CEILING on the count as well, because age bounds nothing when a
//     clock is wrong. While the database is away the collector starts no
//     poll (its look for due devices is a query), so what waits is what was
//     in flight and the service checks' results. A database that answers and
//     refuses the write is the other case: the fleet goes on polling, 1,000
//     rows a second at the tested ceiling of 30,000 entities. Past keepMax
//     the OLDEST rows are given up, as ingest's queue does.
//
//   * A ROW ALREADY THERE IS LEFT OUT, NOT A WEDGE. `samples` has a primary
//     key, (entity_id, ts), and a write that threw may have committed before
//     its connection went: whether its rows are in the table is not known.
//     Written again they are refused, and the whole batch with them, at every
//     try - one batch nobody could ever write, holding everything behind it.
//     So a duplicate key is handled as a refused value already was
//     (copy-isolate.ts): the batch is written in halves until what is
//     refused is single rows, and those are left out, because they are in
//     the table. It costs two copies a duplicate, once.
//
//   * NOT TOLD EVERY SECOND. The flush runs each second and so does the
//     retry, which is one connection attempt a second - no load. The log
//     says the first three failures and then every fifteenth, and one line
//     when it is over (flush-gate.ts, the retry flood).
//
// ONE MORE THING A KEPT ROW MEETS. The poll it came from may itself have
// gone unrecorded, since its other writes met the same database; the device
// is then polled again when it is next due, and its rates run from the
// counters last stored. That was so before, whenever the sample write was the
// one that got through.

import { copyIsolating, isDataError } from './copy-isolate.ts';
import { shouldLogFailure } from './flush-gate.ts';

/** PostgreSQL's unique_violation: a row with this key is in the table. */
export function isDuplicateKey(err: unknown): boolean {
    return (err as { code?: unknown } | null)?.code === '23505';
}

/** A failure that is about rows of the batch and not about the database:
 *  a value that cannot be stored, or a row that is already there. */
export function isRowsFault(err: unknown): boolean {
    return isDataError(err) || isDuplicateKey(err);
}

/**
 * How old a kept row may be when a write is tried: the rollup's settling
 * margin less a minute. The minute is for the write itself, which can wait
 * ten seconds for the lane and run ten more. A margin of a minute or less
 * leaves nothing, and a failed batch is then given up at the next try - what
 * the collector did before it kept any.
 */
export function keepAgeMs(settleMinutes: number): number {
    return Number.isFinite(settleMinutes) ? Math.max(0, Math.round((settleMinutes - 1) * 60_000)) : 0;
}

/** What the store answers for a write that did not throw. */
export type CopyOutcome = { ok: true; rowCount: number } | { ok: false; reason: string };

export interface SampleWriterCounts {
    /** Rows written. */
    written: number;
    /** Write attempts that failed: a batch refused or thrown. Its rows were
     *  put back, unless they are counted below. */
    failures: number;
    /** Rows given up while writes were failing: too old to keep, or past
     *  the ceiling. Lost. */
    shed: number;
    /** Rows the database refused on their content, left out alone. Lost. */
    refused: number;
    /** Rows left out because they were already in the table. Not lost. */
    alreadyThere: number;
    /** How long the last write that came back took. */
    lastWriteMs: number;
}

export interface SampleWriter<T> {
    /** Queue rows for the next flush. */
    add(rows: readonly T[]): void;
    /** Write what is queued. Never throws; a flush already running, or an
     *  empty queue, returns at once. */
    flush(): Promise<void>;
    /** Rows waiting, the kept ones among them. */
    readonly size: number;
    readonly flushing: boolean;
    /** Whether the last attempt failed, which is when rows are being kept. */
    readonly failing: boolean;
    counts(): SampleWriterCounts;
    resetCounts(): void;
}

const short = (err: unknown): string => String((err as { message?: unknown } | null)?.message ?? err).slice(0, 160);

export function makeSampleWriter<T>(o: {
    /** The store's write. Resolves for a write or a lane refusal; throws for
     *  everything else, as the lanes do. */
    copy: (rows: T[]) => Promise<CopyOutcome>;
    /** When a row was measured, in milliseconds. */
    ts: (row: T) => number;
    /** How old a kept row may be when a write is tried (keepAgeMs). */
    keepMaxAgeMs: number;
    /** The most rows kept through a failure. */
    keepMax: number;
    log: (line: string) => void;
    /** A row in a few words, for the line that names a refused one. */
    describe: (row: T) => string;
    now?: () => number;
}): SampleWriter<T> {
    const now = o.now ?? Date.now;
    let queue: T[] = [];
    /** How many rows at the front of the queue have failed a write already.
     *  Only those can be too old: a row is always tried once. */
    let kept = 0;
    let flushing = false;
    let streak = 0;
    let failingSince: number | null = null;
    /** Given up since the failures began: too old, and past the ceiling. */
    let agedInStreak = 0;
    let overInStreak = 0;
    let c: SampleWriterCounts = { written: 0, failures: 0, shed: 0, refused: 0, alreadyThere: 0, lastWriteMs: 0 };

    const givenUp = (): string => [
        agedInStreak > 0 ? `${agedInStreak} too old to keep (over ${Math.round(o.keepMaxAgeMs / 1000)}s)` : '',
        overInStreak > 0 ? `${overInStreak} past the ceiling of ${o.keepMax}, the oldest first` : '',
    ].filter(Boolean).join(' and ');

    /** Before a try: the kept rows too old to write are given up. Every
     *  kept row is looked at, not only the first - devices finish their
     *  polls in any order. */
    function dropAged(): void {
        if (kept === 0) return;
        const oldest = now() - o.keepMaxAgeMs;
        const young = queue.slice(0, kept).filter((r) => o.ts(r) >= oldest);
        const aged = kept - young.length;
        if (aged === 0) return;
        queue = young.concat(queue.slice(kept));
        kept = young.length;
        c.shed += aged;
        const first = agedInStreak === 0;
        agedInStreak += aged;
        if (first) o.log(`ALARM sample writes have been failing for ${Math.round((now() - (failingSince ?? now())) / 1000)}s - gave up ${givenUp()}; ${queue.length} row(s) still kept`);
    }

    function putBack(rows: T[], why: string): void {
        // At the FRONT: these are older than anything that arrived since.
        // concat, never unshift(...rows) - a spread of this many rows is a
        // call with that many arguments, the form that once overflowed the
        // collector's stack.
        queue = rows.concat(queue);
        streak++;
        failingSince ??= now();
        let over = 0;
        if (queue.length > o.keepMax) {
            over = queue.length - o.keepMax;
            queue = queue.slice(over);
            c.shed += over;
        }
        kept = Math.max(0, rows.length - over);
        const firstOver = over > 0 && overInStreak === 0;
        overInStreak += over;
        if (shouldLogFailure(streak) || firstOver) {
            // ALARM is for rows lost; a batch that is waiting is not that.
            const lost = givenUp();
            o.log(`${lost === '' ? '' : 'ALARM '}sample write failed (${why}) - ${queue.length} row(s) kept for the next try`
                + (lost === '' ? '' : `, gave up ${lost}`)
                + `; failing for ${Math.round((now() - failingSince) / 1000)}s, attempt ${streak}`);
        }
    }

    function succeeded(rowsNow: number): void {
        if (streak > 0) {
            const lost = givenUp();
            o.log(`sample write recovered after ${streak} failed attempt(s) over `
                + `${Math.round((now() - (failingSince ?? now())) / 1000)}s - wrote ${rowsNow} row(s), the kept ones among them`
                + (lost === '' ? '' : `; had given up ${lost}`));
        }
        streak = 0;
        failingSince = null;
        agedInStreak = 0;
        overInStreak = 0;
    }

    /** The batch was refused over some of its ROWS: write the others. */
    async function writeAround(batch: T[]): Promise<void> {
        const already = new Set<T>();
        let contentWhy = '';
        let stoppedWhy = '';
        const iso = await copyIsolating(batch, async (part) => {
            try {
                const r = await o.copy(part);
                if (!r.ok) stoppedWhy = `the lane refused it: ${r.reason}`;
                return { ok: r.ok, rowCount: r.ok ? r.rowCount : 0 };
            } catch (err) {
                if (!isRowsFault(err)) stoppedWhy = short(err);
                else if (part.length === 1 && isDuplicateKey(err)) already.add(part[0] as T);
                else if (part.length === 1 && contentWhy === '') contentWhy = short(err);
                throw err;
            }
        }, isRowsFault);
        const refused = iso.dropped.filter((r) => !already.has(r));
        c.written += iso.written;
        c.alreadyThere += iso.dropped.length - refused.length;
        c.refused += refused.length;
        if (refused.length > 0) {
            o.log(`ALARM the database refused ${refused.length} sample row(s) on their content (${contentWhy}); `
                + `left them out and wrote the other ${iso.written}. First: ${o.describe(refused[0] as T)}`);
        }
        if (already.size > 0) {
            o.log(`${already.size} sample row(s) were already in the table - a write that failed had reached it `
                + `first; left them out and wrote the other ${iso.written}`);
        }
        if (iso.requeue.length > 0) putBack(iso.requeue, `while writing around refused rows: ${stoppedWhy}`);
        else succeeded(iso.written);
    }

    async function flush(): Promise<void> {
        if (flushing) return;
        dropAged();
        if (queue.length === 0) return;
        flushing = true;
        // Out of the queue here and, until a copy commits them, held nowhere
        // else: every way out below counts these rows as written, names them
        // as left out, or puts them back.
        const batch = queue;
        queue = [];
        kept = 0;
        try {
            const t0 = performance.now();
            let res: CopyOutcome;
            try {
                res = await o.copy(batch);
            } catch (err) {
                c.failures++;
                if (isRowsFault(err)) await writeAround(batch);
                else putBack(batch, short(err));
                return;
            }
            c.lastWriteMs = Number((performance.now() - t0).toFixed(1));
            if (res.ok) {
                c.written += res.rowCount;
                succeeded(res.rowCount);
                return;
            }
            // The collector lane's policy is wait-and-alarm: a refusal means
            // the lane was full for ten seconds or the copy ran that long.
            c.failures++;
            putBack(batch, `the lane refused it: ${res.reason}`);
        } finally {
            flushing = false;
        }
    }

    return {
        add(rows) { for (const r of rows) queue.push(r); },
        flush,
        get size() { return queue.length; },
        get flushing() { return flushing; },
        get failing() { return streak > 0; },
        counts: () => ({ ...c }),
        resetCounts() { c = { ...c, written: 0, failures: 0, shed: 0, refused: 0, alreadyThere: 0 }; },
    };
}
