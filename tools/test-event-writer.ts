// The ingest worker's event writer keeps the matched alerts of a write the
// database would not take, refused or thrown, and writes them when it answers
// (src/workers/event-writer.ts, 2026-11-28). Offline: the upsert is a
// stand-in that fails the ways PostgreSQL does - throws with no SQLSTATE when
// it is away, answers a lane refusal, and refuses a whole statement for one
// value it cannot store (22021).
//
//   node tools/test-event-writer.ts

import { makeEventWriter, mergePendingBack, type UpsertOutcome } from '../src/workers/event-writer.ts';
import { compileRule, matchMessage, overflowKey, type EventRule, type PendingEvent } from '../src/alerts/events.ts';

process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

const at = (s: string): Date => new Date(s);
const ev = (host: string, count = 1, over: Partial<PendingEvent> = {}): PendingEvent => ({
    alertKey: `event|7|${host}`, ruleId: '7', ruleName: 'link down', severity: 'warn', host,
    count, lastTs: at('2026-11-28T10:00:00Z'), sample: `first line from ${host}`, ...over,
});

/** The alerts table as the upsert leaves it: a count a key. */
function store() {
    const rows = new Map<string, number>();
    const s = {
        rows,
        calls: 0,
        /** Throw as a refused connection does: no SQLSTATE. */
        away: false,
        /** Answer a lane refusal. */
        busy: false,
        /** Take this long to answer. */
        slowMs: 0,
        async upsert(items: PendingEvent[]): Promise<UpsertOutcome> {
            s.calls++;
            if (s.slowMs > 0) await new Promise((r) => setTimeout(r, s.slowMs));
            if (s.away) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
            if (s.busy) return { ok: false, reason: 'busy' };
            // One statement: a value the database cannot store refuses it whole.
            if (items.some((p) => p.host.includes('\u0000'))) {
                throw Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), { code: '22021' });
            }
            for (const p of items) rows.set(p.alertKey, (rows.get(p.alertKey) ?? 0) + p.count);
            return { ok: true };
        },
    };
    return s;
}

const writer = (s: ReturnType<typeof store>, max = 10_000) => {
    const lines: string[] = [];
    const w = makeEventWriter({
        upsert: (items) => s.upsert(items), max,
        log: (line) => { lines.push(line); },
        describe: (p) => `rule "${p.ruleName}", host ${p.host}`,
    });
    return { w, lines };
};
const put = (w: ReturnType<typeof writer>['w'], ...items: PendingEvent[]): void => {
    for (const p of items) w.pending().set(p.alertKey, p);
};

console.log('1. a write that works');
{
    const s = store();
    const { w, lines } = writer(s);
    await w.flush();
    eq('nothing waiting: no statement', s.calls, 0);
    put(w, ev('sw1', 2), ev('sw2'));
    await w.flush();
    eq('two matches, one statement', [s.calls, Object.fromEntries(s.rows)], [1, { 'event|7|sw1': 2, 'event|7|sw2': 1 }]);
    eq('the map is empty and nothing is said', [w.size(), w.failing(), lines.length], [0, false, 0]);
    eq('counted', w.counts(), { written: 2, failures: 0, refused: 0 });
}

console.log('2. the database is away: the write THROWS, and the batch is kept');
{
    const s = store();
    const { w, lines } = writer(s);
    put(w, ev('sw1', 2), ev('sw2'));
    s.away = true;
    await w.flush();
    eq('nothing was written and nothing was lost', [s.rows.size, w.size(), w.failing()], [0, 2, true]);
    eq('said once, with the reason and the count', lines,
        ['event alert write failed (connect ECONNREFUSED 127.0.0.1:5432) - 2 matched alert(s) kept for the next try; attempt 1']);
    // A line matches while it is away.
    put(w, ev('sw3'));
    w.pending().get('event|7|sw1')!.count += 5;
    await w.flush();
    eq('a second failure keeps what came since as well', [w.size(), w.pending().get('event|7|sw1')?.count], [3, 7]);
    s.away = false;
    await w.flush();
    eq('the database is back: everything matched while it was away is written',
        Object.fromEntries(s.rows), { 'event|7|sw1': 7, 'event|7|sw2': 1, 'event|7|sw3': 1 });
    eq('and the log says it is over', lines.at(-1),
        'event alert write recovered after 2 failed attempt(s) - wrote 3 alert row(s), the kept ones among them');
    eq('counted: two failed tries, three rows written, none lost', w.counts(), { written: 3, failures: 2, refused: 0 });
    eq('not failing any more', [w.failing(), w.size()], [false, 0]);
}

console.log('3. a lane refusal is kept the same way');
{
    const s = store();
    const { w, lines } = writer(s);
    put(w, ev('sw1'));
    s.busy = true;
    await w.flush();
    eq('kept', [w.size(), lines[0]],
        [1, 'event alert write failed (the lane refused it: busy) - 1 matched alert(s) kept for the next try; attempt 1']);
    s.busy = false;
    await w.flush();
    eq('and written', Object.fromEntries(s.rows), { 'event|7|sw1': 1 });
}

console.log('4. a long outage is not told every second');
{
    const s = store();
    const { w, lines } = writer(s);
    put(w, ev('sw1'));
    s.away = true;
    for (let i = 0; i < 60; i++) await w.flush();
    eq('sixty failed tries, seven lines: 1, 2, 3, 15, 30, 45, 60',
        lines.map((l) => Number(/attempt (\d+)/.exec(l)?.[1])), [1, 2, 3, 15, 30, 45, 60]);
    eq('one match still waits, counted once', [w.size(), w.pending().get('event|7|sw1')?.count], [1, 1]);
}

