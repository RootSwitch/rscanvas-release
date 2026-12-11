// The threshold advisor's reads (the arithmetic is src/alerts/advisor.ts):
// one sensor or interface rule, its stored samples and its device's ping
// record, turned into what the replay takes - and kept for a short while,
// because the person asking is typing a level and will ask again.
//
// And three records that are not a sample's value (2026-11-22, the
// arithmetic of each in src/alerts/advisor-records.ts): a port's link drops,
// a device's log lines, a check's runs. Each is read here into a walk - what
// a scan would have read, a scan at a time - and kept the same way.
//
// THE COST IS THE READ, not the replay: one entity's raw history is about
// one page a row (OPS.advisorSeries says why and how much), where the replay
// of a fortnight is some milliseconds. So the readings, and what they say
// at any level, are kept by code and rule for ADVICE_KEEP_MS and the levels
// are replayed against what is kept: typing "85", "86", "90" reads the table
// once. A handful are kept - the forms one person has open - the oldest
// goes when another is asked for, and each goes when its time is up. What
// is kept is the readings themselves, two numbers a sample; the scans are
// walked over them at each ask, not stored. A failed read is not kept.

import { CONFIG } from '../config.ts';
import { OPS } from '../store/index.ts';
import {
    advisable, readingOf, replayable, surveyOf, adviseWalk, adviceLines, advisorUnit, downSpans, firstReadOf, heldWalk, mergeSpans, walkOf,
    ADVISOR_IF_COLUMNS, ADVISOR_IF_TRAFFIC, ADVISOR_MAX_SCANS,
    type Advice, type AdviceWords, type AdvisorClock, type Readings, type ScanWalk, type Segment, type Survey,
} from './advisor.ts';
import {
    ADVISOR_CHECK_RULES, checkSeries, checkSpread, checkUnit, checkWalk, checkWords, dropSurvey, dropsWithin, firstCheckRead,
    flapSpread, flapWalk, flapWords, logLinesAt, logRateSpread, logRateWalk, logRateWords, minuteCounts,
} from './advisor-records.ts';
import { buildOverrideIndex, resolveRuleInfo, DISCARD_SHARE_KIND, type Levels } from './rules.ts';
import { LINK_FLAP_KIND } from './linkflap.ts';
import { LOG_RATE_KIND, logRateWindow } from './lograte.ts';
import { loadRulesConfig } from './scan.ts';
import { mergeOverrides } from './overrides.ts';

/** What one port's discards are judged with besides the levels asked about:
 *  the share it asks for now, and the rate its discard alert begins at. */
interface DiscardRule { gate: number; floor: number | null }

/**
 * THE DISCARDS RULE AS IT STANDS ON ONE PORT, through the override tiers the
 * scan resolves: the advice for a discards level is replayed under the
 * port's own share, and the advice for a share under the port's own level,
 * or the two would describe a rule the port does not have.
 */
async function discardRule(code: string): Promise<DiscardRule | { ok: false; status: number; detail: string }> {
    const target = await OPS.advisorTarget(code);
    if (!target.ok) return { ok: false, status: 503, detail: `store refused (${target.reason})` };
    const e = target.rows[0];
    if (e === undefined) return { ok: false, status: 404, detail: `nothing has the code "${code}"` };
    let cfg = loadRulesConfig();
    const rows = await OPS.thresholdOverrides('interactive');
    if (!rows.ok) return { ok: false, status: 503, detail: `store refused (${rows.reason})` };
    cfg = mergeOverrides(cfg, rows.rows);
    const idx = buildOverrideIndex(cfg.overrides);
    const gate = resolveRuleInfo(idx, cfg, DISCARD_SHARE_KIND, code, e.device_name).levels?.warn ?? 0;
    const lv = resolveRuleInfo(idx, cfg, 'if-discards', code, e.device_name).levels;
    return { gate: gate > 0 ? gate : 0, floor: lv === null ? null : lv.warn ?? lv.crit ?? null };
}

