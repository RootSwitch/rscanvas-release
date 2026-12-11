// Hysteresis, through the REAL machine: the flapping sensor raises once and
// holds, instead of raising and clearing on every crossing.
//
//   node tools/test-hysteresis.ts

import { step, type AlertRow, type MachineConfig } from '../src/alerts/machine.ts';
import { insideClearBand, clearBandThreshold, clearLine, CLEAR_BAND, CLEAR_BELOW_PCT } from '../src/alerts/hysteresis.ts';
import { levelSeverity, type Condition, type Levels, type Severity } from '../src/alerts/rules.ts';

let pass = 0, fail = 0;
const ok = (l: string): void => { pass++; console.log(`  ok   ${l}`); };
const bad = (l: string): void => { fail++; console.log(`  FAIL ${l}`); };
const eq = (l: string, got: unknown, want: unknown): void => {
    JSON.stringify(got) === JSON.stringify(want) ? ok(l) : bad(`${l} - wanted ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};

const CFG: MachineConfig = { raiseScans: 2, clearScans: 2, missingScans: 3 };
const T0 = new Date('2026-08-18T00:00:00Z');
const tick = (n: number): Date => new Date(T0.getTime() + n * 30_000);

/** A temperature reading against warn 45, exactly the shape a mini PC drew. */
const temp = (value: number): Condition => ({
    key: 'temp:node-4:composite', severity: value >= 45 ? 'warn' : null, frozen: false,
    kind: 'temp', host: 'node-4', code: 'NODE4C', label: 'node-4 Temp: Composite',
    value, threshold: 45, unit: 'C',
});

function run(seq: Condition[]): { row: AlertRow | null; events: string[]; states: string[] } {
    let row: AlertRow | null = null;
    const events: string[] = [], states: string[] = [];
    seq.forEach((c, i) => {
        const r = step(row, c, CFG, tick(i));
        if (r.action === 'delete') { row = null; states.push('-'); return; }
        if (r.action !== 'none') { row = r.row; if (r.event !== null) events.push(r.event); }
        states.push(row?.state ?? '-');
    });
    return { row, events, states };
}

console.log('the pure band:');
eq('temp band is 2C', CLEAR_BAND.temp, 2);
eq('44.9C against warn 45 is INSIDE the band - held', insideClearBand('temp', 44.9, 45), true);
eq('43.0C is at the band edge - held (must fall BELOW threshold - band)', insideClearBand('temp', 43.0, 45), true);
eq('42.9C is past the band - clears', insideClearBand('temp', 42.9, 45), false);
eq('a kind with no band never holds', insideClearBand('nosuchkind', 44.9, 45), false);
eq('a null value never holds', insideClearBand('temp', null, 45), false);
eq('LOWER_IS_BAD: battery at 52 against warn 50 is inside a 5% band ABOVE - held', insideClearBand('battery', 52, 50), true);
eq('battery at 55.0 is AT the edge - held', insideClearBand('battery', 55.0, 50), true);
eq('battery at 55.1 has climbed past the band - clears', insideClearBand('battery', 55.1, 50), false);

console.log('\nthe table names the kinds the RULES emit, not near-misses:');
// The defect this section pins (2026-09-01 review): the table listed 'util'
// with a comment claiming link utilization, but rules.ts emits kind
// 'if-util' for interfaces - so the kind most likely to flap at 80% had no
// band, and no test here mentioned it. A band asserted per EMITTED kind
// cannot rot that way again.
eq('if-util (the kind rules.ts emits for links) has a band', CLEAR_BAND['if-util'], 5);
eq('76% against warn 80 is inside the if-util band - held', insideClearBand('if-util', 76, 80), true);
eq('74.9% is past the band - clears', insideClearBand('if-util', 74.9, 80), false);
// Deliberate zeros, asserted so a change here is a decision and not a drift:
// error and discard rates are spiky by nature, and a band in /s is a claim
// about jitter nobody has measured. See the note in hysteresis.ts.
eq('if-errors has NO band, deliberately (undecided, not forgotten)', insideClearBand('if-errors', 0.1, 1), false);
eq('if-discards has NO band, deliberately', insideClearBand('if-discards', 0.1, 1), false);

// THE COMPLETE TABLE, pinned entry by entry (review 4c item 9): a band is a
// per-kind decision, and this assertion is what makes adding a kind - or
// nudging a number - a decision someone states instead of a drift nobody
// sees. The deliberate zeros are listed too, each with its reason, so the
// if-util hole (a comment claiming coverage the emitted kind never had)
// cannot re-form around a kind this list forgot.
{
    const want: Record<string, number> = {
        temp: 2, cpu: 5, mem: 3, disk: 3, util: 5, 'if-util': 5, fan: 200, battery: 5,
        // Slice 65: a sensor's rise over its week, judged against its gate.
        'temp-change': 1,
        // Link flapping: drops in the last hour (tools/test-linkflap.ts holds
        // its band through the machine, and that none is never held).
        'if-flap': 1,
    };
    const got = Object.fromEntries(Object.entries(CLEAR_BAND).sort());
    eq('the band table is EXACTLY its ten decisions, no more and no fewer',
        got, Object.fromEntries(Object.entries(want).sort()));
    // Kinds the rules emit that carry NO band, each on purpose:
    // device-down / if-down are booleans (a band over true/false is
    // meaningless); if-errors / if-discards are spiky rates awaiting the
    // flap report's field evidence; event kinds clear by TTL, not by value;
    // a room's change alert (slice 65) has no single gate to hold a band to.
    for (const kind of ['device-down', 'if-down', 'if-errors', 'if-discards', 'event', 'temp-room']) {
        eq(`${kind} is a deliberate zero`, insideClearBand(kind, 1, 2), false);
    }
    // THE OTHER TABLE: a band that is a SHARE of the line crossed, for a
    // kind whose line may be 40 or 40,000 (a device's log lines - tools/
    // test-lograte.ts holds it through the machine). Pinned the same way,
    // and a kind is in one table or the other, never both.
    eq('the share table is EXACTLY its one decision', { ...CLEAR_BELOW_PCT }, { 'log-rate': 80 });
    eq('no kind has both an amount and a share', Object.keys(CLEAR_BELOW_PCT).filter((k) => k in CLEAR_BAND), []);
    eq('raised at 500 it is held at 400 - four fifths - and clears at 399',
        [insideClearBand('log-rate', 400, 500), insideClearBand('log-rate', 399, 500)], [true, false]);
    eq('the share moves with the line: at 40 it is held at 32 and clears at 31',
        [insideClearBand('log-rate', 32, 40), insideClearBand('log-rate', 31, 40)], [true, false]);
}

console.log('\nthe mini PC replay - 45.85 / 44.85 / 45.85 / 44.85 ..., the shape that cleared five times:');
{
    const seq = [45.85, 45.85, 44.85, 44.85, 45.85, 45.85, 44.85, 44.85, 45.85, 45.85, 44.85, 44.85].map(temp);
    const r = run(seq);
    eq('raises exactly ONCE across twelve oscillating scans', r.events, ['raise']);
    eq('and is still active at the end - never cleared, never re-raised', r.row?.state, 'active');
    eq('the displayed value tracks the reading while held', r.row?.value, 44.85);
}

console.log('\nand a genuine cool-down still clears:');
{
    const seq = [45.85, 45.85, 44.85, 43.5, 42.5, 41.0].map(temp);
    const r = run(seq);
    eq('raise, then clear once the value falls PAST the band', r.events, ['raise', 'clear']);
    eq('states: pending, active, held, held, clearing, cleared',
        r.states, ['pending', 'active', 'active', 'active', 'clearing', 'cleared']);
}

console.log('\nwhat the band must NOT do:');
{
    // A pending alert (never raised) that goes normal inside the band is
    // DELETED, not held: nothing was sent, nothing to protect.
    const r = run([temp(45.85), temp(44.9)]);
    eq('a pending alert going normal inside the band is deleted, not held', r.row, null);
}
{
    // The band never suppresses a raise or an escalation.
    const seq = [temp(45.85), temp(45.85), { ...temp(56), severity: 'crit' as Severity }];
    const r = run(seq);
    eq('a breach is never held - escalation still fires', r.events, ['raise', 'escalate']);
}
{
    // clearScans still counts consecutive PAST-BAND readings: a held reading
    // in the middle preserves the clear counter (like frozen) rather than
    // resetting it, which is the same semantics the machine already has for
    // "no evidence either way".
    const seq = [45.85, 45.85, 42.0, 44.0, 42.0].map(temp);
    const r = run(seq);
    eq('held reading between two past-band readings preserves the clear count: clears on the second',
        r.events, ['raise', 'clear']);
}

console.log('\na rule loosened mid-incident (alerts-F3, the stale-band wedge):');
{
    // CPU, band 5. An override warned at 30; the reading sits at 32 and the
    // alert raises. The override is deleted and the default 45 applies: 32
    // is now normal. It used to sit inside the band of the deleted 30 line
    // (32 >= 25) for ever.
    const cpu = (value: number, warn: number): Condition => ({
        key: 'cpu:pi:CPU', severity: value >= warn ? 'warn' : null, frozen: false,
        kind: 'cpu', host: 'pi', code: 'CPU1', label: 'pi CPU', value, threshold: warn, unit: '%',
    });
    const r = run([cpu(32, 30), cpu(32, 30), cpu(32, 45), cpu(32, 45), cpu(32, 45)]);
    eq('loosened from 30 to 45 at a steady 32: raises, then clears after clearScans', r.events, ['raise', 'clear']);
    eq('and the states say so', r.states, ['pending', 'active', 'clearing', 'cleared', 'cleared']);
    const held = run([cpu(32, 30), cpu(32, 30), cpu(42, 45), cpu(42, 45)]);
    eq('a reading inside the NEW line\'s band (42 >= 45 - 5) is still held - the live band works',
        held.states, ['pending', 'active', 'active', 'active']);
    const out = run([cpu(32, 30), cpu(32, 30), cpu(42, 45), cpu(38, 45), cpu(38, 45)]);
    eq('and it clears once it falls past that band', out.events, ['raise', 'clear']);
}
{
    // Unchanged rule: nothing moves. A warn-raised temp alert at 44.5 against
    // warn 45 (band 2) is held, exactly as before.
    const r = run([45.85, 45.85, 44.5, 44.5, 44.5].map(temp));
    eq('an unchanged rule holds inside its band as before', r.states, ['pending', 'active', 'active', 'active', 'active']);
}
{
    // A crit incident whose reading falls under the WARN line: the stored
    // crit line is the more lenient of the two and keeps its old behaviour.
    const t = (value: number): Condition => ({
        ...temp(value), severity: value >= 55 ? 'crit' : value >= 45 ? 'warn' : null,
        threshold: value >= 55 ? 55 : 45,
    });
    const r = run([56, 56, 44, 44].map(t));
    eq('a crit incident falling under warn clears as it always did', r.events, ['raise', 'clear']);
}
eq('lower-is-bad takes the lower line (a battery floor loosened from 30 to 20)',
    [clearBandThreshold('battery', 30, 20), clearBandThreshold('cpu', 30, 45), clearBandThreshold('cpu', null, 45), clearBandThreshold('cpu', 30, null)],
    [20, 45, 45, 30]);

// THE LINE A PAGE SAYS IS THE MACHINE'S (2026-11-24). An alert's page says
// where its alert clears and whether its reading is held (clearLine). Both
// are held here against the machine itself, reading by reading: an incident
// is raised at the levels it fired under, then one reading is put to it
// under today's levels, and what the machine does with that reading - breach,
// hold, or count it toward the clear - is what the line has to have said.
console.log('\nthe clear line a page says is the machine\'s:');
{
    eq('the operator\'s disk: 89.5% against warn 90 clears under 87 and is held',
        clearLine('disk', 90, { warn: 90, crit: 95 }, 89.5),
        { at: 87, side: 'under', why: 'band', band: 3, pct: null, atZero: false, held: true });
    eq('at 86.4% it is past the line', clearLine('disk', 90, { warn: 90, crit: 95 }, 86.4)?.held, false);
    eq('a critical incident clears under the warn level, which is nearer than its own band',
        clearLine('disk', 95, { warn: 90, crit: 95 }, 91),
        { at: 90, side: 'under', why: 'level', band: null, pct: null, atZero: false, held: false });
    eq('a kind with no band: the line is the level', clearLine('if-errors', 1, { warn: 1, crit: 10 }, 0.4),
        { at: 1, side: 'under', why: 'level', band: null, pct: null, atZero: false, held: false });
    eq('a share of the level: 1,000 lines clears under 800', clearLine('log-rate', 1000, { warn: 1000, crit: 1500 }, 900),
        { at: 800, side: 'under', why: 'share', band: null, pct: 80, atZero: false, held: true });
    eq('low is bad: a battery at warn 50 clears over 55', clearLine('battery', 50, { warn: 50, crit: 20 }, 52),
        { at: 55, side: 'over', why: 'band', band: 5, pct: null, atZero: false, held: true });
    eq('a count at a level of one clears at none', clearLine('if-flap', 1, { warn: 1, crit: 2 }, 0),
        { at: 0, side: 'under', why: 'band', band: 1, pct: null, atZero: true, held: false });
    eq('a count at a level of three clears under two', clearLine('if-flap', 3, { warn: 3, crit: 6 }, 2),
        { at: 2, side: 'under', why: 'band', band: 1, pct: null, atZero: false, held: true });
    eq('a critical line close over the warn one: its band reaches under the warn level, and is the line',
        clearLine('disk', 92, { warn: 90, crit: 92 }, 89.5),
        { at: 89, side: 'under', why: 'band', band: 3, pct: null, atZero: false, held: true });
    eq('a band that stops just over the warn level leaves the warn level the line',
        clearLine('disk', 93.4, { warn: 90, crit: 93.4 }, 89.5),
        { at: 90, side: 'under', why: 'level', band: null, pct: null, atZero: false, held: false });
    eq('no level today, no line', clearLine('disk', 90, { warn: null, crit: null }, 80), null);
    eq('a crit level alone is the line', clearLine('temp', 80, { warn: null, crit: 80 }, 79)?.at, 78);

    // Reading by reading, through the machine.
    interface Case { name: string; kind: string; fired: Levels; now: Levels; raiseAt: number; grid: number[] }
    const span = (from: number, to: number, by: number): number[] => {
        const out: number[] = [];
        for (let v = from; v <= to + 1e-9; v += by) out.push(Math.round(v * 100) / 100);
        return out;
    };
    const cases: Case[] = [
        { name: 'disk, warn', kind: 'disk', fired: { warn: 90, crit: 95 }, now: { warn: 90, crit: 95 }, raiseAt: 92, grid: span(80, 100, 0.5) },
        { name: 'disk, critical', kind: 'disk', fired: { warn: 90, crit: 95 }, now: { warn: 90, crit: 95 }, raiseAt: 99, grid: span(80, 100, 0.5) },
        // A critical line close over the warn one: the band under it reaches
        // past the warn level (92 - 3 = 89), or stops just short of it
        // (93.4 - 3 = 90.4, where the warn level at 90 is the line). A
        // planted defect that took the band's edge whenever it was near the
        // level passed every grid before these two were here.
        { name: 'disk, critical, its band reaching under the warn level', kind: 'disk', fired: { warn: 90, crit: 92 }, now: { warn: 90, crit: 92 }, raiseAt: 95, grid: span(84, 96, 0.1) },
        { name: 'disk, critical, its band stopping just over the warn level', kind: 'disk', fired: { warn: 90, crit: 93.4 }, now: { warn: 90, crit: 93.4 }, raiseAt: 95, grid: span(84, 96, 0.1) },
        { name: 'temp, warn', kind: 'temp', fired: { warn: 45, crit: 55 }, now: { warn: 45, crit: 55 }, raiseAt: 46, grid: span(38, 58, 0.5) },
        { name: 'cpu, loosened since from 30 to 45', kind: 'cpu', fired: { warn: 30, crit: 90 }, now: { warn: 45, crit: 90 }, raiseAt: 32, grid: span(20, 60, 1) },
        { name: 'cpu, tightened since from 80 to 60', kind: 'cpu', fired: { warn: 80, crit: 95 }, now: { warn: 60, crit: 95 }, raiseAt: 85, grid: span(50, 100, 1) },
        { name: 'mem, a crit level alone', kind: 'mem', fired: { warn: null, crit: 90 }, now: { warn: null, crit: 90 }, raiseAt: 95, grid: span(80, 100, 0.5) },
        { name: 'util (a gauge)', kind: 'util', fired: { warn: 80, crit: 95 }, now: { warn: 80, crit: 95 }, raiseAt: 85, grid: span(70, 100, 1) },
        { name: 'if-util', kind: 'if-util', fired: { warn: 80, crit: 95 }, now: { warn: 80, crit: 95 }, raiseAt: 85, grid: span(70, 100, 1) },
        { name: 'fan', kind: 'fan', fired: { warn: 5000, crit: 6000 }, now: { warn: 5000, crit: 6000 }, raiseAt: 5200, grid: span(4600, 5300, 50) },
        { name: 'if-errors, no band', kind: 'if-errors', fired: { warn: 1, crit: 10 }, now: { warn: 1, crit: 10 }, raiseAt: 2, grid: span(0, 3, 0.25) },
        { name: 'if-discards, no band', kind: 'if-discards', fired: { warn: 5, crit: 50 }, now: { warn: 5, crit: 50 }, raiseAt: 7, grid: span(0, 8, 0.5) },
        { name: 'battery, low is bad', kind: 'battery', fired: { warn: 50, crit: 20 }, now: { warn: 50, crit: 20 }, raiseAt: 45, grid: span(40, 62, 0.5) },
        { name: 'battery, critical', kind: 'battery', fired: { warn: 50, crit: 20 }, now: { warn: 50, crit: 20 }, raiseAt: 10, grid: span(5, 62, 0.5) },
        { name: 'a certificate, low is bad and no band', kind: 'svc-cert', fired: { warn: 14, crit: 3 }, now: { warn: 14, crit: 3 }, raiseAt: 10, grid: span(0, 20, 1) },
        { name: 'link flapping at one', kind: 'if-flap', fired: { warn: 1, crit: 2 }, now: { warn: 1, crit: 2 }, raiseAt: 1, grid: span(0, 4, 1) },
        { name: 'link flapping at three', kind: 'if-flap', fired: { warn: 3, crit: 6 }, now: { warn: 3, crit: 6 }, raiseAt: 4, grid: span(0, 8, 1) },
        { name: 'log rate, a share', kind: 'log-rate', fired: { warn: 1000, crit: 1500 }, now: { warn: 1000, crit: 1500 }, raiseAt: 1200, grid: span(600, 1600, 50) },
        { name: 'log rate, raised then lowered to 500', kind: 'log-rate', fired: { warn: 1000, crit: 1500 }, now: { warn: 500, crit: 1500 }, raiseAt: 1200, grid: span(300, 1100, 50) },
    ];
    for (const c of cases) {
        const cond = (v: number, levels: Levels): Condition => {
            const [severity, threshold] = levelSeverity(c.kind, v, levels);
            return { key: `k:${c.kind}`, severity, frozen: false, kind: c.kind, host: 'node-4', code: 'NODE4X', label: 'node-4 x', value: v, threshold, unit: '' };
        };
        // The incident, raised under the levels it fired at.
        const raised = run([cond(c.raiseAt, c.fired), cond(c.raiseAt, c.fired)]);
        const row = raised.row as AlertRow;
        let wrong = 0; let held = 0; let toward = 0; let breach = 0; let said: unknown = null;
        for (const v of c.grid) {
            const next = cond(v, c.now);
            const r = step(row, next, CFG, tick(5));
            const did = next.severity !== null ? 'breach'
                : r.action === 'update' && r.row.state === 'clearing' ? 'toward' : 'held';
            const line = clearLine(c.kind, row.threshold, c.now, v);
            if (line === null) { wrong++; continue; }
            said = { at: line.at, side: line.side, why: line.why };
            const past = (line.side === 'under' ? v < line.at : v > line.at) || (line.atZero && v <= 0);
            const says = next.severity !== null ? 'breach' : line.held ? 'held' : past ? 'toward' : 'NEITHER';
            // A breaching reading is never called held, and is never past the line.
            if (next.severity !== null && (line.held || past)) wrong++;
            if (says !== did) wrong++;
            if (did === 'held') held++; else if (did === 'toward') toward++; else breach++;
        }
        const label = `${c.name}: the line ${JSON.stringify(said)} is the machine's on every one of ${c.grid.length} readings`
            + ` (${breach} breach, ${held} held, ${toward} toward the clear)`;
        if (wrong === 0 && toward > 0 && breach > 0) ok(label); else bad(`${label} - ${wrong} disagree`);
    }
    // The grids are not all of one outcome: a band kind must show a held
    // reading somewhere, and a kind with none must show none.
    eq('a kind with no band holds nothing: errors at 0.75 against 1 counts toward the clear',
        clearLine('if-errors', 1, { warn: 1, crit: 10 }, 0.75)?.held, false);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
