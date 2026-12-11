// Main thread. HTTP, routing, and nothing that scales with data.
//
// ARCHITECTURE.md puts HTTP, auth, routing and board storage on the main thread
// with one condition attached: NO UNBOUNDED WORK ON IT. That is the whole of
// the main thread's job description, and it is why the only two routes here are
// a health report and a search that the store refuses to run unbounded.
//
// Every database call leaves this thread immediately: `pg` is async, so the
// loop is never occupied by database IO, and the exhaustible resource is the
// per-lane connection pool rather than the event loop. That relocation is the
// point of the whole design, and it is also where the 20.7s failure went to
// hide, which is why the lane state is on /api/health rather than in a log.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { isIP } from 'node:net';
import { loadTlsPair, createWebServer, TlsConfigError } from './http/tls.ts';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.ts';
import { startHeartbeat, type HeartbeatStats } from './heartbeat.ts';
import { installSafetyNet } from './safety.ts';
import {
    OPS, GRID_FIELDS, GRID_DEFAULT_FIELDS, UI_PAGE_CAP, UI_DEVICE_ENTITY_CAP, allLaneStates, closeAll,
    type SearchFilters,
} from './store/index.ts';
import { currentResidency, DISKSTATS_AVAILABLE } from './residency.ts';
import * as auth from './auth/index.ts';
import { authorize, type Principal } from './auth/authorize.ts';
import { parseIpValue, parseQuery } from './search/grammar.ts';
import { barFrame, barStartMs, fillBars, parseTzMin } from './search/bars.ts';
import { ceilMinute, minuteOf, MINUTE_MS } from './syslog/logcounts.ts';
import { generateCode } from './collector/codes.ts';
import { mintSecret, hashToken, principalForToken, tokenFromRequest } from './auth/tokens.ts';
import {
    channelConfig, isNotifyConfigSane, loadRouting, sendTest, whoIsTold, mailRelaySet, sendSummaryMail, type Routing,
} from './alerts/notify.ts';
import {
    summaryDue, summaryPeriod, summaryMessage, summaryState, checkSummarySettings, atText, changeWords,
    SUMMARY_DEFAULT_MINUTE, OPEN_MAX, LIST_MAX,
    type SummarySettings, type SummaryRecord, type SummaryFacts, type Period,
} from './alerts/daily-summary.ts';
import { CHANGE_FIELD_WORDS } from './collector/identity.ts';
import { checkRoute, parseEmailList, topicProblem, MAX_ADDRESSES } from './alerts/routes.ts';
import { csvRow, inventoryHeader, parseCsv, headerIndex } from './export/csv.ts';
import { planRemoval, gateRemoval, normalizeNames, normalizeMode } from './devices/removal.ts';
import { compileRule, parseRuleScope, scopeWords, type RuleScopeKind } from './alerts/events.ts';
import {
    suggestLocations, selectForAdd, selectForForce, locationAssignments,
    normalizeProbeRequest, normalizePollInterval, probedName, probedFor, addOutcome, normalizeExplicitName, probeStanding,
    standingFields, parseOnboardChoices, trackedFor, goneSensors,
} from './devices/onboard.ts';
import { encrypt, decrypt, credentialStoreReady, CredentialKeyMissing } from './credentials/crypto.ts';
import { validateProfile, isPermittedEnvRef, secretsFit, type ProfileView } from './credentials/profiles.ts';
import { loadRulesConfig } from './alerts/scan.ts';
import { mergeOverrides } from './alerts/overrides.ts';
import { clearLine } from './alerts/hysteresis.ts';
import { GROUP_KIND, OUTSIDE_VALUE, parseGroupKey } from './alerts/groups.ts';
import { buildOverrideIndex, resolveRuleInfo, IF_RULE_KINDS, BOOL_RULE_KINDS, PATH_RULE_KINDS, SERVICE_RULE_KINDS, THROUGHPUT_RULE_KINDS, DISCARD_SHARE_KIND } from './alerts/rules.ts';
import { classifyTempSensor, participation, BASELINE_MIN_HOURS, TEMP_CHANGE_KIND, TEMP_ROOM_KIND } from './alerts/tempchange.ts';
import { fanStopState, FAN_STOPPED_KIND } from './alerts/fanstop.ts';
import { noReadingState, holdPolls, blankMinutes, NO_READING_KIND } from './alerts/noreading.ts';
import { thresholdAdvice } from './alerts/advice.ts';
import { estimateGrowth } from './store/growth.ts';
import { expandCidr } from './devices/cidr.ts';
import { guessStencil, STENCIL_NAMES } from './export/stencil.ts';
import { gridSections, parseSectionAxis, parseSourceDeclaration, sameCoverage } from './boards/source.ts';
import { generatedShapes, appendMissing, dropMoved } from './boards/reconcile.ts';
import { workHealth } from './health/work.ts';
import { serializeMetrics } from './health/metrics.ts';
// Pure module, zero imports of its own: the constant is the sweep's own
// vocabulary, so the reach-check route cannot drift from what the collector
// can actually probe.
import { SUPPORTED_CHECKS, isOutsideTarget } from './collector/reach.ts';
import { planSensorRepin, type SensorExtra } from './collector/sensors.ts';
import { ENTITY_CAPS } from './collector/caps.ts';
import { linkView } from './collector/linkchange.ts';
import { PING_LOSS_KIND } from './alerts/pingloss.ts';
import { LOG_RATE_KIND, logRateRule, logRateWindow, windowLines } from './alerts/lograte.ts';
import {
    defaultCheckName, isCheckKind, isPathKind, OUTCOME_TEXT, outcomeName, parseCheckDef, parseCheckName, storedDef,
    throughputFits,
    type CheckDef, type CheckKind, type CheckResult, type HttpCheckDef, type TcpCheckDef, type ThroughputCheckDef,
    type VoiceCheckDef,
} from './checks/model.ts';
import {
    sendJson, sendJsonGzip, enforce, readJsonBody, readBodyOr400, containsNul, clientIp, inetOrNull, BODY_CAP_BULK, BODY_CAP_DOC, securityHeaders,
    crossSiteRefusal, HOST_SHAPE, clientFault,
} from './http/respond.ts';
import * as authRoutes from './http/routes-auth.ts';
import * as exportRoutes from './http/routes-export.ts';
import * as exportJobs from './export/jobs.ts';
import {
    isPartitionHealthy, isFrontierHealthy, isJobsHealthy, isHeartbeatHealthy,
    isKernelDropFree, evaluateWorkers, isDbSelfHealthy, isRetentionEnforcing, isNotifyDelivering, isPollRecording,
    isSummaryDelivering,
    type IngestStats, type CollectorStats, type JobsStats, type DbSelfState, type SummaryHealth,
} from './workers/protocol.ts';
import {
    DASHBOARD_WINDOWS, parseWindowHours, bytesFromHourlyBps, countFromHourlyRate, coverage, trend,
    reportLines, reportCsv, isDay, isTimeZone,
} from './reports/traffic.ts';
import { makeZoneResolver, unknownZoneDetail } from './reports/zones.ts';
import { parseReportKind, REPORT_KINDS, serviceCsv, serviceLines, SERVICE_COLUMNS } from './reports/services.ts';
import { availabilityCsv, availabilityLines, leftOutTransient, parseAvailabilityGroup } from './reports/availability.ts';
import { alertsCsv, alertsLines, alertsTotals, parseAlertsGroup } from './reports/alerts.ts';
import { cleanTyped, filterLines, hardwareCsv, hardwareLines, hardwareSummary, summaryWords } from './reports/hardware.ts';
import { answerCache, type Answer } from './reports/answer-cache.ts';
import { normalizeRepeat, describeRepeat } from './alerts/maintenance-schedule.ts';
import { windowPattern, OFFER_DAYS, type KeyRaise, type WindowPattern } from './alerts/window-offer.ts';
import { safeLogArgs } from './logsafe.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STARTED = Date.now();

// The Dashboard's top lists (/api/dashboard) and the interface report.
// Ten rows a list, as the operator's SolarWinds widgets had. A report is
// capped at 50 interfaces and a year.
//
// ONE ANSWER PER WINDOW PER ROLLUP HOUR (2026-09-30, the operator: "the only
// thing that took any time was changing the Dashboard to different time
// scales"). The lists read the hourly rollup and end at its frontier, so
// the answer for a window cannot change until the frontier moves - once an
// hour. The cache used to expire after a minute anyway, and every switch
// after that recomputed a fleet-wide aggregate on the heavy lane: at 30,000
// entities 1.1 s for a day and 3 s for a week, every time. It is now keyed
// by the frontier hour, concurrent asks share one computation, and the
// other windows are computed in the background as soon as anyone opens the
// Dashboard, and again when the frontier moves - so a switch finds its
// answer waiting. Background work stops a day after the last visit. A
// device renamed mid-hour shows its new name at the next rollup; a device
// DELETED goes at once (dashboards.forget) - it used to stay listed for up
// to an hour, under a name that no longer opened anything. The cache's
// rules live in src/reports/answer-cache.ts.
const DASHBOARD_TOP_N = 10;
const DASHBOARD_WARM_IDLE_MS = 24 * 3600_000;
type DashboardAnswer = Answer<Record<string, unknown>>;
const dashboards = answerCache(computeDashboard);

// A browser's zone name, as one the database knows (reports/zones.ts): the
// runtime's list and PostgreSQL's differ on the tz database's older names.
// A throw - the database away - is "could not be asked", never a crash here.
const zones = makeZoneResolver({
    known: async (names) => {
        try {
            const r = await OPS.timeZonesKnown(names);
            return r.ok ? r.rows.map((x) => x.name) : null;
        } catch {
            return null;
        }
    },
});

/** The zone a report's queries use for `tz`, or null with the refusal already
 *  sent: 400 when the database knows no name for it, 503 when it could not be
 *  asked. `tz` has passed isTimeZone. */
async function queryZone(res: http.ServerResponse, tz: string): Promise<string | null> {
    const z = await zones.resolve(tz);
    if (z.ok) return z.zone;
    if (z.why === 'unknown') sendJson(res, 400, { ok: false, detail: unknownZoneDetail(tz) });
    else sendJson(res, 503, { ok: false, detail: 'the store could not be asked about that time zone - try again' });
    return null;
}
let dashboardLastAsked = 0;
let dashboardWarming = false;
const REPORT_MAX_INTERFACES = 50;
const REPORT_MAX_DAYS = 366;
/** A services report names at most this many checks; none named is every
 *  check of its kind, which a fleet of sites will usually want. */
const REPORT_MAX_CHECKS = 500;
/** An alerts report covers at most this many raised alerts. Past it the
 *  report is refused, with the number, rather than handed over short. */
const REPORT_MAX_INCIDENTS = 20_000;
/** An acknowledgement's note (slice 62): a ticket number or a sentence. */
const ACK_NOTE_MAX = 200;
/** Restarts the device page lists (slice 62). */
const DEVICE_RESTARTS_SHOWN = 10;
/** The device timeline (IDEAS-2026-10-15 item 4): at most 30 days back, and
 *  the newest this many rows of it - a flapping device fills a month. */
const TIMELINE_MAX_HOURS = 720;
const TIMELINE_ROWS = 300;
/** A device's notes (slice 64): a screenful, not a document. */
const NOTES_MAX = 2000;

// THE ORDERING IS CHECKED, NOT TRUSTED. Main must outwait the ingest worker's
// drain deadline; if it does not, main exits while the worker is still writing
// and accepted rows die with it. The margin is the only way that can invert, so
// it is refused at startup rather than discovered during a shutdown at 50,000
// queued rows. See the pair of notes in src/config.ts.
if (CONFIG.shutdownWaitMarginMs <= 0) {
    throw new Error(
        `SHUTDOWN_WAIT_MARGIN_MS must be greater than 0, got ${CONFIG.shutdownWaitMarginMs}. `
        + 'Main has to outwait the ingest worker\'s drain deadline - equal or shorter means main '
        + 'can kill the worker mid-flush and destroy datagrams it had already accepted.',
    );
}

const hb = startHeartbeat('main', CONFIG.heartbeatMs, CONFIG.heartbeatThresholdMs);
installSafetyNet({ thread: 'main' });

function log(...args: unknown[]): void {
    console.log(new Date().toISOString(), '[main]', ...safeLogArgs(args));
}

// --- ingest worker -----------------------------------------------------------

interface WorkerReport {
    thread: string;
    heartbeat: HeartbeatStats;
    [key: string]: unknown;
}

let ingestStats: IngestStats | null = null;
let ingestStatsAt = 0;

const ingest = new Worker(path.join(HERE, 'workers', 'ingest.ts'), {
    name: 'ingest',
});

// Declared HERE, above the worker wiring, because the death handlers below
// consult it: a worker exiting non-zero is FATAL while the system is running
// and merely reportable while a coordinated shutdown is already stopping
// every worker - process.exit(1) from a death handler mid-shutdown would
// abandon the other workers' drains to make a point nobody is listening to.
let shuttingDown = false;

// Typed by the SHARED contract, not asserted independently here. A field that
// moves in the worker now breaks the build on both sides at once instead of
// going quiet on one.
ingest.on('message', (msg: { type: string; stats?: IngestStats }) => {
    if (msg.type === 'ready') { log('ingest worker ready'); return; }
    if ((msg.type === 'stats' || msg.type === 'final') && msg.stats) {
        ingestStats = msg.stats;
        ingestStatsAt = Date.now();
    }
});
ingest.on('error', (err) => {
    // Fail loud. An ingest worker that has died is not a degraded service, it
    // is a violated invariant, and a process that keeps serving health checks
    // while dropping every datagram is the worst of both.
    log('FATAL ingest worker error:', err);
    if (!shuttingDown) process.exit(1);
});
ingest.on('exit', (code) => {
    if (code !== 0) { log(`FATAL ingest worker exited with ${code}`); if (!shuttingDown) process.exit(1); }
});

// The collector, off by default. It is the only worker that reaches out to the
// network on its own initiative, so it is opt-in rather than something a bare
// `node src/main.ts` starts polling a fleet with.
let collectorStats: CollectorStats | null = null;
let collectorStatsAt = 0;
let collector: Worker | null = null;
let jobsStats: JobsStats | null = null;
let jobsStatsAt = 0;
let jobsWorker: Worker | null = null;

if (CONFIG.collectorEnabled) {
    collector = new Worker(path.join(HERE, 'workers', 'collector.ts'), { name: 'collector' });
    collector.on('message', (msg: {
        type: string; stats?: CollectorStats; id?: string; results?: unknown[];
    }) => {
        if (msg.type === 'ready') { log('collector worker ready'); return; }
        if (msg.type === 'probe-result') {
            const p = pendingProbes.get(msg.id ?? '');
            if (p === undefined) return;   // timed out already; nothing to do
            clearTimeout(p.timer);
            pendingProbes.delete(msg.id ?? '');
            p.resolve(msg.results ?? []);
            return;
        }
        if ((msg.type === 'stats' || msg.type === 'final') && msg.stats) {
            collectorStats = msg.stats;
            collectorStatsAt = Date.now();
        }
    });
    collector.on('error', (err) => { log('FATAL collector worker error:', err); if (!shuttingDown) process.exit(1); });
    collector.on('exit', (code) => {
        if (code !== 0) { log(`FATAL collector worker exited with ${code}`); if (!shuttingDown) process.exit(1); }
    });
}

// Poll the worker for stats rather than having it push on a timer: the health
// endpoint is the consumer, and a worker pushing into a dead main thread is a
// leak. 1s is frequent enough that /api/health is never stale by much.
if (CONFIG.jobsEnabled) {
    jobsWorker = new Worker(path.join(HERE, 'workers', 'jobs.ts'), { name: 'jobs' });
    jobsWorker.on('message', (msg: { type: string; stats?: JobsStats }) => {
        if (msg.type === 'ready') { log('jobs worker ready'); return; }
        if (msg.stats) { jobsStats = msg.stats; jobsStatsAt = Date.now(); }
    });
    jobsWorker.on('error', (err) => { log('FATAL jobs worker error:', err); if (!shuttingDown) process.exit(1); });
    jobsWorker.on('exit', (code) => {
        if (code !== 0) { log(`FATAL jobs worker exited with ${code}`); if (!shuttingDown) process.exit(1); }
    });
}

setInterval(() => {
    ingest.postMessage({ type: 'stats' });
    collector?.postMessage({ type: 'stats' });
    jobsWorker?.postMessage({ type: 'stats' });
    exportJobs.requestWorkerStats();
}, 1000).unref();

// --- probing, on the collector's thread --------------------------------------
//
// Main does not open SNMP sessions. It asks the collector, which is the only
// worker that reaches the network on its own initiative, and waits for a
// correlated reply.
//
// EVERY PENDING PROBE HAS A DEADLINE. Without one, a collector that died
// mid-probe leaves the HTTP request hanging forever and the operator staring
// at a spinner - the failure mode this codebase keeps naming, where absence of
// an answer reads as "still working".
/**
 * Probe results held against a token, briefly.
 *
 * In memory rather than a table, deliberately: this is a step in a wizard, not
 * a record. A restart losing it costs one re-probe and the operator is still
 * sitting there; persisting it would mean a cleanup job for rows nobody reads.
 */
const PROBE_TTL_MS = 15 * 60_000;
interface CachedProbe {
    results: Array<Record<string, unknown>>;
    port: number; version: string; credentialRef: string; pollIntervalS: number;
    expires: number;
}
const probeCache = new Map<string, CachedProbe>();
function sweepProbeCache(): void {
    const now = Date.now();
    for (const [k, v] of probeCache) if (v.expires < now) probeCache.delete(k);
}

const pendingProbes = new Map<string, {
    resolve: (r: unknown[]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout;
}>();

/**
 * A subnet scan on the collector thread: fping the list, get back the
 * responders. Same correlation map and timeout as a probe - the result
 * message is the same type - so there is one piece of plumbing, not two.
 */
function scanHosts(hosts: string[]): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
        if (collector === null) {
            reject(new Error('the collector worker is not running, so nothing can be scanned (COLLECTOR_ENABLED=0)'));
            return;
        }
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
            pendingProbes.delete(id);
            reject(new Error('the scan did not finish in time'));
        }, 60_000);
        pendingProbes.set(id, { resolve, reject, timer });
        collector.postMessage({ type: 'scan', id, hosts });
    });
}

/**
 * Tell the collector its credentials changed (slice 42).
 *
 * FIRE AND FORGET, deliberately: the write has already succeeded and the
 * operator's answer must not wait on, or fail because of, a worker message.
 * The 30s timer is still there underneath - this makes the reload PROMPT,
 * not reliable, and the timer is what makes it reliable. A dropped message
 * costs the old behaviour, which is the behaviour we had.
 */
/**
 * Tell the ingest worker its event rules changed (slice 43).
 *
 * Same contract as credentialsChanged: fire and forget, the 30s timer still
 * underneath making it reliable. A rule is most often written while the thing
 * it matches is still happening, so the window this closes is aimed at
 * exactly the messages the rule exists for.
 */
function eventRulesChanged(): void {
    ingest.postMessage({ type: 'event-rules' });
}

function credentialsChanged(): void {
    // Optional chaining rather than a guard-and-log: before the collector
    // exists there is nothing to tell, and the timer will pick the change up
    // when it starts. That is the degradation this is allowed to have.
    collector?.postMessage({ type: 'credentials' });
}

function probeDevices(targets: Array<Record<string, unknown>>): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
        if (collector === null) {
            reject(new Error('the collector worker is not running, so nothing can be probed '
                + '(COLLECTOR_ENABLED=0)'));
            return;
        }
        const id = crypto.randomUUID();
        // Generous, because it covers every target in the batch serially in the
        // worst case: 200 unreachable hosts at the SNMP timeout each, divided
        // by probeAll's concurrency. Better too long than an operator retrying
        // a batch that was still running.
        const timer = setTimeout(() => {
            pendingProbes.delete(id);
            reject(new Error('the probe did not finish in time - the collector may be saturated'));
        }, 180_000);
        pendingProbes.set(id, { resolve, reject, timer });
        collector.postMessage({ type: 'probe', id, targets });
    });
}

/**
 * A service check was saved, paused or removed (slice 58): reload now. Fire
 * and forget, the credentials pattern - the collector's minute timer is what
 * makes it reliable, this makes it prompt.
 */
function checksChanged(): void {
    collector?.postMessage({ type: 'checks' });
}

/**
 * One run of one check on the collector thread, for the add form's Test
 * button - the thread that owns the network, through the probe plumbing.
 */
function testCheck(kind: CheckKind, def: CheckDef, deviceHost: string, rttMs: number | null): Promise<CheckResult> {
    return new Promise((resolve, reject) => {
        if (collector === null) {
            reject(new Error('the collector worker is not running, so nothing can be checked (COLLECTOR_ENABLED=0)'));
            return;
        }
        const id = crypto.randomUUID();
        // The check's own timeout bounds the run; the margin is the hop
        // across threads and a collector with other work in hand.
        const timer = setTimeout(() => {
            pendingProbes.delete(id);
            reject(new Error('the test did not finish in time - the collector may be saturated'));
        // A path test may wait its turn at the gate behind a throughput test
        // (slice 61) before it runs at all.
        }, (def.timeoutS + (isPathKind(kind) ? 120 : 0)) * 1000 + 15_000);
        pendingProbes.set(id, { resolve: (r) => resolve(r[0] as CheckResult), reject, timer });
        collector.postMessage({ type: 'check-test', id, check: { kind, def, deviceHost, rttMs } });
    });
}

/**
 * A check's last outcome in words, and whether that run is recent enough to
 * stand - three of the check's own intervals, the scan's freshness rule, so
 * neither the card nor the Dashboard can call a check healthy that the
 * engine has frozen. One rule for both (slice 58; the Dashboard 2026-10-07).
 */
function checkState(r: { extra?: unknown; lv_ts?: unknown; lv_v5?: unknown }): {
    outcome: string | null; text: string | null; fresh: boolean;
} {
    const iv = Number((r.extra as { intervalS?: unknown } | null | undefined)?.intervalS);
    const intervalS = Number.isFinite(iv) && iv > 0 ? iv : 60;
    const lv = r.lv_ts instanceof Date ? r.lv_ts.getTime() : r.lv_ts ? Date.parse(String(r.lv_ts)) : NaN;
    const o = outcomeName(typeof r.lv_v5 === 'number' ? r.lv_v5 : null);
    return {
        outcome: o, text: o === null ? null : OUTCOME_TEXT[o],
        fresh: Number.isFinite(lv) && Date.now() - lv < 3 * intervalS * 1000,
    };
}

/** What a check points at, in one line, for the audit trail. */
function checkTarget(kind: CheckKind, def: CheckDef): string {
    if (kind === 'path-tput') {
        const d = def as ThroughputCheckDef;
        return `bandwidth ${d.host ?? 'device address'}:${d.port}, ${d.durationS} s each way, `
            + (d.mode !== 'max' ? `capped at ${d.capMbps} Mb/s`
                : d.windowStart === 0 && d.windowEnd === 24 ? 'uncapped any hour'
                : `uncapped ${d.windowStart}:00-${d.windowEnd}:00`);
    }
    if (kind === 'path-voice') {
        const d = def as VoiceCheckDef;
        return `voice ${d.host ?? 'device address'}:${d.port} for ${d.durationS} s, dscp ${d.dscp}`;
    }
    if (kind === 'svc-tcp') {
        const d = def as TcpCheckDef;
        return `tcp ${d.host ?? 'device address'}:${d.port}`;
    }
    const d = def as HttpCheckDef;
    return `${d.method} ${d.url}${d.connect === 'pin' ? ' (pinned to the device)' : ''}`;
}

// --- helpers -----------------------------------------------------------------

function parseWindow(params: URLSearchParams): { from: Date; to: Date } | { error: string } {
    const toRaw = params.get('to');
    const fromRaw = params.get('from');
    const hoursRaw = params.get('hours');

    // Relative presets are what an operator uses; absolute is what "Tuesday
    // 3am" needs. Both supported, neither optional in combination.
    if (hoursRaw !== null) {
        const hours = Number(hoursRaw);
        if (!Number.isFinite(hours) || hours <= 0) return { error: 'hours must be a positive number' };
        const to = toRaw === null ? new Date() : new Date(toRaw);
        if (Number.isNaN(to.getTime())) return { error: 'to is not a valid timestamp' };
        return { from: new Date(to.getTime() - hours * 3_600_000), to };
    }

    if (fromRaw === null || toRaw === null) {
        return { error: 'a time window is required: pass hours, or both from and to' };
    }
    const from = new Date(fromRaw);
    const to = new Date(toRaw);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
        return { error: 'from and to must be valid timestamps' };
    }
    return { from, to };
}

// --- routes ------------------------------------------------------------------

// The database's own health: one interactive-lane query plus statfs on the
// paths that matter. Every failure returns null or an error entry rather
// than throwing - the verdict layer treats absence as its own named problem
// (fail closed), and health() must never die of the thing it measures.
const HEALTH_DISK_PATHS = ['/var/lib/postgresql', '/'];

async function dbSelfState(): Promise<DbSelfState | null> {
    const res = await OPS.healthDbSelf();
    if (!res.ok || res.rows.length === 0) return null;
    const row = res.rows[0]!;
    const age = Number(row.oldest_dat_age);
    const disks: DbSelfState['disks'] = [];
    for (const p of HEALTH_DISK_PATHS) {
        try {
            const st = await fs.promises.statfs(p);
            disks.push({ path: p, availPct: Math.round((st.bavail / st.blocks) * 100) });
        } catch (e) {
            disks.push({ path: p, error: e instanceof Error ? e.message : String(e) });
        }
    }
    return {
        oldestDatAge: Number.isFinite(age) ? age : null,
        bloat: row.bloat ?? null,
        disks,
    };
}

/**
 * Who is told, as the main thread last read it (alerts/notify.ts
 * loadRouting): for the health verdict, which asks "does this channel have
 * anybody to tell" of the page's lists as well as the environment's, and
 * for the Notifications section. Read at most twice a minute, and dropped
 * the moment a route or a list is saved, so a save shows at once.
 */
let routingRead: { at: number; value: Routing } | null = null;
async function currentRouting(): Promise<Routing> {
    if (routingRead !== null && Date.now() - routingRead.at < 30_000) return routingRead.value;
    const value = await loadRouting('interactive');
    routingRead = { at: Date.now(), value };
    return value;
}

// --- the daily summary email (PATH-TO-BETA2 item 8) ---------------------------
//
// alerts/daily-summary.ts decides when one is due, what it covers and what it
// says; the store keeps the setting and the record (sql/slice79.sql). THIS
// thread owns the clock and the send, and that is a decision: RSCanvas's own
// health - a line of every summary - is worked out here from the workers'
// reports and nowhere else (healthState), and the page's "send one now" has
// to be the same code as the one that goes by itself. The work is a handful
// of bounded reads on the interactive lane and one message, once a day. A
// read the lane refuses is a failed try, like a relay that refuses, and is
// tried again on the same curve.

/** How often the clock is looked at: a summary goes inside this long of its time. */
const SUMMARY_TICK_MS = 20_000;
/** The most raises one summary counts; past it the message says "more than". */
const SUMMARY_MAX_INCIDENTS = 2000;

interface SummaryRow { settings: SummarySettings; record: SummaryRecord; updatedBy: string | null; updatedTs: Date | null }

/** The setting and its record as last read, and why the last read was refused - for the health verdict. */
let summarySeen: { atMs: number; row: SummaryRow } | null = null;
let summaryUnread: string | null = null;
let summaryBusy = false;
let summaryBusyLooks = 0;

/** The zone this machine keeps: where a setting nobody has saved yet would be read. */
function boxZone(): string {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isTimeZone(tz) ? tz : 'UTC';
}

async function readSummary(): Promise<SummaryRow | { refused: string }> {
    const r = await OPS.dailySummary();
    if (!r.ok) { summaryUnread = r.reason; return { refused: r.reason }; }
    const x = r.rows[0];
    const row: SummaryRow = x === undefined ? {
        // No row: never saved. Off, with nobody on its list.
        settings: { enabled: false, atMinute: SUMMARY_DEFAULT_MINUTE, tz: boxZone(), emails: [] },
        record: { sentTs: null, sentDay: null, tryTs: null, tryOk: null, tryDetail: null, tries: 0 },
        updatedBy: null, updatedTs: null,
    } : {
        settings: { enabled: x.enabled, atMinute: x.at_minute, tz: isTimeZone(x.tz) ? x.tz : 'UTC', emails: [...x.emails] },
        record: { sentTs: x.sent_ts, sentDay: x.sent_day, tryTs: x.try_ts, tryOk: x.try_ok, tryDetail: x.try_detail, tries: x.tries },
        updatedBy: x.updated_by, updatedTs: x.updated_ts,
    };
    summarySeen = { atMs: Date.now(), row };
    summaryUnread = null;
    return row;
}

function summaryHealth(): SummaryHealth {
    const row = summarySeen?.row;
    return {
        uptimeMs: Date.now() - STARTED,
        readAgeMs: summarySeen === null ? null : Date.now() - summarySeen.atMs,
        readReason: summaryUnread,
        enabled: row?.settings.enabled ?? false,
        relay: mailRelaySet(),
        tries: row?.record.tries ?? 0,
        tryDetail: row?.record.tryDetail ?? null,
        sentTs: row?.record.sentTs?.toISOString() ?? null,
    };
}

/** The setting and its record as the page shows them. */
function summaryForPage(row: SummaryRow): Record<string, unknown> {
    const relay = mailRelaySet();
    return {
        enabled: row.settings.enabled, at: atText(row.settings.atMinute), tz: row.settings.tz, emails: row.settings.emails,
        relay, state: summaryState(row.settings, row.record, Date.now(), relay),
        sentTs: row.record.sentTs, tryTs: row.record.tryTs, tryOk: row.record.tryOk, tryDetail: row.record.tryDetail,
        tries: row.record.tries, updatedBy: row.updatedBy, updatedTs: row.updatedTs,
    };
}

/**
 * What a summary of this period has to say, read now. Seven bounded reads,
 * one after another - the interactive lane is the pages' - and RSCanvas's
 * own health by the function /api/health answers with. A read the store
 * refuses stops it, named; health that cannot be worked out does not: the
 * summary says so and goes.
 */
async function summaryFacts(period: Period, tz: string): Promise<SummaryFacts | { refused: string }> {
    const from = new Date(period.fromMs), to = new Date(period.toMs);
    const open = await OPS.summaryOpen(OPEN_MAX);
    if (!open.ok) return { refused: `open alerts: ${open.reason}` };
    const devices = await OPS.summaryDevices(LIST_MAX);
    if (!devices.ok) return { refused: `devices: ${devices.reason}` };
    // The stored name is the saving browser's; the query takes the name the
    // database has for that zone. If it cannot be asked the name goes as it
    // is, and a refusal is named below as any other.
    const z = await zones.resolve(tz);
    const incidents = await OPS.summaryIncidents(from, to, z.ok ? z.zone : tz, SUMMARY_MAX_INCIDENTS + 1, CONFIG.alertRetentionDays);
    if (!incidents.ok) return { refused: `raises: ${incidents.reason}` };
    const activity = await OPS.summaryActivity(from, to);
    if (!activity.ok) return { refused: `messages: ${activity.reason}` };
    const restarts = await OPS.summaryRestarts(from, to, LIST_MAX);
    if (!restarts.ok) return { refused: `restarts: ${restarts.reason}` };
    const changes = await OPS.summaryChanges(from, to, LIST_MAX);
    if (!changes.ok) return { refused: `changes: ${changes.reason}` };
    const certs = await OPS.summaryCerts(50);
    if (!certs.ok) return { refused: `certificates: ${certs.reason}` };
    let problems: string[] | null = null;
    try { problems = (await healthState()).problems; } catch { problems = null; }
    const d0 = devices.rows[0];
    return {
        host: os.hostname(), tz, nowMs: period.toMs, period,
        open: open.rows.map((a) => ({
            severity: a.severity, label: a.label, raisedMs: a.raised_ts === null ? null : a.raised_ts.getTime(), acked: a.acked,
        })),
        openTotal: open.rows[0]?.total ?? 0, openCrit: open.rows[0]?.crits ?? 0,
        devices: d0?.devices ?? 0, downTotal: d0?.down ?? 0, transientDown: d0?.transient_down ?? 0,
        down: devices.rows.filter((d) => d.name !== null).map((d) => ({
            name: d.name as string, sinceMs: d.since === null ? null : d.since.getTime(), muted: d.muted,
        })),
        problems,
        incidents: incidents.rows.slice(0, SUMMARY_MAX_INCIDENTS), incidentsCut: incidents.rows.length > SUMMARY_MAX_INCIDENTS,
        clearedFromBefore: activity.rows[0]?.cleared_before ?? 0,
        deliveries: activity.rows.filter((r) => r.channel !== null).map((r) => ({ channel: r.channel as string, sent: r.sent, failed: r.failed })),
        restarts: restarts.rows.map((r) => ({ name: r.name, tsMs: r.ts.getTime(), planned: r.planned })),
        restartsTotal: restarts.rows[0]?.total ?? 0,
        changes: changes.rows.map((c) => ({ name: c.name, fields: changeWords(c.fields, CHANGE_FIELD_WORDS), ports: c.ports })),
        changesTotal: changes.rows[0]?.total ?? 0,
        certs: certs.rows.map((c) => ({ name: c.name, days: c.days })),
    };
}

/** The message a summary made now would be: the daily one's, or one sent by hand. */
async function makeSummary(row: SummaryRow, byHand: boolean, nowMs: number):
    Promise<{ ok: true; subject: string; body: string; period: Period } | { ok: false; detail: string }> {
    const period = summaryPeriod(row.record.sentTs, nowMs, byHand);
    const facts = await summaryFacts(period, row.settings.tz);
    if ('refused' in facts) return { ok: false, detail: `it could not be made - the store refused (${facts.refused})` };
    return { ok: true, ...summaryMessage(facts), period };
}

/**
 * One look at the clock. Reads the setting, and when a summary is due:
 * claims the send (so two processes send one), makes it, sends it, and
 * writes down how it went. One at a time - a send can outlast a look, and a
 * look that finds one running does nothing, which is counted and said when
 * it goes on.
 *
 * AT LEAST ONCE, by choice: the record is written after the relay answers,
 * so a process that dies in between sends the day's summary again when it
 * comes back. A missing summary is the signal this exists to give; a
 * repeated one costs a reader a glance.
 */
async function summaryTick(): Promise<void> {
    if (shuttingDown) return;
    if (summaryBusy) {
        summaryBusyLooks++;
        if (summaryBusyLooks % 9 === 0) log(`daily summary: a send has been running for ${summaryBusyLooks} looks (${Math.round(summaryBusyLooks * SUMMARY_TICK_MS / 60_000)} min)`);
        return;
    }
    summaryBusy = true;
    summaryBusyLooks = 0;
    try {
        const row = await readSummary();
        if ('refused' in row) return;                 // Health says so when it lasts
        const due = summaryDue(row.settings, row.record, Date.now());
        // On with no relay is Health's to say: there is nothing to try.
        if (!due.due || !mailRelaySet()) return;
        const claim = await OPS.claimDailySummary(row.record.tryTs);
        // No row: another process moved the try first. Refused: the next look.
        if (!claim.ok || claim.rows.length === 0) return;
        const nowMs = Date.now();
        const made = await makeSummary(row, false, nowMs);
        const sent = made.ok ? await sendSummaryMail(made.subject, made.body, row.settings.emails) : { ok: false, detail: made.detail };
        // The record, tried three times: a summary sent and not written down
        // is sent again in three minutes.
        let recorded = false;
        let why = '';
        for (let i = 0; i < 3 && !recorded; i++) {
            if (i > 0) await new Promise((r) => setTimeout(r, 2000));
            // WRITE-IN-LOOP-OK: ONE statement, retried only while the lane
            // refuses it - at most three times a summary, once a day.
            const rec = await OPS.recordDailySummary(sent.ok, sent.detail, new Date(nowMs), due.day);
            recorded = rec.ok;
            if (!rec.ok) why = rec.reason;
        }
        log(`daily summary for ${due.day}: ${sent.ok ? `sent to ${row.settings.emails.length} address(es)` : `NOT sent (${sent.detail})`}`
            + (made.ok ? `, covering ${Math.round((made.period.toMs - made.period.fromMs) / 360_000) / 10} h` : '')
            + (recorded ? '' : ` - and its record was refused (${why})${sent.ok ? ': it will be sent again' : ''}`));
        await readSummary();
    } catch (err) {
        log('daily summary: the look failed:', (err as Error).message);
    } finally {
        summaryBusy = false;
    }
}

/**
 * RSCanvas's own health: every verdict, and the problems among them. For
 * /api/health, and for the daily summary, which says the same thing by mail.
 */
