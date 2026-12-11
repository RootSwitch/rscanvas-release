// The alerts report's arithmetic (src/reports/alerts.ts), offline, and the
// one text of the maintenance predicate its "held" column reads.
//
//   node tools/test-alerts-report.ts
//
// What a reader trusts the page for: every raised alert is exactly one of
// sent, held or neither, and one that was sent is never called held; lines
// add, nothing is averaged; the same time of day is nights, not raises, and
// a night that runs over midnight is one; and the CSV carries the same
// figures. What the notify path trusts this file for: the live gate, the
// clear settlement and the report ask ONE predicate, of three moments.

import fs from 'node:fs';
import {
    alertsCsv, alertsLines, alertsTotals, parseAlertsGroup, sameTimeOfDay, NO_DEVICE,
    SAME_TIME_MIN_DAYS, SAME_TIME_OFTEN_DAYS, SAME_TIME_SPAN_MIN, type AlertIncident,
} from '../src/reports/alerts.ts';
import { alertInMaintenanceAt } from '../src/store/ops.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

let nextId = 100;
const inc = (over: Partial<AlertIncident>): AlertIncident => ({
    id: String(nextId++), alert_key: 'device:fw', kind: 'device-down', host: 'fw', label: 'fw (192.0.2.1) device',
    severity: 'crit', day: '2026-03-02', minute: 180, open_s: 120, told: true, held: false, messages: 2, failed: 0,
    ...over,
});
const at = (h: number, m: number): number => h * 60 + m;

console.log('alerts report arithmetic');

console.log('\nthe grouping asked for:');
eq('nothing, or "alert", is every alert', [parseAlertsGroup(null), parseAlertsGroup(''), parseAlertsGroup('alert')], ['alert', 'alert', 'alert']);
eq('device and kind are themselves', [parseAlertsGroup('device'), parseAlertsGroup('kind')], ['device', 'kind']);
eq('anything else is refused', [parseAlertsGroup('location'), parseAlertsGroup('Alert'), parseAlertsGroup('key')], [null, null, null]);

console.log('\none alert, every raise exactly one of sent, held or neither:');
{
    const rows = [
        inc({ day: '2026-03-01', told: true, messages: 2 }),
        inc({ day: '2026-03-02', told: false, held: true, messages: 0 }),
        inc({ day: '2026-03-03', told: false, held: false, messages: 1, failed: 1 }),
        inc({ day: '2026-03-04', told: false, held: false, open_s: null, messages: 0 }),
    ];
    const [l] = alertsLines(rows, 'alert');
    eq('four raised: one sent, one held, two neither', [l?.raised, l?.sent, l?.held, l?.neither], [4, 1, 1, 2]);
    eq('the three always add up to what raised', l && l.sent + l.held + l.neither === l.raised, true);
    eq('one is still open, and is not in the time to clear', [l?.open, l?.medianS, l?.longestS], [1, 120, 120]);
    eq('messages delivered and attempts failed are each summed', [l?.messages, l?.failed], [3, 1]);
    eq('it raised on four days', l?.days, 4);
    eq('an alert\'s line carries its key, device and kind, and is one alert', [l?.key, l?.device, l?.kind, l?.alerts], ['device:fw', 'fw', 'device-down', 1]);
}
{
    const [l] = alertsLines([inc({ told: true, held: true })], 'alert');
    eq('an alert that was SENT is not held, whatever window is on record today', [l?.sent, l?.held, l?.neither], [1, 0, 0]);
    const t = alertsTotals([inc({ told: true, held: true })]);
    eq('...in the totals too', [t.sent, t.held, t.neither], [1, 0, 0]);
}
{
    const [l] = alertsLines([inc({ messages: '2', failed: '1' }), inc({ messages: '3', failed: '0' })], 'alert');
    eq('counts handed over as text are read as numbers - 5 messages, not "23"', [l?.messages, l?.failed], [5, 1]);
}
{
    const [l] = alertsLines([inc({ severity: 'crit' }), inc({ severity: 'warn' }), inc({ severity: 'crit' })], 'alert');
    eq('how many reached critical', l?.crit, 2);
}

