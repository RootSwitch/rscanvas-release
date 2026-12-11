// The threshold advisor's three other records (PATH-TO-BETA2.md item 5,
// 2026-11-22): the rules whose reading is not a stored sample's value.
//
//   a port's LINK DROPS   counted over the flapping rule's window from the
//                         link record (sql/slice71.sql, alerts/linkflap.ts)
//   a device's LOG LINES  the last few minutes of the counts kept by the
//                         minute (sql/slice74.sql, alerts/lograte.ts)
//   a CHECK'S RUNS        its response time (two runs in a row), its
//                         certificate's days, a voice test's loss, jitter
//                         and MOS, a bandwidth test's rate (rules.ts)
//
// WHAT IS HERE IS ONLY WHAT A SCAN WOULD HAVE READ, a scan at a time: each
// record becomes a walk (advisor.ts ScanWalk), and the judgement, the
// machine's raise, hold and clear and the six scan timings are the code
// every sensor's advice already goes through. So the drop a flapping alert
// must fall by to clear, the share of its level a log-rate alert must fall
// under, and low-is-bad for a MOS are not said again here: they are
// levelSeverity's and step()'s, reached by the rule's kind.
//
// What a scan reads is the rule's own arithmetic, said a second time - a
// count of rows in a window, windowLines over the minutes, the milder of two
// runs - and tools/test-advisor-records.ts holds every one of them against
// the function the scan really calls (linkFlapConditions, logRateConditions,
// evaluate() through scanServiceOf), scan by scan over generated histories.
//
// THREE THINGS THE RECORDS DO NOT SAY, and what is done about each:
//
//   * The link record does not say when a port was not being read. Its
//     stored samples do, so a port's drops are walked over the times of its
//     samples: a gap is the device not answering, and the rule freezes
//     there as it does live. That holds the replay to the raw history kept,
//     where the link record alone reaches further back.
//   * A minute's count does not say when in the minute its lines came. They
//     are taken as arriving evenly - what windowLines already assumes of the
//     minute leaving the window. A steady sender reads exactly; a burst is
//     placed within its minute by estimate, so an alert can begin a minute
//     from when it would have.
//   * A check's runs do not say what its device's SNMP poll did. Ping's
//     record is exact and is used. A device that is failing its poll NOW is
//     known too - its row says when it last answered - and the replay is
//     frozen from then, as the rule is: on the lab a device had answered
//     ping and not SNMP for five weeks, no alert of its checks could raise,
//     and the first form of this said seven had. One that stopped answering
//     SNMP and came back, while ping stayed up, is replayed as up for that
//     stretch: nothing kept says when it was.
//
// Pure.

import {
    ADVISOR_MAX_SCANS, SCAN_FROZEN, SCAN_LONE, SCAN_QUIET, SCAN_READ, adviceSpan, eachScan, scanFrame, spreadOf,
    type AdviceWords, type AdvisorClock, type Readings, type ScanWalk, type Segment, type Spread,
} from './advisor.ts';
import { logRateWindow, windowLines } from './lograte.ts';
import { scanServiceOf } from './services.ts';

// --- a port's link drops ----------------------------------------------------------------

/** How many of `drops` (epoch seconds, oldest first) a scan at T counts:
 *  those after T - windowS and not after T - OPS.alertScanLinkDrops' own
 *  "l.ts > now() - the window". */
export function dropsWithin(drops: readonly number[], T: number, windowS: number): number {
    let n = 0;
    for (const t of drops) if (t <= T && t > T - windowS) n++;
    return n;
}

/**
 * The walk over a port's link drops. `present` is the port's stored samples
 * as times alone (any value that is a number): a scan reads the count where
 * the port was being read, and is frozen - or quiet, for a device declared
 * transient - where its device was not answering, by the same two
 * instruments as every interface rule (eachScan).
 */
export function flapWalk(present: Readings, drops: readonly number[], windowS: number, clock: AdvisorClock): ScanWalk {
    return (offsetS, see) => {
        // drops[lo .. hi) are the ones inside the window; scans come in
        // time order, so each end only moves forward.
        let lo = 0, hi = 0;
        return eachScan(present, clock, offsetS, (T, state) => {
            while (hi < drops.length && (drops[hi] as number) <= T) hi++;
            while (lo < hi && (drops[lo] as number) <= T - windowS) lo++;
            see(T, state, state === SCAN_READ ? hi - lo : NaN);
        });
    };
}

