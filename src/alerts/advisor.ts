// The threshold advisor (IDEAS-2026-10-15 item 11): beside a level, what the
// reading has been doing and what that level WOULD HAVE DONE over the raw
// history kept - how many alerts, how long open, when the last one.
//
// NOT A MODEL OF THE RULE: it runs the rule, as tools/replay-log-rate.ts does
// for the log-rate level. The judgement is rules.ts's levelSeverity, the one
// evaluate() calls; raising after so many scans, holding inside the clear
// band and clearing are the alert machine's own step(). What is modelled is
// only time - when the scans ran:
//
//   * A scan every `scanS` seconds, each reading the newest stored sample,
//     as the real one reads the last-value columns. The first scan is taken
//     half an interval after the first sample (half of the shorter of the
//     two intervals), so where polls and scans keep the same pace each scan
//     sees one new reading. The real scans' place in
//     the minute is not on record, so a breach that lasted exactly as long as
//     an alert needs can have gone either way; one that lasted longer or
//     shorter is counted as it happened.
//   * WHEN THE DEVICE WAS DOWN, which freezes every rule of its sensors and
//     ports (an alert open then stays open; a device declared transient has
//     its alerts cleared through the counters instead - rules.ts, ruling
//     4). Two instruments say down and each leaves its own trace. Ping:
//     the transitions on record, passed in as `down` spans, exact. SNMP: a
//     failed poll marks the device down at once and stores no sample, so
//     a sample not followed by another within a poll interval and a half
//     is read as the device not answering from then until the next one.
//     (Production's own fortnight, replayed without the ping spans, raised
//     four alerts on a domain controller's processor that never happened:
//     its nightly backup starves ping while SNMP still answers.) A device
//     that answers a poll late, or skips a sensor to meet its deadline,
//     reads as not answering for that scan - frozen, which counts neither
//     way - where the real scan would have kept the last reading.
//   * A sample that carries no value freezes the rule, as it does live.
//
// Never applied: this answers a question about a level. Setting one is the
// form's own Set button, through the override tiers.
//
// Pure. tools/test-advisor.ts holds it - against evaluate() for the reading
// and the judgement, and against a scan-by-scan walk for the counts.

import {
    DISCARD_SHARE_KIND, LOWER_IS_BAD, METRIC_KINDS, discardShare, discardsJudged, levelSeverity, round2,
    type Condition, type Levels, type Severity,
} from './rules.ts';
import { step, type AlertRow, type MachineConfig } from './machine.ts';

/** The interface rules whose reading is a rate with a level: the two columns
 *  of a sample each is read from, in the sample row's own order. */
export const ADVISOR_IF_COLUMNS: Readonly<Record<string, readonly [string, string]>> = {
    'if-errors': ['v2', 'v3'],
    'if-discards': ['v4', 'v5'],
    'if-util': ['v0', 'v1'],
    // The share the discards rule also asks for (rules.ts): the same two
    // columns, read beside the traffic below.
    [DISCARD_SHARE_KIND]: ['v4', 'v5'],
};

/** The rules judged against the port's TRAFFIC as well: the two columns of
 *  bits a second, in and out, read beside the two above. */
export const ADVISOR_IF_TRAFFIC: Readonly<Record<string, readonly [string, string]>> = {
    'if-discards': ['v0', 'v1'],
    [DISCARD_SHARE_KIND]: ['v0', 'v1'],
};

/** What the discards rule is judged with on one port, beyond its levels:
 *  the traffic of the reading, the share it must reach (`gate`, percent),
 *  and - for the share's own advice - the rate at which a discard alert
 *  begins on that port (`floor`, discards a second). */
export interface DiscardContext { inBps: number | null; outBps: number | null; gate?: number; floor?: number }

/** What each interface rule's reading is called, and its unit. */
const IF_WORDS: Readonly<Record<string, readonly [string, string]>> = {
    'if-errors': ['errors', '/s'], 'if-discards': ['discards', '/s'], 'if-util': ['utilization', '%'],
    [DISCARD_SHARE_KIND]: ['discards as a share of its traffic (where they reached the alert\'s rate)', '%'],
};

/**
 * THE RULES WHOSE READING IS NOT A STORED SAMPLE'S VALUE (2026-11-22): a
 * port's link drops, counted from the link record over an hour; a device's
 * log lines, from the counts kept by the minute; and a service check's six
 * levels, from its runs - where a response time is two runs in a row and a
 * voice test's loss the worse of two directions. Each is walked from its
 * own record (alerts/advisor-records.ts) and judged and replayed here, by
 * the code every other kind goes through.
 */
export const ADVISOR_RECORD_KINDS: ReadonlySet<string> = new Set([
    'if-flap', 'log-rate', 'svc-ms', 'svc-cert', 'path-loss', 'path-jitter', 'path-mos', 'path-tput']);

/**
 * The rule kinds the advisor answers for: the sensor kinds evaluate() judges
 * by a level, the three interface rates, and the eight above. Not 'state' -
 * an alarm is yes or no, and "the highest was 1" says nothing - nor any
 * other yes/no rule.
 */
export function advisable(kind: string): boolean {
    if (kind in ADVISOR_IF_COLUMNS || ADVISOR_RECORD_KINDS.has(kind)) return true;
    return kind !== 'state' && (METRIC_KINDS as readonly string[]).includes(kind);
}