console.log('\nthe time to clear:');
{
    const of = (...secs: Array<number | null>): [number | null, number | null] => {
        const [l] = alertsLines(secs.map((s) => inc({ open_s: s })), 'alert');
        return [l?.medianS ?? null, l?.longestS ?? null];
    };
    eq('an odd count: the middle one, and the longest', of(60, 600, 90), [90, 600]);
    eq('an even count: halfway between the middle two', of(60, 600, 90, 120), [105, 600]);
    eq('none cleared: no time, not zero', of(null, null), [null, null]);
    eq('one long outage does not move the usual time', of(60, 61, 62, 86_400), [61.5, 86_400]);
    eq('a clear recorded before its raise counts as no time, not a negative one', of(-5), [0, 0]);
}

console.log('\nthe line is named by the alert as it LAST read:');
{
    const rows = [
        inc({ id: '7', day: '2026-03-05', minute: 10, label: 'sw1 ether1 (new uplink) link down' }),
        inc({ id: '3', day: '2026-03-01', minute: 900, label: 'sw1 ether1 (old name) link down' }),
        inc({ id: '9', day: '2026-03-05', minute: 5, label: 'sw1 ether1 (in between) link down' }),
    ];
    const [a] = alertsLines(rows, 'alert');
    const [b] = alertsLines([...rows].reverse(), 'alert');
    eq('the newest raise names it and is the one opened, in whatever order the rows came',
        [a?.name, a?.lastId, b?.name, b?.lastId],
        ['sw1 ether1 (new uplink) link down', '7', 'sw1 ether1 (new uplink) link down', '7']);
    const [c] = alertsLines([inc({ id: '99', day: '2026-03-05', minute: 10, label: 'older row' }),
        inc({ id: '100', day: '2026-03-05', minute: 10, label: 'newer row' })], 'alert');
    eq('two raises in one minute: the later row, and 100 is later than 99', [c?.name, c?.lastId], ['newer row', '100']);
}

console.log('\nby device and by kind, lines add:');
{
    const rows = [
        inc({ alert_key: 'device:dc', host: 'dc', kind: 'device-down', told: false, held: true, messages: 0, open_s: 100 }),
        inc({ alert_key: 'device:dc', host: 'dc', kind: 'device-down', told: false, held: true, messages: 0, open_s: 200 }),
        inc({ alert_key: 'metric:AAAA', host: 'dc', kind: 'cpu', label: 'dc CPU', told: true, messages: 2, open_s: 3000 }),
        inc({ alert_key: 'device:fw', host: 'fw', kind: 'device-down', told: true, messages: 2, open_s: 50 }),
        inc({ alert_key: 'watchdog:collector', host: null, kind: 'watchdog', label: 'collector stalled', told: true, messages: 1 }),
        inc({ alert_key: 'group:location:Closet', host: '  ', kind: 'group-down', label: 'Closet', told: true, messages: 2 }),
    ];
    const byDev = alertsLines(rows, 'device');
    const dc = byDev.find((l) => l.name === 'dc');
    eq('a device\'s line: its alerts counted, their raises added', dc && [dc.alerts, dc.raised, dc.sent, dc.held, dc.messages], [2, 3, 1, 2, 2]);
    eq('its time to clear is over all its incidents - 200 of 100, 200, 3000 - not a mean of its alerts\' medians (1,575)',
        dc && [dc.medianS, dc.longestS], [200, 3000]);
    eq('a group line names no one alert to open', dc && [dc.key, dc.device, dc.kind, dc.lastId], [null, null, null, null]);
    const none = byDev.find((l) => l.name === NO_DEVICE);
    eq('alerts with no device, or a blank one, are a line of their own - said, not dropped', none && [none.alerts, none.raised], [2, 2]);
    eq('every incident is on exactly one line', byDev.reduce((n, l) => n + l.raised, 0), rows.length);
    const byKind = alertsLines(rows, 'kind');
    const dd = byKind.find((l) => l.name === 'device-down');
    eq('a kind\'s line: two alerts, three raises, two of them held', dd && [dd.alerts, dd.raised, dd.held, dd.sent], [2, 3, 2, 1]);
    eq('the kinds', byKind.map((l) => l.name).sort(), ['cpu', 'device-down', 'group-down', 'watchdog']);
    const t = alertsTotals(rows);
    eq('the totals count each incident once: 6 raised, 5 alerts, 2 devices, 4 sent, 2 held, 7 messages',
        [t.raised, t.alerts, t.devices, t.sent, t.held, t.neither, t.messages], [6, 5, 2, 4, 2, 0, 7]);
    eq('no rows, no lines, and totals of nothing', [alertsLines([], 'alert'), alertsTotals([]).raised, alertsTotals([]).alerts], [[], 0, 0]);
}

