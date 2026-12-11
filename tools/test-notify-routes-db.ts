// Who is told, end to end: the three routes of SLICE-NOTIFY-ROUTING-PLAN.md
// through the real pass, a real database and real sockets - a raise, an
// escalation, a reminder and a clear, each reaching exactly its own
// addresses and topics: none missing, none extra.
//
// WHY THIS FILE AND NOT THE LAB (2026-11-11). The plan's pre-registered line
// names four events. The lab drill ran three of them on the lab app against
// tools/mock-notify-sinks.ts. The fourth, the reminder, could not be run
// there: ALERT_RENOTIFY_H is counted in whole hours, and the lab holds some
// two thousand standing crits that would every one have been reminded. Here
// the clock is a column, so an alert can be three hours old by an UPDATE.
// The other three are repeated beside it, so the four are held over one
// fixture by one pass.
//
// tools/test-notify-routing.ts covers the same ground offline with the store
// stubbed; this is the half that proves the SQL (alert_groups, the owed
// queues) and the sockets agree with it.
//
//   ALERT_SMTP_HOST=127.0.0.1 ALERT_SMTP_PORT=39026 ALERT_SMTP_MODE=none \
//   ALERT_SMTP_FROM=rsc@example.invalid ALERT_NTFY_SERVER=http://127.0.0.1:39918 \
//   ALERT_RENOTIFY_H=1 DATABASE_URL=...rscanvas_test node tools/test-notify-routes-db.ts
//
// ALERT_SMTP_TO, ALERT_NTFY_TOPIC and ALERT_SYSLOG_HOST must be UNSET:
// everyone's list is the page's here, and syslog is not routed. It refuses
// to run otherwise, and refuses any database not nominated disposable (it
// deletes the alerts, the routes and everyone's list wholesale).

import { internalUnsafeLane as onLane, closeAll, OPS } from '../src/store/index.ts';
import { CONFIG } from '../src/config.ts';
import { assertDestructiveTarget } from '../src/safety.ts';
import { retryPass } from '../src/alerts/notify.ts';
import { startSmtpSink, startNtfySink } from './mock-notify-sinks.ts';

let pass = 0;
let fail = 0;
const ok = (l: string): void => { pass++; console.log(`  ok   ${l}`); };
const bad = (l: string, d?: unknown): void => {
    fail++; console.log(`  FAIL ${l}`, d === undefined ? '' : JSON.stringify(d));
};

const SMTP_PORT = 39026;
const NTFY_PORT = 39918;

const sql = async (text: string, values: unknown[] = []): Promise<Array<Record<string, unknown>>> => {
    const r = await onLane<Record<string, unknown>>('jobs', async (c) => {
        const q = await c.query<Record<string, unknown>>(text, values);
        return { rows: q.rows, rowCount: q.rows.length };
    });
    if (!r.ok) throw new Error(`lane refused (${r.reason})`);
    return r.rows;
};

const EVERYONE = 'everyone@example.invalid';
const SERVERS = 'servers@example.invalid';
const NETWORK = 'network@example.invalid';
const BRANCH = 'branch2@example.invalid';

