// The threshold advisor (src/alerts/advisor.ts), offline.
//
//   node tools/test-advisor.ts
//
// What it answers for; the reading and the judgement held against evaluate()
// over generated samples, so the advisor cannot come to judge a sample
// differently from the scan; the scans over stored samples at three paces;
// the counts held against a plain scan-by-scan walk written here, apart from
// the machine; the level beyond which nothing alerts, held against the
// replay either side of it; and the sentences, read as an operator will.

import {
    advisable, readingOf, scanView, scanViews, scanCondition, replay, replayOver, eachScan, phaseOffsets, replayable,
    heldExtreme, heldAcross, outcomeAcross, spreadOf, outcomeOf,
    advise, adviceLines, adviceNumber, adviceSpan, advisorUnit, downSpans, scanTime, scanTimes, scanValues, scanStates,
    ADVISOR_IF_COLUMNS, ADVISOR_MAX_SCANS, ADVISOR_PHASES, ADVISOR_MISSED_POLLS, SCAN_READ, SCAN_FROZEN, SCAN_QUIET,
    type AdvisorClock, type Readings, type ScanView, type Segment,
} from '../src/alerts/advisor.ts';
import { evaluate, LOWER_IS_BAD, type Levels, type RulesConfig, type ScanDoc } from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import { CLEAR_BAND } from '../src/alerts/hysteresis.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

/** A small repeatable generator, so a failure names the same series twice. */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

console.log('the threshold advisor');

// --- what it answers for ---------------------------------------------------------------
console.log('\nwhat it answers for:');
eq('the levelled sensor kinds', ['cpu', 'mem', 'disk', 'temp', 'util', 'fan', 'power', 'battery', 'runtime', 'meter'].map(advisable),
    new Array(10).fill(true));
eq('the three interface rates', ['if-errors', 'if-discards', 'if-util'].map(advisable), [true, true, true]);
eq('not a yes/no state, link down or any other yes/no rule',
    ['state', 'if-down', 'if-speed', 'svc-down', 'path-down', 'no-reading', ''].map(advisable), new Array(7).fill(false));
eq('flapping, the log rate and a check\'s levels too, each from a record of its own (tools/test-advisor-records.ts)',
    ['if-flap', 'log-rate', 'svc-ms', 'path-mos'].map(advisable), [true, true, true, true]);
eq('each interface rate reads its own two columns', ADVISOR_IF_COLUMNS,
    { 'if-errors': ['v2', 'v3'], 'if-discards': ['v4', 'v5'], 'if-util': ['v0', 'v1'], 'if-discard-share': ['v4', 'v5'] });

// --- the reading and the judgement are evaluate()'s -------------------------------------
console.log('\nthe reading and the judgement, against the rule engine:');
{
    const r = rng(7);
    const pick = (): number | null => {
        const x = r();
        return x < 0.12 ? null : x < 0.2 ? 0 : Math.round(r() * 12000) / 100;
    };
    const cfgFor = (kind: string, levels: Levels): RulesConfig => ({
        ...DEFAULT_RULES,
        overrides: [{ scope: 'code', code: 'C1', kind, warn: levels.warn, crit: levels.crit, enabled: true }],
    });
    let sensors = 0, sensorBad = 0;
    for (const kind of ['cpu', 'mem', 'disk', 'temp', 'util', 'fan', 'power', 'battery', 'runtime', 'meter']) {
        const low = LOWER_IS_BAD.has(kind);
        for (let i = 0; i < 400; i++) {
            const levels: Levels = low ? { warn: 50, crit: r() < 0.5 ? 20 : null } : { warn: r() < 0.2 ? null : 60, crit: 90 };
            const value = pick();
            const doc: ScanDoc = {
                devices: [{ name: 'd', host: '10.0.0.1', status: 'up' }],
                metrics: [{ code: 'C1', host: 'd', kind, value, unit: '%', display: 'thing' }],
            };
            const real = evaluate(doc, cfgFor(kind, levels)).find((c) => c.key === 'metric:C1');
            const v = readingOf(kind, value, null, null);
            const mine = scanCondition(kind, v === null ? SCAN_FROZEN : SCAN_READ, v, levels);
            sensors++;
            if (!real || real.severity !== mine.severity || real.frozen !== mine.frozen
                || real.value !== mine.value || real.threshold !== mine.threshold) sensorBad++;
        }
    }
    eq(`${sensors} sensor samples: severity, frozen, value and line all as evaluate() has them`, sensorBad, 0);

    let ifs = 0, ifBad = 0, noSpeed = 0, noSpeedBad = 0;
    for (const [kind, key] of [['if-errors', 'errors'], ['if-discards', 'discards'], ['if-util', 'util']] as const) {
        for (let i = 0; i < 600; i++) {
            const levels: Levels = { warn: r() < 0.2 ? null : 5, crit: 50 };
            const a = pick(), b = pick();
            const speed = kind === 'if-util' ? (r() < 0.1 ? null : 100) : 1e9;
            const cols = { inBps: null as number | null, outBps: null as number | null, inErrorsPerSec: null as number | null,
                outErrorsPerSec: null as number | null, inDiscardsPerSec: null as number | null, outDiscardsPerSec: null as number | null };
            if (kind === 'if-errors') { cols.inErrorsPerSec = a; cols.outErrorsPerSec = b; }
            if (kind === 'if-discards') { cols.inDiscardsPerSec = a; cols.outDiscardsPerSec = b; }
            if (kind === 'if-util') { cols.inBps = a; cols.outBps = b; }
            const doc: ScanDoc = {
                interfaces: [{
                    code: 'C1', name: 'ether1', device: { name: 'd', host: '10.0.0.1', status: 'up' },
                    adminStatus: 'up', operStatus: 'up', speedBps: speed, ...cols,
                }],
            };
            const real = evaluate(doc, cfgFor(kind, levels)).find((c) => c.key === `if:C1:${key}`);
            const v = readingOf(kind, a, b, speed);
            if (kind === 'if-util' && speed === null) {
                // No trusted speed: the engine has no utilization rule at all, and the advisor no reading.
                noSpeed++;
                if (real !== undefined || v !== null) noSpeedBad++;
                continue;
            }
            const mine = scanCondition(kind, v === null ? SCAN_FROZEN : SCAN_READ, v, levels);
            ifs++;
            if (!real || real.severity !== mine.severity || real.frozen !== mine.frozen
                || real.value !== mine.value || real.threshold !== mine.threshold) ifBad++;
        }
    }
    eq(`${ifs} interface samples: the worse direction, and utilization as a share of the speed`, ifBad, 0);
    eq(`${noSpeed} utilization samples with no trusted speed: no rule there, no reading here`, noSpeedBad, 0);
    eq('one direction missing is judged on the other', readingOf('if-discards', null, 7, null), 7);
    eq('both missing is no reading', readingOf('if-errors', null, null, null), null);
    eq('a sensor with no value is no reading', [readingOf('cpu', null, null, null), readingOf('cpu', NaN, null, null)], [null, null]);
}