/** What the link record holds of one port since `fromS`. */
export interface DropSurvey {
    /** Drops since fromS, and when the last was. */
    drops: number; lastS: number | null;
    /** The most inside any one window, and when it was reached. */
    peak: number; peakS: number | null;
}

/** `drops` may begin before fromS (they seed the first window); only those
 *  from fromS on are counted and can be a peak's last. */
export function dropSurvey(drops: readonly number[], fromS: number, windowS: number): DropSurvey {
    let lo = 0, n = 0, lastS: number | null = null, peak = 0, peakS: number | null = null;
    for (let j = 0; j < drops.length; j++) {
        const t = drops[j] as number;
        while ((drops[lo] as number) <= t - windowS) lo++;
        if (t < fromS) continue;
        n++; lastS = t;
        if (j - lo + 1 > peak) { peak = j - lo + 1; peakS = t; }
    }
    return { drops: n, lastS, peak, peakS };
}

/**
 * A count's "spread", for the sentences that say what it held: none where it
 * never dropped, else nothing to a peak. Not where nine readings in ten sat -
 * they sat at none - and the first line does not say so (flapWords' head).
 */
export function flapSpread(s: DropSurvey, fromS: number): Spread | null {
    if (s.drops === 0 || s.peakS === null) return null;
    return { readings: s.drops, blank: 0, p05: 0, p50: 0, p95: 0, min: 0, minS: fromS, max: s.peak, maxS: s.peakS };
}

/** "in any hour", "in any 2 hours", "in any 10 min" - the flapping rule's window. */
function anyWindow(windowMin: number): string {
    const m = Math.max(1, Math.round(windowMin));
    return m === 60 ? 'in any hour' : m % 60 === 0 ? `in any ${m / 60} hours` : `in any ${m} min`;
}

export function flapWords(s: DropSurvey, spanS: number, windowMin: number): AdviceWords {
    const base = {
        what: 'This port\'s link drops',
        noHistory: 'No readings of this port are in the raw history kept, so there is nothing to judge a level by.',
        each: 'readings', top: 'most',
    };
    if (s.drops === 0 || s.lastS === null || s.peakS === null) {
        return { ...base, silent: `This port's link has not dropped in the last ${adviceSpan(spanS)}: no level would have alerted.` };
    }
    // "At least": a row of the link record is one drop or more - an
    // interface keeps only the time of its last change.
    const head: Segment[] = s.drops === 1
        ? [`This port's link dropped at least once in the last ${adviceSpan(spanS)} (`, { t: s.lastS }, ').']
        : [`This port's link dropped at least ${s.drops.toLocaleString('en-US')} times in the last ${adviceSpan(spanS)}, the last `,
            { t: s.lastS }, `; the most ${anyWindow(windowMin)} was ${s.peak} (`, { t: s.peakS }, ').'];
    return { ...base, head };
}

// --- a device's log lines ---------------------------------------------------------------

/**
 * Lines received from one address, a slot a minute: n[i] is the minute that
 * starts at baseS + 60 * i, and sum[i] the lines of every slot before i.
 * Dense, so a scan reads its window in a few steps whatever the span.
 */
export interface MinuteCounts { baseS: number; n: Float64Array; sum: Float64Array }

/** From the counts' rows (a minute's start in epoch seconds, its lines),
 *  for the minutes from the one holding fromS to the one holding endS. */
export function minuteCounts(rows: ReadonlyArray<{ m: number; n: number }>, fromS: number, endS: number): MinuteCounts {
    const baseS = Math.floor(fromS / 60) * 60;
    const slots = Math.max(1, Math.floor(endS / 60) - baseS / 60 + 1);
    const n = new Float64Array(slots), sum = new Float64Array(slots + 1);
    for (const r of rows) {
        const i = Math.round((r.m - baseS) / 60);
        if (i >= 0 && i < slots && Number.isFinite(r.n) && r.n > 0) n[i] = (n[i] as number) + r.n;
    }
    for (let i = 0; i < slots; i++) sum[i + 1] = (sum[i] as number) + (n[i] as number);
    return { baseS, n, sum };
}