async function healthState(): Promise<{
    channels: ReturnType<typeof channelConfig>; threads: HeartbeatStats[]; worstGap: number; anyOver: boolean;
    dbSelf: DbSelfState | null; problems: string[];
}> {
    const channels = channelConfig(await currentRouting());
    const threads: HeartbeatStats[] = [hb.stats()];
    if (ingestStats) threads.push(ingestStats.heartbeat);
    // Rule 6: a heartbeat in EVERY thread. The export worker only exists once
    // an export has been submitted, so it is absent rather than zero until then
    // - a fabricated 0ms for a thread that is not running would be the same
    // class of lie as a residency figure invented on a platform that cannot
    // produce one.
    const exportHb = exportJobs.workerHeartbeat();
    if (exportHb) threads.push(exportHb);
    if (collectorStats) threads.push(collectorStats.heartbeat);
    // The jobs thread was missing from this list too, which is the same
    // omission as the missing verdicts and worth noting rather than quietly
    // fixing: rule 6 says a heartbeat in EVERY thread, and the worst gap across
    // threads was being computed over three of the four. The jobs worker is the
    // one running plpgsql that can hold a connection for minutes, so it is the
    // thread whose gaps were most worth seeing.
    if (jobsStats) threads.push(jobsStats.heartbeat);

    const worstGap = Math.max(...threads.map((t) => t.worstGapMs));
    // The verdict itself lives in protocol.ts now. Inline here, it was the one
    // health decision no control could reach - and it read `overThresholdCount`
    // while the guard beside it validated `worstGapMs`, so a payload missing
    // the field the verdict used passed both.
    const heartbeatVerdict = isHeartbeatHealthy(threads);
    const anyOver = !heartbeatVerdict.healthy;

    // FAIL CLOSED ON ABSENT DATA, and this is a sweep rather than one fix.
    //
    // The predicate here used to be `partitions !== null && healthy === false`,
    // which treats MISSING data as healthy. The ingest worker is supposed to
    // publish a runway every second, so silence means something is wrong, not
    // that everything is fine - and that is exactly how a correctly computed
    // alarm sat published-and-unread for a whole commit: the field had moved
    // and `undefined` read as "no problem".
    //
    // Same shape as the authorisation question the review asked. A guard whose
    // absent input reads as permission is not a guard. Every predicate below is
    // "unhealthy unless PROVEN healthy", and absence gets its OWN problem
    // string, because a wiring break and a genuine runway shortage need
    // different fixes and should not look the same.
    // EVERY WORKER IS EVALUATED BECAUSE THE LIST IS ENUMERATED, NOT WRITTEN OUT.
    //
    // These verdicts used to be four hand-written lines covering ingest and the
    // collector. The jobs worker - added last, and the only one with no typed
    // contract in protocol.ts - therefore had no verdict of any kind: not
    // reporting, not freshness, not frontier lag. protocol.ts exists to close
    // "computed correctly, wired to nothing", and the newest worker sat outside
    // the mechanism built to prevent exactly that.
    //
    // `Record<WorkerName, WorkerReport>` is what stops it happening to the next
    // one: this object literal does not compile with a key missing, so adding a
    // worker to WORKER_NAMES breaks the build here until it is given a report.
    // Omission stops being possible rather than being fixed once.
    const dbSelf = await dbSelfState();

    const verdicts = [
        heartbeatVerdict,
        ...evaluateWorkers({
            ingest: {
                stats: ingestStats, expected: true,
                reportAgeMs: ingestStats === null ? null : Date.now() - ingestStatsAt,
            },
            collector: {
                stats: collectorStats, expected: CONFIG.collectorEnabled,
                reportAgeMs: collectorStats === null ? null : Date.now() - collectorStatsAt,
            },
            // The export worker is spawned on demand and, once spawned, stays
            // for the life of the process - no idle exit exists (this comment
            // once claimed one; no such path was ever written). "Not
            // reporting" is its normal resting state BEFORE the first export
            // rather than a fault. Expected only while one is actually up.
            export: {
                stats: exportJobs.workerStatsSnapshot(), expected: exportJobs.workerRunning(),
                reportAgeMs: null,
            },
            jobs: {
                stats: jobsStats, expected: CONFIG.jobsEnabled,
                reportAgeMs: jobsStats === null ? null : Date.now() - jobsStatsAt,
            },
        }),
        isPartitionHealthy(ingestStats?.partitions, 'ingest'),
        // THE CENTRAL INVARIANT, and until now the one thing health could not
        // see. A kernel drop is not a symptom of a never-drop violation, it IS
        // the violation - the datagram never reached the application, so no
        // queue, requeue or drain can recover it. Absent counters are their own
        // verdict: unmonitored, not satisfied.
        isKernelDropFree(ingestStats?.kernel),
        // The collector's runway matters MORE than ingest's, not less: ingest
        // queues on a write failure, the collector discards. Only checked when
        // the collector is enabled, or a default deployment reports a fault
        // about a worker that is not running.
        ...(CONFIG.collectorEnabled
            ? [isPartitionHealthy(collectorStats?.partitions, 'collector')] : []),
        // Polls that failed on the database are no longer written against the
        // device (2026-10-06), so the refusal has to show here instead.
        isPollRecording(collectorStats, CONFIG.collectorEnabled),
        isFrontierHealthy(jobsStats?.frontier, CONFIG.jobsEnabled),
        // A wedged RETENTION reaches the same disk exhaustion as a wedged
        // rollup, with the frontier current and healthy the whole way. Nothing
        // saw it until the consumption sweep asked what job failures were for.
        isJobsHealthy(jobsStats?.jobs, CONFIG.jobsEnabled),
        // ...and a retention that succeeds every run by dropping nothing.
        isRetentionEnforcing(jobsStats?.jobs, CONFIG.retentionDryRun, CONFIG.jobsEnabled),
        // A half-configured notification channel is a TYPO standing between an
        // alert and the person who needs it, and it is invisible without this:
        // the channel is silently off, alerts settle as delivered because
        // nothing owed them, and "why was I not alerted" has no answer.
        isNotifyConfigSane(channels),
        // ...and a configured one that has stopped getting through.
        isNotifyDelivering(jobsStats?.notifyChannels),
        // ...and the one message that belongs to no alert (alerts/daily-summary.ts).
        isSummaryDelivering(summaryHealth()),
        ...isDbSelfHealthy(dbSelf),
    ];
    const problems = verdicts.filter((v) => !v.healthy).map((v) => (v as { problem: string }).problem);
    return { channels, threads, worstGap, anyOver, dbSelf, problems };
}

async function health(res: http.ServerResponse, deep: boolean): Promise<void> {
    const { channels, threads, worstGap, anyOver, dbSelf, problems } = await healthState();

    // Residency costs a sleep, so it is opt-in via ?deep=1 rather than being
    // paid on every poll. It is still ON the health endpoint rather than in a
    // separate tool, because BUILD-PLAN requires it beside the heartbeat: both
    // exist for the same reason, that the failure mode is believing something
    // about the environment that nothing printed.
    const residency = deep ? await currentResidency(1000) : null;

    const unhealthy = problems.length > 0;
    sendJson(res, unhealthy ? 503 : 200, {
        ok: !unhealthy,
        problems,
        uptimeS: Math.round((Date.now() - STARTED) / 1000),
        // WHO WOULD BE TOLD. An empty `enabled` is a legitimate configuration
        // - somebody may just watch the page - but it is REPORTED rather than
        // inferred, because "why was I not alerted" deserves a visible answer
        // and this is the cheapest place to give one.
        notifications: channels,
        // The daily summary as this thread last saw it (alerts/daily-summary.ts).
        dailySummary: summaryHealth(),
        heartbeat: {
            thresholdMs: CONFIG.heartbeatThresholdMs,
            worstGapMsAcrossThreads: worstGap,
            anyThreadOverThreshold: anyOver,
            threads,
        },
        // Exposed so a large export's flat-memory claim can be checked from
        // outside the process rather than inferred from its own report.
        memory: {
            rssBytes: process.memoryUsage().rss,
            heapUsedBytes: process.memoryUsage().heapUsed,
        },
        exportQueue: exportJobs.queueState(),
        jobs: jobsStats ?? { status: CONFIG.jobsEnabled ? 'no report yet' : 'disabled' },
        collector: collectorStats ?? { status: CONFIG.collectorEnabled ? 'no report yet' : 'disabled' },
        lanes: allLaneStates(),
        db: dbSelf ?? { status: 'unmeasured - the self-check query failed' },
        ingest: ingestStats === null
            ? { status: 'no report yet' }
            : { ...ingestStats, reportAgeMs: Date.now() - ingestStatsAt },
        residency: deep
            ? (residency ?? { available: false, why: 'diskstats unavailable on this platform' })
            : { sampled: false, hint: 'add ?deep=1 to sample cache residency (costs 1s)' },
        diskstatsAvailable: DISKSTATS_AVAILABLE,
    });
}

/**
 * Build the filter set from query or body parameters.
 *
 * Shared by search and export deliberately: an export must not be able to
 * express a query the search rules would refuse, and the surest way to
 * guarantee that is for both to construct the same object and hand it to the
 * same validator in the store.
 */
function filtersFrom(window: { from: Date; to: Date }, params: URLSearchParams): SearchFilters {
    return {
        from: window.from,
        to: window.to,
        ...(filterParam(params, 'host') !== null ? { host: params.get('host') as string } : {}),
        // THE SAME NORMALIZER THE ip: CLAUSE USES, not a raw pass to ::inet.
        // The fielded filter panel exists so an operator does not have to know
        // the grammar, and it would be a poor trade if the field were WEAKER
        // than the operator it replaces: `ip:10.0.0.` works in the box, so
        // `10.0.0.` has to work in the box's replacement. Raw, it reaches
        // Postgres as an invalid inet literal and comes back a 503 - the
        // database blamed for a UI that promised a format it did not accept.
        // Unparseable values are rejected up front by ipParamError and
        // numParamError, which every caller runs before this; empty ones are
        // absent (filterParam).
        ...(filterParam(params, 'sourceIp') !== null
            ? { sourceIp: parseIpValue(params.get('sourceIp') as string) ?? params.get('sourceIp') as string }
            : {}),
        ...(filterParam(params, 'app') !== null ? { app: params.get('app') as string } : {}),
        ...(filterParam(params, 'facility') !== null ? { facility: Number(params.get('facility')) } : {}),
        ...(filterParam(params, 'severityAtMost') !== null ? { severityAtMost: Number(params.get('severityAtMost')) } : {}),
        // `q` is the SEARCH BOX: it goes through the grammar, so a query can
        // express host~, ip:, sev:<=3, negation and quoted phrases. `fragment`
        // stays as the plain-substring parameter for callers that mean exactly
        // that (the export path builds filters directly, and the burst tests
        // want no parsing between them and the predicate).
        ...(params.get('q') !== null ? { clauses: parseQuery(params.get('q') as string) } : {}),
        ...(params.get('fragment') !== null ? { fragment: params.get('fragment') as string } : {}),
        ...(filterParam(params, 'limit') !== null ? { limit: Number(params.get('limit')) } : {}),
    };
}

/**
 * A discrete `sourceIp` that no format accepts. Returned as a 400 with the
 * accepted forms named, because the alternative is a cast error surfacing as
 * "store refused" - a user's typo reported as a database fault, which sends
 * whoever reads it to the wrong place entirely.
 */
function ipParamError(params: URLSearchParams): string | null {
    const raw = params.get('sourceIp');
    if (raw === null || raw === '') return null;
    if (parseIpValue(raw) !== null) return null;
    return `"${raw}" is not an address, a prefix or a CIDR block. `
        + 'Accepted: 10.0.0.7, 10.0.0. (meaning 10.0.0.0/24), 10.0. , 10. , or 10.0.0.0/24';
}

/**
 * The numeric siblings of ipParamError, for the same reason: a filter typo
 * must come back as a 400 naming the field, not as NaN bound into an int
 * column and reported as a database fault. `?facility=x` was a bare 500
 * until the 2026-09-01 review - the ip parameter got this guard and the
 * numeric ones beside it did not.
 */
function numParamError(params: URLSearchParams): string | null {
    for (const name of ['facility', 'severityAtMost', 'limit']) {
        const raw = params.get(name);
        if (raw === null || raw === '') continue;
        if (!Number.isFinite(Number(raw))) {
            return `"${raw}" is not a number for ${name}`;
        }
    }
    // ON THE SCALE (review L16): a finite number was enough, so
    // severityAtMost=99999 reached a smallint and failed there as a 500.
    for (const [name, max] of [['facility', 23], ['severityAtMost', 7]] as const) {
        const raw = params.get(name);
        if (raw === null || raw.trim() === '') continue;
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0 || n > max) return `${name} is a whole number from 0 to ${max}, got "${raw}"`;
    }
    return null;
}

/**
 * A filter parameter, with an EMPTY value read as absent (review L16). An
 * empty form field arrives as `name=`, and was taken at its word: sourceIp=
 * became ''::inet and a 500, facility= became Number('') - facility 0,
 * kern, silently filtering for it. Both checks above already skipped empty
 * values; the builder below now agrees with them.
 */
function filterParam(params: URLSearchParams, name: string): string | null {
    const v = params.get(name);
    return v === null || v.trim() === '' ? null : v;
}

/**
 * A log rule's scope from a request (slice 70), or null after answering the
 * refusal: the shape (parseRuleScope), then whether any device answers to
 * it now - a scope naming no device is a typo, refused here rather than
 * armed to hear no one.
 */
async function ruleScopeOrRefuse(
    res: http.ServerResponse, kind: unknown, value: unknown,
): Promise<{ kind: RuleScopeKind | null; value: string | null } | null> {
    const scope = parseRuleScope(kind, value);
    if (!scope.ok) { sendJson(res, 400, { ok: false, detail: scope.detail }); return null; }
    if (scope.kind === null || scope.value === null) return { kind: null, value: null };
    const members = await OPS.eventScopeMembers(scope.kind, scope.value);
    if (!members.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${members.reason})` }); return null; }
    if ((members.rows[0]?.n ?? 0) === 0) {
        sendJson(res, 400, {
            ok: false,
            detail: scope.kind === 'device' ? `no device is named "${scope.value}"`
                : `no device is in the ${scope.kind} "${scope.value}"`,
        });
        return null;
    }
    return { kind: scope.kind, value: scope.value };
}

async function search(res: http.ServerResponse, params: URLSearchParams): Promise<void> {
    const window = parseWindow(params);
    if ('error' in window) {
        sendJson(res, 400, { ok: false, reason: 'window-required', detail: window.error });
        return;
    }
    const ipError = ipParamError(params);
    if (ipError !== null) {
        sendJson(res, 400, { ok: false, reason: 'bad-filter', detail: ipError });
        return;
    }
    const numError = numParamError(params);
    if (numError !== null) {
        sendJson(res, 400, { ok: false, reason: 'bad-filter', detail: numError });
        return;
    }

    const tz = parseTzMin(params.get('tzmin'));
    if (!tz.ok) {
        sendJson(res, 400, { ok: false, reason: 'bad-filter', detail: tz.detail });
        return;
    }

    const filters: SearchFilters = filtersFrom(window, params);

    // Count before fetch, so the operator learns the result is 400,000 rows
    // BEFORE waiting for them. Opt-out, because during a burst test the count
    // is a second heavy query for no benefit.
    const wantCount = params.get('count') !== '0';

    const result = await OPS.searchMessages(filters);

    if (!result.ok) {
        // Three refusal shapes, three different meanings, three status codes.
        // A bare 500 for all of them is what makes an operator think the
        // database is down when in fact four searches are already running.
        if (result.reason === 'busy') {
            sendJson(res, 503, {
                ok: false,
                reason: 'busy',
                lane: result.lane,
                inFlight: result.inFlight,
                capacity: result.capacity,
                waitMs: result.waitMs,
                detail: `${result.inFlight} searches are already running, try again in a moment`,
                retriable: true,
            });
            return;
        }
        if (result.reason === 'statement-timeout') {
            sendJson(res, 503, {
                ok: false,
                reason: 'statement-timeout',
                lane: result.lane,
                limitMs: result.limitMs,
                timing: result.timing,
                detail: `the query exceeded the ${result.lane} lane's ${result.limitMs}ms limit - narrow the window or add a device filter`,
                retriable: false,
            });
            return;
        }
        // Every remaining refusal is a 400 carrying its own detail, and the
        // detail is written to say what to CHANGE: window-required,
        // window-too-wide, window-inverted, window-excludes-dates,
        // unindexed-free-text, unindexed-substring, free-text-window.
        sendJson(res, 400, { ok: false, reason: result.reason, detail: result.detail });
        return;
    }

    // THE COUNT, BY TIME (SLICE-LOG-RATE-PLAN.md step 1): one statement gives
    // the total and the bars over the results, so they cannot disagree. A
    // count that was refused or ran out of time leaves both out and says
    // which - until now a missing total was silent, and "200 messages" with
    // no "of" read as all there were.
    let total: string | null = null;
    let countTiming: unknown = null;
    let bars: {
        fromMs: number; toMs: number; startMs: number; sec: number; counts: number[]; via: 'scan' | 'counts';
    } | null = null;
    let countRefused: string | null = null;
    if (wantCount) {
        const counted = await OPS.countMessagesByTime(filters, tz.tzMin);
        if (counted.ok) {
            total = counted.total;
            countTiming = counted.timing;
            bars = {
                // The window the count ran over (after:/before: may have
                // narrowed the one asked for), then the first bar's start
                // and every bar's width and count.
                fromMs: counted.from.getTime(), toMs: counted.to.getTime(),
                startMs: barStartMs(counted.frame, 0), sec: counted.frame.sec, counts: counted.counts,
                // Whether the lines were counted or the counts kept of them
                // were read (sql/slice74.sql). The numbers are the same; a
                // drill that wants to prove so needs to know which it got.
                via: counted.via,
            };
        } else {
            countRefused = counted.reason === 'statement-timeout'
                ? 'counting them ran out of time' : counted.reason === 'busy'
                    ? 'too many searches were running to count them' : 'they could not be counted';
        }
    }

    // ZERO ROWS IS AN ANSWER THAT CAN BE WRONG. An exact host:/app: that
    // matched nothing may be a typo or a habit from the parent's substring
    // behaviour, and "no results" reads as "no logs from that device". If a
    // near miss exists in the same window, name it and name the operator that
    // would have found it. One bounded query, only on the zero-result path.
    const hints: string[] = [];
    if (result.rowCount === 0) {
        const exact = (kind: 'host' | 'app'): string | null => {
            for (const c of filters.clauses ?? []) {
                if (c.kind === kind && c.op === 'exact' && !c.negate) return c.value;
            }
            return null;
        };
        const hostVal = exact('host') ?? filters.host ?? null;
        const appVal = exact('app') ?? filters.app ?? null;
        if (hostVal !== null || appVal !== null) {
            const near = await OPS.uiNearMisses(filters.from, filters.to, hostVal, appVal);
            if (near.ok) {
                const byKind = (k: string): string[] =>
                    near.rows.filter((r) => r.kind === k).map((r) => r.value);
                const h = byKind('host');
                const a = byKind('app');
                // The hint reaches only as far back as the search index
                // (ops.ts nearMissFrom), so a wider search says how far it
                // looked rather than claim the whole window.
                const since = near.rows[0]?.since;
                const where = since !== undefined && since.getTime() > filters.from.getTime()
                    ? `seen since ${since.toISOString().slice(0, 16).replace('T', ' ')} UTC, as far back as the search index reaches,`
                    : 'in this window';
                if (h.length > 0) {
                    hints.push(`no host is exactly "${hostVal}", but ${h.length} ${where} `
                        + `contain it (${h.slice(0, 3).join(', ')}) - try host~${hostVal}`);
                }
                if (a.length > 0) {
                    hints.push(`no app is exactly "${appVal}", but ${a.length} ${where} `
                        + `contain it (${a.slice(0, 3).join(', ')}) - try app~${appVal} with a `
                        + 'host: or ip: filter, which app~ always requires');
                }
            }
        }
    }

    sendJson(res, 200, {
        ok: true,
        window: { from: window.from.toISOString(), to: window.to.toISOString() },
        returned: result.rowCount,
        total,
        ...(bars !== null ? { bars } : {}),
        ...(countRefused !== null ? { countRefused } : {}),
        ...(hints.length > 0 ? { hints } : {}),
        // Wait and execution, always apart. A lane whose wait time is not
        // reported will hide the 20.7s failure again.
        timing: result.timing,
        countTiming,
        rows: result.rows,
    });
}

// --- server ------------------------------------------------------------------

// --- the static shell --------------------------------------------------------
//
// Three files, whitelisted BY NAME - no directory walk, so there is no path
// to traverse. Served without a session, which needs saying against
// ARCHITECTURE.md section 3's "nothing is served unauthenticated": the shell
// contains NO DATA, only markup and the code that asks the APIs for data, and
// the login form has to render before a session can exist. Every byte of
// actual content still arrives through the authenticated /api routes.
//
// Read per request rather than cached: this page changes while the server
// does not, and at UI-development cadence a stale cache costs more than a
// 4KB read costs.
const STATIC_FILES: Record<string, { file: string; type: string }> = {
    '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
    '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
    '/dom.js': { file: 'dom.js', type: 'text/javascript; charset=utf-8' },
    '/parse.js': { file: 'parse.js', type: 'text/javascript; charset=utf-8' },
    '/service-health.js': { file: 'service-health.js', type: 'text/javascript; charset=utf-8' },
    '/alert-page.js': { file: 'alert-page.js', type: 'text/javascript; charset=utf-8' },
    '/charts.js': { file: 'charts.js', type: 'text/javascript; charset=utf-8' },
    '/themes.js': { file: 'themes.js', type: 'text/javascript; charset=utf-8' },
    // Slice 32: the device-type artwork. Served like themes.js and for the
    // same reason - the wall needs it before it has a token, and it contains
    // no data. The allowlist is why adding a file is a decision: shipping
    // the icons without this line rendered every tile iconless with nothing
    // in the log, which is exactly the trade an allowlist makes.
    '/stencils.js': { file: 'stencils.js', type: 'text/javascript; charset=utf-8' },
    '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
    '/wall.css': { file: 'wall.css', type: 'text/css; charset=utf-8' },
    // The mark (2026-09-24): favicon for both pages and the header logo, one
    // file for all three. Sessionless for the same reason as the rest of the
    // shell - a browser asks for it before anyone has signed in.
    '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
    // Its raster copies (2026-09-24), drawn by tools/make-favicons.mjs. The
    // .ico is what every browser requests unprompted at the root, and a 404
    // there is what Firefox remembers as "this origin has no icon" - the
    // globe the operator saw with the SVG answering 200. The apple-touch
    // icon is the head's 180px raster for a home screen.
    '/favicon.ico': { file: 'favicon.ico', type: 'image/x-icon' },
    '/apple-touch-icon.png': { file: 'apple-touch-icon.png', type: 'image/png' },
    // The wall page, sessionless for the SAME reason as the shell and not a
    // new exception: it contains no data. A display cannot log in, so the
    // page has to render before its token is presented - and every byte of
    // board content still arrives through /api/display/board, which refuses
    // without one.
    '/wall.html': { file: 'wall.html', type: 'text/html; charset=utf-8' },
    '/wall.js': { file: 'wall.js', type: 'text/javascript; charset=utf-8' },
    // The wall's pure half, imported by wall.js - sessionless like its
    // importer and for the same reason: it contains no data, only
    // arithmetic. The allowlist is why adding a file is a decision (see
    // stencils.js above, which shipped without its line once and rendered
    // every tile iconless with nothing in the log).
    '/wall-logic.js': { file: 'wall-logic.js', type: 'text/javascript; charset=utf-8' },
};

function serveStatic(res: http.ServerResponse, entry: { file: string; type: string }): void {
    fs.readFile(path.join(HERE, '..', 'public', entry.file), (err, buf) => {
        if (err) {
            sendJson(res, 404, { ok: false, detail: 'static file missing from public/' });
            return;
        }
        res.writeHead(200, {
            'content-type': entry.type,
            'cache-control': 'no-store',
            // Sent on every static surface, not only the two HTML documents:
            // the policy costs nothing on a .js or .css response and this way
            // there is no list of "which files get headers" to fall out of
            // date the day a surface is added.
            ...securityHeaders(tlsPair !== null),
        });
        res.end(buf);
    });
}

// TLS is decided once, here, and a half configuration is a boot failure
// rather than a plaintext surprise (src/http/tls.ts). The request handler
// below is the same either way; the URL base is only ever used for parsing.
let tlsPair: ReturnType<typeof loadTlsPair> = null;
try {
    tlsPair = loadTlsPair(CONFIG.tlsCert, CONFIG.tlsKey);
} catch (err) {
    if (!(err instanceof TlsConfigError)) throw err;
    log(`FATAL ${err.message}`);
    process.exit(1);
}
const SCHEME = tlsPair === null ? 'http' : 'https';
// TLS terminated in-process means every response leaves encrypted, so the
// session cookie defaults to Secure (src/auth/index.ts reads COOKIE_SECURE).
// An explicit setting wins either way: 0 behind a proxy that strips TLS
// before this process, 1 to force it behind one that terminates.
if (tlsPair !== null && process.env.COOKIE_SECURE === undefined) process.env.COOKIE_SECURE = '1';

