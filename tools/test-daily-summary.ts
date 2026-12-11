// The daily summary email (src/alerts/daily-summary.ts), offline.
//
//   node tools/test-daily-summary.ts
//
// When one is due - over both of a year's clock changes, in two zones, by a
// clock walked twenty seconds at a time as the service walks it; what it
// covers; what the setting refuses; and every part of what it says, from a
// day with nothing in it to a morning with 115 raises. Every name and
// address here is made up.

import {
    localClock, summaryDue, summaryPeriod, parseAt, atText, checkSummarySettings, summaryMessage, summarySubject,
    summaryCounts, summaryState, changeWords,
    SUMMARY_IN_FLIGHT_MS, SUMMARY_FIRST_MS, SUMMARY_MAX_MS, OPEN_MAX, RAISED_MAX, LIST_MAX, CERT_DAYS,
    type SummarySettings, type SummaryRecord, type SummaryFacts, type Period,
} from '../src/alerts/daily-summary.ts';
import { backoffS } from '../src/alerts/backoff.ts';
import { alertsTotals, type AlertIncident } from '../src/reports/alerts.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

console.log('the daily summary');

const CHI = 'America/Chicago';
const utc = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number => Date.UTC(y, mo - 1, d, h, mi, s);
/** 2026-11-23 07:00 in Chicago, which is six hours behind UTC that day. */
const MON7 = utc(2026, 11, 23, 13, 0);
const S: SummarySettings = { enabled: true, atMinute: 420, tz: CHI, emails: ['ops@example.test'] };
const R0: SummaryRecord = { sentTs: null, sentDay: null, tryTs: null, tryOk: null, tryDetail: null, tries: 0 };
const due = (s: SummarySettings, r: SummaryRecord, ms: number): string => summaryDue(s, r, ms).reason;

// --- the clock on the wall -----------------------------------------------------------
console.log('\nthe clock, read in a zone:');
eq('07:00 on a Monday in Chicago', localClock(MON7, CHI), { day: '2026-11-23', minute: 420 });
eq('the same moment in Kolkata, half an hour off the hour', localClock(MON7, 'Asia/Kolkata'), { day: '2026-11-23', minute: 18 * 60 + 30 });
eq('five past midnight is minute 5, not 1445', localClock(utc(2026, 11, 23, 6, 5), CHI), { day: '2026-11-23', minute: 5 });
eq('a minute before midnight belongs to the day before', localClock(utc(2026, 11, 23, 5, 59), CHI), { day: '2026-11-22', minute: 1439 });
eq('"07:05" is minute 425, and back', [parseAt('07:05'), atText(425), parseAt('23:59'), atText(0)], [425, '07:05', 1439, '00:00']);
eq('a time that is not one', [parseAt('7:00'), parseAt('24:00'), parseAt('07:60'), parseAt(700), parseAt('')], [null, null, null, null, null]);

// --- when one is due -----------------------------------------------------------------
console.log('\nwhen one is due:');
eq('off', due({ ...S, enabled: false }, R0, MON7), 'off');
eq('on with nobody on its list', due({ ...S, emails: [] }, R0, MON7), 'nobody');
eq('a minute before its time', due(S, R0, MON7 - 60_000), 'before-its-time');
eq('at its time, for that local day', summaryDue(S, R0, MON7), { due: true, reason: 'due', day: '2026-11-23', retryAtMs: null });
eq('turned on after its hour: due at the next look', due(S, R0, MON7 + 150 * 60_000), 'due');
const sentMon: SummaryRecord = { ...R0, sentTs: new Date(MON7 + 4000), sentDay: '2026-11-23', tryTs: new Date(MON7 + 1000), tryOk: true };
eq('sent for today: not again, a minute later', due(S, sentMon, MON7 + 60_000), 'sent-today');
eq('...nor at a minute to midnight', due(S, sentMon, utc(2026, 11, 24, 5, 59)), 'sent-today');
eq('...nor because its time was moved later the same day', due({ ...S, atMinute: 18 * 60 }, sentMon, utc(2026, 11, 24, 0, 30)), 'sent-today');
eq('after midnight, before its time', due(S, sentMon, utc(2026, 11, 24, 6, 0)), 'before-its-time');
eq('the next morning', due(S, sentMon, MON7 + 86_400_000), 'due');