console.log('\nnoisiest first:');
{
    const rows = [
        inc({ alert_key: 'k:quiet', label: 'quiet', messages: 9 }),
        ...[1, 2, 3].map(() => inc({ alert_key: 'k:loud', label: 'loud', messages: 0 })),
        ...[1, 2].map(() => inc({ alert_key: 'k:b', label: 'b', messages: 1 })),
        ...[1, 2].map(() => inc({ alert_key: 'k:a', label: 'a', messages: 1 })),
        ...[1, 2].map(() => inc({ alert_key: 'k:c', label: 'c', messages: 5 })),
    ];
    eq('most raised, then most messages, then by name', alertsLines(rows, 'alert').map((l) => l.name), ['loud', 'c', 'a', 'b', 'quiet']);
    const same = alertsLines([inc({ alert_key: 'k:2', label: 'same' }), inc({ alert_key: 'k:1', label: 'same' })], 'alert');
    eq('two alerts that read alike stay in one order, by key', same.map((l) => l.key), ['k:1', 'k:2']);
}

console.log('\nthe same time of day:');
{
    const nights = (n: number, minute: number, from = 1): Array<{ day: string; minute: number }> =>
        Array.from({ length: n }, (_, i) => ({ day: `2026-03-${String(from + i).padStart(2, '0')}`, minute }));
    eq('the constants the page\'s words rest on: 40 minutes, shown from 3 nights, marked from 5',
        [SAME_TIME_SPAN_MIN, SAME_TIME_MIN_DAYS, SAME_TIME_OFTEN_DAYS], [40, 3, 5]);
    eq('two nights is not a habit', sameTimeOfDay(nights(2, at(3, 0)), 2), null);
    eq('three nights at 03:01 is "near 03:00 on 3 nights", not yet marked',
        sameTimeOfDay(nights(3, at(3, 1)), 3), { days: 3, at: '03:00', often: false });
    eq('five of five nights is marked', sameTimeOfDay(nights(5, at(3, 1)), 5), { days: 5, at: '03:00', often: true });
    eq('NIGHTS, not raises: three raises in one night are one',
        sameTimeOfDay([...nights(1, at(3, 0)), ...nights(1, at(3, 5)), ...nights(1, at(3, 10)), ...nights(1, at(3, 2), 2)], 2), null);
    eq('39 minutes apart is the same stretch; 40 is not',
        [sameTimeOfDay([{ day: '2026-03-01', minute: 100 }, { day: '2026-03-02', minute: 139 }, { day: '2026-03-03', minute: 120 }], 3)?.days,
            sameTimeOfDay([{ day: '2026-03-01', minute: 100 }, { day: '2026-03-02', minute: 140 }, { day: '2026-03-03', minute: 180 }], 3)],
        [3, null]);
    eq('...even with a raise between them: 01:40, 02:00 and 02:20 on three nights are two and two, never three',
        sameTimeOfDay([{ day: '2026-03-01', minute: 100 }, { day: '2026-03-02', minute: 140 }, { day: '2026-03-03', minute: 120 }], 3), null);
    eq('the middle of the raises, to five minutes: 05:00, 05:01, 05:30 read as 05:00',
        sameTimeOfDay([{ day: '2026-03-01', minute: at(5, 0) }, { day: '2026-03-02', minute: at(5, 1) }, { day: '2026-03-03', minute: at(5, 30) }], 3)?.at, '05:00');
    eq('...and 05:17, 05:18, 05:19 as 05:20', sameTimeOfDay([{ day: '2026-03-01', minute: at(5, 17) }, { day: '2026-03-02', minute: at(5, 18) }, { day: '2026-03-03', minute: at(5, 19) }], 3)?.at, '05:20');
    // Over midnight: 23:50 on the 1st and 00:05 on the 2nd are ONE night.
    const over = [
        { day: '2026-03-01', minute: at(23, 50) }, { day: '2026-03-02', minute: at(0, 5) },
        { day: '2026-03-02', minute: at(23, 55) }, { day: '2026-03-04', minute: at(0, 10) },
    ];
    eq('a stretch over midnight counts the small hours with the night before: 4 raises on 3 calendar days are 3 nights (1st, 2nd, 3rd)',
        sameTimeOfDay(over, 3), { days: 3, at: '00:00', often: false });
    eq('...and one night\'s 23:50 and 00:05 alone are one night, not two days',
        sameTimeOfDay([{ day: '2026-03-01', minute: at(23, 50) }, { day: '2026-03-02', minute: at(0, 5) }, { day: '2026-03-02', minute: at(0, 6) }], 2), null);
    eq('two nights, each with a raise either side of midnight, are two nights - not three days',
        sameTimeOfDay([{ day: '2026-03-01', minute: at(23, 50) }, { day: '2026-03-02', minute: at(0, 5) },
            { day: '2026-03-02', minute: at(23, 50) }, { day: '2026-03-03', minute: at(0, 5) }], 3), null);
    eq('the time shown wraps the clock: 23:55 and 00:05 read as 00:00, not 24:00',
        sameTimeOfDay([{ day: '2026-03-01', minute: at(23, 58) }, { day: '2026-03-02', minute: at(23, 59) }, { day: '2026-03-04', minute: at(0, 1) }, { day: '2026-03-05', minute: at(0, 2) }], 4)?.at, '00:00');
    // A noisy alert that covers the clock is not a schedule.
    const noisy = Array.from({ length: 30 }, (_, i) => ({ day: `2026-03-${String(1 + i).padStart(2, '0')}`, minute: (i * 173) % 1440 }));
    eq('thirty raises spread round the clock on thirty days keep no time', sameTimeOfDay(noisy, 30), null);
    const mixed = [...nights(5, at(2, 0)), ...Array.from({ length: 7 }, (_, i) => ({ day: `2026-03-${String(10 + i).padStart(2, '0')}`, minute: at(9 + i, 13 * i) }))];
    eq('five nights near 02:00 among twelve days it raised on are shown but not marked - under half',
        sameTimeOfDay(mixed, 12), { days: 5, at: '02:00', often: false });
    eq('...and among ten, marked', sameTimeOfDay(mixed, 10)?.often, true);
    eq('the stretch with the most nights wins, wherever it is in the day',
        sameTimeOfDay([...nights(3, at(1, 0)), ...nights(4, at(22, 0), 10)], 7), { days: 4, at: '22:00', often: false });
    eq('a tie goes to the earlier time', sameTimeOfDay([...nights(3, at(14, 0)), ...nights(3, at(4, 0), 10)], 6)?.at, '04:00');
    eq('a day or a minute that cannot be read is left out, not guessed',
        sameTimeOfDay([{ day: 'yesterday', minute: 5 }, { day: '2026-03-01', minute: -1 }, { day: '2026-03-02', minute: 1440 }, { day: '2026-03-03', minute: Number.NaN }, ...nights(2, 5, 4)], 2), null);
    eq('months and years are crossed by date, not by text: 02-28, 03-01, 03-02 at 23:50 / 00:05 / 23:50',
        sameTimeOfDay([{ day: '2026-02-28', minute: at(23, 50) }, { day: '2026-03-01', minute: at(0, 5) }, { day: '2026-03-01', minute: at(23, 50) }, { day: '2026-03-02', minute: at(23, 50) }], 3)?.days, 3);
    // On a line.
    const rows = [1, 2, 3, 4, 5, 6].map((d) => inc({ day: `2026-03-0${d}`, minute: at(3, 0) + d, told: false, held: true, messages: 0 }));
    const [l] = alertsLines(rows, 'alert');
    eq('on its line: six nights near 03:05, marked, all six held', [l?.sameTime, l?.held, l?.days], [{ days: 6, at: '03:05', often: true }, 6, 6]);
    const [d] = alertsLines([...rows, ...[1, 2, 3, 4, 5, 6].map((x) => inc({ alert_key: 'metric:C', kind: 'cpu', day: `2026-03-0${x}`, minute: at(3, 3) }))], 'device');
    eq('a device\'s line reads its alerts together: two alerts, twelve raises, still six nights', [d?.raised, d?.sameTime?.days, d?.days], [12, 6, 6]);
}

