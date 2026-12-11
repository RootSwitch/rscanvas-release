// How many lines each sender sends, offline (sql/slice74.sql,
// SLICE-LOG-RATE-PLAN.md step 2).
//
//   node tools/test-log-counts.ts
//
// Everything with no database in it: the counter the ingest worker keeps
// between writes, the rule for when a minute is closed and how, and the
// rule for when the Logs page's bars may be drawn from the stored counts.
// The last section runs the worker's own closer against a made-up day - a
// database outage that writes lines late, a COPY that committed and said it
// had not, a close whose answer was lost, a restart, a kill - and asks the
// only question that matters after every step: are the stored counts the
// table's, and do bars built from them ever differ from counting the lines. The statements themselves are the
// scratch database's (tools/test-scratch-db.ts, section 36).

import {
    LogCounter, Doubt, MinuteCloser, countRows, closeThrough, closeForm, minuteOf, ceilMinute, planCountBars, countableShape,
    MINUTE_MS, NO_SOURCE, CLOSE_SPAN_MS, type CountState, type CloseIo,
} from '../src/syslog/logcounts.ts';
import type { SearchFilters } from '../src/store/ops.ts';

let pass = 0;
let fail = 0;
const eq = (l: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${l}`); }
    else { fail++; console.log(`  FAIL ${l} - got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); }
};
const at = (iso: string): number => new Date(iso).getTime();
const asObject = (m: Map<string, number>): Record<string, number> => Object.fromEntries([...m].sort());

console.log('how many lines each sender sends\n');

console.log('the minute an instant is in');
eq('the start of its minute', minuteOf(at('2026-11-12T13:07:42.500Z')), at('2026-11-12T13:07:00Z'));
eq('a whole minute is its own', minuteOf(at('2026-11-12T13:07:00Z')), at('2026-11-12T13:07:00Z'));
eq('up to the next whole minute', ceilMinute(at('2026-11-12T13:07:00.001Z')), at('2026-11-12T13:08:00Z'));
eq('a whole minute stays', ceilMinute(at('2026-11-12T13:07:00Z')), at('2026-11-12T13:07:00Z'));