// --- the scans over stored samples ------------------------------------------------------
console.log('\nthe scans over stored samples:');
const clock = (over: Partial<AdvisorClock> = {}): AdvisorClock =>
    ({ pollS: 30, scanS: 30, raiseScans: 2, clearScans: 2, transient: false, endS: 0, ...over });
/** Readings a poll interval apart from second 1000. */
const series = (vals: Array<number | null>, pollS = 30, t0 = 1000): Readings =>
    ({ t: vals.map((_, i) => t0 + i * pollS), v: vals });
const endOf = (r: Readings, pollS = 30): number => (r.t[r.t.length - 1] as number) + pollS - 1;
{
    const r = series([1, 2, 3, 4, 5]);
    const v = scanView(r, clock({ endS: endOf(r) })) as ScanView;
    eq('polls and scans at one pace: each scan sees one new reading', scanValues(v), [1, 2, 3, 4, 5]);
    eq('  half an interval after each', scanTimes(v), [1015, 1045, 1075, 1105, 1135]);
    const slow = series([1, 2, 3], 60);
    eq('a poll every 60 s, a scan every 30: each reading is seen twice',
        scanValues(scanView(slow, clock({ pollS: 60, endS: endOf(slow, 60) })) as ScanView), [1, 1, 2, 2, 3, 3]);
    const fast = series([1, 2, 3, 4, 5, 6], 15);
    eq('a poll every 15 s: every other reading is seen',
        scanValues(scanView(fast, clock({ pollS: 15, endS: endOf(fast, 15) })) as ScanView), [1, 3, 5]);
    const gap: Readings = { t: [1000, 1030, 1300, 1330], v: [1, 2, 3, 4] };
    const g = scanView(gap, clock({ endS: 1345 })) as ScanView;
    eq(`no sample within ${ADVISOR_MISSED_POLLS} poll intervals of the last: the poll after it failed, the device is down, nothing to judge`,
        scanStates(g), [SCAN_READ, SCAN_READ, SCAN_READ, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN, SCAN_READ, SCAN_READ]);
    eq('  and the last reading is what was seen until then', scanValues(g).slice(0, 5), [1, 2, 2, null, null]);
    eq('a transient device: the gap is it being away',
        scanStates(scanView(gap, clock({ endS: 1345, transient: true })) as ScanView).slice(3, 10), new Array(7).fill(SCAN_QUIET));
    const blank = series([1, null, 3]);
    eq('a sample with no value is a scan with nothing to judge',
        scanStates(scanView(blank, clock({ endS: endOf(blank) })) as ScanView), [SCAN_READ, SCAN_FROZEN, SCAN_READ]);
    eq('no samples, no scans', (scanView({ t: [], v: [] }, clock({ endS: 5000 })) as ScanView).n, 0);
    eq('more scans than it will replay is refused, not shortened',
        scanView(series([1]), clock({ scanS: 1, endS: 1000 + ADVISOR_MAX_SCANS + 10 })), null);
    eq('the samples end before now: the last reading is not carried forward',
        scanStates(scanView(series([1, 2]), clock({ endS: 1030 + 200 })) as ScanView), [SCAN_READ, SCAN_READ, SCAN_READ, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN, SCAN_FROZEN]);

    // Ping says down while SNMP still answers: the samples are there, and
    // the scan froze on the device all the same.
    const busy = series([1, 2, 3, 4, 5, 6]);
    const pinged = scanView(busy, clock({ endS: endOf(busy), down: [[1040, 1100]] })) as ScanView;
    eq('down by ping, samples or not: frozen from the transition to the one back', scanStates(pinged),
        [SCAN_READ, SCAN_FROZEN, SCAN_FROZEN, SCAN_READ, SCAN_READ, SCAN_READ]);
    eq('  the span ends where it says: a scan inside its last second is still down, one at its end is not',
        [(scanView(busy, clock({ endS: endOf(busy), down: [[1040, 1076]] })) as ScanView).s[2],
            (scanView(busy, clock({ endS: endOf(busy), down: [[1040, 1075]] })) as ScanView).s[2]], [SCAN_FROZEN, SCAN_READ]);
    eq('  a transient device down by ping is away', scanStates(scanView(busy, clock({ endS: endOf(busy), transient: true, down: [[1040, 1100]] })) as ScanView),
        [SCAN_READ, SCAN_QUIET, SCAN_QUIET, SCAN_READ, SCAN_READ, SCAN_READ]);
    eq('two spans, the second met after the first is passed',
        scanStates(scanView(busy, clock({ endS: endOf(busy), down: [[1040, 1050], [1100, 1140]] })) as ScanView),
        [SCAN_READ, SCAN_FROZEN, SCAN_READ, SCAN_FROZEN, SCAN_FROZEN, SCAN_READ]);

    eq('ping transitions to spans: only down is down, and one still down runs to now',
        downSpans([{ t: 10, to: 'up' }, { t: 20, to: 'degraded' }, { t: 30, to: 'down' }, { t: 45, to: 'degraded' }, { t: 50, to: 'down' },
            { t: 60, to: 'down' }, { t: 70, to: 'up' }, { t: 90, to: 'down' }], 100), [[30, 45], [50, 70], [90, 100]]);
    eq('  down when the history starts', downSpans([{ t: 0, to: 'down' }, { t: 5, to: 'up' }], 100), [[0, 5]]);
    eq('  never down', downSpans([{ t: 0, to: 'up' }, { t: 5, to: 'unknown' }], 100), []);

    const all = scanViews(r, clock({ endS: endOf(r) })) as ScanView[];
    eq(`${ADVISOR_PHASES} scan timings, spread over one scan interval`, all.map((x) => x.first), [1015, 1020, 1025, 1030, 1035, 1040]);
    eq('  at a steady pace every timing sees each reading once, in turn',
        all.every((x) => x.n >= 4 && scanValues(x).every((val, i, a) => i === 0 || val === (a[i - 1] as number) + 1)), true);
    eq('  the offsets of the timings', phaseOffsets(clock()), [0, 5, 10, 15, 20, 25]);
    // A long steady history: every scan hands on the reading it saw, unchanged, to the last.
    const long = series(Array.from({ length: 5000 }, (_, i) => ((i * 7919) % 1000) / 10));
    const lv = scanView(long, clock({ endS: endOf(long) })) as ScanView;
    eq('  five thousand readings at one pace: five thousand scans, each with its own reading as it was stored',
        [lv.n, scanValues(lv).findIndex((x, i) => x !== long.v[i])], [5000, -1]);
    // The advisor walks the scans; a view is the same walk set down.
    const walked: Array<[number, number, number | null]> = [];
    eachScan(gap, clock({ endS: 1345, down: [[1310, 1320]] }), 5, (T, state, val) => { walked.push([T, state, Number.isNaN(val) ? null : val]); });
    const set = scanView(gap, clock({ endS: 1345, down: [[1310, 1320]] }), 5) as ScanView;
    eq('  walking a timing hands over what its view holds: time, state, reading',
        walked, scanTimes(set).map((t, k): [number, number, number | null] => [t, scanStates(set)[k] as number, scanValues(set)[k] ?? null]));
    eq('  and it walked something', walked.length > 8, true);
    eq('  too many scans: nothing walked, and said', [eachScan(series([1]), clock({ scanS: 1, endS: 1000 + ADVISOR_MAX_SCANS + 10 }), 0, () => { throw new Error('walked'); }),
        replayable(series([1]), clock({ scanS: 1, endS: 1000 + ADVISOR_MAX_SCANS + 10 })), replayable(series([1, 2]), clock({ endS: 1100 }))], [false, false, true]);
    eq('  too many scans at any timing: none', scanViews(series([1]), clock({ scanS: 1, endS: 1000 + ADVISOR_MAX_SCANS + 10 })), null);
}

