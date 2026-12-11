// The daily summary email (PATH-TO-BETA2 item 8): when one is due, what it
// covers, and what it says. Pure - the store reads the facts
// (OPS.summary*), the main thread owns the clock and the send (main.ts,
// "the daily summary"), and tools/test-daily-summary.ts holds every line here
// without a database or a relay.
//
// NOT A DIGEST. That word is taken: it is the one message that stands in
// for many when a channel's sending budget is spent (notify-budget.ts).
//
// THE RULINGS (the operator, 2026-11-23):
//
//   * It is sent at a time of day set in the page, 07:00 to begin with, in
//     the zone it was saved in, and it COVERS THE TIME SINCE THE LAST ONE -
//     normally 24 hours, so the night just ended is in it; a late one
//     covers more, and the message says what it covers.
//   * It goes to ITS OWN LIST, empty and off until an administrator fills
//     it: nobody starts receiving a daily message because of an upgrade.
//   * A DAY WITH NOTHING TO SAY IS SENT: "nothing raised" as of its own
//     time is the content, and a morning without it means the monitor or
//     the relay is not well.
//   * What the maintenance windows held, and the day's restarts and
//     changes, are in. A backup's age is not: the application keeps no
//     record of one.
//
// WHEN ONE IS DUE (summaryDue). The local clock, read in the setting's zone,
// has passed the setting's time, and none has been delivered for this local
// day. So a day of 23 or 25 hours sends once; one turned on after its hour
// goes at the next look; and a failed send is tried again on the alerts' own
// curve (backoff.ts) until midnight, after which the day is left to the next
// summary, which covers it. A try that was claimed and never recorded - a
// send in flight in another process, or one that died - holds the next for
// three minutes and no longer.
//
// WHAT IT COVERS (summaryPeriod). From the moment the last delivered one was
// made, to now. The first covers 24 hours. Never more than seven days: a
// summary turned off for a month and on again is not a month's report, and
// it says it has been cut. One sent by hand covers the last 24 hours and
// leaves the daily one's record alone.
//
// WHAT IT SAYS (summaryMessage). Plain text, as every message here is.
// Three parts - now, since the last summary, ahead - and every list in it
// is capped with a count, because the day that most needs reading is the
// day with the most in it: production's 2026-11-22 raised 115 times on 54
// alerts, and its summary is under fifty lines. The raises are the alerts
// report's incidents and its three classes (reports/alerts.ts): told by a
// message, held by a maintenance window, or neither.

import { backoffS } from './backoff.ts';
import { parseEmailList } from './routes.ts';
import { isTimeZone } from '../reports/traffic.ts';
import { alertsLines, alertsTotals, type AlertIncident } from '../reports/alerts.ts';

// --- the setting and its record ------------------------------------------------

export interface SummarySettings {
    enabled: boolean;
    /** The minute of the local day it is due from: 420 is 07:00. */
    atMinute: number;
    /** The IANA zone that minute is read in. */
    tz: string;
    emails: string[];
}

export interface SummaryRecord {
    /** When the last DELIVERED daily summary was made: the next covers from here. */
    sentTs: Date | null;
    /** The local day it was for, YYYY-MM-DD. */
    sentDay: string | null;
    /** The last try, delivered or not; its outcome is null while it is in flight. */
    tryTs: Date | null;
    tryOk: boolean | null;
    tryDetail: string | null;
    /** Tries that have failed in a row. */
    tries: number;
}

/** The time it begins at, before anyone has chosen one. */
export const SUMMARY_DEFAULT_MINUTE = 7 * 60;
/** A try with no outcome on record is taken for dead after this long. */
export const SUMMARY_IN_FLIGHT_MS = 180_000;
/** The first summary, and one sent by hand, cover this much. */
export const SUMMARY_FIRST_MS = 24 * 3600_000;
/** No summary covers more than this. */
export const SUMMARY_MAX_MS = 7 * 86_400_000;

/** The format the wall clock is read by. Made per call: a summary reads the
 *  clock a few dozen times a day, and a cache would be state in a module
 *  that has none. */
function clockFormat(tz: string): Intl.DateTimeFormat {
    return new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
    });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface Clock { day: string; minute: number; weekday: string; dayOfMonth: number; month: string; year: number; hhmm: string; zone: string }

/** The clock on the wall in `tz` at `ms`. */
function clockAt(ms: number, tz: string): Clock {
    const p: Record<string, string> = {};
    for (const part of clockFormat(tz).formatToParts(new Date(ms))) p[part.type] = part.value;
    const month = String(p.month);
    const monthNo = MONTHS.indexOf(month) + 1;
    const hour = Number(p.hour) % 24;
    const minute = Number(p.minute);
    return {
        day: `${p.year}-${String(monthNo).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`,
        minute: hour * 60 + minute,
        weekday: String(p.weekday), dayOfMonth: Number(p.day), month, year: Number(p.year),
        hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
        zone: String(p.timeZoneName ?? tz),
    };
}

