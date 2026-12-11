// The collector's sample writer keeps a batch the database would not take
// and writes it when the database answers (src/workers/sample-writer.ts,
// 2026-11-27). Offline: the copy is a stand-in table with the real one's
// primary key, which refuses a batch the way PostgreSQL does - whole - for a
// row already there (23505) or a value it cannot store (22003), and throws
// with no SQLSTATE at all when it is away.
//
//   node tools/test-sample-writer.ts

import { isDuplicateKey, isRowsFault, keepAgeMs, makeSampleWriter, type CopyOutcome } from '../src/workers/sample-writer.ts';

process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

interface Row { id: number; ts: number; bad?: boolean }

/** A table keyed like `samples`, and the ways a write to it fails. */
function table() {
    const stored: number[] = [];
    const keys = new Set<number>();
    const s = {
        stored,
        calls: 0,
        /** Throw as a refused connection does: no SQLSTATE. */
        away: false,
        /** Answer a lane refusal. */
        busy: false,
        /** Store the rows, THEN throw: the commit landed and its answer did not. */
        commitThenThrow: false,
        /** Go away after this many more calls. */
        awayAfter: -1,
        async copy(part: Row[]): Promise<CopyOutcome> {
            s.calls++;
            if (s.awayAfter === 0) s.away = true;
            if (s.awayAfter >= 0) s.awayAfter--;
            if (s.away) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
            if (s.busy) return { ok: false, reason: 'busy' };
            const seen = new Set<number>();
            for (const r of part) {
                if (keys.has(r.id) || seen.has(r.id)) {
                    throw Object.assign(new Error('duplicate key value violates unique constraint "samples_pkey"'), { code: '23505' });
                }
                seen.add(r.id);
            }
            if (part.some((r) => r.bad)) throw Object.assign(new Error('smallint out of range'), { code: '22003' });
            for (const r of part) { keys.add(r.id); stored.push(r.id); }
            if (s.commitThenThrow) {
                s.commitThenThrow = false;
                throw Object.assign(new Error('Connection terminated unexpectedly'), {});
            }
            return { ok: true, rowCount: part.length };
        },
    };
    return s;
}

function writer(t: ReturnType<typeof table>, opts: { keepMax?: number; keepMaxAgeMs?: number } = {}) {
    const lines: string[] = [];
    const clock = { ms: 1_000_000 };
    const w = makeSampleWriter<Row>({
        copy: (rows) => t.copy(rows),
        ts: (r) => r.ts,
        keepMaxAgeMs: opts.keepMaxAgeMs ?? 240_000,
        keepMax: opts.keepMax ?? 250_000,
        log: (line) => { lines.push(line); },
        describe: (r) => `row ${r.id}`,
        now: () => clock.ms,
    });
    return { w, lines, clock };
}

const rows = (from: number, n: number, ts = 1_000_000): Row[] => Array.from({ length: n }, (_, i) => ({ id: from + i, ts }));
const once = (a: number[]): boolean => new Set(a).size === a.length;

console.log('what counts as the rows\' fault:');
eq('a duplicate key (23505) is a duplicate key', isDuplicateKey({ code: '23505' }), true);
eq('and a rows\' fault', isRowsFault({ code: '23505' }), true);
eq('a value out of range (22003) is a rows\' fault', isRowsFault({ code: '22003' }), true);
eq('a missing partition (23514) is not', isRowsFault({ code: '23514' }), false);
eq('a refused connection is not', isRowsFault(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), false);
eq('an administrator shutdown (57P01) is not', isRowsFault({ code: '57P01' }), false);

console.log('\nhow long a kept row may wait, from the rollup\'s margin:');
eq('five minutes of margin keep four', keepAgeMs(5), 240_000);
eq('two keep one', keepAgeMs(2), 60_000);
eq('one keeps none', keepAgeMs(1), 0);
eq('less than one keeps none', keepAgeMs(0.5), 0);
eq('no number keeps none', keepAgeMs(Number.NaN), 0);

console.log('\na write that works:');
{
    const t = table();
    const { w, lines } = writer(t);
    w.add(rows(0, 10));
    await w.flush();
    eq('the rows are stored', t.stored.length, 10);
    eq('nothing waits', [w.size, w.failing, w.flushing], [0, false, false]);
    eq('nothing is said', lines, []);
    eq('counted', [w.counts().written, w.counts().failures, w.counts().shed], [10, 0, 0]);
    await w.flush();
    eq('an empty queue asks the database nothing', t.calls, 1);
}