async function main(): Promise<void> {
    assertDestructiveTarget('test-notify-routes-db', CONFIG.databaseUrl);
    const aimed = CONFIG.alertSmtpHost === '127.0.0.1' && CONFIG.alertSmtpPort === SMTP_PORT
        && CONFIG.alertNtfyServer === `http://127.0.0.1:${NTFY_PORT}`;
    const bare = CONFIG.alertSmtpTo.trim() === '' && CONFIG.alertNtfyTopic.trim() === '' && CONFIG.alertSyslogHost.trim() === '';
    if (!aimed || !bare || CONFIG.alertRenotifyH !== 1) {
        console.error('refusing: this test sends real notifications and reads who they are for, so the');
        console.error('channels must be aimed at its own receivers, the environment must name nobody,');
        console.error('and a reminder must be due after one hour (see the header for the exact environment).');
        process.exit(2);
    }
    console.log('who is told, end to end - the real pass, a real database, real sockets\n');

    await sql('DELETE FROM alerts');
    await sql('DELETE FROM notify_routes');
    await sql('DELETE FROM notify_everyone');
    await sql('DELETE FROM devices WHERE id BETWEEN 990190 AND 990193');
    await sql(`INSERT INTO devices (id, name, host, location, application) VALUES
               (990190, 'nrd-net', '192.0.2.190', 'NRD Branch 2', 'NRD Network'),
               (990191, 'nrd-srv', '192.0.2.191', 'NRD HQ', 'NRD Servers'),
               (990192, 'nrd-bare', '192.0.2.192', NULL, NULL)`);

    const smtp = await startSmtpSink(SMTP_PORT);
    const ntfy = await startNtfySink(NTFY_PORT);

    /** Run one pass, and answer with what arrived during it: who each mail
     *  was for (the envelope, sorted) and which topics were posted to. */
    const passAndSee = async (): Promise<{ mails: string[]; to: string[]; topics: string[]; titles: string[] }> => {
        const m0 = smtp.mails.length, p0 = ntfy.posts.length;
        await retryPass();
        await new Promise((r) => setTimeout(r, 250));
        const mails = smtp.mails.slice(m0), posts = ntfy.posts.slice(p0);
        return {
            mails: mails.map((m) => [...m.rcpt].sort().join(',')),
            to: mails.map((m) => m.to),
            topics: posts.map((p) => p.topic).sort(),
            titles: [...mails.map((m) => m.subject), ...posts.map((p) => p.title)],
        };
    };
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    const told = (label: string, got: { mails: string[]; topics: string[] }, mails: string[], topics: string[]): void => {
        if (same(got.mails, mails) && same(got.topics, topics)) ok(label);
        else bad(label, { got: { mails: got.mails, topics: got.topics }, want: { mails, topics } });
    };
    const insert = async (key: string, host: string | null, severity: string, kind = 'cpu'): Promise<string> => {
        const r = await OPS.insertAlert({
            alertKey: key, state: 'active', severity, kind, host, code: null, label: `${host ?? 'collector'} ${kind}`,
            value: 99, peakValue: 99, threshold: 95, unit: '%', breachCount: 2,
            firstBreachTs: new Date(Date.now() - 60_000), raisedTs: new Date(), lastSeenTs: new Date(),
        });
        if (!r.ok || r.rows[0] === undefined) throw new Error('fixture insert failed');
        return r.rows[0].id;
    };
    const events = async (id: string, event: string): Promise<string[]> =>
        (await sql(`SELECT channel FROM notifications WHERE alert_id = $1::bigint AND event = $2 AND ok ORDER BY channel`, [id, event]))
            .map((r) => String(r.channel));

    try {
        // --- no routes: as before routes existed -----------------------------
        const ev = await OPS.setNotifyEveryone([EVERYONE], 'nrd-all', 'test');
        if (!ev.ok) throw new Error('everyone\'s list was refused');
        console.log('no routes yet:');
        const first = await insert('device:nrd-net', 'nrd-net', 'crit', 'device-down');
        told('with no route, a device in two groups is everyone\'s', await passAndSee(), [EVERYONE], ['nrd-all']);
        await sql('DELETE FROM alerts WHERE id = $1::bigint', [first]);

        // --- the operator's three ---------------------------------------------
        const add = async (name: string, scope: string, target: string, emails: string[], topic: string | null, mode: string, sev: string): Promise<void> => {
            const r = await OPS.saveNotifyRoute(null, name, scope, target, emails, topic, mode, sev, null, 'test');
            if (!r.ok || r.rows.length === 0) throw new Error(`route ${name} was refused`);
        };
        await add('NRD Server team', 'application', 'NRD Servers', [SERVERS], null, 'instead', 'warn');
        await add('NRD Network team', 'application', 'NRD Network', [NETWORK], 'nrd-netops', 'instead', 'warn');
        await add('NRD Branch 2', 'location', 'NRD Branch 2', [BRANCH], null, 'also', 'crit');
        const NET_CHANNELS = ['email', 'ntfy:NRD Network team'];

        console.log('\none alert on a Network device at Branch 2, through its life:');
        const id = await insert('metric:NRD1', 'nrd-net', 'warn');
        let got = await passAndSee();
        told('RAISE at warn: the network team, by mail and by topic - not the branch (crit only), not everyone (instead)',
            got, [NETWORK], ['nrd-netops']);
        if (same(await events(id, 'raise'), NET_CHANNELS)) ok('...recorded as email and the route\'s own ntfy channel');
        else bad('the raise was recorded under other channels', await events(id, 'raise'));

        await sql(`UPDATE alerts SET severity = 'crit', escalated_ts = now(), notified_escalate = false WHERE id = $1::bigint`, [id]);
        got = await passAndSee();
        told('ESCALATE to crit: the branch joins - one mail, both in the envelope', got, [`${BRANCH},${NETWORK}`], ['nrd-netops']);
        if (got.to.length === 1 && got.to[0]!.includes(NETWORK) && got.to[0]!.includes(BRANCH)) ok('...and both in To, so each sees who else was told');
        else bad('the To header does not name both', got.to);
        if (same(await events(id, 'escalate'), NET_CHANNELS)) ok('...recorded as an escalation on the same two channels');
        else bad('the escalation was recorded under other channels', await events(id, 'escalate'));

        got = await passAndSee();
        told('a pass with nothing owed sends nothing', got, [], []);

        // The clock is a column: three hours old, last told two hours ago.
        await sql(`UPDATE alerts SET first_breach_ts = now() - interval '3 hours', raised_ts = now() - interval '3 hours',
                          escalated_ts = now() - interval '2 hours' WHERE id = $1::bigint`, [id]);
        got = await passAndSee();
        told('REMINDER, an hour and more on: the same people the crit reached', got, [`${BRANCH},${NETWORK}`], ['nrd-netops']);
        if (same(await events(id, 'renotify'), NET_CHANNELS)) ok('...recorded as a reminder on the same two channels');
        else bad('the reminder was recorded under other channels', await events(id, 'renotify'));
        got = await passAndSee();
        told('...and once: its clock restarted, the next pass is silent', got, [], []);

        await sql(`UPDATE alerts SET state = 'cleared', cleared_ts = now(), clear_reason = 'normal', notified_clear = false WHERE id = $1::bigint`, [id]);
        got = await passAndSee();
        told('CLEAR: everybody who heard any of it - the branch too, since it climbed to crit', got, [`${BRANCH},${NETWORK}`], ['nrd-netops']);
        if (got.titles.every((t) => /clear/i.test(t))) ok('...and it reads as a clear');
        else bad('the clear did not read as one', got.titles);

        console.log('\nbeside it:');
        const w = await insert('metric:NRD2', 'nrd-net', 'warn');
        await passAndSee();
        await sql(`UPDATE alerts SET state = 'cleared', cleared_ts = now(), clear_reason = 'normal', notified_clear = false WHERE id = $1::bigint`, [w]);
        told('a warn that never climbed clears to the network team alone - the branch never heard of it', await passAndSee(), [NETWORK], ['nrd-netops']);

        const s = await insert('device:nrd-srv', 'nrd-srv', 'crit', 'device-down');
        told('a Servers device at HQ, crit: the server team, and no topic posted at all', await passAndSee(), [SERVERS], []);

        await insert('device:nrd-bare', 'nrd-bare', 'crit', 'device-down');
        told('a device in no group: everyone, by mail and by everyone\'s topic', await passAndSee(), [EVERYONE], ['nrd-all']);

        await insert('watchdog:collector', null, 'crit', 'watchdog');
        told('the collector watchdog: everyone, whatever "instead" says elsewhere', await passAndSee(), [EVERYONE], ['nrd-all']);

        // Ruling 11: who is told is read when the message is sent.
        await sql(`UPDATE devices SET application = 'NRD Network' WHERE id = 990191`);
        await sql(`UPDATE alerts SET state = 'cleared', cleared_ts = now(), clear_reason = 'normal', notified_clear = false WHERE id = $1::bigint`, [s]);
        told('a device moved between its raise and its clear: the clear goes to its NEW application\'s people', await passAndSee(), [NETWORK], ['nrd-netops']);

        // A route turned off sends its group back to everyone, at the next send.
        const net = (await sql(`SELECT id::text AS id FROM notify_routes WHERE name = 'NRD Network team'`))[0]!;
        await OPS.setNotifyRouteEnabled(String(net.id), false, 'test');
        await insert('metric:NRD3', 'nrd-net', 'warn');
        told('the network route turned off: a warn there is everyone\'s again', await passAndSee(), [EVERYONE], ['nrd-all']);
    } finally {
        await sql('DELETE FROM alerts');
        await sql('DELETE FROM notify_routes');
        await sql('DELETE FROM notify_everyone');
        await sql('DELETE FROM devices WHERE id BETWEEN 990190 AND 990193');
        await smtp.close();
        await ntfy.close();
        await closeAll();
    }

    console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
    process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
    console.error('routed notify test failed:', err);
    void closeAll();
    process.exit(1);
});
