// Hysteresis: an alert clears when the value has moved MEANINGFULLY back,
// not merely back across the line.
//
// The machine's raiseScans / clearScans debounce TIME - two consecutive
// scans on the right side of the threshold. They do not debounce MAGNITUDE. A
// value oscillating half a degree either side of a threshold crosses cleanly
// for two scans, clears, crosses back for two scans, raises again, and every
// one of those is an email. Measured on a real estate 2026-08-18: one sensor
// at 45.85C against warn 45 - a Temp: Composite - CLEARED FIVE TIMES IN 73
// MINUTES, with its sibling sensor doing the same beside it.
//
// The rule is a BAND below the threshold that the value must fall through
// before a normal reading counts toward clearing:
//
//     raise    at value >= threshold            (unchanged)
//     clear    at value <  threshold - band     (was: value < threshold)
//     between  HELD - neither breaching nor clearing, the incident simply
//              continues; the machine already has this outcome and calls it
//              frozen, so no new state is invented
//
// Per KIND, because the right band is a property of what is being measured
// and not of the alert machine: 2C on a temperature is jitter, 2% on a disk
// is a log rotation. Kinds not listed get zero band and behave exactly as
// before, so this is opt-in per kind and cannot change a rule nobody meant to
// change. One kind's band is a share of its threshold rather than an amount
// (CLEAR_BELOW_PCT says why).
//
// LOWER_IS_BAD kinds (battery, runtime, uptime) breach going DOWN, so their
// band sits ABOVE the threshold: a battery at 49% against warn 50 must climb
// past 50 + band to clear, not merely to 50.
//
// Pure. tools/test-hysteresis.ts holds it, and the mock fleet's SENSOR_MODE=
// flap (43C/47C across warn 45) is the fleet-scale fixture: with a 2C band a
// flapping sensor raises once and holds, without it the same sensor churns.

import { LOWER_IS_BAD, levelSeverity, type Levels } from './rules.ts';

/**
 * The band per kind, in the kind's own unit. Zero (or absent) means no
 * hysteresis - the pre-existing behaviour.
 */
export const CLEAR_BAND: Readonly<Record<string, number>> = {
    temp: 2,        // C - half a degree of sensor jitter is the measured case
    cpu: 5,         // %
    mem: 3,         // %
    disk: 3,        // % - a log rotation, not a trend
    util: 5,        // % - GAUGE SENSORS (alertScanSensors maps 'gauge' here)
    'if-util': 5,   // % - LINK utilization, the kind rules.ts actually emits
                    // for interfaces. For this table's first three months the
                    // 'util' entry above carried a comment claiming to cover
                    // link utilization while the interface kind - the one
                    // most likely to flap at 80% - had no band at all
                    // (2026-09-01 review). The comment was the tell: the two
                    // kinds are different rows in this table because they are
                    // different populations, and each names its own band.
    fan: 200,       // rpm
    battery: 5,     // % - LOWER_IS_BAD: must climb 5 above warn to clear
    // C - change from normal (slice 65): the value is a sensor's rise over
    // its week and the threshold its gate, so it clears a degree under the
    // gate. The replay's one near miss sat at the 8 C floor for a while.
    'temp-change': 1,
    // Drops in the last hour (alerts/linkflap.ts). A port that drops about
    // as often as its level would otherwise clear each time one drop aged
    // out of the hour and raise again at the next - a flapping alert about
    // flapping. Raised at 3 it holds at 2 and clears at 1. Reasoned, not
    // measured: there is no history of this alert yet to measure.
    'if-flap': 1,

    // 'if-errors' and 'if-discards' have NO band, and as of 2026-09-01 that
    // is recorded as UNDECIDED rather than decided: their rates are spiky by
    // nature and a band in /s is a claim about what error-rate jitter looks
    // like that nobody has measured yet. If their alerts churn in practice,
    // the flap report over cleared-alert history is the measurement to bring
    // here first.
};

/**
 * KINDS THAT CLEAR UNDER A SHARE OF THE LINE THEY CROSSED, in percent of
 * it, where every band above is a fixed amount in the kind's own unit.
 *
 * A device's log lines (alerts/lograte.ts) are judged against a level its
 * operator chose anywhere from a handful to tens of thousands, and no one
 * number of lines is jitter at both: fifty lines is nothing against 20,000
 * and the whole level against 40. So the band is a part of the level -
 * raised at 500 it holds down to 400 and clears under it (ruling 12,
 * 2026-11-12). Reasoned, not measured: there is no history of this alert
 * yet to measure.
 *
 * Whole percents, and judged in whole-number arithmetic below, so the edge
 * is exactly where the words say it is. For kinds where HIGH is bad: none
 * of the low-is-bad kinds has one.
 */
export const CLEAR_BELOW_PCT: Readonly<Record<string, number>> = {
    'log-rate': 80,
};

/** Kinds whose reading is a count of events: none of them is always normal. */
const ZERO_CLEARS: ReadonlySet<string> = new Set(['if-flap']);