/**
 * The reading the scan judges, from one stored sample: for a sensor its
 * value (`a`; a filesystem's and memory's percent is made where it is read,
 * by the scan's own expression), for an interface rate the worse of its two
 * directions, and for utilization that as a share of the trusted speed.
 * Null is no reading - the rule freezes on it. evaluate()'s arithmetic,
 * held against it by the test.
 */
export function readingOf(
    kind: string, a: number | null, b: number | null, speedBps: number | null, traffic?: DiscardContext,
): number | null {
    // DISCARDS, WITH THE TRAFFIC OF THE READING (rules.ts discardsJudged,
    // the scan's own): the rate that counts toward a level, which is 0 when
    // neither direction's discards are the share the port asks for.
    if (kind === 'if-discards' && traffic !== undefined) {
        const dj = discardsJudged(a, b, traffic.inBps, traffic.outBps, traffic.gate ?? 0);
        return dj === null ? null : dj.judged;
    }
    // THE SHARE ITSELF, as a reading a level can be replayed against: the
    // larger share among the directions whose discards reached the rate an
    // alert begins at, 0 when neither did. "A discard alert with the share
    // set to g" is then exactly "this reading at or over g", so the replay
    // and its sentences are the ones every other level gets.
    if (kind === DISCARD_SHARE_KIND) {
        if (discardsJudged(a, b, null, null, 0) === null) return null;
        const floor = traffic?.floor ?? 0;
        let share = 0;
        for (const [d, bps] of [[a, traffic?.inBps ?? null], [b, traffic?.outBps ?? null]] as const) {
            if (typeof d === 'number' && d > 0 && d >= floor) share = Math.max(share, discardShare(d, bps));
        }
        return share;
    }
    if (kind in ADVISOR_IF_COLUMNS) {
        const worst = Math.max(a ?? -1, b ?? -1);
        if (!Number.isFinite(worst) || worst < 0) return null;
        if (kind !== 'if-util') return worst;
        return (speedBps ?? 0) > 0 ? (worst * 100) / (speedBps as number) : null;
    }
    return typeof a === 'number' && Number.isFinite(a) ? a : null;
}

/** Stored samples of one thing, oldest first: when (epoch seconds) and the
 *  reading the scan would judge (null: the sample carried none). */
export interface Readings { t: number[]; v: Array<number | null> }

export interface AdvisorClock {
    /** The device's poll interval and the alert scan's, seconds. */
    pollS: number; scanS: number;
    raiseScans: number; clearScans: number;
    /** The device is declared transient: down is it being away. */
    transient: boolean;
    /** The last scan time to replay (epoch seconds): now. */
    endS: number;
    /** When ping had the device down: [from, to) in epoch seconds, oldest
     *  first, not overlapping (downSpans makes them). Absent: never. */
    down?: Array<[number, number]>;
}

/** A sample not followed by another within this many poll intervals: the
 *  poll after it failed, and the device counted as down from then. */
export const ADVISOR_MISSED_POLLS = 1.5;

/**
 * The spans ping had a device down, from its transitions in time order
 * (each the state it went TO; the first may be the state it was in when the
 * history starts). Only 'down' is down: degraded and unknown defer to SNMP,
 * as the scan's own status does (ops.ts deviceStatusSql).
 */
export function downSpans(events: Array<{ t: number; to: string }>, endS: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let from: number | null = null;
    for (const e of events) {
        if (e.to === 'down') { if (from === null) from = e.t; } else if (from !== null) {
            if (e.t > from) out.push([from, e.t]);
            from = null;
        }
    }
    if (from !== null && endS > from) out.push([from, endS]);
    return out;
}

/**
 * Spans put in order and run together where they touch or overlap: what
 * eachScan and the other walks take as `down`. For a second instrument's
 * word on when a device was away, added to ping's.
 */
export function mergeSpans(spans: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
    const sorted = spans.filter(([a, b]) => b > a).map(([a, b]) => [a, b] as [number, number]).sort((x, y) => x[0] - y[0]);
    const out: Array<[number, number]> = [];
    for (const s of sorted) {
        const last = out[out.length - 1];
        if (last !== undefined && s[0] <= last[1]) { if (s[1] > last[1]) last[1] = s[1]; } else out.push(s);
    }
    return out;
}

/**
 * What a scan had to go on: a reading; none (the rule freezes); the device
 * away and declared transient (normal, whatever the level); or a LONE
 * reading - one that cannot make a breach by itself and so is judged only
 * for which side of the level it is on. Under every level it is normal;
 * at or over one it is evidence of neither a breach nor a recovery, and
 * frozen. A check's response time has them (rules.ts: a slow run whose run
 * before did not answer starts no streak and ends none); nothing else does.
 */
export const SCAN_READ = 0, SCAN_FROZEN = 1, SCAN_QUIET = 2, SCAN_LONE = 3;

/** More scans than this is not replayed (a month of five-second scans). */
export const ADVISOR_MAX_SCANS = 1_000_000;

/**
 * How many scan timings each replay is run at, spread evenly over one scan
 * interval. The real scans' place in the interval is not on record and moves
 * at every restart, and a breach that lasted about as long as an alert needs
 * falls on one side or the other by it: production's fortnight held two
 * such, both in a backup's minute. Where the timings disagree the advisor
 * gives the range rather than one of them.
 */
