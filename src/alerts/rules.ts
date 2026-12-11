// Pure threshold evaluation: (a scan document, config) -> conditions.
//
// PORTED FROM alertcanvas/server/rules.js, 2026-07-27, step 2 of the slice 6
// merge.
//
// THE TRIAGE HAD THIS WRONG and the correction is worth stating, because it
// changes what the merge costs. `SLICE-6-PLAN.md` filed `rules.js` under
// assumptions 2 and 6 - SQL inline, and JSON-file transport - implying a
// rewrite against the store. It has **no `require` at all**: 378 lines of pure
// evaluation, no I/O, no database, no clock. What depended on the JSON feed was
// never this module; it was `scanner.js`, which BUILT the document. So the
// engine is a free move and the adapter is the work, which is the opposite of
// how it was sized.
//
// No I/O, no DB, no clock - everything arrives as an argument, which is what
// makes the whole alerting brain testable against a fixture. Keeping that
// property is the point of porting it unchanged rather than "improving" it into
// something that reads the store itself.
//
// --- what differs from the parent, exhaustively -------------------------------
//
//   1. TYPES ADDED throughout. No behaviour change.
//   2. `levelSeverity` returns a typed tuple rather than a bare array.
//   3. SCOPE: `explain()` and `evaluatePing()` are NOT ported yet, deliberately.
//      `explain` powers the Watching view, which is UI that does not exist here
//      until the frontend lands. `evaluatePing` is PingCanvas integration, and
//      BUILD-PLAN puts ping at slice 9 - porting it now would be code with no
//      caller, which is exactly what this merge is avoiding. Both are pure and
//      port the same way when their consumers arrive.
//
// Nothing else differs. The arithmetic, the branch order, the freeze rules and
// the label construction are the parent's, and `tools/test-rules.ts` proves it
// by running the parent's own JavaScript against this over generated documents.
//
// --- the behaviour worth not losing -------------------------------------------
//
// FROZEN IS THE THIRD STATE, and it is the thing AlertCanvas got right that
// this fork arrived at later and less completely. A condition is `crit`, `warn`,
// `null` (normal), OR `frozen`. Frozen means NO EVIDENCE EITHER WAY, so the
// caller advances neither the breach counter nor the clear counter.
//
// It is used in three distinct places, each deliberate:
//
//   * A value that is null or not finite. Counters settling after a restart are
//     not a reading of "normal".
//   * Every interface and metric belonging to a device that is DOWN. Freezing
//     rather than reporting normal is what stops an interface alarm that
//     predates the outage from clearing itself while the device is unreachable.
//   * An interface whose admin or oper status is unknown.
//
// That is the freeze-rather-than-age-out property: an alarm that was true when
// its input was last good does not silently become "resolved" because the input
// went away. Ageing it out would say "fixed" when the truth is "unknown", which
// is the same class as a health check reading absent data as healthy.

/** Kinds where a LOW value is the problem: battery %, runtime, uptime - and
 *  a service check's certificate days (slice 58). */
export const LOWER_IS_BAD = new Set(['battery', 'runtime', 'uptime', 'svc-cert', 'path-mos', 'path-tput']);

export const METRIC_KINDS = [
    'cpu', 'mem', 'disk', 'temp', 'fan', 'power', 'util',
    'battery', 'runtime', 'outlet', 'uptime', 'meter', 'state',
] as const;

export type Severity = 'crit' | 'warn';

/** One watched thing on one scan. */
export interface Condition {
    key: string;
    /** null means currently normal - the caller needs those to advance clear counters. */
    severity: Severity | null;
    /** No evidence either way: advance NEITHER breach nor clear counters. */
    frozen: boolean;
    kind: string;
    host: string | null;
    code: string | null;
    label: string;
    value: number | null;
    threshold: number | null;
    unit: string;
}

export interface Levels { warn: number | null; crit: number | null }
export interface BoolRule { enabled?: boolean; severity?: Severity }

export interface Override {
    /**
     * code      one entity, by its stable code
     * host-kind every entity of one kind on one device
     * kind      every entity of one kind, everywhere - a DEFAULT expressed as
     *           data. Added 2026-08-19 so "temperature alerts off" is a row an
     *           operator can see and delete, not a code change.
     */
    scope: 'code' | 'host-kind' | 'kind';
    code?: string | null;
    host?: string | null;
    kind: string;
    warn?: number | null;
    crit?: number | null;
    severity?: Severity;
    enabled?: boolean;
}

export interface RulesConfig {
    thresholds: Record<string, Levels | null>;
    ifRules: {
        down: BoolRule;
        errors: Levels | null;
        discards: Levels | null;
        util: Levels | null;
        /** Link flapping (alerts/linkflap.ts): drops in the last hour. Absent
         *  or null means no level - the rule ships off. */
        flap?: Levels | null;
        /** A tracked port up slower than it was (alerts/speeddrop.ts).
         *  Absent means SPEED_DROP_DEFAULT: off. */
        speedDrop?: BoolRule;
        /** Discards alert only where they are at least this share of the
         *  traffic that way (DISCARD_SHARE_KIND below): `warn` is the
         *  percentage, `crit` is not used. Absent, null or 0: no such
         *  condition, and discards are judged on their rate alone. */
        discardShare?: Levels | null;
    };
    deviceDown: BoolRule;
    /** Service checks' yes/no rules (slice 58); their levelled ones live in
     *  thresholds under 'svc-ms' and 'svc-cert'. Absent means both on, crit. */
    services?: { down: BoolRule; content: BoolRule; pathDown?: BoolRule };
    /** Restart alerts (slice 62). Absent means REBOOT_DEFAULT: off. */
    reboot?: BoolRule;
    /** Change from normal (slice 65): one temperature against its own week,
     *  and a room's. Absent means TEMP_CHANGE_DEFAULT / TEMP_ROOM_DEFAULT: on. */
    tempChange?: BoolRule;
    tempRoom?: BoolRule;
    /** A tracked fan reading 0 (2026-10-18). Absent means FAN_STOPPED_DEFAULT: on. */
    fanStopped?: BoolRule;
    /** A device's OS, hardware or boot firmware changed (slice 66). Absent
     *  means DEVICE_CHANGE_DEFAULT: off. */
    deviceChange?: BoolRule;
    /** An outside target losing pings (slice 68). Absent means
     *  PING_LOSS_DEFAULT: off. */
    pingLoss?: BoolRule;
    /** How much a device logs (alerts/lograte.ts): lines received from its
     *  address in the rule's window. Absent or null means no level - the
     *  rule ships off. */
    logRate?: Levels | null;
    /** A watched sensor with no reading while its device answers (slice
     *  76). Absent means NO_READING_DEFAULT: on. */
    noReading?: BoolRule;
    overrides?: Override[];
}