const failed = (tries: number, agoMs: number, at = MON7 + 600_000): SummaryRecord =>
    ({ ...R0, tryTs: new Date(at - agoMs), tryOk: false, tryDetail: 'connect ECONNREFUSED', tries });
eq('one failed try waits a minute', summaryDue(S, failed(1, 30_000), MON7 + 600_000),
    { due: false, reason: 'waiting', day: '2026-11-23', retryAtMs: MON7 + 600_000 + 30_000 });
eq('...and is due when the minute is up', due(S, failed(1, 60_000), MON7 + 600_000), 'due');
eq('the wait is the alerts\' own curve', [1, 2, 3, 4, 5, 9].map((n) => backoffS(n)), [60, 120, 240, 480, 900, 900]);
eq('four failures wait eight minutes', [due(S, failed(4, 479_000, MON7 + 3600_000), MON7 + 3600_000), due(S, failed(4, 480_000, MON7 + 3600_000), MON7 + 3600_000)], ['waiting', 'due']);
eq('many failures wait fifteen and no more', [due(S, failed(30, 899_000, MON7 + 3600_000), MON7 + 3600_000), due(S, failed(30, 900_000, MON7 + 3600_000), MON7 + 3600_000)], ['waiting', 'due']);
eq('a try claimed ten seconds ago, with no outcome, is somebody sending',
    summaryDue(S, { ...R0, tryTs: new Date(MON7 - 10_000), tryOk: null }, MON7),
    { due: false, reason: 'in-flight', day: '2026-11-23', retryAtMs: MON7 - 10_000 + SUMMARY_IN_FLIGHT_MS });
eq('...and after three minutes it is taken for dead', due(S, { ...R0, tryTs: new Date(MON7 - SUMMARY_IN_FLIGHT_MS), tryOk: null }, MON7), 'due');
eq('a try "in the future" - a clock set back - holds nothing',
    [due(S, { ...R0, tryTs: new Date(MON7 + 50_000), tryOk: null }, MON7), due(S, failed(3, -50_000, MON7), MON7)], ['due', 'due']);
eq('a day that ended unsent is left to the next: nothing is tried at 03:00',
    due(S, { ...failed(6, 4 * 3600_000, utc(2026, 11, 24, 9, 0)), sentDay: '2026-11-22' }, utc(2026, 11, 24, 9, 0)), 'before-its-time');
eq('...and yesterday\'s failures do not hold this morning\'s', due(S, { ...failed(6, 7 * 3600_000, MON7 + 86_400_000), sentDay: '2026-11-22' }, MON7 + 86_400_000), 'due');
eq('the zone changed after it was sent: the day it was sent for still counts',
    due({ ...S, tz: 'Asia/Tokyo' }, sentMon, MON7 + 60_000), 'sent-today');
eq('...and the next is at its time in the new zone', due({ ...S, tz: 'Asia/Tokyo' }, sentMon, utc(2026, 11, 23, 22, 0)), 'due');

/** Walk the clock as the service does - a look every twenty seconds - sending whenever one is due. */
function walk(s: SummarySettings, fromMs: number, toMs: number, failUntilMs = 0): Array<{ day: string; at: string }> {
    let r: SummaryRecord = { ...R0 };
    const out: Array<{ day: string; at: string }> = [];
    for (let ms = fromMs; ms < toMs; ms += 20_000) {
        const d = summaryDue(s, r, ms);
        if (!d.due) continue;
        if (ms < failUntilMs) { r = { ...r, tryTs: new Date(ms), tryOk: false, tries: r.tries + 1 }; continue; }
        r = { sentTs: new Date(ms), sentDay: d.day, tryTs: new Date(ms), tryOk: true, tryDetail: null, tries: 0 };
        out.push({ day: d.day, at: new Date(ms).toISOString().slice(11, 19) });
    }
    return out;
}
console.log('\na clock walked twenty seconds at a time:');
eq('a week in Chicago across the autumn change (a 25-hour day): one a day, at 07:00 there',
    walk(S, utc(2026, 10, 30, 5, 0), utc(2026, 11, 4, 6, 0)),
    [{ day: '2026-10-30', at: '12:00:00' }, { day: '2026-10-31', at: '12:00:00' }, { day: '2026-11-01', at: '13:00:00' },
        { day: '2026-11-02', at: '13:00:00' }, { day: '2026-11-03', at: '13:00:00' }]);
