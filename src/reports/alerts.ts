// The alerts report's arithmetic (IDEAS-2026-10-15 item 5's companion report,
// IDEAS-2026-11-12): pure functions over the store's incidents, pinned by an
// offline test (tools/test-alerts-report.ts) - traffic.ts's rule for the
// other reports.
//
// WHAT IT ANSWERS, which every check-in used to work out by hand: which
// alerts raise most, how many messages they cost, how long they last, whether
// one keeps raising at the same time of day - and what the maintenance
// windows held.
//
// AN INCIDENT is one alert row that RAISED in the period: a raise and, when
// it has come, its clear. It is counted where it raised. Each is exactly one
// of:
//
//   sent    its raise was delivered - a message on record, not the row's
//           flag alone: with no channel set, or routes that name nobody,
//           the notify pass marks a raise settled having sent nothing.
//   held    it raised and cleared inside a maintenance window and nobody was
//           told - what the clear settlement recorded when it waived the
//           clear (alerts.held_by, sql/slice75.sql), read by the store
//           (OPS.alertsReport).
//   neither its raise was never delivered for another reason: there was
//           nobody to tell, a notify policy, a group alert that stood in
//           for it, a channel that refused it, or it is still open and
//           waiting.
//
// HELD IS A RECORD, FROM SLICE 75 ON: a window cancelled the minute after
// still held what it held. An alert from BEFORE that record carries none,
// and is judged by the windows on record now - a repeating window made
// since reads as covering earlier nights, one removed since as never having
// been - which is why, for those, held also requires that the raise was
// never sent, and why an alert that was sent is never counted as held here
// whatever the store says. Those older alerts age out with alert retention.
//
// THE SAME TIME OF DAY (item 5's detector, as a column): the most nights on
// which the alert raised inside one 40-minute stretch of the clock - "within
// about 20 minutes of the same local time". Shown from three nights; marked
// as recurring from five when they are at least half of the days it raised
// on, so a noisy alert that covers the clock is not mistaken for a schedule.
// A stretch across midnight counts its small hours with the night before.
// The machine says when; whether it wants a window is a person's to decide
// (DECISIONS-2026-09-01 ruling 8).
//
// Lines by device or by kind add their alerts' incidents and read the same
// way; nothing is averaged. Transient devices are counted like any other -
// this is a report of what was raised and sent, and a message is a message.

import { csvRow } from '../export/csv.ts';

/** One raised incident, as OPS.alertsReport returns it. */
export interface AlertIncident {
    id: string; alert_key: string; kind: string; host: string | null; label: string; severity: string;
    /** The local day and minute of the day it raised, in the report's zone. */
    day: string; minute: number;
    /** Raise to clear, seconds; null while it is open. */
    open_s: number | null;
    told: boolean; held: boolean;
    messages: number | string; failed: number | string;
}

export type AlertsGroup = 'alert' | 'device' | 'kind';

export function parseAlertsGroup(raw: string | null): AlertsGroup | null {
    return raw === null || raw === '' || raw === 'alert' ? 'alert'
        : raw === 'device' || raw === 'kind' ? raw : null;
}

/** The line alerts with no device are reported under (the watchdog, a group's, a room's). */
export const NO_DEVICE = '(no device)';

/** The stretch of the clock that counts as "the same time": about twenty minutes either way. */
export const SAME_TIME_SPAN_MIN = 40;
/** Nights inside one stretch before a time of day is shown at all. */
export const SAME_TIME_MIN_DAYS = 3;
/** ...and before it is marked as recurring, when they are also half the days it raised on. */
export const SAME_TIME_OFTEN_DAYS = 5;

