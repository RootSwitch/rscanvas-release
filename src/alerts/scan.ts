// The scan tick: the store's last values -> rules -> the state machine ->
// persisted transitions and events owed.
//
// This is the fork's version of AlertCanvas's tick(), with one structural
// difference that simplifies everything downstream: THE FEED IS THE STORE.
// The parent read snmp-status.json written by another process, so half its
// scanner was feed hygiene - BOM stripping, shape checks, clock-skewed
// staleness. Here the collector writes lv_* columns in the same database, so
// "is the feed alive" collapses to "has the collector polled recently", one
// question the roster query answers.
//
// What is deliberately KEPT from the parent's hygiene, because it is about
// truth rather than transport:
//
//   * THE WATCHDOG CONDITION. "All quiet" and "not looking" must never look
//     the same, so a collector that stops writing raises an alert through the
//     same machinery as everything else - which also means it CLEARS through
//     that machinery when polling resumes, rather than needing special-case
//     recovery code.
//   * THE FREEZE-BEFORE-AGE RULE. An alert whose source is missing only ages
//     toward source-removed while the collector itself is HEALTHY. A dead
//     collector must not auto-clear a live outage: absence of evidence is
//     only evidence of absence when someone was looking.
//   * STALE RATES ARE NOT READINGS. lv_* older than three poll intervals maps
//     to null, so rules freeze on it. Three is the parent's multiplier.
//   * ALERT TRUTH SURVIVES SAMPLE EXPIRY. Evaluation reads the lv_* columns
//     on entities and never touches samples_* - retention may drop every raw
//     partition without changing what is alerting. This is a PROPERTY the
//     machine depends on, not an accident of implementation: test-scan proves
//     the whole lifecycle (raise, clear, freeze, age) against an entity with
//     zero samples rows, so a refactor that makes evaluation read samples_*
//     fails a test that names the property.
//
// Dispatch is NOT here. The scan persists what is owed (notified_raise /
// notified_clear false) and returns the events; the notify module drains that
// queue and owns delivery, retry and backoff. The split means a scan is never
// blocked by a slow SMTP server, and an alert raised while notify was broken
// still notifies when it recovers - the queue is the database, not memory.
//
// The claim above was true at THIS altitude and false one level up for the
// whole life of the jobs worker: dispatch and retryPass ran inside the same
// runOnce slot as scanTick, so a dead relay's serial timeouts stalled every
// subsequent scan anyway (2026-09-01 review). The jobs worker now runs
// 'alerts:notify' as its own job - a module split that is not carried into
// the SCHEDULING is only half a split.

import { CONFIG } from '../config.ts';
import { OPS, type AlertRecord } from '../store/index.ts';
import { isGhostInterface } from './ghosts.ts';
import { mergeOverrides } from './overrides.ts';
import { groupConditions } from './groups.ts';
import { fanStopConditions } from './fanstop.ts';
import { deviceChangeConditions } from './changes.ts';
import { pingLossConditions } from './pingloss.ts';
import { linkFlapConditions, LINK_FLAP_KIND } from './linkflap.ts';
import { speedDropConditions } from './speeddrop.ts';
import { logRateConditions, logRateWindow, windowLines, LOG_RATE_KIND } from './lograte.ts';
import { noReadingConditions } from './noreading.ts';
import {
    evaluate, buildOverrideIndex, REBOOT_DEFAULT, TEMP_CHANGE_DEFAULT, TEMP_ROOM_DEFAULT, FAN_STOPPED_DEFAULT,
    DEVICE_CHANGE_DEFAULT, PING_LOSS_DEFAULT, NO_READING_DEFAULT,
    type Condition, type RulesConfig, type ScanDoc, type ScanInterface, type ScanMetric, type ScanService,
} from './rules.ts';
import {
    changeConditions, takingPart, ROOM_WINDOW_S, SINGLE_WINDOW_S, type ChangeSensor,
} from './tempchange.ts';
import { scanServiceOf } from './services.ts';
import {
    step, stepMissing, dedupeConditions,
    type AlertRow, type AlertEventType, type MachineConfig,
} from './machine.ts';

/**
 * The parent's shipped defaults, carried verbatim (alertcanvas/server/db.js).
 * Only the interface and device rules are exercised until the collector polls
 * more than interfaces; the metric thresholds sit ready for when it does.
 */