console.log('\nthe CSV:');
{
    const rows = [
        inc({ label: '=cmd|\' /C calc\'!A0', day: '2026-03-01', minute: at(3, 0), open_s: 90.6, told: false, held: true, messages: 0 }),
        inc({ label: '=cmd|\' /C calc\'!A0', day: '2026-03-02', minute: at(3, 1), open_s: 30.2, told: true, messages: 2, failed: 1 }),
        inc({ label: '=cmd|\' /C calc\'!A0', day: '2026-03-03', minute: at(3, 2), open_s: null, told: false, held: false, messages: 0 }),
        inc({ label: '=cmd|\' /C calc\'!A0', day: '2026-03-04', minute: at(3, 3), open_s: 50.4, told: false, held: true, messages: 0 }),
    ];
    const csv = alertsCsv(alertsLines(rows, 'alert'), 'alert').trim().split('\n');
    eq('an alert\'s header', csv[0],
        '"alert","device","kind","key","raised","raise_sent","held_by_window","not_sent_other","still_open","reached_crit",'
        + '"messages_sent","messages_failed","median_to_clear_s","longest_s","days_raised","same_time_nights","same_time_at","same_time_recurring"');
    eq('its line: a label a spreadsheet would run is quoted out of being a formula; the figures are the page\'s; seconds whole',
        csv[1], '"\'=cmd|\' /C calc\'!A0","fw","device-down","device:fw","4","1","2","1","1","4","2","1","50","91","4","4","03:00","no"');
    const dev = alertsCsv(alertsLines(rows, 'device'), 'device').trim().split('\n');
    eq('by device: the device and how many alerts', [dev[0]?.slice(0, 27), dev[1]?.slice(0, 9)], ['"device","alerts","raised",', '"fw","1",']);
    const quiet = alertsCsv(alertsLines([inc({ open_s: null })], 'kind'), 'kind').trim().split('\n');
    eq('nothing cleared and no time of day are empty cells, not zeros', quiet[1], '"device-down","1","1","1","0","0","1","1","2","0","","","1","","",""');
    eq('no lines is a header alone', alertsCsv([], 'alert').trim().split('\n').length, 1);
}

