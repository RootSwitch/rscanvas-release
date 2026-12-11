// Tests that need a real PostgreSQL, run against a SCRATCH database the
// caller has just built with the full schema (review 2026-09-01, section 5c
// items 5, 10 and 11, owed until 2026-10-01; 12 to 19 added since):
//
//   createdb rscanvas_test     (or tools/make-test-db.sh)
//   DATABASE_URL=...rscanvas_test node src/db/apply-schema.ts --with-retention
//   DATABASE_URL=...rscanvas_test node tools/test-scratch-db.ts
//
// It writes partitions, devices and alerts, so it runs only where
// assertDestructiveTarget (src/safety.ts) allows: the disposable database.
//
//   5. NON-UTC RETENTION. drop_partitions_guarded picks partitions by a cutoff
//      that must be UTC midnight whatever zone the caller's session is in -
//      the review found it computed a line before the function pinned UTC.
//      Run in UTC+14 and UTC-11: at every instant one of them is on a
//      different calendar day from UTC, so the old defect cannot hide.
//  10. EVENT-ALERT UPSERTS (OPS.upsertEventAlerts, the app's own statement):
//      a repeat folds into the open row and adds its count, severity stays
//      what the incident opened at, a key is born again after it cleared, a
//      batch must not carry one key twice, and what many claimed hosts cost.
//  11. ROLLUP WEIGHTING. roll_up_samples writes whole hours only (a window
//      that starts or ends mid-hour is clamped), each with its average AND
//      its count; the Dashboard's sensor query weights by that count - the
//      unweighted mean of hourly means is a different, wrong number - and
//      clamps an hour's coverage at one.
//  13. THE ROLLUP PURGE (sql/slice60.sql). A device delete and a check's
//      removal queue their entities in the same statement; the census finds
//      what was deleted before the queue existed; the drain purges only what
//      the rollup is an hour past, in batches, and never a living entity's.
//  14. REPEATING MAINTENANCE WINDOWS (sql/slice61.sql). maintenance_active()
//      opens an occurrence on its days at its local time for its minutes -
//      past midnight, across daylight saving, in its own zone - and the
//      owed query, the alert read and the clear settlement honour it.
//  15. RESTARTS (sql/slice62.sql). The poll write that stores the uptime
//      records a judged restart - the event, the device row, planned when a
//      window is open - and nothing on a failed poll; the collector and the
//      scan read back what they need; deleting the device takes them.
//  16. ACKNOWLEDGEMENT (sql/slice62.sql). Who and the note, renotify skips
//      it, again replaces, taken back restores, a cleared alert refuses it;
//      and a restart alert's clear is settled without an email, alone.
//  17. THE DEVICE TIMELINE (OPS.deviceTimeline). Every kind of row, the
//      device's own only - not another device's, not a pending alert, not
//      an acknowledgement's audit line - newest first; windows on its
//      location and one occurrence of its application's schedule; audit
//      only with the permission; the window and the limit respected.
//  18. THE AVAILABILITY REPORT (sql/slice63.sql). The ping roll-up from the
//      oldest probe, maintenance probes counted apart, idempotent over an
//      hour; the report's probes, hours measured, outages carried in from
//      before the period, blips, planned downtime; ping retention never
//      ahead of the roll-up; the cascade on delete.
//  19. NOTES (sql/slice64.sql). Stored as written, blank is none, on the roster.
//  20. CHANGE FROM NORMAL (sql/slice65.sql). The week from the hourly rollup
//      (the current hour and day eight left out, a stale row dropped), the
//      last minutes from raw, the scan's judgement - one sensor, a room of
//      four on three, a down witness, a mute, an include - the device page's
//      read, the room's holds (a member, for a sensor window after the room
//      clears, a window, a policy, an overlap), and the cascade on delete.
//  33. LINK CHANGES (sql/slice71.sql, slice72.sql). The poll's one statement
//      stores the ifLastChange values that moved, each with the time it
//      gives, and records what was concluded - a null value left alone, a
//      null kind stored and not recorded, another device's row untouched, a
//      port held to a hundred rows a day - the poll reads the value and its
//      time back, the device page reads each port's value, time, bounces
//      and newest undated and dated changes in its one statement, the
//      timeline carries the record, the flapping rule's read counts each
//      port's drops over its window - a bounce, a change that left up, and
//      nothing else - retention goes by age, and deleting the interface or
//      the device takes the record.
//  34. WHO IS TOLD (sql/slice73.sql). Routes and everyone's list are stored
//      and refused as the schema says; alert_groups() answers which groups
//      each kind of alert is in; and ONE MATCH, THREE USERS - over one
//      fixture, an alert is under a policy on a group, and inside a window
//      on it, exactly when alert_groups() puts it in that group.
//  35. THE LOGS PAGE'S BARS (OPS.countMessagesByTime). Over real rows and
//      every shape of filter the search takes, in three zones, the bars sum
//      to their total and the total is OPS.countMessages' count; a busy
//      minute is one bar, the time beside it bars of zero; after: and
//      before: cut the bars for the window they leave; and what the search
//      refuses, the count by time refuses for the same reason.
//  36. HOW MUCH EACH SENDER LOGS (sql/slice74.sql). Received counts add up
//      across writes and across two spellings of one address; the mark is
//      written once and never moved by a second start; closing minutes
//      stores the table's own counts and moves the mark only from where it
//      stands; the Logs bars drawn from the counts equal the lines counted,
//      bar for bar, for every window and sender tried - and go back to
//      counting lines for whatever the counts cannot answer; a close with
//      what the worker holds adds its counts only from where the mark
//      stands, so one sent twice adds once, and a late line is added to
//      its closed minute; counting again sets the table's own and leaves
//      the mark; a device's page reads its own address; and retention
//      takes counts with their lines' partition and no sooner.
//  38. THE ALERTS REPORT'S INCIDENTS (OPS.alertsReport, sql/slice75.sql).
//      Counted where they raised, by local day in the zone asked; messages
//      and failures from the notifications; the limit. Sent is the row's
//      flag AND a delivered message that is not its clear - a raise flagged
//      with nothing sent (no channel was set) is not sent, and one from
//      before the log's reach has the flag alone. Held is what the
//      settlement wrote down - and stays held when its window is cancelled;
//      a policy's is not a window's; a new row nothing stood in for is not
//      held by a window made later. A row from before the record is judged
//      by the windows on record: a repeating one, a one-shot on a location,
//      one on everything, never the watchdog, and not once it is removed.
//  39. A WATCHED SENSOR WITH NO READING (sql/slice76.sql). The poll's own
//      write counts a blank poll and a reading sets the count back; blank is
//      exactly what the alert scan cannot judge, for every kind and pair of
//      values tried; an interface, a service check and an untracked sensor
//      never count; a poll that left sensors unread counts those and only
//      those; the scan reads the counts of devices SNMP is on for; then the
//      whole of it through the scan - one poll short of the hour raises
//      nothing, the hour raises a warn that is owed, the count's column
//      gone (the schema behind the code) freezes the alert and costs the
//      scan nothing else, and a reading clears it.
//  41. WHAT A PORT WAS (sql/slice77.sql). The write a change of state or
//      speed makes keeps the last speed a port was UP at, for every port;
//      the record's statement writes a tracked port's changes with the
//      device's window, holds a port to twenty a field a day, refuses
//      another device's port, and keeps or clears the speed a port fell
//      from; both statements that write `tracked` clear it; the
//      timeline and the scan read what they are meant to.
//  43. AN ALERT THAT KEEPS ITS HOUR (src/alerts/window-offer.ts). One
//      alert's raises over its last seven local days, in the zone asked
//      for - another alert's, an older one and one that never raised left
//      out; whether each fell inside a window on record now, repeating or
//      one-shot; the repeating windows that hold a device, its location's
//      among them; and the whole of it: offered, then held once the window
//      is made.
//  44. A SERIAL, READ AND TYPED (sql/slice78.sql). The slice applied again
//      is a no-op, and the change record's check knows its new field; a
//      device whose serial was never asked for says so to the poll; the
//      poll's write keeps the agent's serial, stamps the attempt, records a
//      move from one known value to another and nothing else; what an
//      operator types is stored apart, returned with what stood before,
//      writes no change row and is never touched by a poll; the report's
//      read and the roster carry both, for a device only pinged or turned
//      off as well.
//  45. THE DAILY SUMMARY (sql/slice79.sql, src/alerts/daily-summary.ts). The
//      slice applied again is a no-op and the table refuses what the page
//      would; a send is claimed by one of two that ask at once, and by the
//      try as it was read back; the record keeps what was delivered through
//      a later failure; and each read - the devices not answering, the open
//      alerts, the period's raises (class for class the alerts report's),
//      its messages, restarts and changes, the certificates - against a
//      fixture, with what other sections left in the database counted out.
//  46. A PROCESSOR ITS AGENT CANNOT NAME (collector/identity.ts
//      processorName, OPS.recordDevicePoll). The poll's write stores a name,
//      keeps what is there when the read does not answer, and clears it
//      when the agent answered that it names none - the words an earlier
//      build stored for such a guest included.
//  47. WHETHER A COMMIT WAITS FOR ITS FLUSH (store/lanes.ts commitWaits,
//      tools/lane-sessions.ts). Each lane's own session, asked from the main
//      thread and from a worker thread what it was opened with: the
//      collector's lane in a worker does not wait, every other session does,
//      and with COLLECTOR_SYNC_COMMIT=1 all of them do.
//  48. A SAMPLE BATCH THE DATABASE WOULD NOT TAKE (workers/sample-writer.ts).
//      The collector's writer over the store's own COPY and the real table:
//      a write that committed and whose answer was lost meets PostgreSQL's
//      duplicate key at the next try, and its rows are left out while the
//      new ones are written - each row there once; a day with no partition
//      refuses the batch whole, it is kept, and it is written once the
//      partition exists.
//  42. THE ADVISOR'S THREE OTHER RECORDS (src/alerts/advisor-records.ts). A
//      port's drops from the link record - a bounce and a change that left
//      up, not an admin's change nor a link coming back - walked over the
//      port's own readings and not back past where the record begins; a
//      device's lines from the counts by the minute, at an address two
//      devices share; a check's runs - two slow in a row and one alone, a
//      certificate, a voice test's worse direction, a bandwidth test's
//      slower one - by its own interval; what each refuses, and what an
//      empty record says.
//
//  40. THE THRESHOLD ADVISOR'S READS (src/alerts/advice.ts). Three hours of
//      stored samples: a processor held over its level for four polls is one
//      alert and a single poll over it is none; a filesystem is judged as
//      the percent the scan makes, by the scan's own expression; a port's
//      discards by the worse direction, its utilization over its trusted
//      speed, and none where there is no speed; what it refuses; an answer
//      kept while levels are typed, then read again; ping down across a
//      breach freezes it, from the transitions on record; and the series
//      read's own cap and its refusal of anything but a sample column.

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { OPS, closeAll, copySamples, type SampleRow } from '../src/store/index.ts';
import { keepAgeMs, makeSampleWriter } from '../src/workers/sample-writer.ts';
import { makeZoneResolver } from '../src/reports/zones.ts';
import { secretsFit } from '../src/credentials/profiles.ts';
import { CONFIG } from '../src/config.ts';
import { changeScan, scanTick, DEFAULT_RULES } from '../src/alerts/scan.ts';
import { thresholdAdvice, forgetAdvice } from '../src/alerts/advice.ts';
import { windowPattern, OFFER_DAYS } from '../src/alerts/window-offer.ts';
import { hardwareLines } from '../src/reports/hardware.ts';
import { wantsIdentityRead } from '../src/collector/identity.ts';
import { assertDestructiveTarget } from '../src/safety.ts';
import { generatedShapes } from '../src/boards/reconcile.ts';
import { summarizeReadings } from '../src/collector/summary.ts';
import { planSensorRepin } from '../src/collector/sensors.ts';
import { parseQuery } from '../src/search/grammar.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};
const near = (a: number | null | undefined, b: number, eps = 1e-6): boolean => a !== null && a !== undefined && Math.abs(a - b) < eps;

const url = process.env.DATABASE_URL ?? '';
assertDestructiveTarget('test-scratch-db', url);

const db = new pg.Client({ connectionString: url });
await db.connect();
const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await db.query(sql, args)).rows as T[];

// --- 5. non-UTC retention ----------------------------------------------------
console.log('5. retention picks UTC days whatever the session zone:');
{
    await q(`SELECT ensure_daily_partitions('samples', (now() AT TIME ZONE 'UTC')::date - 20, (now() AT TIME ZONE 'UTC')::date + 1)`);
    // Guard 5: the rollup must have consumed what is dropped.
    await q(`INSERT INTO job_state (job, through_ts) VALUES ('rollup', now())
             ON CONFLICT (job) DO UPDATE SET through_ts = excluded.through_ts`);
    const expected = (await q<{ name: string }>(`
        SELECT format('samples_%s', to_char(d, 'YYYYMMDD')) AS name
          FROM generate_series((now() AT TIME ZONE 'UTC')::date - 20,
                               (now() AT TIME ZONE 'UTC')::date - 8, interval '1 day') AS g(d)
         ORDER BY 1`)).map((r) => r.name);
    const dryRun = async (zone: string): Promise<string[]> => {
        await q(`SET TIME ZONE '${zone}'`);
        const rows = await q<{ action: string; partition_name: string }>(
            `SELECT action, partition_name FROM drop_partitions_guarded('samples', 7, 7, 50, 2, 31, true)`);
        return rows.filter((r) => r.action === 'would-drop').map((r) => r.partition_name).sort();
    };
    const utc = await dryRun('UTC');
    const plus14 = await dryRun('Pacific/Kiritimati');
    const minus11 = await dryRun('Pacific/Pago_Pago');
    await q(`SET TIME ZONE 'UTC'`);
    eq('in UTC: every partition ending on or before UTC midnight 7 days ago, and no other', utc, expected);
    eq('in UTC+14 (Kiritimati): the same partitions', plus14, utc);
    eq('in UTC-11 (Pago Pago): the same partitions', minus11, utc);
    const zones = await q<{ d14: string; d11: string; du: string }>(`
        SELECT (now() AT TIME ZONE 'Pacific/Kiritimati')::date::text AS d14,
               (now() AT TIME ZONE 'Pacific/Pago_Pago')::date::text AS d11,
               (now() AT TIME ZONE 'UTC')::date::text AS du`);
    const z = zones[0]!;
    eq('and one of those zones is on another day from UTC right now, so the test bites',
        z.d14 !== z.du || z.d11 !== z.du, true);

    // Review F13b: the floors are the function's own. A caller passing zeros
    // used to be obeyed - keep_days 0 with min_keep_days 0 dropped everything.
    const refused = async (sql: string): Promise<string> => {
        try { await q(sql); return 'ACCEPTED'; } catch (err) { return (err as Error).message.slice(0, 120); }
    };
    eq('keep_days 0 with a zeroed floor is still refused',
        (await refused(`SELECT * FROM drop_partitions_guarded('samples', 0, 0, 50, 0, 31, true)`)).startsWith('refusing: keep_days 0 is below the floor of 7'), true);
    eq('a NULL keep_days is refused, not read as "nothing is newer"',
        (await refused(`SELECT * FROM drop_partitions_guarded('samples', NULL, 7, 3, 2, 31, true)`)).startsWith('refusing: keep_days is NULL'), true);
    eq('a table other than samples and messages is refused',
        (await refused(`SELECT * FROM drop_partitions_guarded('users', 7, 7, 3, 2, 31, true)`)).startsWith('refusing: retention drops partitions'), true);
    const nullDry = await q<{ action: string }>(`SELECT action FROM drop_partitions_guarded('samples', 7, 7, 50, 2, 31, NULL)`);
    eq('a NULL dry_run is a dry run: it only says what it would drop',
        nullDry.length > 0 && nullDry.every((r) => r.action !== 'dropped'), true);
}

// --- 11. rollup weighting ----------------------------------------------------
console.log('\n11. the rollup writes whole hours, and averages over hours are weighted:');
{
    // samples_hourly is partitioned by month; a fresh schema has none yet.
    await q(`SELECT ensure_monthly_partitions('samples_hourly', (now() - interval '1 month')::date, (now() + interval '1 month')::date)`);
    await q(`INSERT INTO devices (id, name, host) VALUES (990001, 'scratch-dev', '192.0.2.1')`);
    await q(`INSERT INTO entities (id, device_id, kind, name, code, tracked) VALUES
             (990011, 990001, 'cpu', 'CPU A', 'SCRA', true),
             (990012, 990001, 'cpu', 'CPU B', 'SCRB', true)`);
    const H = (await q<{ h: Date }>(`SELECT date_trunc('hour', now()) - interval '6 hours' AS h`))[0]!.h;
    const at = (hours: number, sec = 0): string => new Date(H.getTime() + hours * 3600_000 + sec * 1000).toISOString();
    // A, hour 1: ten readings of 100 and two missing. Hour 2: two readings of 400.
    // A, the half hour BEFORE hour 1: readings a mid-hour window must not roll up.
    // B, hour 3: 130 readings of 50 - more than a 30 s poll fills an hour.
    await q(`INSERT INTO samples (entity_id, ts, v0)
             SELECT 990011, $1::timestamptz + make_interval(secs => g * 30), 100 FROM generate_series(0, 9) g
             UNION ALL SELECT 990011, $1::timestamptz + make_interval(secs => 600 + g * 30), NULL FROM generate_series(0, 1) g
             UNION ALL SELECT 990011, $2::timestamptz + make_interval(secs => g * 30), 400 FROM generate_series(0, 1) g
             UNION ALL SELECT 990011, $3::timestamptz + make_interval(secs => g * 30), 999 FROM generate_series(0, 9) g
             UNION ALL SELECT 990012, $4::timestamptz + make_interval(secs => g * 27), 50 FROM generate_series(0, 129) g`,
        [at(1), at(2), at(0, 1800), at(3)]);
    const r = (await q<{ hours_written: string; from_clamped: Date; to_clamped: Date }>(
        `SELECT * FROM roll_up_samples($1::timestamptz, $2::timestamptz)`, [at(0, 1800), at(4, 900)]))[0]!;
    eq('a window from half past to quarter past is clamped to whole hours',
        [r.from_clamped.toISOString(), r.to_clamped.toISOString()], [at(1), at(4)]);
    const rows = await q<{ entity_id: number; hour: string; n: number; n0: number; a0: number }>(`
        SELECT entity_id, to_char(hour_ts AT TIME ZONE 'UTC', 'HH24') AS hour, n, n0, a0
          FROM samples_hourly WHERE entity_id IN (990011, 990012) ORDER BY entity_id, hour_ts`);
    eq('the partial hour before it is not written; three whole hours are', rows.length, 3);
    const a1 = rows.find((x) => x.entity_id === 990011 && x.n === 12);
    eq('hour 1: 12 samples, 10 with a reading, averaging 100', a1 && [a1.n, a1.n0, Number(a1.a0)], [12, 10, 100]);
    const a2 = rows.find((x) => x.entity_id === 990011 && x.n === 2);
    eq('hour 2: 2 readings averaging 400', a2 && [a2.n0, Number(a2.a0)], [2, 400]);

    // The Dashboard's own query over the three hours.
    const dash = await OPS.dashboardSensors(new Date(at(-2)), new Date(at(1)), new Date(at(4)), 10);
    if (!dash.ok) throw new Error(`dashboardSensors refused: ${dash.reason}`);
    const A = dash.rows.find((x) => x.code === 'SCRA');
    const B = dash.rows.find((x) => x.code === 'SCRB');
    eq('A\'s mean is weighted by readings: (10 x 100 + 2 x 400) / 12 = 150, not (100 + 400) / 2 = 250',
        near(A?.mean_pct, 150), true);
    eq('A\'s peak is the highest reading', A?.peak_pct, 400);
    eq('B\'s hour, 130 readings at a 30 s interval (108%), counts as one covered hour, not more',
        near(B?.cov_h, 1), true);
    eq('A\'s two thin hours count as the fraction of each they covered', near(A?.cov_h, (10 + 2) * 30 / 3600), true);
}

console.log('\n12. the checks\' extremes and spread, for checks only (2026-10-07):');
{
    // Device 990001 is 11's. A voice test and a web check beside 11's CPU,
    // all in one hour ten hours back.
    await q(`INSERT INTO entities (id, device_id, kind, name, code, tracked, source) VALUES
             (990021, 990001, 'path-voice', 'Voice X', 'SCRV', true, 'probe'),
             (990022, 990001, 'svc-http', 'Web X', 'SCRW', true, 'probe')`);
    const H2 = (await q<{ h: Date }>(`SELECT date_trunc('hour', now()) - interval '10 hours' AS h`))[0]!.h;
    const t = (min: number): string => new Date(H2.getTime() + min * 60_000).toISOString();
    // Voice: four ok runs (MOS 4.4, 3.5, 3.0, 4.2; loss 0, 1, 2, 0) and one
    // that failed (outcome 2, no readings). Web: two ok (100, 300 ms; DNS 2
    // and 4 ms in v4 - under 3.6, which must not count as a MOS) and one
    // failed. CPU: two readings.
    await q(`INSERT INTO samples (entity_id, ts, v0, v4, v5) VALUES
             (990021, $1, 0, 4.4, 0), (990021, $2, 1, 3.5, 0), (990021, $3, 2, 3.0, 0), (990021, $4, 0, 4.2, 0),
             (990021, $5, NULL, NULL, 2),
             (990022, $1, 100, 2, 0), (990022, $2, 300, 4, 0), (990022, $3, NULL, NULL, 1),
             (990011, $1, 50, NULL, NULL), (990011, $2, 70, NULL, NULL)`,
        [t(1), t(11), t(21), t(31), t(41)]);
    await q(`SELECT * FROM roll_up_samples($1::timestamptz, $2::timestamptz)`, [t(0), t(60)]);
    type HRow = { entity_id: number; a4: number | null; n4: number | null; lo0: number | null; lo4: number | null;
        m4: number | null; q0: number | null; q4: number | null; nok: number | null; mos36: number | null; mos31: number | null };
    const hour = async (): Promise<Map<number, HRow>> => new Map((await q<HRow>(`
        SELECT entity_id, a4, n4, lo0, lo4, m4, q0, q4, nok, mos36, mos31 FROM samples_hourly
         WHERE entity_id IN (990011, 990021, 990022) AND hour_ts = $1`, [t(0)])).map((r) => [r.entity_id, r]));
    let h = await hour();
    const v = h.get(990021), w = h.get(990022), c = h.get(990011);
    eq('voice: the lowest and highest MOS, the lowest loss', v && [v.lo4, v.m4, v.lo0], [3.0, 4.4, 0]);
    eq('voice: four of five runs ok, two under 3.6, one under 3.1', v && [v.nok, v.mos36, v.mos31], [4, 2, 1]);
    const sd = (await q<{ sd: number }>(`SELECT stddev_samp(v4) AS sd FROM samples WHERE entity_id = 990021`))[0]!.sd;
    const fromCols = v && v.q4 !== null && v.a4 !== null && v.n4 !== null
        ? Math.sqrt((v.q4 - v.n4 * v.a4 * v.a4) / (v.n4 - 1)) : null;
    eq(`the standard deviation from the sum of squares is PostgreSQL's own (${sd.toFixed(4)})`, near(fromCols ?? NaN, sd), true);
    eq('web: two of three ok, its fastest and the sum of squares', w && [w.nok, w.lo0, w.q0], [2, 100, 100 * 100 + 300 * 300]);
    eq('web: a v4 under 3.6 is not a MOS - no band counts for anything but voice', w && [w.mos36, w.mos31], [null, null]);
    eq('the CPU beside them: none of the new columns, for anything that is not a check',
        c && [c.lo0, c.q0, c.m4, c.nok, c.mos36], [null, null, null, null, null]);

    // probes_only: the checks' new columns, and nothing else.
    await q(`UPDATE samples_hourly SET a4 = -1, lo4 = NULL, mos36 = NULL WHERE entity_id = 990021 AND hour_ts = $1`, [t(0)]);
    await q(`SELECT * FROM roll_up_samples($1::timestamptz, $2::timestamptz, true)`, [t(0), t(60)]);
    h = await hour();
    eq('probes_only refills a check\'s extremes and leaves its averages alone',
        [h.get(990021)?.lo4, h.get(990021)?.mos36, h.get(990021)?.a4], [3.0, 2, -1]);
    eq('...and does not touch anything else', h.get(990011)?.q0, null);

    // The back-fill: from the oldest sample any check has, to the frontier.
    await q(`UPDATE samples_hourly SET lo4 = NULL, nok = NULL WHERE entity_id IN (990021, 990022) AND hour_ts = $1`, [t(0)]);
    await q(`INSERT INTO job_state (job, through_ts) VALUES ('rollup', $1)
             ON CONFLICT (job) DO UPDATE SET through_ts = excluded.through_ts`, [t(120)]);
    await q(`DELETE FROM job_state WHERE job = 'rollup:checks-backfill'`);
    type B = { hours_written: string; done: boolean; through: Date; until: Date; locked: boolean };
    const b1 = (await q<B>(`SELECT * FROM roll_up_checks_backfill(168)`))[0]!;
    eq('the back-fill covers the checks\' hours up to the frontier, in one step here',
        [b1.done, b1.locked, b1.through.toISOString(), b1.until.toISOString()], [true, false, t(120), t(120)]);
    h = await hour();
    eq('  and the hour has its figures again', [h.get(990021)?.lo4, h.get(990022)?.nok], [3.0, 2]);
    const b2 = (await q<B>(`SELECT * FROM roll_up_checks_backfill(168)`))[0]!;
    eq('once done, another call writes nothing and says done', [Number(b2.hours_written), b2.done], [0, true]);
}

// --- 10. event-alert upserts -------------------------------------------------
console.log('\n10. event alerts: one open row per key, folding, sticky severity, rebirth:');
{
    const K = 'event|42|scratch-host';
    const t = (s: number): Date => new Date(Date.UTC(2026, 8, 30, 12, 0, s));
    const open = (key: string) => q<{ state: string; severity: string; value: number; peak_value: number; last_seen_ts: Date; notified_raise: boolean }>(
        `SELECT state, severity, value, peak_value, last_seen_ts, notified_raise FROM alerts WHERE alert_key = $1 ORDER BY id`, [key]);
    const CAP = 20;   // EVENT_ALERT_HOSTS_MAX's default
    const up = (keys: string[], sev: string, count: number, ts: Date) => OPS.upsertEventAlerts(
        keys, keys.map(() => sev), keys.map((k) => k.split('|')[2] ?? ''), keys.map(() => 'scratch rule'),
        keys.map(() => count), keys.map(() => ts), CAP);

    await up([K], 'warn', 3, t(10));
    let rows = await open(K);
    eq('a new key is born active, owing its raise, counting its matches',
        rows.map((x) => [x.state, x.severity, Number(x.value), x.notified_raise]), [['active', 'warn', 3, false]]);
    await up([K], 'crit', 2, t(20));
    await up([K], 'crit', 1, t(5));
    rows = await open(K);
    eq('repeats fold into the one open row, adding their counts', rows.map((x) => [rows.length, Number(x.value), Number(x.peak_value)]), [[1, 6, 6]]);
    eq('the severity stays what the incident opened at, though the rule now says crit', rows[0]?.severity, 'warn');
    eq('last seen only moves forward (an older batch does not pull it back)', rows[0]?.last_seen_ts.toISOString(), t(20).toISOString());

    await q(`UPDATE alerts SET state = 'cleared', cleared_ts = now(), clear_reason = 'ttl' WHERE alert_key = $1`, [K]);
    await up([K], 'crit', 1, t(30));
    rows = await open(K);
    eq('after it cleared, the key is born again as a new incident at the rule\'s current severity',
        rows.map((x) => [x.state, x.severity, Number(x.value)]), [['cleared', 'warn', 6], ['active', 'crit', 1]]);

    await up([K + 'x', K + 'x'], 'warn', 1, t(40));
    rows = await open(K + 'x');
    eq('one batch carrying a key twice folds into one row (it used to be refused)',
        rows.map((x) => [x.state, Number(x.value)]), [['active', 2]]);

    // A flood of claimed hosts - they come from unauthenticated UDP - against
    // the cap, on a rule of its own (43) so the counts are its alone.
    const spoofed = Array.from({ length: 500 }, (_, i) => `event|43|spoofed-${i}`);
    const perHost = async (): Promise<number> => Number((await q<{ n: string }>(
        `SELECT count(*) AS n FROM alerts WHERE alert_key LIKE 'event|43|spoofed-%' AND state = 'active'`))[0]!.n);
    await up(spoofed, 'warn', 1, t(50));
    let over = await open('event|43|*');
    eq(`500 claimed hosts: the first ${CAP} get an alert each`, await perHost(), CAP);
    eq('and the rest are ONE overflow alert, counting their matches',
        over.map((x) => [x.state, Number(x.value)]), [['active', 500 - CAP]]);
    const label = (await q<{ host: string; label: string }>(`SELECT host, label FROM alerts WHERE alert_key = 'event|43|*' AND state = 'active'`))[0];
    eq('which says what it is', label && [label.host, label.label], ['*', `event rule 43: more than ${CAP} hosts`]);
    await up(spoofed, 'warn', 1, t(60));
    over = await open('event|43|*');
    eq('the same flood again opens nothing: the 20 fold into their own rows, the rest into the overflow',
        [await perHost(), over.length, Number(over[0]?.value)], [CAP, 1, 2 * (500 - CAP)]);
    await q(`UPDATE alerts SET state = 'cleared', cleared_ts = now(), clear_reason = 'ttl'
              WHERE alert_key IN ('event|43|spoofed-0', 'event|43|spoofed-1', 'event|43|spoofed-2')`);
    await up(['event|43|late-0', 'event|43|late-1', 'event|43|late-2', 'event|43|late-3'], 'warn', 1, t(70));
    const late = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM alerts WHERE alert_key LIKE 'event|43|late-%' AND state = 'active'`))[0]!.n);
    eq('three per-host alerts clear: three new hosts get their own again, the fourth folds into the overflow',
        [late, Number((await open('event|43|*'))[0]?.value)], [3, 2 * (500 - CAP) + 1]);
    // At the edge of the cap, a key repeated in one batch is still one key.
    await up(Array.from({ length: CAP - 1 }, (_, i) => `event|44|h-${i}`), 'warn', 1, t(80));
    await up(['event|44|edge', 'event|44|edge'], 'warn', 1, t(81));
    eq('19 of 20 held, one new key sent twice: it gets its own alert, whole, and no overflow opens',
        [(await open('event|44|edge')).map((x) => Number(x.value))[0], (await open('event|44|*')).length], [2, 0]);
    // Review F11: keys whose third field is '*' but which are not exactly the
    // overflow key - what a host named `*|1` made before the worker escaped
    // it - are ordinary per-host keys to the statement, held by the cap.
    const sideDoor = Array.from({ length: 30 }, (_, i) => `event|46|*|${i}`);
    await up(sideDoor, 'warn', 1, t(90));
    const sideOpen = Number((await q<{ n: string }>(
        `SELECT count(*) AS n FROM alerts WHERE alert_key LIKE 'event|46|*|%' AND state = 'active'`))[0]!.n);
    eq(`30 keys of the form event|46|*|n: ${CAP} per-host alerts and one overflow carrying the other 10, not 30 alerts`,
        [sideOpen, (await open('event|46|*')).map((x) => Number(x.value))], [CAP, [30 - CAP]]);

    // Review F19: a digest's delivery is logged for every alert it listed, in
    // one statement - and an alert pruned while it was held is skipped, not a
    // failure of the rest.
    const ids = (await q<{ id: string }>(`SELECT id::text AS id FROM alerts WHERE alert_key LIKE 'event|46|*|%' ORDER BY id LIMIT 3`)).map((r) => r.id);
    const logged = await OPS.logNotifications([...ids, '999999999'], ['raise', 'raise', 'raise', 'raise'], 'email', true, 'in a digest of 4');
    const digestRows = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM notifications WHERE detail = 'in a digest of 4' AND channel = 'email'`))[0]!.n);
    eq('a digest logs one row per listed alert, skipping one that no longer exists', [logged.ok, digestRows], [true, 3]);
}

// --- 13. the rollup purge (slice 60) -------------------------------------------
console.log('\n13. a deleted entity\'s hourly rows are queued with the delete and purged behind the rollup:');
{
    const hourly = async (ids: number[]): Promise<number> => Number((await q<{ n: string }>(
        'SELECT count(*) AS n FROM samples_hourly WHERE entity_id = ANY($1::int[])', [ids]))[0]!.n);
    const queue = async (): Promise<number[]> => (await q<{ entity_id: number }>(
        'SELECT entity_id FROM rollup_purge ORDER BY entity_id')).map((r) => r.entity_id);
    const setFrontier = (sql: string) => q(`UPDATE job_state SET through_ts = ${sql} WHERE job = 'rollup'`);
    const drainAll = async (): Promise<{ entities: number; rows: number }> => {
        let entities = 0, rows = 0;
        for (let i = 0; i < 20; i++) {
            const r = await OPS.purgeRollupBatch(2);
            if (!r.ok) throw new Error(`purgeRollupBatch refused: ${r.reason}`);
            entities += r.rows[0]!.entities;
            rows += Number(r.rows[0]!.rows);
            if (r.rows[0]!.entities < 2) break;
        }
        return { entities, rows };
    };

    await setFrontier(`date_trunc('hour', now())`);
    await q(`INSERT INTO devices (id, name, host) VALUES (990003, 'scratch-gone', '192.0.2.3')`);
    await q(`INSERT INTO entities (id, device_id, kind, name, code, tracked, source) VALUES
             (990031, 990003, 'cpu', 'CPU C', 'SCRP', true, 'snmp'),
             (990032, 990003, 'svc-http', 'Intranet', 'SCRQ', true, 'probe')`);
    // Three hours each for the two, and for 990098 - an entity deleted
    // before the queue existed, which only the census can find.
    await q(`INSERT INTO samples_hourly (entity_id, hour_ts, n)
             SELECT e, date_trunc('hour', now()) - make_interval(hours => h), 1
               FROM unnest(ARRAY[990031, 990032, 990098]) e, generate_series(3, 5) h`);

    // The census, first call: it records its start and waits for the rollup.
    const first = await OPS.rollupPurgeCensus();
    if (!first.ok) throw new Error(`rollupPurgeCensus refused: ${first.reason}`);
    eq('the census\'s first call records its partitions and waits for the rollup to pass its start',
        [first.rows[0]!.waiting, (first.rows[0]!.parts_left ?? 0) > 0], [true, true]);
    await q(`UPDATE job_state SET detail = jsonb_set(detail, '{since}', to_jsonb(now() - interval '3 hours'))
              WHERE job = 'rollup:purge-census'`);
    let steps = 0;
    for (; steps < 20; steps++) {
        const c = await OPS.rollupPurgeCensus();
        if (!c.ok) throw new Error(`rollupPurgeCensus refused: ${c.reason}`);
        if (c.rows[0]!.parts_left === 0) break;
    }
    eq('two hours on, it reads one partition a call and queues the entity with no row - and no living one',
        await queue(), [990098]);

    // The app's own deletes queue their ids in the same statement.
    const check = await OPS.deleteCheck('990003', 'SCRQ');
    eq('deleteCheck removes the check', check.ok && check.rows.map((r) => r.name), ['Intranet']);
    const gone = await OPS.deleteDevices(['scratch-gone']);
    eq('deleteDevices removes the device', gone.ok && gone.rows.map((r) => r.name), ['scratch-gone']);
    eq('and both queued their entities', await queue(), [990031, 990032, 990098]);

    // The drain: the census's find is an hour behind the frontier; the
    // deletes made just now are not, and stay queued with their rows.
    let d = await drainAll();
    eq('the drain purges what the rollup has passed: 990098\'s three rows', [d.entities, d.rows], [1, 3]);
    eq('and leaves the fresh deletes queued, rows and all, until the rollup is an hour past them',
        [await queue(), await hourly([990031, 990032])], [[990031, 990032], 6]);
    await setFrontier(`date_trunc('hour', now()) + interval '3 hours'`);
    d = await drainAll();
    eq('once it is, they go, in bounded batches', [d.entities, d.rows, await queue()], [2, 6, []]);
    eq('nothing of the three is left', await hourly([990031, 990032, 990098]), 0);

    // An id in the queue that is a living entity leaves it, its rows kept.
    const living = await hourly([990011]);
    await q(`INSERT INTO rollup_purge (entity_id, queued_ts) VALUES (990011, now() - interval '1 day')`);
    d = await drainAll();
    eq('a living id in the queue leaves it, and its rows stay', [d.entities, d.rows, await hourly([990011]), await queue()],
        [1, 0, living, []]);
    eq('(and it had rows to keep)', living > 0, true);
    await setFrontier('now()');
}