/**
 * THE READING A SCAN AT T TAKES: the rule's own windowLines over the whole
 * minutes inside the window, the part of the minute in progress that had
 * arrived by T, and the minute the window is leaving. The minute in progress
 * is the estimate - its lines taken as arriving evenly - and the minute that
 * holds `endS` is the present one, whose count is itself only so far.
 */
export function logLinesAt(c: MinuteCounts, T: number, windowMin: number, endS: number): number {
    const w = logRateWindow(windowMin);
    const m0 = Math.floor(T / 60) * 60;
    const i0 = (m0 - c.baseS) / 60;
    const s = T - m0;
    const slots = c.n.length;
    const at = (i: number): number => (i >= 0 && i < slots ? c.n[i] as number : 0);
    const before = (i: number): number => c.sum[Math.min(slots, Math.max(0, i))] as number;
    const present = i0 === Math.floor(endS / 60) - c.baseS / 60;
    const whole = present ? Math.max(1, endS - m0) : 60;
    const soFar = at(i0) * Math.min(1, s / whole);
    return windowLines(before(i0) - before(i0 - (w - 1)) + soFar, at(i0 - w), s);
}

/** The walk over a device's log lines: never frozen and never away - a
 *  device's lines are their own evidence, judged while it is down. */
export function logRateWalk(
    c: MinuteCounts, fromS: number, windowMin: number, clock: Pick<AdvisorClock, 'scanS' | 'endS'>,
): ScanWalk {
    return (offsetS, see) => {
        const scanS = Math.max(1, clock.scanS);
        const first = fromS + scanS / 2 + offsetS;
        const scans = Math.max(0, Math.floor((clock.endS - first) / scanS) + 1);
        if (scans > ADVISOR_MAX_SCANS) return false;
        for (let k = 0; k < scans; k++) {
            const T = first + k * scanS;
            see(T, SCAN_READ, logLinesAt(c, T, windowMin, clock.endS));
        }
        return true;
    };
}

/**
 * Where the reading sat: the window as it stood at the turn of every minute,
 * which is the sum of the whole minutes before it and no estimate at all.
 * The first window of the history is left out - it reaches back before the
 * counts do - and the last slot is the present minute, which has not turned.
 */
export function logRateSpread(c: MinuteCounts, windowMin: number): Spread | null {
    const w = logRateWindow(windowMin);
    const t: number[] = [], v: number[] = [];
    for (let i = w; i < c.n.length; i++) {
        t.push(c.baseS + 60 * i);
        v.push((c.sum[i] as number) - (c.sum[i - w] as number));
    }
    return spreadOf({ t, v });
}

export function logRateWords(c: MinuteCounts, spanS: number, windowMin: number, sharedWith: number): AdviceWords {
    const w = logRateWindow(windowMin);
    const base = {
        what: `Lines from this device's address in any ${w === 1 ? 'minute' : `${w} minutes`}`,
        noHistory: 'No count of this device\'s log lines is on record yet, so there is nothing to judge a level by.',
        each: 'minutes', top: 'most',
    };
    if ((c.sum[c.n.length] as number) === 0) {
        return { ...base, silent: `Nothing was received from this device's address in the last ${adviceSpan(spanS)}: no level would have alerted.` };
    }
    const notes: Segment[][] = [['Counted by the minute, so a time given here can be a minute from when the alert would have begun.']];
    if (sharedWith > 0) {
        notes.push([`Its address is shared with ${sharedWith} other device${sharedWith === 1 ? '' : 's'}: the count is all of theirs.`]);
    }
    return { ...base, notes };
}

// --- a check's runs ---------------------------------------------------------------------

/** The levelled rules a check carries, and the kinds of check each judges. */
export const ADVISOR_CHECK_RULES: Readonly<Record<string, readonly string[]>> = {
    'svc-ms': ['svc-http', 'svc-tcp'],
    'svc-cert': ['svc-http'],
    'path-loss': ['path-voice'], 'path-jitter': ['path-voice'], 'path-mos': ['path-voice'],
    'path-tput': ['path-tput'],
};

/** One stored run of a check: when, and its six values as stored
 *  (src/checks/model.ts lays them out by the check's kind). */