console.log('\nthe counter between two writes');
{
    const c = new LogCounter(100);
    const m0 = at('2026-11-12T13:07:00Z');
    for (let i = 0; i < 5; i++) c.add('192.0.2.1', m0 + i * 1000);
    c.add('192.0.2.2', m0 + 5000);
    for (let i = 0; i < 3; i++) c.add('192.0.2.1', m0 + 6000 + i);      // the first sender again, after another
    c.add('192.0.2.1', m0 + MINUTE_MS + 1);                               // and into the next minute
    eq('lines add to their sender\'s minute, runs or not', asObject(c.take()), {
        [`${m0}|192.0.2.1`]: 8, [`${m0}|192.0.2.2`]: 1, [`${m0 + MINUTE_MS}|192.0.2.1`]: 1,
    });
    eq('taken, it is empty', c.size, 0);
    c.add('192.0.2.1', m0);
    eq('and counts from nothing again, not from the run before', asObject(c.take()), { [`${m0}|192.0.2.1`]: 1 });
}
{
    // What a close asks before it closes: is anything still counted here for
    // a minute before this one? The minute itself is not before itself - it
    // is the one in progress, and lines keep arriving in it.
    const c = new LogCounter(100);
    const m0 = at('2026-11-12T13:07:00Z');
    c.add('192.0.2.1', m0 + 30_000);
    eq('a count is "before" the minutes after its own, not its own minute or an earlier one; an empty counter holds nothing before anything',
        [c.hasBefore(m0 + MINUTE_MS), c.hasBefore(m0), c.hasBefore(m0 - MINUTE_MS), new LogCounter(100).hasBefore(m0 + MINUTE_MS)],
        [true, false, false, false]);
    c.add('192.0.2.2', m0 - 5 * MINUTE_MS);
    eq('one old count among newer ones is enough', c.hasBefore(m0), true);
}
{
    const c = new LogCounter(100);
    const m0 = at('2026-11-12T13:07:00Z');
    c.add(null, m0);
    c.add('', m0);
    c.add('fe80::1%eth0', m0);       // link-local with its interface: not an address a database takes
    c.add('not-an-address', m0);
    c.add('::ffff:192.0.2.7', m0);   // an IPv4 sender seen through an IPv6 socket: a real address
    c.add('2001:db8::7', m0);
    eq('no address, or one the database would refuse, is counted with the unsourced',
        asObject(c.take()), { [`${m0}|${NO_SOURCE}`]: 4, [`${m0}|2001:db8::7`]: 1, [`${m0}|::ffff:192.0.2.7`]: 1 });
}
{
    // A flood from invented addresses: every packet a new sender.
    const c = new LogCounter(50);
    const m0 = at('2026-11-12T13:07:00Z');
    for (let i = 0; i < 1000; i++) c.add(`198.51.${Math.floor(i / 250)}.${i % 250}`, m0);
    const taken = c.take();
    let total = 0;
    for (const n of taken.values()) total += n;
    eq('past its bound the counter stops growing', taken.size <= 51, true);
    eq('and every line is still counted', total, 1000);
    eq('the overflow together, under no sender', taken.get(`${m0}|${NO_SOURCE}`), 950);
    eq('and said', c.folded, 950);
}
{
    const c = new LogCounter(100);
    const m0 = at('2026-11-12T13:07:00Z');
    c.add('192.0.2.1', m0);
    c.add('192.0.2.1', m0);
    const refused = c.take();
    c.add('192.0.2.1', m0);                       // a line arrives while the write is failing
    c.add('192.0.2.3', m0);
    c.mergeBack(refused);
    eq('a refused write is merged back onto what came since', asObject(c.take()),
        { [`${m0}|192.0.2.1`]: 3, [`${m0}|192.0.2.3`]: 1 });
}
{
    // The database stays away while invented addresses keep arriving: every
    // failed write puts a full batch back onto a map that has refilled. It
    // used to grow by the bound each time.
    const c = new LogCounter(50);
    const m0 = at('2026-11-12T13:07:00Z');
    let sent = 0;
    let largest = 0;
    for (let round = 0; round < 20; round++) {
        for (let i = 0; i < 50; i++) { c.add(`198.51.${round}.${i}`, m0); sent++; }
        const taken = c.take();                   // a write begins...
        for (let i = 0; i < 50; i++) { c.add(`203.0.${round}.${i}`, m0); sent++; }
        c.mergeBack(taken);                       // ...and fails
        largest = Math.max(largest, c.size);
    }
    const left = c.take();
    let total = 0;
    for (const n of left.values()) total += n;
    eq('twenty failed writes under a flood: the counter never held more than its bound and one unsourced key', largest <= 51, true);
    eq('and every line is still counted', total, sent);
    eq('what had no place went to its minute, under no sender', (left.get(`${m0}|${NO_SOURCE}`) ?? 0) >= sent - 50, true);
    eq('and the fold is said, so a close counts the table instead of trusting these', c.folded >= sent - 50, true);
    // A key already waiting is added to wherever the map stands.
    const d = new LogCounter(2);
    d.add('192.0.2.1', m0);
    const t2 = d.take();
    d.add('192.0.2.8', m0); d.add('192.0.2.9', m0); d.add('192.0.2.1', m0);   // full, and .1 folded as unsourced
    d.mergeBack(t2);
    eq('a full map still takes back a key it holds, and folds one it does not',
        asObject(d.take()), { [`${m0}|${NO_SOURCE}`]: 2, [`${m0}|192.0.2.8`]: 1, [`${m0}|192.0.2.9`]: 1 });
}
{
    const c = new LogCounter(100);
    const m0 = at('2026-11-12T13:07:00Z');
    c.add('192.0.2.1', m0 + 10);
    c.add('2001:db8::7', m0 + MINUTE_MS);
    c.add('192.0.2.1', m0 + 20);
    const rows = countRows(c.take());
    const zipped = rows.ips.map((ip, i) => `${ip} ${rows.minutes[i]!.toISOString()} ${rows.counts[i]}`).sort();
    eq('as the write binds it: an address, its minute and a count, in step - and an IPv6 address whole',
        zipped, ['192.0.2.1 2026-11-12T13:07:00.000Z 2', '2001:db8::7 2026-11-12T13:08:00.000Z 1']);
}

