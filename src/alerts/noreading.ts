// A watched sensor with no reading (slice 76, 2026-11-15): its device
// answers, and for an hour this one sensor has given nothing.
//
// THE GAP IT CLOSES. A reading nobody has is not a comfortable number, so a
// sensor with none FREEZES its rules: scan.ts hands the engine a null and
// neither the breach nor the clear counter moves. That is right, and it had
// no other end. The card went blank on a page nobody was looking at, the
// alert the sensor might have raised could not be, and nothing was sent.
// Two domain controllers lost their processor readings to an update this way
// (2026-09-01) and were found by a person; a removed graphics card's fan
// stayed watched with no reading (2026-10-02) and was found by a person. The
// re-pin and Rediscover's two witnesses fixed those two causes. This is the
// class: whatever takes a reading away, somebody is told.
//
// WHAT IS COUNTED is polls, not time: the answered polls in a row on which
// the sensor gave nothing the scan could judge (entities.lv_blank_polls,
// sql/slice76.sql - the collector keeps it, on the write it already makes).
// A poll that failed is not counted, so a device that was switched off
// overnight has not "given no reading for ten hours", and neither has a
// sensor while this service was stopped. The count becomes minutes with the
// device's own poll interval.
//
// THOSE MINUTES ARE A FLOOR. A device is never polled more often than its
// interval, and can be polled less: one whose every poll runs to the poll's
// 60 s deadline, at an interval of 30 s, is polled once a minute - so 120
// polls is two hours on the clock, and the alert that says "60 min" came an
// hour later than its words. Seen drilling exactly that device on the lab
// (two such polls read as one minute). Accepted: such a device is already
// saying so in the collector's log every hour, the error is toward waiting
// longer and never toward a false alarm, and the other way - a clock time
// since the first blank - is the one that counts a night switched off.
//
// AN HOUR, and where that comes from. Production's raw history, 2026-11-01
// to 11-15 (213 watched sensors on 33 devices, a poll every 30 s), read
// before a line of this was written, held 151 stretches with no reading:
//
//   * one dataset, EVERY night at midnight, for 14 to 18 minutes and once
//     26 - a filesystem that is unmounted while it is replicated to;
//   * one laptop's graphics-card load, for up to 19 minutes at a time,
//     while its temperature and power kept reading - the card asleep;
//   * a processor reading on fifteen devices for one to three polls after
//     each restart, before the agent has a figure.
//
// None reached 30 minutes. Sixteen passed 15, so a hold of a quarter hour
// would have mailed that dataset on most nights; an hour raises nothing in
// those two weeks, with the longest at under half of it. And the thing this
// is for does not end by itself: a sensor whose pin died stays blank until
// the next inventory at best, and one that was removed stays blank for good.
// NO_READING_ALERT_MIN moves it for an install where that is wrong.
//
// Pure, beside fanstop.ts and for its reason: emitted from the scan, not
// from evaluate(), which is held against the parent suite's rules.js and has
// no parent for this. tools/test-noreading.ts holds it.

import {
    resolveBool, resolveRuleInfo, buildOverrideIndex, NO_READING_DEFAULT,
    type Condition, type OverrideIndex, type RulesConfig, type ScanDevice, type ScanDoc, type Severity,
} from './rules.ts';

export const NO_READING_KIND = 'no-reading';

export function noReadingKey(code: string): string {
    return `noreading:${code}`;
}

/** Never fewer than this many polls, whatever the minutes work out to: on a
 *  device polled every half hour "an hour" is two polls, and two is a blip. */
export const NO_READING_MIN_POLLS = 3;

/** The hold in polls for a device polled every `pollS` seconds. */
export function holdPolls(holdMin: number, pollS: number): number {
    const want = Math.ceil((Math.max(0, holdMin) * 60) / Math.max(1, pollS));
    return Math.max(NO_READING_MIN_POLLS, want);
}

/** A count of polls as whole minutes of the device answering. */
export function blankMinutes(polls: number, pollS: number): number {
    return Math.round((Math.max(0, polls) * Math.max(1, pollS)) / 60);
}