/** How long one thing's history is kept for the next ask about it. */
export const ADVICE_KEEP_MS = 90_000;
/** How many are kept at once. */
export const ADVICE_KEEP = 6;
/** No more samples than this are read; a cap keeps the newest, and says so. */
export const ADVICE_MAX_SAMPLES = 400_000;
/** No more ping transitions than this; a target that flaps more keeps the newest. */
export const ADVICE_MAX_PING_EVENTS = 200_000;

export type AdviceAnswer =
    | {
        ok: true;
        /** The sentences, a time left as { t } (epoch seconds) for the page. */
        lines: Segment[][];
        /** The numbers behind them; null where there was nothing to replay. */
        advice: Advice | null;
        /** The history was longer than is read: the newest part was used. */
        capped: boolean;
    }
    | { ok: false; status: number; detail: string };

interface Kept {
    atMs: number;
    /** What the history says at any level, and the walk a level is replayed
     *  over - the scans a record would have given, made again at each ask
     *  from the readings the walk holds. */
    survey: Survey; walk: ScanWalk; firstRead: number | null; clock: AdvisorClock;
    /** The reading's unit as the page writes it: '%', ' C', ' ms'. */
    unit: string;
    /** What the sentences call things, for a record with words of its own. */
    words?: AdviceWords;
    capped: boolean;
}

/** An answer that is a sentence and no replay: there is nothing to replay. */
const said = (line: string): AdviceAnswer => ({ ok: true, advice: null, capped: false, lines: [[line]] });

/** The scan settings every replay runs under, and now. */
function clockNow(nowMs: number): Pick<AdvisorClock, 'scanS' | 'raiseScans' | 'clearScans' | 'endS'> {
    return {
        scanS: Math.max(1, CONFIG.alertScanIntervalMs / 1000),
        raiseScans: CONFIG.alertRaiseScans, clearScans: CONFIG.alertClearScans, endS: nowMs / 1000,
    };
}

/** Where the raw history kept begins: partitions are dropped whole, so a
 *  day past the retention can still hold readings. */
const rawFrom = (nowMs: number): Date => new Date(nowMs - (Math.max(1, CONFIG.rawRetentionDays) + 1) * 86_400_000);

const TOO_OFTEN = 'the alert scan runs too often on this server for the history kept to be replayed';

const kept = new Map<string, Kept>();
const reading = new Map<string, Promise<Kept | AdviceAnswer>>();

/** Forget what is kept (a test, or a device removed under it). */
export function forgetAdvice(): void {
    kept.clear();
}

/** The collector's word for a kind as the rules engine's. */
const engineKind = (k: string): string => (k === 'fs' ? 'disk' : k === 'gauge' ? 'util' : k);