// --- 14. repeating maintenance windows (slice 61) ---------------------------------
console.log('\n14. a repeating window is open on its days, at its local time, for its minutes - and gates as a window does:');
{
    const DEV = 'scratch-backup';
    await q(`INSERT INTO devices (id, name, host) VALUES (990004, $1, '192.0.2.4')`, [DEV]);
    const make = async (days: number[], at: string, minutes: number, tz: string): Promise<string> => {
        const r = await OPS.createMaintenanceSchedule('device', DEV, days, at, minutes, tz, 'scratch', 'test');
        if (!r.ok || r.rows.length !== 1) throw new Error(`schedule refused: ${r.ok ? 'no row' : r.reason}`);
        return r.rows[0]!.id;
    };
    // One at a time: a pg Client runs one query at once (pg warns, and pg 9
    // refuses, on overlapping calls).
    const openAt = async (...at: string[]): Promise<boolean[]> => {
        const out: boolean[] = [];
        for (const t of at) {
            out.push(Number((await q<{ n: string }>(
                `SELECT count(*) AS n FROM maintenance_active($1::timestamptz) WHERE target = $2`, [t, DEV]))[0]!.n) > 0);
        }
        return out;
    };
    const clear = () => q(`DELETE FROM maintenance_schedules WHERE target = $1`, [DEV]);
    const DAILY = [1, 2, 3, 4, 5, 6, 7];

    // The domain controller's, the case that asked for this: every day at 03:00 for 10 minutes.
    await make(DAILY, '03:00', 10, 'America/Chicago');
    eq('every day at 03:00 Chicago (CDT): open from 08:00Z for ten minutes, not a moment either side',
        await openAt('2026-10-10 07:59:59Z', '2026-10-10 08:00Z', '2026-10-10 08:09:59Z', '2026-10-10 08:10Z'),
        [false, true, true, false]);
    eq('in January the same 03:00 is CST, 09:00Z', await openAt('2027-01-15 08:05Z', '2027-01-15 09:05Z'), [false, true]);
    await clear();

    // 2026-10-10 is a Saturday.
    await make([1, 2, 3, 4, 5], '03:00', 10, 'America/Chicago');
    eq('weekdays only: open Friday at 03:05, closed Saturday at 03:05', await openAt('2026-10-09 08:05Z', '2026-10-10 08:05Z'), [true, false]);
    await clear();
    await make([6], '23:30', 60, 'America/Chicago');
    eq('Saturdays at 23:30 for an hour: open at 23:45, and past midnight at 00:15 Sunday',
        await openAt('2026-10-11 04:45Z', '2026-10-11 05:15Z'), [true, true]);
    eq('closed at 00:30 Sunday, and at 23:45 on Friday and on Sunday',
        await openAt('2026-10-11 05:30Z', '2026-10-10 04:45Z', '2026-10-12 04:45Z'), [false, false, false]);
    await clear();

    // Daylight saving, as measured when the slice was written.
    await make(DAILY, '02:30', 30, 'America/Chicago');
    eq('2026-03-08, when 02:30 does not exist: open 08:30Z-09:00Z, which is 03:30-04:00 CDT',
        await openAt('2026-03-08 08:15Z', '2026-03-08 08:45Z', '2026-03-08 09:00Z'), [false, true, false]);
    await clear();
    await make(DAILY, '01:30', 30, 'America/Chicago');
    eq('2026-11-01, when 01:30 happens twice: open for the second (CST, 07:30Z), not the first (06:30Z)',
        await openAt('2026-11-01 06:45Z', '2026-11-01 07:45Z'), [false, true]);
    await clear();
    await make(DAILY, '03:00', 10, 'Europe/London');
    eq('the zone is the schedule\'s own: 03:00 in London (BST) is 02:00Z', await openAt('2026-10-10 02:05Z', '2026-10-10 08:05Z'), [true, false]);
    await clear();

    // What may be stored.
    const unknown = await OPS.createMaintenanceSchedule('device', DEV, [1], '03:00', 10, 'Mars/Olympus', null, 'test');
    eq('a zone the database does not know makes no row (one would break every reader)', unknown.ok && unknown.rows.length, 0);
    let refused = '';
    try {
        await OPS.createMaintenanceSchedule('device', DEV, [1], '03:00', 721, 'UTC', null, 'test');
    } catch (err) {
        refused = (err as { code?: string }).code ?? 'threw';
    }
    eq('the table itself refuses an occurrence over 12 hours', refused, '23514');

    // The gate, through the app's own statements, with an occurrence open now.
    const startedAgo = (await q<{ t: string }>(
        `SELECT to_char((now() AT TIME ZONE 'UTC') - interval '5 minutes', 'HH24:MI') AS t`))[0]!.t;
    const sid = await make(DAILY, startedAgo, 30, 'UTC');
    const listed = await OPS.maintenanceSchedules();
    const mine = listed.ok ? listed.rows.find((r) => r.id === sid) : undefined;
    // Started five minutes ago, to the minute: 24 or 25 minutes still to run.
    const left = mine?.next_ends ? (mine.next_ends.getTime() - Date.now()) / 60_000 : -1;
    eq('the list says it is open now, until its occurrence ends', [mine?.active, left > 23.5 && left <= 25.5], [true, true]);
    const raise = async (): Promise<string> => (await q<{ id: string }>(
        `INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, last_seen_ts)
         VALUES ($1, 'active', 'crit', 'device-down', $2, 'not answering', now(), now(), now()) RETURNING id::text AS id`,
        [`device:${DEV}`, DEV]))[0]!.id;
    const owed = async (): Promise<boolean> => {
        const r = await OPS.alertsOwingRaise();
        if (!r.ok) throw new Error(`alertsOwingRaise refused: ${r.reason}`);
        return r.rows.some((a) => a.host === DEV);
    };
    const first = await raise();
    eq('a device-down raised while it is open is owed no page', await owed(), false);
    const shown = await OPS.getAlert(first);
    eq('and reads as in maintenance', shown.ok && shown.rows[0]?.in_maintenance, true);
    await q(`UPDATE alerts SET state = 'cleared', cleared_ts = now(), clear_reason = 'recovered' WHERE id = $1::bigint`, [first]);
    await OPS.settleInWindowClears();
    eq('its clear, inside the occurrence and of a raise nobody was sent, is settled without a page',
        (await q<{ c: boolean }>(`SELECT notified_clear AS c FROM alerts WHERE id = $1::bigint`, [first]))[0]?.c, true);
    await raise();
    eq('a second outage, still active...', await owed(), false);
    const gone = await OPS.cancelMaintenanceSchedule(sid);
    eq('...is owed its page the moment the schedule is removed', [gone.ok && gone.rows.length, await owed()], [1, true]);
    await q(`DELETE FROM alerts WHERE host = $1`, [DEV]);
}

// --- 15. restarts (slice 62) ---------------------------------------------------
console.log('\n15. a restart is recorded by the poll write that stores the uptime it was judged from:');
{
    const DEV = 'scratch-restart';
    const ID = '990005';
    await q(`INSERT INTO devices (id, name, host) VALUES ($1::bigint, $2, '192.0.2.5')`, [ID, DEV]);
    const poll = (uptime: number, upBefore: number | null) => OPS.recordDevicePoll(
        ID, true, null, null, null, false, null, null, null, uptime, null, null, null, null, null, upBefore);
    const events = async () => q<{ up: number; planned: boolean; boot_age: number }>(
        `SELECT up_before_s AS up, planned, extract(epoch FROM now() - boot_ts)::float8 AS boot_age
           FROM reboot_events WHERE device_id = $1::bigint ORDER BY id`, [ID]);
    const row = async () => (await q<{ seen: boolean; up: number | null; planned: boolean | null; uptime: number }>(
        `SELECT reboot_seen_ts IS NOT NULL AS seen, reboot_up_before_s AS up, reboot_planned AS planned, uptime_s AS uptime
           FROM devices WHERE id = $1::bigint`, [ID]))[0]!;

    const first = await poll(86_400, null);
    eq('an ordinary poll records no restart', [first.ok, (await events()).length, (await row()).seen], [true, 0, false]);
    await poll(40, 86_400);
    const ev = await events();
    eq('a judged restart: one event, the uptime before, not planned', ev.map((e) => [e.up, e.planned]), [[86_400, false]]);
    eq('its boot time is the write\'s now() less the new uptime', ev[0] !== undefined && ev[0].boot_age > 39 && ev[0].boot_age < 45, true);
    eq('and the device row carries it, beside the new uptime', await row(), { seen: true, up: 86_400, planned: false, uptime: 40 });

    // The judgement's inputs, as the collector receives them: the uptime and
    // the DATABASE's age of the last good poll.
    await q(`UPDATE devices SET last_poll_ts = now() - interval '1 hour', poll_anchor_ts = NULL,
                                last_seen_ts = now() - interval '90 seconds' WHERE id = $1::bigint`, [ID]);
    const due = await OPS.duePollTargets(1000, 'live', 3, []);
    const mine = due.ok ? due.rows.find((d) => d.id === ID) : undefined;
    eq('duePollTargets hands the collector the last uptime and its age by the database clock',
        mine && [mine.uptime_s, mine.since_seen_s !== null && mine.since_seen_s >= 89 && mine.since_seen_s < 95], [40, true]);
    const scan = await OPS.alertScanDevices(5);
    const s = scan.ok ? scan.rows.find((d) => d.name === DEV) : undefined;
    eq('the scan reads the restart\'s age and its uptime before',
        s && [s.reboot_age_s !== null && s.reboot_age_s < 30, s.reboot_up_before_s, s.reboot_planned], [true, 86_400, false]);

    // PLANNED is decided when the restart is recorded: a window open now.
    const startedAgo = (await q<{ t: string }>(
        `SELECT to_char((now() AT TIME ZONE 'UTC') - interval '5 minutes', 'HH24:MI') AS t`))[0]!.t;
    const sched = await OPS.createMaintenanceSchedule('device', DEV, [1, 2, 3, 4, 5, 6, 7], startedAgo, 30, 'UTC', 'scratch', 'test');
    await poll(20, 50);
    eq('a restart inside a maintenance window is recorded as planned', (await events()).map((e) => e.planned), [false, true]);
    eq('and the device row says so', (await row()).planned, true);
    if (sched.ok && sched.rows[0]) await OPS.cancelMaintenanceSchedule(sched.rows[0].id);

    const failed = await OPS.recordDevicePoll(ID, false, null, null, null, false, null, null, null, null, null, null, null, null, null, 999);
    eq('a FAILED poll records nothing, whatever it is handed', [failed.ok, (await events()).length], [true, 2]);

    await OPS.deleteDevices([DEV]);
    eq('deleting the device takes its restarts (the cascade)', (await events()).length, 0);
}

// --- 16. acknowledgement (slice 62) ----------------------------------------------
console.log('\n16. an acknowledgement names who and why, stops renotify, and belongs to the incident:');
{
    const HOST = 'scratch-ack';
    const raise = async (kind = 'device-down', state = 'active'): Promise<string> => (await q<{ id: string }>(
        `INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, last_seen_ts,
                             notified_raise, cleared_ts)
         VALUES ($1, $2, 'crit', $3, $4, 'scratch ack', now() - interval '5 hours', now() - interval '5 hours', now(),
                 true, CASE WHEN $2 = 'cleared' THEN now() END)
         RETURNING id::text AS id`, [`${kind}:${HOST}:${Math.random()}`, state, kind, HOST]))[0]!.id;
    const owing = async (id: string): Promise<boolean> => {
        const r = await OPS.alertsOwingRenotify(1);
        if (!r.ok) throw new Error(`alertsOwingRenotify refused: ${r.reason}`);
        return r.rows.some((a) => a.id === id);
    };
    const who = async (id: string) => (await q<{ by: string | null; note: string | null; at: boolean }>(
        `SELECT acked_by AS by, ack_note AS note, acked_ts IS NOT NULL AS at FROM alerts WHERE id = $1::bigint`, [id]))[0];

    const id = await raise();
    eq('a crit raised five hours ago is owed a renotify at a one-hour interval', await owing(id), true);
    const a1 = await OPS.ackAlert(id, 'alice', 'ISP ticket 4471');
    eq('acknowledged: the row names who and the note, and the route gets the label to audit',
        [a1.ok && a1.rows[0]?.label, await who(id)], ['scratch ack', { by: 'alice', note: 'ISP ticket 4471', at: true }]);
    eq('and renotify skips it - DECISIONS-2026-09-01 ruling 2, honoured since before this slice', await owing(id), false);
    const shown = await OPS.uiAlert(id);
    eq('the alert page reads it, and the alert itself is unchanged - still active',
        shown.ok && [shown.rows[0]?.state, shown.rows[0]?.acked_by, shown.rows[0]?.ack_note], ['active', 'alice', 'ISP ticket 4471']);
    await OPS.ackAlert(id, 'bob', null);
    eq('acknowledging again replaces the who and the note', await who(id), { by: 'bob', note: null, at: true });
    const u1 = await OPS.unackAlert(id);
    eq('taken back: all three cleared, and renotify applies again', [u1.ok && u1.rows.length, await who(id), await owing(id)],
        [1, { by: null, note: null, at: false }, true]);
    const u2 = await OPS.unackAlert(id);
    eq('taking back what nobody acknowledged changes nothing', u2.ok && u2.rows.length, 0);
    await q(`UPDATE alerts SET state = 'cleared', cleared_ts = now(), clear_reason = 'recovered' WHERE id = $1::bigint`, [id]);
    const a2 = await OPS.ackAlert(id, 'alice', null);
    eq('a cleared alert cannot be acknowledged - it is history', [a2.ok && a2.rows.length, (await who(id))?.at], [0, false]);

    // A restart alert's clear is settled without an email; nothing else is.
    const restart = await raise('reboot', 'cleared');
    const down = await raise('device-down', 'cleared');
    const settled = await OPS.settleRestartClears([restart, down]);
    const flags = await q<{ c: boolean }>(
        `SELECT notified_clear AS c FROM alerts WHERE id = ANY($1::bigint[]) ORDER BY id`, [[restart, down]]);
    eq('settleRestartClears settles the restart alert\'s clear and only that',
        [settled.ok && settled.rows.map((r) => r.id), flags.map((r) => r.c)], [[restart], [true, false]]);
    await q(`DELETE FROM alerts WHERE host = $1`, [HOST]);
}

// --- 17. the device timeline (IDEAS-2026-10-15 item 4) -----------------------------
console.log('\n17. one device\'s timeline: every kind, its own rows only, newest first, audit for admins:');
{
    const DEV = 'scratch-timeline';
    const ID = '990006';
    await q(`INSERT INTO devices (id, name, host, location, application) VALUES ($1::bigint, $2, '192.0.2.6', 'Rack 9', 'App T')`, [ID, DEV]);
    await q(`INSERT INTO devices (id, name, host) VALUES (990007, 'scratch-other', '192.0.2.7')`);
    await q(`INSERT INTO entities (device_id, kind, name, code) VALUES ($1::int, 'cpu', 'cpu', 'TL01')`, [ID]);
    const ago = (min: number): string => `now() - interval '${min} minutes'`;
    const alert = (key: string, host: string, cols: string, vals: string) => q(
        `INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, last_seen_ts, code${cols})
         VALUES ($1, 'cleared', 'crit', 'cpu', $2, $1, now() - interval '3 days', now(), 'TL01'${vals})`, [key, host]);
    // One incident with all four moments, one older than the window except
    // its clear, one pending that never raised, and one on another device.
    await alert('tl-a', DEV, ', raised_ts, escalated_ts, cleared_ts, clear_reason, acked_ts, acked_by, ack_note',
        `, ${ago(120)}, ${ago(90)}, ${ago(58)}, 'normal', ${ago(100)}, 'alice', 'ticket 9'`);
    await alert('tl-c', DEV, ', raised_ts, cleared_ts, clear_reason', `, ${ago(1800)}, ${ago(1200)}, 'normal'`);
    await q(`INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, last_seen_ts)
             VALUES ('tl-pending', 'pending', 'warn', 'cpu', $1, 'never raised', now(), now())`, [DEV]);
    await alert('tl-other', 'scratch-other', ', raised_ts', `, ${ago(30)}`);
    // Its first ping (from unknown), an outage, and - 2026-10-22 - a restart
    // of RSCanvas itself, which writes up -> unknown -> up for every device.
    await q(`INSERT INTO reachability_events (device_id, ts, from_state, to_state, rtt_ms) VALUES
             ($1::bigint, ${ago(70)}, 'unknown', 'up', 0.5),
             ($1::bigint, ${ago(50)}, 'up', 'down', NULL), ($1::bigint, ${ago(49)}, 'down', 'up', 0.4),
             ($1::bigint, ${ago(40)}, 'up', 'unknown', NULL), ($1::bigint, ${ago(39)}, 'unknown', 'up', 0.4),
             (990007, ${ago(45)}, 'up', 'down', NULL)`, [ID]);
    await q(`INSERT INTO reboot_events (device_id, ts, boot_ts, up_before_s, planned)
             VALUES ($1::bigint, ${ago(179)}, ${ago(180)}, 86400, false)`, [ID]);
    await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note, created_by) VALUES
             ('device', $1, ${ago(240)}, ${ago(230)}, 'patching', 'bob'),
             ('location', 'Rack 9', ${ago(300)}, ${ago(290)}, NULL, 'bob'),
             ('device', 'scratch-other', ${ago(200)}, ${ago(190)}, NULL, 'bob')`, [DEV]);
    // A daily schedule on its application, started six hours ago (UTC):
    // exactly one occurrence falls in the last 24 hours, whatever the hour.
    const six = (await q<{ t: string }>(
        `SELECT to_char((now() AT TIME ZONE 'UTC') - interval '6 hours', 'HH24:MI') AS t`))[0]!.t;
    const sched = await OPS.createMaintenanceSchedule('application', 'App T', [1, 2, 3, 4, 5, 6, 7], six, 30, 'UTC', 'nightly', 'test');
    await q(`INSERT INTO audit (ts, actor_username, action, target, detail) VALUES
             (${ago(10)}, 'bob', 'threshold.set', $1 || '/cpu', '{}'),
             (${ago(12)}, 'bob', 'device.mute', '2 device(s)', jsonb_build_object('names', jsonb_build_array($1::text, 'x'))),
             (${ago(15)}, 'bob', 'threshold.set', 'code TL01', '{}'),
             (${ago(16)}, 'bob', 'alert.ack', $1 || ' (192.0.2.6) cpu', '{}'),
             (${ago(17)}, 'bob', 'device.mute', '1 device(s)', '{"names": ["scratch-other"]}'),
             (${ago(18)}, 'bob', 'threshold.set', 'scratch-other/cpu', '{}')`, [DEV]);

    const tl = await OPS.deviceTimeline(DEV, 24, true, 300);
    const rows = tl.ok ? tl.rows : [];
    eq('every kind, newest first, nothing of another device, no pending alert, no ack audit line',
        rows.map((r) => r.kind === 'audit' ? `audit ${String(r.data?.action)}` : r.kind),
        ['audit threshold.set', 'audit device.mute', 'audit threshold.set', 'reach', 'reach', 'alert-clear', 'reach',
            'alert-escalate', 'alert-ack', 'alert-raise', 'restart', 'maintenance', 'maintenance', 'maintenance', 'alert-clear']);
    eq('ping: the outage and the device\'s first ping, marked first; RSCanvas\'s own restart (to and from unknown) is not the device\'s',
        rows.filter((x) => x.kind === 'reach').map((x) => [x.data?.from, x.data?.to, x.data?.first]),
        [['down', 'up', false], ['up', 'down', false], ['unknown', 'up', true]]);
    const a = rows.find((r) => r.kind === 'alert-ack');
    eq('an acknowledgement carries who and the note; a clear its reason',
        [a?.data?.by, a?.data?.note, rows.find((r) => r.kind === 'alert-clear')?.data?.reason], ['alice', 'ticket 9', 'normal']);
    const r = rows.find((x) => x.kind === 'restart');
    eq('a restart sits at the time it came back, with its uptime before', [r?.data?.upBefore, r?.data?.planned], [86400, false]);
    const m = rows.filter((x) => x.kind === 'maintenance');
    const mins = (x: (typeof rows)[number]): number => Math.round((x.until!.getTime() - x.ts.getTime()) / 60_000);
    eq('windows on the device and its location, and the ONE occurrence of its application\'s schedule, each with its end',
        m.map((x) => [x.data?.scope, x.data?.repeating, mins(x)]),
        [['device', false, 10], ['location', false, 10], ['application', true, 30]]);
    eq('the older incident shows only its clear - its raise is outside the window', rows.at(-1)?.text, 'tl-c');
    const noAudit = await OPS.deviceTimeline(DEV, 24, false, 300);
    eq('without the audit permission there are no audit rows', noAudit.ok && noAudit.rows.filter((x) => x.kind === 'audit').length, 0);
    const short = await OPS.deviceTimeline(DEV, 1, true, 300);
    eq('an hour back holds only the last hour', short.ok && short.rows.map((x) => x.kind),
        ['audit', 'audit', 'audit', 'reach', 'reach', 'alert-clear']);
    const capped = await OPS.deviceTimeline(DEV, 24, true, 3);
    eq('and the limit keeps the newest', capped.ok && capped.rows.length, 3);

    if (sched.ok && sched.rows[0]) await OPS.cancelMaintenanceSchedule(sched.rows[0].id);
    await q(`DELETE FROM maintenance_windows WHERE created_by = 'bob'`);
    await q(`DELETE FROM audit WHERE actor_username = 'bob'`);
    await q(`DELETE FROM alerts WHERE host IN ($1, 'scratch-other')`, [DEV]);
    await OPS.deleteDevices([DEV, 'scratch-other']);
}

// --- 18. the availability report (sql/slice63.sql) ---------------------------------
console.log('\n18. minute probes rolled up by the hour, maintenance apart; the report from them and the sweep:');
{
    const DEV = 'scratch-avail';
    const ID = '990008';
    await q(`INSERT INTO devices (id, name, host, location) VALUES ($1::bigint, $2, '192.0.2.8', 'Closet A')`, [ID, DEV]);
    // Two whole hours, three and two hours back: 60 probes each, 2 misses in
    // the first, 5 in the second - which a device-scope window covers whole.
    const A = `date_trunc('hour', now()) - interval '3 hours'`;
    const B = `date_trunc('hour', now()) - interval '2 hours'`;
    await q(`INSERT INTO ping_samples (device_id, ts, rtt_ms)
             SELECT $1::bigint, ${A} + make_interval(mins => g), CASE WHEN g < 2 THEN NULL ELSE 0.5 END
               FROM generate_series(0, 59) g`, [ID]);
    await q(`INSERT INTO ping_samples (device_id, ts, rtt_ms)
             SELECT $1::bigint, ${B} + make_interval(mins => g), CASE WHEN g < 5 THEN NULL ELSE 0.5 END
               FROM generate_series(0, 59) g`, [ID]);
    await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note, created_by)
             VALUES ('device', $1, ${B}, ${B} + interval '1 hour', 'firmware', 'avail-test')`, [DEV]);

    const rollAll = async (): Promise<number> => {
        let chunks = 0;
        for (;;) {
            const r = await OPS.rollUpPingChunk(24, 5);
            if (!r.ok || !r.rows[0]) throw new Error(`roll-up refused: ${r.ok ? 'no row' : r.reason}`);
            chunks++;
            if (r.rows[0].caught_up || chunks > 10) return chunks;
        }
    };
    await rollAll();
    const hours = async () => q<{ h: string; p: number; m: number; pp: number; pm: number }>(
        `SELECT to_char(hour_ts, 'HH24') AS h, probes AS p, misses AS m, planned_probes AS pp, planned_misses AS pm
           FROM ping_hourly WHERE device_id = $1::bigint ORDER BY hour_ts`, [ID]);
    const first = await hours();
    eq('the first roll-up starts at the oldest probe: two hours, every probe counted, the window\'s hour planned whole',
        first.map((r) => [r.p, r.m, r.pp, r.pm]), [[60, 2, 0, 0], [60, 5, 60, 5]]);
    await q(`UPDATE job_state SET through_ts = through_ts - interval '3 hours' WHERE job = 'rollup:ping'`);
    await rollAll();
    eq('rolled again over the same hours, it rewrites them whole - nothing counted twice',
        (await hours()).map((r) => [r.p, r.m, r.pp, r.pm]), [[60, 2, 0, 0], [60, 5, 60, 5]]);

    // The sweep's transitions: one down before the period that ends ten
    // minutes in, a 30 s blip and a two-minute outage in hour A, and ten
    // minutes down inside the window in hour B.
    const LO = `(now() - interval '2 days')::date::timestamp AT TIME ZONE 'UTC'`;
    await q(`INSERT INTO reachability_events (device_id, ts, from_state, to_state) VALUES
             ($1::bigint, ${LO} - interval '1 hour', 'up', 'down'),
             ($1::bigint, ${LO} + interval '10 minutes', 'down', 'up'),
             ($1::bigint, ${A} + interval '5 minutes', 'up', 'down'),
             ($1::bigint, ${A} + interval '5 minutes 30 seconds', 'down', 'up'),
             ($1::bigint, ${A} + interval '20 minutes', 'up', 'down'),
             ($1::bigint, ${A} + interval '22 minutes', 'down', 'up'),
             ($1::bigint, ${A} + interval '40 minutes', 'up', 'degraded'),
             ($1::bigint, ${A} + interval '41 minutes', 'degraded', 'up'),
             ($1::bigint, ${B} + interval '10 minutes', 'up', 'down'),
             ($1::bigint, ${B} + interval '20 minutes', 'down', 'up')`, [ID]);
    const days = (await q<{ f: string; t: string }>(
        `SELECT to_char(now() - interval '2 days', 'YYYY-MM-DD') AS f, to_char(now(), 'YYYY-MM-DD') AS t`))[0]!;
    const frontier = (await q<{ t: Date }>(`SELECT through_ts AS t FROM job_state WHERE job = 'rollup:ping'`))[0]!.t;
    const rep = await OPS.availabilityReport(days.f, days.t, 'UTC', frontier);
    const mine = rep.ok ? rep.rows.find((r) => r.device === DEV) : undefined;
    eq('the report: both hours\' probes, the window\'s apart, two hours measured',
        mine && [Number(mine.probes), Number(mine.misses), Number(mine.planned_probes), Number(mine.planned_misses), mine.hours_measured],
        [120, 7, 60, 5, 2]);
    const expectTotal = (await q<{ n: number }>(`SELECT ceil(extract(epoch FROM $1::timestamptz - (${A})) / 3600)::int AS n`, [frontier]))[0]!.n;
    eq('and measured against the hours since it was first probed, not since the period began', mine?.hours_total, expectTotal);
    eq('outages: the one carried in from before the period and the two-minute one; the 30 s blip apart; degraded is not down',
        mine && [mine.outages, mine.blips, mine.longest_s, mine.down_s], [2, 1, 600, 750]);
    eq('the ten minutes down inside the window are planned, not an outage', mine?.planned_down_s, 600);

    // Retention never deletes a probe the roll-up has not taken.
    await q(`INSERT INTO ping_samples (device_id, ts, rtt_ms) VALUES ($1::bigint, now(), 0.5)`, [ID]);
    await q(`UPDATE job_state SET through_ts = ${B} WHERE job = 'rollup:ping'`);
    await OPS.prunePingSamples(0);
    const left = await q<{ before_b: number; after: number }>(
        `SELECT count(*) FILTER (WHERE ts < ${B})::int AS before_b, count(*) FILTER (WHERE ts >= ${B})::int AS after
           FROM ping_samples WHERE device_id = $1::bigint`, [ID]);
    eq('with the frontier at hour B, a zero-day prune takes hour A\'s probes and keeps B\'s and the new one',
        left[0], { before_b: 0, after: 61 });

    await q(`DELETE FROM maintenance_windows WHERE created_by = 'avail-test'`);
    await OPS.deleteDevices([DEV]);
    eq('deleting the device takes its hours with it (the cascade)',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ping_hourly WHERE device_id = $1::bigint`, [ID]))[0]?.n, 0);
}

// --- 19. notes (sql/slice64.sql) -------------------------------------------------
console.log('\n19. a device\'s notes are stored as written, blank is none, and the roster carries them:');
{
    const DEV = 'scratch-notes';
    await q(`INSERT INTO devices (id, name, host) VALUES (990009, $1, '192.0.2.9')`, [DEV]);
    const text = 'Owner: Jordan Kim\nAsset tag 004417';
    const w = await OPS.setDeviceNotes(DEV, `${text}\n\n  `);
    const rosterNotes = async (): Promise<string | null | undefined> => {
        const r = await OPS.uiDevices();
        return r.ok ? r.rows.find((x) => x.name === DEV)?.notes : undefined;
    };
    eq('saved with its line break, the trailing blank lines trimmed, and read back from the roster',
        [w.ok && w.rows.length, await rosterNotes()], [1, text]);
    await OPS.setDeviceNotes(DEV, '   ');
    eq('blank is none - NULL, one state', await rosterNotes(), null);
    const nobody = await OPS.setDeviceNotes('no-such-device', 'x');
    eq('a device that does not exist changes nothing', nobody.ok && nobody.rows.length, 0);
    await OPS.deleteDevices([DEV]);
}

// --- 20. change from normal (sql/slice65.sql) ---------------------------------------
console.log('\n20. change from normal: the week from the rollup, the last minutes from raw, the scan\'s judgement, and the holds:');
{
    const LOC = 'Scratch Closet';
    // Three servers and a switch in one room, and a lone server in another.
    await q(`INSERT INTO devices (id, name, host, location, stencil, last_poll_ts) VALUES
             (990020, 'scratch-tc-a', '192.0.2.20', $1, 'server', now()),
             (990021, 'scratch-tc-b', '192.0.2.21', $1, 'server', now()),
             (990022, 'scratch-tc-c', '192.0.2.22', $1, 'switch', now()),
             (990023, 'scratch-tc-d', '192.0.2.23', $1, 'server', now()),
             (990024, 'scratch-tc-lone', '192.0.2.24', 'Scratch Attic', 'server', now())`, [LOC]);
    await q(`INSERT INTO entities (id, device_id, kind, name, code, tracked) VALUES
             (990201, 990020, 'temp', 'Temp: SYSTIN', 'TCA1', true),
             (990202, 990020, 'temp', 'Temp: Package id 0', 'TCA2', true),
             (990203, 990021, 'temp', 'Temp: mlx5-pci-0100:sensor0', 'TCB1', true),
             (990204, 990022, 'temp', 'Temp: CPU temperature', 'TCC1', true),
             (990205, 990023, 'temp', 'Temp: temp1', 'TCD1', true),
             (990206, 990024, 'temp', 'Temp: AUXTIN1', 'TCL1', true),
             (990207, 990024, 'temp', 'Temp: da1', 'TCL2', false),
             (990208, 990023, 'temp', 'Temp: Module0', 'TCD2', true)`);
    // A week of hourly means: 100 hours cycling 40, 40.5, 41, 41.5 - median
    // 40.75, quartiles 40.375 and 41.125. The current hour and one eight days
    // back read 99, and must not count. The DIMM has ten hours: learning.
    await q(`INSERT INTO samples_hourly (entity_id, hour_ts, n, a0)
             SELECT e, date_trunc('hour', now()) - make_interval(hours => g + 1), 120, 40 + (g % 4) * 0.5
               FROM unnest(ARRAY[990201, 990202, 990203, 990204, 990205, 990206]) e, generate_series(0, 99) g
             UNION ALL SELECT e, date_trunc('hour', now()), 120, 99
               FROM unnest(ARRAY[990201, 990202, 990203, 990204, 990205, 990206]) e
             UNION ALL SELECT e, date_trunc('hour', now()) - interval '8 days', 120, 99
               FROM unnest(ARRAY[990201, 990202, 990203, 990204, 990205, 990206]) e
             UNION ALL SELECT 990208, date_trunc('hour', now()) - make_interval(hours => g + 1), 120, 40
               FROM generate_series(0, 9) g
             UNION ALL SELECT 990207, date_trunc('hour', now()) - make_interval(hours => g + 1), 120, 40
               FROM generate_series(0, 99) g`);
    // An untracked sensor's row from when it was tracked: the refresh drops it.
    await q(`INSERT INTO temp_baselines (entity_id, base_ts, hours, med, q1, q3)
             VALUES (990207, now() - interval '1 day', 100, 40, 39, 41)`);
    const ref = await OPS.refreshTempBaselines(7);
    eq('the refresh runs and drops at least the stale row', ref.ok && (ref.rows[0]?.dropped ?? 0) >= 1, true);
    const base = await q<{ id: number; hours: number; med: number; q1: number; q3: number }>(`
        SELECT entity_id AS id, hours, med, q1, q3 FROM temp_baselines
         WHERE entity_id BETWEEN 990201 AND 990208 ORDER BY entity_id`);
    const b1 = base.find((x) => x.id === 990201);
    eq('a tracked temperature\'s week: 100 hours, median 40.75, quartiles 40.375 / 41.125 - the current hour and day 8 left out',
        b1 && [b1.hours, near(b1.med, 40.75), near(b1.q1, 40.375), near(b1.q3, 41.125)], [100, true, true, true]);
    eq('every tracked temperature gets one, work-driven too (including counts from the next scan)',
        base.map((x) => x.id), [990201, 990202, 990203, 990204, 990205, 990206, 990208]);
    eq('the learning DIMM is kept with its ten hours', base.find((x) => x.id === 990208)?.hours, 10);

    // The last 20 minutes at 30 s: A's board at 60 (a dead fan), B's NIC and
    // C's switch chip 4 C warm for the last ten (the room), D at its week, A's
    // CPU at 90 (work), the lone server's board at 60.
    await q(`INSERT INTO samples (entity_id, ts, v0)
             SELECT e, now() - make_interval(secs => g * 30 + 5),
                    CASE e WHEN 990201 THEN 60 WHEN 990202 THEN 90 WHEN 990206 THEN 60 WHEN 990205 THEN 40.75
                           WHEN 990203 THEN CASE WHEN g < 20 THEN 45 ELSE 40.75 END
                           WHEN 990204 THEN CASE WHEN g < 20 THEN 44.5 ELSE 40.75 END END
               FROM unnest(ARRAY[990201, 990202, 990203, 990204, 990205, 990206]) e, generate_series(0, 39) g`);
    const rec = await OPS.tempChangeRecent([990203], 600, 1200);
    eq('the recent read: B\'s last 10 minutes are 20 readings at 45, its last 20 are 40 with median 42.875',
        rec.ok && rec.rows.map((r) => [r.n10, r.r10, r.n20, r.r20]), [[20, 45, 40, 42.875]]);

    const judge = async (cfg = DEFAULT_RULES) => {
        const all = await changeScan(cfg);
        return Object.fromEntries(all.filter((c) => /TC[A-Z]\d$|Scratch/.test(c.key))
            .map((c) => [c.key, [c.severity, c.frozen, c.value]]));
    };
    eq('THE SCAN: A\'s board and the lone board raise; B, C and D read normal; the room of four raises on three; the CPU, the learning DIMM and the untracked disk take no part; a room of one is not a room',
        await judge(), {
            'change:TCA1': ['warn', false, 19.3], 'change:TCB1': [null, false, 2.1], 'change:TCC1': [null, false, 1.9],
            'change:TCD1': [null, false, 0], 'change:TCL1': ['warn', false, 19.3],
            [`temp-room:location:${LOC}`]: ['warn', false, 3.8],
        });
    const room = (await changeScan(DEFAULT_RULES)).find((c) => c.key === `temp-room:location:${LOC}`);
    eq('the room\'s label names the three, warmest first', room?.label,
        `${LOC} (location): 3 of 4 devices warmer than their week - scratch-tc-a, scratch-tc-b, scratch-tc-c`);
    await q(`UPDATE devices SET status = 'down' WHERE id = 990021`);
    const down = await judge();
    eq('B down: its own condition freezes, and the room - three judged, two warm - reads normal',
        [down['change:TCB1'], down[`temp-room:location:${LOC}`]], [[null, true, null], [null, false, 0]]);
    await q(`UPDATE devices SET status = 'up', alerts_muted = true WHERE id IN (990021, 990020)`);
    const muted = await judge();
    eq('A and B muted: nothing of theirs, and a room of two - C and D, one warm - reads normal',
        [muted['change:TCA1'], muted['change:TCB1'], muted[`temp-room:location:${LOC}`]], [undefined, undefined, [null, false, 0]]);
    await q(`UPDATE devices SET alerts_muted = false WHERE id IN (990021, 990020)`);
    const included = await judge({ ...DEFAULT_RULES, overrides: [{ scope: 'code', code: 'TCA2', kind: 'temp-change', enabled: true }] });
    eq('A\'s CPU included on its card: read, and +49 C raises', included['change:TCA2'], ['warn', false, 49.3]);

    const shown = await OPS.uiDeviceEntities('scratch-tc-a');
    const card = shown.ok ? shown.rows.find((r) => r.code === 'TCA1') : undefined;
    eq('the device page reads the week and the stencil with the entities - no extra query',
        card && [card.base_hours, card.base_med, card.stencil], [100, 40.75, 'server']);

    // The holds, on alert rows as the scan would write them.
    const alert = async (key: string, kind: string, host: string | null, code: string | null): Promise<string> => (await q<{ id: string }>(
        `INSERT INTO alerts (alert_key, state, severity, kind, host, code, label, first_breach_ts, raised_ts, last_seen_ts)
         VALUES ($1, 'active', 'warn', $2, $3, $4, 'scratch change', now() - interval '10 minutes', now() - interval '9 minutes', now())
         RETURNING id::text AS id`, [key, kind, host, code]))[0]!.id;
    const roomId = await alert(`temp-room:location:${LOC}`, 'temp-room', null, null);
    const memberId = await alert('change:TCA1', 'temp-change', 'scratch-tc-a', 'TCA1');
    const loneId = await alert('change:TCL1', 'temp-change', 'scratch-tc-lone', 'TCL1');
    const flags = async (id: string) => {
        const r = await OPS.getAlert(id);
        const a = r.ok ? r.rows[0] : undefined;
        return a && [a.in_maintenance, a.under_policy, a.in_group, a.group_overlap];
    };
    eq('a sensor in a room whose alert is open is HELD; one in another room is not',
        [(await flags(memberId))?.[2], (await flags(loneId))?.[2]], [true, false]);
    await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note, created_by)
             VALUES ('location', $1, now() - interval '1 minute', now() + interval '1 hour', 'closet work', 'tc-test')`, [LOC]);
    eq('a window on the location holds the room\'s alert, and not the attic\'s sensor',
        [(await flags(roomId))?.[0], (await flags(loneId))?.[0]], [true, false]);
    await q(`DELETE FROM maintenance_windows WHERE created_by = 'tc-test'`);
    await q(`INSERT INTO notify_policy (scope, target, note, created_by) VALUES ('location', $1, NULL, 'tc-test')`, [LOC]);
    eq('a policy on the location covers the room\'s alert', (await flags(roomId))?.[1], true);
    await q(`DELETE FROM notify_policy WHERE created_by = 'tc-test'`);
    eq('with both gone, the room\'s alert is held by nothing', await flags(roomId), [false, false, false, false]);
    await q(`UPDATE alerts SET state = 'cleared', cleared_ts = now() - interval '5 minutes' WHERE id = $1::bigint`, [roomId]);
    eq('the room cleared five minutes ago: its member is still held - a cooling room clears before its sensors do',
        (await flags(memberId))?.[2], true);
    await q(`UPDATE alerts SET cleared_ts = now() - interval '25 minutes' WHERE id = $1::bigint`, [roomId]);
    eq('...and released once a sensor window has passed: still hot then is its own fault', (await flags(memberId))?.[2], false);
    await q(`UPDATE alerts SET state = 'active', cleared_ts = NULL WHERE id = $1::bigint`, [roomId]);
    await q(`UPDATE alerts SET state = 'cleared', cleared_ts = now() WHERE id = $1::bigint`, [memberId]);
    eq('a held sensor\'s clear overlapped its room\'s alert - settled with it, no email for a raise nobody got',
        (await flags(memberId))?.[3], true);
    await q(`DELETE FROM alerts WHERE id = ANY($1::bigint[])`, [[roomId, memberId, loneId]]);

    await OPS.deleteDevices(['scratch-tc-a', 'scratch-tc-b', 'scratch-tc-c', 'scratch-tc-d', 'scratch-tc-lone']);
    eq('deleting the devices takes their weeks (the cascade)',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM temp_baselines WHERE entity_id BETWEEN 990201 AND 990208`))[0]?.n, 0);
}

// --- 21. what a device is, and when that changes (sql/slice66.sql) ---------------------
console.log('\n21. the identity is stored by the poll write, and a change from one known value to another is recorded:');
{
    const DEV = 'scratch-ident';
    const ID = '990006';
    await q(`INSERT INTO devices (id, name, host) VALUES ($1::bigint, $2, '192.0.2.6')`, [ID, DEV]);
    const ident = (o: Partial<{ sysObjectId: string; osVersion: string; hwModel: string; fwVersion: string; fwUpgrade: string }>) => ({
        sysObjectId: null, osVersion: null, hwModel: null, fwVersion: null, fwUpgrade: null, serial: null, ...o,
    });
    const poll = (ok: boolean, identity: ReturnType<typeof ident> | null, os: string | null,
        descr = 'RouterOS CRS354-48G-4S+2Q+') => OPS.recordDevicePoll(
        ID, ok, null, descr, null, false, null, null, null, 1000, null, null, null, null, null, null,
        identity, os);
    const changes = async () => q<{ field: string; old_value: string; new_value: string; planned: boolean }>(
        `SELECT field, old_value, new_value, planned FROM device_changes WHERE device_id = $1::bigint ORDER BY id`, [ID]);
    const row = async () => (await q<Record<string, unknown>>(
        `SELECT sys_object_id, os_version, hw_model, fw_version, fw_upgrade, os_summary,
                identity_ts IS NOT NULL AS read, change_seen_ts IS NOT NULL AS changed, change_planned
           FROM devices WHERE id = $1::bigint`, [ID]))[0]!;

    await poll(true, ident({ sysObjectId: '1.3.6.1.4.1.14988.1', osVersion: '7.20.6', hwModel: 'CRS354-48G-4S+2Q+',
        fwVersion: '7.7', fwUpgrade: '7.20.6' }), 'RouterOS 7.20.6');
    eq('the first read is stored, and a first value is no change', [await row(), (await changes()).length], [{
        sys_object_id: '1.3.6.1.4.1.14988.1', os_version: '7.20.6', hw_model: 'CRS354-48G-4S+2Q+', fw_version: '7.7',
        fw_upgrade: '7.20.6', os_summary: 'RouterOS 7.20.6', read: true, changed: false, change_planned: null,
    }, 0]);
    await poll(true, null, 'RouterOS 7.20.6');
    eq('a poll with no identity read keeps every stored value, and records nothing',
        [(await row()).hw_model, (await row()).fw_version, (await changes()).length], ['CRS354-48G-4S+2Q+', '7.7', 0]);
    await poll(true, ident({}), 'RouterOS 7.20.6');
    eq('a read that answered nothing (all null) is not a change either', (await changes()).length, 0);

    await poll(true, ident({ sysObjectId: '1.3.6.1.4.1.14988.1', osVersion: '7.24.5', hwModel: 'CRS354-48G-4S+2Q+',
        fwVersion: '7.24.5', fwUpgrade: '7.24.5' }), 'RouterOS 7.24.5 (stable)');
    eq('an upgrade: the OS and the boot firmware each recorded, old and new, not planned',
        (await changes()).map((c) => [c.field, c.old_value, c.new_value, c.planned]),
        [['os', 'RouterOS 7.20.6', 'RouterOS 7.24.5 (stable)', false], ['firmware', '7.7', '7.24.5', false]]);
    eq('and the device row carries it for the scan', [(await row()).changed, (await row()).change_planned], [true, false]);

    // BETTER WORDS ARE NOT A CHANGE (2026-10-21): the same report, worded
    // differently by a later release - as the ISR rule's fix rewords IOS to
    // IOS-XE on every such router - is stored, and nothing is recorded.
    await poll(true, null, 'RouterOS 7.24.5 (stable channel)');
    eq('the same report in new words: stored, not recorded',
        [(await row()).os_summary, (await changes()).length], ['RouterOS 7.24.5 (stable channel)', 2]);
    await poll(true, null, 'RouterOS 7.24.5 (stable)');
    eq('...and back, the same', [(await row()).os_summary, (await changes()).length], ['RouterOS 7.24.5 (stable)', 2]);
    await poll(true, ident({ hwModel: 'CRS354-48G-4S+2Q+ (refurb)' }), 'RouterOS 7.24.5 (stable)');
    eq('a model read differently with the description and object ID unmoved: stored, not recorded (the price)',
        [(await row()).hw_model, (await changes()).length], ['CRS354-48G-4S+2Q+ (refurb)', 2]);

    const failed = await poll(false, ident({ hwModel: 'SOMETHING-ELSE' }), 'Something else');
    eq('a FAILED poll records no change and keeps the OS words', [failed.ok, (await changes()).length, (await row()).os_summary],
        [true, 2, 'RouterOS 7.24.5 (stable)']);
    await q(`UPDATE devices SET hw_model = 'CRS354-48G-4S+2Q+' WHERE id = $1::bigint`, [ID]);

    const scan = await OPS.alertScanDevices(5);
    const s = scan.ok ? scan.rows.find((d) => d.name === DEV) : undefined;
    eq('the scan reads the change\'s age and what changed, in words',
        s && [s.change_age_s !== null && s.change_age_s < 30, s.change_planned, s.change_text],
        [true, false, 'OS RouterOS 7.20.6 -> RouterOS 7.24.5 (stable); boot firmware 7.7 -> 7.24.5']);

    // PLANNED, as for a restart: a window open on the device when it was recorded.
    const startedAgo = (await q<{ t: string }>(
        `SELECT to_char((now() AT TIME ZONE 'UTC') - interval '5 minutes', 'HH24:MI') AS t`))[0]!.t;
    const sched = await OPS.createMaintenanceSchedule('device', DEV, [1, 2, 3, 4, 5, 6, 7], startedAgo, 30, 'UTC', 'scratch', 'test');
    await poll(true, ident({ hwModel: 'CRS354-48G-4S+2Q+ (rev 2)' }), 'RouterOS 7.24.5 (stable)', 'RouterOS CRS354-48G-4S+2Q+ (rev 2)');
    eq('a part swapped inside a maintenance window - its description moved - is recorded as planned',
        (await changes()).slice(-1).map((c) => [c.field, c.new_value, c.planned]), [['hardware', 'CRS354-48G-4S+2Q+ (rev 2)', true]]);
    eq('and the device row says so', (await row()).change_planned, true);
    if (sched.ok && sched.rows[0]) await OPS.cancelMaintenanceSchedule(sched.rows[0].id);

    // A runaway agent - a description that changes every poll - is held to
    // twenty rows a field a day.
    for (let i = 0; i < 25; i++) await poll(true, null, `Flapping OS ${i}`, `Flapping agent ${i}`);
    eq('twenty rows a field a day, then nothing more for that field',
        (await changes()).filter((c) => c.field === 'os').length, 20);

    const tl = await OPS.deviceTimeline(DEV, 24, false, 300);
    const ch = tl.ok ? tl.rows.filter((r) => r.kind === 'change') : [];
    eq('the timeline carries every change with its old and new', [ch.length, ch.some((r) => r.text === 'firmware'
        && (r.data as { old?: string; new?: string } | null)?.old === '7.7' && (r.data as { new?: string } | null)?.new === '7.24.5')],
    [22, true]);

    // A change alert's clear is settled without an email, as a restart's is.
    const [a] = await q<{ id: string }>(`INSERT INTO alerts (alert_key, state, severity, kind, host, label,
                                                             first_breach_ts, raised_ts, cleared_ts, last_seen_ts, notified_raise)
        VALUES ($2, 'cleared', 'warn', 'device-change', $1, 'scratch change',
                now() - interval '32 minutes', now() - interval '31 minutes', now(), now(), true)
        RETURNING id::text AS id`, [DEV, `devchange:${DEV}`]);
    const settled = await OPS.settleRestartClears([a!.id]);
    eq('a change alert\'s clear is settled: no email', settled.ok && settled.rows.map((r) => r.id), [a!.id]);
    await q(`DELETE FROM alerts WHERE id = $1::bigint`, [a!.id]);

    await OPS.deleteDevices([DEV]);
    eq('deleting the device takes its change record (the cascade)', (await changes()).length, 0);

    // A VERSION READ FOR THE FIRST TIME IS NOT A MOVE (2026-11-14). A device
    // already on record under its agent's one-word description; then a
    // release that reads its family's version and has words for it - new
    // words and a first version on the same poll, the agent having said
    // nothing new. Then the version really moves.
    const ISS = 'scratch-ident-iss';
    const IID = '990008';
    await q(`INSERT INTO devices (id, name, host) VALUES ($1::bigint, $2, '192.0.2.8')`, [IID, ISS]);
    const ipoll = (identity: ReturnType<typeof ident> | null, os: string) => OPS.recordDevicePoll(
        IID, true, null, 'SNMPV2', null, false, null, null, null, 1000, null, null, null, null, null, null, identity, os);
    const ichanges = async () => q<{ field: string; old_value: string; new_value: string }>(
        `SELECT field, old_value, new_value FROM device_changes WHERE device_id = $1::bigint ORDER BY id`, [IID]);
    const irow = async () => (await q<Record<string, unknown>>(
        `SELECT os_version, hw_model, os_summary, change_seen_ts IS NOT NULL AS changed FROM devices WHERE id = $1::bigint`, [IID]))[0]!;
    await ipoll(ident({ sysObjectId: '1.3.6.1.2.1', hwModel: 'QSW-M408-4C' }), 'SNMPV2');
    await ipoll(ident({ sysObjectId: '1.3.6.1.2.1', hwModel: 'QSW-M408-4C', osVersion: '6.7.2' }), 'Aricent ISS (firmware 6.7.2)');
    eq('new words and a first version on one poll, the agent\'s report unmoved: stored, nothing recorded, no change for the scan',
        [await irow(), (await ichanges()).length],
        [{ os_version: '6.7.2', hw_model: 'QSW-M408-4C', os_summary: 'Aricent ISS (firmware 6.7.2)', changed: false }, 0]);
    await ipoll(ident({ sysObjectId: '1.3.6.1.2.1', hwModel: 'QSW-M408-4C', osVersion: '6.7.2' }), 'Aricent ISS (firmware 6.7.2)');
    eq('the same read again: nothing', (await ichanges()).length, 0);
    await ipoll(ident({ sysObjectId: '1.3.6.1.2.1', hwModel: 'QSW-M408-4C', osVersion: '6.8.0' }), 'Aricent ISS (firmware 6.8.0)');
    eq('a version that replaces a stored one, with the description and object ID unmoved: recorded',
        [(await ichanges()).map((c) => [c.field, c.old_value, c.new_value]), (await irow()).changed],
        [[['os', 'Aricent ISS (firmware 6.7.2)', 'Aricent ISS (firmware 6.8.0)']], true]);
    await OPS.deleteDevices([ISS]);
}

// --- 22. removing a stale interface (2026-10-19) ------------------------------------
console.log('\n22. a stale interface can be removed, with its history and its own rules; a live one cannot:');
{
    const DEV = 'scratch-rmif';
    await q(`INSERT INTO devices (id, name, host) VALUES (990007, $1, '192.0.2.7')`, [DEV]);
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, lv_ts, lv_stale_since) VALUES
             (990301, 990007, 'if', '7', 'bonding2', 'SRM1', true, now() - interval '2 hours', now() - interval '90 minutes'),
             (990302, 990007, 'if', '8', 'sfp-sfpplus1', 'SRM2', true, now(), NULL)`);
    await q(`INSERT INTO threshold_overrides (kind, host, code, warn, crit, enabled, note) VALUES
             ('if-down', NULL, 'SRM1', NULL, NULL, false, 'scratch'), ('if-util', NULL, 'SRM1', 70, 90, true, 'scratch'),
             ('if-down', NULL, 'SRM2', NULL, NULL, false, 'scratch')`);
    const live = await OPS.removeStaleInterface(DEV, 'SRM2');
    eq('a port the device still reports is refused, and stays', [live.ok && live.rows.map((r) => [r.name, r.stale, r.removed]),
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE id = 990302`))[0]?.n], [[['sfp-sfpplus1', false, false]], 1]);
    const gone = await OPS.removeStaleInterface(DEV, 'SRM1');
    eq('a stale one goes, with its two rule rows', gone.ok && gone.rows.map((r) => [r.name, r.stale, r.removed, r.rules]),
        [['bonding2', true, true, 2]]);
    eq('its hourly history is queued for the purge, as a deleted device\'s is',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM rollup_purge WHERE entity_id = 990301`))[0]?.n, 1);
    eq('the live port\'s rule is untouched', (await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM threshold_overrides WHERE code = 'SRM2'`))[0]?.n, 1);
    const none = await OPS.removeStaleInterface(DEV, 'SRM1');
    eq('asked again: no such interface, nothing done', none.ok && none.rows.length, 0);
    await q(`DELETE FROM threshold_overrides WHERE note = 'scratch'`);
    await q(`DELETE FROM rollup_purge WHERE entity_id = 990301`);
    await OPS.deleteDevices([DEV]);
}

// --- 23. disks that trade indexes move together (2026-10-22) --------------------------
console.log('\n23. a re-pin plan lands whole - a swap past the unique index - or not at all:');
{
    const DEV = 'scratch-swap';
    await q(`INSERT INTO devices (id, name, host) VALUES (990008, $1, '192.0.2.8')`, [DEV]);
    const fx = (i: number): string => JSON.stringify({ style: 'hr-storage', allocUnits: 4096,
        usedOid: `1.3.6.1.2.1.25.2.3.1.6.${i}`, sizeOid: `1.3.6.1.2.1.25.2.3.1.5.${i}` });
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, extra) VALUES
             (990401, 990008, 'fs', '52', '/mnt/models', 'SWP1', true, $1::jsonb),
             (990402, 990008, 'fs', '53', '/boot/efi', 'SWP2', true, $2::jsonb),
             (990403, 990008, 'fs', '37', '/', 'SWP3', true, $3::jsonb)`, [fx(52), fx(53), fx(37)]);
    const pins = async () => (await q<{ name: string; snmp_index: string | null; used: string }>(
        `SELECT name, snmp_index, extra->>'usedOid' AS used FROM entities WHERE device_id = 990008 ORDER BY id`))
        .map((r) => [r.name, r.snmp_index, r.used.split('.').pop()]);
    const swap = await OPS.repinSensors('990008', [
        { id: '990401', snmpIndex: '53', extra: fx(53) }, { id: '990402', snmpIndex: '52', extra: fx(52) }]);
    eq('the swap lands: both rows pinned, past the unique index a row-at-a-time write trips',
        [swap.ok && swap.rows.map((r) => r.id).sort(), await pins()],
        [['990401', '990402'], [['/mnt/models', '53', '53'], ['/boot/efi', '52', '52'], ['/', '37', '37']]]);
    // A lost race: one row's target is held by a row the plan did not move.
    const raced = await OPS.repinSensors('990008', [
        { id: '990401', snmpIndex: '52', extra: fx(52) }, { id: '990402', snmpIndex: '37', extra: fx(37) }]);
    eq('a plan that cannot land whole lands not at all - nothing parked, nothing half-moved',
        [raced.ok && raced.rows.length, await pins()],
        [0, [['/mnt/models', '53', '53'], ['/boot/efi', '52', '52'], ['/', '37', '37']]]);
    const other = await OPS.repinSensors('990008', [{ id: '990403', snmpIndex: '99', extra: fx(99) }].map((m) => ({ ...m, id: '1' })));
    eq('a row of another device is never touched', other.ok && other.rows.length, 0);
    // The counted CPU (2026-10-25): its name rides the same write, and a move
    // that names nothing keeps the row's own.
    const cx = (n: number): string => JSON.stringify({ style: 'gauge-avg',
        oids: Array.from({ length: n }, (_, i) => `1.3.6.1.2.1.25.3.3.1.2.${196608 + i}`) });
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, extra)
             VALUES (990404, 990008, 'cpu', 'cpu', 'CPU (4 cores)', 'SWP4', true, $1::jsonb)`, [cx(10)]);
    const cpuName = async () => (await q<{ name: string; n: number }>(
        `SELECT name, jsonb_array_length(extra->'oids') AS n FROM entities WHERE id = 990404`)).map((r) => [r.name, r.n]);
    const renamed = await OPS.repinSensors('990008', [{ id: '990404', snmpIndex: 'cpu', extra: cx(10), name: 'CPU (10 cores)' }]);
    eq('a stale count is renamed in the re-pin\'s own write, code and index kept',
        [renamed.ok && renamed.rows.length, await cpuName(),
            (await q<{ code: string; snmp_index: string }>(`SELECT code, snmp_index FROM entities WHERE id = 990404`))[0]],
        [1, [['CPU (10 cores)', 10]], { code: 'SWP4', snmp_index: 'cpu' }]);
    await OPS.repinSensors('990008', [{ id: '990404', snmpIndex: 'cpu', extra: cx(12) }]);
    eq('a re-pin that names nothing keeps the name', await cpuName(), [['CPU (10 cores)', 12]]);
    await OPS.deleteDevices([DEV]);
}

// --- 24. a raw bucket's worst (2026-10-22) -------------------------------------------
console.log('\n24. a raw history bucket carries its average and its worst:');
{
    const DEV = 'scratch-worst';
    await q(`INSERT INTO devices (id, name, host) VALUES (990009, $1, '192.0.2.9')`, [DEV]);
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked) VALUES
             (990501, 990009, 'if', '1', 'ether1', 'WST1', true)`);
    await q(`INSERT INTO samples (entity_id, ts, status, v0, v1) VALUES
             (990501, date_trunc('hour', now()) - interval '50 minutes', 1, 10e6, 1e6),
             (990501, date_trunc('hour', now()) - interval '49 minutes', 1, 30e6, 3e6)`);
    const from = new Date(Date.now() - 3 * 3600_000);
    const h = await OPS.entityHistoryRaw('WST1', 3600, from, new Date());
    eq('two readings in one bucket: the mean and, beside it, the worst of each direction',
        h.ok && h.rows.map((r) => [r.v0, r.m0, r.v1, r.m1]), [[20e6, 30e6, 2e6, 3e6]]);
    await OPS.deleteDevices([DEV]);
}