export interface CheckRun {
    t: number;
    v0: number | null; v1: number | null; v2: number | null; v3: number | null; v4: number | null; v5: number | null;
}

/** What one run gives a rule: a reading; nothing to judge (the rule
 *  freezes); a response time with no answered run before it to make two -
 *  a LONE reading, normal under every level and frozen at or over one
 *  (advisor.ts SCAN_LONE; rules.ts says why); or no evidence at all - the
 *  prober's own failure, an outcome this build does not know. */
export const RUN_READ = 0, RUN_NONE = 1, RUN_LONE = 2, RUN_UNKNOWN = 3;

/** A response time's "run before" is looked for this far back and no
 *  further (OPS.alertScanServices). */
export const CHECK_PREV_WITHIN_S = 2 * 86400;

/** A check's last run stands for this many of its own intervals (ops.ts probeFresh). */
export const CHECK_FRESH_INTERVALS = 3;

/** A check's runs as one rule reads them: `v` the reading judged (the
 *  run's own where it is RUN_LONE, NaN where it is neither that nor
 *  RUN_READ), and `raw` the run's own number, for where the readings sat -
 *  a response time's is the run's, not the milder of two. */
export interface CheckSeries { t: number[]; v: number[]; s: Uint8Array; raw: Array<number | null> }

/**
 * ONE RULE'S READING OF EACH RUN, decoded by the scan's own scanServiceOf -
 * which outcomes answered, which are no evidence, when a voice call or a
 * bandwidth test has its numbers - and then the few lines evaluate() has
 * for each rule: the milder of this run and the one before, the worse
 * direction, the slower one.
 */
export function checkSeries(rule: string, checkKind: string, runs: readonly CheckRun[]): CheckSeries {
    const n = runs.length;
    const out: CheckSeries = { t: new Array<number>(n), v: new Array<number>(n), s: new Uint8Array(n), raw: new Array<number | null>(n) };
    const num = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
    for (let i = 0; i < n; i++) {
        const r = runs[i] as CheckRun;
        const p = i > 0 && r.t - (runs[i - 1] as CheckRun).t <= CHECK_PREV_WITHIN_S ? runs[i - 1] as CheckRun : null;
        const s = scanServiceOf({
            code: 'c', name: '', kind: checkKind, has_assertion: false, tls: rule === 'svc-cert', lv_status: null,
            lv_v0: r.v0, lv_v1: r.v1, lv_v2: r.v2, lv_v3: r.v3, lv_v4: r.v4, lv_v5: r.v5,
            fresh: true, device_name: '',
            prev_v0: checkKind === 'svc-http' || checkKind === 'svc-tcp' ? p?.v0 ?? null : null,
            prev_v5: checkKind === 'svc-http' || checkKind === 'svc-tcp' ? p?.v5 ?? null : null,
        });
        out.t[i] = r.t; out.v[i] = NaN; out.raw[i] = null;
        if (s.unknown === true) { out.s[i] = RUN_UNKNOWN; continue; }
        let judged: number | null = null, raw: number | null = null, lone = false;
        if (rule === 'svc-ms') {
            const v = s.answered === true ? s.totalMs : null;
            if (num(v)) {
                raw = v;
                // With no answered run before it the run is judged alone:
                // which side of the level it is on, and no more.
                if (num(s.prevTotalMs)) judged = Math.min(v, s.prevTotalMs); else lone = true;
            }
        } else if (rule === 'svc-cert') {
            if (num(s.certDays)) judged = raw = s.certDays;
        } else if (rule === 'path-loss' || rule === 'path-jitter' || rule === 'path-mos') {
            const c = s.voice ?? null;
            const x = c === null ? null
                : rule === 'path-loss' ? Math.max(c.lossTo, c.lossFrom)
                    : rule === 'path-jitter' ? Math.max(c.jitterTo, c.jitterFrom) : c.mos;
            if (num(x)) judged = raw = x;
        } else if (rule === 'path-tput') {
            const c = s.tput ?? null;
            if (c !== null && num(c.mbpsTo) && num(c.mbpsFrom)) judged = raw = Math.min(c.mbpsTo, c.mbpsFrom);
        }
        out.raw[i] = raw;
        if (judged !== null) { out.s[i] = RUN_READ; out.v[i] = judged; } else if (lone && raw !== null) { out.s[i] = RUN_LONE; out.v[i] = raw; } else out.s[i] = RUN_NONE;
    }
    return out;
}