export const ADVISOR_PHASES = 6;

/** How much later than the first each timing runs, seconds. */
export function phaseOffsets(clock: Pick<AdvisorClock, 'scanS'>): number[] {
    const scanS = Math.max(1, clock.scanS);
    return Array.from({ length: ADVISOR_PHASES }, (_, p) => (p * scanS) / ADVISOR_PHASES);
}

/** Where one timing's scans start and how many there are. */
export function scanFrame(
    r: Pick<Readings, 't'>, clock: Pick<AdvisorClock, 'pollS' | 'scanS' | 'endS'>, offsetS: number,
): { first: number; scanS: number; scans: number } {
    const scanS = Math.max(1, clock.scanS);
    if (r.t.length === 0) return { first: clock.endS, scanS, scans: 0 };
    // Half of the shorter interval: clear of the sample before and the one
    // after, whichever of the two paces is the quicker.
    const first = (r.t[0] as number) + Math.min(scanS, Math.max(1, clock.pollS)) / 2 + offsetS;
    return { first, scanS, scans: Math.max(0, Math.floor((clock.endS - first) / scanS) + 1) };
}

/** Whether the history can be replayed at all: no timing has more scans
 *  than ADVISOR_MAX_SCANS. */
export function replayable(r: Readings, clock: AdvisorClock): boolean {
    return phaseOffsets(clock).every((o) => scanFrame(r, clock, o).scans <= ADVISOR_MAX_SCANS);
}

/**
 * WALK ONE TIMING'S SCANS over the stored samples, oldest first: `see` is
 * handed each scan's time, whether there was a reading, and the reading
 * (NaN where there was none). Nothing is stored. The first form of this
 * built each timing's scans as arrays and kept them while levels were
 * typed: at a scan every five seconds that was six arrays of 138,000 for a
 * week of one sensor, 7.5 MB an ask, and fifty asks left the lab's app
 * 375 MB over what it idles at - each ask's arrays waiting on a collection
 * that nothing prompted. A walk costs the same arithmetic and holds nothing.
 *
 * False, having walked nothing, when there would be too many scans.
 */
export function eachScan(
    r: Readings, clock: AdvisorClock, offsetS: number, see: (T: number, state: number, v: number) => void,
): boolean {
    const { first, scanS, scans } = scanFrame(r, clock, offsetS);
    if (scans > ADVISOR_MAX_SCANS) return false;
    const n = r.t.length;
    const missedS = ADVISOR_MISSED_POLLS * Math.max(1, clock.pollS);
    const down = clock.down ?? [];
    const away = clock.transient ? SCAN_QUIET : SCAN_FROZEN;
    let i = 0, d = 0;
    for (let k = 0; k < scans; k++) {
        const T = first + k * scanS;
        while (i + 1 < n && (r.t[i + 1] as number) <= T) i++;
        while (d < down.length && (down[d] as [number, number])[1] <= T) d++;
        const pingDown = d < down.length && (down[d] as [number, number])[0] <= T;
        const v = r.v[i];
        if (pingDown || T - (r.t[i] as number) > missedS) see(T, away, NaN);
        else if (v === null || v === undefined || !Number.isFinite(v)) see(T, SCAN_FROZEN, NaN);
        else see(T, SCAN_READ, v);
    }
    return true;
}

/** What a walk hands over at each scan: when, whether there was a reading
 *  (SCAN_READ, SCAN_FROZEN, SCAN_QUIET), and the reading (NaN for none). */
export type ScanSee = (T: number, state: number, v: number) => void;

/**
 * ONE TIMING'S SCANS OVER SOME RECORD, `offsetS` later than the first
 * timing. False, having walked nothing, when there would be too many. The
 * stored samples of a sensor or a port are one such record (walkOf); a
 * port's link drops, a device's log lines and a check's runs are the others
 * (alerts/advisor-records.ts). Everything below - the level beyond which
 * nothing alerts, the machine's replay - takes a walk and asks nothing more
 * of where the readings came from.
 */
export type ScanWalk = (offsetS: number, see: ScanSee) => boolean;

/** The walk over stored samples. */
export const walkOf = (r: Readings, clock: AdvisorClock): ScanWalk => (offsetS, see) => eachScan(r, clock, offsetS, see);

/** The first reading a history holds, or null: what "it was already over the
 *  level where the history begins" is judged by. */
export function firstReadOf(r: Readings): number | null {
    const x = r.v.find((v) => v !== null && v !== undefined && Number.isFinite(v));
    return typeof x === 'number' ? x : null;
}

/**
 * One timing's scans set down: the reading (NaN where there was none) and
 * whether there was one; scan k ran at first + k * scanS. For a test or a
 * tool that wants to look at them - the advisor itself walks (eachScan).
 */
export interface ScanView { first: number; scanS: number; n: number; v: Float64Array; s: Uint8Array }

/** When scan k of a view ran, epoch seconds. */
export const scanTime = (view: ScanView, k: number): number => view.first + k * view.scanS;
/** A view's scan times, readings (null: none) and states as plain arrays. */
export const scanTimes = (view: ScanView): number[] => Array.from({ length: view.n }, (_, k) => scanTime(view, k));
export const scanValues = (view: ScanView): Array<number | null> => Array.from(view.v, (x) => (Number.isNaN(x) ? null : x));
export const scanStates = (view: ScanView): number[] => Array.from(view.s);