// --- the machine over the scans, by hand ------------------------------------------------
console.log('\nwhat a level would have done, cases by hand:');
const run = (vals: Array<number | null>, kind: string, levels: Levels, over: Partial<AdvisorClock> = {}) => {
    const pollS = over.pollS ?? 30;
    const r = series(vals, pollS);
    const c = clock({ endS: endOf(r, pollS), ...over });
    return replay(scanView(r, c) as ScanView, kind, levels, c);
};
/** Scan times as "which scan", so the cases below read in scans. */
const nth = (s: number | null): number | null => (s === null ? null : (s - 1015) / 30);
const shape = (i: ReturnType<typeof run>) => i.map((x) => [nth(x.raisedS), nth(x.clearedS), x.severity, nth(x.escalatedS), x.peak]);
eq('one reading over the level is not an alert', shape(run([10, 99, 10, 10], 'if-discards', { warn: 50, crit: null })), []);
eq('two in a row is: raised at the second, cleared after two normal scans',
    shape(run([10, 99, 98, 10, 10, 10], 'if-discards', { warn: 50, crit: null })), [[2, 4, 'warn', null, 99]]);
eq('at the level counts as over it', shape(run([50, 50, 0, 0], 'if-discards', { warn: 50, crit: null })), [[1, 3, 'warn', null, 50]]);
eq('one normal scan between two breaches: it never ended', shape(run([60, 60, 10, 60, 10, 10], 'if-discards', { warn: 50, crit: null })),
    [[1, 5, 'warn', null, 60]]);