eq('set to 01:30 on the night that hour comes twice: sent the first time, not the second',
    walk({ ...S, atMinute: 90 }, utc(2026, 10, 31, 5, 0), utc(2026, 11, 2, 6, 0)),
    [{ day: '2026-10-31', at: '06:30:00' }, { day: '2026-11-01', at: '06:30:00' }]);
eq('set to 02:30 on the night that hour does not happen: sent when the clock next reads past it',
    walk({ ...S, atMinute: 150 }, utc(2027, 3, 13, 6, 0), utc(2027, 3, 16, 5, 0)),
    [{ day: '2027-03-13', at: '08:30:00' }, { day: '2027-03-14', at: '08:00:00' }, { day: '2027-03-15', at: '07:30:00' }]);
eq('London across its spring change (a 23-hour day): one a day',
    walk({ ...S, tz: 'Europe/London' }, utc(2027, 3, 27, 0, 0), utc(2027, 3, 30, 0, 0)),
    [{ day: '2027-03-27', at: '07:00:00' }, { day: '2027-03-28', at: '06:00:00' }, { day: '2027-03-29', at: '06:00:00' }]);
eq('...and its autumn one',
    walk({ ...S, tz: 'Europe/London' }, utc(2026, 10, 24, 0, 0), utc(2026, 10, 27, 0, 0)),
    [{ day: '2026-10-24', at: '06:00:00' }, { day: '2026-10-25', at: '07:00:00' }, { day: '2026-10-26', at: '07:00:00' }]);
eq('a relay down from 07:00 to 09:10: one summary that day, at the first try after it is back',
    walk(S, utc(2026, 11, 23, 6, 0), utc(2026, 11, 25, 6, 0), utc(2026, 11, 23, 15, 10)).map((x) => x.day),
    ['2026-11-23', '2026-11-24']);
{
    // Tries while the relay is down: at 07:00, then after 1, 2, 4, 8 and then every 15 minutes.
    let r: SummaryRecord = { ...R0 };
    const tries: number[] = [];
    for (let ms = MON7; ms < MON7 + 3600_000; ms += 20_000) {
        if (!summaryDue(S, r, ms).due) continue;
        tries.push(Math.round((ms - MON7) / 60_000));
        r = { ...r, tryTs: new Date(ms), tryOk: false, tries: r.tries + 1 };
    }
    eq('its tries in the first hour, in minutes after 07:00', tries, [0, 1, 3, 7, 15, 30, 45]);
}
eq('a relay down all day: nothing after midnight, and the next morning\'s is due at its time',
    walk(S, utc(2026, 11, 23, 6, 0), utc(2026, 11, 25, 6, 0), utc(2026, 11, 24, 8, 0)), [{ day: '2026-11-24', at: '13:00:00' }]);

// --- what it covers ------------------------------------------------------------------
console.log('\nwhat it covers:');
const per = (sent: number | null, now: number, byHand = false): Period => summaryPeriod(sent === null ? null : new Date(sent), now, byHand);
eq('the first: the last 24 hours', per(null, MON7), { fromMs: MON7 - SUMMARY_FIRST_MS, toMs: MON7, kind: 'first', cut: false });
eq('from the moment the last was made', per(MON7 - 86_400_000 + 4000, MON7), { fromMs: MON7 - 86_400_000 + 4000, toMs: MON7, kind: 'daily', cut: false });
eq('a late one covers more', per(MON7 - 3 * 86_400_000, MON7).fromMs, MON7 - 3 * 86_400_000);
eq('never more than seven days, and it says it was cut', per(MON7 - 30 * 86_400_000, MON7), { fromMs: MON7 - SUMMARY_MAX_MS, toMs: MON7, kind: 'daily', cut: true });
eq('exactly seven days is not cut', per(MON7 - SUMMARY_MAX_MS, MON7).cut, false);
eq('one by hand: the last 24 hours, whatever the record says', per(MON7 - 3 * 3600_000, MON7, true), { fromMs: MON7 - SUMMARY_FIRST_MS, toMs: MON7, kind: 'by-hand', cut: false });
eq('a last one "sent" after now - a clock set back - is 24 hours', per(MON7 + 5000, MON7), { fromMs: MON7 - SUMMARY_FIRST_MS, toMs: MON7, kind: 'daily', cut: false });

