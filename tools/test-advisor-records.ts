// The threshold advisor's three other records (src/alerts/advisor-records.ts),
// offline.
//
//   node tools/test-advisor-records.ts
//
// A port's link drops, a device's log lines and a check's runs, each walked
// into what a scan would have read. What is held here is that the advisor's
// count IS the scan's: over generated histories the scan is run as it runs -
// the document it would build at each scan time, the rule function it really
// calls (linkFlapConditions, logRateConditions, evaluate() through
// scanServiceOf), the machine's step() - and every alert that raises has to
// be the advisor's, to the scan, at each of the six timings. Then the level
// beyond which nothing alerts, held against the replay either side of it;
// two runs in a row, by hand; and the sentences, read as an operator will.

import {
    adviceLines, adviseWalk, heldWalk, mergeSpans, outcomeWalk, phaseOffsets, replayWalk, scanFrame, scanTimes, scanView, advisable,
    ADVISOR_MISSED_POLLS, ADVISOR_RECORD_KINDS,
    type AdviceWords, type AdvisorClock, type Incident, type Readings, type ScanWalk, type Segment, type Spread,
} from '../src/alerts/advisor.ts';
import {
    ADVISOR_CHECK_RULES, CHECK_FRESH_INTERVALS, CHECK_PREV_WITHIN_S, RUN_LONE, RUN_NONE, RUN_READ, RUN_UNKNOWN,
    checkSeries, checkSpread, checkUnit, checkWalk, checkWords, dropSurvey, dropsWithin, firstCheckRead, flapSpread, flapWalk,
    flapWords, logLinesAt, logRateSpread, logRateWalk, logRateWords, minuteCounts,
    type CheckRun,
} from '../src/alerts/advisor-records.ts';
import { evaluate, LOWER_IS_BAD, type Condition, type Levels, type RulesConfig, type ScanDoc } from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import { step, type AlertRow, type MachineConfig } from '../src/alerts/machine.ts';
import { linkFlapConditions, LINK_FLAP_KIND } from '../src/alerts/linkflap.ts';
import { logRateConditions, windowLines, LOG_RATE_KIND } from '../src/alerts/lograte.ts';
import { scanServiceOf } from '../src/alerts/services.ts';
import { OUTCOME, type OutcomeName } from '../src/checks/model.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

/** A small repeatable generator, so a failure names the same history twice. */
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

const T0 = 1_760_000_000;

/** One alert, as far as two accounts of it have to agree. */
interface Seen { raisedS: number; clearedS: number | null; severity: string }
const seenOf = (list: Incident[] | null): Seen[] => (list ?? []).map((i) => ({ raisedS: i.raisedS, clearedS: i.clearedS, severity: i.severity }));

/**
 * THE SCAN AS IT RUNS: at each scan time the condition the real rule
 * function gives, handed to the machine's own step(), and the alerts that
 * came of it. Written here, apart from the advisor's replayer - and with
 * none of its shortcuts: every scan goes through step().
 */
function runScans(times: number[], condAt: (T: number) => Condition | undefined, raise = 2, clear = 2): Seen[] {
    const mc: MachineConfig = { raiseScans: raise, clearScans: clear, missingScans: 1 };
    const out: Seen[] = [];
    let row: AlertRow | null = null;
    let open: Seen | null = null;
    for (const T of times) {
        const c = condAt(T);
        if (c === undefined) throw new Error(`the rule gave no condition at ${T}`);
        const act = step(row, c, mc, new Date(T * 1000));
        if (act.action === 'none') continue;
        if (act.action === 'delete') { row = null; continue; }
        row = act.row;
        if (act.event === 'raise') { open = { raisedS: T, clearedS: null, severity: row.severity }; out.push(open); }
        if (open !== null) open.severity = row.severity;
        if (act.event === 'clear') { if (open !== null) open.clearedS = T; open = null; row = null; }
    }
    return out;
}

const within = (spans: Array<[number, number]>, T: number): boolean => spans.some(([a, b]) => a <= T && T < b);
const overrideFor = (kind: string, code: string | null, host: string | null, levels: Levels): RulesConfig => ({
    ...DEFAULT_RULES,
    overrides: [code !== null
        ? { scope: 'code', code, kind, warn: levels.warn, crit: levels.crit, enabled: true }
        : { scope: 'host-kind', host, kind, warn: levels.warn, crit: levels.crit, enabled: true }],
});

/** Either side of the level beyond which nothing alerts: at it, an alert at
 *  some timing; a step past it, none at any. [at, past] as alert counts. */
function eitherSide(walk: ScanWalk, kind: string, clock: AdvisorClock, firstRead: number | null, stepBy: number): [boolean, number] | null {
    const held = heldWalk(walk, kind, clock);
    if (held === null) return null;
    const low = LOWER_IS_BAD.has(kind);
    const at = outcomeWalk(walk, kind, { warn: held.value, crit: null }, clock, firstRead);
    const past = outcomeWalk(walk, kind, { warn: low ? held.value - stepBy : held.value + stepBy, crit: null }, clock, firstRead);
    return [at.alerts >= 1, past.alerts];
}

console.log('the threshold advisor, its three other records');

// --- what it answers for ----------------------------------------------------------------
console.log('\nwhat it answers for:');
eq('flapping, the log rate and a check\'s six levels',
    ['if-flap', 'log-rate', 'svc-ms', 'svc-cert', 'path-loss', 'path-jitter', 'path-mos', 'path-tput'].map(advisable), new Array(8).fill(true));
eq('and still no yes/no rule', ['svc-down', 'svc-content', 'path-down', 'if-down', 'if-speed', 'no-reading'].map(advisable), new Array(6).fill(false));
eq('each check rule names the kinds of check it judges', ADVISOR_CHECK_RULES, {
    'svc-ms': ['svc-http', 'svc-tcp'], 'svc-cert': ['svc-http'],
    'path-loss': ['path-voice'], 'path-jitter': ['path-voice'], 'path-mos': ['path-voice'], 'path-tput': ['path-tput'],
});
eq('and every one of them is a record kind', Object.keys(ADVISOR_CHECK_RULES).every((k) => ADVISOR_RECORD_KINDS.has(k)), true);

// --- a port's link drops, against the flapping rule -------------------------------------
console.log('\na port\'s link drops, against linkFlapConditions scan by scan:');