async function read(code: string, kind: string, rule: DiscardRule | null = null): Promise<Kept | AdviceAnswer> {
    const target = await OPS.advisorTarget(code);
    if (!target.ok) return { ok: false, status: 503, detail: `store refused (${target.reason})` };
    const e = target.rows[0];
    if (e === undefined) return { ok: false, status: 404, detail: `nothing has the code "${code}"` };
    if (e.source !== 'snmp') {
        // A check is judged by its own rules (readCheck), not a sensor's.
        return { ok: false, status: 400, detail: `the ${kind} rule does not judge "${code}"` };
    }
    const isIf = e.kind === 'if';
    if (isIf !== (kind in ADVISOR_IF_COLUMNS) || (!isIf && engineKind(e.kind) !== kind)) {
        return { ok: false, status: 400, detail: `the ${kind} rule does not judge "${code}"` };
    }
    if (kind === 'if-util' && !((e.speed_bps ?? 0) > 0)) {
        // No trusted speed, no utilization rule (rules.ts): nothing to replay, said rather than refused.
        return {
            ok: true, advice: null, capped: false,
            lines: [['No trusted speed is known for this interface, so its utilization is not judged and no level would have alerted.']],
        };
    }
    const nowMs = Date.now();
    // Everything raw that is still there: partitions are dropped whole, so a
    // day past the retention can still hold readings.
    const from = new Date(nowMs - (Math.max(1, CONFIG.rawRetentionDays) + 1) * 86_400_000);
    const columns = isIf ? ADVISOR_IF_COLUMNS[kind] as readonly [string, string] : null;
    // A discards rule is judged against the reading's own traffic.
    const traffic = rule !== null && kind in ADVISOR_IF_TRAFFIC ? ADVISOR_IF_TRAFFIC[kind] as readonly [string, string] : null;
    const [rows, ping] = await Promise.all([
        OPS.advisorSeries(e.id, columns, from, ADVICE_MAX_SAMPLES + 1, traffic),
        OPS.advisorPingEvents(e.device_id, from, ADVICE_MAX_PING_EVENTS),
    ]);
    if (!rows.ok) {
        return rows.reason === 'busy'
            ? { ok: false, status: 503, detail: 'the history is busy with other long reads - ask again in a moment' }
            : { ok: false, status: 503, detail: `store refused (${rows.reason})` };
    }
    if (!ping.ok) return { ok: false, status: 503, detail: `store refused (${ping.reason})` };
    const capped = rows.rows.length > ADVICE_MAX_SAMPLES;
    const newest = capped ? rows.rows.slice(0, ADVICE_MAX_SAMPLES) : rows.rows;
    const t: number[] = new Array(newest.length), v: Array<number | null> = new Array(newest.length);
    for (let i = 0; i < newest.length; i++) {
        const r = newest[newest.length - 1 - i] as { t: number; a: number | null; b: number | null; c: number | null; d: number | null };
        t[i] = r.t;
        v[i] = traffic === null || rule === null ? readingOf(kind, r.a, r.b, e.speed_bps)
            : readingOf(kind, r.a, r.b, e.speed_bps, { inBps: r.c, outBps: r.d, gate: rule.gate, floor: rule.floor ?? 0 });
    }
    const endS = nowMs / 1000;
    const clock: AdvisorClock = {
        pollS: e.poll_interval_s, scanS: Math.max(1, CONFIG.alertScanIntervalMs / 1000),
        raiseScans: CONFIG.alertRaiseScans, clearScans: CONFIG.alertClearScans,
        transient: e.transient === true, endS,
        down: downSpans(ping.rows.map((p) => ({ t: p.t, to: p.to_state })), endS),
    };
    const readings: Readings = { t, v };
    if (!replayable(readings, clock)) return { ok: false, status: 400, detail: TOO_OFTEN };
    return {
        atMs: nowMs, survey: surveyOf(readings, kind, clock), walk: walkOf(readings, clock), firstRead: firstReadOf(readings),
        clock, unit: advisorUnit(kind, e.unit), capped,
    };
}

/**
 * A PORT'S LINK DROPS (alerts/linkflap.ts). Three reads: the times of the
 * port's stored samples - when it was being read, and so when the rule was
 * frozen - its device's ping record, and its drops from the link record.
 * The history starts at the port's first sample, or where the link record
 * itself begins if that is later: before then nothing was being recorded,
 * and "no drops" would be a claim about days nobody watched.
 */