eq('two separate times are two alerts', shape(run([60, 60, 10, 10, 60, 60, 10, 10], 'if-discards', { warn: 50, crit: null })),
    [[1, 3, 'warn', null, 60], [5, 7, 'warn', null, 60]]);
eq(`a processor's clear band (${CLEAR_BAND.cpu}): under the level but inside the band is neither over nor clear`,
    shape(run([90, 90, 83, 83, 83, 83, 70, 70], 'cpu', { warn: 85, crit: null })), [[1, 7, 'warn', null, 90]]);
eq('  the same readings on a kind with no band clear at once', shape(run([90, 90, 83, 83, 83, 83, 70, 70], 'if-discards', { warn: 85, crit: null })),
    [[1, 3, 'warn', null, 90]]);
eq('warn then crit is one alert that escalated, and stays crit', shape(run([60, 60, 95, 60, 10, 10], 'if-discards', { warn: 50, crit: 90 })),
    [[1, 5, 'crit', 2, 95]]);
eq('straight to crit', shape(run([95, 95, 10, 10], 'if-discards', { warn: 50, crit: 90 })), [[1, 3, 'crit', null, 95]]);
eq('only a crit level: under it nothing', shape(run([60, 60, 60, 95, 95, 0, 0], 'if-discards', { warn: null, crit: 90 })), [[4, 6, 'crit', null, 95]]);
eq('no level at all, nothing to replay', run([99, 99, 99], 'cpu', { warn: null, crit: null }), []);
eq('still over at the end: open, with no clear', shape(run([10, 60, 60, 60], 'if-discards', { warn: 50, crit: null })), [[2, null, 'warn', null, 60]]);
eq('samples with no value in the middle neither clear it nor count against it',
    shape(run([60, 60, null, null, null, 60, 10, 10], 'if-discards', { warn: 50, crit: null })), [[1, 7, 'warn', null, 60]]);
eq('  nor do they raise: one over, a blank, one over is two in a row',
    shape(run([10, 60, null, 60, 10, 10], 'if-discards', { warn: 50, crit: null })), [[3, 5, 'warn', null, 60]]);
eq('low is bad for a battery: at or under the level', shape(run([80, 50, 45, 80, 80, 80], 'battery', { warn: 50, crit: 20 })).map((x) => x.slice(0, 3)),
    [[2, 4, 'warn']]);
eq(`  and its band (${CLEAR_BAND.battery}) is above the level: 80 clears it, 53 would not`,
    [shape(run([45, 45, 53, 53, 53], 'battery', { warn: 50, crit: null })).map((x) => x[1]),
        shape(run([45, 45, 80, 80], 'battery', { warn: 50, crit: null })).map((x) => x[1])], [[null], [3]]);
eq('a poll every 60 s: one reading is seen by two scans, and alerts',
    run([10, 99, 10, 10], 'if-discards', { warn: 50, crit: null }, { pollS: 60 }).length, 1);
eq('a poll every 15 s: two readings in a row over can be seen once, and not alert',
    run([10, 10, 99, 99, 10, 10, 10, 10], 'if-discards', { warn: 50, crit: null }, { pollS: 15 }).length, 0);
{
    // An alert open when the device stops answering: frozen, so it stays
    // open across the gap; a transient device's clears as it leaves.
    const r: Readings = { t: [1000, 1030, 1060, 4000, 4030, 4060], v: [60, 60, 60, 10, 10, 10] };
    const c = clock({ endS: 4075 });
    const stay = replay(scanView(r, c) as ScanView, 'if-discards', { warn: 50, crit: null }, c);
    eq('open when the device goes quiet: one alert, open until it is back and normal', stay.map((x) => [x.raisedS, x.clearedS]), [[1045, 4045]]);
    const t = clock({ endS: 4075, transient: true });
    const gone = replay(scanView(r, t) as ScanView, 'if-discards', { warn: 50, crit: null }, t);
    eq('  a transient device: it clears two scans after it stopped answering', gone.map((x) => [x.raisedS, x.clearedS]), [[1045, 1165]]);
}
eq('three scans to raise, when the server is set so', run([60, 60, 10, 60, 60, 60, 10, 10], 'if-discards', { warn: 50, crit: null }, { raiseScans: 3 })
    .map((x) => nth(x.raisedS)), [5]);