console.log('\none maintenance predicate, asked of three moments:');
{
    const norm = (s: string): string => s.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
    // The gate's text as it stood when it was one constant and one copy
    // (0374de4), comments and spacing aside. A change here is a change to
    // what holds a notification: make it on purpose, in both places.
    const PINNED = '((alerts.host IS NOT NULL AND EXISTS (SELECT 1 FROM maintenance_active(now()) w WHERE (w.scope = \'all\' '
        + 'OR (w.scope = \'device\' AND w.target = alerts.host) OR (w.scope IN (\'location\', \'application\') AND EXISTS ('
        + 'SELECT 1 FROM devices d WHERE d.name = alerts.host AND w.target = CASE w.scope WHEN \'location\' THEN d.location '
        + 'ELSE d.application END))))) OR (alerts.kind = \'group-down\' AND EXISTS (SELECT 1 FROM maintenance_active(now()) w '
        + 'WHERE (w.scope = \'all\' OR alerts.alert_key = \'group:\' || w.scope || \':\' || w.target))) OR (alerts.kind = \'temp-room\' '
        + 'AND EXISTS (SELECT 1 FROM maintenance_active(now()) w WHERE (w.scope = \'all\' OR alerts.alert_key = \'temp-room:\' '
        + '|| w.scope || \':\' || w.target))))';
    eq('the live gate reads the text it always did', norm(alertInMaintenanceAt('now()')), PINNED);
    eq('the same of the clear\'s moment differs by the moment alone, in all three places it is named',
        norm(alertInMaintenanceAt('alerts.cleared_ts')), PINNED.replaceAll('maintenance_active(now())', 'maintenance_active(alerts.cleared_ts)'));
    eq('...three', PINNED.split('maintenance_active(now())').length - 1, 3);
    const src = fs.readFileSync(new URL('../src/store/ops.ts', import.meta.url), 'utf8');
    const stmt = (name: string): string => {
        const i = src.indexOf(`    ${name}: (`);
        const j = src.indexOf('\n    /**', i + 1);
        return i < 0 ? '' : src.slice(i, j < 0 ? undefined : j);
    };
    eq('the live gate is the predicate at now()', /const ALERT_IN_MAINTENANCE = alertInMaintenanceAt\('now\(\)'\);/.test(src), true);
    eq('the clear settlement asks it of the clear, and holds no copy of its own',
        [stmt('settleInWindowClears').includes('${alertInMaintenanceAt(\'alerts.cleared_ts\')}'), /maintenance_active\(/.test(stmt('settleInWindowClears'))],
        [true, false]);
    // The incidents' SELECT is one text for the report and for the daily
    // summary (alertIncidentSql, 2026-11-23): the report's statement is that
    // text with its own WHERE, so what was pinned of the statement is pinned
    // of the text, and that both read through it is pinned beside it.
    const repOwn = stmt('alertsReport');
    eq('the report reads its incidents through the one SELECT the daily summary reads them through, and neither holds a copy',
        [repOwn.includes('${alertIncidentSql(\'$3\', \'$5\')}'), stmt('summaryIncidents').includes('${alertIncidentSql(\'$3\', \'$5\')}'),
            /held_by|notified_raise/.test(repOwn), /held_by|notified_raise/.test(stmt('summaryIncidents'))], [true, true, false, false]);
    const fnAt = src.indexOf('export function alertIncidentSql(');
    const rep = fnAt < 0 ? '' : src.slice(fnAt, src.indexOf('\n}\n', fnAt));
    eq('the report\'s "held" is the settlement\'s record where there is one...',
        /CASE WHEN alerts\.held_by IS NOT NULL THEN alerts\.held_by = 'maintenance'/.test(rep), true);
    eq('...and for a row older than the record, the settlement\'s condition read back: cleared, raise never delivered, in a window at its clear',
        /ELSE \(alerts\.state = 'cleared' AND NOT alerts\.notified_raise\s+AND \$\{alertInMaintenanceAt\('alerts\.cleared_ts'\)\}\) END AS held/.test(rep), true);
    // SENT IS A MESSAGE ON RECORD. The row's flag alone also reads true on
    // an install with no channel, where dispatch attempts nothing and marks
    // the raise settled (production's first two days: 41 such rows).
    eq('"told" is the row\'s flag AND a delivered message that is not the clear - or a raise from before the log\'s reach',
        [/\(alerts\.notified_raise\s+AND \(coalesce\(n\.raise_sent, 0\) > 0\s+OR alerts\.raised_ts < now\(\) - make_interval\(days => \$\{logDays\}::int\)\)\) AS told/.test(rep),
            /count\(\*\) FILTER \(WHERE nt\.ok AND nt\.event <> 'clear'\) AS raise_sent/.test(rep),
            /alerts\.notified_raise AS told/.test(rep)],
        [true, true, false]);
    eq('...and the route hands it the reach of the log: the alert retention, which prunes both',
        // `zone`: the database's own name for the browser's zone (reports/zones.ts).
        [/OPS\.alertsReport\(fromDay, toDay, zone, REPORT_MAX_INCIDENTS \+ 1, CONFIG\.alertRetentionDays\)/
            .test(fs.readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')),
        /pruneNotifications\(CONFIG\.alertRetentionDays\)/
            .test(fs.readFileSync(new URL('../src/workers/jobs.ts', import.meta.url), 'utf8'))],
        [true, true]);
    eq('each settlement writes down which it was, in the statement that waives the clear',
        [/UPDATE alerts SET notified_clear = true, held_by = 'maintenance'/.test(stmt('settleInWindowClears')),
            /UPDATE alerts SET notified_clear = true, held_by = 'policy'/.test(stmt('settleUnderPolicyClears')),
            /UPDATE alerts SET notified_clear = true, held_by = 'group'/.test(stmt('settleGroupCoveredClears'))],
        [true, true, true]);
    // The fourth statement that settles a clear is the restart alert's: its
    // raise WAS sent and only the "resolved" is waived, so nothing stood in
    // for telling anyone and it writes no reason.
    eq('the only clear settled without a reason is the restart alert\'s, whose raise was sent',
        [(src.match(/SET notified_clear = true(?!, held_by = ')/g) ?? []).length,
            /SET notified_clear = true(?!, held_by = ')/.test(stmt('settleRestartClears'))], [1, true]);
    const slice = fs.readFileSync(new URL('../sql/slice75.sql', import.meta.url), 'utf8').replace(/--[^\n]*/g, '');
    eq('the column is added with NO default, so rows from before it stay unknown, and given one after, so every new row starts at "nothing stood in"',
        [/ALTER TABLE alerts ADD COLUMN IF NOT EXISTS held_by text;/.test(slice),
            /ALTER TABLE alerts ALTER COLUMN held_by SET DEFAULT '';/.test(slice),
            /ADD COLUMN[^;]*DEFAULT/.test(slice), /UPDATE\s+alerts/i.test(slice)],
        [true, true, false, false]);
    eq('it counts an incident where it RAISED, and is bounded by the caller',
        [/WHERE alerts\.raised_ts >= b\.lo AND alerts\.raised_ts < b\.hi/.test(repOwn), /LIMIT \$4/.test(repOwn)], [true, true]);
    eq('the predicate is written once: maintenance_active(${at}) three times, in one function',
        [src.split('maintenance_active(${at})').length - 1, src.split('function alertInMaintenanceAt(').length - 1], [3, 1]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