/**
 * The threshold a normal reading's clear band is judged against: the more
 * LENIENT of the one the incident crossed (stored on the row) and the line
 * that applies now (the normal condition's threshold).
 *
 * THE WEDGE THIS CLOSES (review 2026-09-01 finding 4, alerts-F3). The band
 * was judged against the stored threshold alone, and nothing rewrites it on
 * a normal reading. Loosen the rule mid-incident - an override at 30 deleted
 * so the default 45 applies - and a reading of 32 is normal by today's rule
 * while sitting inside the band of a rule that no longer exists (32 >= 30 -
 * band), so the alert the operator loosened the rule to silence could never
 * clear. Taking the more lenient line changes nothing else: with the rule
 * unchanged the two agree, and a crit incident whose reading has fallen
 * under the warn line keeps the stored crit line as it always did. And no
 * hold can outlive the rule: every held reading sits inside the CURRENT
 * line's band too, which it leaves as it falls.
 */
export function clearBandThreshold(
    kind: string, stored: number | null, current: number | null,
): number | null {
    if (stored === null) return current;
    if (current === null) return stored;
    return LOWER_IS_BAD.has(kind) ? Math.min(stored, current) : Math.max(stored, current);
}

/**
 * Should a NORMAL reading (severity null) on an OPEN alert count toward
 * clearing, or be held inside the band?
 *
 * Only called when the rule engine has already said "normal": the band never
 * suppresses a raise, and never applies to a pending alert (nothing has been
 * sent, so there is nothing to protect from churn).
 */
export function insideClearBand(
    kind: string, value: number | null, threshold: number | null,
): boolean {
    if (value === null || threshold === null) return false;
    // A share of the line, for the kinds that have one: held at or over that
    // share of it - the edge belongs to the band, as below.
    const pct = CLEAR_BELOW_PCT[kind];
    if (pct !== undefined) return value * 100 >= threshold * pct;
    const band = CLEAR_BAND[kind] ?? 0;
    if (band <= 0) return false;
    // A COUNT OF NONE IS NEVER HELD. With a level of 1 - any drop at all,
    // which is what an uplink wants - the band reaches down to zero, and an
    // alert raised by one drop would sit inside it for ever.
    if (ZERO_CLEARS.has(kind) && value <= 0) return false;
    return LOWER_IS_BAD.has(kind)
        ? value <= threshold + band    // has not climbed PAST it - the edge belongs to the band
        : value >= threshold - band;   // has not fallen PAST it - the edge belongs to the band
}

/**
 * WHERE AN OPEN ALERT CLEARS, for a page to say (2026-11-24).
 *
 * The operator's own page: a disk at 89.5% against a level of 90%, "0
 * consecutive normal of 2 needed to clear", for hours. The machine was
 * right - the reading sat inside the band - and the page gave the level and
 * the counter and not the line the reading has to pass, so a held alert
 * read as a stuck one.
 *
 * A normal reading counts toward clearing when it passes TWO tests, and
 * this is both of them in the machine's own order (machine.ts step): it is
 * normal by the level that applies today (levelSeverity), and it is outside
 * the band of the more lenient of the line the incident crossed and that
 * level (clearBandThreshold, insideClearBand). The line is whichever of the
 * two is further from the breach. tools/test-hysteresis.ts holds this
 * against the machine reading by reading, so the page cannot say other
 * than the machine does.
 */
export interface ClearLine {
    /** A reading past this counts toward clearing: under it where high is
     *  bad, over it where low is. */
    at: number;
    side: 'under' | 'over';
    /** Why that is where: 'band' a fixed amount past the line, 'share' a
     *  part of it, 'level' the level a normal reading is judged by now. */
    why: 'band' | 'share' | 'level';
    /** The band in the kind's own unit, where `why` is 'band'. */
    band: number | null;
    /** The share of the line in percent, where `why` is 'share'. */
    pct: number | null;
    /** A count whose band reaches down to none: it clears at none, and at
     *  nothing else (a level of one). `at` is then 0. */
    atZero: boolean;
    /** The reading is normal by today's level and still inside the band:
     *  neither breaching nor counting toward the clear. */
    held: boolean;
}

const tidy = (v: number): number => Math.round(v * 1e4) / 1e4;

export function clearLine(
    kind: string, stored: number | null, levels: Levels, value: number | null,
): ClearLine | null {
    const lineNow = levels.warn ?? levels.crit;
    if (lineNow === null || lineNow === undefined) return null;
    const low = LOWER_IS_BAD.has(kind);
    const line = clearBandThreshold(kind, stored, lineNow) as number;
    const pct = CLEAR_BELOW_PCT[kind];
    const band = CLEAR_BAND[kind] ?? 0;
    // The band's own edge: held from the line to it, the edge included.
    const edge = pct !== undefined ? line * pct / 100
        : band > 0 ? (low ? line + band : line - band)
            : null;
    const byBand = edge !== null && (low ? edge > lineNow : edge < lineNow);
    const at = tidy(byBand ? edge : lineNow);
    const atZero = ZERO_CLEARS.has(kind) && at <= 0;
    return {
        at: atZero ? 0 : at,
        side: low ? 'over' : 'under',
        why: !byBand ? 'level' : pct !== undefined ? 'share' : 'band',
        band: byBand && pct === undefined ? band : null,
        pct: byBand && pct !== undefined ? pct : null,
        atZero,
        held: value !== null && levelSeverity(kind, value, levels)[0] === null
            && insideClearBand(kind, value, line),
    };
}