console.log('5. a match the database refuses on its content is left out alone');
{
    const s = store();
    const { w, lines } = writer(s);
    const items = Array.from({ length: 9 }, (_, i) => ev(`sw${i}`));
    items[4] = ev('bad\u0000host');
    put(w, ...items);
    await w.flush();
    eq('the other eight are written', s.rows.size, 8);
    eq('the refused one is not kept: it would be refused for ever', [w.size(), w.failing()], [0, false]);
    eq('counted as refused, not as a failed try', w.counts(), { written: 8, failures: 0, refused: 1 });
    eq('and named',
        /^ALARM the database refused 1 matched event alert\(s\) on their content \(invalid byte sequence.*First: rule "link down", host bad/.test(lines[0] ?? ''), true);
}
{
    // The database goes away part-way through the search for the bad one.
    const s = store();
    const { w } = writer(s);
    const items = Array.from({ length: 8 }, (_, i) => ev(`sw${i}`));
    items[1] = ev('bad\u0000host');
    put(w, ...items);
    const real = s.upsert.bind(s);
    let n = 0;
    s.upsert = async (part) => { n++; if (n === 4) s.away = true; return real(part); };
    await w.flush();
    const writtenThen = s.rows.size;
    eq('what was not yet written is kept, the rest is in the table', w.size() + writtenThen >= 7, true);
    s.away = false;
    s.upsert = real;
    await w.flush();
    eq('and in the end seven are written and the bad one alone is gone', [s.rows.size, w.size(), w.counts().refused], [7, 0, 1]);
}

console.log('6. putting back is bounded (review F11, and the merge that slipped it)');
{
    const pending = new Map<string, PendingEvent>();
    pending.set('event|7|new1', ev('new1', 1, { sample: 'a later line', lastTs: at('2026-11-28T10:00:09Z') }));
    mergePendingBack(pending, [ev('new1', 4, { sample: 'the first line', lastTs: at('2026-11-28T10:00:01Z') })], 10);
    const m = pending.get('event|7|new1')!;
    eq('a key waiting in both: counts add, the later time stays, and the OLDER sample is the evidence',
        [m.count, m.lastTs.toISOString(), m.sample], [5, '2026-11-28T10:00:09.000Z', 'the first line']);
}
{
    const pending = new Map<string, PendingEvent>();
    for (let i = 0; i < 5; i++) pending.set(`event|7|now${i}`, ev(`now${i}`));
    mergePendingBack(pending, [ev('old0', 3), ev('old1', 2), ev('now0', 1, { ruleId: '7' })], 5);
    eq('a full map: the keys with no place fold into their rule\'s overflow row, one key more',
        [pending.size, pending.get(overflowKey('7'))?.count, pending.get(overflowKey('7'))?.host], [6, 5, '*']);
    eq('a key the map holds is still added to', pending.get('event|7|now0')?.count, 2);
}
{
    // The outage under a flood of invented names: every second a capful matches and the write fails.
    const s = store();
    const { w } = writer(s, 50);
    const r: EventRule = { id: '7', name: 'link down', pattern: 'link down', isRegex: false, source: 'any', severity: 'warn', clearAfterS: 3600, enabled: true, scopeKind: null, scopeValue: null } as unknown as EventRule;
    const c = compileRule(r);
    if (!c.ok) throw new Error('the rule did not compile');
    s.away = true;
    let sent = 0;
    let largest = 0;
    for (let sec = 0; sec < 30; sec++) {
        for (let i = 0; i < 80; i++) {
            sent += matchMessage([c.compiled], w.pending(), {
                msg: 'link down', host: `h${sec}-${i}`, sourceIp: '192.0.2.9', proto: 'syslog', app: 'x', ts: at('2026-11-28T10:00:00Z'),
            }, undefined, 50);
        }
        await w.flush();
        largest = Math.max(largest, w.size());
    }
    eq('thirty failed writes: the map never held more than its bound and the overflow row', largest <= 51, true);
    s.away = false;
    await w.flush();
    let total = 0;
    for (const n of s.rows.values()) total += n;
    eq('and every match is counted in what is finally written', total, sent);
}

console.log('7. one write at a time, and the way out');
{
    const s = store();
    const { w } = writer(s);
    put(w, ev('sw1'));
    s.slowMs = 30;
    const first = w.flush();
    put(w, ev('sw2'));                    // matched while the write is in flight
    const second = w.flush();
    await Promise.all([first, second]);
    eq('a flush that finds one in flight starts no second statement', [s.calls, w.size()], [1, 1]);
    await w.flush();
    eq('the next one takes what gathered', [s.calls, Object.fromEntries(s.rows)], [2, { 'event|7|sw1': 1, 'event|7|sw2': 1 }]);
}
{
    const s = store();
    const { w } = writer(s);
    put(w, ev('sw1'));
    s.slowMs = 30;
    void w.flush();
    put(w, ev('sw2'));
    await w.drain();
    eq('drain waits for the write in flight and then writes what gathered behind it', [s.calls, s.rows.size, w.size()], [2, 2, 0]);
}
{
    const s = store();
    const { w } = writer(s);
    put(w, ev('sw1'));
    s.away = true;
    let threw = false;
    try { await w.drain(); } catch { threw = true; }
    eq('at a stop with the database away, drain returns with the match still counted as waiting', [threw, w.size()], [false, 1]);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