// --- 25. a board divided by the other axis (sql/slice67.sql) ---------------------------
console.log('\n25. a team board\'s grid divided by its groups, or by where its devices are:');
{
    const DEVS = ['scratch-srv', 'scratch-web', 'scratch-web-nowhere', 'scratch-stray'];
    await q(`INSERT INTO devices (id, name, host, location, application) VALUES
             (990010, 'scratch-srv', '192.0.2.10', 'HQ', 'Servers'),
             (990011, 'scratch-web', '192.0.2.11', 'Cloud', 'Web'),
             (990012, 'scratch-web-nowhere', '192.0.2.12', NULL, 'Web'),
             (990013, 'scratch-stray', '192.0.2.13', 'HQ', 'Network')`);
    const made = await OPS.createBoard('scratch-team', 'wall', null, 'application', ['Servers', 'Web']);
    const id = made.ok ? String(made.rows[0]?.id) : '0';
    await OPS.rawSetBoardDoc(id, JSON.stringify({ shapes: generatedShapes(DEVS) }));
    const sections = async () => {
        const p = await OPS.boardProjection(id);
        const shapes = (p.ok ? p.rows[0]?.shapes : []) as Array<{ label: string; section?: string }>;
        return Object.fromEntries(shapes.map((s) => [s.label, s.section ?? null]));
    };
    const grid = await OPS.setBoardGrid(id, 0, JSON.stringify(['cpu']));
    eq('a grid set without a section axis follows the board\'s groups; a stray from another group trails',
        [grid.ok && grid.rows[0]?.section_axis, await sections()],
        [null, { 'scratch-srv': 'Servers', 'scratch-web': 'Web', 'scratch-web-nowhere': 'Web', 'scratch-stray': null }]);
    const byWhere = await OPS.setBoardGrid(id, 0, null, { axis: 'location' });
    eq('divided by location: each tile its own location, the stray too; no location trails',
        [byWhere.ok && byWhere.rows[0]?.section_axis, await sections()],
        ['location', { 'scratch-srv': 'HQ', 'scratch-web': 'Cloud', 'scratch-web-nowhere': null, 'scratch-stray': 'HQ' }]);
    const untouched = await OPS.setBoardGrid(id, 0, JSON.stringify(['cpu', 'mem']));
    eq('a later grid save that does not say leaves the division alone',
        untouched.ok && untouched.rows[0]?.section_axis, 'location');
    const own = await OPS.setBoardGrid(id, 0, null, { axis: 'application' });
    eq('naming the board\'s own axis is stored as following its groups',
        [own.ok && own.rows[0]?.section_axis, (await sections())['scratch-srv']], [null, 'Servers']);
    await OPS.deleteBoard(id);
    await OPS.deleteDevices(DEVS);
}

// --- 26. outside targets measured by loss (sql/slice68.sql) ----------------------------
console.log('\n26. an outside target: its setting, its loss, its minute rows and their hour:');
{
    const DEV = 'scratch-outside';
    const ID = '990020';
    // Ping-only, as production's outside targets are: the alert scan reads
    // a device that is ping-only or has been polled.
    await q(`INSERT INTO devices (id, name, host, snmp_enabled) VALUES ($1::bigint, $2, '203.0.113.7', false)`, [ID, DEV]);
    const setting = async () => (await q<{ s: string }>(`SELECT reach_outside AS s FROM devices WHERE id = $1::bigint`, [ID]))[0]?.s;
    eq('a device starts on auto (by its address)', await setting(), 'auto');
    const odd = await db.query(`UPDATE devices SET reach_outside = 'maybe' WHERE id = 990020`).then(() => 'stored', (e: { code?: string }) => e.code);
    eq('anything but auto, yes or no is refused by the column', odd, '23514');
    const set = await OPS.setDeviceOutside(DEV, 'yes');
    eq('the setter writes yes', [set.ok && set.rows.length, await setting()], [1, 'yes']);

    const w1 = await OPS.recordPingLoss([ID], [16.7]);
    const w2 = await OPS.recordPingLoss([ID], [16.71]);
    const w3 = await OPS.recordPingLoss([ID], [null]);
    eq('the live loss is written, the same tenth writes nothing, and NULL clears it',
        [w1.ok && w1.rowCount, w2.ok && w2.rowCount, w3.ok && w3.rowCount], [1, 0, 1]);
    await OPS.recordPingLoss([ID], [16.7]);

    await OPS.recordReachTransitions([ID], ['degraded'], [31.5], [16.7]);
    const ev = await q<{ s: string; l: number }>(`SELECT to_state AS s, loss_pct AS l FROM reachability_events WHERE device_id = $1::bigint`, [ID]);
    eq('the transition carries its loss for the timeline', ev.map((r) => [r.s, Math.round(r.l * 10) / 10]), [['degraded', 16.7]]);
    const tl = await OPS.deviceTimeline(DEV, 1, false, 50);
    const reachRow = tl.ok ? tl.rows.find((r) => r.kind === 'reach') : undefined;
    eq('the timeline row says so', reachRow && Math.round(Number((reachRow.data as { loss: number }).loss) * 10) / 10, 16.7);

    // Four minute rows of 30 pings: the two newest lost 6 each - 12 of 120.
    await q(`INSERT INTO ping_samples (device_id, ts, rtt_ms, sent, lost)
             SELECT $1::bigint, now() - make_interval(mins => g), 30, 30, CASE WHEN g <= 2 THEN 6 ELSE 0 END
               FROM generate_series(1, 4) g`, [ID]);
    const scan = await OPS.alertScanDevices(5);
    const mine = scan.ok ? scan.rows.find((r) => r.name === DEV) : undefined;
    eq('the alert scan reads its loss over five minutes from the rows\' own counts: 10%',
        mine && Math.round((mine.ping_loss_pct ?? -1) * 10) / 10, 10);
    const series = await OPS.pingSeries(DEV, 1, 3600);
    const bucket = series.ok ? series.rows.reduce((a, r) => [a[0]! + (r.sent ?? 0), a[1]! + (r.lost ?? 0)], [0, 0]) : null;
    eq('the latency chart\'s series carries the counts its loss comes from', bucket, [120, 12]);
    await OPS.recordPingLoss([ID], [null]);
    const scan2 = await OPS.alertScanDevices(5);
    const mine2 = scan2.ok ? scan2.rows.find((r) => r.name === DEV) : undefined;
    eq('a device with no live loss (not an outside target) reads none', mine2?.ping_loss_pct ?? null, null);

    // The hourly roll-up sums them (roll_up_ping_chunk, sql/slice63.sql).
    const H = `date_trunc('hour', now()) - interval '4 hours'`;
    await q(`INSERT INTO ping_samples (device_id, ts, rtt_ms, sent, lost)
             SELECT $1::bigint, ${H} + make_interval(mins => g), CASE WHEN g = 7 THEN NULL ELSE 30 END,
                    30, CASE WHEN g = 7 THEN 30 WHEN g < 7 THEN 3 ELSE 0 END
               FROM generate_series(0, 59) g`, [ID]);
    await q(`UPDATE job_state SET through_ts = ${H} WHERE job = 'rollup:ping'`);
    for (let i = 0; i < 10; i++) {
        const r = await OPS.rollUpPingChunk(24, 5);
        if (!r.ok || !r.rows[0] || r.rows[0].caught_up) break;
    }
    const hour = await q<{ p: number; m: number; s: number; l: number }>(
        `SELECT probes AS p, misses AS m, sent AS s, lost AS l FROM ping_hourly WHERE device_id = $1::bigint AND hour_ts = ${H}`, [ID]);
    eq('the hour keeps its pings sent and lost; only the silent minute is a miss for availability',
        hour.map((r) => [r.p, r.m, r.s, r.l]), [[60, 1, 1800, 51]]);
    await OPS.deleteDevices([DEV]);
}

// --- 27. degraded on Device health (2026-10-24) ------------------------------------------
console.log('\n27. Device health counts the up-but-troubled apart, and the columns add up:');
{
    // Ping-only, so reach is the status: clean, alerting, slow ping, down, and transient.
    await q(`INSERT INTO devices (id, name, host, location, snmp_enabled, reach_state, transient) VALUES
             (990030, 'scratch-clean',    '192.0.2.30', 'Scratch Bay', false, 'up', false),
             (990031, 'scratch-alerting', '192.0.2.31', 'Scratch Bay', false, 'up', false),
             (990032, 'scratch-slow',     '192.0.2.32', 'Scratch Bay', false, 'degraded', false),
             (990033, 'scratch-down',     '192.0.2.33', 'Scratch Bay', false, 'down', false),
             (990034, 'scratch-laptop',   '192.0.2.34', 'Scratch Bay', false, 'down', true),
             (990035, 'scratch-cleared',  '192.0.2.35', 'Scratch Bay', false, 'up', false)`);
    await q(`INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, last_seen_ts) VALUES
             ('scratch:a1', 'active', 'warn', 'cpu', 'scratch-alerting', 'cpu', now(), now(), now()),
             ('scratch:a2', 'active', 'crit', 'disk', 'scratch-alerting', 'disk', now(), now(), now())`);
    await q(`INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, last_seen_ts, cleared_ts) VALUES
             ('scratch:a3', 'cleared', 'warn', 'cpu', 'scratch-cleared', 'cpu', now(), now(), now(), now())`);
    const g = await OPS.groupHealth();
    const bay = g.ok ? g.rows.find((r) => r.axis === 'location' && r.value === 'Scratch Bay') : undefined;
    eq('one clean, two degraded (two alerts on one device count it once; a slow ping), one down; a cleared alert and a transient device count nothing',
        bay && [bay.up, bay.degraded, bay.down, bay.other], [2, 2, 1, 0]);
    await q(`DELETE FROM alerts WHERE alert_key LIKE 'scratch:a%'`);
    await OPS.deleteDevices(['scratch-clean', 'scratch-alerting', 'scratch-slow', 'scratch-down', 'scratch-laptop', 'scratch-cleared']);
}

// --- 28. what a wall shows by default, and GPUs on it (sql/slice69.sql) ------------------
console.log('\n28. a board\'s shown-by-default fields, and a device\'s GPU loads, through the projection:');
{
    const DEV = 'scratch-gpu';
    const ID = '990040';
    await q(`INSERT INTO devices (id, name, host) VALUES ($1::bigint, $2, '192.0.2.40')`, [ID, DEV]);
    const summary = summarizeReadings([], [
        { kind: 'gauge', name: 'Util: GPU0', v0: 87, v1: null, status: null },
        { kind: 'gauge', name: 'Util: GPU1', v0: 12.34, v1: null, status: null },
        { kind: 'gauge', name: 'Util: fan-GPU0', v0: 55, v1: null, status: null },
    ]);
    await OPS.recordDevicePoll(ID, true, null, null, null, false, null, null, summary);
    const stored = await q<{ g: unknown }>(`SELECT gpu_pcts AS g FROM devices WHERE id = $1::bigint`, [ID]);
    eq('the poll writes each GPU\'s load with the roster summary, a fan left out', stored[0]?.g, [87, 12.3]);

    const made = await OPS.createBoard('scratch-shown', 'wall', null, null, null);
    const id = made.ok ? String(made.rows[0]?.id) : '0';
    await OPS.rawSetBoardDoc(id, JSON.stringify({ shapes: generatedShapes([DEV]) }));
    await OPS.setBoardGrid(id, 0, JSON.stringify(['cpu', 'gpu', 'temp']));
    const proj = async () => {
        const p = await OPS.boardProjection(id);
        const row = p.ok ? p.rows[0] : undefined;
        const shape = ((row?.shapes ?? []) as Array<{ fields?: Record<string, unknown> }>)[0];
        return { shown: row?.grid_shown ?? null, gpu: shape?.fields?.gpu ?? null };
    };
    eq('a board set without defaults shows everything it allows (NULL), and its tile carries the GPU loads',
        await proj(), { shown: null, gpu: [87, 12.3] });
    await OPS.setBoardGrid(id, 0, null, undefined, { json: JSON.stringify(['gpu']) });
    await OPS.setBoardGrid(id, 0, JSON.stringify(['cpu', 'gpu', 'temp', 'mem']));
    eq('its defaults are kept, and a later save that does not name them leaves them', (await proj()).shown, ['gpu']);
    await OPS.setBoardGrid(id, 0, null, undefined, { json: null });
    eq('null is every allowed field again', (await proj()).shown, null);
    await q(`UPDATE devices SET last_poll_ts = NULL, status = 'down' WHERE id = $1::bigint`, [ID]);
    eq('a device that is not up carries no GPU reading on its tile', (await proj()).gpu, null);
    await OPS.deleteBoard(id);
    await OPS.deleteDevices([DEV]);
}

// --- 29. the near-miss hint looks only where the search index reaches (2026-10-30) ---
console.log('\n29. a zero-result search\'s "did you mean", against real partitions:');
{
    // Today's partition carries both trigram indexes; ten days ago's does not,
    // and neither does yesterday's, so the indexed run is today alone.
    const day = (offset: number): string => {
        const d = new Date(Date.now() + offset * 86_400_000);
        return d.toISOString().slice(0, 10);
    };
    await q(`SELECT ensure_daily_partitions('messages', $1::date, $2::date)`, [day(-10), day(1)]);
    const today = `messages_${day(0).replace(/-/g, '')}`;
    for (const col of ['msg', 'host']) {
        await q(`CREATE INDEX IF NOT EXISTS ${today}_${col}_trgm ON ${today} USING gin (${col} gin_trgm_ops)`);
    }
    await q(`INSERT INTO messages (ts, host, app, msg) VALUES
        (now() - interval '1 minute', 'scratch-core-sw-1', 'scratch-dhcpd', 'today'),
        (now() - interval '10 days', 'scratch-old-core', 'scratch-dhcpd-old', 'ten days ago')`);
    const month = new Date(Date.now() - 30 * 86_400_000);
    const soon = new Date(Date.now() + 60_000);
    const midnight = `${day(0)}T00:00:00.000Z`;
    const host = await OPS.uiNearMisses(month, soon, 'core', null);
    eq('a month-wide host: typo finds today\'s near miss, not the unindexed one ten days back',
        host.ok ? host.rows.map((r) => r.value) : host, ['scratch-core-sw-1']);
    eq('and says it looked from the start of the indexed run, midnight UTC',
        host.ok ? host.rows.map((r) => r.since.toISOString()) : null, [midnight]);
    const app = await OPS.uiNearMisses(month, soon, null, 'dhcp');
    eq('app: the same reach - today\'s app, not the old one',
        app.ok ? app.rows.map((r) => r.value) : app, ['scratch-dhcpd']);
    const before = await OPS.uiNearMisses(month, new Date(Date.now() - 5 * 86_400_000), 'core', null);
    eq('a window the index cannot reach answers empty, and ok',
        before.ok ? before.rows.length : before, 0);
    await q(`DELETE FROM messages WHERE host LIKE 'scratch-%'`);
}