export const DEFAULT_RULES: RulesConfig = {
    thresholds: {
        cpu: { warn: 85, crit: 95 },
        mem: { warn: 85, crit: 95 },
        disk: { warn: 85, crit: 95 },
        temp: { warn: 45, crit: 55 },
        util: { warn: 70, crit: 90 },
        battery: { warn: 50, crit: 20 },
        runtime: { warn: 600, crit: 300 },
        fan: null,
        power: null,
        outlet: null,
        uptime: null,
        meter: null,
        state: { warn: null, crit: 1 },
        // Service checks (slice 58). Response time in ms - two seconds is
        // slow for any page a person waits on, five is broken in all but
        // name. Certificate days are LOWER_IS_BAD: two weeks' warning is
        // time to renew by hand, one week is the last call.
        'svc-ms': { warn: 2000, crit: 5000 },
        'svc-cert': { warn: 14, crit: 7 },
        // Voice tests (slice 60). Loss over 1% is heard, over 3% a call
        // breaks up; jitter past 30 ms outruns a typical jitter buffer; MOS
        // (LOWER_IS_BAD) 3.6 is where people notice, 3.1 where they complain.
        'path-loss': { warn: 1, crit: 3 },
        'path-jitter': { warn: 30, crit: 50 },
        'path-mos': { warn: 3.6, crit: 3.1 },
        // Throughput (slice 61, LOWER_IS_BAD): no default - a rate is only
        // wrong against what the link should carry, which the operator knows.
        'path-tput': null,
    },
    ifRules: {
        down: { enabled: true, severity: 'crit' },
        errors: { warn: 1, crit: 10 },
        discards: { warn: 5, crit: 50 },
        // ...and only where they are at least this percentage of the traffic
        // that way (rules.ts DISCARD_SHARE_KIND says why, and why half a
        // percent). ALERT_RULES_JSON's ifRules.discardShare overrides it;
        // null there is the rule as it was.
        discardShare: { warn: 0.5, crit: null },
        util: { warn: 80, crit: 95 },
        // Link flapping (alerts/linkflap.ts): no default - how many drops an
        // hour is too many is the port's owner's to say. Alerts once a level
        // is set.
        flap: null,
    },
    deviceDown: { enabled: true, severity: 'crit' },
    services: {
        down: { enabled: true, severity: 'crit' },
        // Crit too: an assertion is written to catch a service that answers
        // and is not well - a health page saying "degraded" - and the
        // operator who wrote it meant it to page. It mutes on its own.
        content: { enabled: true, severity: 'crit' },
        // A voice responder that does not answer: warn (rules.ts says why).
        pathDown: { enabled: true, severity: 'warn' },
    },
    // Restarts (slice 62): off until an override turns them on - rules.ts
    // REBOOT_DEFAULT says why.
    reboot: REBOOT_DEFAULT,
    // Change from normal (slice 65): on - rules.ts TEMP_CHANGE_DEFAULT says why.
    tempChange: TEMP_CHANGE_DEFAULT,
    tempRoom: TEMP_ROOM_DEFAULT,
    // A tracked fan reading 0 (2026-10-18): on - rules.ts FAN_STOPPED_DEFAULT says why.
    fanStopped: FAN_STOPPED_DEFAULT,
    // A change to what a device is (slice 66): off - rules.ts DEVICE_CHANGE_DEFAULT says why.
    deviceChange: DEVICE_CHANGE_DEFAULT,
    // An outside target losing pings (slice 68): off - rules.ts PING_LOSS_DEFAULT says why.
    pingLoss: PING_LOSS_DEFAULT,
    // How much a device logs (alerts/lograte.ts): no default - what a device
    // should be saying is its operator's to say. Alerts once a level is set.
    logRate: null,
    // A watched sensor with no reading (slice 76): on - rules.ts NO_READING_DEFAULT says why.
    noReading: NO_READING_DEFAULT,
    overrides: [],
};

/**
 * Rules config: defaults, with ALERT_RULES_JSON merged over them. Parsed ONCE
 * at module load and invalid JSON THROWS - the operator who set it believes
 * those thresholds are live, and silently alerting on defaults instead is the
 * "wrong answer cost" failure, not a robustness feature.
 */
export function loadRulesConfig(): RulesConfig {
    if (CONFIG.alertRulesJson.trim() === '') return DEFAULT_RULES;
    let parsed: Partial<RulesConfig>;
    try {
        parsed = JSON.parse(CONFIG.alertRulesJson) as Partial<RulesConfig>;
    } catch (err) {
        throw new Error(`ALERT_RULES_JSON is not valid JSON: ${(err as Error).message}`);
    }
    return {
        thresholds: { ...DEFAULT_RULES.thresholds, ...parsed.thresholds },
        ifRules: { ...DEFAULT_RULES.ifRules, ...parsed.ifRules },
        deviceDown: parsed.deviceDown ?? DEFAULT_RULES.deviceDown,
        services: { ...(DEFAULT_RULES.services as NonNullable<RulesConfig['services']>), ...parsed.services },
        reboot: parsed.reboot ?? DEFAULT_RULES.reboot,
        tempChange: parsed.tempChange ?? DEFAULT_RULES.tempChange,
        tempRoom: parsed.tempRoom ?? DEFAULT_RULES.tempRoom,
        fanStopped: parsed.fanStopped ?? DEFAULT_RULES.fanStopped,
        deviceChange: parsed.deviceChange ?? DEFAULT_RULES.deviceChange,
        pingLoss: parsed.pingLoss ?? DEFAULT_RULES.pingLoss,
        logRate: parsed.logRate ?? DEFAULT_RULES.logRate,
        noReading: parsed.noReading ?? DEFAULT_RULES.noReading,
        overrides: parsed.overrides ?? [],
    };
}

