// Link flapping (SLICE-LINK-BOUNCE-PLAN.md step 3; ruling 3, 2026-11-11): a
// tracked port whose link dropped too often in the last hour.
//
// WHAT IS COUNTED is every drop the link record knows of (sql/slice71.sql):
// a BOUNCE - the same state at the polls either side, and the agent's
// ifLastChange moved between them - and a CHANGE that left "up", which a
// poll saw. Not a change an admin made, and not a link coming back. A port
// that drops for three seconds between polls and one that goes down for a
// minute at a time are the same fault at two speeds; counting bounces alone
// would never raise for the second. OPS.alertScanLinkDrops holds the
// predicate. Each row is "at least one" - an interface keeps only the time
// of its last change - so the count is a floor, and the words say so.
//
// A LEVEL, NOT A SWITCH, AND NO DEFAULT (the ruling). Like a fan's speed or
// a power reading, only the operator knows what is too many: one drop an
// hour is news on an uplink and nothing on a port a laptop docks on. So the
// rule ships with no level - nothing raises - and alerts once one is set: on
// a port, on every port of a device, or everywhere, from the interface row's
// gear like the other interface rules. ALERT_RULES_JSON's ifRules.flap is
// the same default for a fleet that wants one.
//
// Pure, beside pingloss.ts and for its reason: emitted from the scan, not
// from evaluate(), which is held against the parent suite's rules.js and has
// no parent for this. tools/test-linkflap.ts holds it.
//
// FROZEN, NOT NORMAL, WHEN THERE IS NO EVIDENCE. A device that is down has
// stopped adding to its record, and an hour later its count would read zero
// and clear an alert about a link nobody can see. (A TRANSIENT device's
// absence is declared not to be a fault, so it is quiet instead - rules.ts,
// ruling 4 of 2026-09-01.) The same for a port whose readings are stale, and
// for a scan whose read of the record failed. Nothing of a muted device
// raises, as everywhere.

import {
    resolveLevelsInfo, buildOverrideIndex, ifLabel,
    type Condition, type OverrideIndex, type RulesConfig, type ScanDevice, type ScanDoc, type Severity,
} from './rules.ts';

export const LINK_FLAP_KIND = 'if-flap';

/** The alert's key: an interface aspect, beside if:<code>:down and the rest. */
export function linkFlapKey(code: string): string {
    return `if:${code}:flap`;
}

/** " in the last hour" - the reading's unit, so "3" is never a bare number. */
export function flapUnit(windowMin: number): string {
    const m = Math.max(1, Math.round(windowMin));
    return m === 60 ? ' in the last hour' : m % 60 === 0 ? ` in the last ${m / 60} hours` : ` in the last ${m} min`;
}

export function linkFlapConditions(
    doc: ScanDoc, config: RulesConfig, windowMin: number, idx?: OverrideIndex,
): Condition[] {
    const index = idx ?? buildOverrideIndex(config.overrides);
    const roster = new Map<string, ScanDevice>();
    for (const d of doc.devices ?? []) if (d && d.name) roster.set(d.name, d);
    const unit = flapUnit(windowMin);
    const out: Condition[] = [];
    for (const i of doc.interfaces ?? []) {
        if (!i || !i.code) continue;   // no stable key - nothing to alert on
        const name = (i.device && i.device.name) || String(i.id || '').split(':')[0] || null;
        const d: ScanDevice = (name !== null ? roster.get(name) : undefined) ?? i.device ?? {};
        if (d.muted === true || i.device?.muted === true) continue;
        const levels = resolveLevelsInfo(index, config.ifRules.flap, i.code, name, LINK_FLAP_KIND).levels;
        if (!levels) continue;         // no level at any scope: the rule is off for this port
        const base = {
            key: linkFlapKey(i.code), kind: LINK_FLAP_KIND, host: name, code: i.code,
            label: `${ifLabel(i)} link flapping`, unit,
        };
        if ((d.status ?? i.device?.status) === 'down') {
            out.push({ ...base, severity: null, frozen: d.transient !== true, value: null, threshold: null });
            continue;
        }
        const n = i.linkDrops;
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