interface FlapHistory { present: Readings; drops: number[]; clock: AdvisorClock; levels: Levels; windowMin: number }

function flapHistory(seed: number, scanS: number, windowMin: number): FlapHistory {
    const r = rng(seed);
    const pollS = 30, polls = 4000;
    const endS = T0 + polls * pollS;
    // The device not answering SNMP: no sample stored, and no drop recorded.
    const gaps: Array<[number, number]> = [];
    for (let g = 0; g < 4; g++) {
        const a = T0 + (20 + Math.floor(r() * (polls - 40))) * pollS;
        gaps.push([a, a + (2 + Math.floor(r() * 150)) * pollS]);
    }
    const t: number[] = [];
    for (let k = 0; k < polls; k++) if (!within(gaps, T0 + k * pollS)) t.push(T0 + k * pollS);
    const drops: number[] = [];
    for (let c = 0; c < 9; c++) {
        let at = T0 + r() * polls * pollS;
        const n = 1 + Math.floor(r() * 6);
        for (let j = 0; j < n; j++) {
            if (!within(gaps, at) && at < endS) drops.push(Math.floor(at));
            at += 30 + r() * (windowMin * 25);
        }
    }
    drops.sort((a, b) => a - b);
    // Ping having it down, which SNMP may or may not agree with.
    const down: Array<[number, number]> = [];
    let at = T0 + r() * 20000;
    for (let d = 0; d < 3; d++) {
        const len = 300 + r() * 5400;
        down.push([at, at + len]);
        at += len + 3600 + r() * 30000;
    }
    const warn = 1 + Math.floor(r() * 3);
    return {
        present: { t, v: t.map(() => 0) }, drops, windowMin,
        levels: { warn, crit: r() < 0.4 ? null : warn + 1 + Math.floor(r() * 2) },
        clock: { pollS, scanS, raiseScans: 2, clearScans: 2, transient: seed % 3 === 0, endS, down },
    };
}

function flapLive(h: FlapHistory, offsetS: number): Seen[] {
    const view = scanView(h.present, h.clock, offsetS);
    if (view === null) throw new Error('too many scans');
    const cfg = overrideFor(LINK_FLAP_KIND, 'P1', null, h.levels);
    const windowS = h.windowMin * 60;
    let i = 0;
    return runScans(scanTimes(view), (T) => {
        while (i + 1 < h.present.t.length && (h.present.t[i + 1] as number) <= T) i++;
        const away = within(h.clock.down ?? [], T) || T - (h.present.t[i] as number) > ADVISOR_MISSED_POLLS * h.clock.pollS;
        const status = away ? 'down' : 'up';
        const doc: ScanDoc = {
            devices: [{ name: 'sw', host: '10.0.0.1', status, transient: h.clock.transient }],
            interfaces: [{
                code: 'P1', name: 'Gi0/1', device: { name: 'sw', status },
                linkDrops: h.drops.filter((d) => d <= T && d > T - windowS).length,
            }],
        };
        return linkFlapConditions(doc, cfg, h.windowMin)[0];
    });
}

{
    let alerts = 0, bad = 0, histories = 0, sides = 0, sidesBad = 0, frozenHeld = 0;
    let firstBad = '';
    for (const [scanS, windowMin, seeds] of [[30, 60, [1, 2, 3, 4, 5, 6, 7, 8, 9]], [5, 60, [11, 12]], [30, 10, [21, 22, 23, 24]]] as const) {
        for (const seed of seeds) {
            const h = flapHistory(seed, scanS, windowMin);
            const windowS = windowMin * 60;
            const walk = flapWalk(h.present, h.drops, windowS, h.clock);
            const firstRead = dropsWithin(h.drops, h.present.t[0] as number, windowS);
            histories++;
            for (const off of phaseOffsets(h.clock)) {
                const mine = seenOf(replayWalk(walk, off, LINK_FLAP_KIND, h.levels, h.clock, firstRead));
                const real = flapLive(h, off);
                alerts += real.length;
                // An alert open across a stretch of the device not answering is the freeze at work.
                for (const a of real) if (h.present.t.some((t, k) => k > 0 && t - (h.present.t[k - 1] as number) > 600 && a.raisedS < t && (a.clearedS ?? Infinity) > t)) frozenHeld++;
                if (JSON.stringify(mine) !== JSON.stringify(real)) {
                    bad++;
                    if (firstBad === '') firstBad = `seed ${seed} scan ${scanS} s window ${windowMin} min offset ${off}: mine ${JSON.stringify(mine.slice(0, 3))} real ${JSON.stringify(real.slice(0, 3))}`;
                }
            }
            const side = eitherSide(walk, LINK_FLAP_KIND, h.clock, firstRead, 1);
            if (side !== null) { sides++; if (!side[0] || side[1] !== 0) sidesBad++; }
        }
    }
    eq(`${histories} histories at six timings each: every alert where the scan put it`, [bad, firstBad], [0, '']);
    eq('and the histories do alert, some of them through an outage', [alerts > 150, frozenHeld > 0], [true, true]);
    eq(`the most it held: an alert at that level, none one drop past it (${sides} histories)`, [sides > 10, sidesBad], [true, 0]);
}
{
    // The window's two edges, by hand: a drop counts from the scan it is seen
    // to the scan an hour after it, and not at that one.
    const drops = [1000, 1600];
    eq('a drop at the scan\'s own second counts', dropsWithin(drops, 1000, 3600), 1);
    eq('both inside the hour', dropsWithin(drops, 4599, 3600), 2);
    eq('the first leaves an hour after it, to the second', [dropsWithin(drops, 4600, 3600), dropsWithin(drops, 5199, 3600), dropsWithin(drops, 5200, 3600)], [1, 1, 0]);
    const s = dropSurvey([100, 5000, 5600, 6100, 20000], 1000, 3600);
    eq('the survey counts from where the history starts, and finds the fullest hour',
        s, { drops: 4, lastS: 20000, peak: 3, peakS: 6100 });
    eq('a drop before the history seeds the first hour and is not counted', dropSurvey([900, 1200], 1000, 3600), { drops: 1, lastS: 1200, peak: 2, peakS: 1200 });
    eq('none is none', [dropSurvey([], 0, 3600), flapSpread(dropSurvey([], 0, 3600), 0)], [{ drops: 0, lastS: null, peak: 0, peakS: null }, null]);
}