// --- the setting ---------------------------------------------------------------------
console.log('\nthe setting, checked:');
const chk = (o: Record<string, unknown>): unknown => {
    const v = checkSummarySettings({ enabled: true, at: '07:00', tz: CHI, emails: 'ops@example.test', ...o });
    return v.ok ? v.settings : v.problems;
};
eq('as typed', chk({}), { enabled: true, atMinute: 420, tz: CHI, emails: ['ops@example.test'] });
eq('a list as typed: commas, spaces and new lines, each address once',
    chk({ emails: 'a@example.test, b@example.test\nA@example.test  c@example.test' }),
    { enabled: true, atMinute: 420, tz: CHI, emails: ['a@example.test', 'b@example.test', 'c@example.test'] });
eq('off with an empty list is a setting', chk({ enabled: false, emails: '' }), { enabled: false, atMinute: 420, tz: CHI, emails: [] });
eq('on with an empty list is refused', chk({ emails: ' ' }), ['the summary needs at least one address before it is turned on']);
eq('a time that is not one', chk({ at: '7am' }), ['its time is a time of day, as 07:00']);
eq('an offset is not a zone (it would be read backwards)', chk({ tz: '+05:00' }), ['its time zone is a name, such as America/Chicago']);
eq('nor a place that is not one', chk({ tz: 'Mars/Phobos' }), ['its time zone is a name, such as America/Chicago']);
eq('enabled is yes or no', chk({ enabled: 'yes' }), ['the summary is on or off: enabled must be true or false']);
eq('an address that is not one is named', chk({ emails: 'ops@example.test, nobody' }),
    ['"nobody" needs exactly one @ with a name before it and a domain after']);
eq('fifty-one addresses', (chk({ emails: Array.from({ length: 51 }, (_, i) => `a${i}@example.test`) }) as string[])[0],
    '51 addresses - a list holds at most 50');
eq('everything wrong at once is all said', (chk({ enabled: 1, at: '', tz: '', emails: 'x' }) as string[]).length, 4);

// --- what it says --------------------------------------------------------------------
const inc = (o: Partial<AlertIncident>): AlertIncident => ({
    id: '1', alert_key: 'k', kind: 'cpu', host: 'app-7', label: 'app-7 CPU', severity: 'warn',
    day: '2026-11-22', minute: 600, open_s: 300, told: true, held: false, messages: 2, failed: 0, ...o,
});
const facts = (o: Partial<SummaryFacts> = {}): SummaryFacts => ({
    host: 'monitor', tz: CHI, nowMs: MON7,
    period: { fromMs: MON7 - 86_400_000, toMs: MON7, kind: 'daily', cut: false },
    open: [], openTotal: 0, openCrit: 0, devices: 41, down: [], downTotal: 0, transientDown: 0,
    problems: [], incidents: [], incidentsCut: false, clearedFromBefore: 0, deliveries: [],
    restarts: [], restartsTotal: 0, changes: [], changesTotal: 0,
    certs: [{ name: 'Microsoft', days: 55.2 }, { name: 'Bank', days: 103.4 }], ...o,
});
const body = (o: Partial<SummaryFacts> = {}): string[] => summaryMessage(facts(o)).body.split('\n');
const has = (lines: string[], want: string): boolean => lines.includes(want);

console.log('\na day with nothing in it:');
eq('the whole message', summaryMessage(facts()).body, [
    'RSCanvas daily summary - monitor',
    'Mon 23 Nov 2026 07:00 CST. Covers 24 hours, since Sun 22 Nov 07:00.',
    '',
    'NOW',
    '  Open alerts: none.',
    '  Not answering: none of 41 devices.',
    '  RSCanvas itself: no problems.',
    '',
    'SINCE THE LAST SUMMARY',
    '  Raised: nothing.',
    '  Messages: none sent.',
    '',
    'AHEAD',
    '  Certificates: none within 30 days. The nearest is Microsoft, in 55 days.',
    '',
    '-- RSCanvas',
].join('\n'));
eq('its subject', summarySubject(facts()), '[RSCanvas] daily summary: nothing open, nothing raised');
eq('no https check: no part about what is ahead', body({ certs: [] }).includes('AHEAD'), false);