export interface ScanDevice {
    name?: string | null; host?: string | null; status?: string | null;
    /** Quiet 2 (slice 25): the operator declared offline a STATE for this
     *  device, so device-down never raises. Absent means false - older
     *  feeds and the interface-embedded device blocks predate the flag. */
    transient?: boolean | null;
    /** Slice 54: the operator muted this device, so NOTHING of it raises -
     *  device-down, interfaces, sensors. Absent means false. */
    muted?: boolean | null;
    /** Slice 62: seconds since the poll that recorded the last restart; how
     *  long it had been up before; whether a maintenance window covered it
     *  when it was recorded. Absent means no restart on record. */
    rebootAgeS?: number | null;
    rebootUpBeforeS?: number | null;
    rebootPlanned?: boolean | null;
    /** Slice 66: seconds since the poll that recorded the device's last
     *  identity change, what changed in words, and whether a maintenance
     *  window covered it. Absent means no change on record. */
    changeAgeS?: number | null;
    changeText?: string | null;
    changePlanned?: boolean | null;
    /** Slice 68: an outside target's loss over the ping-loss alert's window,
     *  in percent. Absent for every other device. */
    pingLossPct?: number | null;
    /** Lines received from its address in the log-rate rule's window
     *  (alerts/lograte.ts). Null or absent: not read. */
    logLines?: number | null;
}
export interface ScanInterface {
    id?: string | null;
    code?: string | null;
    name?: string | null;
    alias?: string | null;
    device?: ScanDevice | null;
    adminStatus?: string | null;
    operStatus?: string | null;
    speedBps?: number | null;
    inBps?: number | null;
    outBps?: number | null;
    inErrorsPerSec?: number | null;
    outErrorsPerSec?: number | null;
    inDiscardsPerSec?: number | null;
    outDiscardsPerSec?: number | null;
    /** How many times its link dropped in the flapping rule's window, from
     *  the link record (alerts/linkflap.ts). Null or absent: not read. */
    linkDrops?: number | null;
    /** For the speed alert (alerts/speeddrop.ts): the speed as the port
     *  ADVERTISES it (speedBps above is the trusted one, an override first),
     *  whether a speed is set by hand, and the speed it fell from while it
     *  runs slower - null or absent when it has not fallen. */
    advSpeedBps?: number | null;
    speedOverridden?: boolean;
    speedWasBps?: number | null;
}
export interface ScanMetric {
    code?: string | null;
    host?: string | null;
    kind: string;
    value?: number | null;
    unit?: string | null;
    display?: string | null;
    /** Slice 76: answered polls in a row on which this sensor gave no
     *  reading, and its device's poll interval in seconds
     *  (alerts/noreading.ts). blankPolls null or absent: not read. */
    blankPolls?: number | null;
    pollS?: number | null;
}
/**
 * One service check as the scan read it (slice 58). Classified by the
 * caller from the stored outcome code, so this module keeps its property of
 * importing nothing: the engine judges, it does not decode.
 */
export interface ScanService {
    code?: string | null;
    /** The owning device's name. */
    host?: string | null;
    name?: string | null;
    /** Its last run is within three of its own intervals. */
    fresh?: boolean;
    /** No evidence either way: never run, or the prober's own failure. */
    unknown?: boolean;
    /** Why it is not serving, in words, or null when it is. */
    downReason?: string | null;
    /** It answered with something an assertion could judge. */
    answered?: boolean;
    /** It carries an assertion at all. */
    hasAssertion?: boolean;
    /** The assertion failed (or could not read the body); null when not judged. */
    contentFailed?: boolean | null;
    httpStatus?: number | null;
    totalMs?: number | null;
    /** The run before's response time, when it answered (2026-10-07). */
    prevTotalMs?: number | null;
    /** The run before failed too - a down outcome (2026-11-22). Web and TCP
     *  checks only; absent reads as "it did not". */
    prevDown?: boolean;
    /** An https check: its certificate rule exists even on a run that never saw one. */
    tls?: boolean;
    certDays?: number | null;
    /** svc-http, svc-tcp, or path-voice (slice 60), which has rules of its own. */
    kind?: string;
    /** A voice test's last call, both ways; null when it did not run. */
    voice?: { lossTo: number; lossFrom: number; jitterTo: number; jitterFrom: number; mos: number | null } | null;
    /** A throughput test's last calls, Mbps each way; null when they did not run. */
    tput?: { mbpsTo: number; mbpsFrom: number } | null;
}
export interface ScanDoc {
    devices?: ScanDevice[];
    interfaces?: ScanInterface[];
    metrics?: ScanMetric[];
    services?: ScanService[];
}

export interface OverrideIndex { byCode: Map<string, Override>; byHostKind: Map<string, Override>; byKind: Map<string, Override> }

export function buildOverrideIndex(overrides: Override[] | undefined): OverrideIndex {
    const byCode = new Map<string, Override>();
    const byHostKind = new Map<string, Override>();
    const byKind = new Map<string, Override>();
    for (const o of overrides || []) {
        if (o.scope === 'code' && o.code) byCode.set(`${o.code}|${o.kind}`, o);
        else if (o.scope === 'host-kind' && o.host) byHostKind.set(`${o.host}|${o.kind}`, o);
        else if (o.scope === 'kind') byKind.set(o.kind, o);
    }
    return { byCode, byHostKind, byKind };
}

/**
 * The {warn, crit} pair for one leveled target.
 *
 * null levels means nothing to evaluate: muted, disabled, or no rule at all.
 * The three are distinguished for the Watching view, which is why the `Info`
 * form exists separately from the plain one.
 */
export function resolveLevelsInfo(
    idx: OverrideIndex, defaults: Levels | null | undefined,
    code: string | null, host: string | null, kind: string,
): { levels: Levels | null; source: string; muted: boolean } {
    const o = idx.byCode.get(`${code}|${kind}`) || idx.byHostKind.get(`${host}|${kind}`) || idx.byKind.get(kind);
    if (o) {
        const source = o.scope === 'code' ? 'override' : o.scope === 'host-kind' ? 'host override' : 'kind override';
        if (!o.enabled) return { levels: null, source, muted: true };
        if (o.warn == null && o.crit == null) return { levels: null, source, muted: false };
        return { levels: { warn: o.warn ?? null, crit: o.crit ?? null }, source, muted: false };
    }
    if (!defaults || (defaults.warn == null && defaults.crit == null)) {
        return { levels: null, source: 'none', muted: false };
    }
    return { levels: { warn: defaults.warn ?? null, crit: defaults.crit ?? null }, source: 'default', muted: false };
}

function resolveLevels(
    idx: OverrideIndex, defaults: Levels | null | undefined,
    code: string | null, host: string | null, kind: string,
): Levels | null {
    return resolveLevelsInfo(idx, defaults, code, host, kind).levels;
}

/**
 * A FAN'S SPEED IN PERCENT IS NOT A LOAD (2026-10-30, the beta list's N4).
 * nvidia-smi gives a GPU's fan as a percentage, so an agent owner publishes
 * it as `extend util-fan-GPU` - "Util: fan-GPU" - and the util rule judged
 * it as a load: production's GPU server raised util alerts with its fan
 * spun up under an inference run, doing its job, until the operator turned
 * that sensor's rule off by hand (2026-10-27). A fan gauge takes no part in
 * the util rule by default, and a device or kind row for util does not sweep
 * it back in - those speak of loads; only the sensor's OWN row does, which
 * is how one is opted in. The stopped-fan rule is its own and unaffected.
 */
export const FAN_GAUGE_NAME = /(?:^|[\s:_-])fans?(?:$|[\s_\d-])/i;

/** Whether a host metric is a fan's speed in percent, judged by its name. */
export function isFanGauge(kind: string, name: string | null | undefined): boolean {
    return kind === 'util' && FAN_GAUGE_NAME.test(String(name ?? ''));
}