// --- the counts, against a walk written apart from the machine ---------------------------
console.log('\nthe counts, against a plain scan-by-scan walk:');
{
    /** Raise after `raise` scans over in a row, clear after `clear` under in a
     *  row, frozen scans skipped, a quiet scan read as under. No band, one level. */
    const walk = (v: ScanView, level: number, raise: number, clear: number): Array<[number, number | null]> => {
        const out: Array<[number, number | null]> = [];
        let over = 0, under = 0, open = false;
        for (let k = 0; k < v.n; k++) {
            if (v.s[k] === SCAN_FROZEN) continue;
            const breach = v.s[k] === SCAN_READ && (v.v[k] as number) >= level;
            if (!open) {
                over = breach ? over + 1 : 0;
                if (over >= raise) { open = true; under = 0; out.push([scanTime(v, k), null]); }
            } else if (breach) {
                under = 0;
            } else {
                under++;
                if (under >= clear) { open = false; over = 0; (out[out.length - 1] as [number, number | null])[1] = scanTime(v, k); }
            }
        }
        return out;
    };
    const r = rng(42);
    let cases = 0, bad = 0, alerts = 0;
    for (let n = 0; n < 300; n++) {
        const pollS = [15, 30, 60][Math.floor(r() * 3)] as number;
        const raise = 1 + Math.floor(r() * 3), clear = 1 + Math.floor(r() * 3);
        const t: number[] = [], v: Array<number | null> = [];
        let at = 5000, level = r() * 100;
        for (let i = 0; i < 400; i++) {
            at += pollS + (r() < 0.03 ? pollS * (2 + Math.floor(r() * 8)) : 0);   // now and then, a gap
            if (r() < 0.1) level = r() * 100;
            t.push(at);
            v.push(r() < 0.05 ? null : Math.round((level + (r() - 0.5) * 30) * 10) / 10);
        }
        const c = clock({ pollS, raiseScans: raise, clearScans: clear, transient: r() < 0.3, endS: at + pollS });
        const view = scanView({ t, v }, c) as ScanView;
        const mine = replay(view, 'if-discards', { warn: 50, crit: null }, c).map((x) => [x.raisedS, x.clearedS]);
        const want = walk(view, 50, raise, clear);
        cases++; alerts += want.length;
        if (JSON.stringify(mine) !== JSON.stringify(want)) bad++;
    }
    eq(`${cases} generated series at three paces, with gaps and blanks (${alerts} alerts in all): every raise and clear at the same scan`, bad, 0);
    eq('  and the walk found alerts to compare', alerts > 500, true);
}

// --- the level beyond which nothing alerts ----------------------------------------------
console.log('\nthe level beyond which nothing would have alerted:');
{
    const v = (vals: Array<number | null>, kind = 'cpu', over: Partial<AdvisorClock> = {}) => {
        const r = series(vals);
        const c = clock({ endS: endOf(r), ...over });
        return heldExtreme(scanView(r, c) as ScanView, kind, c.raiseScans);
    };
    eq('a single spike is not held: the highest two in a row is', v([10, 99, 10, 40, 45, 10])?.value, 40);
    eq('  and when: the scan that would have raised', v([10, 99, 10, 40, 45, 10])?.atS, 1015 + 4 * 30);
    eq('three scans to raise: the highest three in a row', v([10, 80, 80, 10, 50, 60, 70], 'cpu', { raiseScans: 3 })?.value, 50);
    eq('low is bad: the lowest it held', v([80, 5, 80, 30, 25, 80], 'battery')?.value, 30);
    eq('fewer readings than an alert needs: nothing held', v([99]), null);
    eq('a blank between two does not break the pair', v([10, 70, null, 60, 10])?.value, 60);

    const r = rng(99);
    let cases = 0, atBad = 0, beyondBad = 0;
    for (let n = 0; n < 200; n++) {
        const kind = ['cpu', 'temp', 'if-discards', 'if-util', 'battery', 'runtime', 'disk'][Math.floor(r() * 7)] as string;
        const low = LOWER_IS_BAD.has(kind);
        const pollS = [15, 30, 60][Math.floor(r() * 3)] as number;
        const raise = 1 + Math.floor(r() * 3);
        const t: number[] = [], vals: Array<number | null> = [];
        let at = 9000;
        for (let i = 0; i < 300; i++) {
            at += pollS + (r() < 0.02 ? pollS * 6 : 0);
            t.push(at);
            vals.push(r() < 0.05 ? null : Math.round(r() * 1000) / 10);
        }
        const c = clock({ pollS, raiseScans: raise, transient: r() < 0.3, endS: at + pollS });
        const view = scanView({ t, v: vals }, c) as ScanView;
        const held = heldExtreme(view, kind, raise);
        if (held === null) continue;
        cases++;
        const atIt = replay(view, kind, { warn: held.value, crit: null }, c);
        const beyond = replay(view, kind, { warn: low ? held.value - 0.05 : held.value + 0.05, crit: null }, c);
        if (atIt.length === 0 || (atIt[0] as { raisedS: number }).raisedS > held.atS) atBad++;
        if (beyond.length !== 0) beyondBad++;
    }
    eq(`${cases} generated series, seven kinds: a warn AT that level alerts, by the scan it names`, atBad, 0);
    eq('  and a warn just beyond it never does', beyondBad, 0);

    // Across the scan timings: beyond the level named, no timing alerts; at it, some timing does.
    let across = 0, acrossAt = 0, acrossBeyond = 0, walkCases = 0, walkBad = 0;
    for (let n = 0; n < 120; n++) {
        const kind = ['cpu', 'if-discards', 'battery'][Math.floor(r() * 3)] as string;
        const low = LOWER_IS_BAD.has(kind);
        const t: number[] = [], vals: Array<number | null> = [], down: Array<[number, number]> = [];
        let at = 9000;
        for (let i = 0; i < 300; i++) {
            at += 28 + r() * 4 + (r() < 0.02 ? 200 : 0);
            if (r() < 0.03) down.push([at + 3, at + 3 + r() * 70]);
            t.push(at);
            vals.push(r() < 0.05 ? null : Math.round(r() * 1000) / 10);
        }
        const spans = down.filter((d, i) => i === 0 || d[0] > (down[i - 1] as [number, number])[1]);
        const c = clock({ transient: r() < 0.3, endS: at + 30, down: spans });
        const rr: Readings = { t, v: vals };
        const held = heldAcross(rr, kind, c);
        if (held === null) continue;
        across++;
        if (outcomeAcross(rr, kind, { warn: held.value, crit: null }, c).alerts === 0) acrossAt++;
        if (outcomeAcross(rr, kind, { warn: low ? held.value - 0.05 : held.value + 0.05, crit: null }, c).alerts !== 0) acrossBeyond++;
        // Walked or set down, the same alerts and the same held level.
        const views = scanViews(rr, c) as ScanView[];
        const offs = phaseOffsets(c);
        const levels = { warn: 60, crit: 90 };
        for (let p = 0; p < views.length; p++) {
            walkCases++;
            // (Whether the first was under way at the start is told apart by the first READING, which only the walk has.)
            const bare = (list: ReturnType<typeof replay> | null) => JSON.stringify((list ?? []).map(({ fromStart: _f, ...x }) => x));
            if (bare(replayOver(rr, c, offs[p] as number, kind, levels)) !== bare(replay(views[p] as ScanView, kind, levels, c))) walkBad++;
        }
        const each = views.map((v) => heldExtreme(v, kind, 2)).filter((h) => h !== null).map((h) => (h as { value: number }).value);
        if (held.value !== (low ? Math.min(...each) : Math.max(...each))) walkBad++;
    }
    eq(`${across} series with uneven polls and ping-down spans, every timing: a warn at the level named alerts at some timing`, acrossAt, 0);
    eq('  and just beyond it at none', acrossBeyond, 0);
    eq(`  ${walkCases} timings of them, walked and set down: the same alerts, and the same held level`, walkBad, 0);
}

