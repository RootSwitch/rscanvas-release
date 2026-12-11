// How many lines each sender sends, minute by minute (sql/slice74.sql,
// SLICE-LOG-RATE-PLAN.md step 2). Pure - no store, no clock, no socket: the
// ingest worker owns those and calls in here.
//
// TWO COUNTS, because they answer two questions (the schema says which):
//
//   RECEIVED is kept here. Every line that crosses the ingest hook adds one
//   to its sender's minute in a map, and the worker writes the map out in
//   one statement every few seconds - never a write per line, and none at
//   all in a span with no lines. A write the database refuses is merged
//   back, so the count survives an outage as the lines themselves do.
//
//   STORED is what the messages table holds, and it has to be exact: the
//   Logs page's bars are drawn from it and must sum to the search's total.
//   A minute's stored count is settled when the minute is CLOSED, and
//   closeThrough() below says when that is: only once no line stamped
//   inside it can still be waiting to be written. How it is settled is
//   closeForm()'s choice. Ordinarily the worker HOLDS the count - it adds
//   one for every line a COPY has committed - and closing a minute writes
//   what it holds. Where it cannot vouch for that (the minutes around a
//   restart, a write whose outcome is not known for certain) the minute is
//   counted from the table instead. The first version always counted from
//   the table, and at 15,000 lines a second that was a 600,000-row read
//   every minute beside the writes it was counting.
//
// And the one place the stored counts are spent: planCountBars() decides
// when the Logs page's bars may be drawn from them in place of counting
// lines, and from which minute to which.

import { isIP } from 'node:net';
import type { SearchFilters } from '../store/ops.ts';

export const MINUTE_MS = 60_000;

/** Where a line with no source address is counted. The socket paths cannot
 *  produce one; a row written some other way must still be in the total. */
export const NO_SOURCE = '0.0.0.0';

