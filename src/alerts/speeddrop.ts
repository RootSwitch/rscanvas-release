// A tracked port running slower than it was (sql/slice77.sql,
// src/collector/portchange.ts; PATH-TO-BETA2.md item 4). Every speed change
// is on the device's timeline; this is the optional alert, off until an
// override turns it on for a port, a device's ports or every port.
//
// Pure, beside linkflap.ts and changes.ts and for their reason: emitted
// from the scan, not from evaluate(), which is held against the parent
// suite's rules.js and has no parent for this. tools/test-portchange.ts
// holds it.
//
// THE SHAPE IS A STATE'S, not a piece of news (the operator's ruling,
// 2026-11-22: "while slower"). An uplink that renegotiated from 10G to 1G
// is a fault for as long as it lasts, so the alert stands while the port
// is up at less than the speed it fell from, and clears when it is back at
// that speed - the collector clears the stored "was" - or when someone
// says the question is closed:
//   - a speed set by hand on the port. The operator has said what its speed
//     is; the advertised one is no longer what utilization is judged by.
//   - the rule turned off for the port (the condition is then not emitted,
//     and the alert leaves as source-removed).
//   - the port untracked and tracked again (the statements that write
//     `tracked` clear the "was": a port nobody watched has none).
// There is no time limit on purpose. A port moved to slower gear for good
// needs one of those; that is the price of an uplink at a tenth of its
// speed still saying so on the third day.
//
// FROZEN, not normal, while its device is down or the port itself is - the
// link alert speaks for a port that is down, and a port that is not up
// cannot be said to be back at its speed. (Quiet instead for a device
// declared transient and down: ruling 4 of 2026-09-01.) Nothing of a muted
// device raises, as everywhere. A maintenance window holds the message the
// way it holds any alert's, and tells it when the window closes if the
// port is still slow.

import {
    resolveBool, buildOverrideIndex, ifLabel, SPEED_DROP_DEFAULT,
    type Condition, type OverrideIndex, type RulesConfig, type ScanDevice, type ScanDoc,
} from './rules.ts';

export const SPEED_DROP_KIND = 'if-speed';

/** The alert's key: an interface aspect, beside if:<code>:down and the rest. */
export function speedDropKey(code: string): string {
    return `if:${code}:speed`;
}

const mbps = (bps: number): number => Math.round(bps / 1e4) / 100;

export function speedDropConditions(doc: ScanDoc, config: RulesConfig, idx?: OverrideIndex): Condition[] {
    const index = idx ?? buildOverrideIndex(config.overrides);
    const roster = new Map<string, ScanDevice>();
    for (const d of doc.devices ?? []) if (d && d.name) roster.set(d.name, d);
    const out: Condition[] = [];
    for (const i of doc.interfaces ?? []) {
        if (!i || !i.code) continue;   // no stable key - nothing to alert on
        const name = (i.device && i.device.name) || String(i.id || '').split(':')[0] || null;
        const d: ScanDevice = (name !== null ? roster.get(name) : undefined) ?? i.device ?? {};
        if (d.muted === true || i.device?.muted === true) continue;
        const rule = resolveBool(index, config.ifRules.speedDrop ?? SPEED_DROP_DEFAULT, i.code, name, SPEED_DROP_KIND);
        if (!rule) continue;           // off at every scope: no rule for this port
        // The value and the level are megabits a second: what it is at, and
        // what it was.
        const base = {
            key: speedDropKey(i.code), kind: SPEED_DROP_KIND, host: name, code: i.code,
            label: `${ifLabel(i)} speed`, unit: ' Mb/s',
        };
        if ((d.status ?? i.device?.status) === 'down') {
            out.push({ ...base, severity: null, frozen: d.transient !== true, value: null, threshold: null });
            continue;
        }
        const was = typeof i.speedWasBps === 'number' && i.speedWasBps > 0 ? i.speedWasBps : null;
        const now = typeof i.advSpeedBps === 'number' && i.advSpeedBps > 0 ? i.advSpeedBps : null;
        // It never fell, or its speed is set by hand: nothing to say.
        if (was === null || i.speedOverridden === true) {
            out.push({ ...base, severity: null, frozen: false, value: now === null ? null : mbps(now), threshold: null });
            continue;
        }
        // It fell, and is not up now (or its readings are stale, which reads
        // as an unknown state): not evidence that it is back.
        if (i.operStatus !== 'up' || now === null) {
            out.push({ ...base, severity: null, frozen: true, value: null, threshold: mbps(was) });
            continue;
        }
        out.push({
            ...base, severity: now < was ? rule.severity : null, frozen: false,
            value: mbps(now), threshold: mbps(was),
        });
    }
    return out;
}