// --- where the readings sat -------------------------------------------------------------
console.log('\nwhere the readings sat:');
{
    const vals = Array.from({ length: 100 }, (_, i) => i + 1);   // 1..100
    const sp = spreadOf({ t: vals.map((_, i) => 100 + i), v: vals });
    eq('1 to 100: the 5th, 50th and 95th are readings that were taken', [sp?.p05, sp?.p50, sp?.p95], [5, 50, 95]);
    eq('  the ends, and when', [sp?.min, sp?.minS, sp?.max, sp?.maxS], [1, 100, 100, 199]);
    const some = spreadOf({ t: [1, 2, 3, 4], v: [7, null, 3, null] });
    eq('samples with no value are counted apart', [some?.readings, some?.blank, some?.min, some?.max], [2, 2, 3, 7]);
    eq('one reading is its own spread', [spreadOf({ t: [1], v: [4] })?.p05, spreadOf({ t: [1], v: [4] })?.p95], [4, 4]);
    eq('none at all', spreadOf({ t: [1, 2], v: [null, null] }), null);
    eq('the first of equal highs is the one named', spreadOf({ t: [1, 2, 3], v: [9, 9, 1] })?.maxS, 1);
}

// --- a pair of levels, summed -----------------------------------------------------------
console.log('\nwhat a pair of levels did, summed:');
{
    const end = 30 * 86400;
    const o = outcomeOf([
        { raisedS: end - 12 * 86400, clearedS: end - 12 * 86400 + 600, severity: 'warn', escalatedS: null, peak: 88 },
        { raisedS: end - 3 * 86400, clearedS: end - 3 * 86400 + 60, severity: 'crit', escalatedS: end - 3 * 86400 + 30, peak: 99 },
        { raisedS: end - 300, clearedS: null, severity: 'warn', escalatedS: null, peak: 86 },
    ], { warn: 85, crit: 95 }, end);
    eq('three alerts, one reaching crit, two in the last week, the last still open', o,
        { warn: 85, crit: 95, alerts: 3, fewest: 3, reachedCrit: 1, lastWeek: 2, openS: 960, longestS: 600, lastRaisedS: end - 300, openNow: true, fromStart: false });
    eq('none', outcomeOf([], { warn: 85 } as Levels, end),
        { warn: 85, crit: null, alerts: 0, fewest: 0, reachedCrit: 0, lastWeek: 0, openS: 0, longestS: 0, lastRaisedS: null, openNow: false, fromStart: false });
}

// --- the sentences ----------------------------------------------------------------------
console.log('\nthe sentences, as the page shows them:');
const text = (lines: Segment[][]): string[] => lines.map((l) => l.map((s) => (typeof s === 'string' ? s : `<${s.t}>`)).join(''));
eq('numbers: as many places as the size wants',
    [1234.4, 287.5, 88.44, 71.25, 5.254, 0.5, 0.0042, 100, 0, 27.66, 12000, -3.5].map(adviceNumber),
    ['1,234', '287.5', '88.44', '71.25', '5.25', '0.5', '0.0042', '100', '0', '27.66', '12,000', '-3.5']);
eq('spans', [45, 119, 120, 3540, 7200, 12600, 172800, 14.78 * 86400].map(adviceSpan),
    ['45 s', '119 s', '2 min', '59 min', '2 h', '3.5 h', '2 days', '14.8 days']);