async function readFlap(code: string): Promise<Kept | AdviceAnswer> {
    const target = await OPS.advisorTarget(code);
    if (!target.ok) return { ok: false, status: 503, detail: `store refused (${target.reason})` };
    const e = target.rows[0];
    if (e === undefined) return { ok: false, status: 404, detail: `nothing has the code "${code}"` };
    if (e.kind !== 'if') return { ok: false, status: 400, detail: `the ${LINK_FLAP_KIND} rule does not judge "${code}"` };
    const nowMs = Date.now();
    const from = rawFrom(nowMs);
    const windowMin = Math.max(1, Math.round(CONFIG.linkFlapWindowMin));
    const windowS = windowMin * 60;
    const [rows, ping, since, drops] = await Promise.all([
        OPS.advisorSeries(e.id, ADVISOR_IF_COLUMNS['if-util'] as readonly [string, string], from, ADVICE_MAX_SAMPLES + 1),
        OPS.advisorPingEvents(e.device_id, from, ADVICE_MAX_PING_EVENTS),
        OPS.advisorLinkSince(),
        // From a window before the samples can begin: the first scans count
        // drops that were already inside their hour.
        OPS.advisorLinkDrops(e.id, new Date(from.getTime() - windowS * 1000)),
    ]);
    if (!rows.ok) {
        return rows.reason === 'busy'
            ? { ok: false, status: 503, detail: 'the history is busy with other long reads - ask again in a moment' }
            : { ok: false, status: 503, detail: `store refused (${rows.reason})` };
    }
    for (const r of [ping, since, drops]) if (!r.ok) return { ok: false, status: 503, detail: `store refused (${r.reason})` };
    const began = since.ok ? since.rows[0]?.t ?? null : null;
    if (began === null) {
        return said('No link change is on record on this server yet, so there is no history to judge a level by.');
    }
    const capped = rows.rows.length > ADVICE_MAX_SAMPLES;
    const newest = capped ? rows.rows.slice(0, ADVICE_MAX_SAMPLES) : rows.rows;
    const t: number[] = [], v: number[] = [];
    for (let i = newest.length - 1; i >= 0; i--) {
        const at = (newest[i] as { t: number }).t;
        if (at >= began) { t.push(at); v.push(0); }
    }
    const words0 = flapWords({ drops: 0, lastS: null, peak: 0, peakS: null }, 0, windowMin);
    if (t.length === 0) return said(words0.noHistory);
    const fromS = t[0] as number;
    const clock: AdvisorClock = {
        ...clockNow(nowMs), pollS: e.poll_interval_s, transient: e.transient === true,
        down: ping.ok ? downSpans(ping.rows.map((p) => ({ t: p.t, to: p.to_state })), nowMs / 1000) : [],
    };
    const present: Readings = { t, v };
    if (!replayable(present, clock)) return { ok: false, status: 400, detail: TOO_OFTEN };
    const dropTimes = drops.ok ? drops.rows.map((r) => r.t) : [];
    const walk = flapWalk(present, dropTimes, windowS, clock);
    const found = dropSurvey(dropTimes, fromS, windowS);
    return {
        atMs: nowMs, walk, clock, capped, unit: '',
        survey: { fromS, spread: flapSpread(found, fromS), held: heldWalk(walk, LINK_FLAP_KIND, clock) },
        firstRead: dropsWithin(dropTimes, fromS, windowS),
        words: flapWords(found, clock.endS - fromS, windowMin),
    };
}

/**
 * A DEVICE'S LOG LINES (alerts/lograte.ts): the counts its address sent,
 * minute by minute, as far back as the counts go and never past the lines
 * themselves. Not frozen while the device is down - the rule is not - so no
 * ping record is read. A key read of one sender's rows, on the interactive
 * lane: tens of thousands at most.
 */
async function readLogRate(device: string): Promise<Kept | AdviceAnswer> {
    const dev = await OPS.advisorDevice(device);
    if (!dev.ok) return { ok: false, status: 503, detail: `store refused (${dev.reason})` };
    const d = dev.rows[0];
    if (d === undefined) return { ok: false, status: 404, detail: `no device is named "${device}"` };
    const nowMs = Date.now();
    const from = new Date(nowMs - (Math.max(1, CONFIG.messageRetentionDays) + 1) * 86_400_000);
    let counts: Awaited<ReturnType<typeof OPS.advisorLogCounts>>;
    try {
        counts = await OPS.advisorLogCounts(d.host, from);
    } catch (err) {
        // The counts are slice 74's tables: code that arrives before its
        // schema says so, as the scan does.
        return { ok: false, status: 503, detail: `the log counts could not be read (${(err as Error).message})` };
    }
    if (!counts.ok) return { ok: false, status: 503, detail: `store refused (${counts.reason})` };
    const window = logRateWindow(CONFIG.logRateWindowMin);
    const c0 = minuteCounts([], 0, 60);
    const since = counts.rows[0]?.since ?? null;
    if (since === null) return said(logRateWords(c0, 0, window, 0).noHistory);
    const fromS = Math.max(since, from.getTime() / 1000);
    const clock: AdvisorClock = { ...clockNow(nowMs), pollS: 60, transient: false };
    if ((clock.endS - fromS) / clock.scanS > ADVISOR_MAX_SCANS) return { ok: false, status: 400, detail: TOO_OFTEN };
    const rows: Array<{ m: number; n: number }> = [];
    for (const r of counts.rows) if (r.m !== null && r.n !== null) rows.push({ m: r.m, n: r.n });
    const c = minuteCounts(rows, fromS, clock.endS);
    const walk = logRateWalk(c, fromS, window, clock);
    return {
        atMs: nowMs, walk, clock, capped: false, unit: '',
        survey: { fromS, spread: logRateSpread(c, window), held: heldWalk(walk, LOG_RATE_KIND, clock) },
        firstRead: logLinesAt(c, fromS + clock.scanS / 2, window, clock.endS),
        words: logRateWords(c, clock.endS - fromS, window, d.others),
    };
}