/** The change-from-normal conditions for one scan (slice 65). Exported for
 *  tools/test-scratch-db.ts, which runs it against the real statements. */
export async function changeScan(cfg: RulesConfig): Promise<Condition[]> {
    const rows = await OPS.tempChangeSensors();
    if (!rows.ok) {
        console.warn(`[scan] temperature baselines unreadable (${rows.reason}) - change from normal skipped this scan`);
        return [];
    }
    const idx = buildOverrideIndex(cfg.overrides);
    const ids = new Map<string, number>();
    const all: ChangeSensor[] = rows.rows.map((r) => {
        ids.set(r.code, r.id);
        return {
            code: r.code, name: r.name, host: r.device_name, location: r.location, stencil: r.stencil,
            status: r.status, transient: r.transient, muted: r.alerts_muted, pollS: r.poll_interval_s,
            hours: r.hours, med: r.med, q1: r.q1, q3: r.q3, r10: null, n10: 0, r20: null, n20: 0,
        };
    });
    const part = takingPart(all, idx);
    if (part.length === 0) return [];
    const partIds = part.map((s) => ids.get(s.code) as number);
    const recent = await OPS.tempChangeRecent(partIds, ROOM_WINDOW_S, SINGLE_WINDOW_S);
    if (!recent.ok) {
        console.warn(`[scan] recent temperatures unreadable (${recent.reason}) - change from normal skipped this scan`);
        return [];
    }
    const byId = new Map(recent.rows.map((r) => [r.id, r]));
    for (const s of part) {
        const r = byId.get(ids.get(s.code) as number);
        if (!r) continue;
        s.r10 = r.r10; s.n10 = r.n10; s.r20 = r.r20; s.n20 = r.n20;
    }
    return changeConditions(part, cfg, idx);
}

/** SNMP status integers to the feed's words. 1 is up; null is not a reading. */
const statusWord = (s: number | null): string =>
    s === null ? 'unknown' : s === 1 ? 'up' : 'down';

export interface ScanEvent { type: AlertEventType; alertId: string; key: string }

export interface ScanResult {
    devices: number;
    interfaces: number;
    conditions: number;
    open: number;
    events: ScanEvent[];
    collectorHealthy: boolean;
}

const machineCfg = (): MachineConfig => ({
    raiseScans: CONFIG.alertRaiseScans,
    clearScans: CONFIG.alertClearScans,
    missingScans: CONFIG.alertMissingScans,
});

/** AlertRecord (snake_case, store) -> AlertRow (camelCase, machine). */
function toMachineRow(r: AlertRecord): AlertRow {
    return {
        id: r.id,
        alertKey: r.alert_key,
        state: r.state,
        severity: r.severity,
        kind: r.kind,
        host: r.host,
        code: r.code,
        label: r.label,
        value: r.value,
        peakValue: r.peak_value,
        threshold: r.threshold,
        unit: r.unit,
        breachCount: r.breach_count,
        clearCount: r.clear_count,
        missingCount: r.missing_count,
        firstBreachTs: r.first_breach_ts,
        raisedTs: r.raised_ts,
        escalatedTs: r.escalated_ts,
        clearedTs: r.cleared_ts,
        lastSeenTs: r.last_seen_ts,
        clearReason: r.clear_reason,
    };
}