console.log('\nwhen a minute is closed');
{
    const now = at('2026-11-12T13:07:42Z');
    eq('nothing waiting: up to the minute now is in', closeThrough(now, null), at('2026-11-12T13:07:00Z'));
    eq('just past a boundary, the margin holds the last minute open', closeThrough(at('2026-11-12T13:07:01Z'), null), at('2026-11-12T13:06:00Z'));
    eq('past the margin it closes', closeThrough(at('2026-11-12T13:07:02Z'), null), at('2026-11-12T13:07:00Z'));
    eq('a line waiting from this minute changes nothing', closeThrough(now, at('2026-11-12T13:07:30Z')), at('2026-11-12T13:07:00Z'));
    eq('a line waiting from four minutes ago holds its minute open, and every one after',
        closeThrough(now, at('2026-11-12T13:03:59Z')), at('2026-11-12T13:03:00Z'));
    eq('a line waiting from exactly a boundary holds that minute', closeThrough(now, at('2026-11-12T13:05:00Z')), at('2026-11-12T13:05:00Z'));
    eq('a line stamped in the future (a clock stepped back) cannot close what has not happened',
        closeThrough(now, at('2026-11-12T13:30:00Z')), at('2026-11-12T13:07:00Z'));
    eq('a close reaches ten minutes at most', CLOSE_SPAN_MS, 10 * MINUTE_MS);
}

console.log('\nwhen the bars may come from the counts');
{
    const state: CountState = { since: new Date(at('2026-11-10T00:00:00Z')), exactThrough: new Date(at('2026-11-12T13:05:00Z')) };
    const from = new Date(at('2026-11-12T11:00:30Z'));
    const to = new Date(at('2026-11-12T13:00:10Z'));
    const win = { from, to } as SearchFilters;
    const plan = (f: Partial<SearchFilters>, sec = 60, st: CountState | null = state, day: string | null = '20261101',
        a = from, b = to): unknown => {
        const p = planCountBars({ ...win, ...f } as SearchFilters, a, b, sec, st, day);
        return p === null ? null : [p.fm.toISOString().slice(11, 19), p.cend.toISOString().slice(11, 19)];
    };
    eq('no filter: from the first whole minute to the last', plan({}), ['11:01:00', '13:00:00']);
    eq('a sender\'s address: the same', plan({ sourceIp: '192.0.2.1' }), ['11:01:00', '13:00:00']);
    eq('a window that starts on the minute starts there', plan({}, 60, state, '20261101', new Date(at('2026-11-12T11:00:00Z'))), ['11:00:00', '13:00:00']);
    eq('counts closed only part way: as far as they are closed',
        plan({}, 60, { since: state.since, exactThrough: new Date(at('2026-11-12T12:30:00Z')) }), ['11:01:00', '12:30:00']);
    eq('counts closed to before the window: not from the counts',
        plan({}, 60, { since: state.since, exactThrough: new Date(at('2026-11-12T11:01:00Z')) }), null);
    eq('wider bars are still whole minutes', plan({}, 900), ['11:01:00', '13:00:00']);
    eq('bars under a minute: not from the counts', plan({}, 15), null);
    eq('a host: not from the counts', plan({ host: 'fw' }), null);
    eq('an app', plan({ app: 'sshd' }), null);
    eq('a facility', plan({ facility: 3 }), null);
    eq('a severity', plan({ severityAtMost: 4 }), null);
    eq('text', plan({ fragment: 'down' }), null);
    eq('anything typed in the box', plan({ clauses: [{ kind: 'text', value: 'x', negate: false }] as never }), null);
    eq('an empty box is no filter', plan({ clauses: [] }), ['11:01:00', '13:00:00']);
    eq('no state yet (counting never started)', plan({}, 60, null), null);
    eq('a window from before the counts began: from the counts only since they did',
        plan({}, 60, { since: new Date(at('2026-11-12T11:40:00Z')), exactThrough: state.exactThrough }), ['11:40:00', '13:00:00']);
    eq('counts that began mid-minute cover from the next whole one',
        plan({}, 60, { since: new Date(at('2026-11-12T11:40:01Z')), exactThrough: state.exactThrough }), ['11:41:00', '13:00:00']);
    eq('counts that began after the window ended: not from the counts',
        plan({}, 60, { since: new Date(at('2026-11-12T13:02:00Z')), exactThrough: state.exactThrough }), null);
    eq('a window from exactly when they began', plan({}, 60, { since: from, exactThrough: state.exactThrough }), ['11:01:00', '13:00:00']);
    eq('a window wholly before the oldest day of lines kept', plan({}, 60, state, '20261113'), null);
    eq('a window that reaches back before it: from the counts only from that day',
        plan({}, 3600, state, '20261112', new Date(at('2026-11-11T20:00:30Z'))), ['00:00:00', '13:00:00']);
    eq('the oldest day itself is kept', plan({}, 60, state, '20261112'), ['11:01:00', '13:00:00']);
    eq('no day of lines at all', plan({}, 60, state, null), null);
    eq('a window inside one minute has no whole minute', plan({}, 60, state, '20261101',
        new Date(at('2026-11-12T12:00:10Z')), new Date(at('2026-11-12T12:00:50Z'))), null);
    eq('the shape alone: nothing but a sender', [countableShape(win), countableShape({ ...win, sourceIp: '10.0.0.0/8' }),
        countableShape({ ...win, host: 'x' })], [true, true, false]);
}