console.log('\nan ordinary day:');
{
    const rows = [
        inc({ id: '1', alert_key: 'a', label: 'nas-9 (10.0.0.2) device', host: 'nas-9', kind: 'device-down', severity: 'crit', told: false, held: true, messages: 0 }),
        inc({ id: '2', alert_key: 'b', label: 'nas-9 CPU (2 cores)', host: 'nas-9', told: false, held: true, messages: 0 }),
        inc({ id: '3', alert_key: 'c', label: 'core sfp1 (uplink) link flapping', host: 'core', severity: 'crit' }),
        inc({ id: '4', alert_key: 'c', label: 'core sfp1 (uplink) link flapping', host: 'core', severity: 'crit', minute: 700 }),
        inc({ id: '5', alert_key: 'd', label: 'edge-2 log rate', host: 'edge-2', open_s: null }),
    ];
    const f = facts({
        incidents: rows,
        open: [{ severity: 'warn', label: 'edge-2 log rate', raisedMs: MON7 - 20 * 60_000, acked: true }], openTotal: 1, openCrit: 0,
        deliveries: [{ channel: 'email', sent: 6, failed: 0 }],
        restarts: [{ name: 'ap-4', tsMs: MON7 - 2 * 3600_000, planned: true }], restartsTotal: 1,
        changes: [{ name: 'core', fields: ['OS', 'boot firmware'], ports: 2 }], changesTotal: 1,
        clearedFromBefore: 1,
    });
    const L = summaryMessage(f).body.split('\n');
    eq('what the counts are', summaryCounts(f), { raised: 5, alerts: 4, devices: 3, open: 1, cleared: 4, crit: 3, told: 3, held: 2, neither: 0 });
    eq('...which are the alerts report\'s own', [summaryCounts(f).told, summaryCounts(f).held, summaryCounts(f).neither],
        [alertsTotals(rows).sent, alertsTotals(rows).held, alertsTotals(rows).neither]);
    eq('the open alert, since when, and that it is acknowledged', [has(L, '  Open alerts: 1.'), has(L, '    warn  edge-2 log rate - since Mon 23 Nov 06:40, acknowledged')], [true, true]);
    eq('the raise line', has(L, '  Raised: 5 times, on 4 alerts across 3 devices. 4 have cleared; 1 is still open. 3 were critical.'), true);
    eq('the alert that raised most leads, with its count', L[L.indexOf('  Raised: 5 times, on 4 alerts across 3 devices. 4 have cleared; 1 is still open. 3 were critical.') + 1],
        '     2x  core sfp1 (uplink) link flapping');
    eq('one still open says so', has(L, '     1x  edge-2 log rate - still open'), true);
    eq('told, held, neither', has(L, '  Told by a message: 3. Held by a maintenance window: 2. Neither: 0.'), true);
    eq('which ones a window held', has(L, '  A window held: nas-9 (10.0.0.2) device; nas-9 CPU (2 cores).'), true);
    eq('nothing is said of "neither" when there is none', L.some((l) => l.startsWith('  Neither:')), false);
    eq('cleared from before the period', has(L, '  Cleared from before: 1 alert raised earlier.'), true);
    eq('messages by channel', has(L, '  Messages: email 6 delivered.'), true);
    eq('a planned restart is marked', [has(L, '  Restarted: 1 time.'), has(L, '    ap-4 - Mon 23 Nov 05:00, planned')], [true, true]);
    eq('what changed, and how many of its ports', [has(L, '  Changed: 1 device.'), has(L, '    core - OS, boot firmware, 2 port changes')], [true, true]);
    eq('its subject', summarySubject(f), '[RSCanvas] daily summary: 1 open, 5 raised');
    eq('one raise, one alert, one device', body({ incidents: [inc({})] })[9], '  Raised: 1 time, on 1 alert across 1 device. It has cleared.');
    eq('an alert that was told is not counted as held, whatever a window on record says',
        summaryCounts(facts({ incidents: [inc({ told: true, held: true })] })), { raised: 1, alerts: 1, devices: 1, open: 0, cleared: 1, crit: 0, told: 1, held: 0, neither: 0 });
    // A planted "names every held row" passed without this: the count was held to the rule and the names were not.
    eq('...nor named among those a window held',
        body({ incidents: [inc({ id: '1', alert_key: 'a', label: 'a told', told: true, held: true }), inc({ id: '2', alert_key: 'b', label: 'b held', told: false, held: true })] })
            .find((l) => l.startsWith('  A window held:')), '  A window held: b held.');
}