/** The levels a host metric is judged by, and what said so: the ordinary
 *  resolution, except that a fan gauge answers only to its own row. The ONE
 *  path for evaluate() and resolveRuleInfo, so the page cannot say a rule
 *  applies that the scan skips. */
function resolveMetricInfo(
    idx: OverrideIndex, config: RulesConfig, kind: string,
    code: string | null, host: string | null, name: string | null | undefined,
): { levels: Levels | null; source: string; muted: boolean } {
    if (isFanGauge(kind, name)) {
        if (code === null || !idx.byCode.has(`${code}|${kind}`)) return { levels: null, source: 'none', muted: false };
        return resolveLevelsInfo({ byCode: idx.byCode, byHostKind: new Map(), byKind: new Map() }, null, code, host, kind);
    }
    return resolveLevelsInfo(idx, config.thresholds[kind], code, host, kind);
}

function resolveBoolInfo(
    idx: OverrideIndex, defaults: BoolRule | null | undefined,
    code: string | null, host: string | null, kind: string,
): { rule: { severity: Severity } | null; source: string; muted: boolean } {
    const o = idx.byCode.get(`${code}|${kind}`) || idx.byHostKind.get(`${host}|${kind}`) || idx.byKind.get(kind);
    if (o) {
        const source = o.scope === 'code' ? 'override' : o.scope === 'host-kind' ? 'host override' : 'kind override';
        if (!o.enabled) return { rule: null, source, muted: true };
        return {
            rule: { severity: o.severity || (defaults && defaults.severity) || 'crit' },
            source, muted: false,
        };
    }
    if (!defaults || !defaults.enabled) return { rule: null, source: 'none', muted: false };
    return { rule: { severity: defaults.severity || 'crit' }, source: 'default', muted: false };
}

export function resolveBool(
    idx: OverrideIndex, defaults: BoolRule | null | undefined,
    code: string | null, host: string | null, kind: string,
): { severity: Severity } | null {
    return resolveBoolInfo(idx, defaults, code, host, kind).rule;
}

/** The five rules every interface carries, in the engine's words. The first
 *  four are evaluate()'s; if-flap is alerts/linkflap.ts's, resolved here so
 *  the page and the scan read one rule. */
export const IF_RULE_KINDS = ['if-down', 'if-errors', 'if-discards', 'if-util', 'if-flap', 'if-speed'] as const;

/**
 * A PORT UP SLOWER THAN IT WAS ships OFF (2026-11-22, the operator): it is
 * a rule for uplinks, and most ports are not one. A desktop asleep holds
 * its link at a tenth of its speed to listen for a wake packet; a radio's
 * rate moves all day. Every such change is on the timeline; whether one is
 * worth a message is the port's owner's to say - an override, for a port, a
 * device's ports or every port (alerts/speeddrop.ts).
 */
export const SPEED_DROP_DEFAULT: BoolRule = { enabled: false, severity: 'warn' };

/**
 * DISCARDS AS A SHARE OF THE TRAFFIC (2026-11-22, the operator).
 *
 * A level in discards a second cannot be right for every port. On the
 * author's network a firewall port copying at 2.5 Gbit/s dropped 300 packets
 * a second - one in seven hundred - and was a critical alert; a desktop
 * dropping 18 a second of the few hundred it was sent was a warning. Of
 * eleven discard alerts in two months, nine were big transfers losing 0.14%
 * or less, and they were nineteen of the twenty-three messages.
 *
 * So the rate that reaches a level must also be a SHARE of what the port
 * moved that way, each direction against its own traffic. It is a second
 * condition, not a second alert: it can only take alerts away. Its one
 * number lives in the override tiers like a level - this kind, `warn` the
 * percentage - so a port, a device or the fleet can have its own, and 0
 * (or the row suspended) is the rule as it was.
 *
 * THE SHARE IS WORKED OUT FROM BITS. The poll reads no packet counter;
 * every reading has bits a second each way. Packets are taken as bits /
 * (8 x 1,500) - full-size frames - which is the FEWEST packets those bits
 * can be, so the share is the LARGEST it can be: the estimate errs toward
 * alerting, wherever frames are no bigger than that. On a jumbo-frame port
 * it understates, by up to six times at 9,000 bytes; KNOWN-ISSUES says so.
 * Reading real packet counters (two more columns on every poll of every
 * device) is the alternative, ruled out for now by the operator.
 *
 * WHY HALF A PERCENT. Production's own record, fifteen days of every
 * tracked port and the eleven alerts: every reading at 5 a second on a busy
 * port was at or under 0.05% (the worst alert 0.14%), every one on a quiet
 * port at or over 1.2%, and nothing lay between. Half a percent sits in
 * that gap, three times the worst transfer and under half the mildest of
 * the rest.
 */
export const DISCARD_SHARE_KIND = 'if-discard-share';
/** The frame a packet is taken to be when packets are worked out from bits. */
export const DISCARD_FRAME_BYTES = 1500;

/** One direction's discards as a percentage of what it moved: discards over
 *  discards plus the packets its bits make at full size. No traffic known,
 *  or none: every packet was a discard. */
export function discardShare(dps: number, bps: number | null | undefined): number {
    if (!(dps > 0)) return 0;
    const pps = typeof bps === 'number' && Number.isFinite(bps) && bps > 0 ? bps / (8 * DISCARD_FRAME_BYTES) : 0;
    return (100 * dps) / (pps + dps);
}

/**
 * What the discards rule judges, from one reading: `worst` is the larger of
 * the two directions, as the rule always took it; `judged` is the larger of
 * the directions whose discards are at least `gatePct` percent of that
 * direction's traffic, 0 when neither is. Null is no reading - counters
 * settling, or a non-number - and the rule freezes on it, as it did.
 * A gate of 0 (or less, or a non-number) judges every direction: the rule
 * before there was a share. Once, for the scan and the threshold advisor.
 */
export function discardsJudged(
    inDps: number | null | undefined, outDps: number | null | undefined,
    inBps: number | null | undefined, outBps: number | null | undefined, gatePct: number,
): { judged: number; worst: number } | null {
    const worst = Math.max(inDps ?? -1, outDps ?? -1);
    if (!Number.isFinite(worst) || worst < 0) return null;
    const gate = Number.isFinite(gatePct) && gatePct > 0 ? gatePct : 0;
    let judged = 0;
    for (const [d, b] of [[inDps, inBps], [outDps, outBps]] as const) {
        if (typeof d !== 'number' || !(d > 0)) continue;
        if (gate === 0 || discardShare(d, b) >= gate) judged = Math.max(judged, d);
    }
    return { judged, worst };
}

/** The yes/no rules: no levels, so an override is on or off and nothing else.
 *  An ENABLED override of one is how a port alerts under a device-wide mute
 *  (manual link-down, 2026-10-02) - resolveBoolInfo already honoured it. */
export const BOOL_RULE_KINDS: ReadonlySet<string> = new Set(['if-down', 'device-down', 'svc-down', 'svc-content', 'path-down', 'reboot',
    'temp-change', 'temp-room', 'fan-stopped', 'device-change', 'ping-loss', 'no-reading', 'if-speed']);

/** The four rules a service check carries (slice 58): two yes/no, two levelled. */
export const SERVICE_RULE_KINDS = ['svc-down', 'svc-content', 'svc-ms', 'svc-cert'] as const;