/** The local day (YYYY-MM-DD) and minute of that day in `tz` at `ms`. */
export function localClock(ms: number, tz: string): { day: string; minute: number } {
    const c = clockAt(ms, tz);
    return { day: c.day, minute: c.minute };
}

export type DueReason = 'off' | 'nobody' | 'sent-today' | 'before-its-time' | 'in-flight' | 'waiting' | 'due';

export interface Due {
    due: boolean;
    reason: DueReason;
    /** The local day a summary sent now would be for. */
    day: string;
    /** When a wait ends, where one is known. */
    retryAtMs: number | null;
}

/** Is a daily summary due now? The header says by what rule. */
export function summaryDue(s: SummarySettings, r: SummaryRecord, nowMs: number): Due {
    const c = localClock(nowMs, s.tz);
    const no = (reason: DueReason, retryAtMs: number | null = null): Due => ({ due: false, reason, day: c.day, retryAtMs });
    if (!s.enabled) return no('off');
    if (s.emails.length === 0) return no('nobody');
    if (r.sentDay !== null && r.sentDay >= c.day) return no('sent-today');
    if (c.minute < s.atMinute) return no('before-its-time');
    if (r.tryTs !== null) {
        const tried = r.tryTs.getTime();
        // A clock set back leaves a try "in the future": it holds nothing.
        if (r.tryOk === null && tried <= nowMs && nowMs - tried < SUMMARY_IN_FLIGHT_MS) return no('in-flight', tried + SUMMARY_IN_FLIGHT_MS);
        if (r.tryOk === false && r.tries > 0) {
            const at = tried + backoffS(r.tries) * 1000;
            if (tried <= nowMs && nowMs < at) return no('waiting', at);
        }
    }
    return { due: true, reason: 'due', day: c.day, retryAtMs: null };
}

export interface Period {
    fromMs: number; toMs: number;
    /** 'first' has no summary before it; 'by-hand' was asked for from the page. */
    kind: 'daily' | 'first' | 'by-hand';
    /** The last delivered one is further back than a summary covers. */
    cut: boolean;
}

/** What a summary made now covers. The header says by what rule. */
export function summaryPeriod(sentTs: Date | null, nowMs: number, byHand: boolean): Period {
    if (byHand) return { fromMs: nowMs - SUMMARY_FIRST_MS, toMs: nowMs, kind: 'by-hand', cut: false };
    const from = sentTs === null ? null : sentTs.getTime();
    // None before it - or one "sent" after now, which is a clock set back.
    if (from === null || !Number.isFinite(from) || from >= nowMs) {
        return { fromMs: nowMs - SUMMARY_FIRST_MS, toMs: nowMs, kind: from === null ? 'first' : 'daily', cut: false };
    }
    if (nowMs - from > SUMMARY_MAX_MS) return { fromMs: nowMs - SUMMARY_MAX_MS, toMs: nowMs, kind: 'daily', cut: true };
    return { fromMs: from, toMs: nowMs, kind: 'daily', cut: false };
}

/** "07:05" as a minute of the day, or null. */
export function parseAt(raw: unknown): number | null {
    const m = typeof raw === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim()) : null;
    return m === null ? null : Number(m[1]) * 60 + Number(m[2]);
}