// --- a device's log lines, against the log-rate rule ------------------------------------
console.log('\na device\'s log lines, against logRateConditions scan by scan:');

interface LogHistory { rows: Array<{ m: number; n: number }>; fromS: number; clock: AdvisorClock; levels: Levels; windowMin: number }

function logHistory(seed: number, scanS: number, windowMin: number): LogHistory {
    const r = rng(seed);
    const fromS = T0 + 17, minutes = 2200, endS = fromS + minutes * 60 + 23;
    const m00 = Math.floor(fromS / 60) * 60, last = Math.floor(endS / 60) * 60;
    const base = [0, 4, 60][seed % 3] as number;
    const per = new Map<number, number>();
    for (let m = m00; m <= last; m += 60) {
        const n = base === 0 ? 0 : Math.round(base * (0.5 + r()));
        if (n > 0) per.set(m, n);
    }
    for (let b = 0; b < 7; b++) {
        const k = Math.floor(r() * minutes), len = 1 + Math.floor(r() * 12), rate = 100 + Math.floor(r() * 700);
        for (let j = 0; j < len; j++) {
            const m = m00 + 60 * (k + j);
            if (m <= last) per.set(m, (per.get(m) ?? 0) + Math.round(rate * (0.6 + 0.8 * r())));
        }
    }
    const warn = [300, 900, 2000][Math.floor(r() * 3)] as number;
    return {
        rows: [...per].map(([m, n]) => ({ m, n })), fromS, windowMin,
        levels: { warn, crit: r() < 0.4 ? null : warn * 2 },
        clock: { pollS: 60, scanS, raiseScans: 2, clearScans: 2, transient: false, endS },
    };
}

function logLive(h: LogHistory, offsetS: number): Seen[] {
    const per = new Map(h.rows.map((r) => [r.m, r.n]));
    const get = (m: number): number => per.get(m) ?? 0;
    const cfg = overrideFor(LOG_RATE_KIND, null, 'fw', h.levels);
    const endS = h.clock.endS, scanS = h.clock.scanS;
    const first = h.fromS + scanS / 2 + offsetS;
    const times: number[] = [];
    for (let T = first; T <= endS; T += scanS) times.push(T);
    const r = rng(times.length);
    return runScans(times, (T) => {
        const m0 = Math.floor(T / 60) * 60, s = T - m0;
        let whole = 0;
        for (let k = 1; k <= h.windowMin - 1; k++) whole += get(m0 - 60 * k);
        // The minute in progress, its lines arriving evenly; the present
        // minute's count is only so far.
        const full = m0 === Math.floor(endS / 60) * 60 ? Math.max(1, endS - m0) : 60;
        whole += get(m0) * Math.min(1, s / full);
        const doc: ScanDoc = {
            // Down or up makes no difference to this rule: its lines are their own evidence.
            devices: [{ name: 'fw', host: '10.0.0.9', status: r() < 0.15 ? 'down' : 'up', logLines: windowLines(whole, get(m0 - 60 * h.windowMin), s) }],
        };
        return logRateConditions(doc, cfg, h.windowMin)[0];
    });
}

{
    let alerts = 0, bad = 0, histories = 0, sides = 0, sidesBad = 0, held80 = 0;
    let firstBad = '';
    for (const [scanS, windowMin, seeds] of [[30, 5, [1, 2, 3, 4, 5, 6, 7, 8, 9]], [5, 5, [11, 12]], [30, 1, [21, 22]], [30, 10, [31, 32]]] as const) {
        for (const seed of seeds) {
            const h = logHistory(seed, scanS, windowMin);
            const c = minuteCounts(h.rows, h.fromS, h.clock.endS);
            const walk = logRateWalk(c, h.fromS, windowMin, h.clock);
            const firstRead = logLinesAt(c, h.fromS + scanS / 2, windowMin, h.clock.endS);
            histories++;
            for (const off of phaseOffsets(h.clock)) {
                const mine = seenOf(replayWalk(walk, off, LOG_RATE_KIND, h.levels, h.clock, firstRead));
                const real = logLive(h, off);
                alerts += real.length;
                if (JSON.stringify(mine) !== JSON.stringify(real)) {
                    bad++;
                    if (firstBad === '') firstBad = `seed ${seed} scan ${scanS} s window ${windowMin} min offset ${off}: mine ${JSON.stringify(mine.slice(0, 3))} real ${JSON.stringify(real.slice(0, 3))}`;
                }
            }
            // The clear band at work: a reading under the level and over four fifths of it, with the alert staying open.
            const warnOnly = seenOf(replayWalk(walk, 0, LOG_RATE_KIND, { warn: h.levels.warn, crit: null }, h.clock, firstRead));
            walk(0, (T, _s, v) => {
                if (held80 === 0 && v < (h.levels.warn as number) && v * 100 >= (h.levels.warn as number) * 80
                    && warnOnly.some((a) => a.raisedS < T && (a.clearedS ?? Infinity) > T + scanS * 2)) held80 = 1;
            });
            const side = eitherSide(walk, LOG_RATE_KIND, h.clock, firstRead, 1);
            if (side !== null) { sides++; if (!side[0] || side[1] !== 0) sidesBad++; }
        }
    }
    eq(`${histories} histories at six timings each: every alert where the scan put it`, [bad, firstBad], [0, '']);
    eq('and the histories do alert, one at least held open inside the clear band', [alerts > 150, held80], [true, 1]);
    eq(`the most it held: an alert at that level, none one line past it (${sides} histories)`, [sides > 10, sidesBad], [true, 0]);
}
{
    // By hand. A steady sender reads the same all the way round the clock -
    // the property windowLines was written for, kept by the minute in
    // progress being taken as arriving evenly.
    const base = Math.floor((T0 + 600) / 60) * 60;
    const steady: Array<{ m: number; n: number }> = [];
    for (let k = -10; k <= 30; k++) steady.push({ m: base + 60 * k, n: 100 });
    const c = minuteCounts(steady, base - 600, base + 1800 + 30);
    eq('a steady 100 a minute reads 500 in five minutes at every second of the minute',
        [0, 7, 30, 59].map((s) => logLinesAt(c, base + 300 + s, 5, base + 1800 + 30)), [500, 500, 500, 500]);
    // A burst of 600 in one minute: half of it is in the window half way
    // through that minute, all of it for the four whole minutes after, and it
    // leaves over the minute five minutes on.
    const b = minuteCounts([{ m: base, n: 600 }], base - 600, base + 3600);
    eq('a burst arrives over its own minute, stays, and leaves over one',
        [-1, 30, 60, 299, 300, 330, 345, 360].map((s) => logLinesAt(b, base + s, 5, base + 3600)), [0, 300, 600, 600, 600, 300, 150, 0]);
    eq('the present minute\'s count is what has come so far, not a minute\'s worth to be shared out',
        [logLinesAt(minuteCounts([{ m: base, n: 90 }], base - 600, base + 30), base + 30, 5, base + 30),
            logLinesAt(minuteCounts([{ m: base, n: 90 }], base - 600, base + 30), base + 15, 5, base + 30)], [90, 45]);
    eq('rows outside the span are left out, and two for a minute add',
        Array.from(minuteCounts([{ m: base - 6000, n: 9 }, { m: base, n: 2 }, { m: base, n: 3 }, { m: base + 6000, n: 9 }], base, base + 119).n), [5, 0]);
    const sp = logRateSpread(minuteCounts(steady, base - 600, base + 1800 + 30), 5);
    eq('where it sat is the window at the turn of each minute, with no estimate in it', [sp?.min, sp?.max, sp?.p50], [500, 500, 500]);
}