console.log('\na morning with 115 raises:');
{
    const rows: AlertIncident[] = [];
    for (let i = 0; i < 115; i++) {
        const k = i % 54;
        rows.push(inc({
            id: String(i), alert_key: `k${k}`, host: `dev${k % 37}`, label: `dev${k % 37} thing ${String(k).padStart(2, '0')}`,
            kind: 'device-down', severity: i < 6 ? 'warn' : 'crit', told: i < 38, held: i >= 38 && i < 41,
            messages: i < 38 ? 2 : 0, failed: i >= 41 ? 3 : 0, minute: 590 + (i % 60),
        }));
    }
    const f = facts({ incidents: rows, deliveries: [{ channel: 'email', sent: 148, failed: 207 }] });
    const L = summaryMessage(f).body.split('\n');
    eq('the raise line', has(L, '  Raised: 115 times, on 54 alerts across 37 devices. All have cleared. 109 were critical.'), true);
    eq(`${RAISED_MAX} alerts are listed, the ones that raised three times first, and the rest are a count`,
        [L.filter((l) => /^ {4,5}\dx {2}/.test(l)).length, L.filter((l) => l.startsWith('     3x  ')).length, has(L, '    and 46 more alerts.')], [RAISED_MAX, 7, true]);
    eq('told, held, neither add up to the raises', has(L, '  Told by a message: 38. Held by a maintenance window: 3. Neither: 74.'), true);
    eq('what "neither" means is said when there is some',
        has(L, '  Neither: the raise was not delivered - a channel failed, a policy or a group alert held it, or nobody was listed.'), true);
    eq('failed messages are shouted', has(L, '  Messages: email 148 delivered, 207 FAILED.'), true);
    eq('the whole message is under fifty lines', L.length < 50, true);
    eq('its subject', summarySubject(f), '[RSCanvas] daily summary: nothing open, 115 raised');
    const cut = facts({ incidents: rows.slice(0, 20), incidentsCut: true });
    eq('more raises than one summary counts: it says "more than"',
        [summaryMessage(cut).body.includes('  Raised: more than 20 times, on 20 alerts'), summarySubject(cut).includes('20+ raised')], [true, true]);
}