/** The scans over the stored samples, `offsetS` later than the first
 *  timing; null when there would be too many. */
export function scanView(r: Readings, clock: AdvisorClock, offsetS = 0): ScanView | null {
    const { first, scanS, scans } = scanFrame(r, clock, offsetS);
    if (scans > ADVISOR_MAX_SCANS) return null;
    const out: ScanView = { first, scanS, n: scans, v: new Float64Array(scans), s: new Uint8Array(scans) };
    let k = 0;
    eachScan(r, clock, offsetS, (_T, state, v) => { out.v[k] = v; out.s[k] = state; k++; });
    return out;
}

/** The scans at every timing; null when there would be too many. */
export function scanViews(r: Readings, clock: AdvisorClock): ScanView[] | null {
    const out: ScanView[] = [];
    for (const o of phaseOffsets(clock)) {
        const v = scanView(r, clock, o);
        if (v === null) return null;
        out.push(v);
    }
    return out;
}

/** One alert the level would have raised. */
export interface Incident {
    /** Epoch seconds; clearedS is null while it would still be open. */
    raisedS: number; clearedS: number | null;
    severity: Severity; escalatedS: number | null;
    peak: number | null;
    /**
     * It was already over the level when the history begins: no scan before
     * it raised saw a normal reading. Its "raised" is then only where the
     * history starts, not when it began - on the drill VM a sensor whose
     * alert had stood open for weeks was said to have "begun" on the first
     * day of raw readings kept. Absent on every other alert.
     */
    fromStart?: boolean;
}

/** The condition one scan gives the machine: evaluate()'s for a sensor or an
 *  interface rate, with nothing in it the machine does not read. */
export function scanCondition(kind: string, state: number, v: number | null, levels: Levels): Condition {
    const base = { key: 'advisor', kind, host: null, code: null, label: '', unit: '' };
    if (state === SCAN_QUIET) return { ...base, severity: null, frozen: false, value: null, threshold: null };
    if ((state !== SCAN_READ && state !== SCAN_LONE) || v === null) return { ...base, severity: null, frozen: true, value: null, threshold: null };
    const [severity, threshold] = levelSeverity(kind, v, levels);
    // A lone reading at or over a level: frozen. Under every level it is the
    // normal reading it would be from any scan.
    if (state === SCAN_LONE && severity !== null) return { ...base, severity: null, frozen: true, value: null, threshold: null };
    return { ...base, severity, frozen: false, value: round2(v), threshold };
}

/** The alert machine, fed one scan at a time: every alert the levels would
 *  have raised, in order, in `out`. */
function replayer(
    kind: string, levels: Levels, clock: Pick<AdvisorClock, 'raiseScans' | 'clearScans'>,
    /** Whether the history's first reading is itself over the level; null
     *  when the caller has only scans to go by. A first reading that is
     *  normal began nothing, whatever the scans after it missed. */
    startsOver: boolean | null = null,
): { out: Incident[]; see: (T: number, state: number, raw: number) => void } {
    const cfg: MachineConfig = { raiseScans: clock.raiseScans, clearScans: clock.clearScans, missingScans: 1 };
    const out: Incident[] = [];
    const none = levels.warn == null && levels.crit == null;
    let row: AlertRow | null = null;
    let open: Incident | null = null;
    // Whether any scan so far saw the reading normal (or the device away,
    // which reads as normal): until one has, an alert that raises was over
    // the level from where the history begins.
    let sawNormal = false;
    const see = (T: number, state: number, raw: number): void => {
        if (none) return;
        const v = Number.isNaN(raw) ? null : raw;
        const normal = state === SCAN_QUIET
            || ((state === SCAN_READ || state === SCAN_LONE) && v !== null && levelSeverity(kind, v, levels)[0] === null);
        // Nearly every scan: nothing open, and nothing to judge or a normal
        // reading. step() answers 'none' to both; not asking it keeps a
        // fortnight's replay to the scans that matter.
        if (row === null && (normal || state !== SCAN_READ || v === null)) { if (normal) sawNormal = true; return; }
        const act = step(row, scanCondition(kind, state, v, levels), cfg, new Date(T * 1000));
        if (normal) sawNormal = true;
        if (act.action === 'none') return;
        if (act.action === 'delete') { row = null; return; }
        row = act.row;
        if (act.event === 'raise') {
            open = { raisedS: T, clearedS: null, severity: row.severity, escalatedS: null, peak: row.peakValue };
            if (!sawNormal && startsOver !== false) open.fromStart = true;
            out.push(open);
        } else if (act.event === 'escalate' && open !== null) {
            open.escalatedS = T;
        }
        if (open !== null) { open.severity = row.severity; open.peak = row.peakValue; }
        if (act.event === 'clear') {
            if (open !== null) open.clearedS = T;
            open = null; row = null;
        }
    };
    return { out, see };
}