// --- a check's runs, against evaluate() -------------------------------------------------
console.log('\na check\'s runs, against evaluate() scan by scan:');

interface CheckHistory { kind: string; runs: CheckRun[]; intervalS: number; clock: AdvisorClock }

function checkHistory(kind: string, seed: number, scanS: number): CheckHistory {
    const r = rng(seed);
    const service = kind === 'svc-http' || kind === 'svc-tcp';
    const intervalS = kind === 'path-tput' ? 3600 : 300;
    // Enough runs for each rule to alert several times; a scan every five
    // seconds gets a shorter history, about as many scans.
    const count = kind === 'path-tput' ? 110 : scanS < 30 ? 120 : 420;
    const endS = T0 + count * intervalS;
    const runs: CheckRun[] = [];
    let episode = 0, prevFailed = false, skipUntil = 0;
    const certStart = [8.6, 15.2, 31, 60][seed % 4] as number;
    const pick = (table: Array<[OutcomeName, number]>): OutcomeName => {
        let x = r();
        for (const [name, p] of table) { if (x < p) return name; x -= p; }
        return 'ok';
    };
    const push = (t: number): boolean => {
        if (episode > 0) episode--; else if (r() < 0.05) episode = 1 + Math.floor(r() * 4);
        const bad = episode > 0;
        if (service) {
            const o = pick([['timeout', 0.05], ['wrong-content', 0.03], ['ours', 0.03], ['too-large', 0.01], ['wrong-status', 0.03], ['tls-expired', 0.01]]);
            const answered = o === 'ok' || o === 'wrong-content' || o === 'too-large';
            const ms = bad ? 2200 + r() * 4500 : 40 + r() * 140;
            // The certificate counts down, and is renewed two thirds of the way through.
            const days = certStart - (t - T0) / 86400 + (t > T0 + count * intervalS * 0.66 ? 90 : 0);
            runs.push({
                t, v0: answered || r() < 0.5 ? ms : null, v1: 8, v2: o === 'timeout' && r() < 0.5 ? null : o === 'tls-expired' ? -2 : days,
                v3: null, v4: 3, v5: OUTCOME[o],
            });
            return !answered && o !== 'ours';
        }
        const o = pick([['timeout', 0.04], ['busy', 0.03], ['error', 0.03], ['ours', 0.02], ['auth', 0.01]]);
        if (kind === 'path-voice') {
            const ok = o === 'ok';
            runs.push({
                t,
                v0: ok ? (bad ? 0.8 + r() * 5 : r() * 0.4) : null, v1: ok ? (bad && r() < 0.5 ? 0.8 + r() * 5 : r() * 0.4) : null,
                v2: ok ? (bad ? 22 + r() * 50 : 2 + r() * 9) : null, v3: ok ? (r() < 0.02 ? null : bad && r() < 0.5 ? 22 + r() * 50 : 2 + r() * 9) : null,
                v4: ok && r() > 0.05 ? (bad ? 2.7 + r() * 1.1 : 4.2 + r() * 0.2) : null, v5: OUTCOME[o],
            });
        } else {
            const ok = o === 'ok';
            runs.push({
                t, v0: ok ? (bad && r() < 0.6 ? 70 + r() * 100 : 180 + r() * 20) : null,
                v1: ok ? (r() < 0.03 ? null : bad && r() < 0.6 ? 70 + r() * 100 : 180 + r() * 20) : null,
                v2: 12, v3: 9, v4: 4, v5: OUTCOME[o],
            });
        }
        return false;
    };
    for (let k = 0; k < count; k++) {
        if (k < skipUntil) continue;
        // The prober stopped for a while: the check goes stale.
        if (r() < 0.006) { skipUntil = k + 4 + Math.floor(r() * 30); continue; }
        const t = T0 + 5 + k * intervalS + Math.floor(r() * 3);
        const failed = push(t);
        // A first failure is run again soon (src/checks/model.ts CONFIRM_KINDS).
        if (service && failed && !prevFailed) prevFailed = push(t + 30); else prevFailed = failed;
    }
    const down: Array<[number, number]> = [];
    let at = T0 + r() * 30000;
    for (let d = 0; d < 3; d++) {
        const len = 600 + r() * (kind === 'path-tput' ? 40000 : 7000);
        down.push([at, at + len]);
        at += len + 7200 + r() * (endS - T0) * 0.3;
    }
    return { kind, runs, intervalS, clock: { pollS: intervalS, scanS, raiseScans: 2, clearScans: 2, transient: seed % 3 === 0, endS, down } };
}

const KEY: Readonly<Record<string, string>> = {
    'svc-ms': 'ms', 'svc-cert': 'cert', 'path-loss': 'loss', 'path-jitter': 'jitter', 'path-mos': 'mos', 'path-tput': 'tput',
};