console.log('\nevery list at its limit:');
{
    const open = Array.from({ length: 20 }, (_, i) => ({ severity: i < 3 ? 'crit' : 'warn', label: `sw-${i} port ${i} ${'x'.repeat(140)}`, raisedMs: MON7 - i * 3600_000, acked: false }));
    const f = facts({
        open, openTotal: 2000, openCrit: 3,
        down: Array.from({ length: 9 }, (_, i) => ({ name: `dev-${i}`, sinceMs: i === 0 ? null : MON7 - i * 60_000, muted: i === 1 })), downTotal: 60, transientDown: 2,
        problems: Array.from({ length: 7 }, (_, i) => `problem ${i} ${'y'.repeat(400)}`),
        incidents: Array.from({ length: 300 }, (_, i) => inc({ id: String(i), alert_key: `k${i}`, host: `h${i}`, label: `h${i} thing`, told: i % 3 === 0, held: i % 3 === 1 })),
        clearedFromBefore: 4,
        deliveries: [{ channel: 'email', sent: 10, failed: 2 }, { channel: 'ntfy', sent: 9, failed: 0 }, { channel: 'syslog', sent: 0, failed: 0 }],
        restarts: Array.from({ length: 9 }, (_, i) => ({ name: `dev-${i}`, tsMs: MON7 - i * 60_000, planned: false })), restartsTotal: 40,
        changes: Array.from({ length: 9 }, (_, i) => ({ name: `dev-${i}`, fields: ['OS'], ports: 0 })), changesTotal: 13,
        certs: Array.from({ length: 12 }, (_, i) => ({ name: `site-${i}`, days: i * 2 - 3 })),
    });
    const L = summaryMessage(f).body.split('\n');
    eq('at most 72 lines, whatever the facts', [L.length <= 72, L.length], [true, L.length]);
    eq(`${OPEN_MAX} open alerts and a count of the rest`, [L.filter((l) => /^ {4}(crit|warn) {2}/.test(l)).length, has(L, '    and 1992 more.')], [OPEN_MAX, true]);
    eq('a long label is cut, and says so with three dots', L.find((l) => l.startsWith('    crit  sw-0'))?.length, '    crit  '.length + 100 + ' - since Mon 23 Nov 07:00'.length);
    eq(`${LIST_MAX} devices not answering and a count of the rest`, [has(L, '  Not answering: 60 of 41 devices.'), has(L, '    dev-0'), has(L, '    dev-1 - since Mon 23 Nov 06:59, its alerts muted'), has(L, '    and 55 more.')], [true, true, true, true]);
    eq('transient devices are counted, not listed', has(L, '  2 transient devices are off.'), true);
    eq(`${LIST_MAX} problems and a count; a long one is cut`, [has(L, '  RSCanvas itself: 7 problems.'), L.filter((l) => l.startsWith('    - problem')).length, L.find((l) => l.startsWith('    - problem 0'))?.length, L[L.findIndex((l) => l.startsWith('    - problem 4')) + 1]],
        [true, LIST_MAX, '    - '.length + 240, '    and 2 more.']);
    eq('a channel that sent nothing is not named', has(L, '  Messages: email 10 delivered, 2 FAILED; ntfy 9 delivered.'), true);
    eq('restarts and changes are cut the same way', [has(L, '  Restarted: 40 times.'), has(L, '  Changed: 13 devices.'), L.filter((l) => l === '    and 35 more.').length, L.filter((l) => l === '    and 8 more.').length], [true, true, 1, 1]);
    eq(`certificates inside ${CERT_DAYS} days are listed, the nearest first, an expired one in capitals`,
        [has(L, '  Certificates within 30 days: 12.'), has(L, '    site-0 - EXPIRED 3 days ago'), has(L, '    site-1 - EXPIRED 1 day ago'), has(L, '    site-2 - 1 day'), has(L, '    and 7 more.')], [true, true, true, true, true]);
    eq('no line runs on: none longer than 260 characters', Math.max(...L.map((l) => l.length)) <= 260, true);
    eq('no tab, no carriage return, no space at a line\'s end', L.some((l) => /[\t\r]| $/.test(l)), false);
    eq('its subject', summarySubject(f), '[RSCanvas] daily summary: 2000 open (3 critical), 300 raised, 60 not answering, RSCanvas has 7 problems');
}

console.log('\nthe parts, one at a time:');
eq('a label with a line break or a control character in it stays one line',
    body({ open: [{ severity: 'crit', label: 'sw-1 port 3\r\n(up\x07link)\tx', raisedMs: null, acked: false }], openTotal: 1, openCrit: 1 }).slice(4, 6),
    ['  Open alerts: 1, 1 of them critical.', '    crit  sw-1 port 3 (up link) x']);
eq('one transient device', body({ transientDown: 1 })[6], '  1 transient device is off.');
eq('the fields a device changed are said in one order, whatever order they were read in',
    changeWords(['serial', 'firmware', 'os', 'colour'], { os: 'OS', hardware: 'hardware', firmware: 'boot firmware', serial: 'serial number' }),
    ['OS', 'boot firmware', 'serial number', 'colour']);
eq('health that could not be read is said, in the body and the subject',
    [body({ problems: null })[6], summarySubject(facts({ problems: null }))],
    ['  RSCanvas itself: its health could not be read.', '[RSCanvas] daily summary: nothing open, nothing raised, its own health unread']);
eq('one problem', [body({ problems: ['retention is not dropping anything'] }).slice(6, 8), summarySubject(facts({ problems: ['x'] }))],
    [['  RSCanvas itself: 1 problem.', '    - retention is not dropping anything'], '[RSCanvas] daily summary: nothing open, nothing raised, RSCanvas has 1 problem']);