export interface SameTime {
    /** Nights on which it raised inside the stretch. */
    days: number;
    /** The middle of those raises, HH:MM to five minutes. */
    at: string;
    /** Five nights or more, and at least half of the days it raised on. */
    often: boolean;
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayIndex(day: string): number | null {
    const m = DAY_RE.exec(day);
    if (m === null) return null;
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isFinite(t) ? Math.round(t / 86_400_000) : null;
}

const hhmm = (minute: number): string =>
    `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/**
 * The stretch of the clock an alert's raises gather in: where it starts (a
 * minute of the day, one of its own raises), the nights it holds, and which
 * of the points given fall in it - each with how far into the stretch it
 * raised and the night it belongs to (a day number; what falls after
 * midnight belongs to the night before).
 */
export interface Stretch {
    start: number; days: number;
    /** Indexes into the points given, with each one's minutes into the
     *  stretch and its night. */
    members: number[]; offsets: number[]; nights: number[];
}

/**
 * The stretch of SAME_TIME_SPAN_MIN minutes, starting at one of the raises,
 * that holds raises on the most nights; null with fewer than
 * SAME_TIME_MIN_DAYS points or nights. A stretch that runs over midnight
 * counts what falls after it with the night before, so 23:50 and 00:05 of
 * one night are one night and not two days. Ties go to the earlier start.
 * For the report's column (sameTimeOfDay) and for the window an alert's
 * page offers (src/alerts/window-offer.ts), which must not come to
 * disagree about what "the same time" is.
 */
export function bestStretch(points: Array<{ day: string; minute: number }>): Stretch | null {
    const pts: Array<{ d: number; m: number; i: number }> = [];
    points.forEach((p, i) => {
        const d = dayIndex(p.day);
        const m = Math.floor(Number(p.minute));
        if (d === null || !Number.isFinite(m) || m < 0 || m > 1439) return;
        pts.push({ d, m, i });
    });
    if (pts.length < SAME_TIME_MIN_DAYS) return null;
    const starts = [...new Set(pts.map((p) => p.m))].sort((a, b) => a - b);
    let best: Stretch | null = null;
    for (const start of starts) {
        const seen = new Set<number>();
        const members: number[] = [], offsets: number[] = [], nights: number[] = [];
        for (const p of pts) {
            const off = (p.m - start + 1440) % 1440;
            if (off >= SAME_TIME_SPAN_MIN) continue;
            const night = p.m < start ? p.d - 1 : p.d;
            seen.add(night);
            members.push(p.i); offsets.push(off); nights.push(night);
        }
        if (best === null || seen.size > best.days) best = { start, days: seen.size, members, offsets, nights };
    }
    return best === null || best.days < SAME_TIME_MIN_DAYS ? null : best;
}

/** The middle of a stretch's raises, as the clock says it: HH:MM to five minutes. */
export function stretchAt(s: Stretch): string {
    const middle = median(s.offsets) ?? 0;
    return hhmm((Math.round((s.start + middle) / 5) * 5) % 1440);
}

/**
 * The time of day an alert keeps raising at, or null when it has none
 * (bestStretch says how it is found).
 */
export function sameTimeOfDay(points: Array<{ day: string; minute: number }>, raisedDays: number): SameTime | null {
    const best = bestStretch(points);
    if (best === null) return null;
    return {
        days: best.days, at: stretchAt(best),
        often: best.days >= SAME_TIME_OFTEN_DAYS && best.days * 2 >= raisedDays,
    };
}

function median(values: number[]): number | null {
    if (values.length === 0) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export interface AlertsLine {
    /** The alert's label as it last read, or the device, or the kind. */
    name: string;
    /** On an alert's line: its key, device and kind, and its newest incident to open. */
    key: string | null; device: string | null; kind: string | null; lastId: string | null;
    /** Alerts (keys) in the line; 1 on an alert's own. */
    alerts: number;
    raised: number;
    /** Each raised incident is one of these three. */
    sent: number; held: number; neither: number;
    /** Of the raised: still open, and how many reached critical. */
    open: number; crit: number;
    /** Notifications delivered, of any event, and attempts that failed. */
    messages: number; failed: number;
    /** Raise to clear over the cleared ones, seconds; null with none cleared. */
    medianS: number | null; longestS: number | null;
    /** Local days it raised on. */
    days: number;
    sameTime: SameTime | null;
}

const num = (v: number | string | null | undefined): number => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
};

/** Is `a` the later raise? By local day and minute, then by row. */
function later(a: AlertIncident, b: AlertIncident): boolean {
    if (a.day !== b.day) return a.day > b.day;
    if (a.minute !== b.minute) return a.minute > b.minute;
    return a.id.length !== b.id.length ? a.id.length > b.id.length : a.id > b.id;
}

interface Acc {
    newest: AlertIncident;
    keys: Set<string>; daySet: Set<string>;
    raised: number; sent: number; held: number; open: number; crit: number;
    messages: number; failed: number;
    cleared: number[]; points: Array<{ day: string; minute: number }>;
}

function add(a: Acc, r: AlertIncident): void {
    if (later(r, a.newest)) a.newest = r;
    a.keys.add(r.alert_key);
    a.daySet.add(r.day);
    a.raised += 1;
    // Sent wins: an alert that was emailed is not held, whatever window is
    // on record today (the header).
    if (r.told === true) a.sent += 1;
    else if (r.held === true) a.held += 1;
    if (r.open_s === null || r.open_s === undefined) a.open += 1;
    else if (Number.isFinite(Number(r.open_s))) a.cleared.push(Math.max(0, Number(r.open_s)));
    if (r.severity === 'crit') a.crit += 1;
    a.messages += num(r.messages);
    a.failed += num(r.failed);
    a.points.push({ day: r.day, minute: r.minute });
}

const start = (r: AlertIncident): Acc => ({
    newest: r, keys: new Set(), daySet: new Set(),
    raised: 0, sent: 0, held: 0, open: 0, crit: 0, messages: 0, failed: 0, cleared: [], points: [],
});

function line(group: AlertsGroup, name: string, a: Acc): AlertsLine {
    const own = group === 'alert';
    return {
        name,
        key: own ? a.newest.alert_key : null,
        device: own ? a.newest.host : null,
        kind: own ? a.newest.kind : null,
        lastId: own ? a.newest.id : null,
        alerts: a.keys.size,
        raised: a.raised, sent: a.sent, held: a.held, neither: a.raised - a.sent - a.held,
        open: a.open, crit: a.crit, messages: a.messages, failed: a.failed,
        medianS: median(a.cleared),
        longestS: a.cleared.length === 0 ? null : Math.max(...a.cleared),
        days: a.daySet.size,
        sameTime: sameTimeOfDay(a.points, a.daySet.size),
    };
}

/**
 * The report's lines, noisiest first: most raised, then most messages, then
 * by name. An alert's line is named by its label as it last read - labels
 * carry an interface's description, which changes - and keyed by its key.
 */
export function alertsLines(rows: AlertIncident[], group: AlertsGroup): AlertsLine[] {
    const by = new Map<string, Acc>();
    for (const r of rows) {
        const k = group === 'alert' ? r.alert_key
            : group === 'device' ? (r.host?.trim() || NO_DEVICE)
                : r.kind;
        let a = by.get(k);
        if (a === undefined) { a = start(r); by.set(k, a); }
        add(a, r);
    }
    const lines = [...by].map(([k, a]) => line(group, group === 'alert' ? a.newest.label : k, a));
    return lines.sort((x, y) =>
        y.raised - x.raised
        || y.messages - x.messages
        || x.name.localeCompare(y.name)
        || (x.key ?? '').localeCompare(y.key ?? ''));
}

export interface AlertsTotals {
    alerts: number; devices: number;
    raised: number; sent: number; held: number; neither: number; open: number;
    messages: number; failed: number;
}

/** The period in one line: every incident once, whatever the grouping. */
export function alertsTotals(rows: AlertIncident[]): AlertsTotals {
    const keys = new Set<string>(), devices = new Set<string>();
    const t: AlertsTotals = { alerts: 0, devices: 0, raised: 0, sent: 0, held: 0, neither: 0, open: 0, messages: 0, failed: 0 };
    for (const r of rows) {
        keys.add(r.alert_key);
        if (r.host !== null && r.host.trim() !== '') devices.add(r.host.trim());
        t.raised += 1;
        if (r.told === true) t.sent += 1;
        else if (r.held === true) t.held += 1;
        if (r.open_s === null || r.open_s === undefined) t.open += 1;
        t.messages += num(r.messages);
        t.failed += num(r.failed);
    }
    t.alerts = keys.size;
    t.devices = devices.size;
    t.neither = t.raised - t.sent - t.held;
    return t;
}

/** The CSV, one line per alert, device or kind; durations in seconds. */
export function alertsCsv(lines: AlertsLine[], group: AlertsGroup): string {
    const head = group === 'alert' ? ['alert', 'device', 'kind', 'key'] : [group, 'alerts'];
    let out = csvRow([...head, 'raised', 'raise_sent', 'held_by_window', 'not_sent_other', 'still_open',
        'reached_crit', 'messages_sent', 'messages_failed', 'median_to_clear_s', 'longest_s', 'days_raised',
        'same_time_nights', 'same_time_at', 'same_time_recurring']);
    for (const l of lines) {
        const id = group === 'alert' ? [l.name, l.device ?? '', l.kind ?? '', l.key ?? ''] : [l.name, l.alerts];
        out += csvRow([...id, l.raised, l.sent, l.held, l.neither, l.open, l.crit, l.messages, l.failed,
            l.medianS === null ? '' : Math.round(l.medianS), l.longestS === null ? '' : Math.round(l.longestS), l.days,
            l.sameTime === null ? '' : l.sameTime.days, l.sameTime === null ? '' : l.sameTime.at,
            l.sameTime === null ? '' : l.sameTime.often ? 'yes' : 'no']);
    }
    return out;
}