/** The four a voice test carries (slice 60): no answer, and three readings. */
export const PATH_RULE_KINDS = ['path-down', 'path-loss', 'path-jitter', 'path-mos'] as const;

/** The two a throughput test carries (slice 61): no answer, and the rate. */
export const THROUGHPUT_RULE_KINDS = ['path-down', 'path-tput'] as const;

const SERVICE_BOOL_DEFAULT: BoolRule = { enabled: true, severity: 'crit' };
/** WARN, not crit: a responder that does not answer costs a MEASUREMENT, not a
 *  service - and the box it runs on has its own device-down alert, crit,
 *  if it is gone. */
const PATH_DOWN_DEFAULT: BoolRule = { enabled: true, severity: 'warn' };

/**
 * RESTART ALERTS (slice 62) ship OFF, as temperature does and for the same
 * kind of reason: whether a restart is news depends on the device. A
 * server's unplanned restart is; a Wi-Fi controller rebooted nightly by its
 * own schedule is not, and on by default would mail every one of those to
 * an operator who never asked. On for one device, or every device, is an
 * override row like any other - set from the device page. WARN: a restart
 * is over by the time anyone reads about it; whatever it broke has its own
 * alert.
 */
export const REBOOT_DEFAULT: BoolRule = { enabled: false, severity: 'warn' };

/**
 * CHANGE FROM NORMAL (slice 65) ships ON, where temperature thresholds ship
 * off, and the difference is the reason it exists: no fixed number fits
 * every device, and a sensor's own last week does. ON for the sensors whose
 * names say they follow the room - src/alerts/tempchange.ts decides which -
 * and the replay over production's history raised nothing in eight days.
 * WARN: a room or a card warming is a thing to look at, not yet an outage.
 */
export const TEMP_CHANGE_DEFAULT: BoolRule = { enabled: true, severity: 'warn' };
export const TEMP_ROOM_DEFAULT: BoolRule = { enabled: true, severity: 'warn' };

/**
 * A STOPPED FAN (2026-10-18) ships ON: a tracked fan was spinning when it
 * was discovered, so one reading 0 has stopped, and no level has to be
 * chosen first. The fans built to stop - a graphics card's, parked while it
 * is idle - are left out by name (src/alerts/fanstop.ts). WARN: a stopped
 * fan is a part to replace, not yet an outage; the heat it causes has its
 * own alert in change from normal.
 */
export const FAN_STOPPED_DEFAULT: BoolRule = { enabled: true, severity: 'warn' };

/**
 * A CHANGE TO WHAT A DEVICE IS (slice 66) ships OFF, as restarts do and for
 * the same reason: a Linux kernel moves with most updates, so on for every
 * device would mail each one. (A Windows box's monthly update does NOT show:
 * its agent names the build, 20348, not the update revision - a server's
 * update of 2026-10-19 recorded nothing. A feature update, a new build,
 * does.) Every change is on the device's timeline either way; the alert is
 * for the devices where an unannounced upgrade or a swapped part is news.
 * WARN, held CHANGE_HOLD_S and cleared without an email - like a restart, it
 * is over when it is read.
 */
export const DEVICE_CHANGE_DEFAULT: BoolRule = { enabled: false, severity: 'warn' };
export const CHANGE_HOLD_S = 30 * 60;

/**
 * PING LOSS ON AN OUTSIDE TARGET (slice 68) ships OFF, by the operator's
 * ruling: a download that costs the internet path 15% of its pings is
 * information, and only the operator knows whether it is worth an email.
 * The loss is on the roster, the device page and the timeline either way,
 * and a path that answers nothing is device-down's alert, crit, on. WARN
 * when on (src/alerts/pingloss.ts).
 */
export const PING_LOSS_DEFAULT: BoolRule = { enabled: false, severity: 'warn' };

/**
 * A WATCHED SENSOR WITH NO READING (slice 76) ships ON, because what it
 * tells of is otherwise told by nothing: a sensor that gives no reading
 * freezes its own rules, so the alert it might have raised cannot be, and
 * the card goes blank on a page nobody is looking at. Off by default would
 * leave that as it was. It waits CONFIG.noReadingAlertMin of the device
 * answering first - an hour - which is longer than every stretch that ended
 * by itself in two weeks of the author's network (src/alerts/noreading.ts
 * has them). WARN: nothing is known to be wrong with the device, only that
 * one of its readings is no longer being had.
 */
export const NO_READING_DEFAULT: BoolRule = { enabled: true, severity: 'warn' };

/** How long a restart alert stays raised: long enough for a wall and the
 *  Alerts page to show it between glances, then it clears without an email
 *  (OPS.settleRestartClears) - nothing recovered, time passed. */
export const REBOOT_HOLD_S = 30 * 60;

/** "23d 4h", "5h 12m", "14m" - how long a device had been up. */
function upFor(s: number): string {
    const t = Math.max(0, Math.round(s));
    if (t < 3600) return `${Math.floor(t / 60)}m`;
    if (t < 86400) return `${Math.floor(t / 3600)}h ${Math.floor((t % 3600) / 60)}m`;
    return `${Math.floor(t / 86400)}d ${Math.floor((t % 86400) / 3600)}h`;
}

/** What governs one target today: which tier, whether it is muted, and the
 *  levels when the kind has levels. */
export interface RuleInfo { source: string; muted: boolean; levels: Levels | null }

/**
 * THE RULE THAT GOVERNS ONE TARGET, for any kind evaluate() judges. The device
 * page and the alert detail both show provenance, and each used to pick its
 * own defaults: the alert detail skipped if-down entirely (a bool rule), so a
 * muted link alert never said MUTED, and the device page never resolved
 * interface rules at all. One function picks the same defaults evaluate()
 * picks for each kind and runs the same resolver, so neither surface can
 * disagree with the engine.
 *
 * A kind evaluate() ignores answers source 'none' even when an override row
 * names it: the engine skips such kinds, so calling the row live would be
 * the page promising something the scan never does.
 */