/** Whether one sensor is watched for this, and what said so. */
export interface NoReadingState {
    on: boolean;
    /**
     *   default       every watched sensor is, unless something says otherwise
     *   this sensor   its own row, either way
     *   this device   its device's row, either way
     *   every device  the fleet's row, or the config, either way
     */
    why: 'default' | 'this sensor' | 'this device' | 'every device';
    severity: Severity | null;
}

/**
 * ONE ANSWER for the scan and the card, so the two cannot disagree. The
 * ordinary resolution - the sensor's own row, then its device's, then the
 * fleet's, then the config - with no sensor left out by its name: a reading
 * that is absent is absent whatever it measures.
 */
export function noReadingState(
    idx: OverrideIndex, config: RulesConfig, code: string, host: string | null,
): NoReadingState {
    const info = resolveRuleInfo(idx, config, NO_READING_KIND, code, host);
    const why: NoReadingState['why'] = info.source === 'override' ? 'this sensor'
        : info.source === 'host override' ? 'this device'
            : info.source === 'default' ? 'default' : 'every device';
    const rule = resolveBool(idx, config.noReading ?? NO_READING_DEFAULT, code, host, NO_READING_KIND);
    return rule === null ? { on: false, why, severity: null } : { on: true, why, severity: rule.severity };
}

/**
 * One condition per watched sensor. The device's state governs it as it
 * governs every sensor rule: a MUTED device emits nothing, a DOWN one
 * freezes it (device-down speaks; a sensor nobody can ask has not stopped
 * answering), and a down device DECLARED TRANSIENT quiets it (ruling 4: its
 * absence is not a fault). A count that could not be read freezes too -
 * "not read" must not clear an alert as "reading again".
 *
 * The reading is minutes of the device answering, against the hold in the
 * same unit; both come from whole polls, so a device polled every five
 * minutes says 60, 65, 70.
 */
export function noReadingConditions(
    doc: ScanDoc, config: RulesConfig, holdMin: number, idx?: OverrideIndex,
): Condition[] {
    const index = idx ?? buildOverrideIndex(config.overrides);
    const devices = new Map<string, ScanDevice>();
    for (const d of doc.devices ?? []) if (d && d.name) devices.set(d.name, d);
    const out: Condition[] = [];
    for (const m of doc.metrics ?? []) {
        if (!m || !m.code) continue;
        const host = m.host ?? null;
        const dev = host === null ? undefined : devices.get(host);
        if (dev?.muted === true) continue;
        const state = noReadingState(index, config, m.code, host);
        if (!state.on || state.severity === null) continue;
        const base = {
            key: noReadingKey(m.code), kind: NO_READING_KIND, host, code: m.code,
            // "not reading", read with what follows it everywhere a label
            // goes: "[RSCanvas] warn: nas /mnt/pool not reading", "... not
            // reading is warn: it has given nothing for 62 min ...", "...
            // not reading returned to normal after 1h 4m". (The first
            // wording, "has no reading", met its own detail on the lab as
            // "has no reading no reading for 60 min".)
            label: `${host} ${m.display ?? m.kind} not reading`, unit: ' min',
        };
        if (dev?.status === 'down') {
            out.push({ ...base, severity: null, frozen: dev.transient !== true, value: null, threshold: null });
            continue;
        }
        const polls = m.blankPolls;
        if (typeof polls !== 'number' || !Number.isFinite(polls) || polls < 0) {
            out.push({ ...base, severity: null, frozen: true, value: null, threshold: null });
            continue;
        }
        if (polls === 0) {
            out.push({ ...base, severity: null, frozen: false, value: 0, threshold: Math.round(holdMin) });
            continue;
        }
        const pollS = m.pollS;
        if (typeof pollS !== 'number' || !Number.isFinite(pollS) || pollS <= 0) {
            out.push({ ...base, severity: null, frozen: true, value: null, threshold: null });
            continue;
        }
        const need = holdPolls(holdMin, pollS);
        out.push({
            ...base,
            severity: polls >= need ? state.severity : null,
            frozen: false,
            value: blankMinutes(polls, pollS),
            threshold: blankMinutes(need, pollS),
        });
    }
    return out;
}