/**
 * ONE OF A CHECK'S LEVELLED RULES (rules.ts: response time, certificate
 * days, a voice test's loss, jitter and MOS, a bandwidth test's rate): its
 * stored runs and its device's ping record. `rule` must be one the check's
 * kind carries.
 */
async function readCheck(code: string, rule: string): Promise<Kept | AdviceAnswer> {
    const target = await OPS.advisorTarget(code);
    if (!target.ok) return { ok: false, status: 503, detail: `store refused (${target.reason})` };
    const e = target.rows[0];
    if (e === undefined) return { ok: false, status: 404, detail: `nothing has the code "${code}"` };
    if (e.source !== 'probe' || !(ADVISOR_CHECK_RULES[rule] ?? []).includes(e.kind)) {
        return { ok: false, status: 400, detail: `the ${rule} rule does not judge "${code}"` };
    }
    if (rule === 'svc-cert' && e.tls !== true) {
        return said('This check is not an https one, so it has no certificate to judge.');
    }
    const nowMs = Date.now();
    const from = rawFrom(nowMs);
    const [rows, ping] = await Promise.all([
        OPS.advisorCheckRuns(e.id, from, ADVICE_MAX_SAMPLES + 1),
        OPS.advisorPingEvents(e.device_id, from, ADVICE_MAX_PING_EVENTS),
    ]);
    if (!rows.ok) {
        return rows.reason === 'busy'
            ? { ok: false, status: 503, detail: 'the history is busy with other long reads - ask again in a moment' }
            : { ok: false, status: 503, detail: `store refused (${rows.reason})` };
    }
    if (!ping.ok) return { ok: false, status: 503, detail: `store refused (${ping.reason})` };
    const capped = rows.rows.length > ADVICE_MAX_SAMPLES;
    const newest = capped ? rows.rows.slice(0, ADVICE_MAX_SAMPLES) : rows.rows;
    const series = checkSeries(rule, e.kind, [...newest].reverse());
    const intervalS = Math.max(1, e.interval_s);
    // When the device was down, by both instruments the scan goes by: ping's
    // record, and - for a device failing its SNMP poll now - from the poll
    // after it last answered. A check's own runs say neither.
    const endS = nowMs / 1000;
    const pingDown = downSpans(ping.rows.map((p) => ({ t: p.t, to: p.to_state })), endS);
    const snmpDown = e.snmp_down_since ?? null;
    const clock: AdvisorClock = {
        ...clockNow(nowMs), pollS: intervalS, transient: e.transient === true,
        down: snmpDown === null ? pingDown : mergeSpans([...pingDown, [snmpDown, endS]]),
    };
    if (!replayable({ t: series.t, v: [] }, clock)) return { ok: false, status: 400, detail: TOO_OFTEN };
    const walk = checkWalk(series, intervalS, clock);
    return {
        atMs: nowMs, walk, clock, capped, unit: checkUnit(rule),
        survey: { fromS: series.t.length > 0 ? series.t[0] as number : clock.endS, spread: checkSpread(series), held: heldWalk(walk, rule, clock) },
        firstRead: firstCheckRead(series),
        words: checkWords(rule, snmpDown),
    };
}