/** Run the levels through the alert machine over scans set down. */
export function replay(view: ScanView, kind: string, levels: Levels, clock: Pick<AdvisorClock, 'raiseScans' | 'clearScans'>): Incident[] {
    const p = replayer(kind, levels, clock);
    for (let k = 0; k < view.n; k++) p.see(scanTime(view, k), view.s[k] as number, view.v[k] as number);
    return p.out;
}

/** The same over one timing of any record, walked; null when there would be
 *  too many scans. `firstRead` is the first reading the record holds. */
export function replayWalk(
    walk: ScanWalk, offsetS: number, kind: string, levels: Levels,
    clock: Pick<AdvisorClock, 'raiseScans' | 'clearScans'>, firstRead: number | null,
): Incident[] | null {
    const startsOver = firstRead !== null && (levels.warn != null || levels.crit != null)
        && levelSeverity(kind, firstRead, levels)[0] !== null;
    const p = replayer(kind, levels, clock, startsOver);
    return walk(offsetS, p.see) ? p.out : null;
}

/** The same over one timing of the stored samples. */
export function replayOver(r: Readings, clock: AdvisorClock, offsetS: number, kind: string, levels: Levels): Incident[] | null {
    return replayWalk(walkOf(r, clock), offsetS, kind, levels, clock, firstReadOf(r));
}

/**
 * The most extreme level that would still have alerted: the highest reading
 * (lowest, for the kinds where low is bad) that `raiseScans` scans in a row
 * all reached. A level beyond it would have raised nothing; at it or short
 * of it, at least one alert. Frozen scans neither count nor break the run -
 * the machine advances no counter on them - and a quiet one breaks it, as a
 * normal reading does. Fed one scan at a time.
 *
 * A LONE reading between two that count does neither by itself: at a level
 * it reaches it is frozen, and past it, normal - so it counts for nothing
 * and the run across it holds only as far as the lone reading does. It is
 * kept in the run as a cap, not as one of the `raiseScans`.
 */
function holder(kind: string, raiseScans: number): {
    see: (T: number, state: number, v: number) => void; best: () => { value: number; atS: number } | null;
} {
    const need = Math.max(1, Math.round(raiseScans));
    const low = LOWER_IS_BAD.has(kind);
    // The run so far, oldest first: each reading and whether it counts.
    const run: Array<[v: number, counts: boolean]> = [];
    let counting = 0;
    let best: { value: number; atS: number } | null = null;
    const see = (T: number, state: number, v: number): void => {
        if (state === SCAN_FROZEN) return;
        if (state === SCAN_QUIET) { run.length = 0; counting = 0; return; }
        if (state === SCAN_LONE) { if (run.length > 0) run.push([v, false]); return; }
        run.push([v, true]);
        counting++;
        // No more of it than the last `need` that count, and what lies between them.
        while (counting > need || (run.length > 0 && !(run[0] as [number, boolean])[1])) {
            if ((run.shift() as [number, boolean])[1]) counting--;
        }
        if (counting < need) return;
        let held = (run[0] as [number, boolean])[0];
        for (let i = 1; i < run.length; i++) {
            const x = (run[i] as [number, boolean])[0];
            if (low ? x > held : x < held) held = x;
        }
        if (best === null || (low ? held < best.value : held > best.value)) best = { value: held, atS: T };
    };
    return { see, best: () => best };
}

export function heldExtreme(view: ScanView, kind: string, raiseScans: number): { value: number; atS: number } | null {
    const h = holder(kind, raiseScans);
    for (let k = 0; k < view.n; k++) h.see(scanTime(view, k), view.s[k] as number, view.v[k] as number);
    return h.best();
}

/** Where the readings sat: the middle nine in ten, the middle, the two ends. */
export interface Spread {
    readings: number; blank: number;
    p05: number; p50: number; p95: number;
    min: number; minS: number; max: number; maxS: number;
}

export function spreadOf(r: Readings): Spread | null {
    let blank = 0, min = Infinity, max = -Infinity, minS = 0, maxS = 0;
    const vals: number[] = [];
    for (let i = 0; i < r.t.length; i++) {
        const v = r.v[i];
        if (v === null || v === undefined || !Number.isFinite(v)) { blank++; continue; }
        vals.push(v);
        if (v < min) { min = v; minS = r.t[i] as number; }
        if (v > max) { max = v; maxS = r.t[i] as number; }
    }
    if (vals.length === 0) return null;
    vals.sort((x, y) => x - y);
    // Nearest rank: a reading that was really taken, never one made between two.
    const at = (p: number): number => vals[Math.min(vals.length - 1, Math.max(0, Math.ceil(p * vals.length) - 1))] as number;
    return { readings: vals.length, blank, p05: at(0.05), p50: at(0.5), p95: at(0.95), min, minS, max, maxS };
}

/** What a pair of levels would have done over the history. */
export interface Outcome {
    warn: number | null; crit: number | null;
    /** Alerts at the scan timing that raised the most, which the rest of
     *  these numbers describe; `fewest` is the timing that raised the least
     *  (the same number wherever the timings agree). */
    alerts: number; fewest: number; reachedCrit: number;
    /** Of them, how many began in the last seven days. */
    lastWeek: number;
    /** Seconds open in all, and the longest one. */
    openS: number; longestS: number;
    lastRaisedS: number | null;
    openNow: boolean;
    /** The first of them was already over the level when the history begins. */
    fromStart: boolean;
}