// --- 30. a filesystem replaced at its index parks, and frees it (2026-10-30) ----------
console.log('\n30. a filesystem replaced at its index: parked in the re-pin\'s write, its index free for the newcomer:');
{
    const DEV = 'scratch-replaced';
    await q(`INSERT INTO devices (id, name, host) VALUES (990050, $1, '192.0.2.50')`, [DEV]);
    const fx = (i: number) => ({ style: 'hr-storage', allocUnits: 4096,
        usedOid: `1.3.6.1.2.1.25.2.3.1.6.${i}`, sizeOid: `1.3.6.1.2.1.25.2.3.1.5.${i}` });
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, extra, lv_v0, lv_v1) VALUES
             (990501, 990050, 'fs', '52', '/mnt/models', 'RPL1', true, $1::jsonb, 1e9, 2e9),
             (990502, 990050, 'fs', '37', '/', 'RPL2', true, $2::jsonb, 1e9, 2e9)`,
    [JSON.stringify(fx(52)), JSON.stringify(fx(37))]);
    const rows = await OPS.sensorRowsForRepin('990050');
    const plan = planSensorRepin([
        { kind: 'fs', snmpIndex: '37', name: '/', extra: fx(37) },
        { kind: 'fs', snmpIndex: '52', name: '/mnt/scratch', extra: fx(52) },
    ], rows.ok ? rows.rows : []);
    eq('the planner parks the replaced disk only', plan.map((u) => [u.id, u.snmpIndex, u.park?.by]), [['990501', 'gone-990501', '/mnt/scratch']]);
    const w = await OPS.repinSensors('990050', plan.map((u) => ({
        id: u.id, snmpIndex: u.snmpIndex, extra: JSON.stringify(u.extra), name: u.rename?.to ?? null, park: u.park !== undefined,
    })));
    eq('the write lands', w.ok && w.rows.map((r) => r.id), ['990501']);
    eq('parked: untracked, index freed, no OIDs, no stale reading, name and code kept',
        await q(`SELECT name, code, tracked, snmp_index, extra ? 'usedOid' AS has_oid, lv_v0, lv_v1 FROM entities WHERE id = 990501`),
        [{ name: '/mnt/models', code: 'RPL1', tracked: false, snmp_index: 'gone-990501', has_oid: false, lv_v0: null, lv_v1: null }]);
    eq('the other disk is untouched',
        await q(`SELECT tracked, snmp_index, lv_v0 FROM entities WHERE id = 990502`), [{ tracked: true, snmp_index: '37', lv_v0: 1e9 }]);
    const added = await OPS.insertEntity('990050', 'fs', '52', '/mnt/scratch', null, null, null, 'RPL3', JSON.stringify(fx(52)), true);
    eq('Rediscover\'s insert of the newcomer lands at the freed index',
        added.ok && added.rows.length, 1);
    const again = await OPS.sensorRowsForRepin('990050');
    eq('the next pass plans nothing: the parked row stays parked, the newcomer is home',
        planSensorRepin([
            { kind: 'fs', snmpIndex: '37', name: '/', extra: fx(37) },
            { kind: 'fs', snmpIndex: '52', name: '/mnt/scratch', extra: fx(52) },
        ], again.ok ? again.rows : []), []);
    await OPS.deleteDevices([DEV]);
}

// --- 31. a log rule limited to one device or group (sql/slice70.sql) ------------------
console.log('\n31. a log rule\'s scope, resolved to device names when the rules load:');
{
    await q(`INSERT INTO devices (id, name, host, location, application) VALUES
             (990060, 'scratch-crs', '192.0.2.60', 'scratch-HQ', 'scratch-Network'),
             (990061, 'scratch-crs-b', '192.0.2.61', 'scratch-HQ', NULL),
             (990062, 'scratch-other', '192.0.2.62', 'scratch-Lab', 'scratch-Network')`);
    const mk = async (name: string, kind: string | null, value: string | null) => {
        const r = await OPS.createEventRule(name, 'link down', false, 'any', 'warn', 300, 'scratch', kind, value);
        return r.ok ? String(r.rows[0]?.id) : `refused: ${r.reason}`;
    };
    const ids = [await mk('scratch-open', null, null), await mk('scratch-dev', 'device', 'scratch-crs'),
        await mk('scratch-loc', 'location', 'scratch-HQ'), await mk('scratch-app', 'application', 'scratch-Network')];
    const armed = await OPS.eventRules();
    const scopeOf = (id: string) => (armed.ok ? armed.rows.find((r) => r.id === id)?.scope_devices : 'refused');
    eq('an unscoped rule loads with no scope - every sender', scopeOf(ids[0]!), null);
    eq('a device scope resolves to that device', scopeOf(ids[1]!), ['scratch-crs']);
    eq('a location scope to its devices', scopeOf(ids[2]!), ['scratch-crs', 'scratch-crs-b']);
    eq('an application scope to its devices', scopeOf(ids[3]!), ['scratch-crs', 'scratch-other']);
    await q(`UPDATE devices SET location = 'scratch-Lab' WHERE id = 990061`);
    const moved = await OPS.eventRules();
    eq('a device leaving the location leaves the scope on the next load',
        moved.ok ? moved.rows.find((r) => r.id === ids[2])?.scope_devices : null, ['scratch-crs']);
    await OPS.setEventRuleScope(ids[1]!, null, null);
    const opened = await OPS.eventRules();
    eq('setting the scope to everywhere clears both columns',
        [opened.ok ? opened.rows.find((r) => r.id === ids[1])?.scope_devices : 'x',
            (await q(`SELECT scope_kind, scope_value FROM event_rules WHERE id = $1::bigint`, [ids[1]]))[0]],
        [null, { scope_kind: null, scope_value: null }]);
    const counts = await Promise.all([
        OPS.eventScopeMembers('device', 'scratch-crs'), OPS.eventScopeMembers('location', 'scratch-Lab'),
        OPS.eventScopeMembers('device', 'scratch-typo')]);
    eq('the member count the route refuses a typo by', counts.map((c) => (c.ok ? c.rows[0]?.n : -1)), [1, 2, 0]);
    let refused = false;
    try { await q(`INSERT INTO event_rules (name, pattern, severity, scope_kind) VALUES ('scratch-bad', 'x', 'warn', 'device')`); } catch { refused = true; }
    eq('the schema refuses a kind with no name', refused, true);
    await q(`DELETE FROM event_rules WHERE name LIKE 'scratch-%'`);
    await OPS.deleteDevices(['scratch-crs', 'scratch-crs-b', 'scratch-other']);
}

// --- 32. what is wrong, on a wall tile (2026-10-31, IDEAS-2026-10-31-WALL) -----------
console.log('\n32. a wall tile\'s worst alert, its alerted readings, and how long it has been down:');
{
    const UP = 'scratch-wall-up';
    const DOWN = 'scratch-wall-down';
    await q(`INSERT INTO devices (id, name, host, status, last_poll_ts, last_seen_ts, cpu_pct, snmp_enabled)
             VALUES (990070, $1, '192.0.2.70', 'up', now(), now(), 97, true)`, [UP]);
    await q(`INSERT INTO devices (id, name, host, snmp_enabled, reach_state, reach_since_ts, last_seen_ts)
             VALUES (990071, $1, '192.0.2.71', false, 'down', now() - interval '3 days', now() - interval '3 days')`, [DOWN]);
    const alert = async (host: string, kind: string, severity: string, value: number | null, unit: string): Promise<void> => {
        await q(`INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, last_seen_ts, value, unit)
                 VALUES ($1, 'active', $2, $3, $4, 'scratch wall', now() - interval '1 hour', now() - interval '1 hour', now(), $5, $6)`,
            [`${kind}:${host}:${Math.random()}`, severity, kind, host, value, unit]);
    };
    await alert(UP, 'cpu', 'crit', 97, '%');
    await alert(UP, 'disk', 'warn', 91, '%');
    await alert(DOWN, 'device-down', 'crit', null, '');
    const made = await OPS.createBoard('scratch-wall', 'wall', null, null, null);
    const id = made.ok ? String(made.rows[0]?.id) : '0';
    await OPS.rawSetBoardDoc(id, JSON.stringify({ shapes: generatedShapes([UP, DOWN]) }));
    // The board allows CPU and ping - not the disk.
    await OPS.setBoardGrid(id, 0, JSON.stringify(['cpu', 'ping']));
    type Tile = { label: string; status?: string; alerts?: number; worst?: Record<string, unknown>; hot?: Record<string, string>; since?: string };
    const tiles = async (): Promise<Record<string, Tile>> => {
        const p = await OPS.boardProjection(id);
        const shapes = (p.ok ? p.rows[0]?.shapes : []) as Tile[];
        return Object.fromEntries(shapes.map((s) => [s.label, s]));
    };
    let t = await tiles();
    eq('the worst open alert travels as its kind, severity and - its field allowed - its reading',
        t[UP]?.worst, { sev: 'crit', kind: 'cpu', unit: '%', value: 97 });
    eq('an alerted reading is marked for its colour, and only a field the board allows',
        t[UP]?.hot, { cpu: 'crit' });
    eq('an up device carries no down time', t[UP]?.since ?? null, null);
    await q(`UPDATE alerts SET severity = 'crit' WHERE host = $1 AND kind = 'disk'`, [UP]);
    await q(`UPDATE alerts SET severity = 'warn' WHERE host = $1 AND kind = 'cpu'`, [UP]);
    t = await tiles();
    eq('a worst alert whose field the board withholds travels as a word only - never its reading',
        t[UP]?.worst, { sev: 'crit', kind: 'disk' });
    eq('and the withheld field is never marked either', t[UP]?.hot, { cpu: 'warn' });
    const down = t[DOWN];
    eq('a down device: its status, its down alert as a word', [down?.status, down?.worst], ['down', { sev: 'crit', kind: 'device-down' }]);
    const since = down?.since ? Date.parse(down.since) : NaN;
    eq('and how long it has been down - from its reach, for a ping-only device',
        Math.abs(since - (Date.now() - 3 * 86400_000)) < 120_000, true);
    await q(`DELETE FROM alerts WHERE host IN ($1, $2)`, [UP, DOWN]);
    t = await tiles();
    eq('no alerts: no worst, no marks', [t[UP]?.worst ?? null, t[UP]?.hot ?? null, t[UP]?.alerts], [null, null, 0]);
    await OPS.deleteBoard(id);
    await OPS.deleteDevices([UP, DOWN]);
}

// --- 33. link changes: the stored value and the record (sql/slice71.sql) -----------------
console.log('\n33. a poll\'s link changes: stored only when they moved, recorded, capped, pruned:');
{
    await q(`INSERT INTO devices (id, name, host) VALUES (990080, 'scratch-lc', '192.0.2.80'), (990081, 'scratch-lc-other', '192.0.2.81')`);
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked) VALUES
             (99008001, 990080, 'if', '1', 'ether1', 'LC01', true),
             (99008002, 990080, 'if', '2', 'ether2', 'LC02', true),
             (99008003, 990080, 'if', '3', 'ether3', 'LC03', true),
             (99008101, 990081, 'if', '1', 'ether1', 'LC04', true)`);
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, alias) VALUES
             (99008004, 990080, 'if', '4', 'ether4', 'LC05', false, NULL)`);
    await q(`UPDATE entities SET alias = 'uplink' WHERE id = 99008002`);
    const read = async (): Promise<Record<string, string | null>> => {
        const r = await OPS.entitiesForDevice('990080');
        return Object.fromEntries((r.ok ? r.rows : []).filter((x) => x.name !== 'ether4').map((x) => [x.name ?? '', x.lc_ticks]));
    };
    /** The time each row holds for its value, as ms from `at` (null = none). */
    const times = async (from: Date): Promise<Record<string, number | null>> => {
        const r = await OPS.entitiesForDevice('990080');
        return Object.fromEntries((r.ok ? r.rows : []).filter((x) => x.name !== 'ether4')
            .map((x) => [x.name ?? '', x.lc_ts === null ? null : x.lc_ts.getTime() - from.getTime()]));
    };
    eq('a row never read holds no value', await read(), { ether1: null, ether2: null, ether3: null });

    const at = new Date(Date.now() - 12_000);
    const longAgo = new Date(at.getTime() - 5 * 86_400_000);
    // ether1: a first reading (stored, nothing recorded). ether2: a bounce.
    // ether3: a change the agent did not date (recorded, value left alone).
    // And a row of ANOTHER device smuggled into the batch.
    const w = await OPS.recordLinkChanges('990080',
        ['99008001', '99008002', '99008003', '99008101'],
        [4200, 86_400_000, null, 777], 86_401_234,
        [null, 'bounce', 'change', 'bounce'], [null, 1, 1, 1], [null, 1, 2, 1], [null, at, null, at],
        [longAgo, at, null, at]);
    eq('the write answers how many it recorded and refused', w.ok ? w.rows[0] : w.reason, { recorded: 2, refused: 0 });
    eq('the values that moved are stored; a null leaves the row alone', await read(),
        { ether1: '4200', ether2: '86400000', ether3: null });
    eq('each stored value carries the time it gives - a first reading\'s from five days back, the bounce\'s own',
        await times(at), { ether1: -5 * 86_400_000, ether2: 0, ether3: null });

    // THE DEVICE PAGE'S READ (OPS.uiDeviceEntities): the value, its time,
    // the day's bounces and the newest undated and dated changes - on
    // tracked interfaces, in the page's one statement.
    {
        const ui = await OPS.uiDeviceEntities('scratch-lc');
        const byName = Object.fromEntries((ui.ok ? ui.rows : []).map((x) => [x.name, {
            ticks: x.lc_ticks, timed: x.lc_ts !== null, bounces: x.bounces_24h,
            undated: x.undated_ts !== null, dated: x.dated_seen_ts !== null,
        }]));
        eq('the page reads a first reading: its value and time, nothing on record', byName.ether1,
            { ticks: 4200, timed: true, bounces: 0, undated: false, dated: false });
        eq('...a bounce: counted in its day, and noticed with the agent\'s time', byName.ether2,
            { ticks: 86_400_000, timed: true, bounces: 1, undated: false, dated: true });
        eq('...a change the agent did not date: no value, no time, and when it was noticed', byName.ether3,
            { ticks: null, timed: false, bounces: 0, undated: true, dated: false });
        eq('...and an untracked interface carries no record at all', byName.ether4,
            { ticks: null, timed: false, bounces: null, undated: false, dated: false });
    }

    // THE TIMELINE (OPS.deviceTimeline): the record's rows beside the
    // device's others - at the agent's time when it gave one, at the poll
    // that noticed when it did not.
    {
        const tl = await OPS.deviceTimeline('scratch-lc', 24, false, 50);
        const links = (tl.ok ? tl.rows : []).filter((x) => x.kind === 'link')
            .map((x) => ({
                port: x.text, what: x.data?.what, from: x.data?.from, to: x.data?.to, dated: x.data?.dated,
                alias: x.data?.alias ?? null, code: x.data?.code,
                atItsTime: Math.abs(x.ts.getTime() - at.getTime()) < 10,
                atThePoll: Date.now() - x.ts.getTime() < 60_000 && Math.abs(x.ts.getTime() - Date.parse(String(x.data?.seen))) < 10,
            })).sort((a, b) => String(a.port).localeCompare(String(b.port)));
        eq('the timeline carries both: the bounce at the agent\'s time with its port, alias and code; the undated change at the poll that noticed', links, [
            { port: 'ether2', what: 'bounce', from: 1, to: 1, dated: true, alias: 'uplink', code: 'LC02', atItsTime: true, atThePoll: false },
            { port: 'ether3', what: 'change', from: 1, to: 2, dated: false, alias: null, code: 'LC03', atItsTime: false, atThePoll: true },
        ]);
        const other = await OPS.deviceTimeline('scratch-lc-other', 24, false, 50);
        eq('another device\'s timeline carries none of them',
            (other.ok ? other.rows : []).filter((x) => x.kind === 'link').length, 0);
        await q(`UPDATE link_events SET ts = now() - interval '25 hours' WHERE entity_id = 99008003`);
        const day = await OPS.deviceTimeline('scratch-lc', 24, false, 50);
        eq('a change noticed before the window is outside it',
            (day.ok ? day.rows : []).filter((x) => x.kind === 'link').map((x) => x.text), ['ether2']);
        await q(`UPDATE link_events SET ts = now() WHERE entity_id = 99008003`);
    }
    const rows = await q(`SELECT e.name, l.kind, l.from_oper, l.to_oper, l.lc_ticks::text AS lc_ticks,
                                 l.up_ticks::text AS up_ticks, l.change_ts IS NOT NULL AS dated,
                                 abs(extract(epoch FROM l.change_ts - $1::timestamptz)) < 0.01 AS at_its_time,
                                 l.ts > now() - interval '1 minute' AS stamped
                            FROM link_events l JOIN entities e ON e.id = l.entity_id
                           WHERE l.device_id = 990080 ORDER BY e.name`, [at]);
    eq('the bounce is recorded with the agent\'s time and both raw readings; the undated change with neither time nor value', rows, [
        { name: 'ether2', kind: 'bounce', from_oper: 1, to_oper: 1, lc_ticks: '86400000', up_ticks: '86401234', dated: true, at_its_time: true, stamped: true },
        { name: 'ether3', kind: 'change', from_oper: 1, to_oper: 2, lc_ticks: null, up_ticks: '86401234', dated: false, at_its_time: null, stamped: true },
    ]);
    eq('a row of another device in the batch is neither stored nor recorded',
        await q(`SELECT e.lc_ticks, (SELECT count(*)::int FROM link_events l WHERE l.entity_id = e.id) AS n
                   FROM entities e WHERE e.id = 99008101`), [{ lc_ticks: null, n: 0 }]);

    // THE FLAPPING RULE'S READ (OPS.alertScanLinkDrops): each tracked
    // port's drops over the window. So far the record holds a bounce on
    // ether2 and a change that left up on ether3; add every kind of row that
    // must NOT count, on ether1, and an old drop.
    {
        const drops = async (minutes: number): Promise<Record<string, number>> => {
            const r = await OPS.alertScanLinkDrops(minutes);
            return Object.fromEntries((r.ok ? r.rows : []).filter((x) => x.code.startsWith('LC')).map((x) => [x.code, x.n]));
        };
        eq('a bounce is a drop, and so is a change that left up', await drops(60), { LC02: 1, LC03: 1 });
        await q(`INSERT INTO link_events (entity_id, device_id, kind, from_oper, to_oper) VALUES
                 (99008001, 990080, 'change', 2, 1),      -- a link coming back
                 (99008001, 990080, 'admin', 1, 2),       -- somebody shut it
                 (99008001, 990080, 'change', NULL, 2),   -- a state the row never had
                 (99008001, 990080, 'change', 1, NULL),   -- a state the poll did not read
                 (99008001, 990080, 'change', 2, 7)       -- down to lower-layer-down: it had not been up
                 `);
        eq('a link coming back, an admin\'s change, and a change from or to an unknown or already-down state are not', await drops(60),
            { LC02: 1, LC03: 1 });
        await q(`INSERT INTO link_events (entity_id, device_id, kind, from_oper, to_oper, ts) VALUES
                 (99008001, 990080, 'bounce', 2, 2, now() - interval '30 minutes'),
                 (99008001, 990080, 'change', 1, 7, now() - interval '50 minutes'),
                 (99008001, 990080, 'bounce', 1, 1, now() - interval '61 minutes'),
                 (99008004, 990080, 'bounce', 1, 1, now())`);
        eq('a bounce while down, and up to lower-layer-down, count; the hour is the window; an untracked port is not read',
            await drops(60), { LC01: 2, LC02: 1, LC03: 1 });
        eq('a wider window reaches the older drop, a narrower one loses the half-hour-old',
            [await drops(120), await drops(20)], [{ LC01: 3, LC02: 1, LC03: 1 }, { LC02: 1, LC03: 1 }]);
        await q(`DELETE FROM link_events WHERE entity_id IN (99008001, 99008004)`);
    }

    // THE CAP: a port past a hundred rows in a day records no more, and its
    // stored value still follows the agent.
    await q(`INSERT INTO link_events (entity_id, device_id, kind, from_oper, to_oper)
             SELECT 99008002, 990080, 'bounce', 1, 1 FROM generate_series(1, 99)`);
    const capped = await OPS.recordLinkChanges('990080', ['99008002', '99008001'], [86_500_000, 4300], 86_600_000,
        ['bounce', 'bounce'], [1, 1], [1, 1], [at, at], [null, at]);
    eq('at a hundred rows in a day a port\'s next is refused, and another port\'s is not',
        capped.ok ? capped.rows[0] : capped.reason, { recorded: 1, refused: 1 });
    eq('the refused port\'s stored value still follows the agent', (await read()).ether2, '86500000');
    eq('a value stored with no time CLEARS the one the row held; one stored with a time replaces it',
        await times(at), { ether1: 0, ether2: null, ether3: null });
    eq('and it holds a hundred rows, not a hundred and one',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM link_events WHERE entity_id = 99008002`))[0]?.n, 100);
    await q(`UPDATE link_events SET ts = now() - interval '25 hours' WHERE entity_id = 99008002`);
    const next = await OPS.recordLinkChanges('990080', ['99008002'], [86_600_000], 86_700_000, ['bounce'], [1], [1], [at], [at]);
    eq('the cap is a day\'s: rows older than that do not count', next.ok ? next.rows[0] : next.reason, { recorded: 1, refused: 0 });

    // A PORT'S STORED VALUE GOES WHEN ITS TRACKING CHANGES (found in
    // production, 2026-11-17). Only tracked ports are judged, so a value
    // kept through a spell untracked is as old as the day the port was
    // untracked; tracked again, the next poll set the agent's value
    // against it and recorded a bounce that never happened. Both
    // statements that write a port's `tracked` clear the value and its
    // time, and the poll after takes a first reading.
    {
        const held = async (code: string): Promise<[boolean, string | null, boolean]> => {
            const r = (await q<{ tracked: boolean; lc: string | null; timed: boolean }>(
                `SELECT tracked, lc_ticks::text AS lc, lc_ts IS NOT NULL AS timed FROM entities WHERE code = $1`, [code]))[0]!;
            return [r.tracked, r.lc, r.timed];
        };
        eq('before: two tracked ports each hold a value and its time', [await held('LC01'), await held('LC02')],
            [[true, '4300', true], [true, '86600000', true]]);
        const same = await OPS.setEntitiesTrackedByCode('990080', ['LC01'], [true]);
        eq('a toggle that changes nothing writes nothing: the value stands',
            [same.ok && same.rows.length, await held('LC01')], [0, [true, '4300', true]]);
        await OPS.setEntitiesTrackedByCode('990080', ['LC01'], [false]);
        const off = await held('LC01');
        // As a row untracked before this fix still holds it - and as a poll
        // in flight at the untrack may leave it.
        await q(`UPDATE entities SET lc_ticks = 4300, lc_ts = now() - interval '3 days' WHERE code = 'LC01'`);
        await OPS.setEntitiesTrackedByCode('990080', ['LC01'], [true]);
        eq('untracked by its code: the value and its time go; tracked again with an old value on the row: gone',
            [off, await held('LC01')], [[false, null, false], [true, null, false]]);
        await OPS.retrackEntities('990080', ['if'], ['2'], [false]);
        const reOff = await held('LC02');
        await q(`UPDATE entities SET lc_ticks = 86600000, lc_ts = now() - interval '3 days' WHERE code = 'LC02'`);
        await OPS.retrackEntities('990080', ['if'], ['2'], [true]);
        eq('the same by kind and index, as Rediscover writes it',
            [reOff, await held('LC02')], [[false, null, false], [true, null, false]]);
        eq('the record a port already has is left as it was',
            (await q<{ n: number }>(`SELECT count(*)::int AS n FROM link_events WHERE entity_id = 99008002`))[0]?.n, 101);
        const ui = await OPS.uiDeviceEntities('scratch-lc');
        eq('the page reads a port just tracked as one not read yet: no value, no time',
            (ui.ok ? ui.rows : []).filter((x) => x.name === 'ether1').map((x) => [x.lc_ticks, x.lc_ts]), [[null, null]]);
        const first = await OPS.recordLinkChanges('990080', ['99008001'], [5000], 90_000_000, [null], [null], [null], [null], [longAgo]);
        eq('the poll after: a first reading, stored with its time and nothing recorded',
            [first.ok ? first.rows[0] : first.reason, await held('LC01')], [{ recorded: 0, refused: 0 }, [true, '5000', true]]);
    }

    let refused = false;
    try { await q(`INSERT INTO link_events (entity_id, device_id, kind) VALUES (99008001, 990080, 'flap')`); } catch { refused = true; }
    eq('the schema refuses a kind it does not know', refused, true);

    await q(`UPDATE link_events SET ts = now() - interval '31 days' WHERE entity_id = 99008002 AND ts < now() - interval '1 hour'`);
    const pruned = await OPS.pruneLinkEvents(30);
    eq('retention goes by age: the hundred aged rows, and not today\'s', [pruned.ok ? pruned.rows[0]?.n : pruned.reason,
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM link_events WHERE device_id = 990080`))[0]?.n], ['100', 3]);

    await q(`DELETE FROM entities WHERE id = 99008003`);
    eq('deleting an interface takes its record',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM link_events WHERE entity_id = 99008003`))[0]?.n, 0);
    await OPS.deleteDevices(['scratch-lc', 'scratch-lc-other']);
    eq('deleting the device takes the rest',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM link_events WHERE device_id IN (990080, 990081)`))[0]?.n, 0);
}

// --- 34. who is told: routes, everyone, and which groups an alert is in (sql/slice73.sql) ---
console.log('\n34. routes and everyone\'s list; an alert\'s groups, held against the policy and window gates:');
{
    await q(`INSERT INTO devices (id, name, host, location, application) VALUES
             (990090, 'nr-srv', '192.0.2.90', 'NR-HQ', 'NR-Servers'),
             (990091, 'nr-sw', '192.0.2.91', 'NR-Branch', 'NR-Network'),
             (990092, 'nr-bare', '192.0.2.92', NULL, NULL),
             (990093, 'nr-annex', '192.0.2.93', 'NR:Annex', '')`);

    // THE STORE.
    const add = (name: string, scope: string, target: string, emails: string[], topic: string | null, mode = 'also', sev = 'warn') =>
        OPS.saveNotifyRoute(null, name, scope, target, emails, topic, mode, sev, null, 'scratch');
    const r1 = await add('NR Server team', 'application', 'NR-Servers', ['servers@example.net'], null, 'instead');
    const id1 = r1.ok ? r1.rows[0]?.id : undefined;
    eq('a route is stored and answers its id', typeof id1, 'string');
    const dup = await add('NR Server team', 'location', 'NR-HQ', ['x@example.net'], null);
    eq('a second route of the same name is not stored - no row comes back', dup.ok ? dup.rows.length : dup.reason, 0);
    await add('NR Branch', 'location', 'NR-Branch', ['branch@example.net'], 'nr-branch', 'also', 'crit');
    const list = async () => {
        const r = await OPS.notifyRoutes('interactive');
        return (r.ok ? r.rows : []).filter((x) => x.name.startsWith('NR ')).map((x) =>
            [x.name, x.scope, x.target, x.emails.join(','), x.ntfy_topic, x.mode, x.min_severity, x.enabled, x.updated_by]);
    };
    eq('the routes read back by name, whole', await list(), [
        ['NR Branch', 'location', 'NR-Branch', 'branch@example.net', 'nr-branch', 'also', 'crit', true, 'scratch'],
        ['NR Server team', 'application', 'NR-Servers', 'servers@example.net', null, 'instead', 'warn', true, 'scratch'],
    ]);
    const ch = await OPS.saveNotifyRoute(id1 as string, 'NR Servers', 'application', 'NR-Servers', ['servers@example.net', 'oncall@example.net'], 'nr-srv', 'also', 'crit', 'why', 'scratch2');
    eq('a route is changed in place', [ch.ok ? ch.rows.length : ch.reason, (await list())[1]],
        [1, ['NR Servers', 'application', 'NR-Servers', 'servers@example.net,oncall@example.net', 'nr-srv', 'also', 'crit', true, 'scratch2']]);
    const clash = await OPS.saveNotifyRoute(id1 as string, 'NR Branch', 'application', 'NR-Servers', ['a@example.net'], null, 'also', 'warn', null, 'scratch');
    eq('...but not onto another route\'s name', [clash.ok ? clash.rows.length : clash.reason, (await list()).map((x) => x[0])], [0, ['NR Branch', 'NR Servers']]);
    const off = await OPS.setNotifyRouteEnabled(id1 as string, false, 'scratch');
    eq('turned off, by name', [off.ok ? off.rows[0]?.name : off.reason, (await list())[1]?.[7]], ['NR Servers', false]);
    const refused = async (sql: string): Promise<boolean> => { try { await q(sql); return false; } catch { return true; } };
    eq('the schema refuses a route that tells nobody, one for outside services with another target, a 51st address, a scope it does not know', [
        await refused(`INSERT INTO notify_routes (name, scope, target) VALUES ('NR nobody', 'location', 'NR-HQ')`),
        await refused(`INSERT INTO notify_routes (name, scope, target, ntfy_topic) VALUES ('NR out', 'outside', 'elsewhere', 't')`),
        await refused(`INSERT INTO notify_routes (name, scope, target, emails) SELECT 'NR many', 'location', 'NR-HQ', array_agg('p' || g || '@example.net') FROM generate_series(1, 51) g`),
        await refused(`INSERT INTO notify_routes (name, scope, target, ntfy_topic) VALUES ('NR dev', 'device', 'nr-srv', 't')`),
    ], [true, true, true, true]);
    eq('how many a group names: a location, an application, one that names nothing',
        await Promise.all([['location', 'NR-HQ'], ['application', 'NR-Network'], ['location', 'NR-Nowhere']].map(async ([s, t]) => {
            const r = await OPS.notifyScopeMembers(s as string, t as string); return r.ok ? r.rows[0]?.n : r.reason;
        })), [1, 1, 0]);
    const ev0 = await OPS.notifyEveryone('interactive');
    eq('everyone\'s list has no row until one is saved', ev0.ok ? ev0.rows.length : ev0.reason, 0);
    await OPS.setNotifyEveryone(['noc@example.net'], 'nr-all', 'scratch');
    await OPS.setNotifyEveryone(['noc@example.net', 'boss@example.net'], null, 'scratch2');
    const ev = await OPS.notifyEveryone('jobs');
    eq('saved twice it is still one row, replaced whole', ev.ok ? ev.rows.map((x) => [x.emails.join(','), x.ntfy_topic, x.updated_by]) : ev.reason,
        [['noc@example.net,boss@example.net', null, 'scratch2']]);
    const gone = await OPS.deleteNotifyRoute(id1 as string);
    eq('a route removed answers what it was, for the audit', gone.ok ? [gone.rows[0]?.name, gone.rows[0]?.emails.length] : gone.reason, ['NR Servers', 2]);

    // WHICH GROUPS AN ALERT IS IN.
    const rule = async (name: string, kind: string | null, value: string | null): Promise<string> => (await q<{ id: string }>(
        `INSERT INTO event_rules (name, pattern, severity, scope_kind, scope_value) VALUES ($1, 'nr-pattern', 'warn', $2, $3) RETURNING id::text AS id`,
        [name, kind, value]))[0]!.id;
    const anyRule = await rule('nr-any', null, null);
    const hqRule = await rule('nr-hq-only', 'location', 'NR-HQ');
    const swRule = await rule('nr-sw-only', 'device', 'nr-sw');
    const alert = async (key: string, kind: string, host: string | null): Promise<string> => (await q<{ id: string }>(
        `INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, last_seen_ts)
         VALUES ($1, 'active', 'crit', $2, $3, 'nr scratch', now(), now(), now()) RETURNING id::text AS id`, [key, kind, host]))[0]!.id;
    const FIX: Array<[string, string, string, string | null, string[]]> = [
        // label, key, kind, host, the groups it is in
        ['a device\'s own alert', 'device:nr-srv', 'device-down', 'nr-srv', ['application=NR-Servers', 'location=NR-HQ']],
        ['one of its interfaces\'', 'if:NRSW1:down', 'if-down', 'nr-sw', ['application=NR-Network', 'location=NR-Branch']],
        ['a location\'s group alert', 'group:location:NR-Branch', 'group-down', null, ['location=NR-Branch']],
        ['an application\'s group alert', 'group:application:NR-Servers', 'group-down', null, ['application=NR-Servers']],
        ['the outside-services alert', 'group:outside:services', 'group-down', null, ['outside=services']],
        ['a room\'s change from normal', 'temp-room:location:NR-HQ', 'temp-room', null, ['location=NR-HQ']],
        ['a group whose name has a colon in it', 'group:location:NR:Annex', 'group-down', null, ['location=NR:Annex']],
        ['a device with an empty application and a colon in its location', 'device:nr-annex', 'device-down', 'nr-annex', ['location=NR:Annex']],
        ['a log rule\'s alert whose host names a device', `event|${anyRule}|nr-sw`, 'event', 'nr-sw', ['application=NR-Network', 'location=NR-Branch']],
        ['an unscoped rule\'s alert from a sender that is no device', `event|${anyRule}|stranger.example`, 'event', 'stranger.example', []],
        ['a rule\'s overflow row', `event|${anyRule}|*`, 'event', '*', []],
        ['the collector watchdog', 'watchdog:collector', 'watchdog', null, []],
        ['a device with no location and no application', 'device:nr-bare', 'device-down', 'nr-bare', []],
    ];
    // The two the gates do not reach (a rule's own scope): routes alone.
    const RULE_SCOPED: Array<[string, string, string, string | null, string[]]> = [
        ['a rule limited to a location, its sender no device', `event|${hqRule}|stranger.example`, 'event', 'stranger.example', ['location=NR-HQ']],
        ['a rule limited to one device, its sender under another name', `event|${swRule}|sw-syslog-name`, 'event', 'sw-syslog-name', ['application=NR-Network', 'location=NR-Branch']],
    ];
    const ids = new Map<string, string>();
    for (const [, key, kind, host] of [...FIX, ...RULE_SCOPED]) ids.set(key, await alert(key, kind, host));
    const groupsOf = async (key: string, kind: string, host: string | null): Promise<string[]> => {
        const r = await OPS.alertGroups('jobs', host, kind, key);
        return (r.ok ? r.rows : []).map((x) => `${x.scope}=${x.target}`);
    };
    for (const [label, key, kind, host, want] of [...FIX, ...RULE_SCOPED]) {
        eq(`${label}: ${want.length === 0 ? 'no group - everyone\'s' : want.join(', ')}`, await groupsOf(key, kind, host), want);
    }
    await q(`UPDATE devices SET location = 'NR-Branch' WHERE name = 'nr-srv'`);
    eq('a device moved is in its NEW group at the next send - read live, not when it raised',
        await groupsOf('device:nr-srv', 'device-down', 'nr-srv'), ['application=NR-Servers', 'location=NR-Branch']);
    await q(`UPDATE devices SET location = 'NR-HQ' WHERE name = 'nr-srv'`);

    // ONE MATCH, THREE USERS: a policy on a group, a window on it, and a route's match.
    const GROUPS: Array<[string, string]> = [['location', 'NR-HQ'], ['application', 'NR-Servers'], ['location', 'NR-Branch'],
        ['application', 'NR-Network'], ['location', 'NR:Annex']];
    let agree = 0, disagree = 0;
    const said: string[] = [];
    for (const [scope, target] of GROUPS) {
        await q(`INSERT INTO notify_policy (scope, target, note, created_by) VALUES ($1, $2, NULL, 'nr-test')`, [scope, target]);
        await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note, created_by)
                 VALUES ($1, $2, now() - interval '1 minute', now() + interval '10 minutes', 'nr-test', 'nr-test')`, [scope, target]);
        for (const [label, key, kind, host] of FIX) {
            const a = await OPS.getAlert(ids.get(key) as string);
            const row = a.ok ? a.rows[0] : undefined;
            const inGroup = (await groupsOf(key, kind, host)).includes(`${scope}=${target}`);
            if (row !== undefined && row.under_policy === inGroup && row.in_maintenance === inGroup) agree++;
            else { disagree++; said.push(`${label} / ${scope} ${target}: policy ${row?.under_policy}, window ${row?.in_maintenance}, groups ${inGroup}`); }
        }
        await q(`DELETE FROM notify_policy WHERE created_by = 'nr-test'`);
        await q(`DELETE FROM maintenance_windows WHERE created_by = 'nr-test'`);
    }
    eq(`one match, three users: over ${FIX.length} alerts and ${GROUPS.length} groups, the policy gate, the window gate and alert_groups() agree every time`,
        [agree, disagree, said], [FIX.length * GROUPS.length, 0, []]);
    {
        // The stated difference: a rule's own scope reaches a route, and no gate.
        await q(`INSERT INTO notify_policy (scope, target, note, created_by) VALUES ('location', 'NR-HQ', NULL, 'nr-test')`);
        const a = await OPS.getAlert(ids.get(`event|${hqRule}|stranger.example`) as string);
        eq('where they differ, on purpose: a scoped rule\'s alert from a sender that is no device is in the rule\'s group for a route, and under no policy',
            [a.ok ? a.rows[0]?.under_policy : a.reason, await groupsOf(`event|${hqRule}|stranger.example`, 'event', 'stranger.example')], [false, ['location=NR-HQ']]);
        await q(`DELETE FROM notify_policy WHERE created_by = 'nr-test'`);
    }

    await q(`DELETE FROM alerts WHERE label = 'nr scratch'`);
    await q(`DELETE FROM event_rules WHERE name LIKE 'nr-%'`);
    await q(`DELETE FROM notify_routes WHERE name LIKE 'NR %'`);
    await q(`DELETE FROM notify_everyone`);
    await OPS.deleteDevices(['nr-srv', 'nr-sw', 'nr-bare', 'nr-annex']);
}

// --- 35. the Logs page's bars are the search's count (SLICE-LOG-RATE-PLAN step 1) ---
console.log('\n35. the count by time, against the count, on real rows:');
{
    const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    await q(`SELECT ensure_daily_partitions('messages', $1::date, $2::date)`, [day(-1), day(1)]);
    // 48 lines from one sender across an hour, 40 of them in one minute.
    const base = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 90 * 60_000);
    const atMin = (m: number, s = 0): Date => new Date(base.getTime() + m * 60_000 + s * 1000);
    const rows: Array<[Date, string, number, string]> = [];
    for (let m = 0; m < 5; m++) rows.push([atMin(m, 7), 'scratch-cron', 6, `scratch-bars quiet ${m}`]);
    for (let s = 0; s < 40; s++) rows.push([atMin(30, s), 'scratch-filterlog', 4, `scratch-bars block in tcp ${s}`]);
    for (let k = 0; k < 3; k++) rows.push([atMin(60, k * 19), 'scratch-filterlog', 6, `scratch-bars pass out udp ${k}`]);
    await q(`INSERT INTO messages (ts, source_ip, host, app, severity, proto, msg)
             SELECT t, '192.0.2.77'::inet, 'scratch-bars-fw', a, s, 'syslog', m
               FROM unnest($1::timestamptz[], $2::text[], $3::int[], $4::text[]) AS x(t, a, s, m)`,
    [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map((r) => r[3])]);

    const from = atMin(-10);
    const to = atMin(80);
    const win = { from, to };
    const shapes: Array<[string, Record<string, unknown>, number]> = [
        ['a host', { host: 'scratch-bars-fw' }, 48],
        ['a source address', { sourceIp: '192.0.2.77' }, 48],
        ['a host and an app', { host: 'scratch-bars-fw', app: 'scratch-filterlog' }, 43],
        ['a host and a severity', { host: 'scratch-bars-fw', severityAtMost: 4 }, 40],
        ['a host and text', { host: 'scratch-bars-fw', fragment: 'block in' }, 40],
        ['the search box: an app, less a word', { host: 'scratch-bars-fw', clauses: parseQuery('app:scratch-filterlog -udp') }, 40],
        ['a host nobody is', { host: 'scratch-bars-nobody' }, 0],
    ];
    const disagree: string[] = [];
    for (const [name, extra, want] of shapes) {
        const f = { ...win, ...extra } as never;
        const plain = await OPS.countMessages(f);
        const n = plain.ok ? Number(plain.rows[0]?.n) : -1;
        for (const tz of [0, -360, 345]) {
            const by = await OPS.countMessagesByTime(f, tz);
            const sum = by.ok ? by.counts.reduce((a, b) => a + b, 0) : -1;
            if (!by.ok || n !== want || Number(by.total) !== n || sum !== n) {
                disagree.push(`${name} @${tz}: count ${n}, wanted ${want}, by time ${by.ok ? `${by.total} (bars ${sum})` : by.reason}`);
            }
        }
    }
    eq(`${shapes.length} filter shapes in three zones: the bars sum to the total, and the total is the count`, disagree, []);

    const by = await OPS.countMessagesByTime({ ...win, host: 'scratch-bars-fw' } as never, 0);
    if (by.ok) {
        const idx = (d: Date): number => Math.floor(d.getTime() / 1000 / by.frame.sec) - by.frame.first;
        eq('90 minutes is cut by the minute: 90 bars', [by.frame.sec, by.counts.length], [60, 90]);
        eq('the busy minute is one bar of 40', by.counts[idx(atMin(30))], 40);
        eq('the minutes beside it are empty bars, present and zero', [by.counts[idx(atMin(29))], by.counts[idx(atMin(31))]], [0, 0]);
        eq('the five quiet lines are five bars of one', [0, 1, 2, 3, 4].map((m) => by.counts[idx(atMin(m))]), [1, 1, 1, 1, 1]);
        eq('and the window it reports is the one searched', [by.from.getTime(), by.to.getTime()], [from.getTime(), to.getTime()]);
    } else {
        eq('the count by time answers', by.reason, 'ok');
    }
    const none = await OPS.countMessagesByTime({ ...win, host: 'scratch-bars-nobody' } as never, 0);
    eq('nothing matched is every bar at zero, not no bars', none.ok ? [none.total, none.counts.length, Math.max(...none.counts)] : none.reason, ['0', 90, 0]);

    // after: and before: narrow the window, and the bars are cut for what is left.
    const narrowed = await OPS.countMessagesByTime({
        ...win, host: 'scratch-bars-fw',
        clauses: [{ kind: 'after', ts: atMin(25), negate: false }, { kind: 'before', ts: atMin(35), negate: false }],
    } as never, 0);
    eq('narrowed to ten minutes by after: and before:, 120 bars of 5 seconds holding the burst alone',
        narrowed.ok ? [narrowed.frame.sec, narrowed.counts.length, narrowed.total, narrowed.from.getTime()] : narrowed.reason,
        [5, 120, '40', atMin(25).getTime()]);
    eq('and its 40 lines, a second apart, are eight bars of five',
        narrowed.ok ? narrowed.counts.filter((n) => n > 0) : narrowed.reason, [5, 5, 5, 5, 5, 5, 5, 5]);

    // What the search refuses, the count by time refuses, in the same words.
    const wide = { from: new Date(Date.now() - 72 * 3_600_000), to: new Date(), fragment: 'scratch-bars' } as never;
    const [rc, rb] = [await OPS.countMessages(wide), await OPS.countMessagesByTime(wide, 0)];
    eq('free text over three days with no device is refused by both, for one reason',
        [rc.ok ? 'admitted' : rc.reason, rb.ok ? 'admitted' : rb.reason], ['free-text-window', 'free-text-window']);

    await q(`DELETE FROM messages WHERE host = 'scratch-bars-fw'`);
}