/** The first reading the series holds, or null. */
export function firstCheckRead(series: CheckSeries): number | null {
    for (let i = 0; i < series.t.length; i++) if (series.s[i] === RUN_READ) return series.v[i] as number;
    return null;
}

/**
 * The walk over a check's runs, each scan reading the newest. In the order
 * the rule decides it: a run older than three of the check's intervals, or
 * one that is no evidence, freezes the rule whatever the device is doing;
 * ping having the device down freezes it too, or - for a device declared
 * transient - reads as normal; then the run's own reading, judged in full
 * or - a response time with no run before it - alone.
 */
export function checkWalk(series: CheckSeries, intervalS: number, clock: AdvisorClock): ScanWalk {
    return (offsetS, see) => {
        const every = Math.max(1, intervalS);
        const { first, scanS, scans } = scanFrame(series, { pollS: every, scanS: clock.scanS, endS: clock.endS }, offsetS);
        if (scans > ADVISOR_MAX_SCANS) return false;
        const n = series.t.length;
        const staleS = CHECK_FRESH_INTERVALS * every;
        const down = clock.down ?? [];
        let i = 0, d = 0;
        for (let k = 0; k < scans; k++) {
            const T = first + k * scanS;
            while (i + 1 < n && (series.t[i + 1] as number) <= T) i++;
            while (d < down.length && (down[d] as [number, number])[1] <= T) d++;
            const pingDown = d < down.length && (down[d] as [number, number])[0] <= T;
            const st = series.s[i];
            if (T - (series.t[i] as number) >= staleS || st === RUN_UNKNOWN) see(T, SCAN_FROZEN, NaN);
            else if (pingDown) see(T, clock.transient ? SCAN_QUIET : SCAN_FROZEN, NaN);
            else if (st === RUN_READ) see(T, SCAN_READ, series.v[i] as number);
            else if (st === RUN_LONE) see(T, SCAN_LONE, series.v[i] as number);
            else see(T, SCAN_FROZEN, NaN);
        }
        return true;
    };
}

/** Where a check's readings sat: each run's own number. */
export function checkSpread(series: CheckSeries): Spread | null {
    return spreadOf({ t: series.t, v: series.raw });
}

const CHECK_WORDS: Readonly<Record<string, readonly [what: string, unit: string]>> = {
    'svc-ms': ['This check\'s response time', ' ms'],
    'svc-cert': ['This check\'s certificate, in days left', ' days'],
    'path-loss': ['This voice test\'s loss, the worse direction of each call', '%'],
    'path-jitter': ['This voice test\'s jitter, the worse direction of each call', ' ms'],
    'path-mos': ['This voice test\'s MOS', ''],
    'path-tput': ['This bandwidth test\'s rate, the slower direction of each run', ' Mb/s'],
};

/** A check rule's reading, as the page writes its unit: ' ms', '%', ' Mb/s'. */
export function checkUnit(rule: string): string {
    return CHECK_WORDS[rule]?.[1] ?? '';
}

/**
 * `awaySinceS`: the check's device is not answering its poll now and has
 * not since then - so the check's alerts are frozen, live and in the replay,
 * and a level that reads as silent is silent for that reason.
 */
export function checkWords(rule: string, awaySinceS: number | null = null): AdviceWords {
    return {
        what: CHECK_WORDS[rule]?.[0] ?? 'This check',
        noHistory: 'No runs of this check are in the raw history kept, so there is nothing to judge a level by.',
        each: 'runs', top: 'highest',
        // A response time alerts on two slow runs in a row, and a run stands
        // for many scans: said as runs, which is what an operator counts.
        ...(rule === 'svc-ms' ? { needs: 'two runs in a row' } : {}),
        ...(awaySinceS !== null ? {
            notes: [['Its device has not answered its poll since ', { t: awaySinceS },
                ': a check\'s alerts are frozen while its device is down, so nothing of this one can raise or clear until it answers.']],
            // Down since before the history begins: the runs are all there,
            // and not one of them was judged.
            neverJudged: 'None of these runs was judged while its device answered, so no level could have alerted in that time.',
        } : {}),
    };
}