/** The start of the minute an instant falls in, in epoch milliseconds. */
export function minuteOf(ms: number): number {
    return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/** The first whole-minute instant at or after `ms`. */
export function ceilMinute(ms: number): number {
    return Math.ceil(ms / MINUTE_MS) * MINUTE_MS;
}

export interface CountRows { ips: string[]; minutes: Date[]; counts: number[] }

/**
 * Received lines, by sender and minute, between two writes.
 *
 * BOUNDED BY SENDERS, not by lines: a source address is whatever a UDP
 * packet claims, so a flood from invented addresses would otherwise grow
 * this map - and the table behind it - by a row a packet. Past `maxKeys`
 * distinct sender-minutes in one span the rest are counted together under
 * NO_SOURCE, and `folded` says how many lines that was. The total stays
 * true; only who sent the overflow is lost, and they were nobody.
 */
export class LogCounter {
    private map = new Map<string, number>();
    private readonly maxKeys: number;
    // The last key touched: lines arrive in runs from one sender within one
    // minute, and the run skips rebuilding its key.
    private lastIp: string | null | undefined = undefined;
    private lastMinute = -1;
    private lastKey = '';
    /** Lines counted under NO_SOURCE because the map was full. */
    folded = 0;

    constructor(maxKeys: number) {
        this.maxKeys = Math.max(1, Math.floor(maxKeys));
    }

    get size(): number { return this.map.size; }

    add(ip: string | null, tsMs: number): void {
        const minute = minuteOf(tsMs);
        let key: string;
        if (ip === this.lastIp && minute === this.lastMinute) {
            key = this.lastKey;
        } else {
            // Checked once a run, not once a line. Anything that is not an
            // address the database will take - none at all, or a link-local
            // one carrying its interface ("fe80::1%eth0", which Node calls
            // an address and PostgreSQL does not) - is counted with the
            // unsourced, so one odd sender cannot fail the whole write.
            const sender = ip !== null && isIP(ip) !== 0 && !ip.includes('%') ? ip : NO_SOURCE;
            key = `${minute}|${sender}`;
            this.lastIp = ip;
            this.lastMinute = minute;
            this.lastKey = key;
        }
        const cur = this.map.get(key);
        if (cur !== undefined) { this.map.set(key, cur + 1); return; }
        if (this.map.size >= this.maxKeys) {
            const spill = `${minute}|${NO_SOURCE}`;
            this.map.set(spill, (this.map.get(spill) ?? 0) + 1);
            this.folded++;
            return;
        }
        this.map.set(key, 1);
    }

    /** Everything counted since the last take, and an empty counter. */
    take(): Map<string, number> {
        const out = this.map;
        this.map = new Map();
        this.lastIp = undefined;
        this.lastMinute = -1;
        return out;
    }

    /**
     * Put back what a refused write was carrying, added to what has come
     * since - UNDER THE SAME BOUND as add(). The map refills while a write is
     * in flight, and putting a whole batch back on top of it grew the map by
     * up to maxKeys at every failed write: through a database that stays
     * away while invented addresses arrive, without limit. A key with no
     * place left is counted with its minute's unsourced lines, and `folded`
     * says so, exactly as a new sender past the bound is.
     */
    mergeBack(taken: Map<string, number>): void {
        for (const [k, n] of taken) {
            const cur = this.map.get(k);
            if (cur !== undefined || this.map.size < this.maxKeys) { this.map.set(k, (cur ?? 0) + n); continue; }
            const spill = `${k.slice(0, k.indexOf('|'))}|${NO_SOURCE}`;
            this.map.set(spill, (this.map.get(spill) ?? 0) + n);
            this.folded += n;
        }
    }

    /** Whether anything is counted here for a minute before `upToMs`. */
    hasBefore(upToMs: number): boolean {
        for (const k of this.map.keys()) if (Number(k.slice(0, k.indexOf('|'))) < upToMs) return true;
        return false;
    }

    /** The sender-minutes before `upToMs`, taken out; later ones stay. */
    takeBefore(upToMs: number): Map<string, number> {
        const out = new Map<string, number>();
        for (const [k, n] of this.map) {
            if (Number(k.slice(0, k.indexOf('|'))) < upToMs) {
                out.set(k, n);
                this.map.delete(k);
            }
        }
        this.lastIp = undefined;
        this.lastMinute = -1;
        return out;
    }
}

/**
 * The span of time in which some line's write is NOT KNOWN FOR CERTAIN: a
 * COPY that threw (it may have committed before the connection went), or a
 * batch written in halves around a row the database refused. What the
 * worker holds for those minutes cannot be trusted, so they are closed by
 * counting the table (closeForm), after which the doubt is settled.
 */
export class Doubt {
    from: number | null = null;
    to: number | null = null;

    add(aMs: number, bMs: number): void {
        const lo = Math.min(aMs, bMs);
        const hi = Math.max(aMs, bMs);
        this.from = this.from === null ? lo : Math.min(this.from, lo);
        this.to = this.to === null ? hi : Math.max(this.to, hi);
    }

    /** The table itself has been counted for every minute before `upToMs`. */
    settled(upToMs: number): void {
        if (this.from === null || this.to === null) return;
        if (this.to < upToMs) { this.from = null; this.to = null; return; }
        if (this.from < upToMs) this.from = upToMs;
    }
}

/**
 * HOW a span of minutes is closed: by writing the counts the worker HOLDS
 * ('held'), or by counting the table ('scan').
 *
 * Held is right only when the worker can vouch for every line of the span:
 * it has been running since before the span began (`exactFromMs`: lines of
 * earlier minutes may have been written by the process before it), nothing
 * in the span is in doubt, and its counter never overflowed. Anything else
 * is counted from the table, which is always right and costs a read of the
 * span's lines - once after a start, and after an anomaly, not every
 * minute.
 */
export function closeForm(s: {
    markMs: number; upToMs: number; exactFromMs: number; doubtFromMs: number | null; folded: boolean;
}): 'held' | 'scan' {
    if (s.markMs < s.exactFromMs) return 'scan';
    if (s.folded) return 'scan';
    if (s.doubtFromMs !== null && s.doubtFromMs < s.upToMs) return 'scan';
    return 'held';
}

/** A taken map as the three parallel arrays the write binds. */
export function countRows(taken: Map<string, number>): CountRows {
    const ips: string[] = [];
    const minutes: Date[] = [];
    const counts: number[] = [];
    for (const [key, n] of taken) {
        const bar = key.indexOf('|');
        minutes.push(new Date(Number(key.slice(0, bar))));
        ips.push(key.slice(bar + 1));
        counts.push(n);
    }
    return { ips, minutes, counts };
}

/**
 * THE INSTANT BEFORE WHICH EVERY MINUTE IS CLOSED: no line stamped earlier
 * can still be written, so the table's count of those minutes is final.
 *
 * A line is stamped with the time it was received and enters the queue in
 * the same breath, so at any moment every line stamped before now is in one
 * of three places: written, dropped for good (shed, or refused on its
 * content), or waiting - in the queue or in the batch a COPY is carrying.
 * The waiting ones are the only danger: a database outage can hold lines
 * for minutes and write them later under their old stamps. So nothing at or
 * after the oldest waiting line's minute is closed, however long ago it is.
 *
 * `marginMs` is for a clock that steps back a little; one that steps back
 * further than that can still put a line into a closed minute, and the
 * count for that minute would then be short.
 */
export function closeThrough(nowMs: number, oldestWaitingMs: number | null, marginMs = 2000): number {
    const bound = oldestWaitingMs === null ? nowMs - marginMs : Math.min(nowMs - marginMs, oldestWaitingMs);
    return minuteOf(bound);
}

/** The most a single close reaches forward, so a long backlog is taken in pieces. */
export const CLOSE_SPAN_MS = 10 * MINUTE_MS;

/** What the closer needs of the outside world: a clock, the queue, the store. */
export interface CloseIo {
    now(): number;
    /** The stamp of the oldest line received and not yet written, or null. */
    oldestWaitingMs(): number | null;
    /** The mark as the database has it; null when it cannot be read. */
    readMark(): Promise<number | null>;
    /** Count the table for [from, to) and move the mark from `from`. */
    scan(fromMs: number, toMs: number): Promise<'moved' | 'elsewhere' | 'refused'>;
    /** Add what is held for [from, to) and move the mark from `from`. */
    held(fromMs: number, toMs: number, rows: CountRows): Promise<'moved' | 'elsewhere' | 'refused'>;
    /** Count [from, to) again from the table; the mark stays. False when refused. */
    recount(fromMs: number, toMs: number): Promise<boolean>;
    /**
     * Write every RECEIVED count the worker still holds for minutes before
     * `upToMs`; false when some could not be written. Called before anything
     * that closes or recounts those minutes, because each of those raises a
     * minute's received count to its stored one - and counts still waiting
     * to be written would then be added on top of the raise. They wait up to
     * ten seconds, so a minute closed three seconds after it ended had its
     * last seconds counted twice: on the lab, 1,304 received against 1,200
     * stored, minute after minute (2026-11-13, found by the log-rate drill).
     */
    settleReceived(upToMs: number): Promise<boolean>;
}

export type CloseOutcome =
    | 'idle' | 'no-mark' | 'closed-held' | 'closed-scan'
    | 'refused' | 'elsewhere' | 'threw' | 'recount-refused';

/**
 * THE CLOSING OF MINUTES, whole: what the ingest worker tells it (a line
 * received, a line written, a write in doubt) and what it does on each tick.
 * Here rather than in the worker so the same code is run by
 * tools/test-log-counts.ts against a made-up day - an outage that writes
 * lines late, a restart, a COPY that committed and said it had not, a
 * close whose answer was lost - and asked after every step whether the
 * stored counts are the table's.
 *
 * One tick closes at most one span, [mark, upTo), and then:
 *   held   what was held for it is written and forgotten;
 *   scan   the table's own count is written, what was held for it is let
 *          go (the table's count has those lines), and doubt about it is
 *          settled.
 * A close that is refused keeps everything and tries again. One whose
 * outcome is not known - it threw, or the mark was not where this thought -
 * reads the mark afresh and, if it had moved, counts those minutes again
 * from the table before going on: the only way an answer lost on the wire
 * could otherwise count lines twice, or not at all.
 */
export class MinuteCloser {
    /** Lines whose COPY committed, by sender and minute, not yet closed. */
    readonly written: LogCounter;
    /** Lines whose write is not known for certain. */
    readonly doubt = new Doubt();
    /** Minutes before this may hold lines the process before this one wrote. */
    readonly exactFromMs: number;
    /** log_count_state.exact_through as last known; null until read. */
    markMs: number | null = null;
    /** Set when a close's outcome was lost: recount from here to the mark. */
    recountFromMs: number | null = null;
    /** When the newest line was received. None since the mark: nothing to close. */
    lastRowMs: number | null = null;
    private busy = false;

    constructor(maxKeys: number, startedMs: number) {
        this.written = new LogCounter(maxKeys);
        this.exactFromMs = ceilMinute(startedMs);
    }

    noteReceived(tsMs: number): void { this.lastRowMs = tsMs; }
    noteWritten(ip: string | null, tsMs: number): void { this.written.add(ip, tsMs); }
    noteDoubt(aMs: number, bMs: number): void { this.doubt.add(aMs, bMs); }

    private lost(fromMs: number): void {
        this.recountFromMs = this.recountFromMs === null ? fromMs : Math.min(this.recountFromMs, fromMs);
        this.markMs = null;
    }

    async tick(io: CloseIo): Promise<{ outcome: CloseOutcome; detail?: string }> {
        if (this.busy) return { outcome: 'idle' };
        this.busy = true;
        try {
            if (this.markMs === null) {
                const m = await io.readMark();
                if (m === null) return { outcome: 'no-mark' };
                if (this.recountFromMs !== null) {
                    if (m > this.recountFromMs) {
                        if (!await io.settleReceived(m)) return { outcome: 'recount-refused' };
                        if (!await io.recount(this.recountFromMs, m)) return { outcome: 'recount-refused' };
                        // The table's count has those lines now.
                        this.written.takeBefore(m);
                        this.doubt.settled(m);
                    }
                    this.recountFromMs = null;
                }
                this.markMs = m;
            }
            const mark = this.markMs;
            // Nothing received since the mark: nothing to close, nothing written.
            if (this.lastRowMs === null || this.lastRowMs < mark) return { outcome: 'idle' };
            const upTo = Math.min(closeThrough(io.now(), io.oldestWaitingMs()), mark + CLOSE_SPAN_MS);
            if (upTo <= mark) return { outcome: 'idle' };
            // The received counts of these minutes are written BEFORE they
            // are closed (CloseIo.settleReceived says why). No line can be
            // counted into them after this: a line is stamped as it arrives,
            // and upTo is already behind the clock.
            if (!await io.settleReceived(upTo)) return { outcome: 'refused' };
            const form = closeForm({
                markMs: mark, upToMs: upTo, exactFromMs: this.exactFromMs,
                doubtFromMs: this.doubt.from, folded: this.written.folded > 0,
            });
            if (form === 'scan') {
                let r: 'moved' | 'elsewhere' | 'refused';
                try {
                    r = await io.scan(mark, upTo);
                } catch (err) {
                    this.lost(mark);
                    return { outcome: 'threw', detail: (err as Error).message };
                }
                if (r === 'refused') return { outcome: 'refused' };
                if (r === 'elsewhere') { this.lost(mark); return { outcome: 'elsewhere' }; }
                this.written.takeBefore(upTo);
                if (this.written.size === 0) this.written.folded = 0;
                this.doubt.settled(upTo);
                this.markMs = upTo;
                return { outcome: 'closed-scan' };
            }
            const held = this.written.takeBefore(upTo);
            let r: 'moved' | 'elsewhere' | 'refused';
            try {
                r = await io.held(mark, upTo, countRows(held));
            } catch (err) {
                // It may have committed. What was held goes back until the
                // mark says which.
                this.written.mergeBack(held);
                this.lost(mark);
                return { outcome: 'threw', detail: (err as Error).message };
            }
            if (r === 'refused') { this.written.mergeBack(held); return { outcome: 'refused' }; }
            if (r === 'elsewhere') {
                // Nothing was added: the mark was not where this thought.
                this.written.mergeBack(held);
                this.lost(mark);
                return { outcome: 'elsewhere' };
            }
            this.markMs = upTo;
            return { outcome: 'closed-held' };
        } finally {
            this.busy = false;
        }
    }
}

export interface CountState { since: Date; exactThrough: Date }

/**
 * Whether a search's bars may come from the stored counts, and for which
 * minutes - or null, and the lines are counted as they always were.
 *
 * ALL of these, because each is a way the two could disagree:
 *   - nothing filters but the window and, at most, a sender's address: a
 *     count by sender knows nothing of hosts, apps, severities or text;
 *   - bars a minute wide or more: a count by minute cannot draw seconds;
 *   - at least one whole closed minute, counted since counting began and
 *     no older than the oldest day of lines still kept, lies inside the
 *     window.
 *
 * What it returns is the span the counts answer for, [fm, cend): from the
 * first whole minute of the window that the counts cover to the last
 * closed one. The pieces of the window either side - everything before
 * `fm`, which is the part minute the window starts in and, for a window
 * that reaches back before counting began, all of it up to then; and
 * everything from `cend` on, closed or not - are counted from the lines
 * themselves. So the bars are exact whatever state the counts are in, and
 * a window that reaches back past the day counting started costs less
 * with every hour since, rather than nothing until it no longer does.
 */
export function planCountBars(
    f: SearchFilters, from: Date, to: Date, barSec: number,
    state: CountState | null, oldestDay: string | null,
): { fm: Date; cend: Date } | null {
    if (state === null || barSec < 60 || barSec % 60 !== 0) return null;
    if (!countableShape(f)) return null;
    if (oldestDay === null || !/^\d{8}$/.test(oldestDay)) return null;
    const oldest = Date.UTC(Number(oldestDay.slice(0, 4)), Number(oldestDay.slice(4, 6)) - 1, Number(oldestDay.slice(6, 8)));
    // Not before counting began, and not before the oldest lines kept: a
    // count from further back is of lines since dropped, waiting only for
    // retention's next pass.
    const fm = Math.max(ceilMinute(from.getTime()), ceilMinute(state.since.getTime()), oldest);
    const cend = Math.min(minuteOf(to.getTime()), state.exactThrough.getTime());
    if (cend <= fm) return null;
    return { fm: new Date(fm), cend: new Date(cend) };
}

/** A filter the counts can answer: the window, and at most a sender. */
export function countableShape(f: SearchFilters): boolean {
    return f.host === undefined && f.app === undefined && f.facility === undefined
        && f.severityAtMost === undefined && f.fragment === undefined
        && (f.clauses === undefined || f.clauses.length === 0);
}