// --- 36. how much each sender logs (sql/slice74.sql; SLICE-LOG-RATE-PLAN step 2) ---
console.log('\n36. counts of lines by sender: received, stored, and the bars drawn from them:');
{
    const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    await q(`SELECT ensure_daily_partitions('messages', $1::date, $2::date)`, [day(-1), day(1)]);
    await q('DELETE FROM log_counts');
    await q('DELETE FROM log_count_state');
    await q(`DELETE FROM messages WHERE host LIKE 'scratch-lc-%'`);

    // Three hours ago to one hour ago, on whole minutes: far enough back that
    // nothing else in this file writes there.
    const base = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 180 * 60_000);
    const atMin = (m: number, s = 0): Date => new Date(base.getTime() + m * 60_000 + s * 1000);
    const A = '192.0.2.81';
    const B = '2001:db8::81';

    // -- received: added up, in one statement a write --
    const w1 = await OPS.addLogCounts([A, A, B, '192.0.2.81/32'], [atMin(0), atMin(1), atMin(0), atMin(0)], [5, 2, 7, 1]);
    const w2 = await OPS.addLogCounts([A], [atMin(0)], [10]);
    eq('two writes, the second adding to the first; one address spelt two ways in one write is one row',
        [w1.ok, w2.ok, await q(`SELECT host(source_ip) AS ip, to_char(minute AT TIME ZONE 'UTC', 'MI') AS m, received, stored
                                  FROM log_counts ORDER BY 1, minute`)],
        [true, true, [
            { ip: A, m: atMin(0).toISOString().slice(14, 16), received: 16, stored: null },
            { ip: A, m: atMin(1).toISOString().slice(14, 16), received: 2, stored: null },
            { ip: B, m: atMin(0).toISOString().slice(14, 16), received: 7, stored: null },
        ]]);
    await q('DELETE FROM log_counts');

    // -- the mark: written once --
    const none = await OPS.logCountState();
    await OPS.initLogCountState(atMin(0));
    await OPS.initLogCountState(atMin(30));     // a second start must not move it
    const st = await OPS.logCountState();
    eq('no mark before the first start; then one, and a second start leaves it where it was',
        [none.ok ? none.rows.length : none.reason, st.ok ? st.rows.map((r) => [r.since.getTime(), r.exact_through.getTime()]) : st.reason],
        [0, [[atMin(0).getTime(), atMin(0).getTime()]]]);

    // -- lines: two senders and one with no address, over 100 minutes --
    const rows: Array<[Date, string | null, string]> = [];
    for (let m = 0; m < 100; m++) {
        rows.push([atMin(m, 3), A, `scratch-lc quiet ${m}`]);
        if (m % 7 === 0) rows.push([atMin(m, 30), B, `scratch-lc v6 ${m}`]);
    }
    for (let s = 0; s < 50; s++) rows.push([atMin(40, s), A, `scratch-lc burst ${s}`]);
    for (let s = 0; s < 4; s++) rows.push([atMin(55, s * 10), null, `scratch-lc unsourced ${s}`]);
    rows.push([atMin(60, 0), A, 'scratch-lc on the minute']);            // exactly on an edge
    rows.push([new Date(atMin(61).getTime() - 1), A, 'scratch-lc a millisecond before one']);
    await q(`INSERT INTO messages (ts, source_ip, host, app, severity, proto, msg)
             SELECT t, ip::inet, 'scratch-lc-fw', 'scratch-lc', 6, 'syslog', m
               FROM unnest($1::timestamptz[], $2::text[], $3::text[]) AS x(t, ip, m)`,
    [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])]);

    // -- closing minutes: the table's own counts, and the mark moved --
    const c1 = await OPS.closeLogCounts(atMin(0), atMin(70));
    const st1 = await OPS.logCountState();
    const disagree = await q<{ n: string }>(`
        SELECT count(*)::text AS n FROM (
            (SELECT coalesce(source_ip, '0.0.0.0'::inet) AS ip, date_trunc('minute', ts) AS m, count(*)::int AS n
               FROM messages WHERE ts >= $1 AND ts < $2 GROUP BY 1, 2
             EXCEPT SELECT source_ip, minute, stored FROM log_counts)
            UNION ALL
            (SELECT source_ip, minute, stored FROM log_counts WHERE stored IS NOT NULL
             EXCEPT SELECT coalesce(source_ip, '0.0.0.0'::inet), date_trunc('minute', ts), count(*)::int
               FROM messages WHERE ts >= $1 AND ts < $2 GROUP BY 1, 2)) d`, [atMin(0), atMin(70)]);
    eq('70 minutes closed: the mark moved, and every sender-minute holds the table\'s own count - the unsourced under 0.0.0.0',
        [c1.ok ? c1.rows[0]?.moved : c1.reason, st1.ok ? st1.rows[0]?.exact_through.getTime() : null, disagree[0]?.n,
            (await q<{ n: number }>(`SELECT stored AS n FROM log_counts WHERE source_ip = '0.0.0.0' AND minute = $1`, [atMin(55)]))[0]?.n],
        [1, atMin(70).getTime(), '0', 4]);
    const stale = await OPS.closeLogCounts(atMin(0), atMin(90));
    const st2 = await OPS.logCountState();
    const shortOf = await q<{ n: string }>(
        'SELECT count(*)::text AS n FROM log_counts WHERE stored IS NOT NULL AND received < stored');
    eq('and no minute is left with fewer lines received than stored: the table\'s count raises a received count that was short',
        shortOf[0]?.n, '0');
    eq('a close from where the mark no longer is moves nothing',
        [stale.ok ? stale.rows[0]?.moved : stale.reason, st2.ok ? st2.rows[0]?.exact_through.getTime() : null], [0, atMin(70).getTime()]);
    await q('DELETE FROM log_counts WHERE minute >= $1', [atMin(70)]);    // what that stale close wrote past the mark

    // -- the bars, from the counts and from the lines --
    // The truth for any window and sender, bar by bar, straight from the table.
    const truth = async (from: Date, to: Date, sec: number, ip: string | null): Promise<Record<string, number>> => {
        const r = await q<{ b: string; n: string }>(`
            SELECT floor(extract(epoch FROM ts) / $3::int)::bigint::text AS b, count(*)::text AS n
              FROM messages WHERE ts >= $1 AND ts < $2 AND ($4::text IS NULL OR source_ip <<= $4::inet) GROUP BY 1`,
        [from, to, sec, ip]);
        return Object.fromEntries(r.map((x) => [x.b, Number(x.n)]));
    };
    const shown = (by: { frame: { first: number }; counts: number[] }): Record<string, number> =>
        Object.fromEntries(by.counts.map((n, i) => [String(by.frame.first + i), n]).filter(([, n]) => (n as number) > 0));
    const cases: Array<[string, Date, Date, string | null, 'counts' | 'scan']> = [
        ['whole minutes, no filter', atMin(5), atMin(65), null, 'counts'],
        ['starting and ending mid-minute', atMin(5, 20), atMin(64, 41), null, 'counts'],
        ['a sender', atMin(5, 20), atMin(64, 41), A, 'counts'],
        ['the IPv6 sender', atMin(0), atMin(69, 59), B, 'counts'],
        ['a block holding the sender', atMin(5, 20), atMin(64, 41), '192.0.2.0/24', 'counts'],
        ['every IPv4 address: not the unsourced lines, in the table or the counts', atMin(35), atMin(68), '0.0.0.0/0', 'counts'],
        ['past the mark: the closed part from the counts, the rest from the lines', atMin(30, 10), atMin(95, 5), null, 'counts'],
        ['past the mark, a sender', atMin(30, 10), atMin(95, 5), A, 'counts'],
        ['an edge on the minute, and a line a millisecond inside it', atMin(60), atMin(61), null, 'scan'],
        ['wholly past the mark', atMin(72), atMin(98), null, 'scan'],
        ['from before the counts began: the lines up to then, the counts after', atMin(-20, 10), atMin(40), null, 'counts'],
        ['wholly before the counts began', atMin(-40), atMin(-5), null, 'scan'],
    ];
    const wrong: string[] = [];
    for (const [name, from, to, ip, want] of cases) {
        const f = { from, to, ...(ip === null ? {} : { sourceIp: ip }) } as never;
        const by = await OPS.countMessagesByTime(f, 0);
        const plain = await OPS.countMessages(f);
        if (!by.ok || !plain.ok) { wrong.push(`${name}: refused`); continue; }
        const t = await truth(from, to, by.frame.sec, ip);
        if (by.via !== want) wrong.push(`${name}: answered by ${by.via}, wanted ${want}`);
        if (by.total !== plain.rows[0]?.n) wrong.push(`${name}: total ${by.total}, the count says ${plain.rows[0]?.n}`);
        if (JSON.stringify(shown(by)) !== JSON.stringify(t)) wrong.push(`${name}: bars ${JSON.stringify(shown(by))} vs ${JSON.stringify(t)}`);
    }
    eq(`${cases.length} windows: answered from where they should be, and the bars are the table's, bar for bar`, wrong, []);
    // Lines from before counting began, inside such a window, must be in its bars.
    await q(`INSERT INTO messages (ts, source_ip, host, app, severity, proto, msg)
             VALUES ($1, $2::inet, 'scratch-lc-fw', 'scratch-lc', 6, 'syslog', 'scratch-lc before the counts')`, [atMin(-10, 20), A]);
    const early = await OPS.countMessagesByTime({ from: atMin(-20, 10), to: atMin(40) } as never, 0);
    const earlyPlain = await OPS.countMessages({ from: atMin(-20, 10), to: atMin(40) } as never);
    eq('a line from before counting began is in the bars of a window that reaches back to it',
        early.ok && earlyPlain.ok ? [early.via, early.total === earlyPlain.rows[0]?.n,
            early.counts[Math.floor(atMin(-10).getTime() / 1000 / early.frame.sec) - early.frame.first]] : 'refused', ['counts', true, 1]);
    const zoned = await OPS.countMessagesByTime({ from: atMin(5, 20), to: atMin(64, 41) } as never, 345);
    const plainZ = await OPS.countMessages({ from: atMin(5, 20), to: atMin(64, 41) } as never);
    eq('in a zone 5:45 ahead: still from the counts, still the count',
        zoned.ok && plainZ.ok ? [zoned.via, zoned.total === plainZ.rows[0]?.n] : 'refused', ['counts', true]);
    const hosted = await OPS.countMessagesByTime({ from: atMin(5), to: atMin(65), host: 'scratch-lc-fw' } as never, 0);
    eq('a host filter is counted from the lines, as before', hosted.ok ? hosted.via : hosted.reason, 'scan');

    // A count that is WRONG must show: this is what the bars would do with one,
    // and so what the mark's rule exists to prevent.
    await q(`UPDATE log_counts SET stored = stored + 1000 WHERE source_ip = $1 AND minute = $2`, [A, atMin(20)]);
    const lied = await OPS.countMessagesByTime({ from: atMin(5), to: atMin(65) } as never, 0);
    const honest = await OPS.countMessages({ from: atMin(5), to: atMin(65) } as never);
    eq('(the instrument can fail: a count 1,000 too high comes out 1,000 too high)',
        lied.ok && honest.ok ? Number(lied.total) - Number(honest.rows[0]?.n) : 'refused', 1000);
    await q(`UPDATE log_counts SET stored = stored - 1000 WHERE source_ip = $1 AND minute = $2`, [A, atMin(20)]);

    // -- closing with what the worker holds: added, and only from where the mark stands --
    // What a worker would hold for minutes 70 to 79: the table's lines, by sender and minute.
    const heldFor = async (from: Date, to: Date): Promise<{ ips: string[]; minutes: Date[]; counts: number[] }> => {
        const r = await q<{ ip: string; m: Date; n: number }>(`
            SELECT host(coalesce(source_ip, '0.0.0.0'::inet)) AS ip, date_trunc('minute', ts) AS m, count(*)::int AS n
              FROM messages WHERE ts >= $1 AND ts < $2 GROUP BY 1, 2`, [from, to]);
        return { ips: r.map((x) => x.ip), minutes: r.map((x) => x.m), counts: r.map((x) => x.n) };
    };
    const differing = async (from: Date, to: Date): Promise<string | undefined> => (await q<{ n: string }>(`
        SELECT count(*)::text AS n FROM (
            (SELECT coalesce(source_ip, '0.0.0.0'::inet) AS ip, date_trunc('minute', ts) AS m, count(*)::int AS n
               FROM messages WHERE ts >= $1 AND ts < $2 GROUP BY 1, 2
             EXCEPT SELECT source_ip, minute, stored FROM log_counts)
            UNION ALL
            (SELECT source_ip, minute, stored FROM log_counts WHERE stored IS NOT NULL AND minute >= $1 AND minute < $2
             EXCEPT SELECT coalesce(source_ip, '0.0.0.0'::inet), date_trunc('minute', ts), count(*)::int
               FROM messages WHERE ts >= $1 AND ts < $2 GROUP BY 1, 2)) d`, [from, to]))[0]?.n;
    const h70 = await heldFor(atMin(70), atMin(80));
    const wrongFrom = await OPS.closeLogCountsHeld(atMin(60), atMin(80), h70.ips, h70.minutes, h70.counts);
    const untouched = (await q<{ n: string }>('SELECT count(*)::text AS n FROM log_counts WHERE minute >= $1 AND stored IS NOT NULL', [atMin(70)]))[0]?.n;
    eq('held counts offered from where the mark is not: the mark stays and NOTHING is added',
        [wrongFrom.ok ? wrongFrom.rows[0] : wrongFrom.reason, untouched, (await OPS.logCountState()).ok], [{ moved: 0, rows: 0 }, '0', true]);
    const h1 = await OPS.closeLogCountsHeld(atMin(70), atMin(80), h70.ips, h70.minutes, h70.counts);
    const st3 = await OPS.logCountState();
    eq('offered from where it is: added, the mark moved, and minutes 70 to 79 hold the table\'s counts',
        [h1.ok ? h1.rows[0]?.moved : h1.reason, st3.ok ? st3.rows[0]?.exact_through.getTime() : null, await differing(atMin(70), atMin(80))],
        [1, atMin(80).getTime(), '0']);
    const again = await OPS.closeLogCountsHeld(atMin(70), atMin(80), h70.ips, h70.minutes, h70.counts);
    eq('the same close sent again (its answer was lost) adds nothing a second time',
        [again.ok ? again.rows[0] : again.reason, await differing(atMin(70), atMin(80))], [{ moved: 0, rows: 0 }, '0']);
    // A line that reaches a closed minute late is ADDED to it by the next close.
    await q(`INSERT INTO messages (ts, source_ip, host, app, severity, proto, msg)
             VALUES ($1, $2::inet, 'scratch-lc-fw', 'scratch-lc', 6, 'syslog', 'scratch-lc late')`, [atMin(75, 30), A]);
    const late = await OPS.closeLogCountsHeld(atMin(80), atMin(81), [A, A], [atMin(75), atMin(80)], [1, 1]);
    eq('a late line into a closed minute is added to that minute, not set over it',
        [late.ok ? late.rows[0]?.moved : late.reason, await differing(atMin(70), atMin(81))], [1, '0']);
    const viaHeld = await OPS.countMessagesByTime({ from: atMin(40, 10), to: atMin(80, 5) } as never, 0);
    const plainHeld = await OPS.countMessages({ from: atMin(40, 10), to: atMin(80, 5) } as never);
    eq('and the bars over minutes closed both ways are still the count',
        viaHeld.ok && plainHeld.ok ? [viaHeld.via, viaHeld.total === plainHeld.rows[0]?.n] : 'refused', ['counts', true]);

    // -- counting closed minutes again: the table's counts set, what it does not hold cleared, the mark left --
    await q(`UPDATE log_counts SET stored = 999 WHERE source_ip = $1 AND minute = $2`, [A, atMin(72)]);
    await q(`INSERT INTO log_counts (source_ip, minute, received, stored) VALUES ('192.0.2.83', $1, 0, 5)`, [atMin(73)]);
    const rc = await OPS.recountLogCounts(atMin(70), atMin(81));
    const st4 = await OPS.logCountState();
    eq('a wrong count is set right, a count for lines the table does not hold is cleared, and the mark does not move',
        [rc.ok, await differing(atMin(70), atMin(81)),
            (await q<{ s: number | null }>(`SELECT stored AS s FROM log_counts WHERE source_ip = '192.0.2.83'`))[0]?.s,
            st4.ok ? st4.rows[0]?.exact_through.getTime() : null],
        [true, '0', null, atMin(81).getTime()]);
    await q(`DELETE FROM log_counts WHERE source_ip = '192.0.2.83'`);

    // -- a device's page --
    await q(`INSERT INTO devices (id, name, host) VALUES (990360, 'scratch-lc-dev', $1::inet)`, [A]);
    // A minute the device was only RECEIVED in (nothing stored: shed), and one the other sender had.
    await OPS.addLogCounts([A, B], [atMin(99), atMin(99)], [50, 9]);
    const dl = await OPS.deviceLogCounts('scratch-lc-dev', atMin(0), atMin(100), 900, 0, atMin(99));
    const own = await q<{ b: string; n: string }>(`
        SELECT floor(extract(epoch FROM minute) / 900)::bigint::text AS b, sum(received)::text AS n
          FROM log_counts WHERE source_ip = $1::inet AND minute >= $2 AND minute < $3 GROUP BY 1`, [A, atMin(0), atMin(100)]);
    const everyone = await q<{ n: string }>(
        'SELECT sum(received)::text AS n FROM log_counts WHERE minute >= $1 AND minute < $2', [atMin(0), atMin(100)]);
    const shownBars: Record<string, string> = dl.ok
        ? Object.fromEntries(dl.rows.filter((r) => r.k === 'bar').map((r) => [r.b ?? '', r.n ?? '0'])) : {};
    const shownTotal = Object.values(shownBars).reduce((a, n) => a + Number(n), 0);
    eq('its own address\'s received lines, in bars, and since a moment - and not the other sender\'s',
        dl.ok ? [dl.rows.find((r) => r.k === 'address')?.b, dl.rows.find((r) => r.k === 'last')?.n,
            JSON.stringify(shownBars) === JSON.stringify(Object.fromEntries(own.map((r) => [r.b, r.n]))),
            shownTotal > 150, shownTotal < Number(everyone[0]?.n)] : dl.reason,
        [A, '50', true, true, true]);
    const nobody = await OPS.deviceLogCounts('scratch-lc-nobody', atMin(0), atMin(100), 900, 0, atMin(40));
    eq('a device nobody is has no address row', nobody.ok ? nobody.rows.some((r) => r.k === 'address') : nobody.reason, false);

    // -- retention: with the lines' partition, and no sooner --
    const oldest = await q<{ d: string }>(`
        SELECT min(right(c.relname, 8)) AS d FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
         WHERE i.inhparent = 'messages'::regclass AND c.relname ~ '^messages_[0-9]{8}$'`);
    const od = oldest[0]?.d as string;
    const oldestStart = new Date(Date.UTC(Number(od.slice(0, 4)), Number(od.slice(4, 6)) - 1, Number(od.slice(6, 8))));
    await OPS.addLogCounts(['192.0.2.82', '192.0.2.82'], [new Date(oldestStart.getTime() - 60_000), oldestStart], [1, 1]);
    const before = (await q<{ n: string }>('SELECT count(*)::text AS n FROM log_counts'))[0]?.n;
    const pr = await OPS.pruneLogCounts();
    const left = await q<{ m: Date }>(`SELECT minute AS m FROM log_counts WHERE source_ip = '192.0.2.82'`);
    eq('the count from the minute before the oldest day of lines goes; the one on its first minute stays; nothing else is touched',
        [pr.ok ? pr.rows[0]?.n : pr.reason, left.map((r) => r.m.getTime()), (await q<{ n: string }>('SELECT count(*)::text AS n FROM log_counts'))[0]?.n],
        ['1', [oldestStart.getTime()], String(Number(before) - 1)]);

    await OPS.deleteDevices(['scratch-lc-dev']);
    await q(`DELETE FROM messages WHERE host = 'scratch-lc-fw'`);
    await q('DELETE FROM log_counts');
    await q('DELETE FROM log_count_state');
}

// --- 37. the log-rate rule's read of the counts (SLICE-LOG-RATE-PLAN step 3) ---
console.log('\n37. the lines each device\'s address sent over the log-rate rule\'s window:');
{
    await q('DELETE FROM log_counts');
    await q(`DELETE FROM devices WHERE name LIKE 'scratch-lr-%'`);
    await q(`INSERT INTO devices (id, name, host) VALUES
        (990370, 'scratch-lr-fw', '192.0.2.91'), (990371, 'scratch-lr-quiet', '192.0.2.92'),
        (990372, 'scratch-lr-off', '192.0.2.93'), (990373, 'scratch-lr-six', '2001:db8::91')`);
    await q(`UPDATE devices SET enabled = false WHERE name = 'scratch-lr-off'`);
    const minuteNow = async (): Promise<Date> =>
        (await q<{ m: Date }>(`SELECT date_bin('1 minute', now(), 'epoch'::timestamptz) AS m`))[0]!.m;
    // Counts are laid down against the DATABASE's minute, and the reads are
    // run again if a minute turned under them - the statement's "now" is
    // the database's, and the two must be one minute to be compared.
    let got: unknown = null, sec = -1;
    for (let attempt = 0; attempt < 3; attempt++) {
        await q('DELETE FROM log_counts');
        const m0 = await minuteNow();
        const ago = (min: number): Date => new Date(m0.getTime() - min * 60_000);
        const fw = '192.0.2.91';
        await OPS.addLogCounts(
            [fw, fw, fw, fw, fw, fw, fw, '192.0.2.93', '192.0.2.99', '2001:db8::91'],
            [ago(0), ago(1), ago(2), ago(3), ago(4), ago(5), ago(6), ago(0), ago(0), ago(2)],
            [3, 10, 20, 30, 40, 500, 7000, 9, 9, 4]);
        const five = await OPS.alertScanLogRates(5);
        const one = await OPS.alertScanLogRates(1);
        const six = await OPS.alertScanLogRates(6);
        const page = await OPS.deviceLogCounts('scratch-lr-fw', ago(60), new Date(), 900, 0, ago(4));
        const roster = await q<{ host: string }>(`SELECT host(host) AS host FROM devices WHERE name LIKE 'scratch-lr-%' AND enabled ORDER BY name`);
        if ((await minuteNow()).getTime() !== m0.getTime()) continue;
        const pick = (r: typeof five, host: string): unknown => (r.ok
            ? r.rows.filter((x) => x.host === host).map((x) => [x.whole, x.oldest]) : r.reason);
        sec = five.ok ? five.rows[0]?.sec ?? -1 : -1;
        got = {
            hosts: five.ok ? five.rows.map((x) => x.host).sort() : five.reason,
            five: pick(five, fw), one: pick(one, fw), six: pick(six, fw), v6: pick(five, '2001:db8::91'),
            secs: five.ok ? new Set(five.rows.map((x) => x.sec)).size : 0,
            page: page.ok ? [page.rows.find((x) => x.k === 'last')?.n, page.rows.find((x) => x.k === 'oldest')?.n] : page.reason,
            rosterHas: five.ok ? five.rows.every((x) => roster.some((d) => d.host === x.host)) : false,
        };
        break;
    }
    eq('five minutes: this minute and the four before it as one sum, the minute the window is leaving apart, and nothing older; '
        + 'only addresses an ENABLED device is at, and only those that sent something; an IPv6 address by the roster\'s spelling',
    got, {
        hosts: ['192.0.2.91', '2001:db8::91'],
        five: [[103, 500]], one: [[3, 10]], six: [[603, 7000]], v6: [[4, 0]],
        secs: 1, page: ['103', '500'], rosterHas: true,
    });
    eq('how far into its minute the database is, for the share of the oldest: a number from 0 up to 60', sec >= 0 && sec < 60, true);
    await q('DELETE FROM log_counts');
    const empty = await OPS.alertScanLogRates(5);
    eq('no counts, no rows - the scan reads every device as zero', empty.ok ? empty.rows : empty.reason, []);
    await OPS.deleteDevices(['scratch-lr-fw', 'scratch-lr-quiet', 'scratch-lr-off', 'scratch-lr-six']);
}