function checkLive(h: CheckHistory, rule: string, levels: Levels, offsetS: number): Seen[] {
    const { first, scanS, scans } = scanFrame({ t: h.runs.map((x) => x.t) }, { pollS: h.intervalS, scanS: h.clock.scanS, endS: h.clock.endS }, offsetS);
    const times = Array.from({ length: scans }, (_, k) => first + k * scanS);
    const cfg = overrideFor(rule, 'C1', null, levels);
    const service = h.kind === 'svc-http' || h.kind === 'svc-tcp';
    let i = 0;
    return runScans(times, (T) => {
        while (i + 1 < h.runs.length && (h.runs[i + 1] as CheckRun).t <= T) i++;
        const run = h.runs[i] as CheckRun;
        // The run before, as OPS.alertScanServices reads it: the newest stored
        // run older than the last, within two days, for a web or TCP check.
        const p = service && i > 0 && run.t - (h.runs[i - 1] as CheckRun).t <= CHECK_PREV_WITHIN_S ? h.runs[i - 1] as CheckRun : null;
        const doc: ScanDoc = {
            devices: [{ name: 'd', host: '10.0.0.1', status: within(h.clock.down ?? [], T) ? 'down' : 'up', transient: h.clock.transient }],
            services: [scanServiceOf({
                code: 'C1', name: 'chk', kind: h.kind, has_assertion: false, tls: h.kind === 'svc-http', lv_status: 200,
                lv_v0: run.v0, lv_v1: run.v1, lv_v2: run.v2, lv_v3: run.v3, lv_v4: run.v4, lv_v5: run.v5,
                fresh: T - run.t < CHECK_FRESH_INTERVALS * h.intervalS, device_name: 'd',
                prev_v0: p?.v0 ?? null, prev_v5: p?.v5 ?? null,
            })],
        };
        return evaluate(doc, cfg).find((c) => c.key === `svc:C1:${KEY[rule]}`);
    });
}

const CHECK_CASES: Array<[rule: string, kind: string, levels: Levels[], stepBy: number]> = [
    ['svc-ms', 'svc-http', [{ warn: 2000, crit: 5000 }, { warn: 100, crit: null }], 0.01],
    ['svc-ms', 'svc-tcp', [{ warn: 2000, crit: 5000 }], 0.01],
    ['svc-cert', 'svc-http', [{ warn: 14, crit: 7 }, { warn: 30, crit: null }], 0.01],
    ['path-loss', 'path-voice', [{ warn: 1, crit: 3 }, { warn: 0.3, crit: null }], 0.01],
    ['path-jitter', 'path-voice', [{ warn: 30, crit: 50 }, { warn: null, crit: 40 }], 0.01],
    ['path-mos', 'path-voice', [{ warn: 3.6, crit: 3.1 }, { warn: 4.3, crit: null }], 0.01],
    ['path-tput', 'path-tput', [{ warn: 150, crit: 100 }, { warn: 190, crit: null }], 0.01],
];
for (const [rule, kind, levelSets, stepBy] of CHECK_CASES) {
    let alerts = 0, bad = 0, histories = 0, sides = 0, sidesBad = 0;
    let firstBad = '';
    const states = new Set<number>();
    for (const [scanS, seeds] of [[30, [1, 2, 3, 4, 5]], [5, kind === 'path-tput' ? [] : [11]]] as const) {
        for (const seed of seeds) {
            const h = checkHistory(kind, seed + rule.length * 100, scanS);
            const series = checkSeries(rule, kind, h.runs);
            for (const st of series.s) states.add(st);
            const walk = checkWalk(series, h.intervalS, h.clock);
            const firstRead = firstCheckRead(series);
            histories++;
            for (const levels of levelSets) {
                for (const off of phaseOffsets(h.clock)) {
                    const mine = seenOf(replayWalk(walk, off, rule, levels, h.clock, firstRead));
                    const real = checkLive(h, rule, levels, off);
                    alerts += real.length;
                    if (JSON.stringify(mine) !== JSON.stringify(real)) {
                        bad++;
                        if (firstBad === '') firstBad = `seed ${seed} scan ${scanS} s levels ${JSON.stringify(levels)} offset ${off}: mine ${JSON.stringify(mine.slice(0, 3))} real ${JSON.stringify(real.slice(0, 3))}`;
                    }
                }
            }
            const side = eitherSide(walk, rule, h.clock, firstRead, stepBy);
            if (side !== null) { sides++; if (!side[0] || side[1] !== 0) sidesBad++; }
        }
    }
    eq(`${rule} on a ${kind} check: ${histories} histories, every alert where the scan put it`, [bad, firstBad], [0, '']);
    eq(`  they alert, and hold every kind of run a rule can be given${rule === 'svc-ms' ? ' - a reading, none, one with no run before it, no evidence' : ''}`,
        [alerts > 20, [...states].sort()], [true, rule === 'svc-ms' ? [RUN_READ, RUN_NONE, RUN_LONE, RUN_UNKNOWN] : [RUN_READ, RUN_NONE, RUN_UNKNOWN]]);
    eq(`  the furthest it held: an alert at that level, none just past it (${sides} histories)`, [sides >= 5, sidesBad], [true, 0]);
}