export function outcomeOf(incidents: Incident[], levels: Levels, endS: number): Outcome {
    let openS = 0, longestS = 0, reachedCrit = 0, lastWeek = 0;
    for (const i of incidents) {
        const d = Math.max(0, (i.clearedS ?? endS) - i.raisedS);
        openS += d;
        if (d > longestS) longestS = d;
        if (i.severity === 'crit') reachedCrit++;
        if (i.raisedS > endS - 7 * 86400) lastWeek++;
    }
    const last = incidents[incidents.length - 1];
    return {
        warn: levels.warn ?? null, crit: levels.crit ?? null,
        alerts: incidents.length, fewest: incidents.length, reachedCrit, lastWeek, openS, longestS,
        lastRaisedS: last ? last.raisedS : null,
        openNow: last !== undefined && last.clearedS === null,
        fromStart: incidents[0]?.fromStart === true,
    };
}

/** The advisor's whole answer for one sensor or interface rule. */
export interface Advice {
    kind: string;
    /** The reading's unit as the page writes it: '%', ' C', '/s'. */
    unit: string;
    lowerIsBad: boolean;
    /** First stored reading to now, epoch seconds. */
    fromS: number; toS: number;
    pollS: number; scanS: number; raiseScans: number;
    spread: Spread | null;
    held: { value: number; atS: number } | null;
    /** Null when no level was asked about. */
    outcome: Outcome | null;
}

/** The unit a sensor's reading is written with on a card: the scan's unit
 *  with the space the page puts before a word. */
export function advisorUnit(kind: string, scanUnit: string | null): string {
    const w = IF_WORDS[kind];
    if (w) return w[1];
    const u = String(scanUnit ?? '').trim();
    return u === '' ? '' : u === '%' ? '%' : ` ${u}`;
}

/** The level beyond which nothing alerts at ANY of the scan timings: the
 *  most extreme of each timing's own. */
export function heldWalk(
    walk: ScanWalk, kind: string, clock: Pick<AdvisorClock, 'scanS' | 'raiseScans'>,
): { value: number; atS: number } | null {
    const low = LOWER_IS_BAD.has(kind);
    let best: { value: number; atS: number } | null = null;
    for (const o of phaseOffsets(clock)) {
        const one = holder(kind, clock.raiseScans);
        if (!walk(o, one.see)) return null;
        const h = one.best();
        if (h !== null && (best === null || (low ? h.value < best.value : h.value > best.value))) best = h;
    }
    return best;
}

/** The same over the stored samples. */
export function heldAcross(r: Readings, kind: string, clock: AdvisorClock): { value: number; atS: number } | null {
    return heldWalk(walkOf(r, clock), kind, clock);
}

/** What the levels would have done at every scan timing, as one outcome:
 *  the timing that raised the most, and how few the quietest one raised. */
export function outcomeWalk(
    walk: ScanWalk, kind: string, levels: Levels,
    clock: Pick<AdvisorClock, 'scanS' | 'raiseScans' | 'clearScans' | 'endS'>, firstRead: number | null,
): Outcome {
    let most: Outcome | null = null, fewest = Infinity;
    for (const off of phaseOffsets(clock)) {
        const o = outcomeOf(replayWalk(walk, off, kind, levels, clock, firstRead) ?? [], levels, clock.endS);
        if (o.alerts < fewest) fewest = o.alerts;
        if (most === null || o.alerts > most.alerts) most = o;
    }
    const o = most ?? outcomeOf([], levels, clock.endS);
    return { ...o, fewest: Number.isFinite(fewest) ? fewest : 0 };
}

/** The same over the stored samples. */
export function outcomeAcross(r: Readings, kind: string, levels: Levels, clock: AdvisorClock): Outcome {
    return outcomeWalk(walkOf(r, clock), kind, levels, clock, firstReadOf(r));
}

/**
 * What the history says whatever level is asked about: when it starts,
 * where the readings sat, and the level beyond which nothing alerts. Made
 * once for a history and kept beside its readings - sorting a fortnight of
 * them again for every level typed was most of what a second ask cost.
 */
export interface Survey { fromS: number; spread: Spread | null; held: { value: number; atS: number } | null }

export function surveyOf(r: Readings, kind: string, clock: AdvisorClock): Survey {
    return {
        fromS: r.t.length > 0 ? (r.t[0] as number) : clock.endS,
        spread: spreadOf(r),
        held: heldAcross(r, kind, clock),
    };
}

/**
 * The answer for one pair of levels (or none), from a history's survey and a
 * walk over it. `unit` is the reading's as the page writes it.
 */
export function adviseWalk(
    survey: Survey, walk: ScanWalk, firstRead: number | null, kind: string, unit: string, levels: Levels | null,
    clock: Pick<AdvisorClock, 'pollS' | 'scanS' | 'raiseScans' | 'clearScans' | 'endS'>,
): Advice {
    const asked = levels !== null && (levels.warn != null || levels.crit != null);
    return {
        kind, unit, lowerIsBad: LOWER_IS_BAD.has(kind),
        fromS: survey.fromS, toS: clock.endS,
        pollS: clock.pollS, scanS: clock.scanS, raiseScans: clock.raiseScans,
        spread: survey.spread, held: survey.held,
        outcome: asked ? outcomeWalk(walk, kind, levels as Levels, clock, firstRead) : null,
    };
}