// --- 38. the alerts report's incidents (IDEAS-2026-11-12) -----------------------
console.log('\n38. every alert raised in a period, and what a window held:');
{
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM alerts WHERE label LIKE 'scratch-ar %'`);
        await q(`DELETE FROM maintenance_schedules WHERE target LIKE 'scratch-ar-%'`);
        await q(`DELETE FROM maintenance_windows WHERE note = 'scratch-ar'`);
        await q(`DELETE FROM devices WHERE name LIKE 'scratch-ar-%'`);
    };
    await wipe();
    await q(`INSERT INTO devices (id, name, host, location) VALUES
        (990380, 'scratch-ar-dc', '192.0.2.101', NULL), (990381, 'scratch-ar-fw', '192.0.2.102', NULL),
        (990382, 'scratch-ar-loc', '192.0.2.103', 'scratch-ar-room')`);
    // 2026-03-10 in America/Chicago is daylight time (UTC-5). A repeating
    // window on one device at 03:00 for ten minutes; a one-shot on a
    // location 12:00-12:30; a one-shot on everything 20:00-21:00.
    await q(`INSERT INTO maintenance_schedules (scope, target, days, start_time, minutes, tz, note)
             VALUES ('device', 'scratch-ar-dc', '{1,2,3,4,5,6,7}', '03:00', 10, 'America/Chicago', 'scratch-ar')`);
    await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note) VALUES
        ('location', 'scratch-ar-room', '2026-03-10 12:00-05', '2026-03-10 12:30-05', 'scratch-ar'),
        ('all', NULL, '2026-03-10 20:00-05', '2026-03-10 21:00-05', 'scratch-ar')`);
    const put = async (key: string, kind: string, host: string | null, name: string, raised: string, cleared: string | null,
        told: boolean, sev = 'crit'): Promise<string> => (await q<{ id: string }>(
        `INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, cleared_ts, last_seen_ts,
                             notified_raise, notified_clear)
         VALUES ($1, $2, $8, $3, $4, $5, $6::timestamptz, $6::timestamptz, $7::timestamptz, $6::timestamptz, $9, $10)
         RETURNING id::text AS id`,
        [key, cleared === null ? 'active' : 'cleared', kind, host, `scratch-ar ${name}`, raised, cleared, sev, told, cleared !== null]))[0]!.id;
    const D = '2026-03-10';
    const dcIn = await put('device:scratch-ar-dc', 'device-down', 'scratch-ar-dc', 'in the window', `${D} 03:01:10-05`, `${D} 03:03:10-05`, false);
    const dcLate = await put('device:scratch-ar-dc', 'device-down', 'scratch-ar-dc', 'cleared after it', `${D} 03:08:00-05`, `${D} 03:12:00-05`, false);
    const dcTold = await put('device:scratch-ar-dc', 'device-down', 'scratch-ar-dc', 'in it, but sent', `${D} 03:04:00-05`, `${D} 03:06:00-05`, true);
    const fwOpen = await put('device:scratch-ar-fw', 'device-down', 'scratch-ar-fw', 'still open', `${D} 14:00:00-05`, null, true, 'warn');
    const locIn = await put('device:scratch-ar-loc', 'device-down', 'scratch-ar-loc', 'its room\'s window', `${D} 12:05:00-05`, `${D} 12:10:00-05`, false);
    const grpIn = await put('group:location:scratch-ar-room', 'group-down', null, 'the room itself', `${D} 12:06:00-05`, `${D} 12:11:00-05`, false);
    const allIn = await put('device:scratch-ar-fw', 'device-down', 'scratch-ar-fw', 'everything\'s window', `${D} 20:10:00-05`, `${D} 20:20:00-05`, false);
    const dog = await put('watchdog:scratch-ar', 'watchdog', null, 'the watchdog', `${D} 20:11:00-05`, `${D} 20:21:00-05`, false);
    const before = await put('device:scratch-ar-fw', 'device-down', 'scratch-ar-fw', 'the night before', '2026-03-09 23:59:30-05', '2026-03-10 00:01:00-05', true);
    const after = await put('device:scratch-ar-fw', 'device-down', 'scratch-ar-fw', 'the morning after', '2026-03-11 00:00:10-05', '2026-03-11 00:02:00-05', true);
    await q(`INSERT INTO notifications (ts, alert_id, event, channel, ok, detail) VALUES
        ('${D} 14:00:01-05', $1, 'raise', 'email', false, 'refused'), ('${D} 14:01:01-05', $1, 'raise', 'email', true, 'ok'),
        ('${D} 14:01:02-05', $1, 'raise', 'ntfy', true, 'ok'),
        ('${D} 03:04:01-05', $2, 'raise', 'email', true, 'ok'), ('${D} 03:06:01-05', $2, 'clear', 'email', true, 'ok'),
        ('2026-03-09 23:59:31-05', $3, 'raise', 'email', false, 'refused'), ('2026-03-10 00:01:01-05', $3, 'clear', 'email', true, 'ok'),
        ('2026-03-11 00:00:11-05', $4, 'escalate', 'email', true, 'ok')`,
    [fwOpen, dcTold, before, after]);
    // The log reaches every row here unless a case says otherwise: these
    // are dated in March, and the real reach is the alert retention.
    const ALL = 100_000;
    eq('a row made now starts at "nothing stood in for it" - the column\'s default, with neither insert knowing',
        (await q<{ h: string | null }>(`SELECT held_by AS h FROM alerts WHERE id = $1`, [dcIn]))[0]?.h, '');
    // These ten stand for rows from BEFORE the record (slice 75): no reason
    // was ever written for them, and the report judges them by the windows.
    await q(`UPDATE alerts SET held_by = NULL WHERE label LIKE 'scratch-ar %'`);

    const r = await OPS.alertsReport(D, D, 'America/Chicago', 100, ALL);
    const mine = r.ok ? r.rows.filter((x) => x.label.startsWith('scratch-ar ')) : [];
    const by = (id: string): (typeof mine)[number] | undefined => mine.find((x) => x.id === id);
    eq('the day\'s eight, newest first; the night before and the morning after are not in it',
        r.ok ? mine.map((x) => x.id) : r.reason, [dog, allIn, fwOpen, grpIn, locIn, dcLate, dcTold, dcIn]);
    eq('its local day and minute, in the zone asked: 03:01 is minute 181',
        [by(dcIn)?.day, by(dcIn)?.minute, by(allIn)?.minute], [D, 181, 20 * 60 + 10]);
    eq('raised and cleared inside the repeating window, never sent: held, with nothing delivered',
        [by(dcIn)?.told, by(dcIn)?.held, by(dcIn)?.messages, by(dcIn)?.open_s], [false, true, 0, 120]);
    eq('cleared two minutes after the window closed: not held - the settlement\'s moment is the clear',
        [by(dcLate)?.told, by(dcLate)?.held], [false, false]);
    eq('inside the window but its raise was sent: not held, two messages', [by(dcTold)?.told, by(dcTold)?.held, by(dcTold)?.messages], [true, false, 2]);
    eq('still open: no time to clear, not held; two delivered on two channels and one attempt failed',
        [by(fwOpen)?.open_s, by(fwOpen)?.held, by(fwOpen)?.messages, by(fwOpen)?.failed, by(fwOpen)?.severity], [null, false, 2, 1, 'warn']);
    eq('a device held by a one-shot window on its location, and the location\'s own group alert by the same',
        [by(locIn)?.held, by(grpIn)?.held, by(grpIn)?.host], [true, true, null]);
    eq('a window on everything holds a device\'s alert and never the watchdog\'s', [by(allIn)?.held, by(dog)?.held], [true, false]);
    const utc = await OPS.alertsReport(D, D, 'UTC', 100, ALL);
    const mineUtc = utc.ok ? utc.rows.filter((x) => x.label.startsWith('scratch-ar ')) : [];
    eq('the same day asked in UTC is a different day: the night before (04:59 UTC) is in, and what raised after 19:00 local is out',
        utc.ok ? [mineUtc.some((x) => x.id === before), mineUtc.some((x) => x.id === allIn), mineUtc.some((x) => x.id === dog),
            mineUtc.find((x) => x.id === dcIn)?.minute, mineUtc.find((x) => x.id === before)?.day] : utc.reason,
        [true, false, false, 8 * 60 + 1, D]);
    const three = await OPS.alertsReport('2026-03-09', '2026-03-11', 'America/Chicago', 100, ALL);
    eq('three days hold all ten', three.ok ? three.rows.filter((x) => x.label.startsWith('scratch-ar ')).length : three.reason, 10);
    eq('...the last of them included to its last second, and nothing from the day after',
        three.ok ? [three.rows.some((x) => x.id === after), three.rows.some((x) => x.id === before)] : three.reason, [true, true]);
    // SENT IS A MESSAGE ON RECORD, not the row's flag alone. Both of these
    // rows are flagged as notified.
    eq('flagged, with a refused raise and a delivered clear on record: not sent - neither is a delivered raise',
        three.ok ? [three.rows.find((x) => x.id === before)?.told, three.rows.find((x) => x.id === before)?.messages,
            three.rows.find((x) => x.id === before)?.failed] : three.reason, [false, 1, 1]);
    eq('flagged, with a delivered escalate and no raise: sent - somebody was told of it',
        three.ok ? three.rows.find((x) => x.id === after)?.told : three.reason, true);
    const short = await OPS.alertsReport('2026-03-09', '2026-03-11', 'America/Chicago', 100, 90);
    eq('the same rows with the log reaching ninety days, which March is beyond: the flag is all there is, and it is believed',
        short.ok ? [short.rows.find((x) => x.id === before)?.told, short.rows.find((x) => x.id === dcIn)?.told] : short.reason, [true, false]);
    const two = await OPS.alertsReport(D, D, 'America/Chicago', 2, ALL);
    eq('the limit is the newest that many, so one more than the cap says the cap was passed',
        two.ok ? two.rows.map((x) => x.id) : two.reason, r.ok ? r.rows.slice(0, 2).map((x) => x.id) : []);
    // Without the schedule the same night reads as not held: a row from
    // before the record is judged by the windows on record now.
    await q(`DELETE FROM maintenance_schedules WHERE target = 'scratch-ar-dc'`);
    const gone = await OPS.alertsReport(D, D, 'America/Chicago', 100, ALL);
    eq('an old row, with the repeating window removed since: no longer held',
        gone.ok ? gone.rows.find((x) => x.id === dcIn)?.held : gone.reason, false);

    // -- the record (slice 75): written by the settlement, read by the report --
    const today = (await q<{ d: string; y: string; t: string }>(
        `SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d,
                to_char((now() - interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS y,
                to_char((now() + interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS t`))[0]!;
    const recent = async (key: string, host: string, name: string, minAgoRaised: number, minAgoCleared: number): Promise<string> =>
        (await q<{ id: string }>(
            `INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, cleared_ts, last_seen_ts,
                                 notified_raise, notified_clear)
             VALUES ($1, 'cleared', 'crit', 'device-down', $2, $3, now() - make_interval(mins => $4::int),
                     now() - make_interval(mins => $4::int), now() - make_interval(mins => $5::int),
                     now() - make_interval(mins => $5::int), false, false)
             RETURNING id::text AS id`, [key, host, `scratch-ar ${name}`, minAgoRaised, minAgoCleared]))[0]!.id;
    const win = (await q<{ id: string }>(
        `INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note)
         VALUES ('device', 'scratch-ar-dc', now() - interval '20 minutes', now() + interval '20 minutes', 'scratch-ar')
         RETURNING id::text AS id`))[0]!.id;
    await q(`INSERT INTO notify_policy (scope, target, note) VALUES ('device', 'scratch-ar-fw', 'scratch-ar')`);
    const inWin = await recent('device:scratch-ar-dc', 'scratch-ar-dc', 'settled in a window', 10, 8);
    const inPol = await recent('device:scratch-ar-fw', 'scratch-ar-fw', 'settled under a policy', 10, 8);
    const sw = await OPS.settleInWindowClears();
    const sp = await OPS.settleUnderPolicyClears();
    const marks = await q<{ id: string; h: string | null; c: boolean }>(
        `SELECT id::text AS id, held_by AS h, notified_clear AS c FROM alerts WHERE id = ANY($1::bigint[]) ORDER BY id`, [[inWin, inPol]]);
    eq('the window settlement waives its clear and writes "maintenance"; the policy settlement its own and writes "policy"',
        [sw.ok ? sw.rows[0]?.n : sw.reason, sp.ok ? sp.rows[0]?.n : sp.reason,
            marks.find((m) => m.id === inWin), marks.find((m) => m.id === inPol)],
        ['1', '1', { id: inWin, h: 'maintenance', c: true }, { id: inPol, h: 'policy', c: true }]);
    const held1 = await OPS.alertsReport(today.y, today.t, 'UTC', 100, 90);
    eq('the report reads the record: the window\'s is held, the policy\'s is not',
        held1.ok ? [held1.rows.find((x) => x.id === inWin)?.held, held1.rows.find((x) => x.id === inPol)?.held] : held1.reason, [true, false]);
    // THE CASE THE RECORD IS FOR: the patch finishes early and the window
    // is cancelled, which deletes it.
    const cancelled = await OPS.cancelMaintenanceWindow(win);
    const held2 = await OPS.alertsReport(today.y, today.t, 'UTC', 100, 90);
    eq('the window cancelled a minute later - deleted - and what it held is still held',
        [cancelled.ok ? cancelled.rows.length : cancelled.reason,
            (await q<{ n: string }>(`SELECT count(*)::text AS n FROM maintenance_windows WHERE id = $1::bigint`, [win]))[0]?.n,
            held2.ok ? held2.rows.find((x) => x.id === inWin)?.held : held2.reason],
        [1, '0', true]);
    // ...and the other way: a NEW row nothing stood in for, never sent (a
    // channel refused it), is not held by a window made afterwards.
    const refused = await recent('device:scratch-ar-loc', 'scratch-ar-loc', 'refused, no window then', 10, 8);
    await q(`UPDATE alerts SET notified_clear = true WHERE id = $1::bigint`, [refused]);
    await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note)
             VALUES ('device', 'scratch-ar-loc', now() - interval '30 minutes', now() + interval '30 minutes', 'scratch-ar')`);
    const held3 = await OPS.alertsReport(today.y, today.t, 'UTC', 100, 90);
    const sameOld = await q<{ id: string }>(`UPDATE alerts SET held_by = NULL WHERE id = $1::bigint RETURNING id::text AS id`, [refused]);
    const held4 = await OPS.alertsReport(today.y, today.t, 'UTC', 100, 90);
    eq('a new row nothing stood in for is NOT held by a window made since; the same row without the record would have read as held',
        [held3.ok ? held3.rows.find((x) => x.id === refused)?.held : held3.reason, sameOld.length,
            held4.ok ? held4.rows.find((x) => x.id === refused)?.held : held4.reason],
        [false, 1, true]);
    // AN INSTALL WITH NO CHANNEL: dispatch attempts nothing and marks the
    // raise settled, so a channel set later owes no backlog. Ten minutes
    // old, well inside the log's reach, and nothing in the log.
    const bare = await recent('device:scratch-ar-bare', 'scratch-ar-bare', 'raised with no channel set', 10, 8);
    await q(`UPDATE alerts SET notified_raise = true, notified_clear = true WHERE id = $1::bigint`, [bare]);
    const bare1 = await OPS.alertsReport(today.y, today.t, 'UTC', 100, 90);
    await q(`INSERT INTO notifications (alert_id, event, channel, ok, detail) VALUES ($1, 'raise', 'email', true, 'ok')`, [bare]);
    const bare2 = await OPS.alertsReport(today.y, today.t, 'UTC', 100, 90);
    eq('flagged as notified with nothing in the log: not sent, and no window held it; with a delivered raise on record: sent',
        [bare1.ok ? [bare1.rows.find((x) => x.id === bare)?.told, bare1.rows.find((x) => x.id === bare)?.held,
            bare1.rows.find((x) => x.id === bare)?.messages] : bare1.reason,
        bare2.ok ? bare2.rows.find((x) => x.id === bare)?.told : bare2.reason],
        [[false, false, 0], true]);
    await q(`DELETE FROM notify_policy WHERE note = 'scratch-ar'`);
    await wipe();
}

// --- 39. a watched sensor with no reading (sql/slice76.sql) -----------------------------
console.log('\n39. a watched sensor with no reading: the poll counts it, the scan warns after an hour of it:');
{
    const DEV = 'scratch-blank', OTHER = 'scratch-blank-other';
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM alerts WHERE alert_key LIKE 'noreading:BLK%' OR alert_key = 'watchdog:collector'
                    OR host IN ($1, $2)`, [DEV, OTHER]);
        await OPS.deleteDevices([DEV, OTHER]);
    };
    await wipe();
    await q(`INSERT INTO devices (id, name, host, status, poll_interval_s, last_poll_ts, last_seen_ts) VALUES
             (990039, $1, '192.0.2.39', 'up', 30, now(), now()),
             (990040, $2, '192.0.2.40', 'up', 300, now(), now())`, [DEV, OTHER]);
    const x = JSON.stringify({ style: 'div', valueOid: '1.3.6.1.4.1.99999.1.0', div: 1 });
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, source, extra) VALUES
             (990901, 990039, 'cpu',  'cpu', 'CPU',       'BLK1', true,  'snmp',  $1::jsonb),
             (990902, 990039, 'fs',   '31',  '/mnt/pool', 'BLK2', true,  'snmp',  $1::jsonb),
             (990903, 990039, 'mem',  '1',   'Memory',    'BLK3', true,  'snmp',  $1::jsonb),
             (990904, 990039, 'temp', 't1',  'Temp',      'BLK4', true,  'snmp',  $1::jsonb),
             (990905, 990039, 'if',   '1',   'eth0',      'BLK5', true,  'snmp',  NULL),
             (990906, 990039, 'fan',  'f1',  'Fan',       'BLK6', false, 'snmp',  $1::jsonb),
             (990907, 990039, 'svc-http', NULL, 'web',    'BLK7', true,  'probe', $1::jsonb),
             (990908, 990039, 'temp', 't2',  'No instruction', 'BLK8', true, 'snmp', NULL),
             (990909, 990040, 'temp', 't1',  'Temp',      'BLK9', true,  'snmp',  $1::jsonb)`, [x]);
    const counts = async (): Promise<Record<string, number>> => Object.fromEntries((await q<{ code: string; n: number }>(
        `SELECT code, lv_blank_polls AS n FROM entities WHERE code LIKE 'BLK%' ORDER BY code`)).map((r) => [r.code, r.n]));
    // One poll's write for the device's rows, as the collector makes it:
    // [id, v0, v1] each.
    const poll = async (rows: Array<[string, number | null, number | null]>): Promise<void> => {
        const w = await OPS.updateLastValuesBatch(rows.map((r) => r[0]), new Date(), rows.map(() => null), rows.map(() => null),
            rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map(() => null), rows.map(() => null), rows.map(() => null), rows.map(() => null));
        if (!w.ok) throw new Error(`last-value write refused (${w.reason})`);
    };
    eq('every row starts at 0', Object.values(await counts()).every((n) => n === 0), true);
    await poll([['990901', 12, null], ['990902', 50, 100], ['990903', 40, 100], ['990904', 41, null], ['990905', 1000, 1000]]);
    eq('a poll with a reading for each leaves every count at 0', await counts(),
        { BLK1: 0, BLK2: 0, BLK3: 0, BLK4: 0, BLK5: 0, BLK6: 0, BLK7: 0, BLK8: 0, BLK9: 0 });
    // The processor answers nothing; the filesystem gives a used figure and
    // a total of 0; memory a total and no used; the temperature reads; the
    // interface has no rate yet, which is no business of this count.
    await poll([['990901', null, null], ['990902', 50, 0], ['990903', null, 100], ['990904', 41, null], ['990905', null, null]]);
    eq('a blank poll counts one: no value, a filesystem with no total, memory with no used - and never an interface',
        await counts(), { BLK1: 1, BLK2: 1, BLK3: 1, BLK4: 0, BLK5: 0, BLK6: 0, BLK7: 0, BLK8: 0, BLK9: 0 });
    await poll([['990901', null, null], ['990902', 50, null], ['990903', null, null], ['990904', 41, null], ['990905', 5, 5]]);
    eq('and one more on the next', [(await counts()).BLK1, (await counts()).BLK2, (await counts()).BLK3], [2, 2, 2]);
    await poll([['990901', 0, null], ['990902', 50, null], ['990903', 40, 100], ['990904', null, null]]);
    eq('a reading sets it back to 0 - a reading of 0 is a reading - while the others go on; a temperature starts',
        await counts(), { BLK1: 0, BLK2: 3, BLK3: 0, BLK4: 1, BLK5: 0, BLK6: 0, BLK7: 0, BLK8: 0, BLK9: 0 });
    // A service check is written by its own statement, but a row of one
    // reaching this one must not count either.
    await poll([['990907', null, null]]);
    eq('a service check\'s row with no value does not count', (await counts()).BLK7, 0);

    // BLANK IS WHAT THE SCAN CANNOT JUDGE: for each kind and pair of values,
    // the write counts the poll if and only if the scan's value is NULL.
    const pairs: Array<[number | null, number | null]> = [[null, null], [null, 100], [5, null], [5, 0], [5, 100], [0, 100], [0, null], [0, 0]];
    const ids: Record<string, string> = { cpu: '990901', fs: '990902', mem: '990903', temp: '990904' };
    const disagree: string[] = [];
    for (const [kind, id] of Object.entries(ids)) {
        for (const [v0, v1] of pairs) {
            await q(`UPDATE entities SET lv_blank_polls = 0 WHERE id = $1::bigint`, [id]);
            await poll([[id, v0, v1]]);
            const counted = (await q<{ n: number }>(`SELECT lv_blank_polls AS n FROM entities WHERE id = $1::bigint`, [id]))[0]?.n === 1;
            const scan = await OPS.alertScanSensors();
            const row = scan.ok ? scan.rows.find((r) => r.device_name === DEV && r.name === { cpu: 'CPU', fs: '/mnt/pool', mem: 'Memory', temp: 'Temp' }[kind]) : undefined;
            if (row === undefined || !row.fresh || counted !== (row.value === null)) disagree.push(`${kind} ${v0}/${v1}`);
        }
    }
    eq('counted by the write exactly when the scan has no value to judge: 4 kinds, 8 pairs of values each', disagree, []);

    // A POLL THAT LEFT SENSORS UNREAD: the deadline, or the pass failing.
    await q(`UPDATE entities SET lv_blank_polls = 0 WHERE code LIKE 'BLK%'`);
    const unread = await OPS.countUnreadSensors('990039', ['990901', '990905']);
    eq('the watched sensors the poll did not write count one each - not the one it wrote, the interface, the untracked fan, '
        + 'the service check, a row with no instruction, or another device\'s',
        [unread.ok, await counts()], [true, { BLK1: 0, BLK2: 1, BLK3: 1, BLK4: 1, BLK5: 0, BLK6: 0, BLK7: 0, BLK8: 0, BLK9: 0 }]);
    await OPS.countUnreadSensors('990039', []);
    eq('with nothing written at all, every watched sensor of the device', await counts(),
        { BLK1: 1, BLK2: 2, BLK3: 2, BLK4: 2, BLK5: 0, BLK6: 0, BLK7: 0, BLK8: 0, BLK9: 0 });

    // WHAT THE SCAN READS: the counts above 0, with the poll interval.
    await q(`UPDATE entities SET lv_blank_polls = 7 WHERE code IN ('BLK6', 'BLK9')`);
    const read = async (): Promise<Array<[string, number, number]>> => {
        const r = await OPS.alertScanBlankSensors();
        if (!r.ok) throw new Error(r.reason);
        return r.rows.filter((b) => b.code.startsWith('BLK')).map((b): [string, number, number] => [b.code, b.polls, b.poll_interval_s])
            .sort((a, b) => a[0].localeCompare(b[0]));
    };
    eq('the watched sensors above 0, each with its device\'s interval - not an untracked one whatever its count',
        await read(), [['BLK1', 1, 30], ['BLK2', 2, 30], ['BLK3', 2, 30], ['BLK4', 2, 30], ['BLK9', 7, 300]]);
    await q(`UPDATE devices SET snmp_enabled = false WHERE name = $1`, [OTHER]);
    eq('a device whose SNMP was switched off keeps its count and is not read', (await read()).map((r) => r[0]), ['BLK1', 'BLK2', 'BLK3', 'BLK4']);
    await q(`UPDATE devices SET snmp_enabled = true, enabled = false WHERE name = $1`, [OTHER]);
    eq('nor a disabled device', (await read()).map((r) => r[0]), ['BLK1', 'BLK2', 'BLK3', 'BLK4']);
    await q(`UPDATE devices SET enabled = true, last_poll_ts = NULL WHERE name = $1`, [OTHER]);
    eq('nor one never polled', (await read()).map((r) => r[0]), ['BLK1', 'BLK2', 'BLK3', 'BLK4']);
    await q(`UPDATE devices SET last_poll_ts = now() WHERE name = $1`, [OTHER]);
    // WHETHER A COUNT IS BEING KEPT: its device polled within three of its
    // intervals. Five minutes is ten of one device's and one of the other's.
    const current = async (): Promise<Array<[string, boolean]>> => {
        const r = await OPS.alertScanBlankSensors();
        if (!r.ok) throw new Error(r.reason);
        return r.rows.filter((b) => b.code.startsWith('BLK')).map((b): [string, boolean] => [b.code, b.current])
            .sort((a, b) => a[0].localeCompare(b[0]));
    };
    eq('polled a moment ago: every count is current', (await current()).every((c) => c[1]), true);
    await q(`UPDATE devices SET last_poll_ts = now() - interval '5 minutes' WHERE name IN ($1, $2)`, [DEV, OTHER]);
    eq('not polled for five minutes: not current at a 30 s interval, current at a 5 min one', await current(),
        [['BLK1', false], ['BLK2', false], ['BLK3', false], ['BLK4', false], ['BLK9', true]]);
    await q(`UPDATE devices SET last_poll_ts = now() WHERE name IN ($1, $2)`, [DEV, OTHER]);

    // A COUNT STARTS AGAIN WHEN TRACKING CHANGES - every statement that
    // writes `tracked`. Found on the lab: a sensor untracked while blank
    // kept its count, and tracked again was raised on it before any poll
    // had asked it.
    const one = async (code: string): Promise<[boolean, number]> => {
        const r = (await q<{ tracked: boolean; n: number }>(`SELECT tracked, lv_blank_polls AS n FROM entities WHERE code = $1`, [code]))[0]!;
        return [r.tracked, r.n];
    };
    await q(`UPDATE entities SET lv_blank_polls = 138 WHERE code IN ('BLK2', 'BLK3', 'BLK4')`);
    await OPS.setEntitiesTrackedByCode('990039', ['BLK2'], [false]);
    const untracked = await one('BLK2');
    await q(`UPDATE entities SET lv_blank_polls = 138 WHERE code = 'BLK2'`);   // as a row untracked before this fix holds it
    await OPS.setEntitiesTrackedByCode('990039', ['BLK2'], [true]);
    eq('untracked by its code: the count goes to 0; tracked again with an old count on the row: 0',
        [untracked, await one('BLK2')], [[false, 0], [true, 0]]);
    const same = await OPS.setEntitiesTrackedByCode('990039', ['BLK3'], [true]);
    eq('a toggle that changes nothing writes nothing: the count stands',
        [same.ok && same.rows.length, await one('BLK3')], [0, [true, 138]]);
    await OPS.retrackEntities('990039', ['temp'], ['t1'], [false]);
    const reOff = await one('BLK4');
    await OPS.retrackEntities('990039', ['temp'], ['t1'], [true]);
    eq('the same by kind and index, as Rediscover\'s reset writes it', [reOff, await one('BLK4')], [[false, 0], [true, 0]]);
    // The re-pin: a row that only moves keeps its count (its next reading
    // decides); a parked one is untracked in that write, and its count goes.
    await q(`UPDATE entities SET lv_blank_polls = 5 WHERE code = 'BLK4'`);
    const moved = await OPS.repinSensors('990039', [{ id: '990904', snmpIndex: 't9', extra: x }]);
    const parked = await OPS.repinSensors('990039', [{ id: '990903', snmpIndex: '1', extra: x, park: true }]);
    eq('a re-pin that moves a row keeps its count; one that parks it sets it to 0 with its tracking',
        [moved.ok && moved.rows.length, await one('BLK4'), parked.ok && parked.rows.length, await one('BLK3')],
        [1, [true, 5], 1, [false, 0]]);
    await q(`UPDATE entities SET tracked = true WHERE code = 'BLK3'`);

    // THROUGH THE SCAN. The device polls every 30 s, so the hour that ships
    // is 120 polls; scan counts come from CONFIG as test-scan.ts takes them.
    // The stand-in service check goes first: it is no real check, and the
    // scan's own read of checks has no business with it.
    await q(`DELETE FROM entities WHERE code = 'BLK7'`);
    const need = Math.max(3, Math.ceil(CONFIG.noReadingAlertMin * 60 / 30));
    const alertOf = async (code: string) => (await q<{ state: string; severity: string; kind: string; value: number | null;
        threshold: number | null; unit: string; label: string; nr: boolean; reason: string | null }>(
        `SELECT state, severity, kind, value::float8 AS value, threshold::float8 AS threshold, unit, label, notified_raise AS nr,
                clear_reason AS reason
           FROM alerts WHERE alert_key = $1 ORDER BY id DESC LIMIT 1`, [`noreading:${code}`]))[0] ?? null;
    const scans = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await scanTick(); };
    await q(`UPDATE entities SET lv_blank_polls = 0, lv_ts = now(), lv_v0 = 40, lv_v1 = 100 WHERE code LIKE 'BLK%'`);
    await q(`UPDATE entities SET lv_blank_polls = $1, lv_v0 = NULL WHERE code = 'BLK1'`, [need - 1]);
    await scans(CONFIG.alertRaiseScans + 1);
    eq('one poll short of the hour: nothing raised, nothing pending', await alertOf('BLK1'), null);
    await q(`UPDATE entities SET lv_blank_polls = $1 WHERE code = 'BLK1'`, [need]);
    await scans(CONFIG.alertRaiseScans);
    const up = await alertOf('BLK1');
    eq('the hour: a warn, in minutes against the hold, named for the sensor, and owed to the notify pass',
        up === null ? null : [up.state, up.severity, up.kind, up.value, up.threshold, up.unit, up.label, up.nr],
        ['active', 'warn', 'no-reading', CONFIG.noReadingAlertMin, CONFIG.noReadingAlertMin, ' min', `${DEV} CPU not reading`, false]);
    eq('and no other sensor of the device raised with it',
        (await q<{ n: string }>(`SELECT count(*)::text AS n FROM alerts WHERE alert_key LIKE 'noreading:BLK%' AND state <> 'cleared'`))[0]?.n, '1');
    // A COUNT NOTHING IS KEEPING CURRENT: the device not polled for five
    // minutes - the collector stopped, or SNMP switched back on and the
    // first poll not yet made. The open alert must neither clear nor age,
    // and a second sensor with an old count past the hour must not raise.
    await q(`UPDATE devices SET last_poll_ts = now() - interval '5 minutes' WHERE name = $1`, [DEV]);
    await q(`UPDATE entities SET lv_blank_polls = $1, lv_v0 = NULL WHERE code = 'BLK2'`, [need + 5]);
    await scans(CONFIG.alertRaiseScans + CONFIG.alertClearScans + 1);
    const stale = await alertOf('BLK1');
    eq('a device no poll has reached lately: its open alert is held, and an old count past the hour raises nothing',
        [stale === null ? null : [stale.state, stale.reason], await alertOf('BLK2')], [['active', null], null]);
    await q(`UPDATE entities SET lv_blank_polls = 0, lv_v0 = 40 WHERE code = 'BLK2'`);
    await q(`UPDATE devices SET last_poll_ts = now() WHERE name = $1`, [DEV]);
    // THE SCHEMA BEHIND THE CODE, made on purpose: the count's column gone.
    // The scan must not throw, the open alert must neither clear nor age,
    // and a threshold alert beside it must still be judged.
    await q(`ALTER TABLE entities RENAME COLUMN lv_blank_polls TO lv_blank_polls_gone`);
    let threw = '';
    try {
        await q(`UPDATE entities SET lv_v0 = 99, lv_v1 = 100, lv_ts = now() WHERE code = 'BLK3'`);
        await scans(CONFIG.alertClearScans + CONFIG.alertRaiseScans + 1);
    } catch (err) { threw = (err as Error).message; }
    const during = await alertOf('BLK1');
    const mem = (await q<{ state: string; kind: string }>(
        `SELECT state, kind FROM alerts WHERE host = $1 AND kind = 'mem' AND state <> 'cleared'`, [DEV]))[0] ?? null;
    await q(`ALTER TABLE entities RENAME COLUMN lv_blank_polls_gone TO lv_blank_polls`);
    eq('the count unreadable: the scan runs, the alert is held as it was, and memory at 99% still raises beside it',
        [threw, during === null ? null : [during.state, during.reason], mem], ['', ['active', null], { state: 'active', kind: 'mem' }]);
    // THE SENSOR READS AGAIN, as it does on the poll after a re-pin.
    await q(`UPDATE entities SET lv_blank_polls = 0, lv_v0 = 12, lv_ts = now() WHERE code = 'BLK1'`);
    await scans(CONFIG.alertClearScans);
    const down = await alertOf('BLK1');
    eq('a reading: the count is 0 and the alert clears as back to normal',
        down === null ? null : [down.state, down.reason], ['cleared', 'normal']);
    await wipe();
}

// --- 40. the threshold advisor's reads (src/alerts/advice.ts) -----------------------------
console.log('\n40. the threshold advisor: what a level would have done, from the stored samples and the ping record:');
{
    const DEV = 'scratch-advice';
    const IDS = '990911, 990912, 990913, 990914, 990915, 990916';
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM samples WHERE entity_id IN (${IDS})`);
        await OPS.deleteDevices([DEV]);
        forgetAdvice();
    };
    await wipe();
    await q(`SELECT ensure_daily_partitions('samples', (now() AT TIME ZONE 'UTC')::date - 1, (now() AT TIME ZONE 'UTC')::date + 1)`);
    await q(`INSERT INTO devices (id, name, host, status, poll_interval_s, last_poll_ts, last_seen_ts) VALUES
             (990041, $1, '192.0.2.41', 'up', 30, now(), now())`, [DEV]);
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, source, speed_bps) VALUES
             (990911, 990041, 'cpu',      'cpu', 'CPU',   'ADV1', true, 'snmp',  NULL),
             (990912, 990041, 'fs',       '31',  '/data', 'ADV2', true, 'snmp',  NULL),
             (990913, 990041, 'if',       '1',   'eth0',  'ADV3', true, 'snmp',  1000000000),
             (990914, 990041, 'if',       '2',   'eth1',  'ADV4', true, 'snmp',  0),
             (990915, 990041, 'svc-http', NULL,  'web',   'ADV5', true, 'probe', NULL),
             (990916, 990041, 'state',    's1',  'Power', 'ADV6', true, 'snmp',  NULL)`);
    // Three hours at a poll every 30 s, g polls ago each (g = 1 is the newest):
    //   the processor idles at 10, held 97 for four polls (g 123..120) and
    //     touched 99 for one (g 240);
    //   the filesystem sits at 50 of 100, was 92 for ten polls (g 69..60),
    //     and one sample has no total (g 200);
    //   the port carries 100 and 200 Mbit/s of its 1 Gbit/s, discarded 30 a
    //     second outbound for three polls (g 102..100), and gave no error
    //     rate at all.
    await q(`
        INSERT INTO samples (entity_id, ts, v0, v1, v2, v3, v4, v5)
        SELECT e.id, date_trunc('second', now()) - g * interval '30 seconds',
               CASE e.id WHEN 990911 THEN CASE WHEN g BETWEEN 120 AND 123 THEN 97 WHEN g = 240 THEN 99 ELSE 10 END
                         WHEN 990912 THEN CASE WHEN g BETWEEN 60 AND 69 THEN 92 ELSE 50 END
                         ELSE 100000000 END,
               CASE e.id WHEN 990911 THEN NULL WHEN 990912 THEN CASE WHEN g = 200 THEN 0 ELSE 100 END ELSE 200000000 END,
               NULL, NULL,
               NULL, CASE WHEN e.id = 990913 THEN CASE WHEN g BETWEEN 100 AND 102 THEN 30 ELSE 0 END END
          FROM (VALUES (990911), (990912), (990913), (990914)) e(id), generate_series(1, 360) g`);
    const said = (a: Awaited<ReturnType<typeof thresholdAdvice>>): string[] =>
        (a.ok ? a.lines.map((l) => l.map((x) => (typeof x === 'string' ? x : '<t>')).join('')) : [`${a.status}: ${a.detail}`]);
    const nums = (a: Awaited<ReturnType<typeof thresholdAdvice>>): unknown => (a.ok && a.advice ? {
        readings: a.advice.spread?.readings ?? 0, blank: a.advice.spread?.blank ?? 0, max: a.advice.spread?.max ?? null,
        held: a.advice.held?.value ?? null, alerts: a.advice.outcome?.alerts ?? null, fewest: a.advice.outcome?.fewest ?? null,
        crit: a.advice.outcome?.reachedCrit ?? null,
    } : null);

    const cpu = await thresholdAdvice('ADV1', 'cpu', { warn: 85, crit: 95 });
    eq('a processor: the four polls held at 97 are one alert, crit; the single 99 is not one', nums(cpu),
        { readings: 360, blank: 0, max: 99, held: 97, alerts: 1, fewest: 1, crit: 1 });
    eq('  in the page\'s sentences', said(cpu), [
        'This sensor, last 3 h (360 readings): 9 in 10 were 10%; the highest was 99% (<t>).',
        'That is under two days - too little to choose a level by.',
        'An alert needs 2 scans in a row at a level. The highest it held that long was 97% (<t>): a level above that would have stayed silent.',
        'warn 85 / crit 95: 1 alert in that time (1 reaching crit); open 2 min; the last began <t>.',
    ]);
    eq('  its scan pace and counts are the server\'s own', cpu.ok && cpu.advice
        ? [cpu.advice.scanS, cpu.advice.raiseScans, cpu.advice.pollS] : null, [CONFIG.alertScanIntervalMs / 1000, CONFIG.alertRaiseScans, 30]);
    eq('a level above what it held: silent', nums(await thresholdAdvice('ADV1', 'cpu', { warn: 98, crit: null })),
        { readings: 360, blank: 0, max: 99, held: 97, alerts: 0, fewest: 0, crit: 0 });
    eq('no level asked: where it sat, and no outcome', [nums(await thresholdAdvice('ADV1', 'cpu', null)), said(await thresholdAdvice('ADV1', 'cpu', null))[3]],
        [{ readings: 360, blank: 0, max: 99, held: 97, alerts: null, fewest: null, crit: null }, 'Type a level to see what it would have done over that time.']);

    const disk = await thresholdAdvice('ADV2', 'disk', { warn: 90, crit: 95 });
    eq('a filesystem is judged as a percent, as the scan makes it; a sample with no total is one with no reading', nums(disk),
        { readings: 359, blank: 1, max: 92, held: 92, alerts: 1, fewest: 1, crit: 0 });
    await q(`UPDATE entities SET lv_v0 = 92, lv_v1 = 100, lv_ts = now() WHERE id = 990912`);
    const live = await OPS.alertScanSensors();
    eq('  the same number the scan reads off the last values', live.ok ? live.rows.find((r) => r.code === 'ADV2')?.value : null, 92);

    // DISCARDS ARE JUDGED AGAINST THE TRAFFIC (2026-11-22, rules.ts
    // DISCARD_SHARE_KIND): 30 a second out of 200 Mbit/s is 0.18% of the
    // packets those bits make, under the shipped half a percent - so under
    // the port's share as it stands, the advisor counts none of it. (This
    // section was not run when that rule was built, and said otherwise
    // until the next slice's run found it.)
    const disc = await thresholdAdvice('ADV3', 'if-discards', { warn: 5, crit: 50 });
    eq('a port\'s discards under the shipped share: 30 a second of 200 Mbit/s is 0.18%, and does not count', nums(disc),
        { readings: 360, blank: 0, max: 0, held: 0, alerts: 0, fewest: 0, crit: 0 });
    // The port's own share set to 0: judged on its rate alone, as before.
    const own = await OPS.upsertThresholdOverride('if-discard-share', null, 'ADV3', 0, null, true, 'scratch');
    const rate = await thresholdAdvice('ADV3', 'if-discards', { warn: 5, crit: 50 });
    eq('with the port\'s share at 0: the worse direction, three polls at 30 a second is one warn', nums(rate),
        { readings: 360, blank: 0, max: 30, held: 30, alerts: 1, fewest: 1, crit: 0 });
    eq('  said as the interface\'s', said(rate)[0], "This interface's discards, last 3 h (360 readings): 9 in 10 were 0/s; the highest was 30/s (<t>).");
    if (own.ok && own.rows[0]?.id !== undefined) await OPS.deleteThresholdOverride(String(own.rows[0].id));
    eq('the port\'s share removed: the advice is the shipped rule\'s again, not the one kept a moment ago',
        nums(await thresholdAdvice('ADV3', 'if-discards', { warn: 5, crit: 50 })), { readings: 360, blank: 0, max: 0, held: 0, alerts: 0, fewest: 0, crit: 0 });
    // The share's own advice: the reading is the share where the discards
    // reached the alert's rate, read from the same four columns.
    const alertsAt = async (g: number): Promise<unknown> => {
        const a = await thresholdAdvice('ADV3', 'if-discard-share', { warn: g, crit: null });
        const max = a.ok && a.advice ? a.advice.spread?.max ?? null : null;
        return a.ok && a.advice ? [max === null ? null : Math.round(max * 100) / 100, a.advice.outcome?.alerts ?? null]
            : `${a.ok ? 'no advice' : a.detail}`;
    };
    eq('the share\'s own advice: it reached 0.18%, so one alert at 0.1%, one at 0, none at the shipped 0.5%',
        [await alertsAt(0.1), await alertsAt(0), await alertsAt(0.5)], [[0.18, 1], [0.18, 1], [0.18, 0]]);
    eq('  said in its own words',
        said(await thresholdAdvice('ADV3', 'if-discard-share', { warn: 0.1, crit: null })).pop()?.startsWith('Counting discards from 0.1% of the traffic: 1 alert in that time;'),
        true);
    eq('a share outside 0 to 100 is refused', await thresholdAdvice('ADV3', 'if-discard-share', { warn: 150, crit: null }).then((a) => (a.ok ? 'answered' : a.status)), 400);
    eq('its utilization is the busier direction over its speed: 20%, and no alert at 80', nums(await thresholdAdvice('ADV3', 'if-util', { warn: 80, crit: 95 })),
        { readings: 360, blank: 0, max: 20, held: 20, alerts: 0, fewest: 0, crit: 0 });
    eq('its errors gave no rate at all: nothing to judge a level by', said(await thresholdAdvice('ADV3', 'if-errors', { warn: 1, crit: 10 })),
        ["No readings of this interface's errors are in the raw history kept, so there is nothing to judge a level by."]);
    const noSpeed = await thresholdAdvice('ADV4', 'if-util', { warn: 80, crit: 95 });
    eq('a port with no trusted speed has no utilization rule: said, with nothing replayed', [noSpeed.ok && noSpeed.advice, said(noSpeed)],
        [null, ['No trusted speed is known for this interface, so its utilization is not judged and no level would have alerted.']]);

    eq('what it refuses: a rule the thing is not judged by, a sensor\'s rule asked of a check, a yes/no state or rule, a code nothing has',
        [said(await thresholdAdvice('ADV1', 'disk', null))[0], said(await thresholdAdvice('ADV3', 'cpu', null))[0],
            said(await thresholdAdvice('ADV1', 'if-discards', null))[0], said(await thresholdAdvice('ADV5', 'cpu', null))[0],
            said(await thresholdAdvice('ADV6', 'state', null))[0], said(await thresholdAdvice('ADV5', 'svc-down', null))[0],
            said(await thresholdAdvice('NOPE', 'cpu', null))[0]],
        ['400: the disk rule does not judge "ADV1"', '400: the cpu rule does not judge "ADV3"', '400: the if-discards rule does not judge "ADV1"',
            '400: the cpu rule does not judge "ADV5"', '400: there is no history advice for a state rule',
            '400: there is no history advice for a svc-down rule', '404: nothing has the code "NOPE"']);

    // KEPT WHILE THE PERSON TYPES: the samples go, and the next ask is still
    // answered from what was read; forgotten, it reads the table again.
    await q(`DELETE FROM samples WHERE entity_id = 990912`);
    eq('asked again inside the keep: answered from what was read, the table not asked', nums(await thresholdAdvice('ADV2', 'disk', { warn: 91, crit: null })),
        { readings: 359, blank: 1, max: 92, held: 92, alerts: 1, fewest: 1, crit: 0 });
    forgetAdvice();
    eq('forgotten: read again, and now there is nothing', said(await thresholdAdvice('ADV2', 'disk', { warn: 91, crit: null })),
        ['No readings of this sensor are in the raw history kept, so there is nothing to judge a level by.']);
    // A check's own levelled rule is answered now (section 42): with no run
    // kept it says so. (Asked here and not among the refusals above: a
    // history with nothing in it is kept like any other, and a seventh
    // would have pushed out the filesystem's before it was asked for again.)
    eq('a check with no run kept, asked about its response time', said(await thresholdAdvice('ADV5', 'svc-ms', null)),
        ['No runs of this check are in the raw history kept, so there is nothing to judge a level by.']);

    // THE PING RECORD: down across the four polls at 97, while SNMP went on
    // answering. The scan froze on the device then, so nothing raised.
    await q(`INSERT INTO reachability_events (device_id, ts, from_state, to_state) VALUES
             (990041, now() - interval '30 days', 'unknown', 'up'),
             (990041, date_trunc('second', now()) - 124 * interval '30 seconds', 'up', 'degraded'),
             (990041, date_trunc('second', now()) - 124 * interval '30 seconds' + interval '10 seconds', 'degraded', 'down'),
             (990041, date_trunc('second', now()) - 119 * interval '30 seconds', 'down', 'up')`);
    forgetAdvice();
    eq('ping had the device down across the breach: frozen, no alert, and nothing held above its idle 10',
        nums(await thresholdAdvice('ADV1', 'cpu', { warn: 85, crit: 95 })),
        { readings: 360, blank: 0, max: 99, held: 10, alerts: 0, fewest: 0, crit: 0 });
    const ev = await OPS.advisorPingEvents('990041', new Date(Date.now() - 86_400_000), 100);
    eq('  the transitions come back in time order, led by the state it was in when the history starts',
        ev.ok ? ev.rows.map((r) => r.to_state) : null, ['up', 'degraded', 'down', 'up']);
    const few = await OPS.advisorPingEvents('990041', new Date(Date.now() - 86_400_000), 2);
    eq('  a cap keeps the newest, and still the state at the start', few.ok ? few.rows.map((r) => r.to_state) : null, ['up', 'down', 'up']);

    // The series read itself: newest first, capped, and only sample columns.
    const top = await OPS.advisorSeries(990911, null, new Date(Date.now() - 86_400_000), 5);
    eq('the series comes newest first and no longer than asked', top.ok ? [top.rows.length, (top.rows[0]?.t ?? 0) > (top.rows[4]?.t ?? 0)] : null, [5, true]);
    const two = await OPS.advisorSeries(990913, ['v4', 'v5'], new Date(Date.now() - 86_400_000), 101);
    eq('an interface rule reads its two columns as stored', two.ok ? [two.rows.length, two.rows[two.rows.length - 1]?.a ?? null, two.rows[two.rows.length - 1]?.b] : null,
        [101, null, 30]);
    let refused = '';
    try { await OPS.advisorSeries(990913, ['v4', 'ts; DROP TABLE samples'], new Date(), 5); } catch (err) { refused = (err as Error).message; }
    eq('anything but a sample column is refused before it reaches the statement', refused.startsWith('advisorSeries: not sample columns'), true);
    await wipe();
}

// --- 41. what a port was (sql/slice77.sql) -----------------------------------------------
console.log('\n41. what a port was: its last speed up, the record, the speed it fell from:');
{
    const DEV = 'scratch-port', OTHER = 'scratch-port-other';
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM maintenance_windows WHERE created_by = 'port-test'`);
        await OPS.deleteDevices([DEV, OTHER]);
    };
    await wipe();
    await q(`INSERT INTO devices (id, name, host, status, poll_interval_s, last_poll_ts, last_seen_ts, location) VALUES
             (990041, $1, '192.0.2.41', 'up', 30, now(), now(), 'scratch-room'),
             (990042, $2, '192.0.2.42', 'up', 30, now(), now(), NULL)`, [DEV, OTHER]);
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, alias, code, tracked, source, speed_bps, oper_status, admin_status, lv_ts, lv_status) VALUES
             (990951, 990041, 'if', '1', 'sfp1', 'uplink', 'PRT1', true,  'snmp', 10000000000, 1, 1, now(), 1),
             (990952, 990041, 'if', '2', 'sfp2', 'spare',  'PRT2', false, 'snmp', 10000000000, 1, 1, now(), 1),
             (990953, 990042, 'if', '1', 'eth0', '',       'PRT3', true,  'snmp', 1000000000,  1, 1, now(), 1)`);
    const G = 1e9, UP = 1, DOWN = 2;
    const port = async (id: number): Promise<{ up: number | null; was: number | null; drop: boolean; speed: number | null }> => {
        const r = (await q<{ up: string | null; was: string | null; drop: boolean; speed: string | null }>(
            `SELECT speed_up_bps::text AS up, speed_was_bps::text AS was, speed_drop_ts IS NOT NULL AS drop, speed_bps::text AS speed
               FROM entities WHERE id = $1::bigint`, [id]))[0]!;
        return { up: r.up === null ? null : Number(r.up), was: r.was === null ? null : Number(r.was), drop: r.drop, speed: r.speed === null ? null : Number(r.speed) };
    };
    const rows = async (id: number): Promise<Array<[string, string, string, boolean]>> => (await q<{ field: string; old_value: string; new_value: string; planned: boolean }>(
        `SELECT field, old_value, new_value, planned FROM port_changes WHERE entity_id = $1::bigint ORDER BY id`, [id]))
        .map((r) => [r.field, r.old_value, r.new_value, r.planned]);

    // THE LAST SPEED UP, kept by the write the poll already makes.
    eq('a row from before the slice has no last speed up', (await port(990951)).up, null);
    await OPS.refreshEntity('990951', 'sfp1', null, 'uplink', 10 * G, UP, UP);
    eq('a write while up at 10G keeps it', (await port(990951)).up, 10 * G);
    await OPS.refreshEntity('990951', 'sfp1', null, 'uplink', 0, UP, DOWN);
    eq('down, reporting 0: the row\'s speed follows the device, the last speed up stays', await port(990951), { up: 10 * G, was: null, drop: false, speed: 0 });
    await OPS.refreshEntity('990951', 'sfp1', null, 'uplink', 40 * G, UP, DOWN);
    eq('down, reporting its maximum: still the 10G it ran at', (await port(990951)).up, 10 * G);
    await OPS.refreshEntity('990951', 'sfp1', null, 'uplink', null, UP, UP);
    eq('up with no speed reported is no speed: kept', (await port(990951)).up, 10 * G);
    await OPS.refreshEntity('990951', 'sfp1', null, 'uplink', 1 * G, UP, UP);
    eq('up at 1G: it moves', (await port(990951)).up, 1 * G);
    await OPS.refreshEntity('990952', 'sfp2', null, 'spare', 10 * G, UP, UP);
    eq('an UNTRACKED port keeps it too, so one tracked later starts from a current value', (await port(990952)).up, 10 * G);

    // THE RECORD, and the speed it fell from.
    const rec = async (ids: string[], fields: string[], olds: string[], news: string[], wasIds: string[] = [], was: Array<number | null> = [], dropped: boolean[] = []) => {
        const r = await OPS.recordPortChanges('990041', ids, fields, olds, news, wasIds, was, dropped);
        if (!r.ok) throw new Error(`port-change write refused (${r.reason})`);
        return [r.rows[0]?.recorded ?? -1, r.rows[0]?.refused ?? -1];
    };
    eq('a fall is recorded and the port has a "was", stamped now',
        [await rec(['990951'], ['speed'], ['10000000000'], ['1000000000'], ['990951'], [10 * G], [true]), await rows(990951), await port(990951)],
        [[1, 0], [['speed', '10000000000', '1000000000', false]], { up: 1 * G, was: 10 * G, drop: true, speed: 1 * G }]);
    const stamp = (await q<{ t: string }>(`SELECT speed_drop_ts::text AS t FROM entities WHERE id = 990951`))[0]?.t;
    await new Promise((r) => setTimeout(r, 30));
    await rec(['990951'], ['speed'], ['1000000000'], ['2500000000'], ['990951'], [10 * G], [false]);
    eq('a "was" kept by a poll on which it did not fall keeps the time of the fall',
        (await q<{ t: string }>(`SELECT speed_drop_ts::text AS t FROM entities WHERE id = 990951`))[0]?.t, stamp);
    eq('a description and a name in one statement, in order',
        [await rec(['990951', '990951'], ['name', 'description'], ['sfp1', 'uplink'], ['wan', '']), (await rows(990951)).slice(2)],
        [[2, 0], [['name', 'sfp1', 'wan', false], ['description', 'uplink', '', false]]]);
    eq('back at its speed: the "was" and its time are cleared, with nothing to record',
        [await rec([], [], [], [], ['990951'], [null], [false]), await port(990951)].map((x) => JSON.stringify(x)),
        [JSON.stringify([0, 0]), JSON.stringify({ up: 1 * G, was: null, drop: false, speed: 1 * G })]);
    eq('a port of ANOTHER device named by mistake is neither recorded nor touched',
        [await rec(['990953'], ['speed'], ['1'], ['2'], ['990953'], [5 * G], [true]), await rows(990953), (await port(990953)).was], [[0, 1], [], null]);
    eq('a field the table does not know is refused by the table',
        await OPS.recordPortChanges('990041', ['990951'], ['colour'], ['a'], ['b'], [], [], []).then((r) => r.ok, () => false), false);

    // PLANNED is the device's window, decided when it is written.
    await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note, created_by)
             VALUES ('location', 'scratch-room', now() - interval '1 minute', now() + interval '10 minutes', 'port test', 'port-test')`);
    await rec(['990951'], ['description'], [''], ['in a window']);
    eq('a change inside a window on the device\'s location is marked planned', (await rows(990951)).pop(), ['description', '', 'in a window', true]);
    await q(`DELETE FROM maintenance_windows WHERE created_by = 'port-test'`);
    await rec(['990951'], ['description'], ['in a window'], ['after it']);
    eq('and one after it is not', (await rows(990951)).pop(), ['description', 'in a window', 'after it', false]);

    // A RUNAWAY AGENT is held to twenty rows a field a port a day.
    await q(`DELETE FROM port_changes WHERE entity_id = 990951`);
    let recorded = 0, refused = 0;
    for (let i = 0; i < 25; i++) {
        const [a, b] = await rec(['990951'], ['speed'], [String(i)], [String(i + 1)], ['990951'], [10 * G], [true]);
        recorded += a as number; refused += b as number;
    }
    eq('twenty-five speed changes in a day: twenty recorded, five refused and counted', [recorded, refused, (await rows(990951)).length], [20, 5, 20]);
    eq('...and the "was" still follows the port', (await port(990951)).was, 10 * G);
    eq('another field of the same port is not held by it', await rec(['990951'], ['description'], ['a'], ['b']), [1, 0]);
    await q(`UPDATE port_changes SET ts = now() - interval '25 hours' WHERE entity_id = 990951 AND field = 'speed'`);
    eq('a day on, it records again', await rec(['990951'], ['speed'], ['1'], ['2']), [1, 0]);

    // BOTH STATEMENTS THAT WRITE `tracked` clear the speed it fell from.
    await q(`UPDATE entities SET speed_was_bps = 10000000000, speed_drop_ts = now() WHERE id IN (990951, 990952)`);
    await OPS.setEntitiesTrackedByCode('990041', ['PRT1'], [false]);
    eq('untracked from the page: its "was" is gone, its last speed up is not',
        await port(990951), { up: 1 * G, was: null, drop: false, speed: 1 * G });
    await q(`UPDATE entities SET speed_was_bps = 10000000000, speed_drop_ts = now() WHERE id = 990951`);
    await OPS.setEntitiesTrackedByCode('990041', ['PRT1'], [true]);
    eq('tracked again: a "was" left from a spell untracked does not survive it', (await port(990951)).was, null);
    await OPS.retrackEntities('990041', ['if'], ['2'], [true]);
    eq('tracked by Rediscover: cleared the same way', await port(990952), { up: 10 * G, was: null, drop: false, speed: 10 * G });
    await q(`UPDATE entities SET speed_was_bps = 10000000000, speed_drop_ts = now() WHERE id = 990952`);
    await OPS.setEntitiesTrackedByCode('990041', ['PRT2'], [true]);
    eq('a toggle that changes nothing writes nothing', (await port(990952)).was, 10 * G);

    // WHAT THE TIMELINE AND THE SCAN READ.
    // The port's record now: twenty speed rows aged to 25 hours ago by the
    // lines above, one more since, and one description.
    const tl = await OPS.deviceTimeline(DEV, 48, false, 300);
    const pc = tl.ok ? tl.rows.filter((r) => r.kind === 'port-change') : [];
    eq('the timeline carries each change with the port\'s name now, its code, its old and new',
        [tl.ok, pc.length, pc.every((r) => r.text === 'sfp1' && (r.data as { code?: string }).code === 'PRT1'),
            pc.filter((r) => (r.data as { field?: string }).field === 'speed').length,
            pc.filter((r) => (r.data as { field?: string }).field === 'description').map((r) => [(r.data as { old?: string }).old, (r.data as { new?: string }).new, (r.data as { planned?: boolean }).planned])],
        [true, 22, true, 21, [['a', 'b', false]]]);
    const day = await OPS.deviceTimeline(DEV, 24, false, 300);
    eq('and only the last day\'s when a day is asked for', day.ok ? day.rows.filter((r) => r.kind === 'port-change').length : -1, 2);
    eq('another device\'s timeline has none of them',
        await OPS.deviceTimeline(OTHER, 24, false, 300).then((r) => (r.ok ? r.rows.filter((x) => x.kind === 'port-change').length : -1)), 0);
    await q(`UPDATE entities SET speed_override_bps = 10000000000 WHERE id = 990951`);
    const scan = await OPS.alertScanInterfaces();
    const mine = scan.ok ? scan.rows.filter((r) => r.device_name === DEV).map((r) => [r.code, r.adv_speed_bps, r.speed_overridden, r.speed_was_bps, r.speed_bps]) : [];
    eq('the scan reads the advertised speed beside the trusted one, whether one is set by hand, and the "was" - tracked ports only',
        [scan.ok, mine.sort()], [true, [['PRT1', 1 * G, true, null, 10 * G], ['PRT2', 10 * G, false, 10 * G, 10 * G]]]);
    const mid = (await q<{ id: string }>(`SELECT id::text AS id FROM port_changes WHERE entity_id = 990951 LIMIT 1`)).length;
    await OPS.deleteDevices([DEV]);
    eq('a device that goes takes its ports\' record with it',
        [mid, (await q<{ n: number }>(`SELECT count(*)::int AS n FROM port_changes WHERE device_id = 990041`))[0]?.n], [1, 0]);
    await wipe();
}