// --- two runs in a row, by hand ---------------------------------------------------------
console.log('\na response time needs two slow runs in a row:');
{
    const ok = OUTCOME.ok;
    const run = (k: number, ms: number | null, code: number = ok): CheckRun => ({ t: T0 + k * 300, v0: ms, v1: 5, v2: 40, v3: null, v4: 2, v5: code });
    const clock: AdvisorClock = { pollS: 300, scanS: 30, raiseScans: 2, clearScans: 2, transient: false, endS: T0 + 12 * 300 };
    const count = (runs: CheckRun[], levels: Levels): number[] => {
        const series = checkSeries('svc-ms', 'svc-http', runs);
        const walk = checkWalk(series, 300, clock);
        return phaseOffsets(clock).map((o) => (replayWalk(walk, o, 'svc-ms', levels, clock, firstCheckRead(series)) ?? []).length);
    };
    const lv = { warn: 2000, crit: 5000 };
    eq('one slow run between fast ones raises nothing, at any timing',
        count([run(0, 80), run(1, 90), run(2, 3000), run(3, 85), run(4, 80)], lv), [0, 0, 0, 0, 0, 0]);
    eq('two in a row raise once', count([run(0, 80), run(1, 3000), run(2, 2600), run(3, 85), run(4, 80)], lv), [1, 1, 1, 1, 1, 1]);
    eq('a slow run after one that did not answer starts no streak',
        count([run(0, 80), run(1, null, OUTCOME.timeout), run(2, 3000), run(3, 85)], lv), [0, 0, 0, 0, 0, 0]);
    // AN OPEN ALERT ACROSS A RUN THAT DID NOT ANSWER (2026-11-22): the slow
    // run after the silence has no run before it to make two, and used to be
    // normal - it cleared the alert, and the next slow run raised another.
    eq('a slow stretch with one unanswered run in it is one alert, not two',
        count([run(0, 80), run(1, 3000), run(2, 2600), run(3, null, OUTCOME.timeout), run(4, 2700), run(5, 2800), run(6, 85), run(7, 80)], lv), [1, 1, 1, 1, 1, 1]);
    eq('  open from the second slow run to the first fast one after it, the silence and all', (() => {
        const runs = [run(0, 80), run(1, 3000), run(2, 2600), run(3, null, OUTCOME.timeout), run(4, 2700), run(5, 2800), run(6, 85), run(7, 80)];
        const series = checkSeries('svc-ms', 'svc-http', runs);
        const one = (replayWalk(checkWalk(series, 300, clock), 0, 'svc-ms', lv, clock, firstCheckRead(series)) ?? [])[0];
        return one ? [one.raisedS - T0, (one.clearedS ?? 0) - T0] : null;
    })(), [2 * 300 + 45, 6 * 300 + 45]);
    eq('a fast run after the silence clears it', (() => {
        const runs = [run(0, 80), run(1, 3000), run(2, 2600), run(3, null, OUTCOME.timeout), run(4, 90), run(5, 80)];
        const series = checkSeries('svc-ms', 'svc-http', runs);
        return (replayWalk(checkWalk(series, 300, clock), 0, 'svc-ms', lv, clock, firstCheckRead(series)) ?? []).map((i) => [i.raisedS - T0, (i.clearedS ?? 0) - T0]);
    })(), [[2 * 300 + 45, 4 * 300 + 45]]);
    eq('a run alone is judged for its side of the level asked about: the same history at a level it does not reach',
        count([run(0, 80), run(1, 3000), run(2, 2600), run(3, null, OUTCOME.timeout), run(4, 2700), run(5, 2800), run(6, 85)], { warn: 2750, crit: null }), [0, 0, 0, 0, 0, 0]);
    const series = checkSeries('svc-ms', 'svc-http', [run(0, 80), run(1, 3000), run(2, 2600), run(3, null, OUTCOME.timeout), run(4, null, OUTCOME.ours), run(5, 70)]);
    eq('what each run gives the rule: the first has no run before it and is read alone; a pair reads its milder; no answer is no reading; the prober\'s failure no evidence',
        [Array.from(series.s), series.v.map((x) => (Number.isNaN(x) ? null : x)), series.raw],
        [[RUN_LONE, RUN_READ, RUN_READ, RUN_NONE, RUN_UNKNOWN, RUN_LONE], [80, 80, 2600, null, null, 70], [80, 3000, 2600, null, null, 70]]);
    // THE FURTHEST IT HELD, ACROSS A RUN READ ALONE. A scan a run here, so
    // two scans in a row are two runs' readings. What the rule reads, run by
    // run: 3,000 alone (the first); 3,000, the milder of 3,100 and it; a
    // silence; 500 alone; a silence; 2,800 alone; 2,800, the milder of 2,900
    // and it; then 100 twice. The two readings that count are the 3,000 and
    // the 2,800, and between them stands the 500 read alone. At a level of
    // 500 it is at the level - held, like the silences - and the two either
    // side are two in a row: one alert. At 501 it is under the level -
    // normal - and breaks them: none, and none at 2,800 either.
    {
        const slow: AdvisorClock = { pollS: 300, scanS: 300, raiseScans: 2, clearScans: 2, transient: false, endS: T0 + 9 * 300 };
        const runs = [run(0, 3000), run(1, 3100), run(2, null, OUTCOME.timeout), run(3, 500), run(4, null, OUTCOME.timeout), run(5, 2800), run(6, 2900), run(7, 100), run(8, 100)];
        const s2 = checkSeries('svc-ms', 'svc-http', runs);
        const w2 = checkWalk(s2, 300, slow);
        const at = (warn: number): number => Math.max(...phaseOffsets(slow).map((o) => (replayWalk(w2, o, 'svc-ms', { warn, crit: null }, slow, firstCheckRead(s2)) ?? []).length));
        eq('a run read alone between two that count caps what they held together: 500, not 2,800',
            [Array.from(s2.s), heldWalk(w2, 'svc-ms', slow)?.value, at(500), at(501), at(2800)],
            [[RUN_LONE, RUN_READ, RUN_NONE, RUN_LONE, RUN_NONE, RUN_LONE, RUN_READ, RUN_READ, RUN_READ], 500, 1, 0, 0]);
    }
    eq('where the readings sat is each run\'s own time, not the milder of two', [checkSpread(series)?.max, checkSpread(series)?.readings, checkSpread(series)?.blank], [3000, 4, 2]);
    eq('a run before more than two days back is not one',
        Array.from(checkSeries('svc-ms', 'svc-tcp', [run(0, 3000), { ...run(0, 3000), t: T0 + 2 * 86400 + 1 }, { ...run(0, 3000), t: T0 + 2 * 86400 + 301 }]).s),
        [RUN_LONE, RUN_LONE, RUN_READ]);
    const voice = (to: number, from: number, jt: number, jf: number, mos: number | null, code: number = ok): CheckRun => ({ t: T0, v0: to, v1: from, v2: jt, v3: jf, v4: mos, v5: code });
    eq('a voice test: the worse direction of loss and of jitter, the MOS as it is',
        ['path-loss', 'path-jitter', 'path-mos'].map((rule) => checkSeries(rule, 'path-voice', [voice(0.2, 1.5, 31, 4, 3.9)]).v[0]), [1.5, 31, 3.9]);
    eq('a call with no MOS freezes the MOS rule alone',
        ['path-loss', 'path-mos'].map((rule) => checkSeries(rule, 'path-voice', [voice(0.2, 1.5, 31, 4, null)]).s[0]), [RUN_READ, RUN_NONE]);
    eq('iperf3 failing in words nobody classified is no evidence for a path test, and a busy responder no reading',
        [OUTCOME.error, OUTCOME.busy].map((code) => checkSeries('path-loss', 'path-voice', [voice(0, 0, 1, 1, 4, code)]).s[0]), [RUN_UNKNOWN, RUN_NONE]);
    eq('a bandwidth test reads its slower direction',
        checkSeries('path-tput', 'path-tput', [{ t: T0, v0: 188, v1: 121, v2: 1, v3: 1, v4: 1, v5: ok }]).v[0], 121);
    eq('a certificate is read even off a run that failed on it',
        [checkSeries('svc-cert', 'svc-http', [{ ...run(0, null, OUTCOME['tls-expired']), v2: -3 }]).v[0], checkSeries('svc-cert', 'svc-http', [{ ...run(0, 50), v2: null }]).s[0]],
        [-3, RUN_NONE]);
}