export function resolveRuleInfo(
    idx: OverrideIndex, config: RulesConfig, kind: string, code: string | null, host: string | null,
    /** The sensor's name, for host metrics: a fan gauge is judged by it (isFanGauge). */
    name?: string | null,
): RuleInfo {
    if (kind === 'if-down' || kind === 'device-down') {
        const b = resolveBoolInfo(idx, kind === 'if-down' ? config.ifRules.down : config.deviceDown, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    // A port up slower than it was (alerts/speeddrop.ts): yes or no, off
    // until an override turns it on.
    if (kind === 'if-speed') {
        const b = resolveBoolInfo(idx, config.ifRules.speedDrop ?? SPEED_DROP_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'svc-down' || kind === 'svc-content') {
        const d = kind === 'svc-down' ? config.services?.down : config.services?.content;
        const b = resolveBoolInfo(idx, d ?? SERVICE_BOOL_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'path-down') {
        const b = resolveBoolInfo(idx, config.services?.pathDown ?? PATH_DOWN_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'reboot') {
        const b = resolveBoolInfo(idx, config.reboot ?? REBOOT_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'temp-change' || kind === 'temp-room') {
        const d = kind === 'temp-change' ? config.tempChange ?? TEMP_CHANGE_DEFAULT : config.tempRoom ?? TEMP_ROOM_DEFAULT;
        const b = resolveBoolInfo(idx, d, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'fan-stopped') {
        const b = resolveBoolInfo(idx, config.fanStopped ?? FAN_STOPPED_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'device-change') {
        const b = resolveBoolInfo(idx, config.deviceChange ?? DEVICE_CHANGE_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'ping-loss') {
        const b = resolveBoolInfo(idx, config.pingLoss ?? PING_LOSS_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    if (kind === 'no-reading') {
        const b = resolveBoolInfo(idx, config.noReading ?? NO_READING_DEFAULT, code, host, kind);
        return { source: b.source, muted: b.muted, levels: null };
    }
    // How much a device logs (alerts/lograte.ts): a level like flapping's,
    // with none shipped - resolved here so the page and the scan read one rule.
    if (kind === 'log-rate') {
        const info = resolveLevelsInfo(idx, config.logRate, code, host, kind);
        return { source: info.source, muted: info.muted, levels: info.levels };
    }
    if (kind === 'svc-ms' || kind === 'svc-cert' || kind === 'path-loss' || kind === 'path-jitter' || kind === 'path-mos'
        || kind === 'path-tput') {
        const info = resolveLevelsInfo(idx, config.thresholds[kind], code, host, kind);
        return { source: info.source, muted: info.muted, levels: info.levels };
    }
    if ((METRIC_KINDS as readonly string[]).includes(kind)) {
        const info = resolveMetricInfo(idx, config, kind, code, host, name);
        return { source: info.source, muted: info.muted, levels: info.levels };
    }
    const defaults = kind === 'if-errors' ? config.ifRules.errors
        : kind === 'if-discards' ? config.ifRules.discards
            : kind === 'if-util' ? config.ifRules.util
                : kind === 'if-flap' ? config.ifRules.flap
                    // Not an alert of its own: the share the discards rule
                    // also asks for, resolved through the same tiers.
                    : kind === DISCARD_SHARE_KIND ? config.ifRules.discardShare
                        : undefined;
    const known = kind === 'if-errors' || kind === 'if-discards' || kind === 'if-util' || kind === 'if-flap'
        || kind === DISCARD_SHARE_KIND;
    if (!known) return { source: 'none', muted: false, levels: null };
    const info = resolveLevelsInfo(idx, defaults, code, host, kind);
    return { source: info.source, muted: info.muted, levels: info.levels };
}

/** Which level a reading has reached, and the line it is judged against.
 *  Exported for the threshold advisor (alerts/advisor.ts), which replays
 *  stored readings through it so its counts are this function's. */
export function levelSeverity(
    kind: string, value: number, levels: Levels,
): [Severity | null, number | null] {
    if (LOWER_IS_BAD.has(kind)) {
        if (levels.crit != null && value <= levels.crit) return ['crit', levels.crit];
        if (levels.warn != null && value <= levels.warn) return ['warn', levels.warn];
        return [null, levels.warn ?? levels.crit];
    }
    if (levels.crit != null && value >= levels.crit) return ['crit', levels.crit];
    if (levels.warn != null && value >= levels.warn) return ['warn', levels.warn];
    return [null, levels.warn ?? levels.crit];
}

export const round2 = (v: number): number => Math.round(v * 100) / 100;

/** "UPS1-Load 5%" -> "UPS1-Load", falling back to the kind. */
/**
 * The sensor's WHOLE name (2026-10-30). The parent's display string carried a
 * reading on its end ("GPU 287 W"), and this cut it at the first space before
 * a digit, dash or dot; here `display` is the entity's name alone, so the cut
 * only ever ate the name. A C9300's two supplies and three fans all alerted
 * as "Switch" ("Switch 1 - Power Supply B"), and a MikroTik switch's fans
 * would have as "Fan", its NVMe sensors as "Sensor" - the number is what
 * tells them apart. Found by the Cisco supply and fan drill on the lab box.
 */
function metricName(m: ScanMetric): string {
    const name = String(m.display ?? '').replace(/\s+/g, ' ').trim();
    return name !== '' ? name : m.kind;
}

/**
 * "<host> <name>", plus the rule kind when the name does not already say it.
 *
 * "compute-01 GPU (util)" tells you WHICH threshold bucket fired, where a bare
 * "compute-01 GPU" reads as noise. Skipped when redundant: CPU/cpu, Batt/battery.
 */
function metricLabel(m: ScanMetric): string {
    const name = metricName(m);
    const n = name.toLowerCase();
    const k = String(m.kind).toLowerCase();
    const redundant = n.startsWith(k) || k.startsWith(n);
    return `${m.host} ${name}${redundant ? '' : ` (${m.kind})`}`;
}

export function ifLabel(i: ScanInterface): string {
    const dev = (i.device && i.device.name) || String(i.id || '').split(':')[0];
    return `${dev} ${i.name}${i.alias ? ` (${i.alias})` : ''}`;
}

export function evaluate(doc: ScanDoc, config: RulesConfig): Condition[] {
    const idx = buildOverrideIndex(config.overrides);
    const out: Condition[] = [];

    // --- device down (deduped per host; suppresses that device's other rules) --
    //
    // Preferred source is the feed's devices[] roster, which lists every device
    // with ANY tracked value - so a sensor-only VM or a UPS gets up/down alarms
    // too. Older feeds have no roster, and the interface entries' embedded
    // device blocks fill in, covering only devices that export an interface.
    const downDevices = new Set<string>();
    const transientDown = new Set<string>();
    const seenDevices = new Set<string>();
    // A MUTED DEVICE EMITS NO CONDITION OF ANY KIND (slice 54). Not a frozen
    // one, not a quiet one: absent, exactly as a muted interface's rule is
    // absent, so its open alerts go missing and retire as source-removed and
    // nothing new can raise. Collected before any rule runs because the
    // interface loop's embedded device blocks would otherwise reach
    // deviceRule for a device the roster feed has already said is muted.
    const mutedDevices = new Set<string>();
    for (const d of doc.devices || []) if (d && d.name && d.muted === true) mutedDevices.add(d.name);
    for (const i of doc.interfaces || []) {
        if (i && i.device && i.device.name && i.device.muted === true) mutedDevices.add(i.device.name);
    }
    const deviceRule = (name?: string | null, host?: string | null, status?: string | null,
        transient?: boolean | null): void => {
        if (!name || seenDevices.has(name)) return;
        seenDevices.add(name);
        if (mutedDevices.has(name)) return;
        const rule = resolveBool(idx, config.deviceDown, null, name, 'device-down');
        if (!rule) return;   // muted: no alarm, and its metrics evaluate normally
        const isDown = status === 'down';
        // An earlier version of this comment ruled that a transient device
        // going away "still freezes its interface and metric rules below,
        // because no evidence either way is true regardless of WHY the
        // device is not answering". That ruling was REVERSED 2026-09-01
        // (DECISIONS-2026-09-01 ruling 4), from the operator's own fleet:
        // six devices marked transient, four still carrying if-down crits,
        // one open since 08-28. The declaration's meaning - quiet 2's own
        // words below - is that this device's absence "is not a fault", and
        // that claim extends to everything the absent device would
        // otherwise be testifying about. So a transient device that is DOWN
        // quiets its interfaces and metrics the same way it quiets its own
        // device-down: severity null, not frozen, and open alerts clear
        // through the ordinary counters. A NIC that drops while the device
        // is PRESENT still alerts - that half is information, and it is the
        // half the ruling deliberately kept.
        if (isDown) downDevices.add(name);
        if (isDown && transient === true) transientDown.add(name);
        // Quiet 2 (slice 25): for a declared-transient device, down emits
        // severity null - the watchdog's healthy pattern - so an alert that
        // was open when the operator flipped the flag clears through the
        // ordinary counters. Not frozen, not absent: null severity is an
        // active claim of "this is not a fault", which is exactly what the
        // declaration means.
        out.push({
            key: `device:${name}`,
            severity: isDown && transient !== true ? rule.severity : null, frozen: false,
            kind: 'device-down', host: name, code: null,
            label: `${name} (${host || '?'}) device`,
            value: null, threshold: null, unit: '',
        });
    };
    if (Array.isArray(doc.devices)) {
        for (const d of doc.devices || []) deviceRule(d && d.name, d && d.host, d && d.status, d && d.transient);
    }
    for (const i of doc.interfaces || []) {
        const d = i.device || {};
        deviceRule(d.name || String(i.id || '').split(':')[0], d.host, d.status, d.transient);
    }

    // --- restarts (slice 62) ---
    //
    // From the roster only: the interface-embedded device blocks carry no
    // restart. One condition per device the rule covers, raised while the
    // last restart is younger than REBOOT_HOLD_S and severity null after,
    // so an open one clears through the ordinary counters - the same shape
    // as device-down. Not for a muted device (nothing of it raises), not
    // for a TRANSIENT one (a laptop's restarts are its declared life, as the
    // flap report says of its docking), and not for a restart recorded
    // inside a maintenance window - decided when it was recorded, which
    // sql/slice62.sql explains. The label carries how long it had been up,
    // fixed for the restart, so it does not change under an open alert.
    for (const d of doc.devices || []) {
        if (!d || !d.name || mutedDevices.has(d.name) || d.transient === true) continue;
        const rule = resolveBool(idx, config.reboot ?? REBOOT_DEFAULT, null, d.name, 'reboot');
        if (!rule) continue;
        const age = d.rebootAgeS;
        const recent = typeof age === 'number' && Number.isFinite(age) && age >= 0 && age < REBOOT_HOLD_S;
        const up = d.rebootUpBeforeS;
        out.push({
            key: `reboot:${d.name}`,
            severity: recent && d.rebootPlanned !== true ? rule.severity : null, frozen: false,
            kind: 'reboot', host: d.name, code: null,
            label: `${d.name} (${d.host || '?'}) restarted`
                + (typeof up === 'number' && Number.isFinite(up) ? ` after ${upFor(up)} up` : ''),
            value: null, threshold: null, unit: '',
        });
    }

    // --- interfaces ---
    for (const i of doc.interfaces || []) {
        if (!i || !i.code) continue;   // no stable key - nothing to alert on
        const dev = (i.device && i.device.name) || String(i.id || '').split(':')[0];
        if (mutedDevices.has(dev)) continue;
        const label = ifLabel(i);

        // A down device already alerted above. Do not pile on per-interface
        // alerts whose real cause is the device - FREEZE instead of reporting
        // normal, so an interface alert that predates the device outage does
        // not clear while the device is unreachable.
        //
        // Unless the device is DECLARED TRANSIENT (ruling 4): its absence is
        // expected behaviour, so its interfaces are quieted rather than
        // frozen - the same severity-null claim quiet 2 makes for the device
        // itself - and an if-down raised while a roaming laptop's NIC was
        // present clears when the laptop leaves instead of paging across a
        // week of declared-expected absence.
        if (downDevices.has(dev)) {
            const quiet = transientDown.has(dev);
            for (const aspect of ['down', 'errors', 'discards', 'util']) {
                out.push({
                    key: `if:${i.code}:${aspect}`, severity: null, frozen: !quiet,
                    kind: `if-${aspect}`, host: dev, code: i.code, label: `${label} ${aspect}`,
                    value: null, threshold: null, unit: '',
                });
            }
            continue;
        }

        const downRule = resolveBool(idx, config.ifRules.down, i.code, dev, 'if-down');
        if (downRule) {
            const known = i.operStatus !== 'unknown' && i.adminStatus !== 'unknown';
            const isDown = i.adminStatus === 'up' && i.operStatus !== 'up';
            out.push({
                key: `if:${i.code}:down`, severity: known && isDown ? downRule.severity : null,
                frozen: !known,
                kind: 'if-down', host: dev, code: i.code, label: `${label} link`,
                value: null, threshold: null, unit: '',
            });
        }

        // DISCARDS ARE JUDGED AGAINST THE TRAFFIC (DISCARD_SHARE_KIND): the
        // rate that reaches a level must also be a share of what the port
        // moved that way. What the alert SHOWS is the rate that counted -
        // or, when none did, the plain worst, so an alert on its way out
        // still says what the port is doing.
        const gate = resolveLevels(idx, config.ifRules.discardShare, i.code, dev, DISCARD_SHARE_KIND);
        const dj = discardsJudged(i.inDiscardsPerSec, i.outDiscardsPerSec, i.inBps, i.outBps, gate?.warn ?? 0);
        const errWorst = Math.max(i.inErrorsPerSec ?? -1, i.outErrorsPerSec ?? -1);
        // [aspect, kind, the rate judged, the rate shown, unit]
        const rates: Array<[string, string, number, number, string]> = [
            ['errors', 'if-errors', errWorst, errWorst, 'pps'],
            ['discards', 'if-discards', dj === null ? NaN : dj.judged,
                dj === null ? NaN : dj.judged > 0 ? dj.judged : dj.worst, 'pps'],
        ];
        for (const [aspect, kind, judged, shown, unit] of rates) {
            const levels = resolveLevels(
                idx, config.ifRules[aspect as 'errors' | 'discards'], i.code, dev, kind);
            if (!levels) continue;
            // Null rates (counters settling) AND garbage non-numbers both
            // freeze - neither is evidence of normal.
            const frozen = !Number.isFinite(judged) || judged < 0;
            const [sev, thr] = frozen ? [null, null] : levelSeverity(kind, judged, levels);
            out.push({
                key: `if:${i.code}:${aspect}`, severity: sev, frozen,
                kind, host: dev, code: i.code, label: `${label} ${aspect}`,
                value: frozen ? null : round2(shown), threshold: thr, unit,
            });
        }

        const utilLevels = resolveLevels(idx, config.ifRules.util, i.code, dev, 'if-util');
        if (utilLevels && (i.speedBps ?? 0) > 0) {
            const worstBps = Math.max(i.inBps ?? -1, i.outBps ?? -1);
            const frozen = !Number.isFinite(worstBps) || worstBps < 0;
            const pct = frozen ? null : (worstBps * 100) / (i.speedBps as number);
            const [sev, thr] = frozen ? [null, null] : levelSeverity('if-util', pct as number, utilLevels);
            out.push({
                key: `if:${i.code}:util`, severity: sev, frozen,
                kind: 'if-util', host: dev, code: i.code, label: `${label} utilization`,
                value: frozen ? null : round2(pct as number), threshold: thr, unit: '%',
            });
        }
    }

    // --- host metrics ---
    for (const m of doc.metrics || []) {
        if (!m || !m.code) continue;                        // no stable key
        if (!(METRIC_KINDS as readonly string[]).includes(m.kind)) continue;  // future kinds: ignore until configured
        if (mutedDevices.has(m.host ?? '')) continue;
        const levels = resolveMetricInfo(idx, config, m.kind, m.code, m.host ?? null, m.display).levels;
        if (!levels) continue;
        if (downDevices.has(m.host ?? '')) {
            // Transient-down quiets metrics too, UNIFORMLY with interfaces
            // (ruling 4): two different absence behaviours on one
            // declared-transient device would be a rule enforced in one
            // place and not another. A CPU alert raised while the laptop
            // was present clears on departure - the incident survives in
            // Recently Cleared and re-raises on return if still true.
            // Non-transient devices keep freeze-on-down exactly as before:
            // a dead switch must never auto-clear its alerts.
            out.push({
                key: `metric:${m.code}`, severity: null,
                frozen: !transientDown.has(m.host ?? ''),
                kind: m.kind, host: m.host ?? null, code: m.code,
                label: metricLabel(m),
                value: null, threshold: null, unit: m.unit || '',
            });
            continue;
        }
        const frozen = typeof m.value !== 'number' || !Number.isFinite(m.value);
        const [sev, thr] = frozen ? [null, null] : levelSeverity(m.kind, m.value as number, levels);
        out.push({
            key: `metric:${m.code}`, severity: sev, frozen,
            kind: m.kind, host: m.host ?? null, code: m.code,
            label: metricLabel(m),
            value: frozen ? null : round2(m.value as number), threshold: thr, unit: m.unit || '',
        });
    }

    // --- service checks (slice 58) ---
    //
    // Four rules per check, each its own key so each can be muted on its own:
    // down (not serving), content (answering, wrong content - never "down",
    // the operator's ruling), response time, certificate days. The device's
    // own state governs them as it governs a sensor: muted emits nothing,
    // down FREEZES (the device's alert already says it, and an outside
    // service hung off an edge router must not page twenty times when the
    // router goes), transient-down quiets. A check with no recent run, or
    // whose prober failed, freezes too - no evidence is not "up".
    for (const s of doc.services || []) {
        if (!s || !s.code) continue;
        const host = s.host ?? null;
        if (mutedDevices.has(host ?? '')) continue;
        const code = s.code;
        const name = `${host} ${s.name ?? code}`;
        const noData = s.fresh !== true || s.unknown === true;

        // --- a throughput test (slice 61): no answer, and the rate ---
        // The rate rule has NO default: only the operator knows what a link
        // should carry, so it exists once they say (an override), and judges
        // the SLOWER direction, naming it.
        if (s.kind === 'path-tput') {
            const downR = resolveBool(idx, config.services?.pathDown ?? PATH_DOWN_DEFAULT, code, host, 'path-down');
            const rateLv = resolveLevels(idx, config.thresholds['path-tput'], code, host, 'path-tput');
            const frozenAll = downDevices.has(host ?? '') || noData;
            const quiet = !noData && transientDown.has(host ?? '');
            if (downR) {
                const reason = frozenAll ? null : s.downReason ?? null;
                out.push({
                    key: `svc:${code}:down`, severity: reason !== null ? downR.severity : null, frozen: frozenAll && !quiet,
                    kind: 'path-down', host, code, label: reason !== null ? `${name}: ${reason}` : name,
                    value: null, threshold: null, unit: '',
                });
            }
            if (rateLv) {
                const t = s.tput ?? null;
                if (frozenAll || t === null) {
                    out.push({ key: `svc:${code}:tput`, severity: null, frozen: !(frozenAll && quiet), kind: 'path-tput', host, code, label: `${name} bandwidth`, value: null, threshold: null, unit: 'Mbps' });
                } else {
                    const [v, dir] = t.mbpsFrom < t.mbpsTo ? [t.mbpsFrom, 'from the site'] : [t.mbpsTo, 'toward the site'];
                    const [sev, thr] = levelSeverity('path-tput', v, rateLv);
                    out.push({
                        key: `svc:${code}:tput`, severity: sev, frozen: false, kind: 'path-tput', host, code,
                        label: `${name} bandwidth ${dir}`, value: round2(v), threshold: thr, unit: 'Mb/s',
                    });
                }
            }
            continue;
        }

        // --- a voice test (slice 60): no answer, loss, jitter, MOS ---
        // Loss and jitter are judged on the WORSE direction and the label
        // says which, since "4% lost" is half an answer to "where".
        if (s.kind === 'path-voice') {
            const downR = resolveBool(idx, config.services?.pathDown ?? PATH_DOWN_DEFAULT, code, host, 'path-down');
            const lossLv = resolveLevels(idx, config.thresholds['path-loss'], code, host, 'path-loss');
            const jitLv = resolveLevels(idx, config.thresholds['path-jitter'], code, host, 'path-jitter');
            const mosLv = resolveLevels(idx, config.thresholds['path-mos'], code, host, 'path-mos');
            const v = s.voice ?? null;
            const worse = (to: number, from: number): [number, string] => (from > to ? [from, 'from the site'] : [to, 'toward the site']);
            const rules: Array<[string, string, string, Levels | null, [number, string] | null]> = [];
            if (lossLv) rules.push([`svc:${code}:loss`, 'path-loss', '%', lossLv, v ? worse(v.lossTo, v.lossFrom) : null]);
            if (jitLv) rules.push([`svc:${code}:jitter`, 'path-jitter', 'ms', jitLv, v ? worse(v.jitterTo, v.jitterFrom) : null]);
            if (mosLv) rules.push([`svc:${code}:mos`, 'path-mos', '', mosLv, v && v.mos !== null ? [v.mos, 'worse direction'] : null]);
            const word: Record<string, string> = { 'path-loss': 'loss', 'path-jitter': 'jitter', 'path-mos': 'MOS' };
            if (downDevices.has(host ?? '') || noData) {
                const quiet = !noData && transientDown.has(host ?? '');
                if (downR) out.push({ key: `svc:${code}:down`, severity: null, frozen: !quiet, kind: 'path-down', host, code, label: name, value: null, threshold: null, unit: '' });
                for (const [key, kind, unit] of rules) {
                    out.push({ key, severity: null, frozen: !quiet, kind, host, code, label: `${name} ${word[kind]}`, value: null, threshold: null, unit });
                }
                continue;
            }
            if (downR) {
                const reason = s.downReason ?? null;
                out.push({
                    key: `svc:${code}:down`, severity: reason !== null ? downR.severity : null, frozen: false,
                    kind: 'path-down', host, code, label: reason !== null ? `${name}: ${reason}` : name,
                    value: null, threshold: null, unit: '',
                });
            }
            for (const [key, kind, unit, levels, reading] of rules) {
                // No call, no reading: a responder that did not answer (or
                // was busy) freezes these - path-down speaks for it.
                if (reading === null || !Number.isFinite(reading[0])) {
                    out.push({ key, severity: null, frozen: true, kind, host, code, label: `${name} ${word[kind]}`, value: null, threshold: null, unit });
                    continue;
                }
                const [sev, thr] = levelSeverity(kind, reading[0], levels as Levels);
                out.push({
                    key, severity: sev, frozen: false, kind, host, code,
                    label: kind === 'path-mos' ? `${name} ${word[kind]}` : `${name} ${word[kind]} ${reading[1]}`,
                    value: round2(reading[0]), threshold: thr, unit,
                });
            }
            continue;
        }

        const downRule = resolveBool(idx, config.services?.down ?? SERVICE_BOOL_DEFAULT, code, host, 'svc-down');
        const contentRule = s.hasAssertion === true
            ? resolveBool(idx, config.services?.content ?? SERVICE_BOOL_DEFAULT, code, host, 'svc-content') : null;
        const msLevels = resolveLevels(idx, config.thresholds['svc-ms'], code, host, 'svc-ms');
        const certLevels = s.tls === true ? resolveLevels(idx, config.thresholds['svc-cert'], code, host, 'svc-cert') : null;
        const keys: Array<[string, string, string, string]> = [];
        if (downRule) keys.push([`svc:${code}:down`, 'svc-down', name, '']);
        if (contentRule) keys.push([`svc:${code}:content`, 'svc-content', `${name} content`, '']);
        if (msLevels) keys.push([`svc:${code}:ms`, 'svc-ms', `${name} response time`, 'ms']);
        if (certLevels) keys.push([`svc:${code}:cert`, 'svc-cert', `${name} certificate`, 'days']);
        const noEvidence = s.fresh !== true || s.unknown === true;
        if (downDevices.has(host ?? '') || noEvidence) {
            const quiet = !noEvidence && transientDown.has(host ?? '');
            for (const [key, kind, label, unit] of keys) {
                out.push({ key, severity: null, frozen: !quiet, kind, host, code, label, value: null, threshold: null, unit });
            }
            continue;
        }
        if (downRule) {
            // TWO FAILED RUNS IN A ROW (2026-11-22, the operator): one failed
            // run is as often a lost packet as an outage, and the scan sees
            // that one run many times over, so the machine's "two scans in a
            // row" was passed by a single miss - a critical alert and two
            // messages for one unanswered request. Down is this run AND the
            // one before; the check's own schedule takes that second run
            // soon after a first failure (src/checks/model.ts CONFIRM_KINDS)
            // so a real outage waits half a minute, not an interval. The
            // content rule below is NOT this: a wrong page is an answer.
            //
            // AND ONE FAILED RUN ENDS NOTHING EITHER (2026-11-28, an outside
            // review; the response-time rule below learned the same on
            // 11-22). A failed run with a good one before it is not down -
            // and it was emitted as normal, which to an OPEN alert counts
            // toward clearing. So an outage with one answered request in the
            // middle of it was cleared BY THE FAILING RUN after that request,
            // and raised again by the next: a "resolved" for a service that
            // was failing as it was sent. A lone failure is evidence of
            // neither an outage nor a recovery, and is frozen: nothing
            // raises on it and nothing clears.
            const reason = s.downReason ?? null;
            const down = reason !== null && s.prevDown === true;
            out.push({
                key: `svc:${code}:down`, severity: down ? downRule.severity : null, frozen: reason !== null && !down,
                kind: 'svc-down', host, code, label: down ? `${name}: ${reason}` : name,
                value: s.httpStatus ?? null, threshold: null, unit: '',
            });
        }
        if (contentRule) {
            // Judged only on an answer: a service that is down says nothing
            // about its content, so the content rule freezes beside it.
            const judged = s.answered === true && s.contentFailed !== null && s.contentFailed !== undefined;
            out.push({
                key: `svc:${code}:content`, severity: judged && s.contentFailed === true ? contentRule.severity : null,
                frozen: !judged, kind: 'svc-content', host, code, label: `${name} content`,
                value: null, threshold: null, unit: '',
            });
        }
        if (msLevels) {
            // TWO SLOW RUNS IN A ROW (2026-10-07, the operator): one slow run
            // raised and cleared by itself - the lab's first day had two,
            // a 2.9 s Google and a 2.65 s DNS-over-TCP, each a message each
            // way. So the alert is the MILDER of this run and the one before:
            // warn needs both over warn, crit both over crit, and a run before
            // that did not answer (or none at all) starts no streak.
            //
            // AND SUCH A RUN, IF IT IS SLOW, ENDS NONE EITHER (2026-11-22, the
            // operator; read out of this rule by the threshold advisor's
            // replay of it). A slow run with no answered run before it used
            // to be normal - it starts no streak - and to an OPEN alert a
            // normal reading counts toward clearing. So one unanswered run
            // in a slow stretch cleared the alert, on the slow run after it,
            // and the run after that raised it again: a clear and a raise
            // for a service that had not changed. A run at or over a level
            // with no run before it to make two is evidence of neither a
            // streak nor a recovery, and is FROZEN: nothing raises on it and
            // nothing clears. A run under every level is an answer in good
            // time whatever came before it, and stays normal.
            const v = s.answered === true ? s.totalMs : null;
            const answered = typeof v === 'number' && Number.isFinite(v);
            const prev = typeof s.prevTotalMs === 'number' && Number.isFinite(s.prevTotalMs) ? s.prevTotalMs : null;
            const alone = answered && prev === null && levelSeverity('svc-ms', v as number, msLevels)[0] !== null;
            const frozen = !answered || alone;
            const [sev, thr] = frozen ? [null, null]
                : prev === null ? [null, levelSeverity('svc-ms', v as number, msLevels)[1]]
                    : levelSeverity('svc-ms', Math.min(v as number, prev), msLevels);
            out.push({
                key: `svc:${code}:ms`, severity: sev, frozen, kind: 'svc-ms', host, code,
                label: `${name} response time`, value: frozen ? null : round2(v as number), threshold: thr, unit: 'ms',
            });
        }
        if (certLevels) {
            const v = s.certDays;
            const frozen = typeof v !== 'number' || !Number.isFinite(v);
            const [sev, thr] = frozen ? [null, null] : levelSeverity('svc-cert', v as number, certLevels);
            out.push({
                key: `svc:${code}:cert`, severity: sev, frozen, kind: 'svc-cert', host, code,
                label: `${name} certificate`, value: frozen ? null : round2(v as number), threshold: thr, unit: 'days',
            });
        }
    }

    return out;
}

export interface Reboot { code: string; host: string | null; from: number; to: number }

/**
 * An uptime metric whose value went BACKWARDS since the previous scan.
 *
 * Pure: the caller owns persisting the previous values. The 30s guard absorbs
 * sampling jitter, since the reading and its timestamp are not taken at the
 * same instant. Note that sysUpTime wraps at about 497 days, which is
 * indistinguishable from a reboot.
 *
 * THE PARENT'S, KEPT AS ITS PORT AND NOT WIRED. test-rules.ts holds it
 * against the parent's own code, which is why it stays. Restarts are judged
 * by src/collector/restart.ts instead (slice 62): this compares two readings,
 * so a device that is gone for an hour and returns having restarted with a
 * higher uptime than a short one before reads as running; that one compares
 * against the last reading PLUS the time between, and tells a wrap apart.
 */
export function detectReboots(prev: Map<string, number>, metrics: ScanMetric[]): Reboot[] {
    const out: Reboot[] = [];
    for (const m of metrics || []) {
        if (!m || m.kind !== 'uptime' || !m.code) continue;
        // Only a real number counts. Number(null) is 0 and Number('') is 0, so
        // an unreadable uptime must not be allowed to look like a reboot.
        if (typeof m.value !== 'number' || !Number.isFinite(m.value)) continue;
        const v = m.value;
        const p = prev.get(m.code);
        if (p != null && v < p - 30) out.push({ code: m.code, host: m.host ?? null, from: p, to: v });
    }
    return out;
}