eq('a certificate with less than a day, and one at the edge of the thirty',
    body({ certs: [{ name: 'a', days: 0.4 }, { name: 'b', days: 29.99 }, { name: 'c', days: 30 }] }).slice(-5, -2),
    ['  Certificates within 30 days: 2.', '    a - less than a day', '    b - 29 days']);
eq('the first one says it is the first', body({ period: { fromMs: MON7 - 86_400_000, toMs: MON7, kind: 'first', cut: false } }).filter((_, i) => i === 1 || i === 8),
    ['Mon 23 Nov 2026 07:00 CST. Covers the last 24 hours: this is the first summary.', 'THE LAST 24 HOURS']);
eq('one sent by hand says so, in the body and the subject',
    [body({ period: { fromMs: MON7 - 86_400_000, toMs: MON7, kind: 'by-hand', cut: false } })[1],
        summarySubject(facts({ period: { fromMs: MON7 - 86_400_000, toMs: MON7, kind: 'by-hand', cut: false } }))],
    ['Mon 23 Nov 2026 07:00 CST. Covers the last 24 hours. Sent by hand; the daily one is not affected.',
        '[RSCanvas] daily summary: nothing open, nothing raised (sent by hand)']);
eq('a late one says how much it covers, and that none came in between',
    body({ period: { fromMs: MON7 - 2 * 86_400_000, toMs: MON7, kind: 'daily', cut: false } })[1],
    'Mon 23 Nov 2026 07:00 CST. Covers 48 hours, since Sat 21 Nov 07:00. No summary was delivered in between.');
eq('a short one - the setting moved, or one sent soon after another - is said in minutes, not as an hour',
    [body({ period: { fromMs: MON7 - 25 * 60_000, toMs: MON7, kind: 'daily', cut: false } })[1],
        body({ period: { fromMs: MON7 - 90 * 60_000, toMs: MON7, kind: 'daily', cut: false } })[1]],
    ['Mon 23 Nov 2026 07:00 CST. Covers 25 minutes, since Mon 23 Nov 06:35.', 'Mon 23 Nov 2026 07:00 CST. Covers 2 hours, since Mon 23 Nov 05:30.']);
eq('one cut to seven days says so', body({ period: { fromMs: MON7 - SUMMARY_MAX_MS, toMs: MON7, kind: 'daily', cut: true } }).filter((_, i) => i === 1 || i === 8),
    ['Mon 23 Nov 2026 07:00 CST. Covers the last 7 days only: the summary before it is older than that.', 'THE LAST 7 DAYS']);
eq('a zone with no short name is said by its offset', body({ tz: 'Asia/Kolkata' })[1], 'Mon 23 Nov 2026 18:30 GMT+5:30. Covers 24 hours, since Sun 22 Nov 18:30.');
eq('the machine\'s own name cannot break the first line', body({ host: 'mon\r\nSubject: x' })[0], 'RSCanvas daily summary - mon Subject: x');

// --- the record, in a line ---------------------------------------------------------------
console.log('\nwhat the page says of it:');
eq('off, never sent', summaryState({ ...S, enabled: false }, R0, MON7, true), 'off - none sent yet');
eq('on, before its time', summaryState(S, R0, MON7 - 3600_000, true), 'on - none sent yet; the next at 07:00 today');
eq('on, sent today', summaryState(S, sentMon, MON7 + 3600_000, true), 'on - last sent Mon 23 Nov 07:00; the next at 07:00 tomorrow');
eq('on, with no relay', summaryState(S, R0, MON7, false), 'on, but there is no mail relay to send it by (ALERT_SMTP_HOST and ALERT_SMTP_FROM)');
eq('on, a try failed and the next is waiting', summaryState(S, failed(2, 30_000, MON7 + 600_000), MON7 + 600_000, true),
    'on - none sent yet; the last try, Mon 23 Nov 07:09, failed (connect ECONNREFUSED); trying again at 07:11');
eq('on and due', summaryState(S, R0, MON7 + 5000, true), 'on - none sent yet; one is due and goes within the minute');
eq('on, with nobody listed', summaryState({ ...S, emails: [] }, R0, MON7, true), 'on, with nobody on its list');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