const server = createWebServer(tlsPair, (req, res) => {
    // A CONSTANT BASE, AND A PARSE THAT CANNOT THROW OUT OF HERE (2026-10-01,
    // review F2). The base was built from the Host header, and this line runs
    // in the request listener itself, outside route() and its catch - so
    // `Host: a b`, or a request target of `//[`, both of which the HTTP parser
    // accepts, threw from new URL and ended the process. Only the path and the
    // query are ever read from this URL, never its host.
    let url: URL;
    try {
        url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
        sendJson(res, 400, { ok: false, detail: 'malformed request target' });
        return;
    }
    // And a Host that is not a host is refused, as HTTP/1.1 requires (RFC
    // 9112 section 3.2) - no longer because anything here would break on it.
    // An absent one is allowed (HTTP/1.0 probes send none), and so is an
    // empty one, which HTTP/1.1 permits.
    const host = req.headers.host;
    if (host !== undefined && host !== '' && !HOST_SHAPE.test(host)) {
        sendJson(res, 400, { ok: false, detail: 'malformed Host header' });
        return;
    }
    const method = req.method ?? 'GET';
    const path = url.pathname;

    const route = async (): Promise<void> => {
        // A PAGE ON ANOTHER ORIGIN CANNOT CHANGE ANYTHING, whatever cookie
        // its request carries (review F12; respond.ts crossSiteRefusal).
        // Before every route, so no route can forget it.
        const crossSite = crossSiteRefusal(req);
        if (crossSite !== null) {
            sendJson(res, 403, { ok: false, detail: crossSite });
            return;
        }
        // INPUT NO ROUTE CAN USE, refused before any route sees it (2026-09-28,
        // the surface sweep - tools/live-surface.mjs). A NUL in a query
        // parameter reached PostgreSQL, which cannot store one, as a 500 on
        // four routes; an id of 20 digits passed every [0-9]+ check and
        // overflowed bigint, a 500 again. Both are refused here once, rather
        // than in each of the sixty routes that would otherwise have to
        // remember.
        for (const v of url.searchParams.values()) {
            if (containsNul(v)) {
                sendJson(res, 400, { ok: false, detail: 'a query parameter contains a NUL character' });
                return;
            }
        }
        for (const seg of path.split('/')) {
            if (/^[0-9]{19,}$/.test(seg) && BigInt(seg) > 9223372036854775807n) {
                sendJson(res, 404, { ok: false, detail: 'no such id' });
                return;
            }
        }
        // A CONTAINER HEALTHCHECK MUST TARGET THIS ROUTE, NOT /api/health.
        //
        // There is no compose file in the repo yet, so this constraint has
        // nowhere else to live, and the person who writes one may not be the
        // person who wrote this.
        //
        // /api/health returns 503 on two conditions a restart cannot fix. It
        // requires a session, so an unauthenticated probe fails permanently.
        // And it degrades when the partition runway runs short - which is an
        // ALERTING condition, not a restart condition.
        //
        // Pointed at /api/health, a healthcheck produces a restart loop that
        // destroys the ingest queue on every cycle while creating exactly zero
        // partitions: the very failure the runway warning exists to prevent,
        // caused by the warning itself. Liveness and health are different
        // questions and only one of them should restart a container.
        //
        // One of exactly TWO unauthenticated routes (/api/health/work is
        // the other, twelve lines down), and both say nothing beyond
        // whether something is working - which is the narrow claim
        // ARCHITECTURE section 3 now makes, having twice been caught
        // making the categorical one.
        //
        // ARCHITECTURE.md section 3 is categorical that nothing is served
        // unauthenticated, and the detailed health report obeys that: lane
        // statistics, heartbeat gaps, ingest counters and cache residency are
        // all behind a session. This returns a bare {ok} and no detail, for
        // container orchestration, which has no session and cannot get one.
        // It reveals only that the port answers, which completing the TCP
        // handshake already revealed.
        if (path === '/api/health/live') {
            sendJson(res, 200, { ok: true });
            return;
        }

        // WORK LIVENESS, which is a different question from process liveness
        // and needs its own probe (slice 46). Sessionless and free, like
        // /live, because an external monitor has no session and must not be
        // able to cost anything.
        //
        // /api/health/live answers "is this process running JavaScript", and
        // it answers it perfectly: one line, no auth, no database, so its
        // latency is a pure event-loop trace. That is exactly the instrument
        // the parent suite needed on a Pi, where a synchronous full-table
        // scan held the thread for 66 seconds and a zero-work endpoint timed
        // out at 48.
        //
        // IT IS BLIND TO THE OPPOSITE FAILURE, which is the one this fork
        // actually hit at 30k. The scheduler starved, 1,472 devices went
        // unpolled and throughput fell 77% - while the box sat at 100% idle
        // with the heartbeat reading worst_ms=4.3 and over_50ms=0. A zero-work
        // probe answered in a millisecond throughout. Nothing that measures
        // whether a process CAN respond will ever notice a process that
        // responds instantly and does nothing.
        //
        // The number that would have caught it was already published and
        // already named the done-when criterion. What was missing was any way
        // for a monitor to see it go wrong - so this says it in the STATUS
        // CODE, because that is what a monitor reads. It is a separate route
        // rather than a status change on /api/health because the UI reads
        // that one and would stop rendering the very panel that explains the
        // problem.
        if (path === '/api/health/work' && method === 'GET') {
            const scan = jobsStats?.jobs.find((j) => j.name === 'alerts:scan') ?? null;
            const verdict = workHealth(collectorStats, CONFIG.pollLagAlarmMs, CONFIG.collectorEnabled, {
                scan, ingest: ingestStats, nowMs: Date.now(), limitMs: CONFIG.dbOutageAlarmMs,
            });
            // The STATUS CODE stays sessionless - it is the whole point of
            // the route (see above): a monitor learns "starved" from a 503.
            // The BODY is operational detail - lag percentiles, concurrency,
            // in-flight counts, a prose diagnosis - and detail is what
            // "nothing is served unauthenticated" is about. For its first
            // week this route shipped the full fleet diagnostic to whoever
            // could reach the port, while the startup banner still called
            // /live the only sessionless route (2026-09-01 review). A
            // session that may read health gets the verdict; everyone else
            // gets the code and a bare {ok}, exactly /live's posture.
            // The session read must not be able to take the route down
            // (AUDIT-2026-09-01 finding 7): validateSession throws when the
            // interactive lane refuses, which is a plausible state during
            // the very starvation this route exists to report - and the
            // route's whole purpose is a status code that survives when the
            // system does not. A tokenless monitor never reaches the
            // database at all; a cookie-carrying browser whose session
            // cannot be read right now degrades to the bare body, which is
            // the safe direction: unreadable means not authorised for
            // detail, never means no answer.
            let detailed = false;
            try {
                const p = await auth.validateSession(auth.tokenFromRequest(req));
                detailed = authorize(p, 'health.read').allowed;
            } catch { /* the bare body is the answer */ }
            sendJson(res, verdict.status,
                detailed ? verdict.body : { ok: verdict.status === 200 });
            return;
        }

        // GET /metrics (easy-win E2): the numbers the workers already push,
        // as OpenMetrics text, behind the endpoint's OWN credential - a
        // bearer token, because a scraper cannot hold a session and
        // Prometheus carries one natively. Unset token = the route does not
        // exist, so a bare deployment exposes nothing new. Zero database
        // work per scrape by construction (the serializer is pure over
        // in-memory snapshots), so a 15s cadence cannot compete with the
        // thing it measures.
        if (path === '/metrics' && method === 'GET') {
            if (CONFIG.metricsToken === '') {
                sendJson(res, 404, { ok: false, detail: 'metrics are off - set METRICS_TOKEN to enable' });
                return;
            }
            // Hash both sides before comparing: timingSafeEqual demands
            // equal lengths, and length itself must not leak.
            const presented = crypto.createHash('sha256')
                .update(req.headers.authorization ?? '').digest();
            const wanted = crypto.createHash('sha256')
                .update(`Bearer ${CONFIG.metricsToken}`).digest();
            if (!crypto.timingSafeEqual(presented, wanted)) {
                sendJson(res, 401, { ok: false, detail: 'metrics needs `authorization: Bearer <METRICS_TOKEN>`' });
                return;
            }
            const threads: HeartbeatStats[] = [hb.stats()];
            if (ingestStats) threads.push(ingestStats.heartbeat);
            if (collectorStats) threads.push(collectorStats.heartbeat);
            if (jobsStats) threads.push(jobsStats.heartbeat);
            const body = serializeMetrics({
                uptimeS: process.uptime(),
                heartbeats: threads,
                collector: collectorStats,
                ingest: ingestStats,
                jobs: jobsStats,
            });
            res.writeHead(200, {
                'content-type': 'application/openmetrics-text; version=1.0.0; charset=utf-8',
                'cache-control': 'no-store',
                ...securityHeaders(tlsPair !== null),
            });
            res.end(body);
            return;
        }

        // The shell (see STATIC_FILES for why it is sessionless).
        const staticEntry = STATIC_FILES[path];
        if (staticEntry !== undefined && method === 'GET') {
            serveStatic(res, staticEntry);
            return;
        }

        // Login is the only other route reachable without a session, by
        // definition. Rate limited per IP inside the handler.
        if (path === '/api/login') {
            if (method !== 'POST') { sendJson(res, 405, { ok: false, detail: 'POST only' }); return; }
            await authRoutes.login(req, res);
            return;
        }

        const sessionToken = auth.tokenFromRequest(req);
        const principal: Principal = await auth.validateSession(sessionToken, () => {
            // The row slid, so the cookie slides with it (review L1). Set as a
            // header now; the route's own writeHead merges with it, and
            // logout's cookie-clearing header replaces it.
            if (sessionToken) res.setHeader('set-cookie', auth.sessionCookie(sessionToken));
        });

        if (path === '/api/logout') {
            if (method !== 'POST') { sendJson(res, 405, { ok: false, detail: 'POST only' }); return; }
            await authRoutes.logout(req, res, principal);
            return;
        }
        if (path === '/api/me' && method === 'GET') {
            authRoutes.me(res, principal);
            return;
        }

        if (path === '/api/health' && method === 'GET') {
            if (!enforce(res, principal, 'health.read')) return;
            await health(res, url.searchParams.get('deep') === '1');
            return;
        }
        if (path === '/api/syslog/search' && method === 'GET') {
            if (!enforce(res, principal, 'syslog.read')) return;
            await search(res, url.searchParams);
            return;
        }
        if (path === '/api/alerts' && method === 'GET') {
            if (!enforce(res, principal, 'alerts.read')) return;
            const open = await OPS.uiOpenAlerts();
            if (!open.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${open.reason})` }); return; }
            const cleared = await OPS.uiRecentCleared(
                Math.min(500, Math.max(1, Math.floor(Number(url.searchParams.get('history') ?? 25)) || 25)));
            if (!cleared.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${cleared.reason})` }); return; }
            // The flap report (easy-win E11) rides the same response: keys
            // that raised and cleared three-plus times today are the churn
            // the hysteresis bands exist to kill, and the cleared history
            // already held the evidence under stable keys. A refusal costs
            // the list, never the page.
            const flapRes = await OPS.alertFlaps();
            const flaps = flapRes.ok ? flapRes.rows : [];
            // TRUE TOTALS ONLY WHEN THE CAP ENGAGED. A full page means the
            // set was larger than UI_PAGE_CAP, and the three numbers the page
            // states as fact - open, crit, undelivered - must then come from
            // the whole set rather than from the slice. Under the cap this
            // costs nothing: the rows ARE the set.
            let counts = {
                total: open.rows.length,
                crits: open.rows.filter((a) => a.severity === 'crit').length,
                owed: open.rows.filter((a) => a.state !== 'pending' && !a.notified_raise).length,
            };
            // `capped` is derived from the TOTAL, not from the row count, so a
            // set of exactly UI_PAGE_CAP does not claim to be truncated.
            let capped = false;
            if (open.rows.length >= UI_PAGE_CAP) {
                const c = await OPS.uiOpenAlertCounts();
                // A refused count does not fail the page. It leaves the page
                // reporting what it can see, which is what it did before.
                if (c.ok && c.rows[0] !== undefined) {
                    counts = c.rows[0];
                    capped = counts.total > open.rows.length;
                }
            }
            // The scan counters mean nothing without their denominators, and
            // a page that TYPED "2 of 3" would go quietly wrong the day
            // someone retunes the config. Same computed-not-typed rule the
            // derived constants live under: the denominator ships from the
            // config the machine itself reads.
            sendJsonGzip(req, res, 200, {
                ok: true,
                open: open.rows,
                flaps,
                // `capped` is what the page renders its honesty from: the list
                // is a slice, the counts are the whole.
                capped,
                openTotal: counts.total,
                openCrits: counts.crits,
                openOwed: counts.owed,
                recentCleared: cleared.rows,
                raiseScans: CONFIG.alertRaiseScans,
                clearScans: CONFIG.alertClearScans,
            });
            return;
        }
        if (path === '/api/alert' && method === 'GET') {
            if (!enforce(res, principal, 'alerts.read')) return;
            const id = url.searchParams.get('id') ?? '';
            // Validated here rather than let a bad id reach `::bigint` and
            // come back as a 503 "store refused" - a typo in a query string
            // is a 400, and calling it a store failure would send whoever
            // reads the health page looking at the database.
            if (!/^[0-9]{1,19}$/.test(id)) {
                sendJson(res, 400, { ok: false, detail: 'id must be a positive integer' });
                return;
            }
            const alert = await OPS.uiAlert(id);
            if (!alert.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${alert.reason})` }); return; }
            if (alert.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such alert' }); return; }
            const history = await OPS.uiAlertHistory(
                id, Math.min(500, Math.max(1, Math.floor(Number(url.searchParams.get('history') ?? 50)) || 50)));
            if (!history.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${history.reason})` }); return; }
            // THRESHOLD PROVENANCE, resolved NOW rather than stored at raise:
            // the row's threshold column is what fired (frozen, honest), and
            // this says which tier answers TODAY - per-entity, host, kind, or
            // default - through the same resolveLevelsInfo the scan uses, so
            // the label cannot drift from the engine. When the two disagree
            // (someone moved the threshold since it fired) the UI says both.
            // Bool-rule kinds carry no threshold, but if-down DOES answer
            // "is this muted?" - it used to be skipped here, so a muted link
            // alert aged out with no word on this page about why (2026-09-23).
            // device-down keys by host, not code, and stays out; a lookup
            // failure degrades to no line, never a 500, because provenance is
            // garnish on a page that must render.
            const a = alert.rows[0];
            let provenance: Record<string, unknown> = {};
            if (a.code !== null && a.kind !== 'device-down' && a.kind !== 'event') {
                try {
                    let cfg = loadRulesConfig();
                    const orows = await OPS.thresholdOverrides('interactive');
                    if (orows.ok) cfg = mergeOverrides(cfg, orows.rows);
                    const info = resolveRuleInfo(
                        buildOverrideIndex(cfg.overrides), cfg, a.kind, a.code, a.host, a.entity_name);
                    // THE LAPTOP-OR-UPS HINT, and it is deliberately a HINT.
                    // A state sensor reading 1 raises crit by default, which
                    // is right for a UPS on battery and wrong for a laptop
                    // that is simply undocked. Mainline shipped a
                    // discriminator for this - suppress the default on hosts
                    // reporting both a battery and a filesystem, since no UPS
                    // has a filesystem - and then REVERSED it, because a
                    // server reporting its own UPS through its own agent is
                    // byte-for-byte a laptop in the feed. Those are the
                    // machines the alarm exists for.
                    //
                    // The asymmetry decides it: alerting on an unplugged
                    // laptop is noise - visible, annoying, one override away.
                    // Silencing a UPS-backed server is absence. A rule that
                    // cannot separate two cases must fail toward the noisy
                    // one. So the classifier stays, the decision goes: the
                    // machine reports what it noticed and the operator says
                    // what it means, one click, next to the control that
                    // does it.
                    if (a.kind === 'state') {
                        const shape = await OPS.deviceBatteryShape(String(a.host ?? ''));
                        if (shape.ok && shape.rows[0]?.battery_host === true) {
                            provenance.battery_host = true;
                        }
                    }
                    if (info.source !== 'none') {
                        const now = info.levels === null ? null
                            : (a.severity === 'crit' ? info.levels.crit : info.levels.warn);
                        provenance = {
                            ...provenance,
                            threshold_source: info.source,
                            threshold_muted: info.muted,
                            threshold_now: now,
                            // (The E8 wedge detector lived here until alerts-F3
                            // was fixed on 2026-09-30: a loosened rule no longer
                            // holds an alert open - hysteresis.ts
                            // clearBandThreshold. The provenance line above
                            // already shows the threshold then and now.)
                        };
                        // WHERE IT CLEARS (2026-11-24): an open alert with
                        // levels says the line its reading has to pass and
                        // whether the reading is held short of it now - a
                        // disk at 89.5% against 90 sat open for hours with
                        // the level and the counter on its page and not the
                        // 87 it had to get under. Not for a muted rule,
                        // whose alert leaves another way.
                        if (info.levels !== null && !info.muted && (a.state === 'active' || a.state === 'clearing')) {
                            const clear = clearLine(a.kind, a.threshold, info.levels, a.value);
                            if (clear !== null) provenance = { ...provenance, clear };
                        }
                    }
                } catch { /* garnish - the page renders without it */ }
            }
            // A GROUP alert (slice 55) names its members as they stand now:
            // the page is where an operator acts on "6 of 10 down", and the
            // six are the answer to "which". Garnish like provenance - a
            // refused lookup leaves the list off, never the page.
            let group: Record<string, unknown> | null = null;
            const gk = a.kind === GROUP_KIND ? parseGroupKey(a.alert_key) : null;
            if (gk !== null) {
                const m = await OPS.groupMembers('interactive', gk.axis, gk.value).catch(() => null);
                if (m !== null && m.ok) {
                    group = {
                        axis: gk.axis, value: gk.value, minDown: m.rows[0]?.min_down ?? null,
                        members: m.rows.map((x) => ({ name: x.name, status: x.st, device: x.device })),
                    };
                }
            }
            // THE SAME TIME, NIGHT AFTER NIGHT (src/alerts/window-offer.ts):
            // what this alert's raises over the last week say - said from
            // three nights near one time, with a repeating window on its
            // device offered from five of the last seven. Asked for with
            // `tz`, the zone the page is read in, which is the zone a window
            // made from that page is kept in. Garnish like the rest: a
            // refused read leaves the line off, never the page.
            let pattern: WindowPattern | null = null;
            const patternTz = url.searchParams.get('tz');
            const patternZone = patternTz !== null && isTimeZone(patternTz) ? await zones.resolve(patternTz) : null;
            if (patternZone !== null && patternZone.ok) {
                try {
                    const raises = await OPS.alertKeyRaises(a.alert_key, patternZone.zone, OFFER_DAYS);
                    if (raises.ok) {
                        const rows: KeyRaise[] = raises.rows.map((r) => ({
                            day: r.day, minute: r.minute, openS: r.open_s, covered: r.covered === true,
                        }));
                        pattern = windowPattern(rows, a.host);
                        // A window already holds it: name the ones its device has.
                        if (pattern !== null && pattern.state === 'held' && a.host !== null) {
                            const s = await OPS.deviceSchedules(a.host);
                            if (s.ok && s.rows.length > 0) {
                                pattern = windowPattern(rows, a.host, s.rows.map((x) =>
                                    `${describeRepeat(x.days, x.start_time, x.minutes)}${x.scope === 'device' ? '' : ` (its ${x.scope}, ${x.target})`}`));
                            }
                        }
                    }
                } catch { /* garnish - the page renders without it */ }
            }
            sendJson(res, 200, {
                ok: true, alert: { ...a, ...provenance, ...(group ? { group } : {}) }, history: history.rows, pattern,
            });
            return;
        }
        // ACKNOWLEDGE (slice 62): "I am on this", with an optional note. The
        // alert stays active and visible and clears on its own; renotify
        // skips it. Undone with /api/alerts/unack. Both audited, naming the
        // alert, because "who said they had it" is the question this answers.
        if ((path === '/api/alerts/ack' || path === '/api/alerts/unack') && method === 'POST') {
            if (!enforce(res, principal, 'alert.ack')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const id = String(body.id ?? '').trim();
            if (!/^[0-9]{1,19}$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id must be a positive integer' }); return; }
            const ack = path === '/api/alerts/ack';
            const by = principal.kind === 'user' ? principal.username : 'unknown';
            const note = ack && typeof body.note === 'string' && body.note.trim() !== ''
                ? body.note.trim().slice(0, ACK_NOTE_MAX) : null;
            const w = ack ? await OPS.ackAlert(id, by, note) : await OPS.unackAlert(id);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) {
                // Say which: a missing id is a 404, a cleared alert or one
                // nobody acknowledged is a 409 - the page offers the button
                // on what it saw, and the alert may have moved since.
                const seen = await OPS.uiAlert(id);
                const row = seen.ok ? seen.rows[0] : undefined;
                if (row === undefined) { sendJson(res, 404, { ok: false, detail: 'no such alert' }); return; }
                sendJson(res, 409, {
                    ok: false,
                    detail: row.state === 'cleared' ? 'this alert has cleared - there is nothing left to acknowledge'
                        : 'this alert is not acknowledged',
                });
                return;
            }
            await auth.audit(principal, ack ? 'alert.ack' : 'alert.unack', w.rows[0]!.label,
                { id, ...(note !== null ? { note } : {}) }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true,
                detail: ack ? `acknowledged by ${by} - renotify stops for this alert; it stays open until it clears`
                    : 'acknowledgement removed - renotify applies again',
            });
            return;
        }
        if (path === '/api/devices' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const devices = await OPS.uiDevices();
            if (!devices.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${devices.reason})` }); return; }
            // Same rule as /api/alerts: the true count only when the cap ran.
            let total = devices.rows.length;
            let devCapped = false;
            if (devices.rows.length >= UI_PAGE_CAP) {
                const c = await OPS.uiDeviceCount();
                if (c.ok && c.rows[0] !== undefined) {
                    total = c.rows[0].total;
                    devCapped = total > devices.rows.length;
                }
            }
            sendJsonGzip(req, res, 200, { ok: true, devices: devices.rows, capped: devCapped, total });
            return;
        }
        // The U3 events lane (slice 9). Behind alerts.read because that is
        // the page it renders on: a viewer who may read alerts may read the
        // transitions that explain them.
        if (path === '/api/reachability/events' && method === 'GET') {
            if (!enforce(res, principal, 'alerts.read')) return;
            const events = await OPS.reachEvents();
            if (!events.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${events.reason})` }); return; }
            sendJson(res, 200, { ok: true, events: events.rows });
            return;
        }
        // One entity's history, for the drill-down charts. The SOURCE is
        // chosen by range, not by preference: raw samples inside the raw
        // retention horizon where per-poll detail exists, the rollup beyond
        // it where raw has already aged out. A chart that silently ran off
        // the end of raw retention and drew a flat line would be the worst
        // of both.
        if (path === '/api/entity/history' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const code = url.searchParams.get('code') ?? '';
            if (code === '') { sendJson(res, 400, { ok: false, detail: 'code is required' }); return; }
            const hours = Math.min(24 * 90, Math.max(1, Number(url.searchParams.get('hours')) || 24));
            const to = new Date();
            const from = new Date(to.getTime() - hours * 3600_000);
            // Raw while the window fits inside raw retention with a day of
            // margin; the rollup beyond. Bucket sized to keep the point count
            // near 300 whatever the range - a chart 860px wide cannot show
            // 2,880 points and a browser should not be asked to hold them.
            const useRaw = hours <= Math.max(1, CONFIG.rawRetentionDays - 1) * 24;
            const bucketSec = useRaw
                ? Math.max(60, Math.round(hours * 3600 / 300 / 60) * 60)
                : 3600;
            const [r, step] = await Promise.all([
                useRaw ? OPS.entityHistoryRaw(code, bucketSec, from, to) : OPS.entityHistoryHourly(code, from, to),
                OPS.entityStep(code),
            ]);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            sendJson(res, 200, {
                ok: true,
                from: Math.floor(from.getTime() / 1000),
                to: Math.floor(to.getTime() / 1000),
                bucketSec,
                // How often the entity is meant to have a reading, so the
                // chart can tell a slow cadence from an outage (OPS.entityStep).
                // Null when it could not be read: the chart then judges by the
                // bucket alone, as before.
                stepSec: step.ok ? (step.rows[0]?.step_s ?? null) : null,
                // NAMED, so the chart can say which it is drawing rather than
                // leaving an operator to wonder why yesterday looks smoother
                // than this morning.
                source: useRaw ? 'raw samples' : 'hourly rollup',
                // [ts, v0, v1, v2, v3, v4, v5, status, m0?, m1?] - the sample
                // row's own column order, so a reader comparing this against
                // the schema is not translating. m0/m1 are each point's
                // MAXIMA, and the client draws a worst line when they are
                // there. Rollup rows carry them always; raw rows only where a
                // bucket blends more than two readings (2026-10-22) - 24 h
                // and longer for a 30 s poll. Before, only the 30-day view
                // had them, while 24 h to 7 d averaged up to 68 polls a point
                // and showed no peak at all; at 6 h a point is one or two
                // readings, and a worst line would sit on the average.
                points: r.rows.map((p) => [
                    Number(p.b), p.v0, p.v1, p.v2, p.v3, p.v4, p.v5, p.st,
                    ...(!useRaw || bucketSec > 2 * ((step.ok ? step.rows[0]?.step_s : null) ?? 30)
                        ? [p.m0 ?? null, p.m1 ?? null] : []),
                ]),
            });
            return;
        }
        // SNMP round-trip history for one device - the responsiveness line's
        // chart. Raw samples only (the rollup carries no rtt), so the range
        // is clamped to raw retention and the payload names its source; a
        // 30-day request against 2-day retention draws what exists rather
        // than pretending. Ping history is NOT here: only transitions are
        // recorded for reach, and inventing a series from them would be the
        // chart lying. If ping rtt earns a history it earns a write path
        // first.
        // THE DEVICE TIMELINE (IDEAS-2026-10-15 item 4): its alerts, ping
        // changes, restarts, maintenance and - for a role that may read the
        // audit trail - the changes people made to it, newest first, one
        // statement (OPS.deviceTimeline). Also drawn on its charts.
        if (path === '/api/device/timeline' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const name = url.searchParams.get('name') ?? '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            const hours = Math.min(TIMELINE_MAX_HOURS, Math.max(1, Math.floor(Number(url.searchParams.get('hours')) || 24)));
            const withAudit = authorize(principal, 'audit.read').allowed;
            const to = new Date();
            const r = await OPS.deviceTimeline(name, hours, withAudit, TIMELINE_ROWS);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            sendJson(res, 200, {
                ok: true, device: name, hours,
                from: Math.floor((to.getTime() - hours * 3600_000) / 1000), to: Math.floor(to.getTime() / 1000),
                // Said, so the page can say the audit lines are not missing
                // but not this role's to see.
                audit: withAudit,
                capped: r.rows.length >= TIMELINE_ROWS,
                events: r.rows,
            });
            return;
        }
        // HOW MUCH THIS DEVICE LOGS (sql/slice74.sql; SLICE-LOG-RATE-PLAN
        // step 2): the lines received from its address in the last five
        // minutes, and the last 24 hours as bars cut the way the Logs
        // page's are, so a bar here opens the Logs page on its lines. Log
        // data, so it asks what the Logs page asks. The few minutes are the
        // log-rate rule's window and its reading of it (step 3), so the
        // number here is the one a level is judged against.
        if (path === '/api/device/logs' && method === 'GET') {
            if (!enforce(res, principal, 'syslog.read')) return;
            const name = url.searchParams.get('name') ?? '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            const tz = parseTzMin(url.searchParams.get('tzmin'));
            if (!tz.ok) { sendJson(res, 400, { ok: false, detail: tz.detail }); return; }
            const now = Date.now();
            // From a whole minute: the counts are by the minute, and a
            // minute cut in half by the window's start has no half.
            const from = new Date(ceilMinute(now - 24 * 3_600_000));
            const to = new Date(now);
            const frame = barFrame(from, to, tz.tzMin);
            // "The last five minutes", as the log-rate rule reads them
            // (alerts/lograte.ts windowLines): this minute so far, the whole
            // ones before it, and a share of the minute the window is leaving.
            const windowMin = logRateWindow(CONFIG.logRateWindowMin);
            const lastFrom = new Date(minuteOf(now) - (windowMin - 1) * MINUTE_MS);
            const r = await OPS.deviceLogCounts(name, from, to, frame.sec, tz.tzMin * 60, lastFrom);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const address = r.rows.find((x) => x.k === 'address')?.b ?? null;
            if (address === null) { sendJson(res, 404, { ok: false, detail: `no device is named "${name}"` }); return; }
            const filled = fillBars(frame, r.rows.filter((x) => x.k === 'bar')
                .map((x) => ({ b: x.b ?? '', n: x.n ?? '0' })));
            sendJson(res, 200, {
                ok: true, device: name, address,
                windowMin,
                windowLines: windowLines(
                    Number(r.rows.find((x) => x.k === 'last')?.n ?? 0),
                    Number(r.rows.find((x) => x.k === 'oldest')?.n ?? 0),
                    (now - minuteOf(now)) / 1000),
                total: filled.total,
                bars: {
                    fromMs: from.getTime(), toMs: to.getTime(),
                    startMs: barStartMs(frame, 0), sec: frame.sec, counts: filled.counts,
                },
            });
            return;
        }
        if (path === '/api/device/rtt' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const name = url.searchParams.get('name') ?? '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            const rawCapH = Math.max(1, CONFIG.rawRetentionDays) * 24;
            const hours = Math.min(rawCapH, Math.max(1, Number(url.searchParams.get('hours')) || 24));
            const bucketSec = Math.max(60, Math.round(hours * 3600 / 300 / 60) * 60);
            const to = new Date();
            const from = new Date(to.getTime() - hours * 3600_000);
            const r = await OPS.deviceRttSeries(name, hours, bucketSec);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            // PING RIDES THE SAME CHART (slice 36). Two instruments, one
            // picture: SNMP round-trip says how slow the AGENT is, ICMP says
            // how slow the PATH is, and an operator staring at a spike wants
            // to know which - a device whose agent crawls while its ping is
            // flat is a different fault from one where both climb. A
            // ping-only device simply has no SNMP line, and that is the
            // whole of its special-casing.
            const p = await OPS.pingSeries(name, hours, bucketSec);
            if (!p.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${p.reason})` }); return; }
            sendJson(res, 200, {
                ok: true,
                from: Math.floor(from.getTime() / 1000),
                to: Math.floor(to.getTime() / 1000),
                bucketSec,
                source: `SNMP from raw samples (kept ${CONFIG.rawRetentionDays} day(s)), `
                    + `ping from its own history (kept ${CONFIG.pingHistoryDays} day(s))`,
                points: r.rows.map((x) => [Number(x.b), x.med_ms, x.max_ms]),
                // [ts, median, worst, lossPercent] - loss comes free from the
                // same scan, because a probe that missed is a null row rather
                // than an absent one.
                ping: p.rows.map((x) => [
                    Number(x.b), x.med_ms, x.max_ms,
                    x.sent !== null && x.sent > 0 ? Math.round(((x.lost ?? 0) / x.sent) * 100)
                        : x.n > 0 ? Math.round((x.misses / x.n) * 100) : null,
                ]),
            });
            return;
        }
        // --- the Dashboard's top lists (2026-09-25, operator) ----------------
        //
        // Top 10 interfaces received, transmitted, and by errors plus
        // discards; top 10 CPU and memory - over 6 hours, 24 hours or 7 days,
        // each with the previous window's figure for the trend. Everyone who
        // can read devices can read this: it is the same data as the charts,
        // summed. One answer per window per rollup hour, computed once and
        // warmed in the background (DASHBOARD_WARM_IDLE_MS says why).
        if (path === '/api/dashboard' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const hours = parseWindowHours(url.searchParams.get('window'));
            if (hours === null) {
                sendJson(res, 400, { ok: false, detail: `window must be one of ${DASHBOARD_WINDOWS.join(', ')} hours` });
                return;
            }
            const f = await OPS.rollupFrontier();
            if (!f.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${f.reason})` }); return; }
            const through = f.rows[0]?.through_ts ?? null;
            if (through === null) {
                sendJson(res, 200, { ok: true, window: null, rx: [], tx: [], errs: [], cpu: [], mem: [],
                    detail: 'the hourly rollup has not completed an hour yet - the lists appear after it does' });
                return;
            }
            const hiMs = Math.floor(new Date(through).getTime() / 3600_000) * 3600_000;
            dashboardLastAsked = Date.now();
            const answer = await dashboards.answer(hours, hiMs);
            if (!answer.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${answer.reason})` }); return; }
            sendJson(res, 200, answer.body);
            // The windows not yet computed for this hour, in the background,
            // so the next switch finds its answer waiting.
            warmDashboards(hiMs);
            return;
        }
        // --- the interface traffic report (2026-09-25, operator) -------------
        //
        // "How much did this ISP link carry this month": chosen interfaces,
        // a calendar range in the operator's time zone, one line per
        // interface-day plus a total per interface - GB in and out, peak
        // Mbps each way, and the coverage that says how much of the period
        // the samples saw. JSON for the page, CSV for the spreadsheet (every
        // cell formula-guarded: interface descriptions are device text).
        if (path === '/api/report/traffic' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const codes = [...new Set((url.searchParams.get('codes') ?? '').split(',')
                .map((c) => c.trim()).filter((c) => c !== ''))];
            if (codes.length === 0 || codes.length > REPORT_MAX_INTERFACES
                || codes.some((c) => !/^[A-Za-z0-9_-]{1,64}$/.test(c))) {
                sendJson(res, 400, { ok: false, detail: `codes: 1 to ${REPORT_MAX_INTERFACES} interface codes, comma separated` });
                return;
            }
            const fromDay = url.searchParams.get('from');
            const toDay = url.searchParams.get('to');
            if (!isDay(fromDay) || !isDay(toDay) || fromDay > toDay) {
                sendJson(res, 400, { ok: false, detail: 'from and to must be dates (YYYY-MM-DD), from not after to' });
                return;
            }
            if ((Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000 > REPORT_MAX_DAYS) {
                sendJson(res, 400, { ok: false, detail: `a report covers at most ${REPORT_MAX_DAYS} days` });
                return;
            }
            const tz = url.searchParams.get('tz') ?? 'UTC';
            if (!isTimeZone(tz)) { sendJson(res, 400, { ok: false, detail: 'tz must be a time zone name, e.g. America/Chicago' }); return; }
            const zone = await queryZone(res, tz);
            if (zone === null) return;
            const csv = url.searchParams.get('format') === 'csv';
            const f = await OPS.rollupFrontier();
            if (!f.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${f.reason})` }); return; }
            const frontier = f.rows[0]?.through_ts ?? null;
            const r = frontier === null ? null : await OPS.trafficReport(codes, fromDay, toDay, zone, new Date(frontier));
            if (r !== null && !r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const lines = reportLines(r === null ? [] : r.rows);
            if (csv) {
                res.writeHead(200, {
                    'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff',
                    'content-disposition': `attachment; filename="rscanvas-traffic-${fromDay}-to-${toDay}.csv"`,
                    'cache-control': 'no-store',
                });
                res.end(reportCsv(lines));
                return;
            }
            const found = new Set((r?.rows ?? []).map((x) => x.code));
            sendJson(res, 200, {
                ok: true, from: fromDay, to: toDay, tz,
                through: frontier === null ? null : new Date(frontier).toISOString(),
                lines,
                // Codes that matched no interface: said, not silently dropped.
                missing: codes.filter((c) => !found.has(c)),
            });
            return;
        }
        if (path === '/api/report/services' && method === 'GET') {
            // The services report (SLICE-SERVICE-VIEWS-PLAN step 3): one kind of
            // check per report, its days and a pooled total per check, from the
            // hourly rollup - the interface report's shape and limits, with
            // the arithmetic in src/reports/services.ts.
            if (!enforce(res, principal, 'devices.read')) return;
            const kind = parseReportKind(url.searchParams.get('kind'));
            if (kind === null) { sendJson(res, 400, { ok: false, detail: 'kind is voice, bandwidth or web' }); return; }
            const rawCodes = url.searchParams.get('codes');
            const codes = rawCodes === null || rawCodes.trim() === '' ? null
                : [...new Set(rawCodes.split(',').map((c) => c.trim()).filter((c) => c !== ''))];
            if (codes !== null && (codes.length > REPORT_MAX_CHECKS || codes.some((c) => !/^[A-Za-z0-9_-]{1,64}$/.test(c)))) {
                sendJson(res, 400, { ok: false, detail: `codes: up to ${REPORT_MAX_CHECKS} check codes, comma separated, or none for every check of the kind` });
                return;
            }
            const fromDay = url.searchParams.get('from');
            const toDay = url.searchParams.get('to');
            if (!isDay(fromDay) || !isDay(toDay) || fromDay > toDay) {
                sendJson(res, 400, { ok: false, detail: 'from and to must be dates (YYYY-MM-DD), from not after to' });
                return;
            }
            if ((Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000 > REPORT_MAX_DAYS) {
                sendJson(res, 400, { ok: false, detail: `a report covers at most ${REPORT_MAX_DAYS} days` });
                return;
            }
            const tz = url.searchParams.get('tz') ?? 'UTC';
            if (!isTimeZone(tz)) { sendJson(res, 400, { ok: false, detail: 'tz must be a time zone name, e.g. America/Chicago' }); return; }
            const zone = await queryZone(res, tz);
            if (zone === null) return;
            const f = await OPS.rollupFrontier();
            if (!f.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${f.reason})` }); return; }
            const frontier = f.rows[0]?.through_ts ?? null;
            const r = frontier === null ? null
                : await OPS.serviceReport([...REPORT_KINDS[kind]], codes, fromDay, toDay, zone, new Date(frontier));
            if (r !== null && !r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const lines = serviceLines(kind, r === null ? [] : r.rows);
            if (url.searchParams.get('format') === 'csv') {
                res.writeHead(200, {
                    'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff',
                    'content-disposition': `attachment; filename="rscanvas-${kind}-${fromDay}-to-${toDay}.csv"`,
                    'cache-control': 'no-store',
                });
                res.end(serviceCsv(kind, lines));
                return;
            }
            const found = new Set((r?.rows ?? []).map((x) => x.code));
            sendJson(res, 200, {
                ok: true, kind, from: fromDay, to: toDay, tz,
                through: frontier === null ? null : new Date(frontier).toISOString(),
                columns: SERVICE_COLUMNS[kind], lines,
                // Codes that matched no check of this kind: said, not silently dropped.
                missing: codes === null ? [] : codes.filter((c) => !found.has(c)),
            });
            return;
        }
        if (path === '/api/report/availability' && method === 'GET') {
            // THE AVAILABILITY REPORT (IDEAS-2026-10-15 item 8): every device
            // probed in the period, or pooled by location or application -
            // the share of minute probes answered, how much of the period
            // was measured, the outages from the ten-second sweep, and what
            // fell inside maintenance kept apart. Arithmetic in
            // src/reports/availability.ts; the other reports' limits.
            if (!enforce(res, principal, 'devices.read')) return;
            const group = parseAvailabilityGroup(url.searchParams.get('group'));
            if (group === null) { sendJson(res, 400, { ok: false, detail: 'group is device, location or application' }); return; }
            const fromDay = url.searchParams.get('from');
            const toDay = url.searchParams.get('to');
            if (!isDay(fromDay) || !isDay(toDay) || fromDay > toDay) {
                sendJson(res, 400, { ok: false, detail: 'from and to must be dates (YYYY-MM-DD), from not after to' });
                return;
            }
            if ((Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000 > REPORT_MAX_DAYS) {
                sendJson(res, 400, { ok: false, detail: `a report covers at most ${REPORT_MAX_DAYS} days` });
                return;
            }
            const tz = url.searchParams.get('tz') ?? 'UTC';
            if (!isTimeZone(tz)) { sendJson(res, 400, { ok: false, detail: 'tz must be a time zone name, e.g. America/Chicago' }); return; }
            const zone = await queryZone(res, tz);
            if (zone === null) return;
            const f = await OPS.pingRollupFrontier();
            if (!f.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${f.reason})` }); return; }
            const frontier = f.rows[0]?.through_ts ?? null;
            const r = frontier === null ? null : await OPS.availabilityReport(fromDay, toDay, zone, new Date(frontier));
            if (r !== null && !r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const lines = availabilityLines(r === null ? [] : r.rows, group);
            if (url.searchParams.get('format') === 'csv') {
                res.writeHead(200, {
                    'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff',
                    'content-disposition': `attachment; filename="rscanvas-availability-${group}-${fromDay}-to-${toDay}.csv"`,
                    'cache-control': 'no-store',
                });
                res.end(availabilityCsv(lines, group));
                return;
            }
            sendJson(res, 200, {
                ok: true, group, from: fromDay, to: toDay, tz,
                through: frontier === null ? null : new Date(frontier).toISOString(),
                lines,
                transient: leftOutTransient(r === null ? [] : r.rows),
            });
            return;
        }
        if (path === '/api/report/alerts' && method === 'GET') {
            // THE ALERTS REPORT (IDEAS-2026-10-15 item 5's companion, and
            // IDEAS-2026-11-12's "what a window held"): every alert raised
            // in the period, by alert, device or kind, noisiest first - how
            // often it raised, whether its raise was sent or a maintenance
            // window held it, the messages it cost, how long it lasts and
            // whether it keeps the same time of day. Arithmetic in
            // src/reports/alerts.ts; the other reports' limits, and the
            // alerts page's right, since it is that page's history summed.
            if (!enforce(res, principal, 'alerts.read')) return;
            const group = parseAlertsGroup(url.searchParams.get('group'));
            if (group === null) { sendJson(res, 400, { ok: false, detail: 'group is alert, device or kind' }); return; }
            const fromDay = url.searchParams.get('from');
            const toDay = url.searchParams.get('to');
            if (!isDay(fromDay) || !isDay(toDay) || fromDay > toDay) {
                sendJson(res, 400, { ok: false, detail: 'from and to must be dates (YYYY-MM-DD), from not after to' });
                return;
            }
            if ((Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000 > REPORT_MAX_DAYS) {
                sendJson(res, 400, { ok: false, detail: `a report covers at most ${REPORT_MAX_DAYS} days` });
                return;
            }
            const tz = url.searchParams.get('tz') ?? 'UTC';
            if (!isTimeZone(tz)) { sendJson(res, 400, { ok: false, detail: 'tz must be a time zone name, e.g. America/Chicago' }); return; }
            const zone = await queryZone(res, tz);
            if (zone === null) return;
            const r = await OPS.alertsReport(fromDay, toDay, zone, REPORT_MAX_INCIDENTS + 1, CONFIG.alertRetentionDays);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rows.length > REPORT_MAX_INCIDENTS) {
                // Never a short report that reads as a whole one.
                sendJson(res, 400, { ok: false, detail: `more than ${REPORT_MAX_INCIDENTS.toLocaleString('en-US')} alerts were raised in this period - choose a shorter one` });
                return;
            }
            const lines = alertsLines(r.rows, group);
            if (url.searchParams.get('format') === 'csv') {
                res.writeHead(200, {
                    'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff',
                    'content-disposition': `attachment; filename="rscanvas-alerts-${group}-${fromDay}-to-${toDay}.csv"`,
                    'cache-control': 'no-store',
                });
                res.end(alertsCsv(lines, group));
                return;
            }
            sendJson(res, 200, { ok: true, group, from: fromDay, to: toDay, tz, lines, totals: alertsTotals(r.rows) });
            return;
        }
        if (path === '/api/report/hardware' && method === 'GET') {
            // THE HARDWARE REPORT (slice 78, PATH-TO-BETA2 item 7): every
            // device with its model, its serial number and what it runs -
            // the agent's values, or the ones an operator typed, which win
            // (src/reports/hardware.ts). Not a period's report: it is what
            // is known now. `q` filters it, for the page and the CSV alike.
            //
            // TWO RIGHTS. Reading it is devices.read. The CSV is
            // hardware.export - operator and up - and each one is an audit
            // row with the count and the filter: the logs' split, for the
            // one file here that holds every serial number.
            const csv = url.searchParams.get('format') === 'csv';
            if (!enforce(res, principal, csv ? 'hardware.export' : 'devices.read')) return;
            const q = (url.searchParams.get('q') ?? '').slice(0, 200);
            const r = await OPS.hardwareReport();
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const all = hardwareLines(r.rows);
            const lines = filterLines(all, q);
            if (csv) {
                await auth.audit(principal, 'hardware.export', q.trim() === '' ? 'all' : `filter:${q.trim()}`,
                    { rows: lines.length, of: all.length }, inetOrNull(clientIp(req)));
                res.writeHead(200, {
                    'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff',
                    'content-disposition': `attachment; filename="rscanvas-hardware-${new Date().toISOString().slice(0, 10)}.csv"`,
                    'cache-control': 'no-store',
                });
                res.end(hardwareCsv(lines));
                return;
            }
            const summary = hardwareSummary(lines);
            sendJson(res, 200, { ok: true, q, of: all.length, lines, summary, words: summaryWords(summary) });
            return;
        }
        // --- event alert rules (slice 10) ----------------------------------
        // --- group alerts (slice 55) ------------------------------------------
        //
        // Every location and application with its counts, and the rule for
        // each that has one (a rule for a group that no longer has devices is
        // listed too, so it can be switched off). Read with the event rules'
        // right; written with theirs.
        if (path === '/api/group-alerts' && method === 'GET') {
            if (!enforce(res, principal, 'alertrule.read')) return;
            const [groups, rules] = await Promise.all([OPS.groupHealth(), OPS.groupAlertRules()]);
            if (!groups.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${groups.reason})` }); return; }
            if (!rules.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${rules.reason})` }); return; }
            const byKey = new Map(rules.rows.map((r) => [JSON.stringify([r.axis, r.value]), r]));
            const out: Array<Record<string, unknown>> = [];
            for (const g of groups.rows) {
                if (g.value === null) continue;   // "no location" is not a group a rule can name
                const r = byKey.get(JSON.stringify([g.axis, g.value]));
                byKey.delete(JSON.stringify([g.axis, g.value]));
                out.push({
                    axis: g.axis, value: g.value, up: g.up, down: g.down, other: g.other,
                    enabled: r?.enabled ?? false, thresholdPct: r?.threshold_pct ?? 50, minDown: r?.min_down ?? 3,
                    hasRule: r !== undefined,
                });
            }
            // OUTSIDE SERVICES (slice 59): one more row, over the service
            // checks marked outside rather than a group's devices. Shown
            // once there is an outside check or a rule, so a fleet with no
            // checks is not offered a group with nothing in it.
            const outsideKey = JSON.stringify(['outside', OUTSIDE_VALUE]);
            const outsideRule = byKey.get(outsideKey);
            byKey.delete(outsideKey);
            const oc = await OPS.outsideCheckCounts();
            const counts = oc.ok ? oc.rows[0] : undefined;
            if (outsideRule !== undefined || (counts !== undefined && counts.up + counts.down + counts.other > 0)) {
                out.push({
                    axis: 'outside', value: OUTSIDE_VALUE,
                    up: counts?.up ?? 0, down: counts?.down ?? 0, other: counts?.other ?? 0,
                    enabled: outsideRule?.enabled ?? false, thresholdPct: outsideRule?.threshold_pct ?? 50,
                    minDown: outsideRule?.min_down ?? 3, hasRule: outsideRule !== undefined,
                });
            }
            for (const r of byKey.values()) {
                out.push({
                    axis: r.axis, value: r.value, up: 0, down: 0, other: 0,
                    enabled: r.enabled, thresholdPct: r.threshold_pct, minDown: r.min_down, hasRule: true, gone: true,
                });
            }
            sendJson(res, 200, { ok: true, groups: out });
            return;
        }
        if (path === '/api/group-alerts' && method === 'POST') {
            if (!enforce(res, principal, 'alertrule.write')) return;
            const body = await readBodyOr400(req, res);
            if (body === null) return;
            const axis = body.axis === 'location' || body.axis === 'application' || body.axis === 'outside' ? body.axis : null;
            const value = typeof body.value === 'string' ? body.value.trim() : '';
            const pct = Number(body.thresholdPct);
            const minDown = Number(body.minDown);
            if (axis === null) { sendJson(res, 400, { ok: false, detail: 'axis must be location, application or outside' }); return; }
            // The outside-services group has one value, not a name the
            // operator chose (slice 59).
            if (axis === 'outside' && value !== OUTSIDE_VALUE) {
                sendJson(res, 400, { ok: false, detail: `the outside group's value is ${OUTSIDE_VALUE}` });
                return;
            }
            if (value === '' || value.length > 200) { sendJson(res, 400, { ok: false, detail: 'value must name a group (1 to 200 characters)' }); return; }
            if (!Number.isInteger(pct) || pct < 1 || pct > 100) { sendJson(res, 400, { ok: false, detail: 'thresholdPct must be a whole percent, 1 to 100' }); return; }
            if (!Number.isInteger(minDown) || minDown < 1 || minDown > 100000) { sendJson(res, 400, { ok: false, detail: 'minDown must be a whole number, at least 1' }); return; }
            const enabled = body.enabled === true;
            const w = await OPS.setGroupAlertRule(axis, value, enabled, pct, minDown, principal.kind === 'user' ? principal.username : 'unknown');
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            await auth.audit(principal, 'grouprule.set', `${axis}:${value}`,
                { enabled, thresholdPct: pct, minDown }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, rule: w.rows[0] });
            return;
        }

        if (path === '/api/alert-rules' && method === 'GET') {
            if (!enforce(res, principal, 'alertrule.read')) return;
            const rules = await OPS.listEventRules();
            if (!rules.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${rules.reason})` }); return; }
            // EACH ROW WITH THE GUARD'S VERDICT ON IT AS IT STANDS TODAY, by the
            // function the ingest worker arms with: `refused` for a rule it
            // will not arm (a row written by hand, or a guard that has since
            // learned a shape), `risk` for one it arms and would not accept
            // new. Neither was visible anywhere but the worker's log.
            sendJson(res, 200, {
                ok: true,
                rules: rules.rows.map((r) => {
                    const c = compileRule({
                        id: r.id, name: r.name, pattern: r.pattern, isRegex: r.is_regex,
                        source: r.source as 'any' | 'syslog' | 'trap', severity: r.severity as 'warn' | 'crit',
                    }, { stored: true });
                    return { ...r, refused: c.ok ? null : c.detail, risk: c.ok ? c.compiled.warning ?? null : null };
                }),
            });
            return;
        }
        // --- CREDENTIAL PROFILES (SLICE-CREDENTIALS-PLAN) -----------------------
        //
        // The secret enters here plaintext over the request, is encrypted in
        // THIS thread, and is written as ciphertext. It never comes back out:
        // the list reports whether each secret is SET and whether it is
        // DECRYPTABLE under the current key, and nothing else. The collector
        // decrypts on its own thread from the same ciphertext.
        if (path === '/api/credentials' && method === 'GET') {
            if (!enforce(res, principal, 'credential.read')) return;
            const r = await OPS.credentialProfiles();
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const ready = credentialStoreReady();
            const profiles: ProfileView[] = r.rows.map((row) => ({
                id: row.id, name: row.name, version: row.version as ProfileView['version'],
                hasCommunity: row.community !== null,
                v3User: row.v3_user, v3Level: row.v3_level as ProfileView['v3Level'],
                v3AuthProto: row.v3_auth_proto, hasV3AuthKey: row.v3_auth_key !== null,
                v3PrivProto: row.v3_priv_proto, hasV3PrivKey: row.v3_priv_key !== null,
                devices: row.devices,
                // Decryptable is TESTED, not assumed: the one place the HTTP
                // thread touches plaintext is to discard it immediately. This
                // is what makes the wrong-key case visible BY NAME on the page
                // rather than as devices quietly refusing to poll.
                decryptable: ready && [row.community, row.v3_auth_key, row.v3_priv_key]
                    .filter((c): c is string => c !== null)
                    .every((c) => decrypt(c) !== null),
                createdTs: row.created_ts, updatedTs: row.updated_ts,
            }));
            // The env-named references that also resolve, so the picker can
            // offer both kinds and say which is which. NAMES ONLY.
            const envRefs = Object.keys(process.env)
                .filter((k) => isPermittedEnvRef(k) && process.env[k] !== '')
                .sort();
            sendJson(res, 200, { ok: true, storeReady: ready, profiles, envRefs });
            return;
        }
        if (path === '/api/credentials' && method === 'POST') {
            if (!enforce(res, principal, 'credential.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            // REFUSE BEFORE VALIDATING when there is no key: the message about
            // RSCANVAS_SECRET is the one the operator needs first, and a
            // profile that validated and then failed to store would leave them
            // wondering which half was wrong.
            if (!credentialStoreReady()) {
                sendJson(res, 503, { ok: false, reason: 'no-secret', detail: new CredentialKeyMissing().message });
                return;
            }
            const v = validateProfile(body);
            if (!v.ok) { sendJson(res, 400, { ok: false, detail: v.detail }); return; }
            const pf = v.profile;
            const enc = (x: string | null | undefined): string | null => (x === null || x === undefined || x === '' ? null : encrypt(x));
            const w = await OPS.insertCredentialProfile(
                pf.name, pf.version, enc(pf.community),
                pf.v3User ?? null, pf.v3Level ?? null, pf.v3AuthProto ?? null,
                enc(pf.v3AuthKey), pf.v3PrivProto ?? null, enc(pf.v3PrivKey),
            );
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) {
                sendJson(res, 409, { ok: false, reason: 'exists', detail: `a profile named "${pf.name}" already exists - update it, or choose another name` });
                return;
            }
            // Audited by NAME. Never the secret, never a hash of it, never its
            // length: the audit log is readable by admins and lives in the
            // same database as the ciphertext it must not help decrypt.
            await auth.audit(principal, 'credential.create', pf.name,
                // The v3 IDENTITY is audit-worthy and carries no secret: which
                // user, which level, which algorithms. "Who pointed the fleet
                // at DES" is a question worth being able to answer.
                {
                    version: pf.version,
                    ...(pf.version === '3' ? {
                        v3User: pf.v3User, v3Level: pf.v3Level,
                        v3AuthProto: pf.v3AuthProto, v3PrivProto: pf.v3PrivProto,
                    } : {}),
                }, inetOrNull(clientIp(req)));
            credentialsChanged();
            sendJson(res, 200, {
                ok: true, id: w.rows[0]?.id, name: pf.name,
                ...(v.warning !== undefined ? { warning: v.warning } : {}),
            });
            return;
        }
        if (path === '/api/credentials/secret' && method === 'POST') {
            if (!enforce(res, principal, 'credential.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            if (!credentialStoreReady()) {
                sendJson(res, 503, { ok: false, reason: 'no-secret', detail: new CredentialKeyMissing().message });
                return;
            }
            const name = String(body.name ?? '').trim();
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            const enc = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? encrypt(x) : null);
            const community = enc(body.community), authKey = enc(body.v3AuthKey), privKey = enc(body.v3PrivKey);
            if (community === null && authKey === null && privKey === null) {
                sendJson(res, 400, { ok: false, detail: 'nothing to update - supply community, v3AuthKey or v3PrivKey' });
                return;
            }
            const w = await OPS.updateCredentialProfileSecrets(name, community, authKey, privKey);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            const was = w.rows[0];
            if (was === undefined) { sendJson(res, 404, { ok: false, detail: `no profile named "${name}"` }); return; }
            // Nothing was written: the secret sent is not one this profile
            // has (a community for an SNMPv3 profile used to be stored and
            // reported as done). The statement and secretsFit hold one rule;
            // the function words it.
            if (was.updated === 0) {
                const fit = secretsFit(name, was.version, was.v3_level,
                    { community: community !== null, v3AuthKey: authKey !== null, v3PrivKey: privKey !== null });
                sendJson(res, 400, { ok: false, detail: fit.ok ? `nothing was changed on "${name}"` : fit.detail });
                return;
            }
            await auth.audit(principal, 'credential.rotate', name, {}, inetOrNull(clientIp(req)));
            credentialsChanged();
            // SAID AT THE MOMENT OF THE RISK, not in a document nobody opens.
            // Rotating in place is the operation that raised alerts 19337 and
            // 19338 on the lab: the collector has the new secret now, but any
            // device whose own secret changed at a different moment is
            // authenticating with a mismatch until the two line up, and two
            // failed polls is device-down, CRIT. The alternative costs
            // nothing and is one sentence away, so it belongs here.
            sendJson(res, 200, {
                ok: true,
                name,
                detail: 'the collector has this immediately. But if the DEVICE\'s secret changed at '
                    + 'a different moment than this save, it is failing authentication in between, '
                    + 'and two failed polls raise device-down. To rotate without that gap: add the '
                    + 'new secret to the device ALONGSIDE the old one, make a second profile, probe '
                    + 'it, then repoint the devices with /api/devices/credential and retire the old '
                    + 'one. Both orders were measured; this is the one without the gap.',
            });
            return;
        }
        if (path === '/api/credentials/delete' && method === 'POST') {
            if (!enforce(res, principal, 'credential.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = String(body.name ?? '').trim();
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            // Report the devices that will lose their credential, BEFORE the
            // delete, so the response can name the consequence. Not a gate:
            // deleting a profile is how a credential is revoked, and a
            // revocation that a forgotten device could block is not one.
            const using = await OPS.devicesUsingCredential(name);
            const w = await OPS.deleteCredentialProfile(name);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) { sendJson(res, 404, { ok: false, detail: `no profile named "${name}"` }); return; }
            const orphaned = using.ok ? using.rows[0]?.n ?? 0 : 0;
            await auth.audit(principal, 'credential.delete', name, { orphanedDevices: orphaned }, inetOrNull(clientIp(req)));
            credentialsChanged();
            sendJson(res, 200, {
                ok: true, name, orphanedDevices: orphaned,
                detail: orphaned > 0
                    ? `deleted; ${orphaned} device(s) still name "${name}" and will refuse to poll until re-pointed or the profile is recreated`
                    : 'deleted',
            });
            return;
        }

        // --- THRESHOLD OVERRIDES (SLICE-THRESHOLDS-PLAN) -------------------------
        //
        // Same permission as alert rules: an override changes what alerts,
        // which is the same trust. Three tiers by which of host/code is set;
        // the route does not invent a fourth. Every write is audited by
        // target and levels, because the audit log is how a future operator
        // learns why a sensor at 95C never alerted.
        if (path === '/api/thresholds' && method === 'GET') {
            if (!enforce(res, principal, 'alertrule.read')) return;
            const r = await OPS.thresholdOverridesAnnotated();
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            sendJson(res, 200, {
                ok: true,
                overrides: r.rows.map((o) => ({
                    id: o.id, kind: o.kind, host: o.host, code: o.code,
                    scope: o.code ? 'code' : o.host ? 'host-kind' : 'kind',
                    warn: o.warn, crit: o.crit, enabled: o.enabled, note: o.note, updatedTs: o.updated_ts,
                    entityName: o.entity_name, deviceName: o.device_name,
                })),
                // The shipped defaults, so the page can show what an override
                // is overriding. Levels only - never the whole rules doc.
                defaults: loadRulesConfig().thresholds,
            });
            return;
        }
        if (path === '/api/thresholds' && method === 'POST') {
            if (!enforce(res, principal, 'alertrule.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            // THE TWO VOCABULARIES, normalized at the one write path
            // (2026-08-27). The collector says fs and gauge; the engine says
            // disk and util (alertScanSensors makes the same rename in SQL).
            // The sensor card posted the collector's word, the row stored it,
            // and the engine's lookup missed it forever - a Set or Mute on a
            // filesystem sensor was a silent no-op. slice24.sql renames any
            // rows stored before this line existed.
            const rawKind = String(body.kind ?? '').trim();
            const kind = rawKind === 'fs' ? 'disk' : rawKind === 'gauge' ? 'util' : rawKind;
            if (kind === '') { sendJson(res, 400, { ok: false, detail: 'kind is required' }); return; }
            const host = typeof body.host === 'string' && body.host.trim() !== '' ? body.host.trim() : null;
            const code = typeof body.code === 'string' && body.code.trim() !== '' ? body.code.trim() : null;
            const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
            const warn = num(body.warn), crit = num(body.crit);
            if ((warn !== null && !Number.isFinite(warn)) || (crit !== null && !Number.isFinite(crit))) {
                sendJson(res, 400, { ok: false, detail: 'warn and crit must be numbers, or absent' }); return;
            }
            const enabled = body.enabled !== false;
            // A YES/NO RULE HAS NO LEVELS, so for link down and device down
            // an enabled override is simply "on" - the way a port alerts
            // under a device-wide mute (manual link-down, 2026-10-02). This
            // check used to refuse it, which left the engine's per-port
            // enable unreachable. Levels sent for one are refused rather than
            // stored, because the engine would ignore them and the list would
            // show numbers that do nothing.
            const yesNo = BOOL_RULE_KINDS.has(kind);
            if (yesNo && (warn !== null || crit !== null)) {
                sendJson(res, 400, { ok: false, detail: `${kind} is on or off - it takes no warn or crit level` });
                return;
            }
            // An ENABLED override with no levels at all would replace the
            // default with nothing - which is a mute wearing the wrong name.
            // Say what you mean: enabled:false.
            if (!yesNo && enabled && warn === null && crit === null) {
                sendJson(res, 400, { ok: false, detail: 'an enabled override needs a warn or a crit level - to suspend the rule instead, send enabled:false' });
                return;
            }
            // A LOG-RATE LEVEL IS A NUMBER OF LINES, one or more. Zero would
            // be met by a device that never logs - set everywhere, an alert
            // on every device - and the scan reads such a level as none
            // (alerts/lograte.ts), so the list would show a number that does
            // nothing. Refused rather than stored. And it is a device's
            // rule: there is no sensor for a code to name.
            if (kind === LOG_RATE_KIND) {
                if (code !== null) {
                    sendJson(res, 400, { ok: false, detail: 'a log rate level is set on a device or everywhere - it takes no code' });
                    return;
                }
                if (enabled && ((warn !== null && warn < 1) || (crit !== null && crit < 1))) {
                    sendJson(res, 400, { ok: false, detail: 'a log rate level is a number of lines, 1 or more' });
                    return;
                }
            }
            // THE SHARE OF TRAFFIC DISCARDS MUST REACH is one number, a
            // percentage, kept as this kind's `warn` (rules.ts
            // DISCARD_SHARE_KIND). A crit level would be stored and do
            // nothing; a share over 100 can never be met, which is a mute of
            // the discards rule wearing another name. 0 is allowed: it is
            // "judge this port's discards on their rate alone".
            const share = kind === DISCARD_SHARE_KIND;
            if (share && crit !== null) {
                sendJson(res, 400, { ok: false, detail: 'the share of traffic is one number, sent as warn - it takes no crit' });
                return;
            }
            if (share && enabled && (warn === null || warn < 0 || warn > 100)) {
                sendJson(res, 400, { ok: false, detail: 'the share of traffic is a percentage from 0 to 100 (0 judges discards on their rate alone)' });
                return;
            }
            const note = typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim().slice(0, 200) : null;
            const w = await OPS.upsertThresholdOverride(kind, host, code, warn, crit, enabled, note);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            const target = code ? `code ${code}` : host ? `${host}/${kind}` : `every ${kind}`;
            await auth.audit(principal, enabled ? 'threshold.set' : 'threshold.mute', target,
                { kind, host, code, warn, crit, enabled }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true, id: w.rows[0]?.id,
                detail: share
                    ? (enabled && (warn ?? 0) > 0
                        ? `${target}: discards alert from ${warn}% of the traffic - live on the next scan`
                        : `${target}: discards judged on their rate alone - live on the next scan`)
                    : enabled
                        ? (yesNo ? `${target}: alerting on - live on the next scan`
                            : `${target}: warn ${warn ?? '-'} / crit ${crit ?? '-'} - live on the next scan`)
                        : `${target}: rule suspended - live on the next scan`,
            });
            return;
        }
        if (path === '/api/thresholds/delete' && method === 'POST') {
            if (!enforce(res, principal, 'alertrule.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const id = String(body.id ?? '').trim();
            if (!/^\d+$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id is required' }); return; }
            const w = await OPS.deleteThresholdOverride(id);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such override' }); return; }
            const o = w.rows[0]!;
            const target = o.code ? `code ${o.code}` : o.host ? `${o.host}/${o.kind}` : `every ${o.kind}`;
            await auth.audit(principal, 'threshold.delete', target, { kind: o.kind, host: o.host, code: o.code }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, detail: `${target}: override removed - the next tier or the default applies on the next scan` });
            return;
        }
        // THE THRESHOLD ADVISOR (src/alerts/advisor.ts): what a level would
        // have done to one sensor or interface rule over the raw history
        // kept - where its reading sat, the level beyond which nothing would
        // have alerted, and the alerts the levels asked about would have
        // raised. A question, not a write: nothing is set here, and the
        // answer is the alert machine's own, replayed. Behind the rules'
        // read permission, like the list of overrides it advises on.
        //
        // `kind` is the rule's (the collector's fs and gauge are taken as
        // the engine's disk and util, as the write path takes them); warn
        // and crit are the levels asked about, either or neither. `code` is
        // the sensor's, the port's or the check's; the log rate is a
        // device's rule and takes `device`, its name, in place of one.
        if (path === '/api/thresholds/history' && method === 'GET') {
            if (!enforce(res, principal, 'alertrule.read')) return;
            const code = (url.searchParams.get('code') ?? '').trim();
            const device = (url.searchParams.get('device') ?? '').trim();
            const rawKind = (url.searchParams.get('kind') ?? '').trim();
            const kind = rawKind === 'fs' ? 'disk' : rawKind === 'gauge' ? 'util' : rawKind;
            if (kind === LOG_RATE_KIND ? device === '' : code === '') {
                sendJson(res, 400, { ok: false, detail: kind === LOG_RATE_KIND ? 'device is required' : 'code is required' }); return;
            }
            const level = (name: string): number | null | undefined => {
                const raw = url.searchParams.get(name);
                if (raw === null || raw.trim() === '') return null;
                const n = Number(raw);
                return Number.isFinite(n) ? n : undefined;
            };
            const warn = level('warn'), crit = level('crit');
            if (warn === undefined || crit === undefined) {
                sendJson(res, 400, { ok: false, detail: 'warn and crit must be numbers, or absent' }); return;
            }
            const a = await thresholdAdvice(code, kind, warn === null && crit === null ? null : { warn, crit }, device);
            if (!a.ok) { sendJson(res, a.status, { ok: false, detail: a.detail }); return; }
            sendJson(res, 200, { ok: true, code, ...(kind === LOG_RATE_KIND ? { device } : {}), kind, lines: a.lines, advice: a.advice, capped: a.capped });
            return;
        }

        if (path === '/api/alert-rules' && method === 'POST') {
            if (!enforce(res, principal, 'alertrule.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = String(body.name ?? '').trim();
            const pattern = String(body.pattern ?? '');
            const isRegex = body.isRegex === true;
            const source = body.source === 'syslog' ? 'syslog' : body.source === 'trap' ? 'trap' : 'any';
            const severity = body.severity === 'crit' ? 'crit' : 'warn';
            const clearAfterS = Math.max(60, Number(body.clearAfterS) || 300);
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            // COMPILE-CHECKED AT CREATE, through the same compileRule the
            // ingest worker arms - a rule this route accepts is a rule that
            // compiles, so a broken regex is refused HERE with its reason
            // rather than discovered per-message on the latency thread.
            const trial = compileRule({ id: '0', name, pattern, isRegex, source, severity });
            if (!trial.ok) { sendJson(res, 400, { ok: false, detail: trial.detail }); return; }
            // THE SCOPE (slice 70): every sender, or one device, location or
            // application - refused if no device answers to it, so a typo
            // cannot arm a rule that hears no one.
            const scope = await ruleScopeOrRefuse(res, body.scopeKind, body.scopeValue);
            if (scope === null) return;
            const w = await OPS.createEventRule(
                name, pattern, isRegex, source, severity, clearAfterS,
                principal.kind === 'user' ? principal.username : 'unknown', scope.kind, scope.value);
            if (!w.ok) {
                const dup = w.reason.includes('unique') || w.reason.includes('duplicate');
                sendJson(res, dup ? 409 : 503, {
                    ok: false,
                    detail: dup ? `a rule named "${name}" already exists` : `store refused (${w.reason})`,
                });
                return;
            }
            await auth.audit(principal, 'alertrule.create', name,
                { pattern, isRegex, source, severity, clearAfterS, scope: scopeWords(scope.kind, scope.value) },
                inetOrNull(clientIp(req)));
            eventRulesChanged();
            sendJson(res, 200, { ok: true, id: w.rows[0]?.id });
            return;
        }
        if (path === '/api/alert-rules/delete' && method === 'POST') {
            if (!enforce(res, principal, 'alertrule.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const id = String(body.id ?? '');
            if (!/^\d+$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id is required' }); return; }
            const w = await OPS.deleteEventRule(id);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such rule' }); return; }
            // An OPEN alert from a deleted rule is not orphaned forever: the
            // TTL clear falls back to the 300s default when the rule is gone.
            await auth.audit(principal, 'alertrule.delete', w.rows[0]?.name ?? id,
                {}, inetOrNull(clientIp(req)));
            eventRulesChanged();
            sendJson(res, 200, { ok: true, deleted: w.rows[0]?.name });
            return;
        }
        if (path === '/api/alert-rules/scope' && method === 'POST') {
            if (!enforce(res, principal, 'alertrule.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const id = String(body.id ?? '');
            if (!/^\d+$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id is required' }); return; }
            const scope = await ruleScopeOrRefuse(res, body.scopeKind, body.scopeValue);
            if (scope === null) return;
            const w = await OPS.setEventRuleScope(id, scope.kind, scope.value);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such rule' }); return; }
            const words = scopeWords(scope.kind, scope.value);
            await auth.audit(principal, 'alertrule.scope', w.rows[0]?.name ?? id, { scope: words }, inetOrNull(clientIp(req)));
            eventRulesChanged();
            sendJson(res, 200, { ok: true, detail: `${w.rows[0]?.name ?? id} now hears ${words} - live within 30s` });
            return;
        }
        if (path === '/api/alert-rules/enable' && method === 'POST') {
            if (!enforce(res, principal, 'alertrule.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const id = String(body.id ?? '');
            const enabled = body.enabled === true;
            if (!/^\d+$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id is required' }); return; }
            const w = await OPS.setEventRuleEnabled(id, enabled);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such rule' }); return; }
            await auth.audit(principal, enabled ? 'alertrule.enable' : 'alertrule.disable',
                w.rows[0]?.name ?? id, {}, inetOrNull(clientIp(req)));
            eventRulesChanged();
            sendJson(res, 200, { ok: true });
            return;
        }
        // The U1 drill-down. One statement, pinned by the query budget in
        // tools/test-page-budgets.ts - the N+1 that cost the parent 5,200
        // queries a page load lived at exactly this level of the UI.
        if (path === '/api/device' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const name = url.searchParams.get('name');
            if (name === null || name === '') {
                sendJson(res, 400, { ok: false, detail: 'name is required' });
                return;
            }
            const rows = await OPS.uiDeviceEntities(name);
            if (!rows.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${rows.reason})` }); return; }
            // THRESHOLD PROVENANCE ON THE CARDS (2026-08-27). "Is that
            // muted?" was unanswerable from the sensor card: the mute lived
            // in the fleet table as a bare code, and the card looked the
            // same either way. Resolved here with the SAME resolver the
            // scan and the alert detail use, so the card cannot disagree
            // with the engine. try/catch because this is garnish: a refusal
            // costs the annotation, never the page.
            let entities: Array<Record<string, unknown>> = rows.rows as unknown as Array<Record<string, unknown>>;
            // WHEN EACH PORT LAST CHANGED (slice 72, SLICE-LINK-BOUNCE-PLAN.md
            // step 2): what is known, in one of five words the page spells
            // out (linkchange.ts linkView), and the bounces the last day
            // recorded. Decided here, from the row and its record, so the
            // page cannot say "stable" where the agent said nothing. The
            // five columns it is made from stay on the server; a row that
            // is not a tracked interface carries none of it.
            {
                const ms = (v: unknown): number | null => (v instanceof Date ? v.getTime() : null);
                const agentUndated = entities.some((r) => r.undated_ts != null);
                entities = entities.map((row) => {
                    const { lc_ticks, lc_ts, bounces_24h, undated_ts, dated_seen_ts, ...r } = row;
                    if (r.kind !== 'if' || r.tracked !== true) return r;
                    const v = linkView({
                        lcTicks: lc_ticks == null ? null : Number(lc_ticks), atMs: ms(lc_ts),
                        undatedMs: ms(undated_ts), datedSeenMs: ms(dated_seen_ts), agentUndated,
                    });
                    const bounces = Number(bounces_24h ?? 0);
                    return {
                        ...r,
                        lastChange: { state: v.state, ts: v.ts === null ? null : new Date(v.ts).toISOString() },
                        ...(bounces > 0 ? { bounces24h: bounces } : {}),
                    };
                });
            }
            // The interface rules' effective defaults (env merged over the
            // shipped ones), so the page's per-interface form can prefill
            // what applies without a second fetch. Null when resolution
            // failed - the form then opens blank, which is still correct.
            let ifRuleDefaults: Record<string, { warn: number | null; crit: number | null } | null> | null = null;
            // THE DEVICE'S LINK-DOWN SETTING (manual link-down, 2026-10-02):
            // what governs a port with no override of its own, resolved by
            // the engine's resolver with no code, plus the id of this
            // device's own row so the page can switch it back. Null when
            // resolution failed - the page then offers no switch.
            let linkDown: { source: string; muted: boolean; deviceRowId: string | null } | null = null;
            // RESTART ALERTS (slice 62), the same shape: whether they are on
            // for this device, whether they would be with this device's own
            // row gone (the fleet's answer), and both rows' ids, so the page
            // can turn them on or off here or everywhere without guessing.
            let restartAlerts: {
                on: boolean; source: string; fleetOn: boolean;
                deviceRowId: string | null; fleetRowId: string | null;
            } | null = null;
            // Slice 66: change alerts, the same shape - this device's rule
            // and the fleet's, with their rows' ids.
            let changeAlerts: {
                on: boolean; source: string; fleetOn: boolean;
                deviceRowId: string | null; fleetRowId: string | null;
            } | null = null;
            // Slice 68: whether the device is pinged as an outside target -
            // its setting and the verdict, decided here by the collector's
            // own rule - and its ping-loss alerts, the same shape again.
            let pingLoss: {
                setting: string; outside: boolean; host: string;
                pings: number; levelPct: number; minutes: number;
                alerts: {
                    on: boolean; source: string; fleetOn: boolean;
                    deviceRowId: string | null; fleetRowId: string | null;
                } | null;
            } | null = null;
            // HOW MUCH IT LOGS (SLICE-LOG-RATE-PLAN step 3): the level that
            // governs this device and which tier set it, the fleet's answer
            // with this device's own row gone, both rows' ids, and the
            // window the level is a count over.
            let logRate: {
                windowMin: number; source: string; muted: boolean;
                levels: { warn: number | null; crit: number | null } | null;
                fleet: { warn: number | null; crit: number | null } | null;
                deviceRowId: string | null; fleetRowId: string | null;
            } | null = null;
            // CHANGE FROM NORMAL (slice 65), the device's part: whether its
            // own row has taken it out, and the fleet's two switches (one
            // sensor, a room) with their rows' ids. Each temperature's own
            // answer rides on its entity as `change`, below.
            let tempChange: {
                deviceOff: boolean; deviceRowId: string | null;
                singleOn: boolean; roomOn: boolean; singleRowId: string | null; roomRowId: string | null;
                minHours: number;
            } | null = null;
            try {
                let cfg = loadRulesConfig();
                const orows = await OPS.thresholdOverrides('interactive');
                if (orows.ok) cfg = mergeOverrides(cfg, orows.rows);
                const idx = buildOverrideIndex(cfg.overrides);
                ifRuleDefaults = {
                    'if-errors': cfg.ifRules.errors ?? null,
                    'if-discards': cfg.ifRules.discards ?? null,
                    'if-util': cfg.ifRules.util ?? null,
                    // Link flapping has no shipped level (alerts/linkflap.ts):
                    // null here is "off until you set one".
                    'if-flap': cfg.ifRules.flap ?? null,
                    // The share of traffic discards must also reach
                    // (rules.ts): `warn` is the percentage.
                    [DISCARD_SHARE_KIND]: cfg.ifRules.discardShare ?? null,
                };
                const ld = resolveRuleInfo(idx, cfg, 'if-down', null, name);
                const own = orows.ok
                    ? orows.rows.find((o) => o.kind === 'if-down' && o.host === name && o.code === null) : undefined;
                linkDown = { source: ld.source, muted: ld.muted, deviceRowId: own?.id ?? null };
                const rb = resolveRuleInfo(idx, cfg, 'reboot', null, name);
                const rbFleet = resolveRuleInfo(buildOverrideIndex((cfg.overrides ?? []).filter((o) =>
                    !(o.kind === 'reboot' && o.scope === 'host-kind' && o.host === name))), cfg, 'reboot', null, name);
                const rbRow = (host: string | null) => (orows.ok
                    ? orows.rows.find((o) => o.kind === 'reboot' && o.host === host && o.code === null)?.id ?? null : null);
                restartAlerts = {
                    on: rb.source !== 'none' && !rb.muted, source: rb.source,
                    fleetOn: rbFleet.source !== 'none' && !rbFleet.muted,
                    deviceRowId: rbRow(name), fleetRowId: rbRow(null),
                };
                const ch = resolveRuleInfo(idx, cfg, 'device-change', null, name);
                const chFleet = resolveRuleInfo(buildOverrideIndex((cfg.overrides ?? []).filter((o) =>
                    !(o.kind === 'device-change' && o.scope === 'host-kind' && o.host === name))), cfg, 'device-change', null, name);
                const chRow = (host: string | null) => (orows.ok
                    ? orows.rows.find((o) => o.kind === 'device-change' && o.host === host && o.code === null)?.id ?? null : null);
                changeAlerts = {
                    on: ch.source !== 'none' && !ch.muted, source: ch.source,
                    fleetOn: chFleet.source !== 'none' && !chFleet.muted,
                    deviceRowId: chRow(name), fleetRowId: chRow(null),
                };
                const reach = await OPS.deviceReachSetting(name);
                const rs = reach.ok ? reach.rows[0] : undefined;
                if (rs !== undefined) {
                    const pl = resolveRuleInfo(idx, cfg, PING_LOSS_KIND, null, name);
                    const plFleet = resolveRuleInfo(buildOverrideIndex((cfg.overrides ?? []).filter((o) =>
                        !(o.kind === PING_LOSS_KIND && o.scope === 'host-kind' && o.host === name))), cfg, PING_LOSS_KIND, null, name);
                    const plRow = (host: string | null) => (orows.ok
                        ? orows.rows.find((o) => o.kind === PING_LOSS_KIND && o.host === host && o.code === null)?.id ?? null : null);
                    const outside = rs.reach_check === 'icmp' && isOutsideTarget(rs.reach_outside, rs.host);
                    pingLoss = {
                        setting: rs.reach_outside, outside, host: rs.host,
                        pings: CONFIG.pingOutsideCount, levelPct: CONFIG.pingLossAlertPct, minutes: CONFIG.pingLossAlertMin,
                        alerts: outside ? {
                            on: pl.source !== 'none' && !pl.muted, source: pl.source,
                            fleetOn: plFleet.source !== 'none' && !plFleet.muted,
                            deviceRowId: plRow(name), fleetRowId: plRow(null),
                        } : null,
                    };
                }
                const lr = logRateRule(idx, cfg, name);
                const lrFleet = logRateRule(buildOverrideIndex((cfg.overrides ?? []).filter((o) =>
                    !(o.kind === LOG_RATE_KIND && o.scope === 'host-kind' && o.host === name))), cfg, name);
                const lrRow = (host: string | null) => (orows.ok
                    ? orows.rows.find((o) => o.kind === LOG_RATE_KIND && o.host === host && o.code === null)?.id ?? null : null);
                logRate = {
                    windowMin: logRateWindow(CONFIG.logRateWindowMin),
                    source: lr.source, muted: lr.muted, levels: lr.levels,
                    fleet: lrFleet.levels,
                    deviceRowId: lrRow(name), fleetRowId: lrRow(null),
                };
                const tcRow = (kind: string, host: string | null) => (orows.ok
                    ? orows.rows.find((o) => o.kind === kind && o.host === host && o.code === null) ?? null : null);
                const tcDev = tcRow(TEMP_CHANGE_KIND, name);
                const tcSingle = resolveRuleInfo(idx, cfg, TEMP_CHANGE_KIND, null, null);
                const tcRoom = resolveRuleInfo(idx, cfg, TEMP_ROOM_KIND, null, null);
                tempChange = {
                    deviceOff: tcDev !== null && tcDev.enabled !== true, deviceRowId: tcDev?.id ?? null,
                    singleOn: tcSingle.source !== 'none' && !tcSingle.muted,
                    roomOn: tcRoom.source !== 'none' && !tcRoom.muted,
                    singleRowId: tcRow(TEMP_CHANGE_KIND, null)?.id ?? null,
                    roomRowId: tcRow(TEMP_ROOM_KIND, null)?.id ?? null,
                    minHours: BASELINE_MIN_HOURS,
                };
                // The collector-to-engine kind rename, the same one
                // alertScanSensors makes in SQL and the POST route makes on
                // write. Three sites is two too many; if a third kind ever
                // diverges, unify them before adding it here.
                const ek = (k: string): string => (k === 'fs' ? 'disk' : k === 'gauge' ? 'util' : k);
                entities = entities.map((row) => {
                    // The week and the stencil (slice 65) ride the query for
                    // every row and are wanted on a temperature's `change`
                    // alone - a 600-port chassis would carry five nulls a port.
                    // A sensor's blank polls and the poll interval (slice 76)
                    // ride it the same way, and become `noReading` below.
                    const { base_hours, base_med, base_q1, base_q3, stencil, lv_blank_polls, poll_interval_s, ...r } = row;
                    if (r.code === null || r.code === undefined) return r;
                    // INTERFACE RULES ON THE ROW (2026-09-23, operator: "no
                    // obvious way to mute alerts on individual interfaces").
                    // The engine always honoured a per-interface override -
                    // if-down and the three rate rules resolve by code like
                    // any sensor - but the page never asked, so a mute set
                    // anywhere was invisible on the row it silenced. Shipped
                    // only when some rule differs from the default: the
                    // quiet norm costs the payload nothing.
                    if (r.kind === 'if') {
                        const rules: Record<string, { source: string; muted: boolean; warn: number | null; crit: number | null }> = {};
                        let differs = false;
                        for (const k of [...IF_RULE_KINDS, DISCARD_SHARE_KIND]) {
                            const info = resolveRuleInfo(idx, cfg, k, String(r.code), name);
                            rules[k] = {
                                source: info.source, muted: info.muted,
                                warn: info.levels?.warn ?? null, crit: info.levels?.crit ?? null,
                            };
                            if (info.source !== 'default' && info.source !== 'none') differs = true;
                        }
                        return differs ? { ...r, ifRules: rules } : r;
                    }
                    // A SERVICE CHECK'S RULES (slice 58), each with what
                    // governs it - a muted check says MUTED on its card, and
                    // the card's alerts form (2026-11-22) opens on the
                    // levels in force. Shipped with every check, where the
                    // interface rows ship theirs only when one differs from
                    // the default: a device has a handful of checks, not six
                    // hundred ports, and the form has to say the default too.
                    if (r.source === 'probe') {
                        const rules: Record<string, { source: string; muted: boolean; warn: number | null; crit: number | null }> = {};
                        for (const k of r.kind === 'path-voice' ? PATH_RULE_KINDS : r.kind === 'path-tput' ? THROUGHPUT_RULE_KINDS : SERVICE_RULE_KINDS) {
                            const info = resolveRuleInfo(idx, cfg, k, String(r.code), name);
                            rules[k] = {
                                source: info.source, muted: info.muted,
                                warn: info.levels?.warn ?? null, crit: info.levels?.crit ?? null,
                            };
                        }
                        return { ...r, checkRules: rules };
                    }
                    // A TEMPERATURE'S CHANGE FROM NORMAL (slice 65): its
                    // class by name, whether it takes part and what said
                    // so, its own row's id, and its week when it has one.
                    let change: Record<string, unknown> | null = null;
                    if (r.kind === 'temp') {
                        const cls = classifyTempSensor(String(r.name ?? ''), (stencil as string | null) ?? null);
                        const p = participation(idx, String(r.code), name, cls);
                        const own = orows.ok
                            ? orows.rows.find((o) => o.kind === TEMP_CHANGE_KIND && o.code === r.code) : undefined;
                        change = {
                            cls, on: p.on, why: p.why, rowId: own?.id ?? null,
                            hours: base_hours ?? null, med: base_med ?? null, q1: base_q1 ?? null, q3: base_q3 ?? null,
                        };
                    }
                    // A FAN'S STOPPED-FAN ALERT (2026-10-18): whether it is
                    // watched and what said so - fanStopState, the scan's own
                    // answer - its own row's id, and what it would be with
                    // that row gone, so the card's button can drop a row that
                    // would only repeat the default.
                    let stopped: Record<string, unknown> | null = null;
                    if (r.kind === 'fan') {
                        const code = String(r.code);
                        const st = fanStopState(idx, cfg, code, name, String(r.name ?? ''));
                        const own = orows.ok
                            ? orows.rows.find((o) => o.kind === FAN_STOPPED_KIND && o.code === r.code) : undefined;
                        const bare = { ...idx, byCode: new Map(idx.byCode) };
                        bare.byCode.delete(`${code}|${FAN_STOPPED_KIND}`);
                        stopped = {
                            on: st.on, why: st.why, rowId: own?.id ?? null,
                            withoutRow: fanStopState(bare, cfg, code, name, String(r.name ?? '')).on,
                        };
                    }
                    // A WATCHED SENSOR WITH NO READING (slice 76): whether this
                    // one is watched for it and what said so - noReadingState,
                    // the scan's own answer - its own row's id, what it would
                    // be with that row gone, the hold as this device's polls
                    // make it, and how long it has gone without a reading now.
                    let noReading: Record<string, unknown> | null = null;
                    if (r.tracked === true) {
                        const code = String(r.code);
                        const st = noReadingState(idx, cfg, code, name);
                        const own = orows.ok
                            ? orows.rows.find((o) => o.kind === NO_READING_KIND && o.code === r.code) : undefined;
                        const bare = { ...idx, byCode: new Map(idx.byCode) };
                        bare.byCode.delete(`${code}|${NO_READING_KIND}`);
                        const polls = Number(lv_blank_polls ?? 0);
                        const pollS = Number(poll_interval_s ?? 0);
                        noReading = {
                            on: st.on, why: st.why, rowId: own?.id ?? null,
                            withoutRow: noReadingState(bare, cfg, code, name).on,
                            holdMin: pollS > 0 ? blankMinutes(holdPolls(CONFIG.noReadingAlertMin, pollS), pollS)
                                : CONFIG.noReadingAlertMin,
                            blankMin: polls > 0 && pollS > 0 ? blankMinutes(polls, pollS) : 0,
                            polls,
                        };
                    }
                    const extras = {
                        ...(change === null ? {} : { change }), ...(stopped === null ? {} : { stopped }),
                        ...(noReading === null ? {} : { noReading }),
                    };
                    const info = resolveRuleInfo(idx, cfg, ek(String(r.kind)), String(r.code), name, String(r.name ?? ''));
                    if (info.source === 'none') return { ...r, ...extras };
                    return {
                        ...r,
                        ...extras,
                        threshold: {
                            source: info.source, muted: info.muted,
                            warn: info.levels?.warn ?? null, crit: info.levels?.crit ?? null,
                        },
                    };
                });
            } catch { /* annotation only - the entities still ship bare */ }
            // SERVICE CHECKS (slice 58): the last outcome in words, and
            // whether that run is recent enough to stand - three of the
            // check's own intervals, the scan's freshness rule, so the card
            // cannot call a check healthy that the engine has frozen.
            entities = entities.map((r) => (r.source !== 'probe' ? r : { ...r, check: checkState(r) }));
            // SNMP round-trip over the last hour, in the same response so the
            // banner needs no second fetch. samples.rtt_ms has carried this per
            // row since slice 4; this is the first thing to read it back.
            const rtt = await OPS.deviceRttHour(name);
            // Availability over 24h from ping_samples (easy-win E4): misses
            // are rows with NULL rtt - probed and unanswered - which is a
            // different fact from an absent row, and that distinction is the
            // whole reason the fraction is computable at all. Null when the
            // device has no ping history; the client says nothing rather
            // than inventing 100%.
            const avail = await OPS.pingAvailability(name, 24);
            const availRow = avail.ok ? avail.rows[0] : undefined;
            const probes = Number(availRow?.probes ?? 0);
            // The device's restarts (slice 62), newest first. One bounded
            // read; a refusal costs the list (null), never the page.
            const restarts = await OPS.deviceRestarts(name, DEVICE_RESTARTS_SHOWN);
            sendJson(res, 200, {
                ok: true, device: name, entities, ifRuleDefaults, linkDown, restartAlerts, changeAlerts, tempChange, pingLoss,
                logRate,
                restarts: restarts.ok ? restarts.rows : null,
                entitiesCapped: rows.rows.length >= UI_DEVICE_ENTITY_CAP,
                availability24h: probes > 0
                    ? { probes, misses: Number(availRow?.misses ?? 0) }
                    : null,
                snmpRtt: rtt.ok && rtt.rows[0] && rtt.rows[0].n > 0
                    ? { samples: rtt.rows[0].n, medianMs: rtt.rows[0].med_ms, maxMs: rtt.rows[0].max_ms }
                    : null,
                // The slot count THIS server runs, so the client's slot-share
                // figure is computed from the truth rather than a typed
                // constant that drifts when someone sets POLL_CONCURRENCY.
                pollSlots: CONFIG.pollConcurrency,
                // The link-flapping rule's window, so the form that sets its
                // level can say "drops in the last hour" and mean this
                // server's hour.
                linkFlapWindowMin: CONFIG.linkFlapWindowMin,
            });
            return;
        }
        if (path === '/api/syslog/export') {
            if (method === 'POST') {
                // Authorised FIRST (2026-09-28, the surface sweep): the body was
                // parsed and its window validated before submit() checked the
                // role, so a signed-out caller was told which parameters to
                // send. submit() still checks too; this is the order.
                if (!enforce(res, principal, 'syslog.export')) return;
                let body: Record<string, unknown> = {};
                try {
                    body = await readJsonBody(req);
                } catch (err) {
                    sendJson(res, 400, { ok: false, detail: (err as Error).message });
                    return;
                }
                // Filters come from the body for a POST, but go through the
                // same parser as the search route so an export cannot express
                // a query the search rules would refuse.
                const params = new URLSearchParams();
                for (const [k, v] of Object.entries(body)) {
                    if (typeof v === 'string' || typeof v === 'number') params.set(k, String(v));
                }
                const window = parseWindow(params);
                if ('error' in window) {
                    sendJson(res, 400, { ok: false, reason: 'window-required', detail: window.error });
                    return;
                }
                const ipError = ipParamError(params);
                if (ipError !== null) {
                    sendJson(res, 400, { ok: false, reason: 'bad-filter', detail: ipError });
                    return;
                }
                const numError = numParamError(params);
                if (numError !== null) {
                    sendJson(res, 400, { ok: false, reason: 'bad-filter', detail: numError });
                    return;
                }
                await exportRoutes.submit(
                    res, principal, filtersFrom(window, params), body.confirm === true, req,
                );
                return;
            }
            if (method === 'GET') { exportRoutes.list(res, principal); return; }
            sendJson(res, 405, { ok: false, detail: 'GET or POST' });
            return;
        }

        const exportMatch = /^\/api\/exports\/([A-Za-z0-9_-]+)(\/download)?$/.exec(path);
        if (exportMatch) {
            const id = exportMatch[1] as string;
            if (exportMatch[2] === '/download' && method === 'GET') {
                exportRoutes.download(res, principal, id);
                return;
            }
            if (exportMatch[2] === undefined && method === 'GET') {
                exportRoutes.status(res, principal, id);
                return;
            }
            if (exportMatch[2] === undefined && method === 'DELETE') {
                await exportRoutes.cancel(req, res, principal, id);
                return;
            }
            sendJson(res, 405, { ok: false, detail: 'method not allowed for this export route' });
            return;
        }

        // The retention surface. GET is the inventory and the job history;
        // the PREVIEW is a POST because it takes an advisory lock the real
        // hourly run also wants, so it must be an explicit operator action
        // and must never end up on a polling loop. It is not a POST because
        // it changes anything - `retentionPreview` cannot drop.
        if (path === '/api/admin/retention' && method === 'GET') {
            if (!enforce(res, principal, 'retention.read')) return;
            const parts = await OPS.uiPartitions();
            if (!parts.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${parts.reason})` }); return; }
            const jobs = await OPS.uiJobState();
            if (!jobs.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${jobs.reason})` }); return; }
            // THE GROWTH ESTIMATE (2026-10-19): each part's rate and where it
            // levels off (src/store/growth.ts). Garnish: a refused read costs
            // the estimate, never the panel.
            const facts = await OPS.growthFacts();
            const f = facts.ok ? facts.rows[0] : undefined;
            const growth = f === undefined ? null : estimateGrowth(parts.rows, {
                dbBytes: Number(f.db_bytes), pingBytes: Number(f.ping_bytes), pingOldestS: f.ping_oldest_s,
                pingHourlyBytes: Number(f.ping_hourly_bytes), pingHourlyOldestS: f.ping_hourly_oldest_s, nowS: f.now_s,
            }, { rawDays: CONFIG.rawRetentionDays, messageDays: CONFIG.messageRetentionDays, pingDays: CONFIG.pingHistoryDays });
            sendJson(res, 200, {
                ok: true,
                partitions: parts.rows,
                jobs: jobs.rows,
                growth,
                // The settings that govern retention, with the env var that
                // sets each one. They are env-only by decision - there is no
                // config store - so showing the NAME is what makes the page
                // actionable instead of merely informative.
                config: [
                    { name: 'MESSAGE_RETENTION_DAYS', value: CONFIG.messageRetentionDays, means: 'days of syslog and trap messages kept' },
                    { name: 'RAW_RETENTION_DAYS', value: CONFIG.rawRetentionDays, means: 'days of raw samples kept (the rollup keeps the hourly summary longer)' },
                    { name: 'ALERT_RETENTION_DAYS', value: CONFIG.alertRetentionDays, means: 'days a cleared alert and its delivery log are kept' },
                    { name: 'PING_HISTORY_DAYS', value: CONFIG.pingHistoryDays, means: 'days of minute ping probes kept (their hourly summary is kept for good)' },
                    { name: 'TRGM_RECENT_DAYS', value: CONFIG.trgmRecentDays, means: 'days of message partitions carrying a trigram index, which is what free-text search can reach' },
                    { name: 'RETENTION_DRY_RUN', value: CONFIG.retentionDryRun, means: 'when true the hourly job reports what it would drop and drops nothing' },
                    { name: 'RETENTION_MIN_KEEP_DAYS', value: CONFIG.retentionMinKeepDays, means: 'floor: a keep_days below this is refused outright (guard 1)' },
                    { name: 'RETENTION_MAX_DROP_PER_RUN', value: CONFIG.retentionMaxDropPerRun, means: 'most partitions one run may drop (guard 2)' },
                    { name: 'RETENTION_MIN_PARTITIONS', value: CONFIG.retentionMinPartitions, means: 'partitions that must survive whatever the horizon says (guard 3)' },
                    { name: 'RETENTION_MAX_SPAN_DAYS', value: CONFIG.retentionMaxSpanDays, means: 'a partition wider than this is never dropped (guard 4)' },
                    { name: 'RETENTION_INTERVAL_MS', value: CONFIG.retentionIntervalMs, means: 'how often the retention job runs' },
                ],
            });
            return;
        }
        if (path === '/api/admin/retention/preview' && method === 'POST') {
            if (!enforce(res, principal, 'retention.preview')) return;
            const table = url.searchParams.get('table') ?? '';
            // Named, not discovered, and checked against the two tables
            // retention actually runs on. Anything else would reach a
            // SECURITY DEFINER function as a table name.
            if (table !== 'messages' && table !== 'samples') {
                sendJson(res, 400, { ok: false, detail: 'table must be messages or samples' });
                return;
            }
            const keepDays = table === 'messages'
                ? CONFIG.messageRetentionDays : CONFIG.rawRetentionDays;
            // GUARD 1 REFUSES BY RAISING, not by returning a row - and a
            // raised error leaves the lane by being rethrown, so without this
            // the clearest sentence in the system ("refusing: keep_days 3 is
            // below the floor of 7 for messages") would reach the operator as
            // a generic 500. That is the same swap that made an invalid IP
            // look like a database fault earlier today: a layer above the
            // truth replacing it with something shaped like a server problem.
            // A misconfigured horizon is a 400 - the request is answerable,
            // the configuration is not.
            let r;
            try {
                r = await OPS.retentionPreview(
                    table, keepDays, CONFIG.retentionMinKeepDays, CONFIG.retentionMaxDropPerRun,
                    CONFIG.retentionMinPartitions, CONFIG.retentionMaxSpanDays,
                    CONFIG.retentionLockTimeout,
                );
            } catch (err) {
                const e = err as { message?: string; hint?: string };
                sendJson(res, 400, {
                    ok: false,
                    reason: 'retention-refused',
                    detail: [e.message, e.hint].filter(Boolean).join(' - '),
                });
                return;
            }
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            // Audited like every other admin action, including this one that
            // changes nothing - a preview is how someone learns what is about
            // to be lost, and "who looked, and when" is part of the story the
            // morning after a partition goes missing.
            await auth.audit(principal, 'retention.preview', table,
                { keepDays, actions: r.rows.map((x) => x.action) }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, table, keepDays, rows: r.rows });
            return;
        }
        // --- bulk removal, behind ONE informative gate (U6) ---------------------
        //
        // Not three dialogs. Catalyst Center stacks confirmation layers and
        // this project already wrote down why that is the wrong lesson: a
        // prompt with no information in it trains the operator to click
        // through, and somebody who has dismissed the same box forty times
        // dismisses the forty-first without reading it.
        //
        // So: one gate carrying facts available nowhere else, and FRICTION
        // THAT SCALES WITH BLAST RADIUS. Disable is one confirmation because
        // it is reversible. A handful of deletes gets the estimate. A lot of
        // deletes additionally requires typing the count - which a click
        // cannot become reflex about, and which forces the operator to have
        // READ the number the gate computed.
        // REDISCOVER: re-probe devices that already exist.
        //
        // The gap this fills was found on a real onboarding. A device carries
        // the tracking decisions made when it was ADDED, and those decisions
        // change - IF_NOISE landed after four Ubuntu VMs and a Pi were already
        // in the roster, so they kept 18 tracked interfaces of which two were
        // real. Nothing short of delete-and-re-add could revisit that, which is
        // a destructive answer to a question that is not destructive.
        //
        // TWO SEPARATE THINGS, and only one of them touches operator choices:
        //
        //   default      probe, and INSERT entities that have appeared since.
        //                Purely additive; existing rows are not touched.
        //   retrack:true also RESET the tracked flag of existing entities to
        //                what the current default policy says.
        //
        // retrack is opt-in because it discards manual selections - somebody
        // who deliberately tracked a veth gets it turned off. That is the right
        // outcome when the policy changed and the wrong one when it did not, so
        // the caller says which, and the response names every entity it moved
        // rather than reporting a count.
        if (path === '/api/devices/rediscover' && method === 'POST') {
            if (!enforce(res, principal, 'device.create')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            // NAMED, NOT DISCOVERED - the same rule the removal path follows.
            // "Rediscover everything" would re-probe a 450-device fleet from a
            // single click.
            const sel = normalizeNames(body.names, 200, 'rediscover');
            if (!sel.ok) { sendJson(res, 400, { ok: false, detail: sel.detail }); return; }
            const retrack = body.retrack === true;

            const found = await OPS.devicesByName(sel.names);
            if (!found.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${found.reason})` }); return; }
            const missing = sel.names.filter((n) => !found.rows.some((d) => d.name === n));
            if (found.rows.length === 0) {
                sendJson(res, 404, { ok: false, detail: 'none of those devices exist', missing });
                return;
            }

            let probed: Array<Record<string, unknown>>;
            try {
                probed = await probeDevices(found.rows.map((d) => ({
                    host: d.host, port: d.snmp_port,
                    version: d.snmp_version, credentialRef: d.credential_ref,
                }))) as Array<Record<string, unknown>>;
            } catch (err) {
                sendJson(res, 503, { ok: false, detail: (err as Error).message });
                return;
            }

            const taken = await OPS.takenCodes();
            if (!taken.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${taken.reason})` }); return; }
            const takenCodes = new Set(taken.rows.map((t) => t.code));

            const report: Array<Record<string, unknown>> = [];
            const untrackedGone: string[] = [];
            for (const d of found.rows) {
                const r = probedFor(probed, d.host, d.snmp_port);
                if (r === undefined || r.ok !== true) {
                    report.push({
                        name: d.name, ok: false,
                        detail: (r?.error as string | undefined) ?? 'the probe returned nothing for this host',
                    });
                    continue;
                }
                const ents = (r.entities ?? []) as Array<Record<string, unknown>>;

                // THE RE-PIN FIRST, as the poll runs it daily and on a restart
                // (2026-10-25). Rediscover is what an operator reaches for
                // after resizing a VM, and it could refresh neither a
                // sensor's instruction nor the counted CPU name: production's
                // GPU server read "CPU (4 cores)" at 10 vCPUs after one. FIRST,
                // because the inserts below would add a renumbered disk as a
                // second row, and the gone check would untrack the first.
                let repinned: string[] = [];
                // WRITE-IN-LOOP-OK: a READ, one per device an operator named.
                const pinRows = await OPS.sensorRowsForRepin(d.id);
                if (pinRows.ok) {
                    const plan = planSensorRepin(ents.flatMap((e) => (
                        e.kind === undefined || e.kind === 'if' || !e.extra ? [] : [{
                            kind: String(e.kind), snmpIndex: String(e.snmpIndex),
                            name: String(e.name), extra: e.extra as SensorExtra,
                        }])), pinRows.rows);
                    if (plan.length > 0) {
                        // WRITE-IN-LOOP-OK: one transaction per DEVICE (the
                        // plan unnests inside it), over devices an operator
                        // named; the steady-state plan is empty and writes
                        // nothing.
                        const w = await OPS.repinSensors(d.id, plan.map((u) => ({
                            id: u.id, snmpIndex: u.snmpIndex, extra: JSON.stringify(u.extra),
                            name: u.rename?.to ?? null, park: u.park !== undefined,
                        })));
                        const done = new Set(w.ok ? w.rows.map((x) => x.id) : []);
                        // A parked filesystem (replaced at its index) frees the
                        // index BEFORE the inserts below, which add the newcomer.
                        repinned = plan.filter((u) => done.has(u.id))
                            .map((u) => (u.park !== undefined ? `${u.name}, replaced by ${u.park.by} (no longer watched)`
                                : u.rename !== undefined ? `${u.rename.from} is now ${u.rename.to}` : u.name));
                    }
                }

                // THE DEVICE'S CAPS (beta list S6) count the rows it already
                // has: an agent serving new indexes on every Rediscover must
                // not grow past them one click at a time. An entity it
                // already has is no new row, so only new ones are counted.
                const notes = Array.isArray(r.notes) ? (r.notes as string[]).map(String) : [];
                const caps = ENTITY_CAPS();
                // WRITE-IN-LOOP-OK: a READ, one per device an operator named.
                const keys = await OPS.entityKeysForDevice(d.id);
                const have = new Set(keys.ok ? keys.rows.map((k) => `${k.kind}|${k.snmp_index ?? ''}`) : []);
                const count = {
                    interfaces: keys.ok ? keys.rows.filter((k) => k.kind === 'if').length : 0,
                    sensors: keys.ok ? keys.rows.filter((k) => k.kind !== 'if').length : 0,
                };
                const refused = { interfaces: 0, sensors: 0 };
                const added: string[] = [];
                for (const e of ents) {
                    const cls = String(e.kind ?? 'if') === 'if' ? 'interfaces' as const : 'sensors' as const;
                    const isNew = !have.has(`${String(e.kind ?? 'if')}|${String(e.snmpIndex)}`);
                    if (isNew && count[cls] >= caps[cls]) { refused[cls]++; continue; }
                    const code = generateCode(d.name, String(e.name), takenCodes);
                    takenCodes.add(code);
                    // WRITE-IN-LOOP-OK: DISCOVERY, and bounded by one operator
                    // action on a named device. Each insert mints and
                    // collision-checks its own short code, which is per-row
                    // work by construction, and ON CONFLICT DO NOTHING makes a
                    // re-run of an unchanged device write nothing at all. Same
                    // shape and justification as the discovery inserts in
                    // collector/poll.ts.
                    const created = await OPS.insertEntity(
                        d.id, String(e.kind ?? 'if'), String(e.snmpIndex), String(e.name),
                        (e.descr ?? null) as string | null, (e.alias ?? null) as string | null,
                        (e.speedBps ?? null) as number | null, code,
                        e.extra ? JSON.stringify(e.extra) : null, e.tracked === true,
                    );
                    if (created.ok && created.rows.length > 0) { added.push(String(e.name)); count[cls]++; }
                }
                for (const cls of ['interfaces', 'sensors'] as const) {
                    if (refused[cls] === 0) continue;
                    notes.push(`${refused[cls]} new ${cls} not added: the device has ${count[cls]}, `
                        + `and a device may have ${caps[cls]} (${cls === 'interfaces'
                            ? 'MAX_INTERFACES_PER_DEVICE' : 'MAX_SENSORS_PER_DEVICE'})`);
                }

                // SENSORS THE AGENT NO LONGER SERVES (onboard.ts goneSensors):
                // unlisted by this probe AND no reading from the poll - two
                // witnesses, because a walk that fails skips its section
                // silently. Untracked with history kept, and named; one that
                // is unlisted but still reads is named and left tracked.
                // Plain Rediscover does this, not only the reset: the reset
                // also returns every port to policy, a big hammer for a dead
                // fan reading.
                let goneUntracked: string[] = [];
                let goneAnswering: string[] = [];
                // WRITE-IN-LOOP-OK: a READ, one per device an operator named.
                const cur = await OPS.deviceSensorsForRediscover(d.id);
                if (cur.ok) {
                    const g = goneSensors(cur.rows, ents);
                    goneAnswering = g.stillAnswering.map((s) => s.name);
                    if (g.untrack.length > 0) {
                        // WRITE-IN-LOOP-OK: one statement per DEVICE (the
                        // codes unnest inside the UPDATE), over devices an
                        // operator named; nothing is written when none left.
                        const t = await OPS.setEntitiesTrackedByCode(
                            d.id, g.untrack.map((s) => s.code), g.untrack.map(() => false));
                        if (t.ok) goneUntracked = t.rows.map((x) => x.name);
                    }
                }

                let moved: Array<{ name: string; tracked: boolean }> = [];
                if (retrack && ents.length > 0) {
                    // WRITE-IN-LOOP-OK: one statement per DEVICE, not per
                    // entity - the arrays unnest inside the UPDATE, so a
                    // 48-port switch is a single write. The loop is over
                    // devices an operator named, and its IS DISTINCT FROM
                    // means an unchanged device modifies no rows at all.
                    const t = await OPS.retrackEntities(
                        d.id,
                        ents.map((e) => String(e.kind ?? 'if')),
                        ents.map((e) => String(e.snmpIndex)),
                        ents.map((e) => e.tracked === true),
                    );
                    if (t.ok) moved = t.rows.map((x) => ({ name: x.name, tracked: x.tracked }));
                }
                report.push({
                    name: d.name, ok: true,
                    seen: ents.length,
                    added,
                    trackedNow: ents.filter((e) => e.tracked === true).length,
                    // NAMED, not counted: "9 stopped being tracked" sends
                    // somebody hunting for which nine.
                    stoppedTracking: moved.filter((m) => !m.tracked).map((m) => m.name),
                    startedTracking: moved.filter((m) => m.tracked).map((m) => m.name),
                    goneUntracked,
                    goneAnswering,
                    repinned,
                    notes,
                });
                for (const n of goneUntracked) untrackedGone.push(`${d.name}: ${n}`);
            }

            await auth.audit(principal, 'device.rediscover',
                `${found.rows.length} device(s)`,
                { retrack, ...(untrackedGone.length > 0 ? { untrackedGone } : {}) }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, retrack, missing, devices: report });
            return;
        }

        // SET CREDENTIAL: point a selection at a profile or env name, all at
        // once. The enterprise case is credential rotation - retire the old
        // community, move forty switches to the new profile in one click - and
        // the homelab case is migrating from env names to profiles without a
        // delete-and-re-add. Same shape as rediscover: NAMED devices, one
        // statement, a per-device report.
        //
        // The reference is CHECKED before the write, against the same two
        // sources the collector resolves - profiles and env - so an operator
        // is told "that name resolves nowhere" before forty devices go dark
        // rather than after. It is a warning that can be overridden with
        // force:true, not a wall: a profile about to be created, or an env var
        // about to be set on restart, are legitimate reasons to point first.
        if (path === '/api/devices/credential' && method === 'POST') {
            if (!enforce(res, principal, 'device.create')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const sel = normalizeNames(body.names, 1000, 'set a credential on');
            if (!sel.ok) { sendJson(res, 400, { ok: false, detail: sel.detail }); return; }
            const ref = String(body.credentialRef ?? '').trim();
            if (ref === '') { sendJson(res, 400, { ok: false, detail: 'credentialRef is required - a profile name or an environment variable name' }); return; }

            let resolves: 'profile' | 'env' | null = null;
            const profs = await OPS.credentialProfiles();
            if (profs.ok && profs.rows.some((p) => p.name === ref)) resolves = 'profile';
            else if (isPermittedEnvRef(ref) && (process.env[ref] ?? '') !== '') resolves = 'env';
            if (resolves === null && body.force !== true) {
                sendJson(res, 409, {
                    ok: false, reason: 'unresolvable',
                    detail: `"${ref}" is neither a credential profile nor an environment variable on this server. `
                        + 'Devices pointed at it will refuse to poll until it exists. Create the profile first, '
                        + 'or send force:true if you are about to.',
                });
                return;
            }

            const w = await OPS.setDevicesCredential(sel.names, ref);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            const changed = w.rows.map((r) => r.name);
            const unchanged = sel.names.filter((n) => !changed.includes(n));
            await auth.audit(principal, 'device.credential', `${changed.length} device(s) -> ${ref}`,
                { changed, resolves }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true, credentialRef: ref, resolves, changed, unchanged,
                detail: `${changed.length} device(s) now use "${ref}"`
                    + (unchanged.length ? `; ${unchanged.length} already did or do not exist` : '')
                    + (resolves === null ? ' - WARNING: that name resolves nowhere yet, they will refuse to poll until it does' : '')
                    + '. The collector picks it up on each device\'s next poll.',
            });
            return;
        }

        if (path === '/api/devices/remove' && method === 'POST') {
            // AUTHORISED BEFORE THE BODY IS READ (review L3, the 09-28 rule):
            // the lesser action first, since every role that may delete may
            // also disable; the mode the body asks for is checked after it.
            if (!enforce(res, principal, 'device.disable')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const mode = normalizeMode(body.mode);
            if (mode === 'delete' && !enforce(res, principal, 'device.delete')) return;

            // The rules themselves live in src/devices/removal.ts and are
            // asserted offline by tools/test-onboarding.ts. What stays here is
            // the I/O: authorize, ask the store, apply the verdict, audit.
            const sel = normalizeNames(body.names, 1000, 'remove');
            if (!sel.ok) { sendJson(res, 400, { ok: false, detail: sel.detail }); return; }
            const names = sel.names;

            const pre = await OPS.previewDeviceRemoval(names);
            if (!pre.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${pre.reason})` }); return; }

            const plan = planRemoval(mode, pre.rows, CONFIG.rawRetentionDays);
            const verdict = gateRemoval(plan, body.confirm === true, body.confirmCount);
            if (!verdict.proceed) {
                sendJson(res, verdict.status, {
                    ok: false,
                    reason: verdict.reason,
                    detail: verdict.detail,
                    mode,
                    devices: plan.found.map((r) => ({
                        name: r.name, entities: Number(r.entities), shapes: Number(r.shapes),
                    })),
                    missing: plan.missing,
                    counts: {
                        devices: plan.found.length,
                        entities: plan.entities,
                        shapes: plan.shapes,
                        boards: plan.boards,
                    },
                    // Named so the client cannot invent the rule.
                    typedConfirmation: verdict.typedConfirmation,
                });
                return;
            }

            const r = mode === 'delete'
                ? await OPS.deleteDevices(names)
                : await OPS.disableDevices(names, mode === 'enable');
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const affected = r.rows.map((x) => x.name);
            // A deleted device must leave the Dashboard now, not at the next
            // rollup hour (found on the demo box 2026-10-09): every held
            // answer may name one. The next visit, or the minute's warm-up
            // while the Dashboard is in use, computes them again. Not for
            // disable or enable - the lists are the window's history, which
            // a stopped device still has.
            if (mode === 'delete' && affected.length > 0) dashboards.forget();
            await auth.audit(principal, `device.${mode}`, `${affected.length} device(s)`,
                { names: affected, entities: plan.entities, shapes: plan.shapes },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true, mode, affected, missing: plan.missing,
                entities: plan.entities, shapes: plan.shapes,
            });
            return;
        }

        // --- onboarding: probe, then add (U6) ----------------------------------
        //
        // TWO STEPS, AND THE SPLIT IS THE POINT. The add route accepts a probe
        // TOKEN, never an address, so a device that did not answer cannot be
        // added - a typo is refused here rather than sitting in the roster
        // rendering "down" forever. Ported in shape from SNMPCanvas, which
        // learned it the same way.
        //
        // The probe result is held SERVER-side against the token, which also
        // closes a time-of-check gap: the entity list the operator reviewed is
        // the list that gets written, not whatever the device says a minute
        // later.
        // SUBNET SCAN: the first five minutes on a fresh box. The suite's
        // install script seeded its board from nmap -sn; this is the same
        // idea as an action in the add form. Expand the CIDR (bounded at /22
        // - src/devices/cidr.ts says why), fping it on the collector thread,
        // and return the responders for the operator to review and probe.
        // Writes nothing: a host that pings is a candidate, not a device, and
        // the add flow's "a device that did not answer cannot be added"
        // property stays where it is.
        // TRACK / UNTRACK one or more entities on a named device. This is
        // the answer to "a down alert for a permanently dead port that I
        // cannot clear without deleting the switch": untracked entities feed
        // no conditions, so the open alert ages to source-removed within
        // ALERT_MISSING_SCANS healthy scans - the same path a deleted device
        // takes, no special case. Polling semantics differ by kind ON
        // PURPOSE (the parent's asymmetry, kept): an untracked interface is
        // still counter-polled so re-tracking has instant history, while an
        // untracked sensor is not polled at all. Re-running discovery does
        // not resurrect the choice (inserts are ON CONFLICT DO NOTHING);
        // "Rediscover + reset tracking" DOES overwrite it - resetting is
        // that button's whole job.
        // SPEED OVERRIDE on one interface. The engine has honored
        // speed_override_bps since the speed-trust port (override outranks a
        // conviction; utilization resumes against it) - this is the missing
        // control. NULL clears, and clearing while a conviction stands means
        // the interface goes back to unrated, which is correct: the operator
        // withdrew their number, not the measurement's verdict.
        if (path === '/api/device/speed' && method === 'POST') {
            if (!enforce(res, principal, 'device.speed')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = String(body.name ?? '');
            const index = String(body.index ?? '');
            const raw = body.bps;
            if (name === '' || index === '') {
                sendJson(res, 400, { ok: false, detail: 'need a device name and an interface index' });
                return;
            }
            let bps: number | null = null;
            if (raw !== null && raw !== undefined && raw !== '') {
                bps = Number(raw);
                if (!Number.isFinite(bps) || bps <= 0 || bps > 1e15 || !Number.isInteger(bps)) {
                    sendJson(res, 400, { ok: false, detail: 'bps must be a positive integer (or null to clear the override)' });
                    return;
                }
            }
            const dev = await OPS.devicesByName([name]);
            if (!dev.ok || dev.rows.length === 0) {
                sendJson(res, 404, { ok: false, detail: `no device named ${JSON.stringify(name)}` });
                return;
            }
            const r = await OPS.setSpeedOverride(dev.rows[0].id, index, bps);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rows.length === 0) {
                sendJson(res, 404, { ok: false, detail: `no interface with index ${JSON.stringify(index)} on ${name}` });
                return;
            }
            await auth.audit(principal, 'device.speed', name,
                { interface: r.rows[0].name, override_bps: bps }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name: r.rows[0].name, override_bps: r.rows[0].speed_override_bps });
            return;
        }
        // REMOVE A STALE INTERFACE (2026-10-19): a port the switch no longer
        // has - a LAG deleted, a card pulled - stays in the list as stale for
        // good, because the corpse sweep only takes a re-deal's leftovers.
        // ADMIN ONLY (device.delete): it takes the history with it, and
        // deleting is not an operator's (authorize.ts). Stale only, decided by
        // the store, not the page.
        if (path === '/api/device/interface/remove' && method === 'POST') {
            if (!enforce(res, principal, 'device.delete')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = typeof body.name === 'string' ? body.name : '';
            const code = typeof body.code === 'string' ? body.code : '';
            if (name === '' || code === '') {
                sendJson(res, 400, { ok: false, detail: 'need the device name and the interface code' });
                return;
            }
            const w = await OPS.removeStaleInterface(name, code);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            const r = w.rows[0];
            if (r === undefined) {
                sendJson(res, 404, { ok: false, detail: `no interface ${code} on ${name}` });
                return;
            }
            if (!r.removed) {
                sendJson(res, 409, {
                    ok: false,
                    detail: `${r.name} is not stale - the device still reports it, so it cannot be removed; untrack it to stop watching it`,
                });
                return;
            }
            await auth.audit(principal, 'interface.remove', `${name}/${r.name}`,
                { code, rules: r.rules }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true, removed: r.name, rules: r.rules,
                detail: `${r.name} removed from ${name}, with its history`
                    + (r.rules > 0 ? ` and ${r.rules} alert setting${r.rules === 1 ? '' : 's'} of its own` : '')
                    + '. If the device reports an interface of that name again, it arrives as new.',
            });
            return;
        }
        if (path === '/api/device/track' && method === 'POST') {
            if (!enforce(res, principal, 'device.track')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = String(body.name ?? '');
            const wanted = Array.isArray(body.entities) ? body.entities as Array<Record<string, unknown>> : [];
            if (name === '' || wanted.length === 0) {
                sendJson(res, 400, { ok: false, detail: 'need a device name and at least one {kind, index, tracked}' });
                return;
            }
            const dev = await OPS.devicesByName([name]);
            if (!dev.ok || dev.rows.length === 0) {
                sendJson(res, 404, { ok: false, detail: `no device named ${JSON.stringify(name)}` });
                return;
            }
            // BY CODE when the caller has one, which the device page always
            // does: code is the identity every row carries, index is not -
            // a planner-parked row has none, and matching on it made the
            // untrack a silent no-op (afternoon audit, finding 9). The
            // (kind, index) form stays for callers that only know the walk.
            const byCode = wanted.filter((e) => typeof e.code === 'string' && e.code !== '');
            const byIndex = wanted.filter((e) => !(typeof e.code === 'string' && e.code !== ''));
            const changedRows: Array<{ name: string; kind: string; tracked: boolean }> = [];
            if (byCode.length > 0) {
                const t = await OPS.setEntitiesTrackedByCode(
                    dev.rows[0].id,
                    byCode.map((e) => String(e.code)),
                    byCode.map((e) => e.tracked === true),
                );
                if (!t.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${t.reason})` }); return; }
                changedRows.push(...t.rows);
            }
            if (byIndex.length > 0) {
                const t = await OPS.retrackEntities(
                    dev.rows[0].id,
                    byIndex.map((e) => String(e.kind ?? 'if')),
                    byIndex.map((e) => String(e.index ?? '')),
                    byIndex.map((e) => e.tracked === true),
                );
                if (!t.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${t.reason})` }); return; }
                changedRows.push(...t.rows);
            }
            const t = { rows: changedRows };
            // Untracking a service check is PAUSING it (slice 58): the
            // collector stops running it, so tell it now rather than at the
            // next minute.
            if (t.rows.some((x) => isCheckKind(x.kind))) checksChanged();
            await auth.audit(principal, 'device.track', name,
                { changed: t.rows.map((x) => `${x.name}=${x.tracked ? 'tracked' : 'untracked'}`) },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, changed: t.rows.map((x) => ({ name: x.name, tracked: x.tracked })) });
            return;
        }
        // --- service checks (slice 58) ---------------------------------------
        //
        // Add, edit and test share one parse: the device by name, the kind
        // (from the body to add or test, from the stored row to edit - a
        // check never changes kind), the definition through parseCheckDef,
        // the name. What comes back from a test is outcome, timings and pass
        // or fail; the response body never leaves the collector thread.
        if ((path === '/api/checks' || path === '/api/checks/update' || path === '/api/checks/test')
            && method === 'POST') {
            if (!enforce(res, principal, 'check.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const deviceName = String(body.device ?? '');
            const dev = await OPS.devicesByName([deviceName]);
            if (!dev.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${dev.reason})` }); return; }
            const d = dev.rows[0];
            if (d === undefined) { sendJson(res, 404, { ok: false, detail: `no device named ${JSON.stringify(deviceName)}` }); return; }
            const own = await OPS.deviceChecks(d.id);
            if (!own.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${own.reason})` }); return; }
            const editing = path === '/api/checks/update' ? String(body.code ?? '') : null;
            let kind: CheckKind;
            if (editing !== null) {
                const row = own.rows.find((c) => c.code === editing);
                if (row === undefined || !isCheckKind(row.kind)) {
                    sendJson(res, 404, { ok: false, detail: `${deviceName} has no check ${JSON.stringify(editing)}` });
                    return;
                }
                kind = row.kind;
            } else {
                if (!isCheckKind(body.kind)) { sendJson(res, 400, { ok: false, detail: 'kind is svc-http or svc-tcp' }); return; }
                kind = body.kind;
            }
            const parsed = parseCheckDef(kind, body);
            if (!parsed.ok) { sendJson(res, 400, { ok: false, detail: parsed.detail }); return; }
            const nm = parseCheckName(body.name, defaultCheckName(kind, parsed.def));
            if (!nm.ok) { sendJson(res, 400, { ok: false, detail: nm.detail }); return; }
            const target = `${deviceName}/${nm.name}`;
            const details = {
                kind, target: checkTarget(kind, parsed.def), intervalS: parsed.def.intervalS,
                ...(kind === 'svc-http' ? {
                    verifyTls: (parsed.def as HttpCheckDef).verifyTls,
                    assertion: (parsed.def as HttpCheckDef).assertion?.type ?? null,
                } : {}),
            };

            if (path === '/api/checks/test') {
                let r: CheckResult;
                try {
                    r = await testCheck(kind, parsed.def, d.host, d.ping_rtt_ms);
                } catch (err) {
                    sendJson(res, 503, { ok: false, detail: (err as Error).message });
                    return;
                }
                // Audited: a test is RSCanvas fetching a URL on an admin's
                // word, which is the act the trail exists to record, saved
                // or not.
                await auth.audit(principal, 'check.test', target, { ...details, outcome: r.outcome }, inetOrNull(clientIp(req)));
                sendJson(res, 200, { ok: true, result: { ...r, outcomeText: OUTCOME_TEXT[r.outcome] } });
                return;
            }

            // THROUGHPUT TESTS RUN ONE AT A TIME (slice 61), so a new or
            // changed one is judged against all of them, fleet-wide, and a
            // schedule that cannot fit is refused here with its numbers -
            // never quietly stretched until hourly means every seventy minutes.
            if (kind === 'path-tput') {
                const all = await OPS.throughputChecks();
                if (!all.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${all.reason})` }); return; }
                const others = all.rows.filter((x) => x.code !== editing)
                    .map((x) => storedDef('path-tput', x.extra)).filter((x): x is CheckDef => x !== null) as ThroughputCheckDef[];
                const fit = throughputFits([...others, parsed.def as ThroughputCheckDef]);
                if (!fit.ok) { sendJson(res, 409, { ok: false, detail: fit.detail }); return; }
            }
            if (own.rows.some((c) => c.name === nm.name && c.code !== editing)) {
                sendJson(res, 409, { ok: false, detail: `${deviceName} already has a check named ${JSON.stringify(nm.name)}` });
                return;
            }
            const extra = JSON.stringify(parsed.def);
            if (editing !== null) {
                const w = await OPS.updateCheck(d.id, editing, nm.name, extra);
                if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
                if (w.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'that check is gone' }); return; }
                await auth.audit(principal, 'check.update', target, { ...details, code: editing }, inetOrNull(clientIp(req)));
                checksChanged();
                sendJson(res, 200, { ok: true, code: editing, detail: `${nm.name} saved - the next run uses it` });
                return;
            }
            const taken = await OPS.takenCodes();
            if (!taken.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${taken.reason})` }); return; }
            // The code is minted like any entity's, from the device and the
            // check's name, and persisted - a board can bind to it like a
            // sensor's.
            const code = generateCode(deviceName, `check:${nm.name}`, new Set(taken.rows.map((t) => t.code)));
            let w;
            try {
                w = await OPS.insertCheck(d.id, kind, nm.name, code, extra);
            } catch (err) {
                const e = err as { code?: string; message: string };
                if (e.code === '23505') {
                    sendJson(res, 409, { ok: false, detail: 'another entity took that code a moment ago - save again' });
                    return;
                }
                throw err;
            }
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            await auth.audit(principal, 'check.create', target, { ...details, code }, inetOrNull(clientIp(req)));
            checksChanged();
            sendJson(res, 200, { ok: true, code, detail: `${nm.name} added - its first run is within one interval` });
            return;
        }
        if (path === '/api/checks/delete' && method === 'POST') {
            if (!enforce(res, principal, 'check.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const deviceName = String(body.device ?? '');
            const code = String(body.code ?? '');
            const dev = await OPS.devicesByName([deviceName]);
            if (!dev.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${dev.reason})` }); return; }
            const d = dev.rows[0];
            if (d === undefined) { sendJson(res, 404, { ok: false, detail: `no device named ${JSON.stringify(deviceName)}` }); return; }
            const w = await OPS.deleteCheck(d.id, code);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            const gone = w.rows[0];
            if (gone === undefined) { sendJson(res, 404, { ok: false, detail: `${deviceName} has no check ${JSON.stringify(code)}` }); return; }
            await auth.audit(principal, 'check.delete', `${deviceName}/${gone.name}`, { code, kind: gone.kind }, inetOrNull(clientIp(req)));
            checksChanged();
            sendJson(res, 200, { ok: true, detail: `${gone.name} removed - its history stays until raw retention ages it out` });
            return;
        }
        if (path === '/api/devices/scan' && method === 'POST') {
            if (!enforce(res, principal, 'device.create')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const cidr = expandCidr(String(body.cidr ?? ''));
            if (!cidr.ok) { sendJson(res, 400, { ok: false, detail: cidr.detail }); return; }
            // Already-known hosts are reported so the operator sees what a
            // scan would ADD, not a list that is mostly the roster again.
            const known = await OPS.knownDevices([], cidr.hosts);
            const knownHosts = new Set(known.ok ? known.rows.map((k) => k.host) : []);
            let found: Array<{ host: string; rttMs: number | null }>;
            try {
                found = await scanHosts(cidr.hosts) as Array<{ host: string; rttMs: number | null }>;
            } catch (err) {
                sendJson(res, 503, { ok: false, detail: (err as Error).message });
                return;
            }
            await auth.audit(principal, 'device.scan', String(body.cidr ?? ''),
                { swept: cidr.hosts.length, answered: found.length }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true, swept: cidr.hosts.length,
                hosts: found.map((h) => ({ host: h.host, rttMs: h.rttMs, known: knownHosts.has(h.host) })),
            });
            return;
        }
        if (path === '/api/devices/probe' && method === 'POST') {
            if (!enforce(res, principal, 'device.create')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const parsed = normalizeProbeRequest(body, 500);
            if (!parsed.ok) { sendJson(res, 400, { ok: false, detail: parsed.detail }); return; }
            const { hosts, version, port, credentialRef } = parsed.req;

            let results: Array<Record<string, unknown>>;
            try {
                // A REFERENCE crosses the thread boundary, never a secret.
                // The collector resolves it from the environment, which is
                // where secrets live by standing decision - main has no
                // business holding a community string even briefly.
                results = await probeDevices(
                    hosts.map((h) => ({ host: h, port, version, credentialRef })),
                ) as Array<Record<string, unknown>>;
            } catch (err) {
                sendJson(res, 503, { ok: false, detail: (err as Error).message });
                return;
            }

            // Already-known is its own outcome, not an error. Onboarding gets
            // retried after fixing two credentials, and a retry that fails on
            // the successes is a retry nobody runs. Known means the same
            // address AND port; probeStanding owns that call.
            const proposed = results.map((r) => probedName(r));
            const known = await OPS.knownDevices(proposed, hosts);
            if (!known.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${known.reason})` }); return; }

            const token = crypto.randomBytes(16).toString('base64url');
            probeCache.set(token, {
                results, port, version, credentialRef,
                pollIntervalS: normalizePollInterval(body.pollIntervalS, 30),
                expires: Date.now() + PROBE_TTL_MS,
            });
            sweepProbeCache();

            await auth.audit(principal, 'device.probe', `${hosts.length} host(s)`,
                { answered: results.filter((r) => r.ok).length }, inetOrNull(clientIp(req)));

            // THE LOCATION SUGGESTION, computed here because this is the only
            // moment sysLocation is worth anything.
            //
            // It is an ONBOARDING ACCELERATOR for shops that already keep the
            // field tidy, and it must cost everyone else nothing. So the whole
            // design is TWO NUMBERS shown before anything is created: "405 of
            // 450 devices reported 4 distinct locations" is an obvious yes,
            // "38 of 450 reported 31" is an obvious no, and the operator
            // decides in one glance without the product guessing whether they
            // are disciplined.
            //
            // sysLocation is DEVICE-CONTROLLED, so this is the one sanctioned
            // use of it: a suggestion a human confirms, never a direct write
            // into the operator-owned column. See sql/slice11.sql.
            const grouped = suggestLocations(results);
            const near = grouped.distinct > 1
                // WRITE-IN-LOOP-OK: the .map on the next line BUILDS THE
                // ARGUMENT to one batched call - it is the batching this
                // checker exists to encourage, not a callback wrapping an
                // await. scan() matches CALL and LOOP against the same line
                // and treats a braceless `.map((` as a single-line loop, so
                // argument construction and iteration are indistinguishable
                // to it. Its own header calls that a floor rather than a
                // proof; this is the floor being met, and the marker is the
                // escape hatch it documents for exactly this case.
                ? await OPS.locationNearMisses(grouped.groups.map((g) => g.value))
                : { ok: true as const, rows: [] };
            const suggestion = {
                ...grouped,
                // Named pairs, not a count: "18 locations, 2 look like typos"
                // sends somebody hunting; naming them ends the hunt.
                nearMisses: near.ok ? near.rows : [],
            };

            // THE REPORT IS THE FEATURE. An operator who sees 187 answered and
            // 13 refused makes a decision; one who is told "imported 187"
            // learns nothing about the 13.
            sendJson(res, 200, {
                ok: true,
                probeToken: token,
                expiresInS: Math.round(PROBE_TTL_MS / 1000),
                locationSuggestion: suggestion,
                devices: results.map((r) => ({
                    host: r.host,
                    ok: r.ok,
                    name: probedName(r),
                    sysDescr: r.sysDescr,
                    sysLocation: r.sysLocation,
                    // Interfaces and sensors reported SEPARATELY: "25
                    // interfaces, 9 sensors" is a review a human can sanity
                    // check against the box they know; one merged count is
                    // not.
                    entities: Array.isArray(r.entities)
                        ? (r.entities as Array<{ kind?: string }>).filter((e) => e.kind === 'if').length : 0,
                    sensors: Array.isArray(r.entities)
                        ? (r.entities as Array<{ kind?: string }>).filter((e) => e.kind !== 'if').length : 0,
                    tracked: r.trackedCount ?? 0,
                    // What "active ports only" would keep, so the choice is
                    // made against a number rather than a guess.
                    trackedUp: r.trackedUpCount ?? 0,
                    ...standingFields(probeStanding(probedName(r), String(r.host), port, known.rows)),
                    // Beta list S6: interfaces or sensors past the device's
                    // cap, or a sensor discovery cut short - said before the
                    // add, so nobody learns it from a missing port.
                    notes: Array.isArray(r.notes) ? r.notes : [],
                    error: r.error,
                    errorKind: r.errorKind,
                })),
            });
            return;
        }

        if (path === '/api/devices' && method === 'POST') {
            if (!enforce(res, principal, 'device.create')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            sweepProbeCache();
            const probe = probeCache.get(String(body.probeToken ?? ''));
            if (probe === undefined) {
                sendJson(res, 400, {
                    ok: false,
                    reason: 'probe-expired',
                    detail: 'that probe has expired or was never made - run the probe again. '
                        + 'A device can only be added from a probe that answered.',
                });
                return;
            }
            // THE TWO CHOICES (src/devices/onboard.ts): track all ports or
            // the active ones, and link-down alerts on or manual. Refused
            // before anything is written, and manual needs the right to
            // write alert rules, because that is what it writes - an add
            // must not be a side door to muting.
            const parsedChoices = parseOnboardChoices(body);
            if (!parsedChoices.ok) { sendJson(res, 400, { ok: false, detail: parsedChoices.detail }); return; }
            const choices = parsedChoices.choices;
            if (choices.linkDown === 'manual' && !authorize(principal, 'alertrule.write').allowed) {
                sendJson(res, 403, {
                    ok: false,
                    detail: 'manual link-down alerts writes an alert rule, which this account may not - '
                        + 'add with link-down alerts on, or ask an admin',
                });
                return;
            }
            // NAMED, NOT DISCOVERED: the caller lists which probed hosts to
            // accept. Absent means all that answered, which is the common case
            // and is still bounded by the probe the operator just read.
            const accept = Array.isArray(body.accept)
                ? new Set(body.accept.map((h) => String(h))) : null;

            // CODES ARE COLLISION-CHECKED AT MINT and are FROZEN once written,
            // because they live in .xcanvas files on other people's disks. So
            // the existing set is read once and grown as this batch mints -
            // minting 200 devices against a stale snapshot would collide
            // within the batch itself, which no per-device check would catch.
            const taken = await OPS.takenCodes();
            if (!taken.ok) {
                sendJson(res, 503, { ok: false, detail: `store refused (${taken.reason})` });
                return;
            }
            const takenCodes = new Set(taken.rows.map((t) => t.code));
            const mint = (deviceName: string, entityName: string): string => {
                const c = generateCode(deviceName, entityName, takenCodes);
                takenCodes.add(c);
                return c;
            };

            // WHICH ONES, decided in src/devices/onboard.ts: not-accepted is
            // omitted silently because it was never proposed, and did-not-
            // answer is refused and NAMED. That refusal is U6's central claim
            // and is asserted offline in tools/test-onboarding.ts.
            const selection = selectForAdd(probe.results, accept);
            const added: string[] = [];
            const skipped = selection.skipped;
            // EXPLICIT NAMES, per host, the accept-by-map shape the location
            // suggestion already uses: `names: { "<probed host>": "<name>" }`.
            // This is the way OUT of a sysName collision (ruling 5) - twelve
            // factory-default switches all called `switch` cannot all keep
            // that name, nothing is ever auto-renamed, and a refusal with no
            // door is a dead end. Validated per item to the rename route's
            // own rules, because both land in the same column.
            const explicitNames = (typeof body.names === 'object' && body.names !== null)
                ? body.names as Record<string, unknown> : {};
            // Name collisions counted as their OWN category beside the
            // report, never folded into "already known" - the fold was the
            // defect: a third of a fleet vanished behind a message that
            // could not distinguish a rerun from a theft.
            let nameCollisions = 0;
            // Entities a probe returned twice under the same identity, dropped
            // here and NAMED in the response. Reported rather than swallowed
            // because the duplicate is a defect in discovery - two sensors
            // claiming one index means one of them is invisible - and the
            // operator is the only person who can see it happened.
            const collisions: Array<{ device: string; dropped: string }> = [];
            for (const r of selection.write) {
                const host = String(r.host);
                const override = normalizeExplicitName(explicitNames[host]);
                if (!override.ok) { skipped.push({ host, why: override.detail }); continue; }
                const name = override.name ?? probedName(r);
                const all = (r.entities ?? []) as Array<Record<string, unknown>>;
                // DE-DUPLICATED BEFORE THE WRITE, first occurrence wins. A
                // collision used to be a unique violation that THREW, so a
                // single bad sensor pair on one device answered "internal
                // error" and rolled back every device after it in the batch.
                const seen = new Set<string>();
                const ents = all.filter((e) => {
                    const key = `${String(e.kind ?? 'if')} ${String(e.snmpIndex)}`;
                    if (seen.has(key)) {
                        collisions.push({ device: name, dropped: `${String(e.name)} (${key.replace(' ', ' index ')})` });
                        return false;
                    }
                    seen.add(key);
                    return true;
                });
                // WRITE-IN-LOOP-OK: one statement per DEVICE, and the loop is
                // an operator action rather than a poll. Each insert is atomic
                // by design - device and its entities together - and batching
                // every device into one statement would trade that away:
                // a half-written device polls forever against a partial
                // interface list. 200 statements once at onboarding is not the
                // 331/s forever that this checker exists to catch, and the
                // per-device outcome is also what the report needs (added,
                // already known, refused) - a single batched write could not
                // say which of the two hundred was which.
                //
                // ONE DEVICE MUST NOT ABORT THE BATCH. laneQuery returns an
                // Outcome for lane refusals but a driver or constraint error
                // THROWS, and an uncaught throw here reached the top-level
                // handler as a bare "internal error" - so the operator saw one
                // useless sentence, the devices already written stayed
                // written, and everything behind the failure was silently
                // lost. That is the shape that made this bug unfindable from
                // the outside: the batch that failed and the batch that half
                // worked looked identical.
                //
                // The refusal now belongs to the DEVICE, is named with the
                // driver's own message, and the loop continues. A per-item
                // failure reported per item is the difference between "add 23
                // devices" being a coin flip and being a report.
                let w: Awaited<ReturnType<typeof OPS.insertDeviceWithEntities>> | undefined;
                let refusal: string | null = null;
                // A CODE RACE IS RETRIED, NOT REPORTED AS A BAD DEVICE
                // (2026-09-24, the lab-5 ingest run). takenCodes is read once
                // per REQUEST, so two adds running at once cannot see each
                // other's new codes; at 30,000 entities in a space of about a
                // million, birthday collisions between them are expected, and
                // the loser was refused outright - 6 of 292 dense devices at
                // concurrency 8, each reported as "refused by the database".
                // The codes are only the key, not the device, so a collision
                // on either code index re-reads what is taken and mints again.
                for (let attempt = 1; attempt <= 3; attempt++) {
                    try {
                        // WRITE-IN-LOOP-OK: one statement per DEVICE, per the
                        // paragraph above, retried at most twice on a code
                        // race - the try/catch moved the call away from that
                        // marker, and the checker is right that a marker
                        // separated from its call proves nothing about the call.
                        w = await OPS.insertDeviceWithEntities(
                        name, host, probe.port, probe.version, probe.credentialRef,
                        probe.pollIntervalS,
                        r.sysName as string | null, r.sysDescr as string | null,
                        r.sysLocation as string | null, mint(name, 'uptime'),
                        // The kind comes from the probe now (sensors slice): 'if'
                        // for interfaces, the sensor kinds beside them, each with
                        // its polling instruction in extra.
                        ents.map((e) => String(e.kind ?? 'if')),
                        ents.map((e) => String(e.snmpIndex)),
                        ents.map((e) => String(e.name)),
                        ents.map((e) => (e.descr ?? null) as string | null),
                        ents.map((e) => (e.alias ?? null) as string | null),
                        ents.map((e) => (e.speedBps ?? null) as number | null),
                        ents.map((e) => trackedFor(e, choices.track)),
                        ents.map((e) => mint(name, String(e.name))),
                        ents.map((e) => (e.extra ? JSON.stringify(e.extra) : null)),
                        );
                        refusal = null;
                        break;
                    } catch (err) {
                        const e = err as { message?: string; constraint?: string; detail?: string; code?: string };
                        const codeRace = e.code === '23505'
                            && (e.constraint === 'entities_code_idx' || e.constraint === 'devices_uptime_code_idx');
                        if (codeRace && attempt < 3) {
                            // WRITE-IN-LOOP-OK: a READ, and only on a code race
                            // - at most twice per device, never on the path an
                            // uncontended add takes.
                            const fresh = await OPS.takenCodes();
                            if (fresh.ok) for (const t of fresh.rows) takenCodes.add(t.code);
                            log(`add of ${name} (${host}): a concurrent add took one of its codes `
                                + `(${e.constraint}) - minting again (attempt ${attempt + 1} of 3)`);
                            continue;
                        }
                        // The CONSTRAINT name is the useful half and a bare
                        // message usually omits it, so both travel.
                        refusal = `refused by the database: ${e.message ?? String(err)}`
                            + (e.constraint ? ` [constraint ${e.constraint}]` : '')
                            + (e.detail ? ` - ${e.detail}` : '');
                        break;
                    }
                }
                if (refusal !== null || w === undefined) {
                    const why = refusal ?? 'refused by the database';
                    log(`add of ${name} (${host}) failed: ${why}`);
                    skipped.push({ host, why });
                    continue;
                }
                if (!w.ok) { skipped.push({ host, why: `store refused (${w.reason})` }); continue; }
                // Three outcomes now, and the judgement is onboard.ts's so
                // the matrix is pinned offline: added; genuinely already
                // known (same host and port); or a COLLISION - this name
                // belongs to a different target - refused with the incumbent
                // named and the way out stated (ruling 5).
                const o = addOutcome(name, host, w.rows[0], override.name !== null);
                if (o.kind !== 'added') {
                    if (o.kind === 'collision') nameCollisions++;
                    skipped.push({ host, why: o.why });
                    continue;
                }
                added.push(name);
            }

            // FORCE ADD (the operator's LibreNMS comparison, 2026-09-01):
            // no-answer hosts from THIS probe, added anyway as pending rows.
            // The judgement is selectForForce's, pinned offline: a host
            // outside the probe is refused (force is not a side door for
            // arbitrary addresses), and one that ANSWERED is refused too
            // (accepting it normally keeps the discovery force would drop).
            // The rows are credential-and-address only; the ordinary poller
            // discovers everything on first contact, and until then the one
            // status definition reads them as 'pending' - no device-down
            // alert for a host that has only ever been a promise.
            const forceList = Array.isArray(body.force) ? body.force.map((h) => String(h)) : [];
            const forced: string[] = [];
            if (forceList.length > 0) {
                const sel = selectForForce(probe.results, forceList);
                skipped.push(...sel.skipped);
                for (const r of sel.write) {
                    const host = String(r.host);
                    const override = normalizeExplicitName(explicitNames[host]);
                    if (!override.ok) { skipped.push({ host, why: override.detail }); continue; }
                    // No sysName exists to propose a name, so the address
                    // stands in until the operator renames - same posture as
                    // the ping path's typed identity.
                    const name = override.name ?? host;
                    let w;
                    try {
                        // WRITE-IN-LOOP-OK: one statement per forced device
                        // on an operator's explicit list, bounded by the
                        // probe batch - an onboarding action, not a poll
                        // path; same shape as the probed loop above.
                        w = await OPS.forceAddDevice(
                            name, host, probe.port, probe.version,
                            probe.credentialRef, probe.pollIntervalS, mint(name, 'uptime'));
                    } catch (err) {
                        skipped.push({ host, why: `refused by the database: ${(err as Error).message}` });
                        continue;
                    }
                    if (!w.ok) { skipped.push({ host, why: `store refused (${w.reason})` }); continue; }
                    const o = addOutcome(name, host, w.rows[0], true);
                    if (o.kind !== 'added') {
                        if (o.kind === 'collision') nameCollisions++;
                        skipped.push({ host, why: o.why });
                        continue;
                    }
                    forced.push(name);
                }
            }
            // APPLY THE ACCEPTED LOCATIONS, if any. The client sends back a
            // map of { reportedValue: chosenName } - so accepting is one
            // decision, renaming is the same decision with a different string,
            // and rejecting is simply leaving the value out. There is no
            // separate reject verb because absence already means it.
            //
            // Applied AFTER the inserts and only to names that were added, so
            // a re-run cannot retag devices somebody has since moved by hand.
            const accepted = (typeof body.locations === 'object' && body.locations !== null)
                ? body.locations as Record<string, unknown> : {};
            let tagged = 0;
            for (const group of locationAssignments(probe.results, accepted, new Set(added))) {
                // WRITE-IN-LOOP-OK: one statement per accepted LOCATION, not
                // per device - a handful of groups, each tagging its whole set
                // in a single UPDATE. The per-device shape this checker exists
                // to catch would be inside applyLocationToDevices, and is not.
                const t = await OPS.applyLocationToDevices(group.names, group.location);
                if (t.ok) tagged += t.rowCount;
            }

            // APPLICATION AT ADD TIME (slice 30). Location arrives SUGGESTED,
            // because devices report sysLocation; application never can -
            // nothing on a box knows it serves Exchange - so it is one typed
            // value for the whole batch, applied like an accepted location.
            // The operator asked for this after tagging six guest PCs one
            // page at a time: the add flow already knew the group, and made
            // them say it again afterwards.
            const application = typeof body.application === 'string' && body.application.trim() !== ''
                ? body.application.trim().slice(0, 120) : null;
            let taggedApp = 0;
            if (application !== null && added.length > 0) {
                const t = await OPS.applyApplicationToDevices(added, application);
                if (t.ok) taggedApp = t.rowCount;
            }

            // MANUAL LINK-DOWN: one device-wide mute per device this request
            // created, in one statement. AFTER the inserts and only for names
            // that were added, so a refused collision cannot mute the
            // incumbent that owns the name. The window between the insert and
            // this write is harmless: the scan reads only polled devices, and
            // a raise needs consecutive scans. A refused write leaves the
            // devices added with alerts ON, and the report says so - the
            // loud failure, not the quiet one.
            const created = [...new Set([...added, ...forced])];
            let linkDownManual: string[] = [];
            let linkDownRefused: string | null = null;
            if (choices.linkDown === 'manual' && created.length > 0) {
                const m = await OPS.muteLinkDownForDevices(created, 'link-down alerts manual, chosen at onboarding');
                if (m.ok) linkDownManual = m.rows.map((r) => r.host);
                else linkDownRefused = `link-down alerts are ON for these devices - the mute was refused (${m.reason})`;
            }

            await auth.audit(principal, 'device.create', `${added.length + forced.length} device(s)`,
                {
                    added, skipped: skipped.length, tagged, collisions: collisions.length,
                    nameCollisions, track: choices.track, linkDownAlerts: choices.linkDown,
                    ...(linkDownManual.length > 0 ? { linkDownManual } : {}),
                    ...(linkDownRefused !== null ? { linkDownRefused } : {}),
                    ...(forced.length > 0 ? { forced } : {}),
                    ...(application !== null ? { application, taggedApp } : {}),
                },
                inetOrNull(clientIp(req)));
            // `collisions` is the SENSOR pairs dropped at de-dup;
            // `nameCollisions` counts refused sysName thefts (ruling 5) -
            // two different defects that both earned the word, kept apart.
            // `forced` is separate from `added` because the report must not
            // let "pending first contact" read as "probed and discovered".
            sendJson(res, 200, {
                ok: true, added, forced, skipped, tagged, taggedApp, collisions, nameCollisions,
                track: choices.track, linkDownAlerts: choices.linkDown, linkDownManual, linkDownRefused,
            });
            return;
        }

        // --- device grouping (slice 11) ----------------------------------------
        //
        // The first route in the product that mutates a DEVICE. It writes
        // exactly two columns and nothing else can, which is the invariant
        // slice11.sql spells out: location and application are
        // operator-assigned, and the monitored device must never get a say in
        // which group its own outage is counted in.
        // RENAME. The name is the key under alerts and host overrides, so
        // the store carries it across all of them in one statement
        // (renameDevice). A collision is checked before the write and
        // caught after it: the unique constraint is the real guard, the
        // pre-check is the readable error, and the catch is the race
        // between two admins renaming at once.
        if (path === '/api/device/rename' && method === 'POST') {
            if (!enforce(res, principal, 'device.rename')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const from = typeof body.name === 'string' ? body.name : '';
            // ONE definition of what a device name may be (AUDIT-2026-09-01
            // finding 3): this route's trim, length cap and control-character
            // test and the add path's explicit-name override are the same rule
            // landing in the same column, and for one day they were two copies
            // with byte-identical messages - the section-21 class, created by
            // the commit that was fixing an instance of it. normalizeExplicitName
            // owns the rule now, and check-call-sites pins both consumers so the
            // day one site gains a character and the other does not fails the
            // build instead of waiting for an operator.
            const norm = normalizeExplicitName(body.newName);
            if (!norm.ok) { sendJson(res, 400, { ok: false, detail: norm.detail }); return; }
            const to = norm.name ?? '';
            if (from === '' || to === '') { sendJson(res, 400, { ok: false, detail: 'name and newName are required' }); return; }
            if (to === from) { sendJson(res, 400, { ok: false, detail: 'that is already its name' }); return; }
            const clash = await OPS.devicesByName([to]);
            if (clash.ok && clash.rows.length > 0) {
                sendJson(res, 409, { ok: false, detail: `a device named ${JSON.stringify(to)} already exists` });
                return;
            }
            // A notify policy already standing for the NEW name is the one
            // thing the cascade cannot carry (UNIQUE (scope, target)). The
            // store lets a SQL error PROPAGATE (pool.ts: only a statement
            // timeout becomes a refused outcome), so the whole statement
            // fails as a thrown unique violation - caught here and named,
            // so the operator is told which policy to remove rather than
            // that the rename "failed". The first cut of this cascade
            // dropped this catch on the belief that the store returned it
            // as an outcome; the scratch suite's clash step found out.
            let r;
            try {
                r = await OPS.renameDevice(from, to);
            } catch (err) {
                const e = err as { code?: string; table?: string; message: string };
                if (e.code === '23505' && e.table === 'notify_policy') {
                    sendJson(res, 409, { ok: false, detail: `a notify policy already exists for ${JSON.stringify(to)}; remove it first, then rename` });
                    return;
                }
                sendJson(res, 409, { ok: false, detail: `rename refused: ${e.message}` });
                return;
            }
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const row = r.rows[0];
            if (!row || row.renamed === 0) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            await auth.audit(principal, 'device.rename', from, {
                to, alerts_carried: row.alerts, overrides_carried: row.overrides,
                windows_carried: row.windows, policies_carried: row.policies, boards_carried: row.boards,
                rules_carried: row.rules,
            }, inetOrNull(clientIp(req)));
            // A log rule scoped to this device was carried: the ingest thread
            // holds its scope by name and is told now, not at its next poll.
            if (row.rules > 0) eventRulesChanged();
            sendJson(res, 200, {
                ok: true, name: to, alerts: row.alerts, overrides: row.overrides,
                windows: row.windows, policies: row.policies, boards: row.boards, rules: row.rules,
            });
            return;
        }
        if (path === '/api/device/address' && method === 'POST') {
            // Move a device to another address without losing it. The only
            // path before 2026-09-15 was delete and re-add, which threw away
            // every sample the device had ever produced.
            if (!enforce(res, principal, 'device.address')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = typeof body.name === 'string' ? body.name : '';
            const host = typeof body.host === 'string' ? body.host.trim() : '';
            if (name === '' || host === '') { sendJson(res, 400, { ok: false, detail: 'name and host are required' }); return; }
            // An ADDRESS, not a hostname: the column is inet and the poller
            // hands it to the SNMP session verbatim, so the check that
            // Postgres would make on write is made here with the reason.
            if (isIP(host) === 0) { sendJson(res, 400, { ok: false, detail: `${JSON.stringify(host)} is not an IPv4 or IPv6 address` }); return; }
            let port: number | null = null;
            if (body.snmp_port !== undefined && body.snmp_port !== null && body.snmp_port !== '') {
                const p = Number(body.snmp_port);
                if (!Number.isInteger(p) || p < 1 || p > 65535) { sendJson(res, 400, { ok: false, detail: 'snmp_port must be an integer from 1 to 65535' }); return; }
                port = p;
            }
            const cur = await OPS.devicesByName([name]);
            if (!cur.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${cur.reason})` }); return; }
            const before = cur.rows[0];
            if (!before) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            if (before.host === host && (port === null || port === before.snmp_port)) {
                sendJson(res, 400, { ok: false, detail: 'that is already its address' });
                return;
            }
            let r;
            try {
                r = await OPS.setDeviceAddress(name, host, port);
            } catch (err) {
                // The store throws SQL errors; the only one this statement
                // can raise past isIP is Postgres disagreeing about the
                // literal, which is a request problem, not a store one.
                sendJson(res, 400, { ok: false, detail: `move refused: ${(err as Error).message}` });
                return;
            }
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const row = r.rows[0];
            if (!row) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            await auth.audit(principal, 'device.address', name, {
                from: `${before.host}:${before.snmp_port}`, to: `${row.host}:${row.snmp_port}`,
            }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name, host: row.host, snmp_port: row.snmp_port });
            return;
        }
        if (path === '/api/maintenance' && method === 'GET') {
            if (!enforce(res, principal, 'alerts.read')) return;
            const w = await OPS.maintenanceWindows();
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            const s = await OPS.maintenanceSchedules();
            if (!s.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${s.reason})` }); return; }
            sendJson(res, 200, {
                ok: true, windows: w.rows,
                // Repeating windows (slice 61), each with the sentence that
                // names it and its occurrence open now or next.
                schedules: s.rows.map((r) => ({ ...r, summary: describeRepeat(r.days, r.start_time, r.minutes) })),
            });
            return;
        }
        if (path === '/api/maintenance' && method === 'POST') {
            if (!enforce(res, principal, 'alert.suppress')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const scope = typeof body.scope === 'string' ? body.scope : '';
            if (!['device', 'location', 'application', 'all'].includes(scope)) {
                sendJson(res, 400, { ok: false, detail: 'scope must be device, location, application or all' });
                return;
            }
            const target = typeof body.target === 'string' ? body.target.trim() : '';
            if ((scope === 'all') !== (target === '')) {
                sendJson(res, 400, {
                    ok: false,
                    detail: scope === 'all' ? 'scope all takes no target' : `scope ${scope} requires a target`,
                });
                return;
            }
            // A REPEATING window (slice 61): weekdays, a local time, a length
            // and the zone it was meant in, instead of two timestamps. No end
            // date - each occurrence ends, and what is still active then is
            // delivered - but never over everything: a standing quiet hour
            // for the whole estate is a different feature from a backup's.
            if (body.repeat !== undefined) {
                if (scope === 'all') {
                    sendJson(res, 400, { ok: false, detail: 'a repeating window names a device, location or application - not everything' });
                    return;
                }
                const rep = normalizeRepeat(body.repeat, isTimeZone);
                if (!rep.ok) { sendJson(res, 400, { ok: false, detail: rep.detail }); return; }
                const m = await OPS.maintenanceTargetCount(scope, target);
                if (!m.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${m.reason})` }); return; }
                if ((m.rows[0]?.n ?? '0') === '0') {
                    sendJson(res, 404, { ok: false, detail: `no device matches ${scope} ${JSON.stringify(target)}` });
                    return;
                }
                const note = typeof body.note === 'string' && body.note.trim() !== ''
                    ? body.note.trim().slice(0, 500) : null;
                const { days, at, minutes } = rep.req;
                // Stored under the DATABASE'S name for the zone: the windows'
                // own queries read this column into AT TIME ZONE.
                const tz = await queryZone(res, rep.req.tz);
                if (tz === null) return;
                const made = await OPS.createMaintenanceSchedule(scope, target, days, at, minutes, tz, note,
                    principal.kind === 'user' ? principal.username : 'unknown');
                if (!made.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${made.reason})` }); return; }
                if (made.rows.length === 0) {
                    sendJson(res, 400, { ok: false, detail: `the database does not know the time zone ${JSON.stringify(tz)}` });
                    return;
                }
                const summary = describeRepeat(days, at, minutes);
                await auth.audit(principal, 'alert.suppress', `${scope}:${target}`,
                    { repeat: summary, days, at, minutes, tz, note }, inetOrNull(clientIp(req)));
                sendJson(res, 200, { ok: true, id: made.rows[0]?.id ?? null, schedule: true, summary, tz });
                return;
            }
            // Both ends are REQUIRED (plan decision 2): a window with no end
            // is device.disable with extra steps, and it fails the same way.
            // starts defaults to now because the workflow that exists is
            // "I am patching this NOW, for about two hours"; a future starts
            // is planned work and equally welcome.
            const starts = body.starts === undefined ? new Date() : new Date(String(body.starts));
            if (Number.isNaN(starts.getTime())) { sendJson(res, 400, { ok: false, detail: 'starts is not a timestamp' }); return; }
            const minutes = typeof body.minutes === 'number' ? Math.round(body.minutes) : NaN;
            const ends = body.ends !== undefined ? new Date(String(body.ends))
                : Number.isFinite(minutes) && minutes > 0 ? new Date(starts.getTime() + minutes * 60_000)
                    : new Date(NaN);
            if (Number.isNaN(ends.getTime())) {
                sendJson(res, 400, { ok: false, detail: 'give ends (timestamp) or minutes (positive number) - a window has both ends by design' });
                return;
            }
            if (ends.getTime() <= starts.getTime()) { sendJson(res, 400, { ok: false, detail: 'ends must be after starts' }); return; }
            if (ends.getTime() <= Date.now()) { sendJson(res, 400, { ok: false, detail: 'that window is already over' }); return; }
            // 30 days is a typo guard, not policy: 120 minutes mistyped as
            // 12000 sails past every other check and this one catches it.
            if (ends.getTime() - starts.getTime() > 30 * 86_400_000) {
                sendJson(res, 400, { ok: false, detail: 'a window longer than 30 days is a disable, not maintenance' });
                return;
            }
            const note = typeof body.note === 'string' && body.note.trim() !== ''
                ? body.note.trim().slice(0, 500) : null;
            if (scope !== 'all') {
                const m = await OPS.maintenanceTargetCount(scope, target);
                if (!m.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${m.reason})` }); return; }
                if ((m.rows[0]?.n ?? '0') === '0') {
                    sendJson(res, 404, { ok: false, detail: `no device matches ${scope} ${JSON.stringify(target)}` });
                    return;
                }
            }
            const created = await OPS.createMaintenanceWindow(
                scope, scope === 'all' ? null : target, starts, ends, note,
                principal.kind === 'user' ? principal.username : 'unknown');
            if (!created.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${created.reason})` }); return; }
            // The audit row is the durable answer to "why was nobody paged
            // at 02:00 on the 14th": scope, target, both timestamps, note,
            // author. The window row itself is pruned with alert retention.
            await auth.audit(principal, 'alert.suppress', scope === 'all' ? 'all' : `${scope}:${target}`,
                { starts: starts.toISOString(), ends: ends.toISOString(), note },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, id: created.rows[0]?.id ?? null, starts, ends });
            return;
        }
        if (path === '/api/maintenance' && method === 'DELETE' && url.searchParams.has('schedule')) {
            if (!enforce(res, principal, 'alert.suppress')) return;
            const id = url.searchParams.get('schedule') ?? '';
            if (!/^[0-9]{1,19}$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'schedule must be a positive integer' }); return; }
            const gone = await OPS.cancelMaintenanceSchedule(id);
            if (!gone.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${gone.reason})` }); return; }
            const row = gone.rows[0];
            if (row === undefined) { sendJson(res, 404, { ok: false, detail: 'no such repeating window' }); return; }
            await auth.audit(principal, 'alert.unsuppress', `${row.scope}:${row.target}`,
                { repeat: describeRepeat(row.days, row.start_time, row.minutes), tz: row.tz, note: row.note },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true });
            return;
        }
        if (path === '/api/maintenance' && method === 'DELETE') {
            if (!enforce(res, principal, 'alert.suppress')) return;
            const id = url.searchParams.get('id') ?? '';
            if (!/^[0-9]{1,19}$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id must be a positive integer' }); return; }
            const gone = await OPS.cancelMaintenanceWindow(id);
            if (!gone.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${gone.reason})` }); return; }
            const row = gone.rows[0];
            if (row === undefined) { sendJson(res, 404, { ok: false, detail: 'no such window' }); return; }
            await auth.audit(principal, 'alert.unsuppress', row.scope === 'all' ? 'all' : `${row.scope}:${row.target}`,
                { starts: row.starts_ts.toISOString(), ends: row.ends_ts.toISOString(), note: row.note },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true });
            return;
        }
        // --- notify policy (slice 25, quiet 1) -------------------------------
        //
        // The standing sibling of /api/maintenance: same permission, same
        // scope vocabulary minus 'all' (a policy over everything is the
        // channel toggle in a costume), same typo-guard 404 on a target no
        // device matches, and the same audit discipline - the trail is the
        // durable answer to "why was nobody paged", and a policy makes that
        // question MORE likely to be asked months later, not less.
        if (path === '/api/policy' && method === 'GET') {
            if (!enforce(res, principal, 'alerts.read')) return;
            const p = await OPS.notifyPolicies();
            if (!p.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${p.reason})` }); return; }
            sendJson(res, 200, { ok: true, policies: p.rows });
            return;
        }
        if (path === '/api/policy' && method === 'POST') {
            if (!enforce(res, principal, 'alert.suppress')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const scope = typeof body.scope === 'string' ? body.scope : '';
            if (!['device', 'location', 'application'].includes(scope)) {
                sendJson(res, 400, { ok: false, detail: 'scope must be device, location or application - a policy over everything is the channel toggle, which already exists' });
                return;
            }
            const target = typeof body.target === 'string' ? body.target.trim() : '';
            if (target === '') { sendJson(res, 400, { ok: false, detail: `scope ${scope} requires a target` }); return; }
            const note = typeof body.note === 'string' && body.note.trim() !== ''
                ? body.note.trim().slice(0, 500) : null;
            const m = await OPS.maintenanceTargetCount(scope, target);
            if (!m.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${m.reason})` }); return; }
            if ((m.rows[0]?.n ?? '0') === '0') {
                sendJson(res, 404, { ok: false, detail: `no device matches ${scope} ${JSON.stringify(target)}` });
                return;
            }
            const created = await OPS.createNotifyPolicy(scope, target, note,
                principal.kind === 'user' ? principal.username : 'unknown');
            if (!created.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${created.reason})` }); return; }
            if (created.rows.length === 0) {
                sendJson(res, 200, { ok: true, id: null, detail: `${scope} ${JSON.stringify(target)} is already covered by a policy` });
                return;
            }
            await auth.audit(principal, 'alert.policy', `${scope}:${target}`,
                { note }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, id: created.rows[0]?.id ?? null });
            return;
        }
        if (path === '/api/policy' && method === 'DELETE') {
            if (!enforce(res, principal, 'alert.suppress')) return;
            const id = url.searchParams.get('id') ?? '';
            if (!/^[0-9]{1,19}$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id must be a positive integer' }); return; }
            const gone = await OPS.deleteNotifyPolicy(id);
            if (!gone.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${gone.reason})` }); return; }
            const row = gone.rows[0];
            if (row === undefined) { sendJson(res, 404, { ok: false, detail: 'no such policy' }); return; }
            // Dropping a policy makes still-active covered alerts owed on the
            // next pass - the same catch-up a cancelled window gets, worth a
            // word in the response because it can mean a burst of pages.
            await auth.audit(principal, 'alert.unpolicy', `${row.scope}:${row.target}`,
                { note: row.note }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, detail: 'policy dropped - anything it was withholding is delivered on the next pass' });
            return;
        }
        // --- who is told (SLICE-NOTIFY-ROUTING-PLAN.md, step 3) --------------
        //
        // WHO lives here: everyone's list and the routes. HOW a message
        // leaves the box - the relay, its login, From, the ntfy server and
        // token, the syslog target - is the environment's, shown read-only
        // and never with a secret in it (ruling 1). Admin throughout
        // (ruling 10): the lists are people's addresses.
        if (path === '/api/notify' && method === 'GET') {
            if (!enforce(res, principal, 'notify.read')) return;
            routingRead = null;                 // the page asked: read it fresh
            const routing = await currentRouting();
            const rows = await OPS.notifyRoutes('interactive');
            if (!rows.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${rows.reason})` }); return; }
            const cfg = channelConfig(routing);
            const state = (ch: string): string => (cfg.enabled.includes(ch) ? 'on' : cfg.incomplete[ch] !== undefined ? 'half' : 'off');
            const counts = await OPS.notifyRouteMembers();
            const members = new Map((counts.ok ? counts.rows : []).map((c) => [c.id, c.n]));
            const routes = rows.rows.map((r) => ({
                id: r.id, name: r.name, scope: r.scope, target: r.target, emails: r.emails, ntfyTopic: r.ntfy_topic,
                mode: r.mode, minSeverity: r.min_severity, enabled: r.enabled, note: r.note,
                updatedBy: r.updated_by, updatedTs: r.updated_ts,
                // A group that names nothing NOW - its devices were moved or
                // removed since the route was made - tells nobody. Null when
                // the count could not be read: unknown, not none.
                members: counts.ok ? members.get(r.id) ?? 0 : null,
            }));
            sendJson(res, 200, {
                ok: true,
                // HOW, from the environment: what is set, never a secret.
                channels: {
                    email: {
                        state: state('email'), missing: cfg.incomplete.email ?? [],
                        relay: CONFIG.alertSmtpHost.trim() === '' ? null : `${CONFIG.alertSmtpHost.trim()}:${CONFIG.alertSmtpPort}`,
                        mode: CONFIG.alertSmtpMode, from: CONFIG.alertSmtpFrom.trim() || null,
                        login: CONFIG.alertSmtpUser.trim() !== '',
                    },
                    ntfy: {
                        state: state('ntfy'), missing: cfg.incomplete.ntfy ?? [],
                        server: CONFIG.alertNtfyServer.trim() || null, token: CONFIG.alertNtfyToken !== '',
                    },
                    syslog: {
                        state: state('syslog'),
                        target: CONFIG.alertSyslogHost.trim() === '' ? null : `${CONFIG.alertSyslogHost.trim()}:${CONFIG.alertSyslogPort}`,
                    },
                },
                everyone: { emails: routing.everyone.emails, ntfyTopic: routing.everyone.ntfyTopic, from: routing.from },
                routes,
                maxAddresses: MAX_ADDRESSES,
                // The daily summary: its setting and its record. A refused
                // read leaves the block saying so, never the page.
                summary: await readSummary().then((s) => ('refused' in s ? { refused: s.refused } : summaryForPage(s))),
            });
            return;
        }
        // --- the daily summary (alerts/daily-summary.ts) ----------------------------
        //
        // Its own list, its time and the zone that time is in. Admin, as the
        // routes are: the list is people's addresses.
        if (path === '/api/notify/summary' && method === 'POST') {
            if (!enforce(res, principal, 'notify.write')) return;
            let body: Record<string, unknown>;
            try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { ok: false, detail: (err as Error).message }); return; }
            const v = checkSummarySettings({ enabled: body.enabled, at: body.at, tz: body.tz, emails: body.emails });
            if (!v.ok) { sendJson(res, 400, { ok: false, detail: v.problems.join('; ') }); return; }
            const s = v.settings;
            // Kept as the browser named it (the page compares it with its
            // own), and refused here if the database has no name for it at
            // all - saved, such a summary would never send.
            if (await queryZone(res, s.tz) === null) return;
            if (s.enabled && !mailRelaySet()) {
                sendJson(res, 409, { ok: false, detail: 'there is no mail relay to send it by - set ALERT_SMTP_HOST and ALERT_SMTP_FROM in the environment first' });
                return;
            }
            const by = principal.kind === 'user' ? principal.username : 'unknown';
            const w = await OPS.setDailySummary(s.enabled, s.atMinute, s.tz, s.emails, by);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            await auth.audit(principal, 'notify.summary', 'daily summary',
                { enabled: s.enabled, at: atText(s.atMinute), tz: s.tz, emails: s.emails }, inetOrNull(clientIp(req)));
            const row = await readSummary();
            sendJson(res, 200, {
                ok: true,
                detail: 'refused' in row ? 'saved' : `saved - ${summaryState(row.settings, row.record, Date.now(), mailRelaySet())}`,
                ...('refused' in row ? {} : { summary: summaryForPage(row) }),
            });
            return;
        }
        // WHAT "SEND ONE NOW" WOULD SEND, made and shown, not sent: the last
        // 24 hours, marked as sent by hand. The two buttons sit side by side,
        // and on the lab the first showed the next daily one - a minute's
        // worth, at the time - beside a button that sends a day's.
        if (path === '/api/notify/summary/preview' && method === 'GET') {
            if (!enforce(res, principal, 'notify.read')) return;
            const row = await readSummary();
            if ('refused' in row) { sendJson(res, 503, { ok: false, detail: `store refused (${row.refused})` }); return; }
            const made = await makeSummary(row, true, Date.now());
            if (!made.ok) { sendJson(res, 503, { ok: false, detail: made.detail }); return; }
            sendJson(res, 200, {
                ok: true, subject: made.subject, body: made.body, addresses: row.settings.emails.length,
                from: new Date(made.period.fromMs), to: new Date(made.period.toMs),
            });
            return;
        }
        // ONE SENT NOW, to its list: the last 24 hours, marked as sent by
        // hand. The daily one's record is not touched - it still goes at its
        // time and covers from the last daily one.
        if (path === '/api/notify/summary/send' && method === 'POST') {
            if (!enforce(res, principal, 'notify.write')) return;
            const row = await readSummary();
            if ('refused' in row) { sendJson(res, 503, { ok: false, detail: `store refused (${row.refused})` }); return; }
            if (row.settings.emails.length === 0) { sendJson(res, 409, { ok: false, detail: 'its list is empty - save an address first' }); return; }
            if (!mailRelaySet()) { sendJson(res, 409, { ok: false, detail: 'there is no mail relay to send it by (ALERT_SMTP_HOST and ALERT_SMTP_FROM)' }); return; }
            const made = await makeSummary(row, true, Date.now());
            if (!made.ok) { sendJson(res, 503, { ok: false, detail: made.detail }); return; }
            const sent = await sendSummaryMail(made.subject, made.body, row.settings.emails);
            await auth.audit(principal, 'notify.summary.send', 'daily summary',
                { ok: sent.ok, addresses: row.settings.emails.length }, inetOrNull(clientIp(req)));
            const n = row.settings.emails.length;
            sendJson(res, 200, {
                ok: sent.ok,
                detail: sent.ok ? `sent to ${n} address${n === 1 ? '' : 'es'} - check that it arrived` : `failed: ${sent.detail}`,
            });
            return;
        }
        if (path === '/api/notify/everyone' && method === 'POST') {
            if (!enforce(res, principal, 'notify.write')) return;
            let body: Record<string, unknown>;
            try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { ok: false, detail: (err as Error).message }); return; }
            const now = await loadRouting('interactive');
            const stored = await OPS.notifyEveryone('interactive');
            if (!stored.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${stored.reason})` }); return; }
            // The half the environment sets is the environment's: no variable
            // changes meaning, and a list saved here that the server never
            // reads would be a setting that does nothing. Each half is kept as
            // it is unless it was sent AND is the page's to set.
            let emails = [...(stored.rows[0]?.emails ?? [])];
            let topic = stored.rows[0]?.ntfy_topic ?? null;
            const problems: string[] = [];
            if (body.emails !== undefined) {
                if (now.from.emails === 'environment') problems.push('everyone\'s addresses are set in the environment (ALERT_SMTP_TO) - change them there, or unset it to keep them here');
                else {
                    const list = parseEmailList(typeof body.emails === 'string' || Array.isArray(body.emails) ? body.emails as string | string[] : '');
                    problems.push(...list.problems);
                    emails = list.emails;
                }
            }
            if (body.ntfyTopic !== undefined) {
                if (now.from.topic === 'environment') problems.push('everyone\'s topic is set in the environment (ALERT_NTFY_TOPIC) - change it there, or unset it to keep it here');
                else {
                    const t = typeof body.ntfyTopic === 'string' ? body.ntfyTopic.trim() : '';
                    const why = t === '' ? null : topicProblem(t);
                    if (why !== null) problems.push(why);
                    topic = t === '' ? null : t;
                }
            }
            if (problems.length > 0) { sendJson(res, 400, { ok: false, detail: problems.join('; ') }); return; }
            const by = principal.kind === 'user' ? principal.username : 'unknown';
            const w = await OPS.setNotifyEveryone(emails, topic, by);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            routingRead = null;
            await auth.audit(principal, 'notify.everyone', 'everyone', { emails, ntfyTopic: topic !== null }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true,
                detail: emails.length === 0 && topic === null ? 'everyone\'s list is empty - only routes are told'
                    : `everyone is ${[emails.length > 0 ? `${emails.length} address${emails.length === 1 ? '' : 'es'}` : '', topic !== null ? 'a topic' : ''].filter(Boolean).join(' and ')} - from the next notification`,
            });
            return;
        }
        if (path === '/api/notify/routes' && method === 'POST') {
            if (!enforce(res, principal, 'notify.write')) return;
            let body: Record<string, unknown>;
            try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { ok: false, detail: (err as Error).message }); return; }
            const str = (v: unknown): string => (typeof v === 'string' ? v : '');
            const id = body.id === undefined || body.id === null || body.id === '' ? null : String(body.id);
            if (id !== null && !/^[0-9]{1,19}$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id must be a positive integer' }); return; }
            const v = checkRoute({
                name: str(body.name), scope: str(body.scope), target: str(body.target),
                emails: typeof body.emails === 'string' || Array.isArray(body.emails) ? body.emails as string | string[] : '',
                ntfyTopic: str(body.ntfyTopic), mode: body.mode == null ? null : str(body.mode),
                minSeverity: body.minSeverity == null ? null : str(body.minSeverity),
            });
            if (!v.ok) { sendJson(res, 400, { ok: false, detail: v.problems.join('; ') }); return; }
            const rt = v.route;
            // A GROUP THAT NAMES NOTHING IS A TYPO (as a log rule's scope is,
            // slice 70): "Branch 2" for a location stored as "Branch2" would
            // tell nobody, for ever, and look right in the list.
            const m = await OPS.notifyScopeMembers(rt.scope, rt.target);
            if (!m.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${m.reason})` }); return; }
            if ((m.rows[0]?.n ?? 0) === 0) {
                sendJson(res, 404, {
                    ok: false,
                    detail: rt.scope === 'outside' ? 'there are no outside service checks for this route to speak for'
                        : `no device has the ${rt.scope} ${JSON.stringify(rt.target)} - a route for a group that names nothing would tell nobody`,
                });
                return;
            }
            const note = str(body.note).trim() === '' ? null : str(body.note).trim().slice(0, 500);
            const by = principal.kind === 'user' ? principal.username : 'unknown';
            const w = await OPS.saveNotifyRoute(id, rt.name, rt.scope, rt.target, rt.emails, rt.ntfyTopic, rt.mode, rt.minSeverity, note, by);
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            if (w.rows.length === 0) {
                // No row: the name is another route's, or the id names none.
                sendJson(res, 409, { ok: false, detail: `a route named "${rt.name}" already exists${id === null ? '' : ', or this one is gone'} - choose another name` });
                return;
            }
            routingRead = null;
            await auth.audit(principal, id === null ? 'notify.route.add' : 'notify.route.set', rt.name, {
                scope: rt.scope, target: rt.target, emails: rt.emails, ntfyTopic: rt.ntfyTopic !== null,
                mode: rt.mode, minSeverity: rt.minSeverity,
            }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true, id: w.rows[0]?.id,
                detail: `${rt.name}: ${rt.scope === 'outside' ? 'outside services' : `${rt.scope} ${rt.target}`} is told `
                    + `${rt.mode === 'instead' ? 'instead of' : 'as well as'} everyone${rt.minSeverity === 'crit' ? ', crit only' : ''} - from the next notification`,
            });
            return;
        }
        if (path === '/api/notify/routes/enable' && method === 'POST') {
            if (!enforce(res, principal, 'notify.write')) return;
            let body: Record<string, unknown>;
            try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { ok: false, detail: (err as Error).message }); return; }
            const id = String(body.id ?? '');
            if (!/^[0-9]{1,19}$/.test(id) || typeof body.enabled !== 'boolean') {
                sendJson(res, 400, { ok: false, detail: 'id must be a positive integer and enabled true or false' }); return;
            }
            const w = await OPS.setNotifyRouteEnabled(id, body.enabled, principal.kind === 'user' ? principal.username : 'unknown');
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            const name = w.rows[0]?.name;
            if (name === undefined) { sendJson(res, 404, { ok: false, detail: 'no such route' }); return; }
            routingRead = null;
            await auth.audit(principal, body.enabled ? 'notify.route.on' : 'notify.route.off', name, {}, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, detail: `${name} is ${body.enabled ? 'on' : 'off - its group goes to everyone again'}` });
            return;
        }
        if (path === '/api/notify/routes/delete' && method === 'POST') {
            if (!enforce(res, principal, 'notify.write')) return;
            let body: Record<string, unknown>;
            try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { ok: false, detail: (err as Error).message }); return; }
            const id = String(body.id ?? '');
            if (!/^[0-9]{1,19}$/.test(id)) { sendJson(res, 400, { ok: false, detail: 'id must be a positive integer' }); return; }
            const gone = await OPS.deleteNotifyRoute(id);
            if (!gone.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${gone.reason})` }); return; }
            const row = gone.rows[0];
            if (row === undefined) { sendJson(res, 404, { ok: false, detail: 'no such route' }); return; }
            routingRead = null;
            await auth.audit(principal, 'notify.route.remove', row.name,
                { scope: row.scope, target: row.target, emails: row.emails, ntfyTopic: row.ntfy_topic !== null }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, detail: `${row.name} removed - its group goes to everyone again` });
            return;
        }
        // A TEST MESSAGE to one destination, sent now (ruling 9): everyone's
        // on one channel, or one route's. It owes nothing and is logged
        // against no alert; the audit says who sent it and whether it left.
        if (path === '/api/notify/test' && method === 'POST') {
            if (!enforce(res, principal, 'notify.write')) return;
            let body: Record<string, unknown>;
            try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { ok: false, detail: (err as Error).message }); return; }
            const routing = await loadRouting('interactive');
            let dest: Parameters<typeof sendTest>[0] | null = null;
            let name = '';
            if (body.channel === 'syslog') { dest = { syslog: true }; name = 'the syslog forward'; }
            else if (body.channel === 'email') { dest = { emails: routing.everyone.emails }; name = 'everyone, by email'; }
            else if (body.channel === 'ntfy') { dest = { topic: routing.everyone.ntfyTopic }; name = 'everyone, by ntfy'; }
            else if (/^[0-9]{1,19}$/.test(String(body.route ?? ''))) {
                const r = routing.routes.find((x) => x.id === String(body.route));
                if (r === undefined) { sendJson(res, 404, { ok: false, detail: 'no such route' }); return; }
                dest = { emails: r.emails, topic: r.ntfyTopic };
                name = `the route ${r.name}`;
            }
            if (dest === null) { sendJson(res, 400, { ok: false, detail: 'name a channel (email, ntfy or syslog) or a route' }); return; }
            const results = await sendTest(dest, name);
            if (results.length === 0) {
                sendJson(res, 409, { ok: false, detail: `${name} has nobody to send to yet - give it an address or a topic first` });
                return;
            }
            await auth.audit(principal, 'notify.test', name,
                { results: results.map((r) => ({ channel: r.channel, ok: r.ok })) }, inetOrNull(clientIp(req)));
            const failed = results.filter((r) => !r.ok);
            sendJson(res, 200, {
                ok: failed.length === 0, results,
                // The channel tests name their channel already ("everyone,
                // by email"); a route's says which of its two it went by.
                detail: failed.length === 0
                    ? `sent to ${name}${body.channel === undefined ? ` by ${results.map((r) => r.channel).join(' and ')}` : ''} - check that it arrived`
                    : `${failed.map((r) => `${r.channel} failed: ${r.detail}`).join('; ')}`,
            });
            return;
        }
        // WHO IS TOLD ABOUT a device, exactly: its groups now, the routes
        // that take it and the addresses and topics that follow - at warn
        // and at crit, since a route may hear crit only. The dispatch's own
        // function answers (alerts/notify.ts whoIsTold), so the page cannot
        // say one thing and the send do another.
        if (path === '/api/notify/who' && method === 'GET') {
            if (!enforce(res, principal, 'notify.read')) return;
            const device = (url.searchParams.get('device') ?? '').trim();
            if (device === '') { sendJson(res, 400, { ok: false, detail: 'device is required' }); return; }
            const known = await OPS.eventScopeMembers('device', device);
            if (!known.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${known.reason})` }); return; }
            if ((known.rows[0]?.n ?? 0) === 0) { sendJson(res, 404, { ok: false, detail: `no device named ${JSON.stringify(device)}` }); return; }
            const routing = await loadRouting('interactive');
            const told: Record<string, unknown> = {};
            let groups: Array<{ scope: string; target: string }> = [];
            for (const sev of ['warn', 'crit'] as const) {
                const w = await whoIsTold('interactive', routing, { host: device, kind: 'device-down', alertKey: `device:${device}` }, [sev]);
                if ('refused' in w) { sendJson(res, 503, { ok: false, detail: `store refused (${w.refused})` }); return; }
                groups = w.groups;
                told[sev] = {
                    everyone: w.recipients.everyone, routes: w.recipients.routes, emails: w.recipients.emails,
                    topics: w.recipients.topics.map((t) => t.topic),
                };
            }
            sendJson(res, 200, { ok: true, device, groups, told });
            return;
        }
        // --- transient flag (slice 25, quiet 2) ------------------------------
        //
        // Grouping-family: the same declaration posture as location and
        // application, made from the same corner of the device page, behind
        // the same permission. One boolean, operator-declared, audited -
        // never derived from behavior.
        if (path === '/api/device/transient' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = typeof body.name === 'string' ? body.name : '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            if (typeof body.transient !== 'boolean') {
                sendJson(res, 400, { ok: false, detail: 'transient must be true or false' });
                return;
            }
            const r = await OPS.setDeviceTransient(name, body.transient);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            await auth.audit(principal, 'device.transient', name,
                { transient: body.transient }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name, transient: body.transient });
            return;
        }

        // OUTSIDE TARGET (slice 68): 'auto' pings a public address as an
        // outside target - several pings a sweep, judged by loss - and 'yes'
        // or 'no' says so where the address cannot. Behind the transient
        // flag's permission, from the same corner of the device page, and
        // audited the same way.
        if (path === '/api/device/outside' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            const body = await readBodyOr400(req, res);
            if (body === null) return;
            const name = typeof body.name === 'string' ? body.name : '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            const outside = body.outside;
            if (outside !== 'auto' && outside !== 'yes' && outside !== 'no') {
                sendJson(res, 400, { ok: false, detail: "outside is 'auto' (by its address), 'yes' or 'no'" });
                return;
            }
            const r = await OPS.setDeviceOutside(name, outside);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            await auth.audit(principal, 'device.outside', name, { outside }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name, outside });
            return;
        }
        // BULK TRANSIENT (slice 30): the roster selection, one statement. The
        // per-device route stays - it is where the decision is made while
        // looking at one machine - but a gaming parlor is declared as a SET,
        // and making the operator open six pages to flip one boolean six
        // times is the product being pedantic about where a fact is entered.
        if (path === '/api/devices/transient' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            // normalizeNames RATHER THAN A BIGGER BODY. This route had no
            // semantic cap at all, so the 8 KB body limit was its only bound -
            // which made raising that limit the one change here that could
            // have removed a control instead of correcting one. Taking the
            // shared helper caps it at 1,000 like its three siblings, and
            // brings the dedupe and the counted refusal it never had.
            const sel = normalizeNames(body.names, 1000, 'set transient on');
            if (!sel.ok) { sendJson(res, 400, { ok: false, detail: sel.detail }); return; }
            const names = sel.names;
            if (typeof body.transient !== 'boolean') {
                sendJson(res, 400, { ok: false, detail: 'transient must be true or false' });
                return;
            }
            const r = await OPS.setTransientForDevices(names, body.transient);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const changed = r.rows.map((x) => x.name);
            // Audited with the NAMES, not just a count: "who declared these
            // machines transient" is exactly the question a quiet pager
            // provokes six months later.
            await auth.audit(principal, 'device.transient', `${changed.length} device(s)`,
                { transient: body.transient, names: changed }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, changed, transient: body.transient });
            return;
        }
        // --- device mute (slice 54) ------------------------------------------
        //
        // One route for the device page (a one-name list) and the roster's
        // selection, because it is one statement. Muted means NOTHING of the
        // device raises; the scan reads the column on its next pass, so open
        // alerts retire as source-removed within ALERT_MISSING_SCANS and
        // unmuting lets anything still true raise afresh.
        if (path === '/api/devices/mute' && method === 'POST') {
            if (!enforce(res, principal, 'device.mute')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const sel = normalizeNames(body.names, 1000, 'mute');
            if (!sel.ok) { sendJson(res, 400, { ok: false, detail: sel.detail }); return; }
            if (typeof body.muted !== 'boolean') {
                sendJson(res, 400, { ok: false, detail: 'muted must be true or false' });
                return;
            }
            const r = await OPS.setMutedForDevices(sel.names, body.muted);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const changed = r.rows.map((x) => x.name);
            // Names in the audit, as for transient: "who silenced this box"
            // is the question a missed outage asks months later.
            await auth.audit(principal, 'device.mute', `${changed.length} device(s)`,
                { muted: body.muted, names: changed }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, changed, muted: body.muted });
            return;
        }
        // THE WRITE PATH reach_check WAITED FOR (DECISIONS-2026-09-01 ruling
        // 6). The column has dispatched on its value and alarmed on what it
        // cannot probe since 2026-08-31; until this route, setting it - the
        // opt-out for a firewalled agent that answers every poll and blocks
        // ping - meant direct SQL. Accepted values are SUPPORTED_CHECKS plus
        // 'none', ONE source of truth imported from reach.ts - and the day
        // this comment once said would come CAME: when rung 1's transport
        // landed, 'tcp' entered the vocabulary in reach.ts and this route
        // accepted it with no edit to its allow-list, exactly the no-drift
        // property importing the constant was for. What tcp adds here is the
        // PORT - required exactly when the check is tcp, refused otherwise,
        // because a port silently ignored on an icmp write is the
        // ambiguity-by-leniency class the explicit-name override refused.
        if (path === '/api/devices/reach-check' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const sel = normalizeNames(body.names, 1000, 'set the reach check on');
            if (!sel.ok) { sendJson(res, 400, { ok: false, detail: sel.detail }); return; }
            const check = typeof body.check === 'string' ? body.check : '';
            const allowed = [...SUPPORTED_CHECKS, 'none'];
            if (!allowed.includes(check)) {
                sendJson(res, 400, { ok: false, detail: `check must be one of: ${allowed.join(', ')}` });
                return;
            }
            let port: number | null = null;
            if (check === 'tcp') {
                port = Number(body.port);
                if (!Number.isInteger(port) || port < 1 || port > 65535) {
                    sendJson(res, 400, {
                        ok: false,
                        detail: "a tcp check needs `port` (1-65535) - rung 1 is one port "
                            + 'standing in for the host, and which port answers is a fact '
                            + 'about the device only its operator knows',
                    });
                    return;
                }
            } else if (body.port !== undefined) {
                sendJson(res, 400, {
                    ok: false,
                    detail: `port only applies to check 'tcp' - a port on '${check}' would be `
                        + 'stored and silently mean nothing',
                });
                return;
            }
            if (check === 'none') {
                // A ping-only device's reach IS its status (slice 35); 'none'
                // would leave it monitored by nothing, rendering its last
                // state forever. Refused whole rather than partially applied.
                const pingOnly = await OPS.pingOnlyAmong(sel.names);
                if (!pingOnly.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${pingOnly.reason})` }); return; }
                if (pingOnly.rows.length > 0) {
                    sendJson(res, 400, {
                        ok: false,
                        detail: `${pingOnly.rows.length} of these are ping-only devices whose reach IS their `
                            + 'status - setting none would leave them monitored by nothing: '
                            + pingOnly.rows.map((x) => x.name).join(', '),
                    });
                    return;
                }
            }
            const r = await OPS.setDevicesReachCheck(sel.names, check, port);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const changed = r.rows.map((x) => x.name);
            await auth.audit(principal, 'device.reachCheck', `${changed.length} device(s)`,
                { check, ...(port !== null ? { port } : {}), names: changed }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, changed, check, ...(port !== null ? { port } : {}) });
            return;
        }
        // PING-ONLY DEVICES (slice 35). The external row at the top of a NOC
        // wall: the internet, an ISP handoff, anything that answers ICMP and
        // has no agent. No probe token, because there is nothing to probe -
        // the operator's typed name is the only identity such a host will
        // ever have, which is why this is its own route rather than a flag
        // on the onboarding flow whose entire purpose is reviewing what an
        // agent reported.
        if (path === '/api/devices/ping' && method === 'POST') {
            if (!enforce(res, principal, 'device.create')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_BULK);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const rows = Array.isArray(body.devices) ? body.devices : [];
            if (rows.length === 0 || rows.length > 100) {
                sendJson(res, 400, { ok: false, detail: 'devices takes 1 to 100 entries of {host, name}' });
                return;
            }
            const str = (v: unknown): string | null =>
                typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 120) : null;
            const location = str(body.location);
            const application = str(body.application);
            const added: string[] = [];
            const skipped: Array<{ host: string; why: string }> = [];
            for (const r of rows) {
                // An entry that is not an object at all (null, a number) is
                // skipped like one with no host: it used to throw out of the
                // loop, after the entries before it had been added.
                const entry = r !== null && typeof r === 'object' ? r as Record<string, unknown> : {};
                const host = str(entry.host);
                const name = str(entry.name) ?? host;
                if (host === null || name === null) { skipped.push({ host: String(host), why: 'host is required' }); continue; }
                // The inet cast refuses a hostname, and saying so beats a
                // store error the operator has to decode. Resolution is not
                // done here on purpose: a name that resolves differently
                // later would silently start watching a different machine.
                // An ADDRESS, by the parser and not by its alphabet: `1.2.3.999`
                // is digits and dots, and the insert refused it as an error.
                if (isIP(host) === 0) {
                    skipped.push({ host, why: 'must be an IP address - a hostname could resolve elsewhere later' });
                    continue;
                }
                // WRITE-IN-LOOP-OK: one statement per device on a hand-typed
                // list of external services, bounded at 100 by the check
                // above. This is an onboarding action, not a poll path.
                const w = await OPS.insertPingDevice(name, host, location, application, 'globe');
                if (!w.ok) { skipped.push({ host, why: `store refused (${w.reason})` }); continue; }
                // Same judgement as the probe-add path (ruling 5), and the
                // name here is always TYPED, so a collision's way out is
                // always "pick a different name". Same address means the
                // machine is already watched under this name - said as that,
                // not as a refusal.
                const o = addOutcome(name, host, w.rows[0], true);
                if (o.kind === 'known') {
                    skipped.push({ host, why: 'that name already watches this address' });
                    continue;
                }
                if (o.kind === 'collision') { skipped.push({ host, why: o.why }); continue; }
                added.push(name);
            }
            await auth.audit(principal, 'device.create', `${added.length} ping-only device(s)`,
                { added, skipped: skipped.length, monitor: 'icmp', location, application },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, added, skipped });
            return;
        }
        // Slice 32: the operator's icon correction. Validated against the
        // SAME vocabulary the guesser can produce, so the override can only
        // ever be a stencil the wall knows how to draw - an unknown string
        // stored here would render as a blank tile nobody could explain.
        // Empty clears it and the machine's guess takes over again.
        if (path === '/api/device/stencil' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = typeof body.name === 'string' ? body.name : '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            const raw = typeof body.stencil === 'string' ? body.stencil.trim() : '';
            if (raw !== '' && !STENCIL_NAMES.includes(raw)) {
                sendJson(res, 400, {
                    ok: false,
                    detail: `"${raw}" is not a stencil this build draws - one of: ${STENCIL_NAMES.join(', ')}, or blank to use the detected type`,
                });
                return;
            }
            const r = await OPS.setDeviceStencil(name, raw === '' ? null : raw);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            await auth.audit(principal, 'device.stencil', name,
                { stencil: raw === '' ? null : raw }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name, stencil: raw === '' ? null : raw });
            return;
        }
        if (path === '/api/device/grouping' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = typeof body.name === 'string' ? body.name : '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            // Absent and empty mean different things at the API and the same
            // thing in the column: absent leaves the value alone would be the
            // richer contract, but this route always writes BOTH fields from
            // one form, so a partial update has no caller and would be an
            // untested path. Said out loud because "PATCH semantics" is the
            // obvious review question.
            const str = (v: unknown): string | null =>
                typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 120) : null;
            const location = str(body.location);
            const application = str(body.application);

            const r = await OPS.setDeviceGrouping(name, location, application);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            // Audited with BOTH values, because "who put this server in the
            // wrong application" is answerable only if the change is recorded
            // with what it became.
            await auth.audit(principal, 'device.group', name,
                { location, application }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name, location, application });
            return;
        }
        // NOTES (slice 64): the operator's free text about a device - owner,
        // who to call, asset tag. The grouping right, because it is the same
        // kind of statement about the device. A note longer than the limit
        // is REFUSED, not cut: cutting someone's text silently loses the end
        // of it, which is usually the part they just typed. Audited by length
        // - the note is on the device; the audit says who changed it.
        if (path === '/api/device/notes' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = typeof body.name === 'string' ? body.name : '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            const raw = typeof body.notes === 'string' ? body.notes.replace(/\r\n?/g, '\n').trimEnd() : '';
            if (raw.length > NOTES_MAX) {
                sendJson(res, 400, { ok: false, detail: `notes are at most ${NOTES_MAX} characters - these are ${raw.length}` });
                return;
            }
            const r = await OPS.setDeviceNotes(name, raw === '' ? null : raw);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rows.length === 0) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            await auth.audit(principal, 'device.notes', name, { chars: raw.length }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name, notes: raw === '' ? null : raw });
            return;
        }
        // A MODEL AND A SERIAL, TYPED (slice 78): for the devices whose agent
        // names neither - on the author's network most of them. The notes'
        // right, for the notes' reason: it is the same kind of statement
        // about the device. A typed value wins on every page and is marked
        // as typed; blank puts the agent's value back. Refused, never cut
        // (reports/hardware.ts cleanTyped). TYPING IS NOT A CHANGE OF THE
        // DEVICE: no change row and no alert - the audit row is the record,
        // with what stood before and what stands now. Both fields are
        // required in the body: a form that sends one would blank the other.
        if (path === '/api/device/hardware' && method === 'POST') {
            if (!enforce(res, principal, 'device.group')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const name = typeof body.name === 'string' ? body.name : '';
            if (name === '') { sendJson(res, 400, { ok: false, detail: 'name is required' }); return; }
            if (!('model' in body) || !('serial' in body)) {
                sendJson(res, 400, { ok: false, detail: 'model and serial are both required - null or "" for none' });
                return;
            }
            const model = cleanTyped(body.model, 'model');
            if (!model.ok) { sendJson(res, 400, { ok: false, detail: model.detail }); return; }
            const serial = cleanTyped(body.serial, 'serial');
            if (!serial.ok) { sendJson(res, 400, { ok: false, detail: serial.detail }); return; }
            const r = await OPS.setDeviceHardware(name, model.value, serial.value);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const row = r.rows[0];
            if (row === undefined) { sendJson(res, 404, { ok: false, detail: 'no such device' }); return; }
            const moved: Record<string, unknown> = {};
            if (row.model_was !== row.model_typed) moved.model = { from: row.model_was, to: row.model_typed };
            if (row.serial_was !== row.serial_typed) moved.serial = { from: row.serial_was, to: row.serial_typed };
            const changed = Object.keys(moved).length > 0;
            if (changed) await auth.audit(principal, 'device.hardware', name, moved, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, name, model: row.model_typed, serial: row.serial_typed, changed });
            return;
        }
        // THE INVENTORY EXPORT: RSCanvas feeding CrossCanvas.
        //
        // RSCanvas builds no layout engine. CrossCanvas's inventory import
        // already turns a device list into a zoned, laid-out starting diagram,
        // and its column spec is documented as stable for exactly this - an
        // external producer is the supported case, not a hack. So this emits
        // that CSV and stops.
        //
        // Served on the interactive lane rather than the export lane, and
        // deliberately not as a job: the whole fleet is 450 rows at the lab
        // and about 600 at the stated ceiling. The export machinery exists for
        // millions of syslog rows; borrowing it for a spreadsheet that fits in
        // a packet would be ceremony.
        if (path === '/api/inventory.csv' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const axis = url.searchParams.get('axis') === 'application' ? 'application' : 'location';
            const value = url.searchParams.get('value');
            const boardRaw = url.searchParams.get('board');
            if (boardRaw !== null && !/^[0-9]{1,18}$/.test(boardRaw)) {
                sendJson(res, 400, { ok: false, detail: 'board must be a positive integer' });
                return;
            }
            // WHEN A BOARD IS NAMED, THE BOARD DECIDES WHAT IT IS A PICTURE
            // OF. Regenerating "application: Wiki" against a board sourced to
            // "location: HQ" would quietly produce a CSV that re-lays the
            // wrong fleet over somebody's arrangement, and the caller would
            // have no way to see it happened. The board already recorded the
            // answer; asking the query string instead would be preferring the
            // less-authoritative copy. A board with no source falls through to
            // the parameters, which is the hand-drawn case.
            let useAxis: 'location' | 'application' = axis;
            let useValues: string[] | null = value === null ? null : [value];
            if (boardRaw !== null) {
                const src = await OPS.boardSource(boardRaw);
                if (!src.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${src.reason})` }); return; }
                const row = src.rows[0];
                if (row === undefined) { sendJson(res, 404, { ok: false, detail: 'no such board' }); return; }
                if (row.source_axis !== null) {
                    useAxis = row.source_axis === 'application' ? 'application' : 'location';
                    // Slice 27: the declared LIST; null means the whole fleet.
                    useValues = Array.isArray(row.source_values)
                        ? (row.source_values as string[]) : null;
                }
            }
            const r = await OPS.inventoryForExport(useAxis, useValues);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }

            let body = inventoryHeader();
            for (const d of r.rows) {
                body += csvRow([
                    // label is the OPERATOR-ASSIGNED name; Hostname carries the
                    // device-reported sys_name beside it. Both go through
                    // csvCell, which asks nothing about origin - see the note
                    // in csv.ts about provenance not being the safety test.
                    d.name,
                    d.sys_name,
                    d.host,
                    // A best-effort stencil, ported from SNMPCanvas's own
                    // inventory export with two ordering bugs corrected (a
                    // MikroTik CRS is a switch, a TrueNAS is a NAS). It
                    // returns '' whenever the evidence is ambiguous, so the
                    // wall of "unrecognized stencil" warnings that the raw
                    // sysDescr produced does not come back - names here were
                    // verified by importing them into a real CrossCanvas.
                    guessStencil({
                        sysDescr: d.sys_descr, sysName: d.sys_name,
                        name: d.name, cpuModel: d.cpu_model,
                    }),
                    d.grouping,
                ]);
            }
            // Named for what it is, with the axis in it: an operator who
            // exports by location and by application in one session ends up
            // with two files in Downloads, and "inventory.csv (1)" is how the
            // wrong one gets imported.
            const stamp = new Date().toISOString().slice(0, 10);
            const slug = useValues === null ? 'all'
                : useValues.join('-').replace(/[^A-Za-z0-9]+/g, '-').slice(0, 40);
            res.writeHead(200, {
                'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff',
                'content-disposition':
                    `attachment; filename="rscanvas-${useAxis}-${slug}-${stamp}.csv"`,
                'cache-control': 'no-store',
            });
            res.end(body);
            return;
        }

        // THE ROUND TRIP HOME: a laid-out inventory CSV from CrossCanvas
        // becomes this board's document.
        //
        // CSV BOTH WAYS, and never .xcanvas. The native format carries an
        // image table, zones, connections and a file version this application
        // would then be coupled to; the inventory CSV carries exactly the
        // fields both sides already agree on, and CrossCanvas exports it with
        // x/y/width/height. One format in each direction, no version handshake.
        const boardImport = /^\/api\/boards\/([0-9]{1,19})\/import$/.exec(path);
        if (boardImport && method === 'POST') {
            if (!enforce(res, principal, 'board.write')) return;
            const boardId = boardImport[1] as string;

            // Bounded before it is read, not after. An unbounded body on a
            // route that accepts a file is how a text/csv endpoint becomes a
            // memory-pressure lever, and the honest limit here is generous:
            // 4 MB is thousands of shapes.
            const chunks: Buffer[] = [];
            let size = 0;
            let tooBig = false;
            for await (const chunk of req) {
                size += (chunk as Buffer).length;
                if (size > 4_000_000) { tooBig = true; break; }
                chunks.push(chunk as Buffer);
            }
            if (tooBig) {
                sendJson(res, 413, { ok: false, detail: 'that file is over 4 MB - is it a .xcanvas rather than an inventory CSV?' });
                return;
            }

            const rows = parseCsv(Buffer.concat(chunks).toString('utf8'));
            if (rows.length < 2) {
                sendJson(res, 400, { ok: false, detail: 'that file has no data rows' });
                return;
            }
            const idx = headerIndex(rows[0] as string[]);
            const col = (r: string[], key: string): string => {
                const i = idx.get(key);
                return i === undefined ? '' : (r[i] ?? '').trim();
            };
            if (idx.get('x') === undefined || idx.get('y') === undefined) {
                sendJson(res, 400, {
                    ok: false,
                    detail: 'no x and y columns - export the inventory from CrossCanvas AFTER arranging, '
                        + 'so the positions come with it',
                });
                return;
            }

            const ids = await OPS.deviceIdentity();
            if (!ids.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${ids.reason})` }); return; }
            // THREE KEYS, IN DECLARED PRECEDENCE, because CrossCanvas says
            // plainly that the label is a human role name meant to be
            // sanitised for screen-sharing - "this board says Core Switch;
            // SNMPCanvas matches on 10.20.0.2". Matching on the label alone
            // would break the first time somebody renames a shape, which is
            // the normal thing to do to a diagram.
            //
            // AND AN AMBIGUOUS KEY IS NOT A MATCH. The first version built
            // plain Maps, so a key held by several devices silently kept
            // whichever was inserted last - and the round-trip test caught it
            // binding a renamed shape to mock-0161 instead of mock-0010,
            // because every device on the lab fixture answers on 127.0.0.1.
            //
            // That is not a fixture artefact to work around. Management
            // addresses genuinely repeat in the field: overlapping VRFs, NAT,
            // a re-addressed device whose old value lingers. A join key that
            // is not unique must refuse rather than choose, because choosing
            // produces a board that looks right and points at the wrong
            // machine - and nobody re-checks a shape that rendered.
            const uniqueBy = <T>(pairs: Array<[string, T]>): Map<string, T> => {
                const seen = new Map<string, T>();
                const dupes = new Set<string>();
                for (const [k, v] of pairs) {
                    if (k === '') continue;
                    if (seen.has(k)) dupes.add(k); else seen.set(k, v);
                }
                for (const k of dupes) seen.delete(k);
                return seen;
            };
            const byName = uniqueBy(ids.rows.map((d) => [d.name.toLowerCase(), d.name] as [string, string]));
            const byIp = uniqueBy(ids.rows.map((d) => [d.host, d.name] as [string, string]));
            const bySys = uniqueBy(ids.rows
                .filter((d) => d.sys_name !== null)
                .map((d) => [(d.sys_name as string).toLowerCase(), d.name] as [string, string]));

            // Every value that appeared, unique or not - the difference
            // between "not present" and "present more than once".
            const ipSeen = new Set(ids.rows.map((d) => d.host));
            const sysSeen = new Set(ids.rows
                .filter((d) => d.sys_name !== null)
                .map((d) => (d.sys_name as string).toLowerCase()));

            const shapes: Array<Record<string, unknown>> = [];
            const unmatched: string[] = [];
            let n = 0;
            for (const r of rows.slice(1)) {
                const type = col(r, 'type');
                // CrossCanvas exports zones, connections and text boxes in the
                // same file. Only devices bind to anything here; the rest are
                // dropped rather than stored as shapes that can never light up.
                if (type !== '' && type !== 'device') continue;
                const label = col(r, 'label');
                const shown = label === '' ? '(unlabelled)' : label;

                const x = Number(col(r, 'x'));
                const y = Number(col(r, 'y'));
                if (!Number.isFinite(x) || !Number.isFinite(y)) {
                    // NAMED, like every other drop. This used to be a bare
                    // `continue`: a spreadsheet that blanked one row's x on
                    // the way through - a sort that moved a cell, a locale
                    // that rewrote a decimal - lost that shape with no trace
                    // but a `placed` count nobody cross-checks. The comment
                    // eight lines below already promised every drop was named
                    // and with a reason; this one was neither.
                    if (unmatched.length < 50) unmatched.push(`${shown} (no usable x/y)`);
                    continue;
                }

                // THREE AXES, AND THEY MUST AGREE.
                //
                // The chain used to take the first hit, so a shape whose label
                // matched device A while its IP-Address uniquely identified
                // device B bound to A - silently, with the more specific
                // identity sitting unread in the same row. The path there is
                // ordinary editor work: copy a shape (the label comes along),
                // repoint its address, regenerate later.
                //
                // CrossCanvas's own guidance treats the label as the LEAST
                // trustworthy field - it is the one deliberately sanitised for
                // screen-sharing - so letting it outrank a matching address
                // had it exactly backwards. Now a disagreement refuses, on the
                // same reasoning as the duplicate-key refusal: a board that
                // looks right and points at the wrong machine is never
                // re-checked.
                const candidates = [
                    byName.get(label.toLowerCase()),
                    byIp.get(col(r, 'ipaddress')),
                    bySys.get(col(r, 'hostname').toLowerCase()),
                ].filter((v): v is string => v !== undefined);
                const distinct = [...new Set(candidates)];
                if (distinct.length > 1) {
                    if (unmatched.length < 50) {
                        unmatched.push(`${shown} (identifies ${distinct.join(' and ')} - which is it?)`);
                    }
                    continue;
                }
                const bind = distinct[0] ?? null;
                if (bind === null) {
                    // NAMED, NOT COUNTED, AND WITH THE REASON. "3 shapes did
                    // not match" sends somebody hunting. Naming them says
                    // which three - and distinguishing "no device has this
                    // identity" from "several do" matters, because the fixes
                    // differ: one is a rename, the other is a duplicate
                    // address somebody has to resolve before a board can
                    // point at the right machine.
                    const ip = col(r, 'ipaddress');
                    const sys = col(r, 'hostname').toLowerCase();
                    const ambiguous = (ip !== '' && !byIp.has(ip) && ipSeen.has(ip))
                        || (sys !== '' && !bySys.has(sys) && sysSeen.has(sys));
                    const why = ambiguous ? ' (identity shared by several devices)' : '';
                    if (unmatched.length < 50) unmatched.push(shown + why);
                    continue;
                }
                n += 1;
                shapes.push({
                    id: `s${n}`,
                    kind: 'device',
                    bind,
                    label: label === '' ? bind : label,
                    x, y,
                    w: Number(col(r, 'width')) || 190,
                    h: Number(col(r, 'height')) || 100,
                });
            }

            if (shapes.length === 0) {
                sendJson(res, 400, {
                    ok: false,
                    detail: `no row matched a device. Tried label against device name, then IP-Address, `
                        + `then Hostname. ${unmatched.length} row(s) went unmatched.`,
                    unmatched,
                });
                return;
            }

            const w = await OPS.rawSetBoardDoc(boardId, JSON.stringify({ shapes }));
            if (!w.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${w.reason})` }); return; }
            // A zero-row UPDATE is a board that does not exist, not a
            // success: without this check the route answered `200 placed: N`
            // for a bogus id, having written nothing and audited a phantom
            // action. The /source route reads first and 404s; these UPDATE
            // routes learn the same answer from rowCount (2026-09-01 review).
            if (w.rowCount === 0) { sendJson(res, 404, { ok: false, detail: 'no such board' }); return; }
            await auth.audit(principal, 'board.import', boardId,
                { placed: shapes.length, unmatched: unmatched.length }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, placed: shapes.length, unmatched });
            return;
        }

        const boardSource = /^\/api\/boards\/([0-9]{1,19})\/source$/.exec(path);
        if (boardSource && method === 'POST') {
            if (!enforce(res, principal, 'board.write')) return;
            const body = await readBodyOr400(req, res);
            if (body === null) return;
            const id = boardSource[1] as string;
            // Slice 41: this route was written before team boards and spoke
            // only {axis, value} - ONE group. Slice 27 gave a board a LIST and
            // made DECLARED ORDER the section order on the wall, but this
            // route learned neither, so the order was settled at creation and
            // could not be changed: reordering five zones meant building a
            // sixth board, which meant a new id, which revoked every display
            // token aimed at the old one.
            //
            // The old field names keep working, TRANSLATED into the new ones
            // rather than validated a second time - the both-or-neither rule
            // now lives once, in boards/source.ts.
            const shaped = 'sourceAxis' in body || 'sourceValues' in body || 'sourceValue' in body
                ? body
                : { sourceAxis: body.axis, sourceValue: body.value, allValues: body.allValues };
            const parsed = parseSourceDeclaration(shaped as Record<string, unknown>);
            if (!parsed.ok) { sendJson(res, 400, { ok: false, detail: parsed.detail }); return; }
            const { axis, values } = parsed.decl;

            // Read BEFORE the write, because the response has to distinguish
            // two outcomes the caller acts on differently. A REORDER leaves
            // the board covering exactly the devices it already covered. A
            // RETARGET does not, and this route deliberately does not rewrite
            // the document (see setBoardSource - a hand-drawn board may be
            // sourced purely to give the drift check something to check), so
            // the shapes now bind the previous set and somebody should be
            // told that plainly rather than discovering it via drift.
            const cur = await OPS.boardSource(id);
            if (!cur.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${cur.reason})` }); return; }
            const row = cur.rows[0];
            if (row === undefined) { sendJson(res, 404, { ok: false, detail: `there is no board ${id}` }); return; }
            const before = {
                axis: row.source_axis === 'location' ? 'location' as const
                    : row.source_axis === 'application' ? 'application' as const : null,
                values: Array.isArray(row.source_values) ? row.source_values as string[] : null,
            };
            const reorderOnly = sameCoverage(before, { axis, values });

            const r = await OPS.setBoardSource(id, axis, values);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            await auth.audit(principal, 'board.setSource', id,
                { from: before, to: { axis, values }, reorderOnly }, inetOrNull(clientIp(req)));
            sendJson(res, 200, {
                ok: true,
                sourceAxis: axis,
                sourceValues: values,
                reorderOnly,
                detail: axis === null
                    ? 'this board no longer declares a group, so nothing checks it for drift'
                    : reorderOnly
                        ? 'same groups, new order - the board covers the devices it already covered, '
                          + 'and its sections will render top to bottom in the order just given'
                        : 'the groups changed, and this board still binds the previous set - '
                          + 'regenerate or re-import it, and the drift check will name the gap',
                // The single value this route used to speak in, kept so a
                // caller written against the old shape still reads an answer.
                axis,
                value: values === null ? null : values[0] ?? null,
            });
            return;
        }

        // THE VERB the drift detection never had (DECISIONS-2026-09-01
        // ruling 8). Since slice 41 the boards list has detected drift,
        // quantified it and named it - and offered View, Displays and
        // Delete beside the number. An operator who reassigned a fleet got
        // a correct, actionable-sounding count and no action: the routes
        // out were delete-and-recreate, which revokes every display token,
        // or hand-editing the document. Three verbs now, each a deliberate
        // operator action, never automatic, and the board id - therefore
        // its tokens - survives all three. The judgements live in
        // boards/reconcile.ts; this route feeds them the SAME drift query
        // the list reports from, so a reconcile drives that exact report
        // to zero by construction.
        const boardRec = /^\/api\/boards\/([0-9]{1,19})\/reconcile$/.exec(path);
        if (boardRec && method === 'POST') {
            if (!enforce(res, principal, 'board.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const id = boardRec[1] as string;
            const action = body.action;
            if (action !== 'add-missing' && action !== 'drop-moved' && action !== 'rebuild') {
                sendJson(res, 400, { ok: false, detail: 'action must be add-missing, drop-moved, or rebuild' });
                return;
            }
            const b = await OPS.boardForReconcile(id);
            if (!b.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${b.reason})` }); return; }
            const board = b.rows[0];
            if (board === undefined) { sendJson(res, 404, { ok: false, detail: 'no such board' }); return; }
            if (board.source_axis === null) {
                // The drift cell's own words: a hand-drawn board is not "0
                // drift", it is a board the question does not apply to - and
                // a board that cannot drift from a group cannot be
                // reconciled against one.
                sendJson(res, 400, {
                    ok: false,
                    detail: 'this board declares no source - only a sourced board can be reconciled against its group',
                });
                return;
            }
            const axis = board.source_axis === 'location' ? 'location' as const : 'application' as const;
            const values = Array.isArray(board.source_values)
                ? (board.source_values as unknown[]).map((v) => String(v)) : null;
            const doc = board.doc ?? {};
            const shapes = Array.isArray(doc.shapes) ? doc.shapes as Array<Record<string, unknown>> : [];

            let newShapes: Array<Record<string, unknown>>;
            let report: Record<string, unknown>;
            if (action === 'rebuild') {
                // Behind a confirmation that says what it discards, because
                // this is the delete-and-recreate workflow with the id kept:
                // every hand placement goes, and that is the point of asking.
                if (body.confirm !== true) {
                    sendJson(res, 400, {
                        ok: false,
                        reason: 'confirm-required',
                        detail: `rebuild regenerates this board from its group and discards all `
                            + `${shapes.length} current shape(s) and every hand placement. The board id `
                            + 'and its display tokens survive. Send confirm: true to proceed.',
                    });
                    return;
                }
                const inv = await OPS.inventoryForExport(axis, values);
                if (!inv.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${inv.reason})` }); return; }
                newShapes = generatedShapes(inv.rows.map((d) => d.name));
                report = { devices: inv.rows.length, discardedShapes: shapes.length };
            } else {
                const drift = await OPS.boardDrift(id);
                if (!drift.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${drift.reason})` }); return; }
                const row = drift.rows[0];
                if (action === 'add-missing') {
                    // Ordered by the same query creation orders by, filtered
                    // to the missing set, so an appended run and a rebuilt
                    // board agree about sequence.
                    const missing = new Set((row?.missing_names ?? []).map((n) => String(n)));
                    const inv = await OPS.inventoryForExport(axis, values);
                    if (!inv.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${inv.reason})` }); return; }
                    const ordered = inv.rows.map((d) => d.name).filter((n) => missing.has(n));
                    const r2 = appendMissing(shapes, ordered);
                    newShapes = r2.shapes;
                    report = { added: r2.added };
                } else {
                    // extra covers moved AND deleted on a sourced board (a
                    // deleted device trivially no longer matches the source);
                    // broken is unioned in anyway so the two counts can never
                    // drift apart here even if the query's sets change shape.
                    const gone = new Set([
                        ...(row?.extra_names ?? []).map((n) => String(n)),
                        ...(row?.broken_names ?? []).map((n) => String(n)),
                    ]);
                    const r2 = dropMoved(shapes, gone);
                    newShapes = r2.shapes;
                    report = { dropped: r2.dropped, removedShapes: r2.removedShapes };
                }
            }
            // Top-level document keys OTHER than shapes pass through
            // untouched - the verbs edit exactly what they name. rowCount 0
            // is the board vanishing between the read and the write.
            const wrote = await OPS.rawSetBoardDoc(id, JSON.stringify({ ...doc, shapes: newShapes }));
            if (!wrote.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${wrote.reason})` }); return; }
            if (wrote.rowCount === 0) { sendJson(res, 404, { ok: false, detail: 'no such board' }); return; }
            await auth.audit(principal, 'board.reconcile', id,
                { board: board.name, action, ...report, shapes: newShapes.length },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, action, ...report, shapes: newShapes.length });
            return;
        }

        const boardDrift = /^\/api\/boards\/([0-9]{1,19})\/drift$/.exec(path);
        if (boardDrift && method === 'GET') {
            if (!enforce(res, principal, 'board.read')) return;
            const r = await OPS.boardDrift(boardDrift[1] as string);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const row = r.rows[0];
            sendJson(res, 200, {
                ok: true,
                missing: Number(row?.missing ?? 0),
                extra: Number(row?.extra ?? 0),
                missingNames: row?.missing_names ?? [],
                extraNames: row?.extra_names ?? [],
                broken: Number(row?.broken ?? 0),
                brokenNames: row?.broken_names ?? [],
            });
            return;
        }

        if (path === '/api/device/groups' && method === 'GET') {
            if (!enforce(res, principal, 'devices.read')) return;
            const axis = url.searchParams.get('axis') === 'application' ? 'application' : 'location';
            const r = await OPS.deviceGroupCounts(axis);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            sendJson(res, 200, { ok: true, axis, groups: r.rows });
            return;
        }
        if (path === '/api/dashboard/services' && method === 'GET') {
            // The Dashboard's Service health (SLICE-SERVICE-VIEWS-PLAN part A):
            // every check with its last run, the run before, and its 24 h -
            // assembled into counts and the sites table by the page
            // (public/service-health.js), coloured by the open alerts it
            // already holds. Live, interactive lane, the 10 s refresh.
            if (!enforce(res, principal, 'devices.read')) return;
            const r = await OPS.serviceHealth();
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            sendJson(res, 200, { ok: true, checks: r.rows.map((row) => ({ ...row, check: checkState(row) })) });
            return;
        }

        if (path === '/api/dashboard/groups' && method === 'GET') {
            // The Dashboard's health by location and application: live, on
            // the interactive lane, fetched with the page's 10 s refresh -
            // not the top-10 lists' cached heavy-lane answer, because up and
            // down move between rollups.
            if (!enforce(res, principal, 'devices.read')) return;
            const r = await OPS.groupHealth();
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            sendJson(res, 200, {
                ok: true,
                locations: r.rows.filter((g) => g.axis === 'location'),
                applications: r.rows.filter((g) => g.axis === 'application'),
            });
            return;
        }

        // --- boards and capability tokens (slice 8 / U5) -----------------------
        //
        // BOARD-EXPOSURE.md governs everything below. Its two clauses appear
        // here as: no route returns a collection to a display, and the only
        // board content a display can reach is the projection.

        if (path === '/api/boards' && method === 'GET') {
            // Signed-in humans only. THERE IS DELIBERATELY NO DISPLAY PATH TO
            // THIS ROUTE - clause 2. A token that could list boards turns one
            // leaked corridor screen into an inventory of every site the
            // organisation runs.
            if (!enforce(res, principal, 'board.read')) return;
            const r = await OPS.uiBoards();
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            // The grid field registry rides along (slice 26) so the admin UI
            // renders checkboxes from the server's own list - a client copy
            // would be a second place for the registry to rot.
            sendJson(res, 200, {
                ok: true, boards: r.rows,
                gridFields: GRID_FIELDS, gridDefaults: GRID_DEFAULT_FIELDS,
                // Whether the page offers the hand-placed layout controls
                // (BOARDS_MANUAL_LAYOUT, config.ts says why it is off).
                manualLayout: CONFIG.boardsManualLayout,
            });
            return;
        }
        if (path === '/api/boards' && method === 'POST') {
            if (!enforce(res, principal, 'board.write')) return;
            const body = await readBodyOr400(req, res);
            if (body === null) return;
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            const collection = body.collection === 'diagram' ? 'diagram' : 'wall';
            if (name === '' || name.length > 120) {
                sendJson(res, 400, { ok: false, detail: 'name is required, up to 120 characters' });
                return;
            }
            // GENERATED FROM A GROUP: the board records what it is a picture
            // of at the moment it is made, so the drift check works from the
            // first minute rather than after somebody remembers to set it.
            // Same both-or-neither rule as the source route - an axis with no
            // value would describe a board as "the location board for
            // nothing", and drift would then call every ungrouped device
            // missing from it.
            // The rules themselves moved to boards/source.ts when the UPDATE
            // route (slice 41) needed the same ones. Two copies of a
            // both-or-neither rule is how one of them quietly stops being
            // true, and it is always the copy nobody re-reads.
            const parsed = parseSourceDeclaration(body);
            if (!parsed.ok) { sendJson(res, 400, { ok: false, detail: parsed.detail }); return; }
            const { axis, values } = parsed.decl;
            const owner = principal.kind === 'user' ? principal.id : null;
            const r = await OPS.createBoard(name, collection, owner, axis, values);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            const newId = r.rows[0]?.id;
            // A SOURCED board populates its own shapes at birth (slice 27):
            // bind and label per device, coordinates a formality grid so the
            // drawn mode stays renderable. This is generation, not layout -
            // the glance grid ignores the coordinates entirely, and a board
            // headed for CrossCanvas polish still goes through the CSV ferry
            // exactly as before. Two clicks from group to wall.
            let placed = 0;
            if (axis !== null && newId !== undefined) {
                const inv = await OPS.inventoryForExport(axis, values);
                if (inv.ok && inv.rows.length > 0) {
                    // One generator, shared with the reconcile route's
                    // rebuild verb - which IS this path with the id kept, so
                    // the two must mint identical documents or "rebuild from
                    // group" quietly stops meaning that.
                    const shapes = generatedShapes(inv.rows.map((d) => d.name));
                    const wrote = await OPS.rawSetBoardDoc(String(newId), JSON.stringify({ shapes }));
                    if (wrote.ok) placed = shapes.length;
                }
                // BORN LAID OUT (2026-09-30): a generated board is an
                // automatic glance grid from its first minute - columns
                // fitted to each display's screen, the default fields -
                // rather than a set of coordinates that waited for someone
                // to find the grid editor. The grid editor still changes it.
                await OPS.setBoardGrid(String(newId), 0, JSON.stringify(GRID_DEFAULT_FIELDS));
            }
            await auth.audit(principal, 'board.create', name,
                { collection, sourceAxis: axis, sourceValues: values, placed }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, id: newId, sourceAxis: axis, sourceValues: values, placed });
            return;
        }

        // Boards accumulate otherwise. An admin surface that can only create
        // is one somebody stops using once the list is unreadable - and the
        // exposure test was leaving a fixture board behind on every run.
        const boardOne = /^\/api\/boards\/([0-9]{1,19})$/.exec(path);
        if (boardOne && method === 'DELETE') {
            if (!enforce(res, principal, 'board.write')) return;
            const r = await OPS.deleteBoard(boardOne[1] as string);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            // Tokens cascade with the board (ON DELETE CASCADE), so deleting a
            // board revokes its displays by removing them - worth saying,
            // because "delete the board" quietly being "revoke every token for
            // it" is the sort of side effect that should be written down.
            await auth.audit(principal, 'board.delete', boardOne[1] as string,
                { deleted: r.rowCount }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, deleted: r.rowCount });
            return;
        }

        const boardAddr = /^\/api\/boards\/([0-9]{1,19})\/addresses$/.exec(path);
        if (boardAddr && method === 'POST') {
            if (!enforce(res, principal, 'board.write')) return;
            const body = await readBodyOr400(req, res);
            if (body === null) return;
            const show = body.show === true;
            const r = await OPS.setBoardAddresses(boardAddr[1] as string, show);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rowCount === 0) { sendJson(res, 404, { ok: false, detail: 'no such board' }); return; }
            // Audited because it widens what a capability token can see.
            // Clause 3 makes this a declared choice, and a choice nobody can
            // reconstruct afterwards is not much of one.
            await auth.audit(principal, 'board.setAddresses', boardAddr[1] as string,
                { show }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, show });
            return;
        }

        // Slice 26: the grid declaration. cols turns the rendering mode on
        // (null off); fields is the tile registry selection, validated
        // against GRID_FIELDS server-side so an unknown key is refused, not
        // stored-and-ignored. Audited like setAddresses and for the same
        // reason: identity fields widen what a capability token can see,
        // and a choice nobody can reconstruct afterwards is not much of one.
        const boardGrid = /^\/api\/boards\/([0-9]{1,19})\/grid$/.exec(path);
        if (boardGrid && method === 'POST') {
            if (!enforce(res, principal, 'board.write')) return;
            const body = await readBodyOr400(req, res);
            if (body === null) return;
            let cols: number | null = null;
            if (body.cols !== null && body.cols !== undefined) {
                cols = Math.round(Number(body.cols));
                // 0 means AUTO (the operator finding: CrossCanvas's static
                // 4-per-zone gave an 80-device zone twenty rows; the fix is
                // fitting the screen, and the display is the only one that
                // knows its own screen - so auto is computed at render, from
                // the tile height the per-board field set already fixes).
                if (!Number.isFinite(cols) || cols < 0 || cols > 24) {
                    sendJson(res, 400, { ok: false, detail: 'cols must be 1..24, 0 for auto, or null to turn the grid off' });
                    return;
                }
            }
            let fieldsJson: string | null = null;
            if (body.fields !== undefined) {
                const known = new Set(GRID_FIELDS.map((f) => f.key));
                const fields = Array.isArray(body.fields) ? body.fields : null;
                if (fields === null || fields.some((f) => typeof f !== 'string' || !known.has(f))) {
                    sendJson(res, 400, {
                        ok: false,
                        detail: `fields must be an array drawn from: ${[...known].join(', ')}`,
                    });
                    return;
                }
                fieldsJson = JSON.stringify(fields);
            }
            // Slice 67: what the grid is divided by, when the body says.
            const section = parseSectionAxis(body);
            if (!section.ok) { sendJson(res, 400, { ok: false, detail: section.detail }); return; }
            // Slice 69: which of the allowed fields its displays show until
            // their viewer changes it. Absent leaves it; null is every allowed
            // field. Kept even where it names a field no longer allowed - the
            // projection trims it to the allowed ones on every read, so
            // narrowing the fields can never strand a display.
            let shown: { json: string | null } | undefined;
            if (body.shown !== undefined) {
                const known = new Set(GRID_FIELDS.map((f) => f.key));
                if (body.shown !== null && (!Array.isArray(body.shown)
                    || body.shown.some((f) => typeof f !== 'string' || !known.has(f)))) {
                    sendJson(res, 400, { ok: false, detail: 'shown must be null (every allowed field) or an array of field keys' });
                    return;
                }
                shown = { json: body.shown === null ? null : JSON.stringify(body.shown) };
            }
            const r = await OPS.setBoardGrid(boardGrid[1] as string, cols, fieldsJson,
                section.set ? { axis: section.axis } : undefined, shown);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rowCount === 0) { sendJson(res, 404, { ok: false, detail: 'no such board' }); return; }
            const sectionAxis = r.rows[0]?.section_axis ?? null;
            await auth.audit(principal, 'board.setGrid', boardGrid[1] as string,
                { cols, fields: fieldsJson === null ? undefined : JSON.parse(fieldsJson),
                    sectionAxis: section.set ? sectionAxis : undefined,
                    shown: shown === undefined ? undefined : shown.json === null ? null : JSON.parse(shown.json) },
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, cols, sectionAxis });
            return;
        }

        // The editor's save path, and the only way a document is written.
        // Note what it does NOT do: validate or sanitise the contents. The
        // guarantee this codebase relies on is that the document is never
        // SERVED to a display, not that it was scrubbed on the way in -
        // scrubbing protects only the fields somebody thought of, while the
        // projection protects every field nobody did.
        const boardDoc = /^\/api\/boards\/([0-9]{1,19})\/doc$/.exec(path);
        if (boardDoc && method === 'PUT') {
            if (!enforce(res, principal, 'board.write')) return;
            let body: Record<string, unknown>;
            try {
                body = await readJsonBody(req, BODY_CAP_DOC);
            } catch (err) {
                sendJson(res, 400, { ok: false, detail: (err as Error).message });
                return;
            }
            const r = await OPS.rawSetBoardDoc(boardDoc[1] as string, JSON.stringify(body));
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            if (r.rowCount === 0) { sendJson(res, 404, { ok: false, detail: 'no such board' }); return; }
            await auth.audit(principal, 'board.save', boardDoc[1] as string, undefined,
                inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true });
            return;
        }

        const boardTokens = /^\/api\/boards\/([0-9]{1,19})\/tokens$/.exec(path);
        if (boardTokens && method === 'GET') {
            if (!enforce(res, principal, 'board.read')) return;
            const r = await OPS.boardTokens(boardTokens[1] as string);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            sendJson(res, 200, { ok: true, tokens: r.rows });
            return;
        }
        if (boardTokens && method === 'POST') {
            if (!enforce(res, principal, 'token.mint')) return;
            const body = await readBodyOr400(req, res);
            if (body === null) return;
            const label = typeof body.label === 'string' ? body.label.trim() : '';
            if (label === '' || label.length > 120) {
                sendJson(res, 400, { ok: false, detail: 'label is required - it is how you will know which display to revoke' });
                return;
            }
            const secret = mintSecret();
            // A board that does not exist is a 404, not the foreign key's
            // error: the id is digits, and nothing checked there was a board.
            let r: Awaited<ReturnType<typeof OPS.mintToken>>;
            try {
                r = await OPS.mintToken(
                    boardTokens[1] as string, hashToken(secret), label,
                    principal.kind === 'user' ? principal.id : null);
            } catch (err) {
                if ((err as { code?: string }).code !== '23503') throw err;
                sendJson(res, 404, { ok: false, detail: 'no such board' });
                return;
            }
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            await auth.audit(principal, 'token.mint', label,
                { boardId: boardTokens[1], tokenId: r.rows[0]?.id }, inetOrNull(clientIp(req)));
            // THE ONE AND ONLY TIME THE SECRET EXISTS OUTSIDE THE MINTING
            // CALL. Only the hash was stored, so this cannot be re-shown, and
            // the UI has to say so - a "copy it now" that is actually true is
            // worth more than a reassuring one that is not.
            sendJson(res, 200, { ok: true, id: r.rows[0]?.id, secret, showOnce: true });
            return;
        }

        const tokenRevoke = /^\/api\/tokens\/([0-9]{1,19})$/.exec(path);
        if (tokenRevoke && method === 'DELETE') {
            if (!enforce(res, principal, 'token.revoke')) return;
            const r = await OPS.revokeToken(
                tokenRevoke[1] as string, principal.kind === 'user' ? principal.id : null);
            if (!r.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${r.reason})` }); return; }
            // Zero rows means it was already revoked, which is a SUCCESS and
            // not a 404: the caller asked for it to be dead and it is dead.
            // Reporting failure here would train an operator to retry, or
            // worse to wonder whether the revoke took.
            const already = r.rows.length === 0;
            await auth.audit(principal, 'token.revoke', tokenRevoke[1] as string,
                { already }, inetOrNull(clientIp(req)));
            sendJson(res, 200, { ok: true, already });
            return;
        }

        // THE DISPLAY PATH. The only route a capability token can reach.
        //
        // TWO WAYS IN, ONE AUTHORISATION (slice 45). A kiosk has no session,
        // so it presents a capability token. A signed-in operator already has
        // a session, and making them mint a token to look at their own board
        // was a real tax: mintToken stores only a token_hash, so a display URL
        // is unrecoverable by construction and "I lost the link" means revoke
        // and re-mint. That property is right for a credential handed to a TV
        // and wrong as the only way through the door.
        //
        // The two paths differ ONLY in where the board id comes from, and
        // both end at the same enforce() and the same projection:
        //
        //   token   - id comes FROM THE TOKEN, and the request cannot name a
        //             board, so a token can never be pointed at another one.
        //   session - id comes from ?board=, which is ordinary and checked,
        //             because a user principal is authorised per resource the
        //             way every other route in this file authorises.
        //
        // Anonymous still gets 'token-required'. The display route does not
        // become a public one.
        if (path === '/api/display/board' && method === 'GET') {
            const secret = tokenFromRequest(req.headers, url.searchParams);
            let viewer: Principal;
            let boardId: string;
            if (secret !== null) {
                let display: Principal | null;
                try {
                    display = await principalForToken(secret);
                } catch (err) {
                    // A store refusal is not an auth failure. Saying "bad token"
                    // when the truth is "database busy" sends whoever is standing
                    // at the display looking for a credential problem that does
                    // not exist.
                    sendJson(res, 503, { ok: false, detail: (err as Error).message });
                    return;
                }
                if (display === null) {
                    // One answer for "no such token" and "revoked", deliberately:
                    // distinguishing them tells a holder of a dead token that it
                    // was once real, which is a small oracle and free to withhold.
                    sendJson(res, 403, { ok: false, reason: 'token-invalid' });
                    return;
                }
                viewer = display;
                boardId = String((display as { boardId: number }).boardId);
            } else if (principal.kind === 'user') {
                const asked = url.searchParams.get('board') ?? '';
                // Within bigint: 20 digits passed [0-9]+ and overflowed in SQL.
                if (!/^[0-9]{1,18}$/.test(asked)) {
                    sendJson(res, 400, {
                        ok: false,
                        reason: 'board-required',
                        detail: 'signed-in requests name the board: /api/display/board?board=<id>',
                    });
                    return;
                }
                viewer = principal;
                boardId = asked;
            } else {
                sendJson(res, 401, { ok: false, reason: 'token-required' });
                return;
            }
            // Authorised against the board actually about to be rendered,
            // whichever way the id arrived.
            if (!enforce(res, viewer, 'board.render', { type: 'board', id: boardId })) return;

            // The binding identity is projected only for a session, which is
            // the same test that sets `interactive` below. One decision, made
            // once: a viewer that may not click through is never sent the
            // names it would click through TO.
            const proj = await OPS.boardProjection(boardId, viewer.kind === 'user');
            if (!proj.ok) { sendJson(res, 503, { ok: false, detail: `store refused (${proj.reason})` }); return; }
            const board = proj.rows[0];
            if (board === undefined) { sendJson(res, 404, { ok: false, detail: 'board not found' }); return; }
            sendJson(res, 200, {
                ok: true, name: board.name, collection: board.collection, shapes: board.shapes,
                // WHO IS LOOKING, decided HERE and never by the display.
                //
                // This is the flag that will let a signed-in operator click a
                // tile through to the device, and a kiosk not. It is sent by
                // the server rather than inferred by the page from its own URL
                // because a page that reads its trust level out of its query
                // string is not a control: anyone with the lobby TV's link
                // could append the parameter. Same shape as BOARD-EXPOSURE
                // clause 1 - the display renders what it is told it may, and
                // cannot grant itself more.
                //
                // A capability token is a capability for ONE BOARD. Letting it
                // navigate into the app would silently widen it into a weak
                // session with worse revocation, so it never gets this.
                interactive: viewer.kind === 'user',
                // Slice 26: the grid declaration rides the same payload -
                // cols plus the DECLARED field keys, which is also the
                // client's render order source of truth. Absent entirely for
                // a drawn board, so the wall's default path is untouched.
                ...(board.grid_cols !== null ? {
                    grid: {
                        cols: board.grid_cols, fields: board.grid_fields,
                        // Slice 69: what its displays show until their viewer
                        // changes it, trimmed to what the board allows; null
                        // is every allowed field, as before.
                        shown: Array.isArray(board.grid_shown) && Array.isArray(board.grid_fields)
                            ? (board.grid_shown as string[]).filter((k) => (board.grid_fields as string[]).includes(k)) : null,
                        // Slice 27: the declared groups IN DECLARED ORDER -
                        // the renderer's section ordering, chosen by the team
                        // that owns the board. null on an unsourced board
                        // (flat grid) and on the all-fleet board (sections
                        // from the values present, alphabetically - the only
                        // case where alphabetical is honest, since nobody
                        // declared an order). Slice 67: a grid divided by
                        // the other axis is the second such case.
                        ...gridSections(board),
                    },
                } : {}),
            });
            return;
        }

        if (path === '/api/audit' && method === 'GET') {
            await authRoutes.listAudit(res, principal, url.searchParams);
            return;
        }

        if (path === '/api/users') {
            if (method === 'GET') { await authRoutes.listUsers(res, principal); return; }
            if (method === 'POST') { await authRoutes.createUser(req, res, principal); return; }
            sendJson(res, 405, { ok: false, detail: 'GET or POST' });
            return;
        }

        const userMatch = /^\/api\/users\/([^/]+)(\/role|\/password)?$/.exec(path);
        if (userMatch) {
            // A malformed escape (`%`, `%zz`) threw a URIError here, before
            // any route authorised - a 500 and a stack trace in the log for
            // anyone (review L2). It is the client's mistake: a 400.
            let target: string;
            try {
                target = decodeURIComponent(userMatch[1] as string);
            } catch {
                sendJson(res, 400, { ok: false, detail: 'malformed user name in the path' });
                return;
            }
            const sub = userMatch[2];
            if (sub === '/role' && method === 'POST') {
                await authRoutes.setRole(req, res, principal, target);
                return;
            }
            if (sub === '/password' && method === 'POST') {
                await authRoutes.setPassword(req, res, principal, target);
                return;
            }
            if (sub === undefined && method === 'DELETE') {
                await authRoutes.deleteUser(req, res, principal, target);
                return;
            }
            sendJson(res, 405, { ok: false, detail: 'method not allowed for this user route' });
            return;
        }

        sendJson(res, 404, { ok: false, detail: 'not found' });
    };

    route().catch((err) => {
        // The request's own fault, where the database says so (an id past
        // what any id can be): answered as that, and not logged as ours.
        const fault = clientFault(err);
        if (fault !== null && !res.headersSent) { sendJson(res, fault.status, { ok: false, detail: fault.detail }); return; }
        // Fail loud, but not into a hung socket.
        log('unhandled route error:', err);
        if (!res.headersSent) sendJson(res, 500, { ok: false, detail: 'internal error' });
        else res.end();
    });
});

// An 'error' on the server has no listener by default, so a failed bind throws
// a raw stack. EADDRINUSE is the common one and it is not a mystery worth
// debugging from a stack trace - it means the previous instance is still up,
// which the chaos suite hits whenever a scenario's cleanup loses a race.
//
// Still fatal, deliberately: an application that cannot bind its port has
// nothing useful to do. What changes is that it says so in one line.
server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
        log(`FATAL port ${CONFIG.httpPort} is already in use - another instance is still running`);
    } else {
        log(`FATAL http server error: ${err.message}`);
    }
    process.exit(1);
});

// DERIVE THE CREDENTIAL KEY BEFORE ACCEPTING TRAFFIC (2026-08-31, independent
// review S4). credentialKey() is scryptSync at N=16384 - about 30ms, the same
// cost auth/password.ts exists to keep off this thread - and it is cached, so
// it happens exactly once. The question was only WHERE. Before this, the first
// call came from a /api/credentials handler, so the very first operator to
// open the Credentials page paid it on the main thread, and the heartbeat
// recorded one gap per process lifetime, which reads as noise.
//
// Warming it here also improves the failure: an unusable RSCANVAS_SECRET
// becomes a startup condition rather than a first-visit-to-a-page condition.
// Each worker keeps its own module instance and warms its own cache off this
// thread, which is the point of the split.
log(credentialStoreReady()
    ? '  credential store: key derived at boot'
    : '  credential store: RSCANVAS_SECRET unset - profiles disabled, SNMP_COMMUNITY* still resolve');

// On BIND_ADDRESS when it is set, else every address, IPv6 included (config.ts
// bindAddressSet says why the default is not passed through).
const onListening = (): void => {
    log(`${SCHEME} listening on ${CONFIG.bindAddressSet ? `${CONFIG.bindAddress}:` : ''}${CONFIG.httpPort}${tlsPair === null ? '' : ` (TLS_CERT=${CONFIG.tlsCert}; plain http on this port is redirected)`}`);
    log('  POST /api/login                 {username, password}');
    log('  POST /api/logout');
    log('  GET  /api/me');
    log('  GET  /api/health/live           unauthenticated: liveness, bare {ok}');
    log('  GET  /api/health/work           unauthenticated: work verdict for monitors (503 = starved)');
    log('  GET  /api/health[?deep=1]       authenticated');
    log('  GET  /api/syslog/search?hours=1&host=sw-0001&q=fragment');
    log('  GET  /api/alerts[?history=25]   open + recently cleared');
    log('  GET  /api/alert?id=[&history=50] one alert + its delivery log');
    log('  GET  /api/devices               the watched roster with alert counts');
    log('  GET  /                          the read-only shell (data via the routes above)');
    log('  GET  /api/users                 admin');
    log('  POST /api/users                 admin   {username, password, role}');
    log('  DELETE /api/users/:name         admin');
    log('  POST /api/users/:name/role      admin   {role}');
    log('  POST /api/users/:name/password  own or admin');
    log('  GET  /api/audit                 admin');

    // The default configuration writes forever and expires nothing, and it says
    // so once rather than being discovered from a disk graph.
    //
    // JOBS_ENABLED defaults to 0 while both writers run unconditionally. That is
    // the right default for a first run - retention should not drop anything
    // until somebody has watched it - but left alone it is a deployment that
    // ingests indefinitely and never expires. On a 30,000-entity fleet that is
    // about 11GB a day.
    if (!CONFIG.jobsEnabled) {
        log('WARNING JOBS_ENABLED=0 - the rollup and retention are NOT running.');
        log('        Nothing will ever be expired and nothing is rolled up.');
        log('        Deliberate for a first run; a permanent state to check on.');
    }

    // Notification channels, with the decision/mistake discrimination that
    // every other absence in this codebase gets. Nothing configured is a
    // choice and says so once; half-configured is a TYPO and shouts, because
    // otherwise it is invisible - the channel is silently off, alerts settle
    // as delivered since nothing owed them, and nobody is ever told.
    // Judged with the page's lists and routes too (alerts/notify.ts): a
    // relay with no ALERT_SMTP_TO is whole when the page names somebody. A
    // database that cannot be asked yet is judged on the environment alone.
    void (async (): Promise<void> => {
    const channels = channelConfig(await currentRouting());
    for (const [ch, missing] of Object.entries(channels.incomplete)) {
        log(`WARNING notification channel "${ch}" is HALF-CONFIGURED: `
            + `${missing.join(' and ')} not set.`);
        log('        It is silently disabled, and alerts will settle as delivered');
        log('        without reaching it. Set the missing value, or unset the rest');
        log('        to turn the channel off on purpose. Also on /api/health.');
    }
    if (channels.enabled.length === 0) {
        log('NOTE no notification channels are configured - alerts will be raised and');
        log('     visible on the page, and nobody will be told. Set ALERT_SYSLOG_HOST,');
        log('     ALERT_NTFY_SERVER + TOPIC, or ALERT_SMTP_HOST + FROM + TO.');
    } else {
        log(`notification channels: ${channels.enabled.join(', ')}`);
    }
    })();
    if (CONFIG.alertSmtpModeUnknown !== null) {
        log(`WARNING ALERT_SMTP_MODE=${JSON.stringify(CONFIG.alertSmtpModeUnknown)} is not tls, starttls or none -`);
        log('        email uses starttls (upgrade or fail, never plaintext). Set it to one of the three.');
    }
};
if (CONFIG.bindAddressSet) server.listen(CONFIG.httpPort, CONFIG.bindAddress, onListening);
else server.listen(CONFIG.httpPort, onListening);

/** One window's lists for the rollup hour ending at hiMs, computed once. */
async function computeDashboard(hours: number, hiMs: number): Promise<DashboardAnswer> {
    const H = 3600_000;
    const hi = new Date(hiMs);
    const lo = new Date(hi.getTime() - hours * H);
    const prevLo = new Date(lo.getTime() - hours * H);
    const t0 = performance.now();
    const [ifs, sens] = await Promise.all([
        OPS.dashboardInterfaces(prevLo, lo, hi, DASHBOARD_TOP_N),
        OPS.dashboardSensors(prevLo, lo, hi, DASHBOARD_TOP_N),
    ]);
    if (!ifs.ok || !sens.ok) {
        return { ok: false, reason: !ifs.ok ? ifs.reason : !sens.ok ? sens.reason : '' };
    }
    const ifRow = (r: (typeof ifs.rows)[number]) => ({
        device: r.device, code: r.code, name: r.name, alias: r.alias,
        speedBps: r.speed_bps === null ? null : Number(r.speed_bps),
        inBytes: bytesFromHourlyBps(r.in_s), outBytes: bytesFromHourlyBps(r.out_s),
        peakInBps: r.pk_in, peakOutBps: r.pk_out,
        errors: countFromHourlyRate(r.err_s), discards: countFromHourlyRate(r.disc_s),
        coverage: coverage(r.cov_h, hours),
        // Per covered hour on each side, and none against a thin
        // previous window (trend() says why).
        trendIn: trend(r.in_s, r.p_in_s, r.cov_h, r.p_cov_h, hours),
        trendOut: trend(r.out_s, r.p_out_s, r.cov_h, r.p_cov_h, hours),
        trendErrs: trend(r.err_s, r.p_err_s, r.cov_h, r.p_cov_h, hours),
        trendDiscards: trend(r.disc_s, r.p_disc_s, r.cov_h, r.p_cov_h, hours),
    });
    const sensRow = (r: (typeof sens.rows)[number]) => ({
        device: r.device, code: r.code, name: r.name,
        meanPct: r.mean_pct, peakPct: r.peak_pct,
        coverage: coverage(r.cov_h, hours),
        trend: trend(r.mean_pct, r.p_mean_pct, null, r.p_cov_h, hours),
    });
    const body = {
        ok: true,
        window: { hours, from: lo.toISOString(), to: hi.toISOString() },
        rx: ifs.rows.filter((r) => r.list === 'rx').map(ifRow),
        tx: ifs.rows.filter((r) => r.list === 'tx').map(ifRow),
        errs: ifs.rows.filter((r) => r.list === 'errs').map(ifRow),
        discards: ifs.rows.filter((r) => r.list === 'disc').map(ifRow),
        cpu: sens.rows.filter((r) => r.list === 'cpu').map(sensRow),
        mem: sens.rows.filter((r) => r.list === 'mem').map(sensRow),
        ms: Math.round(performance.now() - t0),
    };
    return { ok: true, body };
}

/**
 * Compute, one after another, the windows not yet answered for this hour.
 * One at a time on purpose: the heavy lane is four connections shared with
 * charts, searches and reports, and a warm-up is never urgent.
 */
function warmDashboards(hiMs: number): void {
    if (dashboardWarming) return;
    dashboardWarming = true;
    void (async () => {
        for (const w of DASHBOARD_WINDOWS) {
            if (dashboards.has(w, hiMs)) continue;
            const r = await dashboards.answer(w, hiMs);
            if (!r.ok) { log(`dashboard warm-up of ${w} h refused (${r.reason}) - it computes on the next visit`); break; }
        }
    })().catch((err: unknown) => log('dashboard warm-up failed:', (err as Error).message))
        .finally(() => { dashboardWarming = false; });
}

// When the rollup moves, the lists move with it: refill them in the
// background while the Dashboard is in use (visited in the last day).
setInterval(() => {
    if (Date.now() - dashboardLastAsked > DASHBOARD_WARM_IDLE_MS) return;
    OPS.rollupFrontier().then((f) => {
        const through = f.ok ? f.rows[0]?.through_ts ?? null : null;
        if (through !== null) warmDashboards(Math.floor(new Date(through).getTime() / 3600_000) * 3600_000);
    }).catch(() => { /* the next minute tries again */ });
}, 60_000).unref();

// The daily summary's clock (alerts/daily-summary.ts): a look every twenty seconds,
// and one soon after the start so a summary that came due while the service
// was down goes without waiting for the next look.
setInterval(() => { void summaryTick(); }, SUMMARY_TICK_MS).unref();
setTimeout(() => { void summaryTick(); }, 5_000).unref();

// First-run bootstrap, then a session prune on a slow timer. Expired sessions
// are already rejected on validation, so this is housekeeping rather than a
// security control, and it runs on the jobs lane.
auth.bootstrapFromEnv().catch((err: unknown) => log('bootstrap failed:', err));
setInterval(() => {
    auth.pruneSessions()
        .then((n) => { if (n > 0) log(`pruned ${n} expired sessions`); })
        .catch((err: unknown) => log('session prune failed:', (err as Error).message));
    const swept = exportJobs.sweep();
    if (swept > 0) log(`swept ${swept} finished exports`);
}, 3600_000).unref();

// --- shutdown ----------------------------------------------------------------

async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`${signal} received, draining`);

    server.close();

    // Jobs live in memory, so a restart loses them. Cancelling them loudly
    // beats leaving an operator polling an id that will never change again.
    // shutdown() now also stops the export WORKER and resolves on its exit -
    // for the whole life of this process only ingest ever received a stop,
    // and the other three workers' stop handlers were dead code: the
    // collector lost ~1s of fleet samples on every clean shutdown, and the
    // jobs worker's let-the-job-finish wait never ran (2026-09-01 review).
    const exportStopped = exportJobs.shutdown();

    // Give every worker the chance to flush what it has already accepted.
    // Anything accepted is owed a write; that is the invariant, and it applies
    // during shutdown as much as during a burst.
    // TIMESTAMP 1 OF 3, AND WHICH WAY EACH WAIT ENDED.
    //
    // "No stopped line, no drain line, no final stats" has four causes needing
    // four different fixes, and nothing distinguished them: main died before
    // posting, the worker never received, drain hit its deadline, or only the
    // reporting path failed. An intermittent failure that destroys its own
    // diagnosis is the expensive kind of wrong, and two of these logs have
    // already been lost.
    //
    // There is a fifth path visible only from here: if main's wait and a
    // worker's drain deadline were EQUAL, main could give up at the same
    // moment the worker was finishing - and then exit, killing a worker that
    // was still writing. `resolvedBy` is what tells those apart, and every
    // wait below is DERIVED as the worker's own deadline plus the margin,
    // NOT WRITTEN DOWN TWICE. The ingest pair were both once 15,000, which
    // is a race rather than an ordering; see src/config.ts.
    const stopWorker = (name: string, w: Worker, deadlineMs: number): Promise<string> => {
        const waitMs = deadlineMs + CONFIG.shutdownWaitMarginMs;
        return new Promise((resolve) => {
            let resolvedBy = 'pending';
            const done = (how: string): void => {
                if (resolvedBy !== 'pending') return;
                resolvedBy = how;
                log(`SHUTDOWN wait-ended by=${how} (${name})`);
                // Now that main genuinely outwaits each worker, this branch
                // means one thing only: the worker exceeded its own deadline
                // AND the margin on top. Whatever it held is being abandoned
                // by a process exit rather than by its own drain accounting,
                // so it says so at the volume that deserves.
                if (how === 'main-timeout') {
                    log(`ALARM the ${name} worker did not finish within ${waitMs}ms - its own deadline is `
                        + `${deadlineMs}ms, so it overran by more than the ${CONFIG.shutdownWaitMarginMs}ms `
                        + 'margin. Exiting now abandons whatever it still held, and its final stats will not arrive');
                }
                resolve(how);
            };
            w.once('exit', () => done('worker-exit'));
            setTimeout(() => done('main-timeout'), waitMs).unref();
            log(`SHUTDOWN stop-posted to the ${name} worker (waiting ${waitMs}ms, `
                + `its own deadline is ${deadlineMs}ms)`);
            w.postMessage({ type: 'stop' });
        });
    };

    // ALL WORKERS IN PARALLEL, deliberately: they share nothing on the way
    // down but the database, and sequential waits would sum the deadlines -
    // 15s + 15s + 20s plus margins - past systemd's stop timeout, turning a
    // clean drain into a SIGKILL that loses exactly what the drains protect.
    // The total wait is the LONGEST single deadline, not the sum.
    await Promise.all([
        stopWorker('ingest', ingest, CONFIG.ingestDrainDeadlineMs),
        collector !== null
            ? stopWorker('collector', collector, CONFIG.collectorDrainDeadlineMs)
            : Promise.resolve('not-running'),
        jobsWorker !== null
            ? stopWorker('jobs', jobsWorker, CONFIG.jobsStopDeadlineMs)
            : Promise.resolve('not-running'),
        exportStopped,
    ]);

    // Pretty-printed DELIBERATELY, all three: chaos.sh's sigterm scenario
    // parses these blocks with a sed range ending at `^}`, so compacting a
    // final-stats line is the same instrument-breaking format change the
    // 08-31 compact-JSON fix inflicted on the spool greps.
    //
    // Each worker posts 'final', awaits closeAll, then exits from inside
    // the thread - so "the stats variable updated before the exit resolved
    // the wait" is an ORDERING ASSUMPTION about message delivery racing
    // thread exit, not a guarantee (AUDIT-2026-09-01 section 3). Node
    // delivers messages posted before termination in practice, and the
    // sigterm drill asserts the blocks are PRESENT per started worker
    // rather than trusting a clean exit - if final stats ever go missing
    // intermittently, this race is where to look first.
    // NOT through log(), whose escaping (review L9) would fold these blocks
    // onto one line: tools/chaos.sh reads them as indented JSON up to the
    // closing brace. They need no escaping - JSON.stringify escapes every
    // control character inside a string, so their line breaks are its own.
    const logJsonBlock = (label: string, value: unknown): void =>
        console.log(new Date().toISOString(), '[main]', label, JSON.stringify(value, null, 2));
    if (ingestStats) {
        logJsonBlock('final ingest stats:', ingestStats);
    }
    if (collector !== null && collectorStats) {
        logJsonBlock('final collector stats:', collectorStats);
    }
    if (jobsWorker !== null && jobsStats) {
        logJsonBlock('final jobs stats:', jobsStats);
    }
    hb.stop();
    await closeAll();
    log('stopped');
    process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