/**
 * What `levels` would have done to the thing with this code, judged as the
 * rule `kind` (the engine's word: disk, util, if-discards, svc-ms). Null
 * levels answers with where the reading has been and asks for a level. The
 * log rate is a device's rule and has no code: `device` names it.
 */
export async function thresholdAdvice(code: string, kind: string, levels: Levels | null, device = ''): Promise<AdviceAnswer> {
    if (!advisable(kind)) {
        return { ok: false, status: 400, detail: `there is no history advice for a ${kind || 'nameless'} rule` };
    }
    const logRate = kind === LOG_RATE_KIND;
    if (logRate ? device === '' : code === '') {
        return { ok: false, status: 400, detail: logRate ? 'a log rate level is a device\'s - device is required' : 'code is required' };
    }
    // A log-rate level is a number of lines, one or more: the scan reads a
    // lesser one as no level (alerts/lograte.ts) and the write refuses it.
    if (logRate && levels !== null && [levels.warn, levels.crit].some((v) => v != null && v < 1)) {
        return { ok: false, status: 400, detail: 'a log rate level is a number of lines, 1 or more' };
    }
    // The two rules judged against traffic are replayed as they stand on
    // this port, and kept under what that is: a share set a moment ago must
    // not be answered from the readings of the one before.
    let rule: DiscardRule | null = null;
    if (kind in ADVISOR_IF_TRAFFIC) {
        const r = await discardRule(code);
        if ('ok' in r) return r;
        rule = r;
        if (kind === DISCARD_SHARE_KIND && rule.floor === null) {
            return {
                ok: true, advice: null, capped: false,
                lines: [['Discards are not judged on this interface - the rule is suspended or has no level - so a share of traffic has nothing to hold back.']],
            };
        }
        // A share is a percentage, and none of it is none: 0 is replayed as
        // the smallest share there can be, and said as 0.
        if (kind === DISCARD_SHARE_KIND && levels !== null) {
            const g = levels.warn ?? 0;
            if (!(g >= 0) || g > 100) return { ok: false, status: 400, detail: 'the share is a percentage from 0 to 100' };
            levels = { warn: g > 0 ? g : Number.MIN_VALUE, crit: null };
        }
    }
    // A device's name can hold anything a code can; the two are kept apart.
    const key = logRate ? `device\n${device}|${kind}`
        : rule === null ? `${code}|${kind}` : `${code}|${kind}|${rule.gate}|${rule.floor}`;
    let have = kept.get(key);
    if (have !== undefined && Date.now() - have.atMs > ADVICE_KEEP_MS) { kept.delete(key); have = undefined; }
    if (have === undefined) {
        let running = reading.get(key);
        if (running === undefined) {
            const asked = logRate ? readLogRate(device)
                : kind === LINK_FLAP_KIND ? readFlap(code)
                    : kind in ADVISOR_CHECK_RULES ? readCheck(code, kind) : read(code, kind, rule);
            running = asked.finally(() => reading.delete(key));
            reading.set(key, running);
        }
        const got = await running;
        if ('ok' in got) return got;
        have = got;
        kept.set(key, have);
        while (kept.size > ADVICE_KEEP) kept.delete(kept.keys().next().value as string);
        // Gone when its time is up, asked for again or not: a history kept
        // until the seventh distinct ask pushed it out sat in memory for as
        // long as nobody opened another form.
        const mine = have;
        setTimeout(() => { if (kept.get(key) === mine) kept.delete(key); }, ADVICE_KEEP_MS).unref();
    }
    const advice = adviseWalk(have.survey, have.walk, have.firstRead, kind, have.unit, levels, have.clock);
    if (kind === DISCARD_SHARE_KIND && advice.outcome !== null && advice.outcome.warn === Number.MIN_VALUE) advice.outcome.warn = 0;
    return { ok: true, advice, lines: adviceLines(advice, have.words), capped: have.capped };
}