/** The answer for one pair of levels (or none), from a history's survey and its readings. */
export function adviseFrom(
    survey: Survey, r: Readings, kind: string, scanUnit: string | null, levels: Levels | null, clock: AdvisorClock,
): Advice {
    return adviseWalk(survey, walkOf(r, clock), firstReadOf(r), kind, advisorUnit(kind, scanUnit), levels, clock);
}

/** The whole of it from the readings: the survey, then the answer. Null
 *  when there would be too many scans to replay. */
export function advise(
    r: Readings, kind: string, scanUnit: string | null, levels: Levels | null, clock: AdvisorClock,
): Advice | null {
    if (!replayable(r, clock)) return null;
    return adviseFrom(surveyOf(r, kind, clock), r, kind, scanUnit, levels, clock);
}

// --- the words ----------------------------------------------------------------
//
// Composed here, beside the numbers, so a test reads the sentences an
// operator will. A time is left as { t } for the page to write in its own
// zone and format.

export type Segment = string | { t: number };

/**
 * "1,234", "287.5", "88.44", "0.004": as many places as the size wants, and
 * never fewer than an alert's own reading carries (two) under a thousand - a
 * level typed from one of these has to fall on the side of the reading the
 * sentence says it does.
 */
export function adviceNumber(v: number): string {
    const a = Math.abs(v);
    const places = a >= 1000 ? 0 : a >= 0.01 ? 2 : 4;
    const fixed = v.toFixed(places);
    const trimmed = places > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
    const [whole, frac] = (trimmed === '-0' ? '0' : trimmed).split('.');
    const grouped = (whole as string).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return frac === undefined ? grouped : `${grouped}.${frac}`;
}

/** "45 s", "12 min", "3.5 h", "2.1 days". */
export function adviceSpan(s: number): string {
    const x = Math.max(0, s);
    if (x < 120) return `${Math.round(x)} s`;
    if (x < 7200) return `${Math.round(x / 60)} min`;
    const trim = (n: number): string => n.toFixed(1).replace(/\.0$/, '');
    if (x < 172800) return `${trim(x / 3600)} h`;
    return `${trim(x / 86400)} days`;
}

function levelWords(o: { warn: number | null; crit: number | null }, kind?: string): string {
    // The share is one number and no severity: said as what it does.
    if (kind === DISCARD_SHARE_KIND) {
        return (o.warn ?? 0) > 0 ? `Counting discards from ${adviceNumber(o.warn as number)}% of the traffic`
            : 'Counting every discard, whatever the traffic';
    }
    return [o.warn !== null ? `warn ${adviceNumber(o.warn)}` : '', o.crit !== null ? `crit ${adviceNumber(o.crit)}` : '']
        .filter((x) => x !== '').join(' / ');
}

/** Under this much history the advisor says so before anything else. */
export const ADVISOR_THIN_S = 2 * 86400;

/**
 * WHAT THE SENTENCES CALL THINGS, for a kind whose reading is not a sensor's
 * or a port's rate (alerts/advisor-records.ts makes these): a check has runs
 * where a sensor has readings, a count has a "most" where a level has a
 * "highest", and a response-time alert needs runs in a row where the others
 * need scans. Absent, the sentences are the sensor's and the port's own.
 */
export interface AdviceWords {
    /** Begins the first sentence: "This check's response time". */
    what: string;
    /** The whole sentence for a history with nothing in it. */
    noHistory: string;
    /** One reading, several of them: "readings", "runs", "minutes". */
    each: string;
    /** The far end, where high is bad: "highest", or "most" for a count. */
    top: string;
    /** What an alert needs in a row, in place of so many scans: "two runs in a row". */
    needs?: string;
    /** The first line whole, in place of the usual one: events are counted,
     *  and "9 in 10 were 0" is no way to say a port dropped four times. */
    head?: Segment[];
    /** Nothing happened in all of it: this, and nothing about what it held. */
    silent?: string;
    /** Said after the first line, a line each: what the count is of, or
     *  that the device is away, where that needs saying. */
    notes?: Segment[][];
    /** Said where nothing was judged for long enough to alert, in place of
     *  "it never gave that many together" - for a history whose readings
     *  are there and were frozen. */
    neverJudged?: string;
}

/** A sensor's and a port's own words. */
export function plainWords(kind: string): AdviceWords {
    const w = IF_WORDS[kind];
    return {
        what: w ? `This interface's ${w[0]}` : 'This sensor',
        noHistory: `No readings of ${w ? `this interface's ${w[0]}` : 'this sensor'} are in the raw history kept, so there is nothing to judge a level by.`,
        each: 'readings', top: 'highest',
    };
}

/**
 * The advice in sentences, one line each: where the reading has been, the
 * level beyond which nothing would have alerted, and what the levels asked
 * about would have done.
 */