// --- the sentences ----------------------------------------------------------------------
console.log('\nthe sentences:');
{
    const text = (lines: Segment[][]): string[] => lines.map((l) => l.map((s) => (typeof s === 'string' ? s : `<${s.t - T0}>`)).join(''));
    const say = (walk: ScanWalk, kind: string, fromS: number, spread: Spread | null, firstRead: number | null, unit: string,
        levels: Levels | null, clock: AdvisorClock, words: AdviceWords): string[] =>
        text(adviceLines(adviseWalk({ fromS, spread, held: heldWalk(walk, kind, clock) }, walk, firstRead, kind, unit, levels, clock), words));

    // A port, three days of readings.
    const pollS = 30, endS = T0 + 3 * 86400;
    const t = Array.from({ length: 3 * 2880 }, (_, k) => T0 + k * pollS);
    const present: Readings = { t, v: t.map(() => 0) };
    const clock: AdvisorClock = { pollS, scanS: 30, raiseScans: 2, clearScans: 2, transient: false, endS };
    const flap = (drops: number[], levels: Levels | null): string[] => {
        const walk = flapWalk(present, drops, 3600, clock);
        const s = dropSurvey(drops, T0, 3600);
        return say(walk, LINK_FLAP_KIND, T0, flapSpread(s, T0), dropsWithin(drops, T0, 3600), '', levels, clock, flapWords(s, endS - T0, 60));
    };
    eq('a port that never dropped', flap([], null), ['This port\'s link has not dropped in the last 3 days: no level would have alerted.']);
    eq('and a level asked of it is still answered', flap([], { warn: 1, crit: 2 }),
        ['This port\'s link has not dropped in the last 3 days: no level would have alerted.', 'warn 1 / crit 2: no alert in that time.']);
    // Scans run at 15 s and every 30 after: the first to see a drop at 7000
    // is the one at 7005, and the second, which makes two in a row, at 7035.
    eq('one drop', flap([T0 + 7000], null), [
        'This port\'s link dropped at least once in the last 3 days (<7000>).',
        'It held there for the 2 scans in a row an alert needs (<7035>), so only a level above 1 would have stayed silent.',
        'Type a level to see what it would have done over that time.',
    ]);
    const four = [T0 + 7000, T0 + 7900, T0 + 8100, T0 + 100000];
    eq('several: how many, the last, the fullest hour - and what a level would have done', flap(four, { warn: 2, crit: 3 }), [
        'This port\'s link dropped at least 4 times in the last 3 days, the last <100000>; the most in any hour was 3 (<8100>).',
        'It held there for the 2 scans in a row an alert needs (<8145>), so only a level above 3 would have stayed silent.',
        // Two inside the hour from the scan at 7905, raised at the next,
        // 7935. The first drop leaves at 10600 and the second at 11500, when
        // one is left - under the level, and out of the clear band, which
        // for an alert that reached crit 3 holds down to 2. Two scans on,
        // 11535: an hour open, to the second.
        'warn 2 / crit 3: 1 alert in that time (1 reaching crit); open 60 min; the last began <7935>.',
    ]);
    eq('a level one past the fullest hour is silent', flap(four, { warn: 4, crit: null }).slice(-1), ['warn 4: no alert in that time.']);
    eq('the window is said as it is set', flapWords(dropSurvey(four, T0, 600), 86400, 10).head?.[2], '; the most in any 10 min was 2 (');

    // A device's lines, a day and a half.
    const base = Math.floor(T0 / 60) * 60 + 60;
    const logEnd = base + 2160 * 60;
    const lclock: AdvisorClock = { pollS: 60, scanS: 30, raiseScans: 2, clearScans: 2, transient: false, endS: logEnd };
    const log = (rows: Array<{ m: number; n: number }>, levels: Levels | null, others = 0): string[] => {
        const c = minuteCounts(rows, base, logEnd);
        const walk = logRateWalk(c, base, 5, lclock);
        return say(walk, LOG_RATE_KIND, base, logRateSpread(c, 5), logLinesAt(c, base + 15, 5, logEnd), '', levels, lclock, logRateWords(c, logEnd - base, 5, others));
    };
    eq('a device that sent nothing, over a history short enough to say so', log([], { warn: 500, crit: null }), [
        'Nothing was received from this device\'s address in the last 36 h: no level would have alerted.',
        'That is under two days - too little to choose a level by.',
        'warn 500: no alert in that time.',
    ]);
    const rows: Array<{ m: number; n: number }> = [];
    for (let k = 0; k < 2160; k++) rows.push({ m: base + 60 * k, n: k >= 1000 && k < 1004 ? 700 : 20 });
    const said = log(rows, { warn: 1000, crit: 2500 }, 2);
    // Four minutes of 700 among minutes of 20. The window is fullest when
    // it holds all four and one of the 20s: 2,820, at the turn of minute
    // 1004 and at both scans inside it (15 s in: 2,800 whole, 5 of the
    // minute in progress, 15 of the one leaving; 45 s in: 15 and 5). It
    // first reads over 1,000 at 45 s into minute 1001 (760 whole, 525 of the
    // minute in progress, 5 leaving: 1,290) and raises at the scan after.
    eq('a device that logs steadily, with one burst', said, [
        `Lines from this device's address in any 5 minutes, last 36 h (2,156 minutes): 9 in 10 were 100; the most was 2,820 (<${base + 1004 * 60 - T0}>).`,
        'Counted by the minute, so a time given here can be a minute from when the alert would have begun.',
        'Its address is shared with 2 other devices: the count is all of theirs.',
        'That is under two days - too little to choose a level by.',
        `It held there for the 2 scans in a row an alert needs (<${base + 1004 * 60 + 45 - T0}>), so only a level above 2,820 would have stayed silent.`,
        `warn 1,000 / crit 2,500: 1 alert in that time (1 reaching crit); open 6 min; the last began <${base + 1002 * 60 + 15 - T0}>.`,
    ]);
    eq('no count on record yet', logRateWords(minuteCounts([], 0, 60), 0, 5, 0).noHistory,
        'No count of this device\'s log lines is on record yet, so there is nothing to judge a level by.');

    // A check.
    const run = (k: number, ms: number | null, code: number = OUTCOME.ok): CheckRun => ({ t: T0 + k * 300, v0: ms, v1: 5, v2: 40 - k / 288, v3: null, v4: 2, v5: code });
    const cclock: AdvisorClock = { pollS: 300, scanS: 30, raiseScans: 2, clearScans: 2, transient: false, endS: T0 + 3 * 86400 };
    const check = (rule: string, kind: string, runs: CheckRun[], levels: Levels | null): string[] => {
        const series = checkSeries(rule, kind, runs);
        const walk = checkWalk(series, 300, cclock);
        return say(walk, rule, runs[0]?.t ?? cclock.endS, checkSpread(series), firstCheckRead(series), checkUnit(rule), levels, cclock, checkWords(rule));
    };
    eq('a check with no run kept', check('svc-ms', 'svc-http', [], { warn: 2000, crit: null }),
        ['No runs of this check are in the raw history kept, so there is nothing to judge a level by.']);
    const runs = Array.from({ length: 864 }, (_, k) => run(k, k === 400 ? 4100 : k === 500 || k === 501 ? 2300 + (k - 500) * 300 : k === 700 ? null : 60 + (k % 40), k === 700 ? OUTCOME.timeout : OUTCOME.ok));
    eq('a response time: its runs, the highest, and what two in a row reached', check('svc-ms', 'svc-http', runs, { warn: 2000, crit: 5000 }), [
        'This check\'s response time, last 3 days (863 runs, 1 more with none): 9 in 10 were between 62 and 98 ms; the highest was 4,100 ms (<120000>).',
        'An alert needs two runs in a row at a level. The highest it held that long was 2,300 ms (<150345>): a level above that would have stayed silent.',
        'warn 2,000 / crit 5,000: 1 alert in that time; open 5 min; the last began <150345>.',
    ]);
    eq('a certificate counts down, and low is what is bad', check('svc-cert', 'svc-http', runs, { warn: 38, crit: null }).slice(0, 2), [
        'This check\'s certificate, in days left, last 3 days (864 runs): 9 in 10 were between 37.15 and 39.85 days; the lowest was 37 days (<258900>).',
        'It held there for the 2 scans in a row an alert needs (<258945>), so only a level below 37 days would have stayed silent.',
    ]);
    // A DEVICE NOT ANSWERING ITS POLL NOW (the lab's line 6): frozen from
    // when it last answered, and said. The two slow runs fall inside it.
    const away = T0 + 440 * 300;
    const frozen: AdvisorClock = { ...cclock, down: mergeSpans([[away, cclock.endS]]) };
    const series2 = checkSeries('svc-ms', 'svc-http', runs);
    const walk2 = checkWalk(series2, 300, frozen);
    eq('a check whose device stopped answering its poll: nothing after that raises, and the advice says why',
        text(adviceLines(adviseWalk({ fromS: T0, spread: checkSpread(series2), held: heldWalk(walk2, 'svc-ms', frozen) }, walk2, firstCheckRead(series2),
            'svc-ms', checkUnit('svc-ms'), { warn: 2000, crit: 5000 }, frozen), checkWords('svc-ms', away))), [
            'This check\'s response time, last 3 days (863 runs, 1 more with none): 9 in 10 were between 62 and 98 ms; the highest was 4,100 ms (<120000>).',
            'Its device has not answered its poll since <132000>: a check\'s alerts are frozen while its device is down, so nothing of this one can raise or clear until it answers.',
            // The 4,100 at run 400 follows a 99: the milder of the two is 99, held from its second scan.
            'An alert needs two runs in a row at a level. The highest it held that long was 99 ms (<120045>): a level above that would have stayed silent.',
            'warn 2,000 / crit 5,000: no alert in that time.',
        ]);
    const gone: AdvisorClock = { ...cclock, down: mergeSpans([[T0 - 5000, cclock.endS]]) };
    const walk3 = checkWalk(series2, 300, gone);
    eq('down since before the history begins: the runs are there, and none of them was judged',
        text(adviceLines(adviseWalk({ fromS: T0, spread: checkSpread(series2), held: heldWalk(walk3, 'svc-ms', gone) }, walk3, firstCheckRead(series2),
            'svc-ms', checkUnit('svc-ms'), { warn: 50, crit: null }, gone), checkWords('svc-ms', T0 - 5000))).slice(1), [
            'Its device has not answered its poll since <-5000>: a check\'s alerts are frozen while its device is down, so nothing of this one can raise or clear until it answers.',
            'None of these runs was judged while its device answered, so no level could have alerted in that time.',
            'warn 50: no alert in that time.',
        ]);
    eq('spans from two instruments are put in order and run together',
        [mergeSpans([[50, 60], [10, 20], [15, 30], [30, 40], [70, 70], [58, 90]]), mergeSpans([])], [[[10, 40], [50, 90]], []]);
    eq('each rule is called what it is', ['path-loss', 'path-jitter', 'path-mos', 'path-tput'].map((rule) => `${checkWords(rule).what}|${checkUnit(rule)}`), [
        'This voice test\'s loss, the worse direction of each call|%', 'This voice test\'s jitter, the worse direction of each call| ms',
        'This voice test\'s MOS|', 'This bandwidth test\'s rate, the slower direction of each run| Mb/s',
    ]);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