console.log('\nhow a span is closed');
{
    const base = { markMs: at('2026-11-12T13:05:00Z'), upToMs: at('2026-11-12T13:06:00Z'), exactFromMs: at('2026-11-12T13:00:00Z'), doubtFromMs: null, folded: false };
    eq('running since before it, nothing in doubt: what is held', closeForm(base), 'held');
    eq('a span from before this process started: the table', closeForm({ ...base, exactFromMs: at('2026-11-12T13:05:30Z') }), 'scan');
    eq('a span that starts exactly when this process can vouch from: held', closeForm({ ...base, exactFromMs: base.markMs }), 'held');
    eq('doubt inside the span: the table', closeForm({ ...base, doubtFromMs: at('2026-11-12T13:05:40Z') }), 'scan');
    eq('doubt before the span, not yet settled: the table', closeForm({ ...base, doubtFromMs: at('2026-11-12T13:01:00Z') }), 'scan');
    eq('doubt wholly after the span: held', closeForm({ ...base, doubtFromMs: at('2026-11-12T13:06:00Z') }), 'held');
    eq('a counter that overflowed: the table', closeForm({ ...base, folded: true }), 'scan');

    const d = new Doubt();
    eq('no doubt to begin with', [d.from, d.to], [null, null]);
    d.add(at('2026-11-12T13:05:10Z'), at('2026-11-12T13:05:50Z'));
    d.add(at('2026-11-12T13:07:20Z'), at('2026-11-12T13:07:05Z'));          // given backwards
    eq('doubt spans its earliest to its latest', [d.from, d.to], [at('2026-11-12T13:05:10Z'), at('2026-11-12T13:07:20Z')]);
    d.settled(at('2026-11-12T13:06:00Z'));
    eq('settled part way: what is left starts where the table was counted to', [d.from, d.to], [at('2026-11-12T13:06:00Z'), at('2026-11-12T13:07:20Z')]);
    d.settled(at('2026-11-12T13:07:00Z'));
    eq('still not past its end', d.from, at('2026-11-12T13:07:00Z'));
    d.settled(at('2026-11-12T13:08:00Z'));
    eq('settled past its end: none', [d.from, d.to], [null, null]);

    const c = new LogCounter(100);
    const m0 = at('2026-11-12T13:07:00Z');
    c.add('192.0.2.1', m0 + 1); c.add('192.0.2.1', m0 + MINUTE_MS + 1); c.add('192.0.2.2', m0 + 2 * MINUTE_MS);
    eq('taken before a minute: that minute and later stay', [asObject(c.takeBefore(m0 + MINUTE_MS)), c.size],
        [{ [`${m0}|192.0.2.1`]: 1 }, 2]);
}