/** A minute of the day as "07:05". */
export const atText = (minute: number): string =>
    `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/**
 * The setting as the page sends it, checked: what to store, or every reason
 * it is refused. A summary that is on tells somebody.
 */
export function checkSummarySettings(i: { enabled: unknown; at: unknown; tz: unknown; emails: unknown }):
    { ok: true; settings: SummarySettings } | { ok: false; problems: string[] } {
    const problems: string[] = [];
    if (typeof i.enabled !== 'boolean') problems.push('the summary is on or off: enabled must be true or false');
    const atMinute = parseAt(i.at);
    if (atMinute === null) problems.push('its time is a time of day, as 07:00');
    const tz = typeof i.tz === 'string' ? i.tz.trim() : '';
    if (!isTimeZone(tz)) problems.push('its time zone is a name, such as America/Chicago');
    const list = parseEmailList(typeof i.emails === 'string' || Array.isArray(i.emails) ? i.emails as string | string[] : '');
    problems.push(...list.problems);
    if (i.enabled === true && list.emails.length === 0 && list.problems.length === 0) {
        problems.push('the summary needs at least one address before it is turned on');
    }
    if (problems.length > 0 || atMinute === null) return { ok: false, problems };
    return { ok: true, settings: { enabled: i.enabled === true, atMinute, tz, emails: list.emails } };
}

// --- the message ---------------------------------------------------------------

export interface SummaryOpen { severity: string; label: string; raisedMs: number | null; acked: boolean }
/** `sinceMs`: when its ping stopped, or else when it last answered a poll. */
export interface SummaryDown { name: string; sinceMs: number | null; muted: boolean }
export interface SummaryRestart { name: string; tsMs: number; planned: boolean }
export interface SummaryChange { name: string; fields: string[]; ports: number }
export interface SummaryCert { name: string; days: number }

export interface SummaryFacts {
    /** The machine RSCanvas runs on, as it names itself. */
    host: string;
    tz: string;
    nowMs: number;
    period: Period;
    /** Open alerts, critical first and then the oldest; `openTotal` and `openCrit` count them all. */
    open: SummaryOpen[]; openTotal: number; openCrit: number;
    /** Watched devices, and the ones not answering - transient ones are counted apart and not listed. */
    devices: number; down: SummaryDown[]; downTotal: number; transientDown: number;
    /** The Health page's problems; null when they could not be read. */
    problems: string[] | null;
    /** Every alert raised in the period (the alerts report's incidents); `incidentsCut` when the read's limit was reached. */
    incidents: AlertIncident[]; incidentsCut: boolean;
    /** Alerts raised before the period that cleared inside it. */
    clearedFromBefore: number;
    /** Notifications in the period, by channel. */
    deliveries: Array<{ channel: string; sent: number; failed: number }>;
    restarts: SummaryRestart[]; restartsTotal: number;
    changes: SummaryChange[]; changesTotal: number;
    /** Every https check's certificate, days left; the fewest first. */
    certs: SummaryCert[];
}

/** How many lines a list shows before it is cut to a count. */
export const OPEN_MAX = 8;
export const RAISED_MAX = 8;
export const LIST_MAX = 5;
/** Certificates this near their expiry are listed. */
export const CERT_DAYS = 30;
const TEXT_MAX = 100;
const PROBLEM_MAX = 240;

/** One line of somebody else's text: no control characters, no line breaks, not without end. */
function clean(s: string | null | undefined, max = TEXT_MAX): string {
    const one = String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return one.length > max ? `${one.slice(0, max - 3).trimEnd()}...` : one;
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "Sun 22 Nov 23:10", in the summary's zone. */
function when(ms: number, tz: string): string {
    const c = clockAt(ms, tz);
    return `${c.weekday} ${c.dayOfMonth} ${c.month} ${c.hhmm}`;
}

/** "25 minutes", "24 hours", "3 days 2 hours". */
function span(ms: number): string {
    if (ms < 90 * 60_000) return count(Math.max(1, Math.round(ms / 60_000)), 'minute');
    const hours = Math.round(ms / 3600_000);
    if (hours < 72) return count(hours, 'hour');
    const days = Math.floor(hours / 24), rest = hours % 24;
    return rest === 0 ? count(days, 'day') : `${count(days, 'day')} ${count(rest, 'hour')}`;
}

/** A list cut to `max` lines and a count of the rest. */
function capped<T>(rows: readonly T[], total: number, max: number, line: (r: T) => string, more: string): string[] {
    const out = rows.slice(0, max).map(line);
    const rest = Math.max(total, rows.length) - out.length;
    if (rest > 0) out.push(`    and ${rest} more${more}.`);
    return out;
}

/**
 * A device's changed fields in words, in the order the words are given
 * (OS before boot firmware, whatever order the store names them in); a field
 * with no word is said as it is, last.
 */
export function changeWords(fields: readonly string[], words: Readonly<Record<string, string>>): string[] {
    const known = Object.keys(words).filter((k) => fields.includes(k)).map((k) => words[k] as string);
    return [...known, ...fields.filter((f) => !(f in words))];
}

/** What the summary says of the raises: the alerts report's own totals. */
export function summaryCounts(f: SummaryFacts): {
    raised: number; alerts: number; devices: number; open: number; cleared: number; crit: number;
    told: number; held: number; neither: number;
} {
    const t = alertsTotals(f.incidents);
    return {
        raised: t.raised, alerts: t.alerts, devices: t.devices, open: t.open, cleared: t.raised - t.open,
        crit: f.incidents.filter((r) => r.severity === 'crit').length,
        told: t.sent, held: t.held, neither: t.neither,
    };
}

/** The subject: the three numbers a person triages by. */
export function summarySubject(f: SummaryFacts): string {
    const c = summaryCounts(f);
    const parts = [
        f.openTotal === 0 ? 'nothing open' : `${f.openTotal} open${f.openCrit > 0 ? ` (${f.openCrit} critical)` : ''}`,
        c.raised === 0 ? 'nothing raised' : `${c.raised}${f.incidentsCut ? '+' : ''} raised`,
    ];
    if (f.downTotal > 0) parts.push(`${f.downTotal} not answering`);
    if (f.problems === null) parts.push('its own health unread');
    else if (f.problems.length > 0) parts.push(`RSCanvas has ${count(f.problems.length, 'problem')}`);
    return `[RSCanvas] daily summary: ${parts.join(', ')}${f.period.kind === 'by-hand' ? ' (sent by hand)' : ''}`;
}

/** The whole message. */
export function summaryMessage(f: SummaryFacts): { subject: string; body: string } {
    const L: string[] = [];
    const at = (ms: number): string => when(ms, f.tz);
    const now = clockAt(f.nowMs, f.tz);
    const c = summaryCounts(f);
    const p = f.period;

    L.push(`RSCanvas daily summary - ${clean(f.host, 80)}`);
    const made = `${now.weekday} ${now.dayOfMonth} ${now.month} ${now.year} ${now.hhmm} ${now.zone}.`;
    if (p.kind === 'by-hand') L.push(`${made} Covers the last ${span(p.toMs - p.fromMs)}. Sent by hand; the daily one is not affected.`);
    else if (p.kind === 'first') L.push(`${made} Covers the last ${span(p.toMs - p.fromMs)}: this is the first summary.`);
    else if (p.cut) L.push(`${made} Covers the last ${span(p.toMs - p.fromMs)} only: the summary before it is older than that.`);
    else {
        L.push(`${made} Covers ${span(p.toMs - p.fromMs)}, since ${at(p.fromMs)}.`
            + (p.toMs - p.fromMs > 26 * 3600_000 ? ' No summary was delivered in between.' : ''));
    }

    L.push('', 'NOW');
    if (f.openTotal === 0) L.push('  Open alerts: none.');
    else {
        L.push(`  Open alerts: ${f.openTotal}${f.openCrit > 0 ? `, ${f.openCrit} of them critical` : ''}.`);
        L.push(...capped(f.open, f.openTotal, OPEN_MAX, (a) =>
            `    ${a.severity === 'crit' ? 'crit' : 'warn'}  ${clean(a.label)}`
            + (a.raisedMs === null ? '' : ` - since ${at(a.raisedMs)}`) + (a.acked ? ', acknowledged' : ''), ''));
    }
    if (f.downTotal === 0) L.push(`  Not answering: none of ${count(f.devices, 'device')}.`);
    else {
        L.push(`  Not answering: ${f.downTotal} of ${count(f.devices, 'device')}.`);
        L.push(...capped(f.down, f.downTotal, LIST_MAX, (d) =>
            `    ${clean(d.name, 60)}` + (d.sinceMs === null ? '' : ` - since ${at(d.sinceMs)}`)
            + (d.muted ? ', its alerts muted' : ''), ''));
    }
    if (f.transientDown > 0) L.push(`  ${count(f.transientDown, 'transient device')} ${f.transientDown === 1 ? 'is' : 'are'} off.`);
    if (f.problems === null) L.push('  RSCanvas itself: its health could not be read.');
    else if (f.problems.length === 0) L.push('  RSCanvas itself: no problems.');
    else {
        L.push(`  RSCanvas itself: ${count(f.problems.length, 'problem')}.`);
        L.push(...capped(f.problems, f.problems.length, LIST_MAX, (x) => `    - ${clean(x, PROBLEM_MAX)}`, ''));
    }

    L.push('', p.kind === 'daily' && !p.cut ? 'SINCE THE LAST SUMMARY' : `THE LAST ${span(p.toMs - p.fromMs).toUpperCase()}`);
    if (c.raised === 0) L.push('  Raised: nothing.');
    else {
        L.push(`  Raised: ${f.incidentsCut ? 'more than ' : ''}${count(c.raised, 'time')}, on ${count(c.alerts, 'alert')}`
            + ` across ${count(c.devices, 'device')}. `
            + (c.open === 0 ? (c.raised === 1 ? 'It has cleared.' : 'All have cleared.')
                : `${c.cleared} ${c.cleared === 1 ? 'has' : 'have'} cleared; ${c.open} ${c.open === 1 ? 'is' : 'are'} still open.`)
            + (c.crit > 0 ? ` ${c.crit} ${c.crit === 1 ? 'was' : 'were'} critical.` : ''));
        const lines = alertsLines(f.incidents, 'alert');
        L.push(...capped(lines, lines.length, RAISED_MAX, (l) =>
            `    ${String(l.raised).padStart(2)}x  ${clean(l.name)}${l.open > 0 ? ' - still open' : ''}`, ' alerts'));
        L.push(`  Told by a message: ${c.told}. Held by a maintenance window: ${c.held}. Neither: ${c.neither}.`);
        if (c.held > 0) {
            const held = [...new Set(f.incidents.filter((r) => r.told !== true && r.held === true).map((r) => clean(r.label, 60)))];
            L.push(`  A window held: ${held.slice(0, LIST_MAX).join('; ')}${held.length > LIST_MAX ? `; and ${held.length - LIST_MAX} more` : ''}.`);
        }
        if (c.neither > 0) L.push('  Neither: the raise was not delivered - a channel failed, a policy or a group alert held it, or nobody was listed.');
    }
    if (f.clearedFromBefore > 0) L.push(`  Cleared from before: ${count(f.clearedFromBefore, 'alert')} raised earlier.`);
    const sent = f.deliveries.filter((d) => d.sent > 0 || d.failed > 0);
    L.push(sent.length === 0 ? '  Messages: none sent.'
        : `  Messages: ${sent.map((d) => `${clean(d.channel, 40)} ${d.sent} delivered${d.failed > 0 ? `, ${d.failed} FAILED` : ''}`).join('; ')}.`);
    if (f.restartsTotal > 0) {
        L.push(`  Restarted: ${count(f.restartsTotal, 'time')}.`);
        L.push(...capped(f.restarts, f.restartsTotal, LIST_MAX, (r) =>
            `    ${clean(r.name, 60)} - ${at(r.tsMs)}${r.planned ? ', planned' : ''}`, ''));
    }
    if (f.changesTotal > 0) {
        L.push(`  Changed: ${count(f.changesTotal, 'device')}.`);
        L.push(...capped(f.changes, f.changesTotal, LIST_MAX, (x) =>
            `    ${clean(x.name, 60)} - ${[...x.fields, ...(x.ports > 0 ? [count(x.ports, 'port change')] : [])].join(', ')}`, ''));
    }

    if (f.certs.length > 0) {
        L.push('', 'AHEAD');
        const days = (n: number): string => (n < 0 ? `EXPIRED ${count(Math.ceil(-n), 'day')} ago`
            : n < 1 ? 'less than a day' : count(Math.floor(n), 'day'));
        const near = f.certs.filter((x) => x.days < CERT_DAYS);
        if (near.length === 0) {
            const first = f.certs[0] as SummaryCert;
            L.push(`  Certificates: none within ${CERT_DAYS} days. The nearest is ${clean(first.name, 60)}, in ${days(first.days)}.`);
        } else {
            L.push(`  Certificates within ${CERT_DAYS} days: ${near.length}.`);
            L.push(...capped(near, near.length, LIST_MAX, (x) => `    ${clean(x.name, 60)} - ${days(x.days)}`, ''));
        }
    }

    L.push('', '-- RSCanvas');
    return { subject: summarySubject(f), body: L.join('\n') };
}

/** What the page says of the setting and its record, in a line. */
export function summaryState(s: SummarySettings, r: SummaryRecord, nowMs: number, relay: boolean): string {
    const at = (d: Date): string => when(d.getTime(), s.tz);
    const last = r.sentTs === null ? 'none sent yet' : `last sent ${at(r.sentTs)}`;
    if (!s.enabled) return `off - ${last}`;
    if (!relay) return 'on, but there is no mail relay to send it by (ALERT_SMTP_HOST and ALERT_SMTP_FROM)';
    const d = summaryDue(s, r, nowMs);
    const failed = r.tryOk === false && r.tryTs !== null
        ? `; the last try, ${at(r.tryTs)}, failed (${clean(r.tryDetail, 160)})` : '';
    if (d.reason === 'nobody') return 'on, with nobody on its list';
    if (d.reason === 'sent-today') return `on - ${last}; the next at ${atText(s.atMinute)} tomorrow`;
    if (d.reason === 'before-its-time') return `on - ${last}; the next at ${atText(s.atMinute)} today${failed}`;
    if (d.reason === 'waiting' && d.retryAtMs !== null) return `on - ${last}${failed}; trying again at ${when(d.retryAtMs, s.tz).slice(-5)}`;
    if (d.reason === 'in-flight') return `on - ${last}; one is being sent now`;
    return `on - ${last}${failed}; one is due and goes within the minute`;
}