// Every 'update' action from one scan, written as ONE statement at the end of
// the pass rather than one transaction per alert as it goes. This cannot be a
// skip: a breaching alert's value and last_seen_ts genuinely change every scan
// (last_seen_ts IS what the missing machinery reads for liveness), so the
// per-alert form was 171 real transactions a second - the third of the three
// write paths measured on 2026-08-10. Batching changes the transaction count
// and nothing else: same rows, same values, same scan-fails-loudly semantics,
// just at the pass boundary instead of mid-pass.
async function persistBatch(rows: AlertRow[]): Promise<void> {
    if (rows.length === 0) return;
    const r = await OPS.updateAlertStatesBatch({
        ids: rows.map((x) => x.id!),
        states: rows.map((x) => x.state),
        severities: rows.map((x) => x.severity),
        labels: rows.map((x) => x.label),
        values: rows.map((x) => x.value),
        peakValues: rows.map((x) => x.peakValue),
        thresholds: rows.map((x) => x.threshold),
        units: rows.map((x) => x.unit),
        breachCounts: rows.map((x) => x.breachCount),
        clearCounts: rows.map((x) => x.clearCount),
        missingCounts: rows.map((x) => x.missingCount),
        raisedTs: rows.map((x) => x.raisedTs),
        escalatedTs: rows.map((x) => x.escalatedTs),
        clearedTs: rows.map((x) => x.clearedTs),
        lastSeenTs: rows.map((x) => x.lastSeenTs),
        clearReasons: rows.map((x) => x.clearReason),
    });
    if (!r.ok) throw new Error(`alert batch update refused (${r.reason}, ${rows.length} row(s))`);
}

/**
 * One scan. Not wrapped in a transaction, deliberately, and the reasoning is
 * owed here: each alert's write is self-contained, the jobs worker's runOnce
 * guarantees no second scan overlaps, and dedupeConditions() prevents the
 * duplicate-key rollback that forced the parent's transaction in the first
 * place. A crash mid-scan leaves some alerts one scan ahead of others, which
 * the next tick converges - whereas one transaction around N round trips
 * would hold jobs-lane locks for the whole walk.
 */
