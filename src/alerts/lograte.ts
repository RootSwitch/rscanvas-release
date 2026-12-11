// How much a device logs (SLICE-LOG-RATE-PLAN.md step 3; rulings 2, 3, 4
// and 12 of 2026-11-12): a device whose address sent more log lines in the
// last few minutes than the level its operator set.
//
// WHAT IS COUNTED is every line RECEIVED from the device's address - syslog
// and traps as one number - at the ingest hook, before the queue can shed
// (sql/slice74.sql, src/syslog/logcounts.ts). OPS.alertScanLogRates reads
// the counts; windowLines below turns them into "the last five minutes".
//
// A LEVEL, NOT A SWITCH, AND NO DEFAULT. Only the operator knows what a
// device should be saying: 500 lines in five minutes is a port scan on a
// quiet firewall and an ordinary afternoon on a busy one. So the rule ships
// with no level - nothing raises on any install - and alerts once one is
// set: on a device from its page, or everywhere. ALERT_RULES_JSON's logRate
// is the same default for a fleet that wants one.
//
// Pure, beside linkflap.ts and for its reason: emitted from the scan, not
// from evaluate(), which is held against the parent suite's rules.js and has
// no parent for this. tools/test-lograte.ts holds it.
//
// NOT FROZEN WHILE THE DEVICE IS DOWN - where link flapping is. A flapping
// port's record stops when its device stops answering; a device's log lines
// are their own evidence, and a firewall under attack may be the very device
// whose SNMP has stopped answering. Frozen only when the scan could not read
// the counts at all. Nothing of a muted device raises, as everywhere; a
// maintenance window holds it the way it holds any alert that names a
// device.
//
// ONE ALERT AN ADDRESS. Lines are counted by the address they came from, so
// devices that share one (several behind one NAT address, a mock fleet on
// one box) read the same count and cannot be told apart. Raising for each
// would be one burst mailed once per device. The first of them by name that
// the rule covers carries the alert, by its own level, and says how many
// share the address.
//
// While RSCanvas itself is not receiving - stopped, or its ingest worker
// down - nothing is counted, so a window reads low and an open alert
// clears. That is the plan's decision: the reading is lines received, and
// what was not received was not counted.

import {
    resolveLevelsInfo, buildOverrideIndex,
    type Condition, type Levels, type OverrideIndex, type RulesConfig, type ScanDoc, type Severity,
} from './rules.ts';

export const LOG_RATE_KIND = 'log-rate';

/** The alert's key: a device's, beside pingloss:<name>. */
export function logRateKey(name: string): string {
    return `lograte:${name}`;
}

/** The window in whole minutes, as every reader of it must agree: at least one. */
export function logRateWindow(windowMin: number): number {
    const m = Math.round(Number(windowMin));
    return Number.isFinite(m) && m >= 1 ? m : 1;
}

/** " in the last 5 minutes" - the reading's unit, so "2847" is never a bare number. */
export function logRateUnit(windowMin: number): string {
    const m = logRateWindow(windowMin);
    return m === 1 ? ' in the last minute' : ` in the last ${m} minutes`;
}

/**
 * THE LAST `window` MINUTES, FROM COUNTS KEPT BY THE MINUTE. `whole` is the
 * minute in progress and the window-less-one complete minutes before it;
 * `oldest` is the minute before those, of which only the part still inside
 * the window is wanted - and a minute's count does not say when in the
 * minute its lines came, so that part is taken as its share by time.
 *
 * Why not the whole minutes alone ("this minute so far and the four
 * before"): that covers four minutes just after the minute turns and five
 * just before it, so a device sending steadily AT its level would read 80%
 * of it and then 100% of it every minute - never raising at a level it had
 * reached, or clearing one it still sat at. With the share, a steady sender
 * reads the same number all the way round the clock.
 *
 * For a burst the share is an estimate for the one minute the burst is
 * leaving the window: its lines fall away over that minute rather than at
 * the second each was five minutes old.
 */
export function windowLines(whole: number, oldest: number, secIntoMinute: number): number {
    const w = Number.isFinite(whole) && whole > 0 ? whole : 0;
    const o = Number.isFinite(oldest) && oldest > 0 ? oldest : 0;
    const s = Number.isFinite(secIntoMinute) ? Math.min(60, Math.max(0, secIntoMinute)) : 0;
    return Math.round(w + o * (1 - s / 60));
}

/** A level that is a number of lines: one or more. A level of nothing is not
 *  a level - a device that never logs would sit at it for ever. */
function usable(v: number | null): number | null {
    return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? v : null;
}

/**
 * The rule that governs one device: its levels (null where there is none),
 * which tier said so, and whether that tier is a mute. The ONE path for the
 * scan and the device's page, so the page cannot show a level the scan
 * does not judge by.
 */
export function logRateRule(
    index: OverrideIndex, config: RulesConfig, name: string,
): { levels: Levels | null; source: string; muted: boolean } {
    const info = resolveLevelsInfo(index, config.logRate, null, name, LOG_RATE_KIND);
    if (!info.levels) return info;
    const warn = usable(info.levels.warn), crit = usable(info.levels.crit);
    return { ...info, levels: warn === null && crit === null ? null : { warn, crit } };
}

export function logRateConditions(
    doc: ScanDoc, config: RulesConfig, windowMin: number, idx?: OverrideIndex,
): Condition[] {
    const index = idx ?? buildOverrideIndex(config.overrides);
    const unit = logRateUnit(windowMin);
    const devices = (doc.devices ?? []).filter((d) => d && typeof d.name === 'string' && d.name !== '')
        .sort((a, b) => ((a.name as string) < (b.name as string) ? -1 : (a.name as string) > (b.name as string) ? 1 : 0));
    // How many devices sit at each address, covered by the rule or not: the
    // label says so, because the count is the address's.
    const sharing = new Map<string, number>();
    for (const d of devices) if (d.host) sharing.set(d.host, (sharing.get(d.host) ?? 0) + 1);
    const taken = new Set<string>();
    const out: Condition[] = [];
    for (const d of devices) {
        const name = d.name as string;
        if (d.muted === true) continue;
        const levels = logRateRule(index, config, name).levels;
        if (!levels) continue;             // no level at any scope: the rule is off for this device
        if (d.host) {
            if (taken.has(d.host)) continue;   // its address's alert is already carried
            taken.add(d.host);
        }
        const others = d.host ? (sharing.get(d.host) ?? 1) - 1 : 0;
        const base = {
            key: logRateKey(name), kind: LOG_RATE_KIND, host: name, code: null,
            label: `${name} log rate${others > 0 ? ` (its address, ${d.host}, is shared with ${others} other device${others === 1 ? '' : 's'})` : ''}`,
            unit,
        };
        const n = d.logLines;
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
            out.push({ ...base, severity: null, frozen: true, value: null, threshold: null });
            continue;
        }
        const [severity, threshold]: [Severity | null, number | null] = levels.crit != null && n >= levels.crit
            ? ['crit', levels.crit]
            : levels.warn != null && n >= levels.warn ? ['warn', levels.warn]
                : [null, levels.warn ?? levels.crit];
        out.push({ ...base, severity, frozen: false, value: n, threshold });
    }
    return out;
}