export function adviceLines(a: Advice, words: AdviceWords = plainWords(a.kind)): Segment[][] {
    const u = a.unit;
    const n = (v: number): string => `${adviceNumber(v)}${u}`;
    const what = words.what;
    const sp = a.spread;
    const span = a.toS - a.fromS;
    const o = a.outcome;
    if (words.silent !== undefined) {
        // Nothing to hold and nothing to replay against; a level asked about
        // is still answered, because the box has a number in it.
        const lines: Segment[][] = [[words.silent]];
        if (span < ADVISOR_THIN_S) lines.push(['That is under two days - too little to choose a level by.']);
        if (o !== null && o.alerts === 0) lines.push([`${levelWords(o, a.kind)}: no alert in that time.`]);
        return lines;
    }
    if (sp === null) return [[words.noHistory]];
    const lines: Segment[][] = [];
    const most = sp.p05 === sp.p95 ? `9 in 10 were ${n(sp.p50)}` : `9 in 10 were between ${adviceNumber(sp.p05)} and ${n(sp.p95)}`;
    const end = a.lowerIsBad ? ['lowest', sp.min, sp.minS] as const : [words.top, sp.max, sp.maxS] as const;
    const head = `${what}, last ${adviceSpan(span)} (${sp.readings.toLocaleString('en-US')} ${words.each}`
        + `${sp.blank > 0 ? `, ${sp.blank.toLocaleString('en-US')} more with none` : ''}): `;
    // A reading that never moved - a port that discarded nothing, a volume
    // that stayed as full - has no highest worth a date, and nothing it
    // "held": every reading was that, and that is the whole of it.
    const flat = sp.min === sp.max;
    lines.push(words.head !== undefined ? words.head
        : flat ? [`${head}every one was ${n(sp.max)}.`] : [`${head}${most}; the ${end[0]} was ${n(end[1])} (`, { t: end[2] }, ').']);
    for (const note of words.notes ?? []) lines.push(note);
    if (span < ADVISOR_THIN_S) {
        lines.push([`That is under two days - too little to choose a level by.`]);
    }
    const scans = words.needs ?? `${a.raiseScans} scans in a row`;
    const beyond = a.lowerIsBad ? 'below' : 'above';
    if (flat) {
        lines.push([`A level ${beyond} that would have stayed silent.`]);
    } else if (a.held === null) {
        lines.push([words.neverJudged
            ?? `An alert needs ${scans} at a level, and it never gave that many ${words.each} together: nothing could have alerted.`]);
    } else if (a.raiseScans <= 1 && words.needs === undefined) {
        lines.push([`One scan at a level is enough to alert here, so only a level ${beyond} ${n(a.held.value)} would have stayed silent.`]);
    } else if (round2(a.held.value) === round2(end[1])) {
        lines.push([`It held there for the ${scans} an alert needs (`, { t: a.held.atS },
            `), so only a level ${beyond} ${n(a.held.value)} would have stayed silent.`]);
    } else {
        lines.push([`An alert needs ${scans} at a level. The ${end[0]} it held that long was ${n(a.held.value)} (`, { t: a.held.atS },
            `): a level ${beyond} that would have stayed silent.`]);
    }
    if (o === null) {
        lines.push(['Type a level to see what it would have done over that time.']);
    } else if (o.alerts === 0) {
        lines.push([`${levelWords(o, a.kind)}: no alert in that time.`]);
    } else {
        const times = o.alerts === 1 ? '1 alert' : `${o.alerts.toLocaleString('en-US')} alerts`;
        const crit = o.crit !== null && o.warn !== null && o.reachedCrit > 0 ? ` (${o.reachedCrit} reaching crit)` : '';
        // How many of them were recent - said only when the history is long
        // enough for "the last 7 days" to be a part of it.
        const recent = span <= 8 * 86400 ? ''
            : o.alerts === 1 ? (o.lastWeek === 1 ? 'in the last 7 days' : 'more than 7 days ago')
                : o.lastWeek === 0 ? 'none in the last 7 days'
                    : o.lastWeek === o.alerts ? 'all in the last 7 days' : `${o.lastWeek} of them in the last 7 days`;
        const week = recent === '' ? '' : `, ${recent}`;
        const open = o.alerts === 1 ? `open ${adviceSpan(o.openS)}` : `open ${adviceSpan(o.openS)} in all, the longest ${adviceSpan(o.longestS)}`;
        // When the last began - unless the only one was already under way
        // where the history starts, when its "raised" is no beginning; and
        // with several, the first of them is said to be such.
        const now = o.openNow ? ' and would be open now' : '';
        const tail: Segment[] = o.fromStart && o.alerts === 1
            ? [`it began before this history does${now}.`]
            : ['the last began ', { t: o.lastRaisedS as number }, `${now}.${o.fromStart ? ' The first began before this history does.' : ''}`];
        if (o.fewest < o.alerts) {
            // The scan timings disagree: the range, said as one, and the
            // rest of the numbers named as the most of it.
            const detail = [
                o.crit !== null && o.warn !== null && o.reachedCrit > 0 ? `${o.reachedCrit} reaching crit` : '',
                recent, open,
            ].filter((x) => x !== '').join('; ');
            lines.push([
                `${levelWords(o, a.kind)}: ${o.fewest === 0 ? 'none' : o.fewest} to ${times} in that time. Some of it lasted only about as long as an alert needs, `
                + `so the count depends on when in each ${adviceSpan(a.scanS)} the scans ran. Counting the most: ${detail}; `,
                ...tail,
            ]);
        } else {
            lines.push([`${levelWords(o, a.kind)}: ${times} in that time${crit}${week}; ${open}; `, ...tail]);
        }
    }
    return lines;
}