console.log('\nthe database away for one flush - the case this was built for:');
{
    const t = table();
    const { w, lines, clock } = writer(t);
    w.add(rows(0, 10));
    t.away = true;
    await w.flush();
    eq('nothing is stored', t.stored.length, 0);
    eq('and the ten rows are kept', [w.size, w.failing], [10, true]);
    eq('one line, which is not an alarm', [lines.length, (lines[0] ?? '').startsWith('ALARM')], [1, false]);
    eq('saying why, how many, and which try', /^sample write failed \(connect ECONNREFUSED.*\) - 10 row\(s\) kept for the next try; failing for 0s, attempt 1$/.test(lines[0] ?? ''), true);
    t.away = false;
    clock.ms += 1000;
    w.add(rows(10, 5, clock.ms));
    await w.flush();
    eq('a second later all fifteen are stored, the kept ones first', t.stored, [...Array(15).keys()]);
    eq('each once', once(t.stored), true);
    eq('nothing waits and nothing is failing', [w.size, w.failing], [0, false]);
    eq('and it says it is over', lines[1], 'sample write recovered after 1 failed attempt(s) over 1s - wrote 15 row(s), the kept ones among them');
    eq('counted: fifteen written, one failed try, none given up', [w.counts().written, w.counts().failures, w.counts().shed], [15, 1, 0]);
}

console.log('\na lane refusal is kept the same way:');
{
    const t = table();
    const { w, lines } = writer(t);
    w.add(rows(0, 4));
    t.busy = true;
    await w.flush();
    eq('kept', [w.size, t.stored.length], [4, 0]);
    eq('and the line names the refusal', (lines[0] ?? '').includes('the lane refused it: busy'), true);
    t.busy = false;
    await w.flush();
    eq('then written', [w.size, t.stored.length], [0, 4]);
}

console.log('\na long failure is not told every second:');
{
    const t = table();
    const { w, lines, clock } = writer(t);
    w.add(rows(0, 3));
    t.away = true;
    for (let i = 0; i < 31; i++) { await w.flush(); clock.ms += 1000; }
    eq('31 tries make five lines', lines.length, 5);
    eq('the first three, the fifteenth and the thirtieth', lines.map((l) => Number(/attempt (\d+)$/.exec(l)?.[1])), [1, 2, 3, 15, 30]);
    eq('and the rows are still there', w.size, 3);
}

console.log('\na kept row is not written past the rollup\'s margin:');
{
    const t = table();
    const { w, lines, clock } = writer(t, { keepMaxAgeMs: 240_000 });
    const t0 = clock.ms;
    w.add(rows(0, 6, t0));
    t.away = true;
    await w.flush();
    clock.ms = t0 + 200_000;
    w.add(rows(6, 2, clock.ms));
    await w.flush();
    eq('at 200 s all eight are still kept', [w.size, w.counts().shed], [8, 0]);
    clock.ms = t0 + 250_000;
    w.add(rows(8, 1, clock.ms));
    t.away = false;
    await w.flush();
    eq('at 250 s the six from the start are given up and the three since are written', t.stored, [6, 7, 8]);
    eq('counted as given up', w.counts().shed, 6);
    eq('with an alarm that says how many and why', lines.some((l) => l.startsWith('ALARM') && l.includes('gave up 6 too old to keep (over 240s)')), true);
    eq('and the line that it is over says so too', (lines.at(-1) ?? '').includes('had given up 6 too old to keep'), true);
}

console.log('\na row is always tried once, whatever its age:');
{
    const t = table();
    const { w, clock } = writer(t, { keepMaxAgeMs: 240_000 });
    w.add(rows(0, 2, clock.ms - 900_000));
    await w.flush();
    eq('two rows fifteen minutes old, never tried, are written', t.stored, [0, 1]);
}
{
    const t = table();
    const { w, clock } = writer(t, { keepMaxAgeMs: 240_000 });
    const t0 = clock.ms;
    w.add(rows(0, 2, t0));
    t.away = true;
    await w.flush();
    clock.ms = t0 + 300_000;
    w.add(rows(2, 1, t0));
    t.away = false;
    await w.flush();
    eq('beside two kept rows that are given up, one as old and never tried is written', [t.stored, w.counts().shed], [[2], 2]);
}
{
    const t = table();
    const { w, clock } = writer(t, { keepMaxAgeMs: 240_000 });
    const t0 = clock.ms;
    w.add(rows(0, 2, t0));
    t.away = true;
    const flushing = w.flush();
    w.add(rows(2, 2, t0));
    await flushing;
    clock.ms = t0 + 300_000;
    t.away = false;
    await w.flush();
    eq('and so are two that arrived while the failing write was in flight', [t.stored, w.counts().shed], [[2, 3], 2]);
}

console.log('\na margin that leaves nothing keeps nothing, and still recovers:');
{
    const t = table();
    const { w, clock } = writer(t, { keepMaxAgeMs: 0 });
    w.add(rows(0, 5, clock.ms - 10));
    t.away = true;
    await w.flush();
    clock.ms += 1000;
    t.away = false;
    w.add(rows(5, 3, clock.ms - 10));
    await w.flush();
    eq('the failed batch is given up at the next try, the new rows are written', t.stored, [5, 6, 7]);
    eq('five given up', [w.counts().shed, w.failing, w.size], [5, false, 0]);
}