// --- 42. the advisor's three other records (src/alerts/advisor-records.ts) -----------------
console.log('\n42. the threshold advisor: a port\'s link drops, a device\'s log lines, a check\'s runs:');
{
    const DEV = 'scratch-records', TWIN = 'scratch-records-twin';
    const IDS = '990961, 990962, 990963, 990964, 990965, 990966';
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM samples WHERE entity_id IN (${IDS})`);
        await q(`DELETE FROM log_counts WHERE source_ip = '192.0.2.45'`);
        await q('DELETE FROM log_count_state');
        await q('DELETE FROM link_events');
        await OPS.deleteDevices([DEV, TWIN]);
        forgetAdvice();
    };
    await wipe();
    await q(`SELECT ensure_daily_partitions('samples', (now() AT TIME ZONE 'UTC')::date - 1, (now() AT TIME ZONE 'UTC')::date + 1)`);
    // Two devices at one address: the lines counted there are both's.
    await q(`INSERT INTO devices (id, name, host, status, poll_interval_s, last_poll_ts, last_seen_ts) VALUES
             (990045, $1, '192.0.2.45', 'up', 30, now(), now()),
             (990046, $2, '192.0.2.45', 'up', 30, now(), now())`, [DEV, TWIN]);
    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked, source, extra) VALUES
             (990961, 990045, 'if',         '1',  'eth0',  'ADR1', true, 'snmp',  NULL),
             (990962, 990045, 'svc-http',   NULL, 'web',   'ADR2', true, 'probe', '{"url": "https://portal.example/health", "intervalS": 300}'),
             (990963, 990045, 'path-voice', NULL, 'voice', 'ADR3', true, 'probe', '{"host": "192.0.2.9", "port": 5201, "intervalS": 300}'),
             (990964, 990045, 'path-tput',  NULL, 'rate',  'ADR4', true, 'probe', '{"host": "192.0.2.9", "port": 5201, "intervalS": 3600}'),
             (990965, 990045, 'svc-tcp',    NULL, 'ssh',   'ADR5', true, 'probe', '{"host": "192.0.2.9", "port": 22, "intervalS": 60}'),
             (990966, 990045, 'svc-http',   NULL, 'plain', 'ADR6', true, 'probe', '{"url": "http://portal.example/", "intervalS": "soon"}')`);
    const said = (a: Awaited<ReturnType<typeof thresholdAdvice>>): string[] =>
        (a.ok ? a.lines.map((l) => l.map((x) => (typeof x === 'string' ? x : '<t>')).join('')) : [`${a.status}: ${a.detail}`]);
    const nums = (a: Awaited<ReturnType<typeof thresholdAdvice>>): unknown => (a.ok && a.advice ? {
        readings: a.advice.spread?.readings ?? 0, blank: a.advice.spread?.blank ?? 0,
        end: a.advice.lowerIsBad ? a.advice.spread?.min ?? null : a.advice.spread?.max ?? null,
        held: a.advice.held?.value ?? null, alerts: a.advice.outcome?.alerts ?? null, crit: a.advice.outcome?.reachedCrit ?? null,
        open: a.advice.outcome?.openNow ?? null,
    } : said(a));

    // WHAT THE TARGET SAYS OF A CHECK: its own interval, guarded, and whether it is https.
    const tg = async (code: string): Promise<unknown> => OPS.advisorTarget(code).then((r) => (r.ok ? [r.rows[0]?.interval_s, r.rows[0]?.tls] : r.reason));
    eq('a check\'s interval and whether it is https; a hand-edited interval reads as a minute; a port as a minute and not https',
        [await tg('ADR2'), await tg('ADR4'), await tg('ADR6'), await tg('ADR1')], [[300, true], [3600, false], [60, false], [60, false]]);

    // --- A PORT'S LINK DROPS. Three hours of readings, a poll every 30 s.
    await q(`INSERT INTO samples (entity_id, ts, v0, v1)
             SELECT 990961, date_trunc('second', now()) - g * interval '30 seconds', 1000, 2000 FROM generate_series(1, 360) g`);
    eq('an empty link record is said to be empty, not quiet', said(await thresholdAdvice('ADR1', 'if-flap', { warn: 1, crit: null })),
        ['No link change is on record on this server yet, so there is no history to judge a level by.']);
    eq('  and its beginning is nothing', await OPS.advisorLinkSince().then((r) => (r.ok ? r.rows[0]?.t ?? null : r.reason)), null);
    // A bounce 150 minutes ago and a change that left "up" 145 minutes ago:
    // two in one hour. The link coming back, an admin's change and a change
    // of unknown states are not drops. Then a bounce 50 minutes ago.
    const at = (min: number): string => `date_trunc('second', now()) - interval '${min} minutes'`;
    await q(`INSERT INTO link_events (entity_id, device_id, kind, from_oper, to_oper, ts) VALUES
             (990961, 990045, 'bounce', 1,    1,    ${at(150)}),
             (990961, 990045, 'change', 1,    2,    ${at(145)}),
             (990961, 990045, 'change', 2,    1,    ${at(144)}),
             (990961, 990045, 'admin',  1,    2,    ${at(120)}),
             (990961, 990045, 'change', NULL, 2,    ${at(110)}),
             (990961, 990045, 'bounce', 1,    1,    ${at(50)})`);
    forgetAdvice();
    const dr = await OPS.advisorLinkDrops(990961, new Date(Date.now() - 86_400_000));
    eq('the drops are the bounces and the change that left up, oldest first', dr.ok ? [dr.rows.length, (dr.rows[0]?.t ?? 0) < (dr.rows[2]?.t ?? 0)] : dr.reason, [3, true]);
    const hour = await OPS.alertScanLinkDrops(60);
    eq('  and the scan counts by the same rows: one in the last hour', hour.ok ? hour.rows.find((r) => r.code === 'ADR1')?.n : hour.reason, 1);
    const two = await thresholdAdvice('ADR1', 'if-flap', { warn: 2, crit: null });
    eq('two in an hour, then one: a level of 2 is one alert, over now', nums(two), { readings: 3, blank: 0, end: 2, held: 2, alerts: 1, crit: 0, open: false });
    eq('  in the page\'s sentences - and the history starts where the link record does, not three hours back', said(two), [
        'This port\'s link dropped at least 3 times in the last 2.5 h, the last <t>; the most in any hour was 2 (<t>).',
        'That is under two days - too little to choose a level by.',
        'It held there for the 2 scans in a row an alert needs (<t>), so only a level above 2 would have stayed silent.',
        'warn 2: 1 alert in that time; open 60 min; the last began <t>.',
    ]);
    eq('a level of 1 with crit 2: the pair reaches crit, and the last drop is an alert still open',
        nums(await thresholdAdvice('ADR1', 'if-flap', { warn: 1, crit: 2 })), { readings: 3, blank: 0, end: 2, held: 2, alerts: 2, crit: 1, open: true });
    eq('a level of 3 is silent', nums(await thresholdAdvice('ADR1', 'if-flap', { warn: 3, crit: null })),
        { readings: 3, blank: 0, end: 2, held: 2, alerts: 0, crit: 0, open: false });
    eq('the flapping rule judges ports only', [said(await thresholdAdvice('ADR2', 'if-flap', null))[0], said(await thresholdAdvice('NOPE', 'if-flap', null))[0]],
        ['400: the if-flap rule does not judge "ADR2"', '404: nothing has the code "NOPE"']);
    // A port with no drop of its own, on a server whose record is not empty.
    await q(`UPDATE link_events SET kind = 'admin' WHERE entity_id = 990961`);
    forgetAdvice();
    eq('a port with no drop in a record that has rows: it has not dropped, and a level is still answered',
        said(await thresholdAdvice('ADR1', 'if-flap', { warn: 1, crit: null })),
        ['This port\'s link has not dropped in the last 2.5 h: no level would have alerted.', 'That is under two days - too little to choose a level by.',
            'warn 1: no alert in that time.']);

    // --- A DEVICE'S LOG LINES. Two hours of counts: 20 a minute, and four
    // minutes of 700 an hour ago - 2,820 in the fullest five. Where it sat
    // is the window at each turn of the minute: 116 of them from the fifth
    // minute to the present one, 108 at 100 and two each holding one, two,
    // three and all four minutes of the burst (780, 1,460, 2,140, 2,820) -
    // so nine in ten reach 1,460.
    eq('no count on record yet: said, with nothing replayed', said(await thresholdAdvice('', 'log-rate', { warn: 500, crit: null }, DEV)),
        ['No count of this device\'s log lines is on record yet, so there is nothing to judge a level by.']);
    await q(`INSERT INTO log_count_state (since, exact_through) VALUES (date_trunc('minute', now()) - interval '120 minutes', date_trunc('minute', now()))`);
    await q(`INSERT INTO log_counts (source_ip, minute, received)
             SELECT '192.0.2.45', date_trunc('minute', now()) - g * interval '1 minute', CASE WHEN g BETWEEN 57 AND 60 THEN 700 ELSE 20 END
               FROM generate_series(1, 120) g`);
    forgetAdvice();
    const lc = await OPS.advisorLogCounts('192.0.2.45', new Date(Date.now() - 86_400_000));
    eq('the counts come oldest first, each with when counting began', lc.ok ? [lc.rows.length, (lc.rows[0]?.m ?? 0) < (lc.rows[119]?.m ?? 0), lc.rows.every((r) => r.since === lc.rows[0]?.since && r.since !== null)] : lc.reason,
        [120, true, true]);
    const none = await OPS.advisorLogCounts('192.0.2.99', new Date(Date.now() - 86_400_000));
    eq('  and an address that sent nothing still says when counting began', none.ok ? [none.rows.length, none.rows[0]?.m ?? null, none.rows[0]?.since !== null] : none.reason, [1, null, true]);
    eq('the device is found by name, with how many others share its address',
        await OPS.advisorDevice(DEV).then((r) => (r.ok ? [r.rows[0]?.host, r.rows[0]?.others] : r.reason)), ['192.0.2.45', 1]);
    const burst = await thresholdAdvice('', 'log-rate', { warn: 1000, crit: 2500 }, DEV);
    eq('a burst of 2,800 in four minutes: one alert at 1,000, reaching crit at 2,500', nums(burst),
        { readings: 116, blank: 0, end: 2820, held: 2820, alerts: 1, crit: 1, open: false });
    eq('  said of the address, which another device shares', said(burst).slice(0, 3), [
        'Lines from this device\'s address in any 5 minutes, last 2 h (116 minutes): 9 in 10 were between 100 and 1,460; the most was 2,820 (<t>).',
        'Counted by the minute, so a time given here can be a minute from when the alert would have begun.',
        'Its address is shared with 1 other device: the count is all of theirs.',
    ]);
    eq('a level over what it reached is silent, and typed again it is answered from what was read',
        [nums(await thresholdAdvice('', 'log-rate', { warn: 2821, crit: null }, DEV)), nums(await thresholdAdvice('', 'log-rate', { warn: 2820, crit: null }, DEV))],
        [{ readings: 116, blank: 0, end: 2820, held: 2820, alerts: 0, crit: 0, open: false }, { readings: 116, blank: 0, end: 2820, held: 2820, alerts: 1, crit: 0, open: false }]);
    eq('what it refuses: no device, one nobody has, a level under one line',
        [said(await thresholdAdvice('', 'log-rate', null))[0], said(await thresholdAdvice('', 'log-rate', null, 'scratch-nobody'))[0],
            said(await thresholdAdvice('', 'log-rate', { warn: 0.5, crit: null }, DEV))[0]],
        ['400: a log rate level is a device\'s - device is required', '404: no device is named "scratch-nobody"', '400: a log rate level is a number of lines, 1 or more']);
    eq('a device at an address that sent nothing', said(await thresholdAdvice('', 'log-rate', null, 'scratch-advice')).length >= 1, true);

    // --- A CHECK'S RUNS. Three hours, a run every five minutes (g runs ago):
    //   the web check answers in 60 ms; two slow runs in a row (g 20, 19)
    //   and one alone (g 10); no answer at g 5; 20 days on its certificate.
    //   The voice test loses 0.1% and 0.2%, and 4% from the site for three
    //   calls (g 8..6), its MOS 4.3 and then 3.0.
    await q(`INSERT INTO samples (entity_id, ts, v0, v1, v2, v3, v4, v5)
             SELECT 990962, date_trunc('second', now()) - g * interval '300 seconds',
                    CASE WHEN g = 20 THEN 2600 WHEN g = 19 THEN 3000 WHEN g = 10 THEN 4000 WHEN g = 5 THEN NULL ELSE 60 END,
                    8, 20, NULL, 3, CASE WHEN g = 5 THEN 1 ELSE 0 END
               FROM generate_series(1, 36) g`);
    await q(`INSERT INTO samples (entity_id, ts, v0, v1, v2, v3, v4, v5)
             SELECT 990963, date_trunc('second', now()) - g * interval '300 seconds',
                    0.1, CASE WHEN g BETWEEN 6 AND 8 THEN 4 ELSE 0.2 END, 5, 6, CASE WHEN g BETWEEN 6 AND 8 THEN 3.0 ELSE 4.3 END, 0
               FROM generate_series(1, 36) g`);
    // The bandwidth test runs hourly: 190 and 185 Mb/s, and 120 from the site two runs ago.
    await q(`INSERT INTO samples (entity_id, ts, v0, v1, v2, v3, v4, v5)
             SELECT 990964, date_trunc('second', now()) - (g * 3600 - 1800) * interval '1 second', 190, CASE WHEN g = 2 THEN 120 ELSE 185 END, 12, 9, 4, 0
               FROM generate_series(1, 3) g`);
    forgetAdvice();
    const runs = await OPS.advisorCheckRuns(990962, new Date(Date.now() - 86_400_000), 5);
    eq('a check\'s runs come newest first, no more than asked, its six values as stored',
        runs.ok ? [runs.rows.length, (runs.rows[0]?.t ?? 0) > (runs.rows[4]?.t ?? 0), runs.rows[4]?.v0 ?? null, runs.rows[4]?.v5] : runs.reason, [5, true, null, 1]);
    const ms = await thresholdAdvice('ADR2', 'svc-ms', { warn: 2000, crit: 5000 });
    eq('a response time: two slow runs in a row are one alert; the slower one alone, and the highest of all, are none', nums(ms),
        { readings: 35, blank: 1, end: 4000, held: 2600, alerts: 1, crit: 0, open: false });
    eq('  said of its runs', said(ms), [
        // 35 answered: 32 at 60, then 2,600, 3,000 and 4,000 - the 34th by size is the 3,000.
        'This check\'s response time, last 3 h (35 runs, 1 more with none): 9 in 10 were between 60 and 3,000 ms; the highest was 4,000 ms (<t>).',
        'That is under two days - too little to choose a level by.',
        'An alert needs two runs in a row at a level. The highest it held that long was 2,600 ms (<t>): a level above that would have stayed silent.',
        'warn 2,000 / crit 5,000: 1 alert in that time; open 5 min; the last began <t>.',
    ]);
    eq('its certificate, 20 days left: under a level of 30 from where the history begins, and open now',
        nums(await thresholdAdvice('ADR2', 'svc-cert', { warn: 30, crit: 7 })), { readings: 36, blank: 0, end: 20, held: 20, alerts: 1, crit: 0, open: true });
    eq('a check that is not https has no certificate rule: said', said(await thresholdAdvice('ADR6', 'svc-cert', { warn: 30, crit: null })),
        ['This check is not an https one, so it has no certificate to judge.']);
    eq('a voice test\'s loss is its worse direction: 4% from the site for three calls is one alert, crit at 3',
        nums(await thresholdAdvice('ADR3', 'path-loss', { warn: 1, crit: 3 })), { readings: 36, blank: 0, end: 4, held: 4, alerts: 1, crit: 1, open: false });
    eq('its MOS is judged low: 3.0 under a warn of 3.6', nums(await thresholdAdvice('ADR3', 'path-mos', { warn: 3.6, crit: 2.5 })),
        { readings: 36, blank: 0, end: 3, held: 3, alerts: 1, crit: 0, open: false });
    eq('a bandwidth test is its slower direction, by its own hourly interval: 120 Mb/s under a level of 150',
        nums(await thresholdAdvice('ADR4', 'path-tput', { warn: 150, crit: null })), { readings: 3, blank: 0, end: 120, held: 120, alerts: 1, crit: 0, open: false });
    eq('each rule judges its own kind of check and nothing else',
        [said(await thresholdAdvice('ADR3', 'svc-ms', null))[0], said(await thresholdAdvice('ADR2', 'path-loss', null))[0],
            said(await thresholdAdvice('ADR1', 'svc-ms', null))[0], said(await thresholdAdvice('ADR5', 'svc-cert', null))[0],
            said(await thresholdAdvice('ADR4', 'path-mos', null))[0]],
        ['400: the svc-ms rule does not judge "ADR3"', '400: the path-loss rule does not judge "ADR2"', '400: the svc-ms rule does not judge "ADR1"',
            '400: the svc-cert rule does not judge "ADR5"', '400: the path-mos rule does not judge "ADR4"']);
    eq('a TCP check with no run kept', said(await thresholdAdvice('ADR5', 'svc-ms', { warn: 500, crit: null })),
        ['No runs of this check are in the raw history kept, so there is nothing to judge a level by.']);

    // THE DEVICE NOT ANSWERING ITS POLL NOW (the lab's line 6, 2026-11-22):
    // ping never had it down and its checks ran on, but its rules are frozen
    // while it is down - from the poll after it last answered, 80 minutes
    // ago here. The web check's two slow runs (g 20 and 19, 100 and 95
    // minutes ago) and the run that cleared them (90) came before, so that
    // alert still counts, raised and cleared; the voice test's three bad
    // calls (40 to 30 minutes ago) came after, and do not.
    eq('while it answers, the target says nothing of it', await OPS.advisorTarget('ADR2').then((r) => (r.ok ? r.rows[0]?.snmp_down_since ?? null : r.reason)), null);
    await q(`UPDATE devices SET snmp_enabled = true, status = 'down', last_seen_ts = date_trunc('second', now()) - interval '80 minutes' WHERE id = 990045`);
    forgetAdvice();
    const downAt = await OPS.advisorTarget('ADR3').then((r) => (r.ok ? r.rows[0]?.snmp_down_since ?? null : null));
    eq('failing its poll now: down from one interval (30 s) after it last answered, 80 minutes ago',
        downAt === null ? null : Math.abs(Date.now() / 1000 - downAt - (80 * 60 - 30)) < 20, true);
    const frozenLoss = await thresholdAdvice('ADR3', 'path-loss', { warn: 1, crit: 3 });
    eq('the voice test\'s bad calls came after: frozen, no alert - though the readings are all there', nums(frozenLoss),
        { readings: 36, blank: 0, end: 4, held: 0.2, alerts: 0, crit: 0, open: false });
    eq('  and the advice says why', said(frozenLoss)[1],
        'Its device has not answered its poll since <t>: a check\'s alerts are frozen while its device is down, so nothing of this one can raise or clear until it answers.');
    eq('the web check\'s two slow runs came before: still one alert', nums(await thresholdAdvice('ADR2', 'svc-ms', { warn: 2000, crit: 5000 })),
        { readings: 35, blank: 1, end: 4000, held: 2600, alerts: 1, crit: 0, open: false });
    await q(`UPDATE devices SET snmp_enabled = false WHERE id = 990045`);
    forgetAdvice();
    eq('a device SNMP is off for is judged by ping alone, whatever its stored status',
        [await OPS.advisorTarget('ADR3').then((r) => (r.ok ? r.rows[0]?.snmp_down_since ?? null : r.reason)),
            nums(await thresholdAdvice('ADR3', 'path-loss', { warn: 1, crit: 3 }))],
        [null, { readings: 36, blank: 0, end: 4, held: 4, alerts: 1, crit: 1, open: false }]);
    await wipe();
}