export async function scanTick(now = new Date()): Promise<ScanResult> {
    // ENV FIRST, TABLE WINS. loadRulesConfig is the env var parsed as it
    // always was; the table's rows are merged over it so a row the operator
    // saved on the page beats a JSON value they set months ago. Read every
    // scan on the alerts lane - one small query - so a change on the page is
    // live within one scan interval with no reload message. A refused read
    // falls back to the env config and SAYS so, rather than silently
    // evaluating with stale rows; that would be the "wrong answer cost"
    // failure the env parser already refuses to commit.
    let cfg = loadRulesConfig();
    const rows = await OPS.thresholdOverrides('alerts');
    if (rows.ok) cfg = mergeOverrides(cfg, rows.rows);
    else console.warn(`[scan] threshold_overrides unreadable (${rows.reason}) - evaluating with env/default thresholds this scan`);
    const mCfg = machineCfg();

    const devices = await OPS.alertScanDevices(CONFIG.pingLossAlertMin);
    if (!devices.ok) throw new Error(`lane refused the device roster (${devices.reason})`);
    const ifaces = await OPS.alertScanInterfaces();
    if (!ifaces.ok) throw new Error(`lane refused the interface view (${ifaces.reason})`);
    // LINK FLAPPING (alerts/linkflap.ts): each port's drops over the rule's
    // window, read only while some level is set - the rule ships with none,
    // and a fleet that never sets one pays nothing. Read apart from the
    // interface view, and a refusal is not thrown: it costs this one rule
    // its evidence (null freezes it) and never the alerting beside it.
    const flapSet = cfg.ifRules.flap != null
        || (cfg.overrides ?? []).some((o) => o.kind === LINK_FLAP_KIND && o.enabled !== false);
    let linkDrops: Map<string, number> | null = null;
    if (flapSet) {
        const drops = await OPS.alertScanLinkDrops(CONFIG.linkFlapWindowMin);
        if (drops.ok) linkDrops = new Map(drops.rows.map((r) => [r.code, r.n]));
        else console.warn(`[scan] the link record is unreadable (${drops.reason}) - link flapping is frozen this scan`);
    }
    // HOW MUCH A DEVICE LOGS (alerts/lograte.ts): the lines each device's
    // address sent over the rule's window, read only while some level is
    // set - it ships with none. Caught as well as checked, like the service
    // checks below: the counts are slice 74's table, and code that arrives
    // before its schema must cost this one rule its evidence (null freezes
    // it), never the alerting beside it.
    const rateSet = cfg.logRate != null
        || (cfg.overrides ?? []).some((o) => o.kind === LOG_RATE_KIND && o.enabled !== false);
    let logLines: Map<string, number> | null = null;
    if (rateSet) {
        try {
            const rates = await OPS.alertScanLogRates(logRateWindow(CONFIG.logRateWindowMin));
            if (rates.ok) logLines = new Map(rates.rows.map((r) => [r.host, windowLines(r.whole, r.oldest, r.sec)]));
            else console.warn(`[scan] the log counts are unreadable (${rates.reason}) - log rate is frozen this scan`);
        } catch (err) {
            console.warn(`[scan] log rate is frozen this scan: ${(err as Error).message}`
                + ' - if the table is missing, the schema is behind the code: re-run the installer');
        }
    }
    const sensors = await OPS.alertScanSensors();
    if (!sensors.ok) throw new Error(`lane refused the sensor view (${sensors.reason})`);
    // A WATCHED SENSOR WITH NO READING (alerts/noreading.ts): each one's
    // count of answered polls in a row without one. Only the sensors above
    // 0 come back - none in the steady state - and the rest are 0 by not
    // being there. Read apart from the sensor view and caught as well as
    // checked, like the log counts above: the count is slice 76's column,
    // and code that arrives before its schema must cost this one rule its
    // evidence (null freezes it), never the sensor thresholds beside it.
    let blankPolls: Map<string, { polls: number | null; pollS: number }> | null = null;
    try {
        const blank = await OPS.alertScanBlankSensors();
        // A count nothing is keeping current is not read (null): its
        // device has not been polled within three intervals.
        if (blank.ok) blankPolls = new Map(blank.rows.map((r) => [r.code, { polls: r.current ? r.polls : null, pollS: r.poll_interval_s }]));
        else console.warn(`[scan] the sensors' blank-poll counts are unreadable (${blank.reason}) - no-reading is frozen this scan`);
    } catch (err) {
        console.warn(`[scan] no-reading is frozen this scan: ${(err as Error).message}`
            + ' - if the column is missing, the schema is behind the code: re-run the installer');
    }
    // SERVICE CHECKS (slice 58), caught like group alerts below and for the
    // same reason: an optional feature's read must never cost the alerting
    // it sits beside - code that arrives before its schema would otherwise
    // stop device-down, interfaces and sensors with it. A skipped read
    // leaves open service alerts to the missing count, which forgives one
    // scan rather than clearing.
    let services: ScanService[] = [];
    try {
        const sv = await OPS.alertScanServices();
        if (sv.ok) services = sv.rows.map(scanServiceOf);
        else console.warn(`[scan] service checks unreadable (${sv.reason}) - skipped this scan`);
    } catch (err) {
        console.warn(`[scan] service checks skipped this scan: ${(err as Error).message}`
            + ' - if a column is missing, the schema is behind the code: re-run the installer');
    }

    // The collector's own health, judged FROM THE DATA, never from CONFIG.
    // Three cases, and the discrimination between the first two is the point -
    // the decision/mistake split applied to the roster, the same one the
    // half-configured SMTP channel got:
    //
    //   NO enabled devices     a decision. Healthy-but-idle: nothing to watch
    //                          is not a fault on a fresh install. This is the
    //                          ONLY silent form of not-watching; the decision
    //                          to stop monitoring is expressed by emptying the
    //                          roster, not by switching the collector off
    //                          while devices stay armed - that partial state
    //                          falls through to the fault cases below, which
    //                          is why COLLECTOR_ENABLED is deliberately not
    //                          consulted here.
    //   enabled, NONE polled   A FAULT. The roster query filters unpolled
    //                          devices out, so used alone this case read as
    //                          the one above - a monitoring system watching
    //                          nothing, reporting green. The coverage op
    //                          exists to make it visible.
    //   polled but STALE       a fault, as before.
    //
    // ALL AGES COME FROM POSTGRES (poll_age_s, computed against the same
    // now() that stamped the poll). The previous version compared the jobs
    // worker's JS clock against Postgres timestamps: with the app clock
    // AHEAD, every age inflates and the collector reads stale forever -
    // permanently raising the watchdog AND freezing stepMissing aging via
    // mayAge; with it BEHIND, a dead collector reads fresh. One clock, the
    // database's, because it is the one both sides can see.
    const coverage = await OPS.alertScanCoverage();
    if (!coverage.ok) throw new Error(`lane refused the coverage counts (${coverage.reason})`);
    const cov = coverage.rows[0] ?? { enabled_total: 0, polled_total: 0 };

    let collectorHealthy = true;
    let watchdogLabel = 'collector';
    if (cov.enabled_total === 0) {
        watchdogLabel = 'collector (idle - no devices registered)';
    } else if (cov.polled_total === 0) {
        collectorHealthy = false;
        watchdogLabel = `collector has NEVER POLLED any of ${cov.enabled_total} enabled device(s) - `
            + 'watching nothing while reporting green is the fault this alarm exists for';
    } else if (devices.rows.some((d) => d.snmp_enabled)) {
        // POLLED DEVICES ONLY (slice 35). A ping-only device has no
        // last_poll_ts, so its poll_age_s is null - and null through
        // Math.min becomes 0, which would report the freshest possible
        // collector on a fleet that is not being polled at all. The watchdog
        // that exists to catch a dead collector would have been silenced by
        // adding an ISP to the wall.
        const polled = devices.rows.filter((d) => d.snmp_enabled);
        const youngest = Math.min(...polled.map((d) => d.poll_age_s));
        const widest = Math.max(...polled.map((d) => d.poll_interval_s), 30);
        const limitS = Math.max(3 * widest, 120);
        if (youngest > limitS) {
            collectorHealthy = false;
            watchdogLabel = `collector - newest poll is ${youngest}s old, limit ${limitS}s`;
        }
    }

    const doc: ScanDoc = {
        devices: devices.rows.map((d) => ({
            name: d.name, host: d.host, status: d.status, transient: d.transient,
            muted: d.alerts_muted,
            rebootAgeS: d.reboot_age_s, rebootUpBeforeS: d.reboot_up_before_s, rebootPlanned: d.reboot_planned,
            changeAgeS: d.change_age_s, changeText: d.change_text, changePlanned: d.change_planned,
            pingLossPct: d.ping_loss_pct,
            // An address with no row sent nothing; a read that failed is not
            // the same as nothing.
            logLines: logLines === null ? null : logLines.get(d.host) ?? 0,
        })),
        // THE GHOST GATE (src/alerts/ghosts.ts): a row whose went-quiet
        // stamp outlived the horizon leaves the doc entirely, so its
        // conditions go missing and the missing-scans counter retires its
        // alerts as source-removed - the terminal state the freeze rule
        // lacked. Filtered here, not in SQL, so the boundary is a pure
        // function a test can hold.
        interfaces: ifaces.rows.filter((i) => !isGhostInterface(
            i.lv_stale_since, Date.now(), CONFIG.alertStaleHorizonMin * 60_000,
        )).map((i): ScanInterface => ({
            code: i.code,
            name: i.name,
            alias: i.alias,
            device: { name: i.device_name, host: i.device_host, status: i.device_status },
            adminStatus: statusWord(i.fresh ? i.admin_status : null),
            operStatus: statusWord(i.fresh ? i.lv_status : null),
            speedBps: i.speed_bps,
            // The speed alert's three (alerts/speeddrop.ts). Its state is the
            // operStatus above, which a stale port reads as unknown.
            advSpeedBps: i.adv_speed_bps,
            speedOverridden: i.speed_overridden === true,
            speedWasBps: i.speed_was_bps,
            // Stale rates are not readings: null freezes the rule rather than
            // testifying that the traffic stopped.
            inBps: i.fresh ? i.lv_v0 : null,
            outBps: i.fresh ? i.lv_v1 : null,
            inErrorsPerSec: i.fresh ? i.lv_v2 : null,
            outErrorsPerSec: i.fresh ? i.lv_v3 : null,
            inDiscardsPerSec: i.fresh ? i.lv_v4 : null,
            outDiscardsPerSec: i.fresh ? i.lv_v5 : null,
            // A port with no row had no drop; a stale port's record has
            // stopped, which is not the same as none.
            linkDrops: linkDrops === null || !i.fresh || i.code === null ? null : linkDrops.get(i.code) ?? 0,
        })),
        // THE METRICS ARRAY, FED AT LAST. AlertCanvas's engine has carried
        // metric thresholds since slice 6 - the kinds, the levels, the
        // lower-is-bad set for battery and runtime, the frozen third state,
        // the label construction - with `metrics: []` hard-coded beneath it
        // because nothing in this fork collected a sensor. The sensors slice
        // collects them; this line is the whole of "sensor thresholds".
        //
        // That is the tell the fix landed at the right level: no new
        // machinery, an EXISTING mechanism finally applying.
        //
        // A stale reading passes value NULL rather than its last number, and
        // evaluate() freezes on a non-finite value - so a sensor nobody has
        // heard from advances neither the breach nor the clear counter,
        // exactly as a stale interface rate does.
        metrics: sensors.rows.map((s): ScanMetric => ({
            code: s.code,
            host: s.device_name,
            kind: s.kind,
            value: s.fresh ? s.value : null,
            unit: s.unit,
            display: s.name,
            // A sensor with no row in the blank read has a reading: 0. A
            // read that failed is not the same as 0.
            blankPolls: blankPolls === null ? null : blankPolls.has(s.code) ? blankPolls.get(s.code)?.polls ?? null : 0,
            pollS: blankPolls?.get(s.code)?.pollS ?? null,
        })),
        services,
    };

    const conditions = evaluate(doc, cfg);
    // A STOPPED FAN (2026-10-18): the same doc's fans, judged beside the
    // engine rather than inside it (alerts/fanstop.ts says why). Pure, so
    // nothing here can fail the way a read can.
    conditions.push(...fanStopConditions(doc, cfg, buildOverrideIndex(cfg.overrides)));
    // A CHANGE TO WHAT A DEVICE IS (slice 66), off unless turned on: the
    // roster's last recorded change, shaped like a restart (alerts/changes.ts).
    conditions.push(...deviceChangeConditions(doc, cfg));
    // PING LOSS ON AN OUTSIDE TARGET (slice 68), off unless turned on: its
    // loss over the alert's window, read with the roster (alerts/pingloss.ts).
    conditions.push(...pingLossConditions(doc, cfg, CONFIG.pingLossAlertPct, CONFIG.pingLossAlertMin));
    // LINK FLAPPING, off until a level is set: each port's drops over the
    // window, read above (alerts/linkflap.ts).
    conditions.push(...linkFlapConditions(doc, cfg, CONFIG.linkFlapWindowMin));
    // A PORT UP SLOWER THAN IT WAS, off until turned on for a port: read
    // with the interfaces above (alerts/speeddrop.ts).
    conditions.push(...speedDropConditions(doc, cfg));
    // HOW MUCH A DEVICE LOGS, off until a level is set: each device's lines
    // over the window, read above (alerts/lograte.ts).
    conditions.push(...logRateConditions(doc, cfg, logRateWindow(CONFIG.logRateWindowMin)));
    // A WATCHED SENSOR WITH NO READING, on by default: the count read above
    // against an hour of its device answering (alerts/noreading.ts).
    conditions.push(...noReadingConditions(doc, cfg, CONFIG.noReadingAlertMin));

    // The watchdog rides the same machinery as every real alert: raised by
    // the counters, cleared by the counters, visible in history. Severity
    // null while healthy keeps an earlier alarm clearing normally.
    conditions.push({
        key: 'watchdog:collector',
        severity: collectorHealthy ? null : 'crit',
        frozen: false,
        kind: 'watchdog',
        host: null,
        code: null,
        label: watchdogLabel,
        value: null,
        threshold: null,
        unit: '',
    });

    // GROUP ALERTS (slice 55): one condition per opted-in location or
    // application, crit while enough of its devices are down (alerts/groups.ts).
    // A failed read skips them for this scan; an open group alert absent for
    // one scan is forgiven by the missing count, not cleared.
    //
    // CAUGHT, NOT JUST CHECKED (found on lab-5, 2026-09-30, where the code
    // arrived before its schema): laneQuery answers a lane refusal with
    // ok:false but a driver error THROWS, and the undefined table stopped
    // the WHOLE scan - device-down, interfaces, sensors - until slice 55 was
    // applied. An optional feature's read must never cost the alerting it
    // sits beside.
    try {
        const groupRows = await OPS.groupAlertCounts();
        if (groupRows.ok) conditions.push(...groupConditions(groupRows.rows));
        else console.warn(`[scan] group_alert_rules unreadable (${groupRows.reason}) - group alerts skipped this scan`);
    } catch (err) {
        console.warn(`[scan] group alerts skipped this scan: ${(err as Error).message}`
            + ' - if the table is missing, the schema is behind the code: re-run the installer');
    }

    // CHANGE FROM NORMAL (slice 65): each temperature taking part against
    // its own week, and each room's together (alerts/tempchange.ts). Caught
    // like the group alerts above, for the same reason. Two reads: the
    // sensors with a week behind them, then the recent readings of only the
    // ones taking part.
    try {
        conditions.push(...await changeScan(cfg));
    } catch (err) {
        console.warn(`[scan] change from normal skipped this scan: ${(err as Error).message}`
            + ' - if the table is missing, the schema is behind the code: re-run the installer');
    }

    const collapsed = dedupeConditions(conditions);

    const openRes = await OPS.openAlerts();
    if (!openRes.ok) throw new Error(`lane refused the open set (${openRes.reason})`);
    // EVENT ROWS NEVER ENTER THE MACHINE. They are born active by the ingest
    // path and cleared by TTL (clearEventAlertsTtl below); no condition ever
    // reproduces them, so if they reached this map stepMissing would read
    // "no condition this scan" and age them out - the scan fighting the TTL,
    // with whichever ran last winning. Slice 10's whole design rests on the
    // edge-versus-standing-condition boundary; this filter is that boundary
    // in code.
    const open = new Map<string, AlertRecord>(
        openRes.rows.filter((r) => r.kind !== 'event').map((r) => [r.alert_key, r]));

    const events: ScanEvent[] = [];
    const toPersist: AlertRow[] = [];

    for (const c of collapsed) {
        const rec = open.get(c.key);
        open.delete(c.key);
        const act = step(rec === undefined ? null : toMachineRow(rec), c, mCfg, now);

        if (act.action === 'none') continue;
        if (act.action === 'delete') {
            // WRITE-IN-LOOP-OK: a state TRANSITION, not a per-scan write - a
            // pending alert lapsing fires once per lapse. Steady-state rate
            // ~0; the sustained 171/s was the update path, now batched below.
            const r = await OPS.deleteAlert(act.row.id!);
            if (!r.ok) throw new Error(`alert delete refused (${r.reason})`);
            continue;
        }
        if (act.action === 'insert') {
            // WRITE-IN-LOOP-OK: a state TRANSITION - fires once per NEW
            // breach, not per scan, and the RETURNING id feeds the event it
            // may emit. Burst-bounded by transitions per scan (the fault
            // window's worst is tens), not by fleet size.
            const r = await OPS.insertAlert({
                alertKey: act.row.alertKey,
                state: act.row.state,
                severity: act.row.severity,
                kind: act.row.kind,
                host: act.row.host,
                code: act.row.code,
                label: act.row.label,
                value: act.row.value,
                peakValue: act.row.peakValue,
                threshold: act.row.threshold,
                unit: act.row.unit,
                breachCount: act.row.breachCount,
                firstBreachTs: act.row.firstBreachTs,
                raisedTs: act.row.raisedTs,
                lastSeenTs: act.row.lastSeenTs,
            });
            if (!r.ok) throw new Error(`alert insert refused (${r.reason})`);
            const stored = r.rows[0];
            if (act.event !== null && stored !== undefined) {
                events.push({ type: act.event, alertId: stored.id, key: act.row.alertKey });
            }
            continue;
        }
        toPersist.push(act.row);
        if (act.event !== null) {
            events.push({ type: act.event, alertId: act.row.id!, key: act.row.alertKey });
        }
    }

    // Anything still open had NO condition this scan: its source left the
    // roster. Aging is gated on collector health - the freeze-before-age rule.
    if (collectorHealthy) {
        for (const rec of open.values()) {
            const act = stepMissing(toMachineRow(rec), mCfg, now);
            if (act.action === 'delete') {
                // WRITE-IN-LOOP-OK: a state TRANSITION - an alert aging out
                // fires once, not per scan.
                const r = await OPS.deleteAlert(rec.id);
                if (!r.ok) throw new Error(`alert delete refused (${r.reason})`);
                continue;
            }
            if (act.action === 'update') {
                toPersist.push(act.row);
                if (act.event !== null) {
                    events.push({ type: act.event, alertId: rec.id, key: rec.alert_key });
                }
            }
        }
    }

    // The whole pass's updates, one statement. Ordering note that matters: an
    // alert appears at most ONCE per scan (step consumes it from `open`, and
    // stepMissing only sees what step never touched), so the batch cannot
    // carry two rows for one id and last-write-wins never arises.
    await persistBatch(toPersist);

    // A RESTART ALERT'S CLEAR IS NOT NEWS (slice 62): it clears because its
    // hold ran out, not because anything recovered. Settled here, after the
    // clear is written and before the notify job can read the queue or these
    // events, so no email says so - and dropped from the events this scan
    // hands on. By id: only the clears this scan made.
    // A change alert's clear (slice 66) is the same kind of news, and settled the same way.
    const restartClears = events.filter((e) => e.type === 'clear'
        && (e.key.startsWith('reboot:') || e.key.startsWith('devchange:')))
        .map((e) => e.alertId);
    let quiet = new Set<string>();
    if (restartClears.length > 0) {
        const settled = await OPS.settleRestartClears(restartClears);
        if (!settled.ok) throw new Error(`restart clear settlement refused (${settled.reason})`);
        quiet = new Set(settled.rows.map((r) => r.id));
    }

    // The event-alert TTL, gated on INGEST liveness rather than
    // collectorHealthy - the per-source freeze scoping the slice-10 design
    // named as the trap to avoid (a stale SNMP collector must not freeze the
    // clearing of syslog-sourced alarms, and a dead syslog feed must not
    // CLEAR them either: silence is not evidence the pattern stopped). The
    // gate lives inside the statement; a frozen pass clears nothing and
    // costs one query.
    const ttlRes = await OPS.clearEventAlertsTtl();
    if (!ttlRes.ok) throw new Error(`event TTL clear refused (${ttlRes.reason})`);

    return {
        devices: devices.rows.length,
        interfaces: ifaces.rows.length,
        conditions: collapsed.length,
        open: openRes.rows.length,
        events: quiet.size === 0 ? events : events.filter((e) => !quiet.has(e.alertId)),
        collectorHealthy,
    };
}