console.log('\nthe ceiling gives up the oldest:');
{
    const t = table();
    const { w, lines } = writer(t, { keepMax: 10 });
    t.away = true;
    w.add(rows(0, 8));
    await w.flush();
    eq('eight fit', [w.size, w.counts().shed], [8, 0]);
    w.add(rows(8, 8));
    await w.flush();
    eq('sixteen do not: ten kept, six given up', [w.size, w.counts().shed], [10, 6]);
    eq('with an alarm on the first loss', lines.some((l) => l.startsWith('ALARM sample write failed') && l.includes('gave up 6 past the ceiling of 10, the oldest first')), true);
    t.away = false;
    await w.flush();
    eq('and the ten newest are what is written', t.stored, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
}

console.log('\na write that committed and then threw - its rows are already there:');
{
    const t = table();
    const { w, lines } = writer(t);
    w.add(rows(0, 40));
    t.commitThenThrow = true;
    await w.flush();
    eq('the table has the forty', t.stored.length, 40);
    eq('and the writer, told only of a failure, kept them', [w.size, w.failing], [40, true]);
    w.add(rows(40, 25));
    await w.flush();
    eq('the next flush leaves the forty out and writes the twenty-five', t.stored.length, 65);
    eq('every row is in the table exactly once', once(t.stored), true);
    eq('nothing waits - it is not a wedge', [w.size, w.failing], [0, false]);
    eq('counted as already there, not as lost', [w.counts().alreadyThere, w.counts().refused, w.counts().shed, w.counts().written], [40, 0, 0, 25]);
    eq('said, without an alarm', lines.filter((l) => l.includes('40 sample row(s) were already in the table')).map((l) => l.startsWith('ALARM')), [false]);
    eq(`in a bounded number of copies (${t.calls}, about two a duplicate)`, t.calls <= 2 + 2 * 40 + 2 * Math.ceil(Math.log2(65)) + 2, true);
}

console.log('\na value the database cannot store costs only its own row:');
{
    const t = table();
    const { w, lines } = writer(t);
    const batch = rows(0, 100);
    (batch[37] as Row).bad = true;
    w.add(batch);
    await w.flush();
    eq('ninety-nine are written', t.stored.length, 99);
    eq('one is counted as refused', [w.counts().refused, w.counts().alreadyThere, w.counts().written], [1, 0, 99]);
    eq('nothing waits', [w.size, w.failing], [0, false]);
    eq('and the alarm names it', lines.filter((l) => l.startsWith('ALARM the database refused 1 sample row(s) on their content (smallint out of range)') && l.endsWith('First: row 37')).length, 1);
}

console.log('\nthe database going away while writing around a refused row:');
{
    const t = table();
    const { w } = writer(t);
    const batch = rows(0, 64);
    (batch[50] as Row).bad = true;
    w.add(batch);
    t.awayAfter = 3;
    await w.flush();
    eq('what was not yet written is kept', w.size + t.stored.length, 64);
    eq('and it is failing', w.failing, true);
    t.away = false;
    t.awayAfter = -1;
    await w.flush();
    eq('then everything but the refused row is in the table', t.stored.length, 63);
    eq('each once', once(t.stored), true);
    eq('and nothing waits', [w.size, w.failing, w.counts().refused], [0, false, 1]);
}

console.log('\nrows that arrive during a flush that fails:');
{
    const t = table();
    const { w } = writer(t);
    w.add(rows(0, 3));
    t.away = true;
    const flushing = w.flush();
    eq('a flush is in flight', w.flushing, true);
    w.add(rows(3, 2));
    await w.flush();
    eq('a second flush does not start beside it', t.calls, 1);
    await flushing;
    eq('all five wait, the failed batch first', w.size, 5);
    t.away = false;
    await w.flush();
    eq('and are written in that order', t.stored, [0, 1, 2, 3, 4]);
}

console.log('\na batch as large as the queue gets:');
{
    const t = table();
    const { w } = writer(t);
    w.add(rows(0, 200_000));
    t.away = true;
    await w.flush();
    eq('put back whole, no call with 200,000 arguments', w.size, 200_000);
    t.away = false;
    await w.flush();
    eq('and written', [t.stored.length, w.size], [200_000, 0]);
}

console.log('\nthe counters reset, the queue does not:');
{
    const t = table();
    const { w } = writer(t);
    w.add(rows(0, 2));
    await w.flush();
    w.add(rows(2, 1));
    w.resetCounts();
    eq('written is zero again', w.counts().written, 0);
    eq('and the waiting row still waits', w.size, 1);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