console.log('\nthe whole of it, against a made-up day');
{
    // Forty minutes of lines from three senders, through the SAME closer the
    // ingest worker runs (MinuteCloser), against a made-up table:
    //    6:00- 8:00  closes are refused (the lane is busy) while lines are
    //                still written: what is held must wait, not be dropped;
    //   10:00-16:00  the database is down: lines queue, closes are refused,
    //                and the lines are written late under their own stamps;
    //   18:00        a COPY commits and says it failed: its rows are in the
    //                table AND go back on the queue, to be written twice;
    //   20:00        a burst;
    //   22:00        a close is written and its answer is lost;
    //   25:00        the service restarts cleanly (what it held is gone);
    //   27:00-29:00  the write of RECEIVED counts alone is refused: the
    //                closes could go through, and must wait for it;
    //   32:00        it is killed (the queue is gone too).
    // After every tick the stored counts of every closed minute must be the
    // table's own, and bars built from them must equal the lines.
    //
    // RECEIVED is played too (2026-11-13): counted as each line arrives,
    // written every ten seconds, and raised to the stored count at a close -
    // with the closer ticking three seconds past the minute, when the last
    // seconds' counts are still waiting. After every tick no closed minute
    // may read more lines received than came, or fewer than are stored.
    let seed = 20261112;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const T0 = at('2026-11-12T13:00:00Z');
    const END = T0 + 40 * MINUTE_MS;
    const senders = ['192.0.2.1', '192.0.2.2', '2001:db8::7'];
    interface Line { ts: number; ip: string }
    const arrivals: Line[] = [];
    for (let t = T0 + 500; t < END; t += Math.floor(40 + rnd() * 900)) arrivals.push({ ts: t, ip: senders[Math.floor(rnd() * 3)]! });
    for (let i = 0; i < 400; i++) arrivals.push({ ts: T0 + 20 * MINUTE_MS + 7000 + i * 50, ip: senders[0]! });
    arrivals.sort((x, y) => x.ts - y.ts);

    const table: Line[] = [];                      // messages
    const stored = new Map<string, number>();      // log_counts.stored
    const received = new Map<string, number>();    // log_counts.received
    const arrived = new Map<string, number>();     // the truth: lines that came, by sender and minute
    let pending = new LogCounter(1000);            // the worker's received counts, not yet written
    let lostPending = 0;                           // lines whose received count a kill took
    let settles = 0;
    const raise = (k: string, n: number): void => { if ((received.get(k) ?? 0) < n) received.set(k, n); };
    let dbMark: number | null = null;              // log_count_state.exact_through
    let since = 0;
    let queue: Line[] = [];
    let now = T0;
    const down = (): boolean => now >= T0 + 10 * MINUTE_MS && now < T0 + 16 * MINUTE_MS;
    const busy = (): boolean => now >= T0 + 6 * MINUTE_MS && now < T0 + 8 * MINUTE_MS;
    const countsRefused = (): boolean => now >= T0 + 27 * MINUTE_MS && now < T0 + 29 * MINUTE_MS;
    let markWhileCountsRefused = 0;                // how far the mark got while received counts could not be written
    let loseAnswer = false;
    let recounts = 0;
    const key = (l: Line): string => `${minuteOf(l.ts)}|${l.ip}`;
    const tableCounts = (from: number, to: number): Map<string, number> => {
        const m = new Map<string, number>();
        for (const l of table) if (l.ts >= from && l.ts < to) m.set(key(l), (m.get(key(l)) ?? 0) + 1);
        return m;
    };
    const setFromTable = (from: number, to: number): void => {
        for (const k of [...stored.keys()]) {
            const m = Number(k.slice(0, k.indexOf('|')));
            if (m >= from && m < to) stored.delete(k);
        }
        for (const [k, n] of tableCounts(from, to)) stored.set(k, n);
    };
    const store: CloseIo = {
        now: () => now,
        oldestWaitingMs: () => (queue.length > 0 ? queue[0]!.ts : null),
        readMark: async () => {
            if (down()) return null;
            if (dbMark === null) { dbMark = ceilMinute(now); since = dbMark; }
            return dbMark;
        },
        scan: async (from, to) => {
            if (down() || busy()) return 'refused';
            if (dbMark !== from) return 'elsewhere';
            for (const [k, n] of tableCounts(from, to)) { stored.set(k, n); raise(k, n); }
            dbMark = to;
            return 'moved';
        },
        held: async (from, to, rows) => {
            if (down() || busy()) return 'refused';
            if (dbMark !== from) return 'elsewhere';
            rows.ips.forEach((ip, i) => {
                const k = `${rows.minutes[i]!.getTime()}|${ip}`;
                stored.set(k, (stored.get(k) ?? 0) + rows.counts[i]!);
                raise(k, stored.get(k)!);
            });
            dbMark = to;
            if (loseAnswer) { loseAnswer = false; throw new Error('connection reset'); }
            return 'moved';
        },
        recount: async (from, to) => {
            if (down()) return false;
            setFromTable(from, to);
            for (const [k, n] of tableCounts(from, to)) raise(k, n);
            recounts++;
            return true;
        },
        // As the worker does it: write what is held for those minutes, and
        // say whether any is left.
        settleReceived: async (upTo) => {
            settles++;
            if (pending.hasBefore(upTo)) flushReceived();
            return !pending.hasBefore(upTo);
        },
    };
    /** The ten-second write of received counts: added to what is there, or kept when refused. */
    const flushReceived = (): void => {
        if (pending.size === 0) return;
        const taken = pending.take();
        if (down() || countsRefused()) { pending.mergeBack(taken); return; }
        for (const [k, n] of taken) received.set(k, (received.get(k) ?? 0) + n);
    };

    const exact = (from: number, to: number, ip: string | null): number =>
        table.filter((l) => l.ts >= from && l.ts < to && (ip === null || l.ip === ip)).length;
    const viaCounts = (from: number, to: number, ip: string | null): { n: number; used: boolean } => {
        const f = { from: new Date(from), to: new Date(to), ...(ip === null ? {} : { sourceIp: ip }) } as SearchFilters;
        const plan = dbMark === null ? null
            : planCountBars(f, f.from, f.to, 60, { since: new Date(since), exactThrough: new Date(dbMark) }, '20261101');
        if (plan === null) return { n: exact(from, to, ip), used: false };
        let n = 0;
        for (const [k, v] of stored) {
            const bar = k.indexOf('|');
            const m = Number(k.slice(0, bar));
            if (m >= plan.fm.getTime() && m < plan.cend.getTime() && (ip === null || k.slice(bar + 1) === ip)) n += v;
        }
        return { n: n + exact(from, plan.fm.getTime(), ip) + exact(plan.cend.getTime(), to, ip), used: true };
    };

    let closer = new MinuteCloser(1000, T0);
    const outcomes: Record<string, number> = {};
    const wrongReceived: string[] = [];
    let waitingAtAClose = 0;                       // closes that found received counts still unwritten
    const wrongMinutes: string[] = [];
    const wrongBars: string[] = [];
    let checks = 0;
    let used = 0;
    let latest = 0;
    let twice = 0;
    let lostAtCrash = 0;
    let markWhileDown = 0;                         // how far the mark got while the database was down
    let next = 0;
    for (now = T0; now <= END + 3 * MINUTE_MS; now += 1000) {
        while (next < arrivals.length && arrivals[next]!.ts <= now) {
            const l = arrivals[next]!;
            queue.push(l);
            pending.add(l.ip, l.ts);
            arrived.set(key(l), (arrived.get(key(l)) ?? 0) + 1);
            closer.noteReceived(l.ts);
            next++;
        }
        if (now === T0 + 22 * MINUTE_MS) loseAnswer = true;
        if (now === T0 + 25 * MINUTE_MS) {                      // a clean restart: the queue is drained first
            for (const l of queue) table.push(l);
            queue = [];
            flushReceived();                                    // and the received counts written
            closer = new MinuteCloser(1000, now);
        }
        if (now === T0 + 32 * MINUTE_MS) {                      // killed: the queue goes with it
            lostAtCrash = queue.length;
            queue = [];
            for (const n of pending.take().values()) lostPending += n;   // and the counts not yet written
            pending = new LogCounter(1000);
            closer = new MinuteCloser(1000, now);
        }
        if ((now - T0) % 10_000 === 9000) flushReceived();      // every ten seconds, at :09
        if (!down() && queue.length > 0) {                      // a flush: 60 lines, oldest first
            const batch = queue.splice(0, 60);
            latest = Math.max(latest, now - batch[0]!.ts);
            table.push(...batch);
            if (now === T0 + 18 * MINUTE_MS) {                  // committed, and reported as failed
                closer.noteDoubt(batch[0]!.ts, batch[batch.length - 1]!.ts);
                queue.unshift(...batch);
                twice = batch.length;
            } else {
                for (const l of batch) closer.noteWritten(l.ip, l.ts);
            }
        }
        if ((now - T0) % 20_000 !== 3000) continue;             // :03, :23, :43 - three seconds past the minute
        const heldBefore = pending.hasBefore(minuteOf(now));
        const r = await closer.tick(store);
        outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
        if (heldBefore && (r.outcome === 'closed-held' || r.outcome === 'closed-scan')) waitingAtAClose++;
        if (down() && dbMark !== null) markWhileDown = Math.max(markWhileDown, dbMark);
        if (countsRefused() && dbMark !== null) markWhileCountsRefused = Math.max(markWhileCountsRefused, dbMark);
        if (dbMark === null) continue;
        // Every closed minute, against the table.
        const truth = tableCounts(since, dbMark);
        for (const [k, n] of truth) if ((stored.get(k) ?? 0) !== n) wrongMinutes.push(`${k}: stored ${stored.get(k) ?? 0}, table ${n} (after ${r.outcome})`);
        for (const [k, n] of stored) {
            const m = Number(k.slice(0, k.indexOf('|')));
            if (m >= since && m < dbMark && (truth.get(k) ?? 0) !== n) wrongMinutes.push(`${k}: stored ${n}, table ${truth.get(k) ?? 0} (after ${r.outcome})`);
        }
        // Received, for every closed minute: never more than came (or than
        // the table holds, where a batch was written twice), never fewer
        // than are stored.
        for (const k of new Set([...truth.keys(), ...received.keys()])) {
            const m = Number(k.slice(0, k.indexOf('|')));
            if (m < since || m >= dbMark) continue;
            const got = received.get(k) ?? 0, most = Math.max(arrived.get(k) ?? 0, truth.get(k) ?? 0);
            if (got > most || got < (truth.get(k) ?? 0)) {
                wrongReceived.push(`${k}: received ${got}, came ${arrived.get(k) ?? 0}, table ${truth.get(k) ?? 0} (after ${r.outcome})`);
            }
        }
        // And windows chosen at random, with and without a sender.
        for (let i = 0; i < 6; i++) {
            const x = since + Math.floor(rnd() * Math.max(1, now - since));
            const y = Math.min(now, x + 1 + Math.floor(rnd() * 30 * MINUTE_MS));
            const ip = i % 2 === 0 ? null : senders[i % 3]!;
            const got = viaCounts(x, y, ip);
            checks++;
            if (got.used) used++;
            if (got.n !== exact(x, y, ip)) wrongBars.push(`${new Date(x).toISOString()} to ${new Date(y).toISOString()} ${ip ?? 'all'}: ${got.n} vs ${exact(x, y, ip)}`);
        }
    }
    eq('the day happened as written: lines written minutes late, a batch written twice, lines lost with the queue',
        [latest >= 5 * MINUTE_MS, twice > 0, lostAtCrash >= 0, table.length === arrivals.length + twice - lostAtCrash], [true, true, true, true]);
    eq('after every tick, every closed minute\'s stored count is the table\'s', wrongMinutes.slice(0, 3), []);
    eq('the race was played: closes that came while the minute\'s last received counts were still unwritten', waitingAtAClose >= 10, true);
    eq('after every tick, no closed minute reads more lines received than came, or fewer than are stored', wrongReceived.slice(0, 3), []);
    {
        // At the end, with everything written: received is what came, less
        // only the counts the kill took with it.
        flushReceived();
        let short = 0, over = 0;
        for (const [k, n] of arrived) {
            const m = Number(k.slice(0, k.indexOf('|')));
            if (m < since || dbMark === null || m >= dbMark) continue;
            const got = received.get(k) ?? 0;
            if (got < n) short += n - got;
            if (got > Math.max(n, stored.get(k) ?? 0)) over += got - n;
        }
        eq('by the end received is what came - short only by what the kill had not written, and by no more than that',
            [over, short <= lostPending, lostPending > 0], [0, true, true]);
    }
    eq(`and over ${checks} windows the bars from the counts equal the lines`, wrongBars.slice(0, 3), []);
    eq('most windows did come from the counts', used > checks / 2, true);
    eq('most minutes were closed with what was held, and read nothing', (outcomes['closed-held'] ?? 0) >= 20, true);
    eq('the table was counted only around the doubt and the two restarts',
        (outcomes['closed-scan'] ?? 0) >= 3 && (outcomes['closed-scan'] ?? 0) <= 8, true);
    eq('the close whose answer was lost was found out, and its minutes counted again', [outcomes['threw'] ?? 0, recounts], [1, 1]);
    eq('closes refused while the lane was busy lost nothing: they were tried again', (outcomes['refused'] ?? 0) >= 3, true);
    eq('while the database was down no minute was closed past the oldest line waiting to be written',
        markWhileDown <= T0 + 10 * MINUTE_MS, true);
    eq('while the received counts could not be written no minute holding unwritten ones was closed - and they closed once it could',
        [markWhileCountsRefused <= T0 + 27 * MINUTE_MS, dbMark !== null && dbMark >= T0 + 30 * MINUTE_MS], [true, true]);
    eq('by the end every minute but the last few is closed', dbMark !== null && dbMark >= END - MINUTE_MS, true);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