// --- 43. an alert that keeps its hour (src/alerts/window-offer.ts) ---------------------
console.log('\n43. one alert\'s raises over its last week, and whether a window on record holds them:');
{
    const DEV = 'scratch-wo-dc', OTHER = 'scratch-wo-other', TZ = 'America/Chicago', KEY = 'scratch-wo:down';
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM alerts WHERE label LIKE 'scratch-wo %'`);
        await q(`DELETE FROM maintenance_schedules WHERE target LIKE 'scratch-wo-%'`);
        await q(`DELETE FROM maintenance_windows WHERE note = 'scratch-wo'`);
        await OPS.deleteDevices([DEV, OTHER]);
    };
    await wipe();
    await q(`INSERT INTO devices (id, name, host, location) VALUES
             (990470, $1, '192.0.2.170', 'scratch-wo-room'), (990471, $2, '192.0.2.171', NULL)`, [DEV, OTHER]);
    // The local night g days ago at 03:01, as a moment: the alert raised then
    // and cleared two and a half minutes on.
    const night = (g: string): string => `((((now() AT TIME ZONE '${TZ}')::date - ${g}) + time '03:01') AT TIME ZONE '${TZ}')`;
    const plant = async (key: string, host: string, days: string): Promise<void> => {
        await q(`
            INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, cleared_ts, clear_reason, last_seen_ts)
            SELECT $1, 'cleared', 'crit', 'device-down', $2, 'scratch-wo ' || $1,
                   n.at - interval '30 seconds', n.at, n.at + interval '150 seconds', 'normal', n.at + interval '150 seconds'
              FROM unnest($3::int[]) g CROSS JOIN LATERAL (SELECT ${night('g')} AS at) n`, [key, host, days]);
    };
    await plant(KEY, DEV, '{1,2,3,4,5,6}');        // the last six nights
    await plant(KEY, DEV, '{9}');                  // one older than the week
    await plant('scratch-wo:else', OTHER, '{1,2,3,4,5,6}');   // another alert, the same nights
    await q(`INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, last_seen_ts)
             VALUES ($1, 'pending', 'crit', 'device-down', $2, 'scratch-wo pending', now(), now())`, [KEY, DEV]);

    const read = async (tz: string): Promise<Array<{ day: string; minute: number; open_s: number | null; covered: boolean }>> => {
        const r = await OPS.alertKeyRaises(KEY, tz, OFFER_DAYS);
        if (!r.ok) throw new Error(`alertKeyRaises refused: ${r.reason}`);
        return r.rows;
    };
    const rows = await read(TZ);
    eq('its six raises of the last seven days - not the older one, not another alert\'s, not the row that never raised',
        [rows.length, rows.map((r) => r.minute), rows.map((r) => r.open_s), rows.every((r) => r.covered === false)],
        [6, [181, 181, 181, 181, 181, 181], [150, 150, 150, 150, 150, 150], true]);
    eq('  oldest first, each on its own local day', [...rows.map((r) => r.day)].sort().join() === rows.map((r) => r.day).join() && new Set(rows.map((r) => r.day)).size, 6);
    // In another zone the week is that zone's week. Late in a Chicago
    // evening UTC is already on the next day, and its last seven days no
    // longer reach the oldest of the six. (The first form of this line
    // expected six whatever the hour, and was wrong after 18:00.)
    const utc = await read('UTC');
    const ahead = (await q<{ d: number }>(`SELECT ((now() AT TIME ZONE 'UTC')::date - (now() AT TIME ZONE '${TZ}')::date)::int AS d`))[0]?.d ?? 0;
    eq('the day and minute are the zone\'s that was asked for: 03:01 in Chicago is 08:01 or 09:01 in UTC, and the week is UTC\'s',
        [utc.length, [481, 541].includes(utc[0]?.minute ?? -1)], [6 - ahead, true]);
    const pattern = (rs: typeof rows, on: string[] = []): unknown => {
        const p = windowPattern(rs.map((r) => ({ day: r.day, minute: r.minute, openS: r.open_s, covered: r.covered })), DEV, on);
        return p === null ? null : [p.state, p.nights, p.offer?.summary ?? null, p.covered];
    };
    eq('and the whole of it: six nights near 03:00, a window offered', pattern(rows), ['offered', 6, 'every day at 03:00 for 10 min', 0]);

    // A ONE-SHOT WINDOW that was open over one of those nights: that raise
    // is covered, the rest are not, and the offer stands.
    await q(`INSERT INTO maintenance_windows (scope, target, starts_ts, ends_ts, note, created_by)
             VALUES ('device', $1, ${night('2')} - interval '10 minutes', ${night('2')} + interval '10 minutes', 'scratch-wo', 'test')`, [DEV]);
    eq('a one-shot window over one night covers that raise and no other; still offered',
        [(await read(TZ)).filter((r) => r.covered).length, pattern(await read(TZ))], [1, ['offered', 6, 'every day at 03:00 for 10 min', 1]]);

    // THE WINDOW MADE: a repeating one on the device reads as covering the
    // nights before it was made - "does a window already hold this?".
    const none = await OPS.deviceSchedules(DEV);
    eq('no repeating window holds the device yet', none.ok ? none.rows.length : none.reason, 0);
    await OPS.createMaintenanceSchedule('device', DEV, [1, 2, 3, 4, 5, 6, 7], '03:00', 10, TZ, 'scratch-wo', 'test');
    await OPS.createMaintenanceSchedule('location', 'scratch-wo-room', [7], '06:00', 60, TZ, 'scratch-wo', 'test');
    await OPS.createMaintenanceSchedule('device', OTHER, [1, 2, 3, 4, 5, 6, 7], '03:00', 10, TZ, 'scratch-wo', 'test');
    const held = await read(TZ);
    eq('a repeating window on the device, made now, covers every one of them: held, nothing offered',
        [held.every((r) => r.covered === true), pattern(held)], [true, ['held', 6, null, 6]]);
    const mine = await OPS.deviceSchedules(DEV);
    eq('the repeating windows that hold the device: its own and its location\'s, not another device\'s',
        mine.ok ? mine.rows.map((s) => [s.scope, s.target, s.days.length, s.start_time, s.minutes, s.tz]) : mine.reason,
        [['device', DEV, 7, '03:00', 10, TZ], ['location', 'scratch-wo-room', 1, '06:00', 60, TZ]]);
    // A window that opens a minute too late does not cover a raise at 03:01.
    await q(`UPDATE maintenance_schedules SET start_time = '03:02' WHERE target = $1 AND scope = 'device'`, [DEV]);
    await q(`DELETE FROM maintenance_windows WHERE note = 'scratch-wo'`);
    eq('a window on record that opens a minute after the raise covers none of them: offered again',
        pattern(await read(TZ)), ['offered', 6, 'every day at 03:00 for 10 min', 0]);
    const other = await OPS.alertKeyRaises('scratch-wo:nobody', TZ, OFFER_DAYS);
    eq('an alert with no raise on record: nothing, and no pattern', [other.ok ? other.rows.length : other.reason, pattern([])], [0, null]);
    await wipe();
}

// --- 44. a serial, read and typed (sql/slice78.sql) ------------------------------------
console.log('\n44. a device\'s serial is kept by the poll\'s write and its change recorded; what is typed is kept apart:');
{
    const DEV = 'scratch-hw';
    const ID = '990044';
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM devices WHERE name LIKE 'scratch-hw%'`);
    };
    await wipe();
    await q(`INSERT INTO devices (id, name, host, location, application) VALUES ($1::bigint, $2, '192.0.2.44', 'scratch-hw-room', 'scratch-hw-app')`, [ID, DEV]);
    const ident = (o: Partial<{ sysObjectId: string; osVersion: string; hwModel: string; fwVersion: string; fwUpgrade: string; serial: string }>) => ({
        sysObjectId: null, osVersion: null, hwModel: null, fwVersion: null, fwUpgrade: null, serial: null, ...o,
    });
    const poll = (ok: boolean, identity: ReturnType<typeof ident> | null, os: string | null = 'IOS-XE 17.12.5') => OPS.recordDevicePoll(
        ID, ok, null, 'Cisco IOS Software [Dublin], Catalyst L3 Switch Software', null, false, null, null, null, 1000, null, null, null, null,
        null, null, identity, os);
    const changes = async () => (await q<{ field: string; old_value: string; new_value: string; planned: boolean }>(
        `SELECT field, old_value, new_value, planned FROM device_changes WHERE device_id = $1::bigint ORDER BY id`, [ID]))
        .map((c) => [c.field, c.old_value, c.new_value, c.planned]);
    const row = async () => (await q<Record<string, unknown>>(
        `SELECT serial, serial_ts IS NOT NULL AS asked, hw_model, model_typed, serial_typed, change_seen_ts IS NOT NULL AS changed
           FROM devices WHERE id = $1::bigint`, [ID]))[0]!;

    // THE SLICE AGAIN. The installer applies every slice at every upgrade.
    const shape = async () => (await q<{ cols: number; def: string }>(
        `SELECT (SELECT count(*)::int FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'devices'
                    AND column_name IN ('serial', 'serial_ts', 'model_typed', 'serial_typed')) AS cols,
                (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
                  WHERE c.conname = 'device_changes_field_check') AS def`))[0]!;
    const first = await shape();
    const sql78 = fs.readFileSync(new URL('../sql/slice78.sql', import.meta.url), 'utf8');
    await db.query(sql78);
    await db.query(sql78);
    eq('the slice applied twice more: four columns, one check, as they were', [first.cols, await shape()], [4, first]);
    eq('the check names the four fields', ['os', 'hardware', 'firmware', 'serial'].every((f) => first.def.includes(`'${f}'`)), true);
    const refused = await db.query(
        `INSERT INTO device_changes (device_id, field, old_value, new_value) VALUES ($1::bigint, 'bogus', 'a', 'b')`, [ID])
        .then(() => 'accepted', (e: Error) => (/device_changes_field_check/.test(e.message) ? 'refused by the check' : e.message));
    eq('...and refuses a field it does not know', refused, 'refused by the check');

    // NEVER ASKED: the device row the poll is handed says so, and that alone asks for the identity read -
    // whatever a build before this one stamped.
    await q(`UPDATE devices SET identity_ts = now(), sys_object_id = '1.3.6.1.4.1.9.1.2494', hw_model = 'C9300-48H',
                    os_summary = 'IOS-XE 17.12.5' WHERE id = $1::bigint`, [ID]);
    const due = async () => {
        const d = await OPS.duePollTargets(100000, 'live', 3, []);
        return d.ok ? d.rows.find((x) => x.id === ID) : undefined;
    };
    const d0 = await due();
    eq('a device a build before this one read: its identity is stamped, its serial never asked for',
        d0 && [d0.identity_ts !== null, d0.serial_ts], [true, null]);
    eq('...which asks for the identity read on its own',
        d0 && wantsIdentityRead({ inventory: false, neverRead: d0.identity_ts == null || d0.serial_ts == null, restarted: false,
            storedOs: 'IOS-XE 17.12.5', osNow: 'IOS-XE 17.12.5' }), true);

    await poll(true, ident({ sysObjectId: '1.3.6.1.4.1.9.1.2494', hwModel: 'C9300-48H', serial: 'CHASSIS0001' }));
    eq('a first serial is stored and the attempt stamped; a first value is no change',
        [await row(), await changes()], [{ serial: 'CHASSIS0001', asked: true, hw_model: 'C9300-48H', model_typed: null,
            serial_typed: null, changed: false }, []]);
    // Just polled, so it is not among the devices due: its stamps are read from its row.
    const d1 = (await q<{ identity_ts: Date | null; serial_ts: Date | null }>(
        `SELECT identity_ts, serial_ts FROM devices WHERE id = $1::bigint`, [ID]))[0]!;
    eq('...and the device is not asked again for it',
        [(await due()) === undefined, wantsIdentityRead({ inventory: false, neverRead: d1.identity_ts == null || d1.serial_ts == null,
            restarted: false, storedOs: 'IOS-XE 17.12.5', osNow: 'IOS-XE 17.12.5' })], [true, false]);
    await poll(true, null);
    await poll(true, ident({}));
    eq('a poll with no identity read, and a read that answered nothing: the serial kept, nothing recorded',
        [(await row()).serial, await changes()], ['CHASSIS0001', []]);
    await poll(false, ident({ serial: 'SOMETHINGELSE' }), null);
    eq('a FAILED poll records nothing of it', await changes(), []);
    await q(`UPDATE devices SET serial = 'CHASSIS0001' WHERE id = $1::bigint`, [ID]);

    // A MEMBER ADDED, THEN REPLACED: the agent's serial moving from one known value to another.
    await poll(true, ident({ serial: 'CHASSIS0001, CHASSIS0002' }));
    eq('a second member: one row, the serial, old and new', await changes(),
        [['serial', 'CHASSIS0001', 'CHASSIS0001, CHASSIS0002', false]]);
    const scan = await OPS.alertScanDevices(5);
    const s = scan.ok ? scan.rows.find((x) => x.name === DEV) : undefined;
    eq('the scan reads it in words, for the change alert', s && [s.change_age_s !== null && s.change_age_s < 30, s.change_text],
        [true, 'serial number CHASSIS0001 -> CHASSIS0001, CHASSIS0002']);
    await poll(true, ident({ serial: 'CHASSIS0001, CHASSIS0002' }));
    eq('the same serial read again is no change', (await changes()).length, 1);

    // TYPED: stored apart, returned with what stood before, no change row, nothing of the agent's touched.
    const t1 = await OPS.setDeviceHardware(DEV, 'Catalyst 9300 (rack 4)', 'TYPED0001');
    eq('typing stores both and says what stood before', t1.ok ? t1.rows : t1.reason,
        [{ name: DEV, model_was: null, serial_was: null, model_typed: 'Catalyst 9300 (rack 4)', serial_typed: 'TYPED0001' }]);
    eq('...writes no change row and touches nothing of the agent\'s',
        [(await changes()).length, (await row()).serial, (await row()).hw_model], [1, 'CHASSIS0001, CHASSIS0002', 'C9300-48H']);
    const t2 = await OPS.setDeviceHardware(DEV, null, 'TYPED0002');
    eq('one cleared and one replaced: each said', t2.ok ? t2.rows : t2.reason,
        [{ name: DEV, model_was: 'Catalyst 9300 (rack 4)', serial_was: 'TYPED0001', model_typed: null, serial_typed: 'TYPED0002' }]);
    const t3 = await OPS.setDeviceHardware('scratch-hw-nobody', 'x', 'y');
    eq('a device that is not there: no row', t3.ok ? t3.rows.length : t3.reason, 0);
    await poll(true, ident({ serial: 'CHASSIS0001, CHASSIS0003' }));
    eq('a poll never touches what was typed - and the agent\'s own serial moving is still recorded',
        [(await row()).serial_typed, (await row()).serial, (await changes()).length], ['TYPED0002', 'CHASSIS0001, CHASSIS0003', 2]);

    // THE REPORT'S READ and the roster: both values, for every kind of device.
    await q(`INSERT INTO devices (id, name, host, snmp_enabled, serial_typed) VALUES (990045, 'scratch-hw-ping', '192.0.2.45', false, 'MODEM0001')`);
    await q(`INSERT INTO devices (id, name, host, enabled, hw_model) VALUES (990046, 'scratch-hw-off', '192.0.2.46', false, 'AP7811B')`);
    // An older change in another field: the report's is the LATEST one (a planted "first" passed without this).
    await q(`INSERT INTO device_changes (device_id, ts, field, old_value, new_value)
             VALUES ($1::bigint, now() - interval '2 days', 'os', 'IOS-XE 17.9.4', 'IOS-XE 17.12.5')`, [ID]);
    const rep = await OPS.hardwareReport();
    const mine = rep.ok ? hardwareLines(rep.rows.filter((r) => r.name.startsWith('scratch-hw'))) : [];
    eq('the report: the three devices by name, how each is reached',
        mine.map((l) => [l.name, l.polled]), [['scratch-hw', 'snmp'], ['scratch-hw-off', 'off'], ['scratch-hw-ping', 'ping']]);
    eq('...the typed serial shown, the agent\'s beside it, the agent\'s model, and where and when it last changed',
        mine[0] && [mine[0].serial, mine[0].serialSource, mine[0].serialAgent, mine[0].model, mine[0].modelSource, mine[0].location,
            mine[0].application, mine[0].changedField,
            mine[0].changedAt !== null && Date.now() - Date.parse(mine[0].changedAt) < 3_600_000, mine[0].readAt !== null],
        ['TYPED0002', 'typed', 'CHASSIS0001, CHASSIS0003', 'C9300-48H', 'agent', 'scratch-hw-room', 'scratch-hw-app', 'serial', true, true]);
    eq('...a device only pinged has its typed serial, one turned off its model',
        [mine[2]?.serial, mine[2]?.serialSource, mine[1]?.model, mine[1]?.changedAt], ['MODEM0001', 'typed', 'AP7811B', null]);
    const roster = await OPS.uiDevices();
    const r = roster.ok ? roster.rows.find((x) => x.name === DEV) : undefined;
    eq('the roster carries the three for the pages', r && [r.serial, r.model_typed, r.serial_typed, r.hw_model],
        ['CHASSIS0001, CHASSIS0003', null, 'TYPED0002', 'C9300-48H']);
    await wipe();
    eq('a device that goes takes its change rows with it',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM device_changes WHERE device_id = $1::bigint`, [ID]))[0]?.n, 0);
}

// --- 45. the daily summary (sql/slice79.sql) --------------------------------------------
console.log('\n45. the daily summary: its one row, a send claimed once of two, and each thing it reads:');
{
    const wipe = async (): Promise<void> => {
        await q(`DELETE FROM daily_summary`);
        await q(`DELETE FROM notifications WHERE channel = 'ds-email'`);
        await q(`DELETE FROM alerts WHERE alert_key LIKE 'ds:%'`);
        // A device's entities do not go with it: they first, and a port's changes go with the port.
        await q(`DELETE FROM entities WHERE device_id IN (SELECT id FROM devices WHERE name LIKE 'ds-%')`);
        await q(`DELETE FROM devices WHERE name LIKE 'ds-%'`);
    };
    await wipe();
    const row = async () => { const r = await OPS.dailySummary(); return r.ok ? r.rows[0] : undefined; };

    // THE SLICE AGAIN, and what the table refuses by itself.
    const sql79 = fs.readFileSync(new URL('../sql/slice79.sql', import.meta.url), 'utf8');
    await db.query(sql79);
    await db.query(sql79);
    eq('the slice applied twice more: one table, thirteen columns',
        (await q<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.columns
                                  WHERE table_schema = current_schema() AND table_name = 'daily_summary'`))[0]?.n, 13);
    eq('never saved: no row, and nothing to claim', [(await OPS.dailySummary()).ok, await row(),
        await OPS.claimDailySummary(null).then((c) => c.ok && c.rows.length)], [true, undefined, 0]);

    // THE SETTING.
    await OPS.setDailySummary(true, 425, 'America/Chicago', ['a@example.test', 'b@example.test'], 'scratch');
    let r = await row();
    eq('saved: the setting, and an empty record',
        r && [r.enabled, r.at_minute, r.tz, r.emails, r.updated_by, r.sent_ts, r.sent_day, r.try_ts, r.try_ok, r.try_detail, r.tries],
        [true, 425, 'America/Chicago', ['a@example.test', 'b@example.test'], 'scratch', null, null, null, null, null, 0]);
    const refuse = (sql: string, name: string): Promise<string> => db.query(sql)
        .then(() => 'accepted', (e: Error) => (e.message.includes(name) ? 'refused' : e.message));
    eq('the table itself refuses on with nobody, a minute past the day\'s last, and a second row',
        [await refuse(`UPDATE daily_summary SET emails = '{}'`, 'daily_summary_on_ck'),
            await refuse(`UPDATE daily_summary SET at_minute = 1440`, 'daily_summary_at_minute_check'),
            await refuse(`INSERT INTO daily_summary (one) VALUES (false)`, 'daily_summary_one_check')], ['refused', 'refused', 'refused']);

    // THE CLAIM: one of two.
    const two = await Promise.all([OPS.claimDailySummary(null), OPS.claimDailySummary(null)]);
    eq('two claims at once from one reading: one takes it', two.map((c) => c.ok && c.rows.length).sort(), [0, 1]);
    r = await row();
    eq('the claimed try has no outcome yet', r && [r.try_ts !== null, r.try_ok, r.tries], [true, null, 0]);
    const seen = r?.try_ts ?? null;
    const next = await OPS.claimDailySummary(seen);
    eq('the try AS IT WAS READ BACK claims the next - it is kept to the millisecond a Date can hold', next.ok && next.rows.length, 1);
    eq('...which moved it, so the same reading claims nothing more, however fast it is asked',
        [await OPS.claimDailySummary(seen).then((c) => c.ok && c.rows.length),
            next.ok && seen !== null && (next.rows[0]?.try_ts.getTime() ?? 0) > seen.getTime()], [0, true]);

    // THE RECORD.
    await OPS.recordDailySummary(false, 'connect ECONNREFUSED', new Date(), '2026-11-23');
    await OPS.recordDailySummary(false, 'x'.repeat(900), new Date(), '2026-11-23');
    r = await row();
    eq('two failed tries: counted, what the relay said kept to 500 characters, nothing recorded as sent',
        r && [r.try_ok, r.tries, r.try_detail?.length, r.sent_ts, r.sent_day], [false, 2, 500, null, null]);
    await OPS.setDailySummary(true, 420, 'America/Chicago', ['a@example.test'], 'scratch2');
    r = await row();
    eq('the setting saved again: the failures no longer hold the next try; the record is kept',
        r && [r.tries, r.try_ok, r.at_minute, r.emails, r.updated_by, r.try_ts !== null], [0, false, 420, ['a@example.test'], 'scratch2', true]);
    const made = new Date(Date.now() - 5000);
    await OPS.recordDailySummary(true, '250 ok', made, '2026-11-23');
    r = await row();
    eq('delivered: when it was made, to the millisecond, and the local day it was for',
        r && [r.try_ok, r.tries, r.try_detail, r.sent_day, r.sent_ts?.getTime() === made.getTime()], [true, 0, '250 ok', '2026-11-23', true]);
    await OPS.recordDailySummary(false, 'later failure', new Date(), '2026-11-24');
    r = await row();
    eq('a failure the next day keeps what was delivered', r && [r.try_ok, r.tries, r.sent_day, r.sent_ts?.getTime() === made.getTime()],
        [false, 1, '2026-11-23', true]);

    // WHAT IT READS. Other sections' rows are in this database: counts are held against what was there
    // before the fixture, lists are asked for whole and read by this section's own names.
    const T0 = Date.now();
    const from = new Date(T0 - 86_400_000), to = new Date(T0);
    const ago = (h: number): Date => new Date(T0 - h * 3600_000);
    const baseOpen = await OPS.summaryOpen(5000);
    const baseDev = await OPS.summaryDevices(0);
    const baseAct = await OPS.summaryActivity(from, to);
    const baseRestart = await OPS.summaryRestarts(from, to, 1);
    const baseChange = await OPS.summaryChanges(from, to, 1);
    eq('asked for no names, the device counts still arrive in one row',
        baseDev.ok && [baseDev.rows.length, baseDev.rows[0]?.name, typeof baseDev.rows[0]?.devices], [1, null, 'number']);

    await q(`INSERT INTO devices (id, name, host, status, last_seen_ts, reach_state, reach_since_ts, snmp_enabled, enabled, transient, alerts_muted) VALUES
        (990051, 'ds-up',        '192.0.2.51', 'up',   now(),                 'up',   now() - interval '9 days', true,  true,  false, false),
        (990052, 'ds-down',      '192.0.2.52', 'down', $1,                    'up',   now() - interval '9 days', true,  true,  false, true),
        (990053, 'ds-pingdown',  '192.0.2.53', 'up',   now() - interval '9 days', 'down', $2,                    false, true,  false, false),
        (990054, 'ds-transient', '192.0.2.54', 'down', $1,                    'up',   now() - interval '9 days', true,  true,  true,  false),
        (990055, 'ds-off',       '192.0.2.55', 'down', $1,                    'up',   now() - interval '9 days', true,  false, false, false)`,
    [ago(3), ago(2)]);
    const dev = await OPS.summaryDevices(5000);
    const d0 = dev.ok ? dev.rows[0] : undefined, b0 = baseDev.ok ? baseDev.rows[0] : undefined;
    eq('devices: four more are watched, two more are down, one more is transient and down - the one turned off is none of them',
        d0 && b0 && [d0.devices - b0.devices, d0.down - b0.down, d0.transient_down - b0.transient_down], [4, 2, 1]);
    eq('...named with when each stopped: a ping by when it stopped answering, a poll by when it last did; muted is said; the newest first',
        dev.ok && dev.rows.filter((x) => x.name?.startsWith('ds-')).map((x) => [x.name, x.since?.getTime(), x.muted]),
        [['ds-pingdown', ago(2).getTime(), false], ['ds-down', ago(3).getTime(), true]]);

    const alert = async (key: string, o: { state?: string; sev?: string; raised: Date | null; cleared?: Date; told?: boolean; held?: string; acked?: boolean }): Promise<string> =>
        (await q<{ id: string }>(
            `INSERT INTO alerts (alert_key, state, severity, kind, host, label, first_breach_ts, raised_ts, cleared_ts, last_seen_ts,
                                 notified_raise, held_by, acked_ts)
             VALUES ($1, $2, $3, 'cpu', 'ds-up', $4, coalesce($5, now()), $5, $6, now(), $7, $8, CASE WHEN $9 THEN now() END)
             RETURNING id::text AS id`,
            [`ds:${key}`, o.state ?? (o.cleared ? 'cleared' : 'active'), o.sev ?? 'warn', `ds ${key}`, o.raised, o.cleared ?? null,
                o.told ?? false, o.held ?? null, o.acked ?? false]))[0]!.id;
    const note = (id: string, event: string, ok: boolean, at: Date): Promise<unknown[]> =>
        q(`INSERT INTO notifications (alert_id, ts, event, channel, ok, detail) VALUES ($1::bigint, $2, $3, 'ds-email', $4, 'scratch')`, [id, at, event, ok]);
    const told = await alert('told', { sev: 'crit', raised: ago(2), cleared: ago(1), told: true });
    await note(told, 'raise', true, ago(2)); await note(told, 'clear', true, ago(1));
    await alert('held', { raised: ago(3), cleared: ago(2.9), held: 'maintenance' });
    const neither = await alert('neither', { sev: 'crit', raised: ago(4), cleared: ago(3.5) });
    await note(neither, 'raise', false, ago(4)); await note(neither, 'raise', false, ago(3.9));
    const open = await alert('open', { raised: ago(0.5), told: true, acked: true });
    await note(open, 'raise', true, ago(0.5));
    const before = await alert('before', { raised: ago(30), cleared: ago(2), told: true });
    await note(before, 'raise', true, ago(30));
    await alert('standing', { sev: 'crit', raised: ago(26), told: true });
    await alert('pending', { state: 'pending', raised: null });
    const edge = await alert('at-from', { raised: from, cleared: ago(23), told: true });
    await note(edge, 'raise', true, ago(23.5));
    await alert('at-to', { raised: to, cleared: to });
    await alert('just-before', { raised: new Date(from.getTime() - 1), cleared: ago(25) });

    const inc = await OPS.summaryIncidents(from, to, 'UTC', 5000, 90);
    const mine = inc.ok ? inc.rows.filter((x) => x.alert_key.startsWith('ds:')) : [];
    eq('the raises of the period: from its first moment, not its last; nothing raised before it, and nothing that never raised',
        mine.map((x) => x.alert_key.slice(3)).sort(), ['at-from', 'held', 'neither', 'open', 'told']);
    const by = (k: string) => mine.find((x) => x.alert_key === `ds:${k}`);
    eq('each is told, held or neither, with its messages delivered and failed',
        ['told', 'held', 'neither', 'open'].map((k) => { const x = by(k); return x && [x.told, x.held, x.messages, x.failed, x.open_s === null]; }),
        [[true, false, 2, 0, false], [false, true, 0, 0, false], [false, false, 0, 2, false], [true, false, 1, 0, true]]);
    // The same rows as the alerts report reads them, over one span of whole days.
    const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
    const d1 = day(T0 - 2 * 86_400_000), d2 = day(T0);
    const rep = await OPS.alertsReport(d1, d2, 'UTC', 5000, 90);
    const sum = await OPS.summaryIncidents(new Date(`${d1}T00:00:00Z`), new Date(Date.parse(`${d2}T00:00:00Z`) + 86_400_000), 'UTC', 5000, 90);
    const cls = (rows: Array<{ id: string; alert_key: string; told: boolean; held: boolean; messages: number; failed: number; day: string; minute: number }>): string[] =>
        rows.filter((x) => x.alert_key.startsWith('ds:')).map((x) => [x.id, x.told, x.held, x.messages, x.failed, x.day, x.minute].join('|')).sort();
    eq('over one span of whole days, the summary\'s incidents are the alerts report\'s, class for class',
        [rep.ok && sum.ok && cls(sum.rows).length, rep.ok && sum.ok && cls(sum.rows)], [9, rep.ok ? cls(rep.rows) : null]);

    const op = await OPS.summaryOpen(5000);
    const o0 = op.ok ? op.rows[0] : undefined, bo = baseOpen.ok ? baseOpen.rows[0] : undefined;
    eq('open now: two more, one of them critical - a pending one is not open, a cleared one is not',
        o0 && [o0.total - (bo?.total ?? 0), o0.crits - (bo?.crits ?? 0)], [2, 1]);
    eq('...the critical one first though it is the older, with when each raised and whether it is acknowledged',
        op.ok && op.rows.filter((x) => x.label.startsWith('ds ')).map((x) => [x.label, x.severity, x.raised_ts?.getTime(), x.acked]),
        [['ds standing', 'crit', ago(26).getTime(), false], ['ds open', 'warn', ago(0.5).getTime(), true]]);
    eq('cut to a few, every row still carries the count of them all',
        await OPS.summaryOpen(1).then((x) => x.ok && [x.rows.length, x.rows[0]?.total]), [1, o0?.total]);

    const act = await OPS.summaryActivity(from, to);
    eq('one alert from before the period cleared inside it',
        act.ok && baseAct.ok && (act.rows[0]?.cleared_before ?? 0) - (baseAct.rows[0]?.cleared_before ?? 0), 1);
    eq('the period\'s messages by channel: delivered and failed, none from before it',
        act.ok && act.rows.filter((x) => x.channel === 'ds-email').map((x) => [x.sent, x.failed]), [[4, 2]]);

    await q(`INSERT INTO reboot_events (device_id, ts, boot_ts, up_before_s, planned) VALUES
        (990051, $1, $1, 86400, false), (990052, $2, $2, 86400, true), (990051, $3, $3, 86400, false)`, [ago(2), ago(1), ago(30)]);
    const rs = await OPS.summaryRestarts(from, to, 5000);
    eq('restarts of the period: the unplanned one first though it is the older, the one before the period left out, the count of all',
        rs.ok && [rs.rows.filter((x) => x.name.startsWith('ds-')).map((x) => [x.name, x.planned, x.ts.getTime()]),
            (rs.rows[0]?.total ?? 0) - (baseRestart.ok ? baseRestart.rows[0]?.total ?? 0 : 0)],
        [[['ds-up', false, ago(2).getTime()], ['ds-down', true, ago(1).getTime()]], 2]);

    await q(`INSERT INTO entities (id, device_id, kind, snmp_index, name, code, tracked) VALUES (99005101, 990051, 'if', 1, 'ds port', 'DSIF1', true)`);
    await q(`INSERT INTO device_changes (device_id, ts, field, old_value, new_value) VALUES
        (990051, $1, 'os', 'a', 'b'), (990051, $1, 'firmware', 'a', 'b'), (990051, $1, 'os', 'b', 'c'),
        (990052, $1, 'serial', 'a', 'b'), (990052, $2, 'hardware', 'a', 'b')`, [ago(3), ago(40)]);
    await q(`INSERT INTO port_changes (entity_id, device_id, ts, field, old_value, new_value) VALUES
        (99005101, 990051, $1, 'speed', '1000', '100'), (99005101, 990051, $1, 'name', 'a', 'b'), (99005101, 990051, $2, 'speed', '10', '1000')`, [ago(3), ago(40)]);
    const ch = await OPS.summaryChanges(from, to, 5000);
    eq('changes of the period, a row a device: its own fields once each, its ports\' changes counted, the count of devices',
        ch.ok && [ch.rows.filter((x) => x.name.startsWith('ds-')).map((x) => [x.name, x.fields, x.ports]),
            (ch.rows[0]?.total ?? 0) - (baseChange.ok ? baseChange.rows[0]?.total ?? 0 : 0)],
        [[['ds-down', ['serial'], 0], ['ds-up', ['firmware', 'os'], 2]], 2]);

    await q(`INSERT INTO entities (id, device_id, kind, name, code, tracked, source, extra, lv_ts, lv_v2) VALUES
        (99005102, 990051, 'svc-http', 'ds site',      'DSC1', true,  'probe', '{"url":"https://a.example.test/","intervalS":60}', now(), 12.5),
        (99005103, 990051, 'svc-http', 'ds plain',     'DSC2', true,  'probe', '{"url":"http://a.example.test/","intervalS":60}',  now(), 7),
        (99005104, 990051, 'svc-http', 'ds stale',     'DSC3', true,  'probe', '{"url":"https://b.example.test/","intervalS":60}', now() - interval '3 days', 3),
        (99005105, 990051, 'svc-http', 'ds untracked', 'DSC4', false, 'probe', '{"url":"https://c.example.test/","intervalS":60}', now(), 2),
        (99005106, 990051, 'svc-http', 'ds unread',    'DSC5', true,  'probe', '{"url":"https://d.example.test/","intervalS":60}', now(), NULL),
        (99005107, 990051, 'path-voice', 'ds voice',   'DSC6', true,  'probe', '{"intervalS":60}', now(), 0.1),
        (99005108, 990055, 'svc-http', 'ds off site',  'DSC7', true,  'probe', '{"url":"https://e.example.test/","intervalS":60}', now(), 1)`);
    const certs = await OPS.summaryCerts(5000);
    eq('certificates: an https check that is tracked, on a device that is on, read lately - and nothing else\'s third value',
        certs.ok && certs.rows.filter((x) => x.name.startsWith('ds ')), [{ name: 'ds site', days: 12.5 }]);

    await wipe();
    eq('cleaned: no row, no device, no alert of this section\'s',
        [(await row()), (await q<{ n: number }>(`SELECT (SELECT count(*) FROM devices WHERE name LIKE 'ds-%')::int
            + (SELECT count(*) FROM entities WHERE code LIKE 'DSC_' OR code = 'DSIF1')::int + (SELECT count(*) FROM port_changes WHERE device_id = 990051)::int
            + (SELECT count(*) FROM alerts WHERE alert_key LIKE 'ds:%')::int + (SELECT count(*) FROM notifications WHERE channel = 'ds-email')::int AS n`))[0]?.n],
        [undefined, 0]);
}

// --- 46. a processor its agent cannot name (2026-11-24) -----------------------------------
console.log('\n46. a processor the agent cannot name: an answer of none clears, no answer keeps, a name replaces:');
{
    const ID = '990061';
    await q(`DELETE FROM devices WHERE id = $1::bigint`, [ID]);
    await q(`INSERT INTO devices (id, name, host) VALUES ($1::bigint, 'scratch-cpu', '192.0.2.61')`, [ID]);
    const poll = (cpu: string | null) => OPS.recordDevicePoll(ID, true, null, null, null, true, cpu);
    const cpu = async () => (await q<{ cpu_model: string | null }>(`SELECT cpu_model FROM devices WHERE id = $1::bigint`, [ID]))[0]?.cpu_model;
    eq('a name is stored', [(await poll('Intel(R) N150')).ok, await cpu()], [true, 'Intel(R) N150']);
    eq('no answer keeps it', [(await poll(null)).ok, await cpu()], [true, 'Intel(R) N150']);
    eq('another name replaces it', [(await poll('AMD EPYC 7302P 16-Core Processor')).ok, await cpu()], [true, 'AMD EPYC 7302P 16-Core Processor']);
    // What an earlier build stored for a guest whose agent cannot name it.
    await q(`UPDATE devices SET cpu_model = 'Unknown Processor Type' WHERE id = $1::bigint`, [ID]);
    eq('no answer keeps even that', [(await poll(null)).ok, await cpu()], [true, 'Unknown Processor Type']);
    eq('the agent answering that it names none clears it', [(await poll('')).ok, await cpu()], [true, null]);
    eq('and it stays clear through a poll with no answer', [(await poll(null)).ok, await cpu()], [true, null]);
    eq('and through another answer of none', [(await poll('')).ok, await cpu()], [true, null]);
    eq('a name after that is stored as any is', [(await poll('Intel(R) N150')).ok, await cpu()], [true, 'Intel(R) N150']);
    await q(`DELETE FROM devices WHERE id = $1::bigint`, [ID]);
    eq('cleaned', (await q<{ n: number }>(`SELECT count(*)::int AS n FROM devices WHERE id = $1::bigint`, [ID]))[0]?.n, 0);
}

// --- 47. whether a commit waits for its flush (2026-11-26) -------------------------------
console.log('\n47. each lane\'s own session, asked what it was opened with, from the main thread and from a worker:');
{
    type Asked = Record<string, { synchronous_commit: string; statement_timeout: string; jit: string; timezone: string } | string>;
    const sessions = (setting: string | undefined): { main: Asked; worker: Asked } => {
        const env: NodeJS.ProcessEnv = { ...process.env };
        delete env.COLLECTOR_SYNC_COMMIT;
        if (setting !== undefined) env.COLLECTOR_SYNC_COMMIT = setting;
        const r = spawnSync(process.execPath, ['tools/lane-sessions.ts', '--json'], { env, encoding: 'utf8', cwd: process.cwd() });
        const line = r.stdout.trim().split('\n').pop() ?? '';
        try {
            return JSON.parse(line) as { main: Asked; worker: Asked };
        } catch {
            throw new Error(`lane-sessions gave no answer (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
        }
    };
    const commit = (a: Asked): Record<string, string> => Object.fromEntries(Object.entries(a)
        .map(([lane, s]) => [lane, typeof s === 'string' ? s : s.synchronous_commit]));
    const ALL_WAIT = { collector: 'on', ingest: 'on', alerts: 'on', jobs: 'on', interactive: 'on', heavy: 'on', export: 'on', maintenance: 'on' };
    const asBuilt = sessions(undefined);
    eq('in the main thread every lane\'s session waits for its flush', commit(asBuilt.main), ALL_WAIT);
    eq('in a worker the collector\'s does not, and every other does', commit(asBuilt.worker), { ...ALL_WAIT, collector: 'off' });
    const rest = (a: Asked): Record<string, string> => Object.fromEntries(Object.entries(a)
        .map(([lane, s]) => [lane, typeof s === 'string' ? s : `${s.statement_timeout} ${s.jit} ${s.timezone}`]));
    eq('the rest of what a session opens with is the same in both threads', rest(asBuilt.worker), rest(asBuilt.main));
    eq('and is each lane\'s own timeout and JIT choice, in UTC', rest(asBuilt.main), {
        collector: '10s off UTC', ingest: '10s off UTC', alerts: '15s off UTC', jobs: '0 off UTC',
        interactive: '2s off UTC', heavy: '30s on UTC', export: '0 on UTC', maintenance: '0 on UTC',
    });
    const putBack = sessions('1');
    eq('COLLECTOR_SYNC_COMMIT=1: the worker\'s collector session waits again', commit(putBack.worker), ALL_WAIT);
    eq('and the main thread\'s as before', commit(putBack.main), ALL_WAIT);
    eq('COLLECTOR_SYNC_COMMIT=0 said aloud is the default', commit(sessions('0').worker), { ...ALL_WAIT, collector: 'off' });
}

// --- 48. a sample batch the database would not take ----------------------------
console.log('\n48. a sample batch the database would not take is kept, and each row written once:');
{
    // Entity ids no fixture and no poll mints, so the counts are this section's.
    const BASE = 2_100_000_000;
    const ids = (from: number, n: number): string[] => Array.from({ length: n }, (_, i) => String(BASE + from + i));
    const row = (id: string, ts: Date): SampleRow => ({ entityId: id, ts, status: 1, rttMs: 2.5, v: [1, 2, null, null, 0, 0] });
    const mine = async (): Promise<[number, number]> => {
        const r = (await q<{ n: number; keys: number }>(
            `SELECT count(*)::int AS n, count(DISTINCT (entity_id, ts))::int AS keys FROM samples WHERE entity_id >= $1`, [BASE]))[0];
        return [r?.n ?? -1, r?.keys ?? -1];
    };
    const far = new Date(Date.now() + 6 * 86_400_000);
    const farDay = far.toISOString().slice(0, 10);
    const farPart = `samples_${farDay.replace(/-/g, '')}`;
    await q(`DELETE FROM samples WHERE entity_id >= $1`, [BASE]);
    await q(`DROP TABLE IF EXISTS ${farPart}`);

    // A write that COMMITS and whose answer never arrives: the store's own
    // copy runs to its end, and then the caller is told it failed.
    const lines: string[] = [];
    let loseAnswer = true;
    const w = makeSampleWriter<SampleRow>({
        copy: async (part) => {
            const r = await copySamples(part);
            if (loseAnswer) { loseAnswer = false; throw new Error('Connection terminated unexpectedly'); }
            return r;
        },
        ts: (r) => r.ts.getTime(),
        keepMaxAgeMs: keepAgeMs(5),
        keepMax: 250_000,
        log: (line) => { lines.push(line); },
        describe: (r) => `entity ${r.entityId}`,
    });
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    w.add(ids(0, 300).map((id) => row(id, now)));
    await w.flush();
    eq('a write whose answer was lost: its 300 rows are in the table, and the writer kept them',
        [await mine(), w.size, w.failing], [[300, 300], 300, true]);
    w.add(ids(300, 200).map((id) => row(id, now)));
    await w.flush();
    eq('the next flush meets the table\'s own duplicate key, leaves the 300 out and writes the 200 - each row once',
        await mine(), [500, 500]);
    eq('nothing waits and nothing is counted lost',
        [w.size, w.failing, w.counts().alreadyThere, w.counts().written, w.counts().refused, w.counts().shed], [0, false, 300, 200, 0, 0]);
    eq('said once, and not as an alarm', lines.filter((l) => l.includes('300 sample row(s) were already in the table')).map((l) => l.startsWith('ALARM')), [false]);

    // A day with no partition: the database answers, and refuses.
    const lines2: string[] = [];
    const w2 = makeSampleWriter<SampleRow>({
        copy: copySamples,
        ts: (r) => r.ts.getTime(),
        keepMaxAgeMs: keepAgeMs(5),
        keepMax: 250_000,
        log: (line) => { lines2.push(line); },
        describe: (r) => `entity ${r.entityId}`,
    });
    w2.add(ids(1000, 50).map((id) => row(id, far)));
    await w2.flush();
    eq('a day with no partition: the batch is refused whole, and its 50 rows are kept',
        [w2.size, w2.failing, await mine()], [50, true, [500, 500]]);
    eq('the line gives PostgreSQL\'s reason and is not an alarm',
        [lines2.length, /^sample write failed \(no partition of relation "samples" found for row\) - 50 row\(s\) kept/.test(lines2[0] ?? '')], [1, true]);
    await q(`SELECT ensure_daily_partitions('samples', $1::date, $1::date)`, [farDay]);
    await w2.flush();
    eq('the partition made, the next flush writes them', [w2.size, w2.failing, await mine()], [0, false, [550, 550]]);
    eq('and says it is over', (lines2[1] ?? '').startsWith('sample write recovered after 1 failed attempt(s)'), true);

    await q(`DELETE FROM samples WHERE entity_id >= $1`, [BASE]);
    await q(`DROP TABLE IF EXISTS ${farPart}`);
}

// --- 49. a zone name the database knows, for one a browser sent ----------------
console.log('\n49. a browser\'s zone name is resolved to one this database knows:');
{
    // The page sends the browser's zone; the server checked it against the
    // runtime's list; PostgreSQL reads the operating system's zone files.
    // Where the tz database's older names are not installed the two differ,
    // and a report asked for under such a name threw (src/reports/zones.ts).
    const zones = makeZoneResolver({
        known: async (names) => {
            const r = await OPS.timeZonesKnown(names);
            return r.ok ? r.rows.map((x) => x.name) : null;
        },
    });
    const k = await OPS.timeZonesKnown(['America/Chicago', 'Not/A_Zone', 'UTC']);
    eq('the store says which of some names the database knows', k.ok && k.rows.map((r) => r.name).sort(), ['America/Chicago', 'UTC']);

    const takes = async (zone: string): Promise<boolean> =>
        (await q<{ ok: boolean }>('SELECT (now() AT TIME ZONE $1) IS NOT NULL AS ok', [zone]))[0]?.ok === true;
    for (const name of ['America/Chicago', 'Asia/Calcutta', 'Europe/Kiev', 'US/Central', 'asia/kolkata']) {
        const z = await zones.resolve(name);
        eq(`${name}: resolved, and to a name this database takes in AT TIME ZONE`,
            [z.ok, z.ok ? await takes(z.zone) : false], [true, true]);
    }

    // Whether THIS database knows the older names depends on its host. Where
    // it does not, the refusal is shown as it was, and what replaces it.
    const older = (await q('SELECT 1 FROM pg_timezone_names WHERE name = $1', ['Asia/Calcutta'])).length === 1;
    if (!older) {
        let threw = '';
        try { await OPS.alertsReport('2026-11-01', '2026-11-02', 'Asia/Calcutta', 10, 30); } catch (err) { threw = (err as Error).message; }
        eq('this database does not know Asia/Calcutta: the alerts report asked for under it throws, as it did',
            /time zone "Asia\/Calcutta" not recognized/.test(threw), true);
        eq('the name is resolved to the one the tz database files that zone under', await zones.resolve('Asia/Calcutta'), { ok: true, zone: 'Asia/Kolkata' });
        eq('and Europe/Kiev likewise', await zones.resolve('Europe/Kiev'), { ok: true, zone: 'Europe/Kyiv' });
        const r = await OPS.alertsReport('2026-11-01', '2026-11-02', 'Asia/Kolkata', 10, 30);
        eq('under which the same report answers', r.ok, true);
        const s = await OPS.summaryIncidents(new Date('2026-11-01T00:00:00Z'), new Date('2026-11-02T00:00:00Z'), 'Asia/Kolkata', 10, 30);
        eq('and the daily summary\'s read of the raises does', s.ok, true);
    } else {
        console.log('  note this database knows the older names (its host installs them): the refusal itself is not shown here');
    }
    eq('a name no zone file answers to is refused in words, not thrown', await zones.resolve('Not/A_Zone'), { ok: false, why: 'unknown' });
    eq('each name was asked about once and is remembered', zones.size(), 6);
}

// --- 50. a re-entered secret is one the profile has -----------------------------
console.log('\n50. re-entering a secret writes only what that profile has:');
{
    // The values stand in for ciphertext: this is the statement's rule, not the cipher's.
    const NAMES = ['scratch50-v2c', 'scratch50-v1', 'scratch50-priv', 'scratch50-auth', 'scratch50-none'];
    const wipe = (): Promise<unknown[]> => q('DELETE FROM credential_profiles WHERE name = ANY($1::text[])', [NAMES]);
    await wipe();
    await q(`INSERT INTO credential_profiles (name, version, community, v3_user, v3_level, v3_auth_proto, v3_auth_key, v3_priv_proto, v3_priv_key)
             VALUES ('scratch50-v2c', '2c', 'c0', NULL, NULL, NULL, NULL, NULL, NULL),
                    ('scratch50-v1', '1', 'c0', NULL, NULL, NULL, NULL, NULL, NULL),
                    ('scratch50-priv', '3', NULL, 'u', 'authPriv', 'sha256', 'a0', 'aes', 'p0'),
                    ('scratch50-auth', '3', NULL, 'u', 'authNoPriv', 'sha256', 'a0', NULL, NULL),
                    ('scratch50-none', '3', NULL, 'u', 'noAuthNoPriv', NULL, NULL, NULL, NULL)`);
    const stored = async (name: string): Promise<string> => {
        const r = (await q<{ c: string | null; a: string | null; p: string | null }>(
            'SELECT community AS c, v3_auth_key AS a, v3_priv_key AS p FROM credential_profiles WHERE name = $1', [name]))[0];
        return `${r?.c ?? '-'}/${r?.a ?? '-'}/${r?.p ?? '-'}`;
    };

    // The case that started it: a community sent for an SNMPv3 profile.
    const before = await stored('scratch50-priv');
    const wrong = await OPS.updateCredentialProfileSecrets('scratch50-priv', 'c1', null, null);
    eq('a community for an SNMPv3 profile is not written - it used to be stored and answered as done',
        [wrong.ok && wrong.rows[0]?.updated, wrong.ok && wrong.rows[0]?.version, await stored('scratch50-priv')], [0, '3', before]);
    const right = await OPS.updateCredentialProfileSecrets('scratch50-priv', null, 'a1', null);
    eq('its auth passphrase alone is, and the privacy one is kept', [right.ok && right.rows[0]?.updated, await stored('scratch50-priv')], [1, '-/a1/p0']);
    const both = await OPS.updateCredentialProfileSecrets('scratch50-priv', null, 'a2', 'p2');
    eq('both together', [both.ok && both.rows[0]?.updated, await stored('scratch50-priv')], [1, '-/a2/p2']);
    const gone = await OPS.updateCredentialProfileSecrets('scratch50-nobody', 'c1', null, null);
    eq('a profile that does not exist is no row, which the route answers 404', gone.ok && gone.rows.length, 0);

    // Every combination, every kind of profile: the statement and the rule that words its refusal agree.
    let asked = 0;
    const disagree: string[] = [];
    for (const [name, version, level] of [
        ['scratch50-v2c', '2c', null], ['scratch50-v1', '1', null], ['scratch50-priv', '3', 'authPriv'],
        ['scratch50-auth', '3', 'authNoPriv'], ['scratch50-none', '3', 'noAuthNoPriv'],
    ] as const) {
        for (let bits = 0; bits < 8; bits++) {
            const given = { community: (bits & 1) !== 0, v3AuthKey: (bits & 2) !== 0, v3PrivKey: (bits & 4) !== 0 };
            const was = await stored(name);
            const r = await OPS.updateCredentialProfileSecrets(name,
                given.community ? `c${bits}` : null, given.v3AuthKey ? `a${bits}` : null, given.v3PrivKey ? `p${bits}` : null);
            const wrote = r.ok && r.rows[0]?.updated === 1;
            const fits = secretsFit(name, version, level, given).ok;
            asked++;
            if (wrote !== fits) disagree.push(`${name} ${JSON.stringify(given)}: wrote ${wrote}, the rule says ${fits}`);
            // And a refusal changed nothing.
            if (!wrote && await stored(name) !== was) disagree.push(`${name} ${JSON.stringify(given)}: refused, and the row changed`);
        }
    }
    eq(`five profiles, eight combinations each: the statement writes exactly when the rule says it fits (${asked} asked)`, disagree, []);
    eq('after all of it a v2c profile holds a community and no passphrase, and a noAuthNoPriv one nothing',
        [/^c\d\/-\/-$/.test(await stored('scratch50-v2c')), await stored('scratch50-none')], [true, '-/-/-']);
    await wipe();
}

// --- 51. two statements at one instant ------------------------------------------
console.log('\n51. two statements at the same instant: the last admin, and the close of held log counts:');
{
    // HOW THE INSTANT IS MADE. A third session locks the rows both
    // statements will need and holds them; both statements are started, take
    // their snapshots, and wait; the third session lets go. Without that
    // they would have to be raced, and a race passes most of the time.
    const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

    // (a) Two admins, each removing the other.
    const A = 'scratch51-alice', B = 'scratch51-bob';
    const others = await q<{ id: string }>(`SELECT id::text AS id FROM users WHERE role = 'admin' AND disabled = false AND username NOT IN ($1, $2)`, [A, B]);
    // Anyone else who is an admin here is set aside for the length of this section, and put back.
    await q(`UPDATE users SET disabled = true WHERE id = ANY($1::bigint[])`, [others.map((o) => o.id)]);
    const admins = async (): Promise<number> => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM users WHERE role = 'admin' AND disabled = false`))[0]?.n);
    try {
        for (const [what, act] of [
            ['delete', (name: string) => OPS.deleteUser(name)],
            ['demote', (name: string) => OPS.setUserRole(name, 'viewer')],
        ] as const) {
            await q(`DELETE FROM users WHERE username IN ($1, $2)`, [A, B]);
            await q(`INSERT INTO users (username, password, role) VALUES ($1, 'x', 'admin'), ($2, 'x', 'admin')`, [A, B]);
            await db.query('BEGIN');
            await db.query(`SELECT id FROM users WHERE username IN ($1, $2) FOR UPDATE`, [A, B]);
            const pa = act(A);
            const pb = act(B);
            await pause(400);                       // both have begun, and both are waiting
            await db.query('COMMIT');
            const [ra, rb] = await Promise.all([pa, pb]);
            const done = [ra, rb].filter((r) => r.ok && r.rows.length === 1).length;
            eq(`two admins ${what} each other at one instant: exactly one succeeds, and an admin is left`, [done, await admins()], [1, 1]);
        }
        // One at a time it is what it was.
        await q(`DELETE FROM users WHERE username IN ($1, $2)`, [A, B]);
        await q(`INSERT INTO users (username, password, role) VALUES ($1, 'x', 'admin'), ($2, 'x', 'viewer')`, [A, B]);
        const last = await OPS.deleteUser(A);
        const viewer = await OPS.deleteUser(B);
        eq('one at a time: the last admin is not deleted, and a viewer is', [last.ok && last.rows.length, viewer.ok && viewer.rows.length], [0, 1]);
        const lastRole = await OPS.setUserRole(A, 'operator');
        eq('nor demoted', [lastRole.ok && lastRole.rows.length, await admins()], [0, 1]);
    } finally {
        await db.query('ROLLBACK').catch(() => undefined);
        await q(`DELETE FROM users WHERE username IN ($1, $2)`, [A, B]);
        await q(`UPDATE users SET disabled = false WHERE id = ANY($1::bigint[])`, [others.map((o) => o.id)]);
    }
    eq('the admins set aside are back', (await q(`SELECT 1 FROM users WHERE disabled AND id = ANY($1::bigint[])`, [others.map((o) => o.id)])).length, 0);

    // (b) Two closes of the same minutes with the same held counts.
    const IP = '198.51.100.51';
    const from = new Date('2031-05-01T00:00:00Z'), to = new Date('2031-05-01T00:01:00Z');
    const state = await q<{ since: Date; exact_through: Date }>('SELECT since, exact_through FROM log_count_state');
    try {
        await q('DELETE FROM log_count_state');
        await q('DELETE FROM log_counts WHERE source_ip = $1::inet', [IP]);
        await q('INSERT INTO log_count_state (since, exact_through) VALUES ($1, $1)', [from]);
        await db.query('BEGIN');
        await db.query('SELECT 1 FROM log_count_state FOR UPDATE');
        const c1 = OPS.closeLogCountsHeld(from, to, [IP], [from], [7]);
        const c2 = OPS.closeLogCountsHeld(from, to, [IP], [from], [7]);
        await pause(400);
        await db.query('COMMIT');
        const [r1, r2] = await Promise.all([c1, c2]);
        const moved = [r1, r2].map((r) => (r.ok ? r.rows[0]?.moved : -1)).sort();
        const stored = (await q<{ stored: number; received: number }>('SELECT stored, received FROM log_counts WHERE source_ip = $1::inet', [IP]))[0];
        eq('two closes of one minute at one instant: one moves the mark, the other moves nothing', moved, [0, 1]);
        eq('and the seven lines are counted once - they were counted twice', [stored?.stored, stored?.received], [7, 7]);
        const again = await OPS.closeLogCountsHeld(from, to, [IP], [from], [7]);
        eq('a close repeated afterwards adds nothing either, as before', [again.ok && again.rows[0]?.moved, again.ok && again.rows[0]?.rows], [0, 0]);
    } finally {
        await db.query('ROLLBACK').catch(() => undefined);
        await q('DELETE FROM log_counts WHERE source_ip = $1::inet', [IP]);
        await q('DELETE FROM log_count_state');
        for (const s of state) await q('INSERT INTO log_count_state (since, exact_through) VALUES ($1, $2)', [s.since, s.exact_through]);
    }
}

await db.end();
await closeAll();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