eq('units as a card writes them', [advisorUnit('cpu', '%'), advisorUnit('temp', 'C'), advisorUnit('fan', 'rpm'), advisorUnit('meter', ''),
    advisorUnit('if-discards', null), advisorUnit('if-util', null)], ['%', ' C', ' rpm', '', '/s', '%']);
{
    // Fourteen days of a processor at a poll every 30 s: quiet, with a
    // nightly two-minute job at 100 and one single-poll spike to 97.
    const t: number[] = [], v: number[] = [];
    const day = 86400, start = 1_000_000_000 - (1_000_000_000 % day);
    for (let s = start; s < start + 14 * day; s += 30) {
        const inDay = s % day;
        const night = inDay >= 1860 && inDay < 1980;           // 00:31 to 00:33
        const spike = s === start + 5 * day + 40000;
        t.push(s);
        v.push(night ? 100 : spike ? 97 : 4 + ((s / 30) % 10));
    }
    const c = clock({ endS: start + 14 * day });
    const r: Readings = { t, v };
    const a = advise(r, 'cpu', '%', { warn: 85, crit: 95 }, c);
    eq('a nightly job and one spike, warn 85 / crit 95', text(adviceLines(a!)), [
        `This sensor, last 14 days (40,320 readings): 9 in 10 were between 4 and 13%; the highest was 100% (<${start + 1860}>).`,
        `It held there for the 2 scans in a row an alert needs (<${start + 1860 + 45}>), so only a level above 100% would have stayed silent.`,
        `warn 85 / crit 95: 14 alerts in that time (14 reaching crit), 7 of them in the last 7 days; open 28 min in all, the longest 2 min; the last began <${start + 13 * day + 1860 + 45}>.`,
    ]);
    eq('  the spike alone would not have alerted: at 99 the nights still do, 14 times', a?.outcome?.alerts, 14);
    const hi = advise(r, 'cpu', '%', { warn: null, crit: 101 }, c);
    eq('a level it never reached', text(adviceLines(hi!))[2], 'crit 101: no alert in that time.');
    const none = advise(r, 'cpu', '%', null, c);
    eq('no level typed', text(adviceLines(none!))[2], 'Type a level to see what it would have done over that time.');

    // The spike is the highest, the held level lower: the two are said apart.
    const t2: number[] = [], v2: number[] = [];
    for (let s = start; s < start + 3 * day; s += 30) {
        t2.push(s);
        v2.push(s === start + 5000 * 30 ? 97 : (s >= start + 100 * 30 && s < start + 104 * 30) ? 71.25 : 40);
    }
    const b = advise({ t: t2, v: v2 }, 'temp', 'C', { warn: 70, crit: null }, clock({ endS: start + 3 * day }));
    eq('a spike above what it held', text(adviceLines(b!)), [
        `This sensor, last 3 days (8,640 readings): 9 in 10 were 40 C; the highest was 97 C (<${start + 5000 * 30}>).`,
        `An alert needs 2 scans in a row at a level. The highest it held that long was 71.25 C (<${start + 101 * 30 + 15}>): a level above that would have stayed silent.`,
        `warn 70: 1 alert in that time; open 2 min; the last began <${start + 101 * 30 + 15}>.`,
    ]);

    const short = advise({ t: [start, start + 30, start + 60], v: [1, 2, 3] }, 'if-discards', null, { warn: 5, crit: 50 }, clock({ endS: start + 75 }));
    eq('an interface, and too little history', text(adviceLines(short!)), [
        `This interface's discards, last 75 s (3 readings): 9 in 10 were between 1 and 3/s; the highest was 3/s (<${start + 60}>).`,
        'That is under two days - too little to choose a level by.',
        `An alert needs 2 scans in a row at a level. The highest it held that long was 2/s (<${start + 75}>): a level above that would have stayed silent.`,
        'warn 5 / crit 50: no alert in that time.',
    ]);

    const batt = advise({ t: t2, v: t2.map((s) => (s >= start + 200 * 30 && s < start + 260 * 30 ? 35 : 100)) }, 'battery', '%',
        { warn: 50, crit: 20 }, clock({ endS: start + 3 * day }));
    eq('low is bad: the lowest, and below', text(adviceLines(batt!)).slice(0, 2), [
        `This sensor, last 3 days (8,640 readings): 9 in 10 were 100%; the lowest was 35% (<${start + 200 * 30}>).`,
        `It held there for the 2 scans in a row an alert needs (<${start + 201 * 30 + 15}>), so only a level below 35% would have stayed silent.`,
    ]);
    eq('  one alert, still counted once', batt?.outcome?.alerts, 1);

    // OVER THE LEVEL WHERE THE HISTORY BEGINS (found on the drill VM: a
    // sensor with warn 1 set weeks before, its alert open ever since, read
    // "1 alert in that time ... the last began" on the first day of raw
    // readings kept). An alert that raises before any scan has seen the
    // reading normal did not begin there.
    const d3 = { endS: start + 3 * day };
    const over = advise({ t: t2, v: t2.map(() => 26) }, 'cpu', '%', { warn: 1, crit: 95 }, clock(d3));
    eq('over the level from the first reading to the last: one alert, and it did not begin with the history',
        [over?.outcome?.alerts, over?.outcome?.fromStart, text(adviceLines(over!))[2]],
        [1, true, 'warn 1 / crit 95: 1 alert in that time; open 3 days; it began before this history does and would be open now.']);
    const twice = advise({ t: t2, v: t2.map((s, i) => (i < 100 || (i >= 2000 && i < 2010) ? 90 : 10)) }, 'cpu', '%', { warn: 85, crit: null }, clock(d3));
    eq('  over it at the start, normal, then over it again: the last has a beginning, the first is said not to',
        [twice?.outcome?.alerts, twice?.outcome?.fromStart, text(adviceLines(twice!))[2]],
        [2, true, `warn 85: 2 alerts in that time; open 55 min in all, the longest 50 min; the last began <${start + 2001 * 30 + 15}>. The first began before this history does.`]);
    const later = advise({ t: t2, v: t2.map((s, i) => (i >= 5 && i < 100 ? 90 : 10)) }, 'cpu', '%', { warn: 85, crit: null }, clock(d3));
    eq('  normal for a few readings first: it began where it says', [later?.outcome?.fromStart, text(adviceLines(later!))[2].includes('the last began <')], [false, true]);
    const blip = advise({ t: t2, v: t2.map((s, i) => (i === 0 || (i >= 300 && i < 320) ? 90 : 10)) }, 'cpu', '%', { warn: 85, crit: null }, clock(d3));
    eq('  over it for the first reading alone, normal for hours, then an alert: that one began where it says',
        [blip?.outcome?.alerts, blip?.outcome?.fromStart], [1, false]);
    const blankFirst = advise({ t: t2, v: t2.map((s, i) => (i < 3 ? null : i < 100 ? 90 : 10)) }, 'cpu', '%', { warn: 85, crit: null }, clock(d3));
    eq('  readings with no value and then over it: still nothing normal seen before it', blankFirst?.outcome?.fromStart, true);
    const gone = replay(scanView({ t: [start, start + 30, start + 60, start + 4000, start + 4030, start + 4060, start + 4090], v: [10, 10, 10, 90, 90, 90, 10] },
        clock({ endS: start + 4100, transient: true })) as ScanView, 'cpu', { warn: 85, crit: null }, clock());
    eq('  a transient device away and then back over it: it was seen normal first', gone.map((x) => x.fromStart ?? false), [false]);
    // A reading that never moved: no "highest (when)", nothing "held" - found
    // on the lab's page, where a port that discarded nothing read "the
    // highest was 0/s (Nov 14)... only a level above 0/s would have stayed
    // silent".
    const still = advise({ t: t2, v: t2.map(() => 0) }, 'if-discards', null, { warn: 5, crit: 50 }, clock({ endS: start + 3 * day }));
    eq('a reading that never moved is said as that', text(adviceLines(still!)), [
        "This interface's discards, last 3 days (8,640 readings): every one was 0/s.",
        'A level above that would have stayed silent.',
        'warn 5 / crit 50: no alert in that time.',
    ]);
    const full = advise({ t: t2, v: t2.map(() => 100) }, 'battery', '%', null, clock({ endS: start + 3 * day }));
    eq('  and where low is bad, below', text(adviceLines(full!)).slice(0, 2),
        ['This sensor, last 3 days (8,640 readings): every one was 100%.', 'A level below that would have stayed silent.']);
    const blank = advise({ t: [start, start + 30], v: [null, null] }, 'cpu', '%', { warn: 85, crit: 95 }, clock({ endS: start + 60 }));
    eq('nothing but samples with no value', text(adviceLines(blank!)),
        ['No readings of this sensor are in the raw history kept, so there is nothing to judge a level by.']);
    const empty = advise({ t: [], v: [] }, 'if-util', null, { warn: 80, crit: 95 }, clock({ endS: start }));
    eq('no samples at all', text(adviceLines(empty!)),
        ["No readings of this interface's utilization are in the raw history kept, so there is nothing to judge a level by."]);
    const one = advise({ t: t2, v: v2 }, 'temp', 'C', { warn: 70, crit: null }, clock({ endS: start + 3 * day, raiseScans: 1 }));
    eq('a server set to alert on one scan says so', text(adviceLines(one!))[1],
        'One scan at a level is enough to alert here, so only a level above 97 C would have stayed silent.');
    const some = advise({ t: [start, start + 30, start + 60, start + 90], v: [5, null, 6, 7] }, 'cpu', '%', null, clock({ endS: start + 100 }));
    eq('samples with no value are said', text(adviceLines(some!))[0],
        `This sensor, last 100 s (3 readings, 1 more with none): 9 in 10 were between 5 and 7%; the highest was 7% (<${start + 90}>).`);
    // Two readings over the level, and ping down across the first of them
    // for part of its half-minute: whether two scans saw it over depends on
    // when they ran, and the advisor says so instead of choosing.
    const edge: Readings = { t: [start, start + 30, start + 60, start + 90, start + 120, start + 150], v: [10, 99, 99, 10, 10, 10] };
    const ec = clock({ endS: start + 175, down: [[start + 25, start + 52]] });
    const ea = advise(edge, 'if-discards', null, { warn: 50, crit: null }, ec);
    eq('the timings disagree: the most and the fewest', [ea?.outcome?.alerts, ea?.outcome?.fewest], [1, 0]);
    eq('  said as a range, the rest named as the most', text(adviceLines(ea!))[3],
        'warn 50: none to 1 alert in that time. Some of it lasted only about as long as an alert needs, so the count depends on when in each 30 s '
        + `the scans ran. Counting the most: open 60 s; the last began <${start + 85}>.`);
    eq('  the level it held is the most extreme any timing saw', ea?.held?.value, 99);
    eq('  and it began inside the history: its first reading was normal, though ping hid it from the first scan', ea?.outcome?.fromStart, false);
    eq('too many scans to replay: no answer rather than part of one',
        advise({ t: [0], v: [1] }, 'cpu', '%', null, clock({ scanS: 1, endS: ADVISOR_MAX_SCANS + 100 })), null);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
