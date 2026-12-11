// Who is told, through the SHIPPED dispatch: dispatchEvent, retryPass and
// flushDigests against a mail relay and an ntfy server on loopback that
// remember who each message was FOR (tools/mock-notify-sinks.ts), with the
// store stubbed at the OPS boundary.
//
//   node tools/test-notify-routing.ts
//
// SLICE-NOTIFY-ROUTING-PLAN.md, done-when, as far as it can be held offline:
// every event reaches exactly the expected addresses and topics - none
// missing, none extra; an alert in no group reaches everyone whatever
// "instead" says; a mistyped topic retries alone; a burst over the budget
// is told, as digests, to the same people its own messages would have
// reached; and with no route nothing differs from before.

import { startSmtpSink, startNtfySink } from './mock-notify-sinks.ts';

// Channel config is read from the environment AT IMPORT, so the sinks are
// listening and the variables set before any project module loads.
const smtp = await startSmtpSink();
const ntfy = await startNtfySink();
for (const k of Object.keys(process.env)) if (k.startsWith('ALERT_')) delete process.env[k];
process.env.ALERT_SMTP_HOST = '127.0.0.1';
process.env.ALERT_SMTP_PORT = String(smtp.port);
process.env.ALERT_SMTP_MODE = 'none';
process.env.ALERT_SMTP_FROM = 'rscanvas@example.net';
process.env.ALERT_SMTP_TO = 'noc@example.net, boss@example.net';
process.env.ALERT_NTFY_SERVER = `http://127.0.0.1:${ntfy.port}`;
// ALERT_NTFY_TOPIC is left unset: everyone's topic comes from the page's row.

const { OPS } = await import('../src/store/index.ts');
const { dispatchEvent, retryPass, flushDigests, loadRouting, envRouting, sendTest, whoIsTold } = await import('../src/alerts/notify.ts');
const { NotifyBudget } = await import('../src/alerts/notify-budget.ts');
import type { AlertRecord } from '../src/store/ops.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (l: string, got: unknown, want: unknown): void => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; console.log(`  ok   ${l}`); } else { fail++; console.log(`  FAIL ${l}\n       got  ${g}\n       want ${w}`); }
};

const NOW = new Date('2026-11-11T12:00:00Z');
const ago = (min: number): Date => new Date(NOW.getTime() - min * 60_000);
function alert(id: string, host: string | null, over: Partial<AlertRecord> = {}): AlertRecord {
    return {
        id, alert_key: host === null ? 'watchdog:collector' : `device:${host}`, state: 'active', severity: 'crit',
        kind: host === null ? 'watchdog' : 'device-down', host, code: null, label: `${host ?? 'collector'} device`,
        value: null, peak_value: null, threshold: null, unit: '',
        breach_count: 3, clear_count: 0, missing_count: 0,
        first_breach_ts: ago(20), raised_ts: ago(19), escalated_ts: null,
        cleared_ts: null, last_seen_ts: NOW, renotified_ts: null, acked_ts: null, acked_by: null, ack_note: null,
        clear_reason: null, notified_raise: false, notified_clear: false,
        notified_escalate: false, notify_attempts: 0, last_attempt_ts: null,
        ...over,
    };
}

// --- the stub layer, at the OPS boundary --------------------------------------
type Row = Record<string, unknown>;
const okRows = <T,>(rows: T[]): Promise<{ ok: true; lane: 'jobs'; rows: T[]; rowCount: number; timing: { waitMs: number; execMs: number } }> =>
    Promise.resolve({ ok: true as const, lane: 'jobs' as const, rows, rowCount: rows.length, timing: { waitMs: 0, execMs: 0 } });
const refusedRead = (): Promise<{ ok: false; reason: string }> => Promise.resolve({ ok: false as const, reason: 'busy' });
const stub = (name: string, fn: (...a: never[]) => unknown): void => { (OPS as unknown as Record<string, unknown>)[name] = fn; };

const GROUPS: Record<string, Array<{ scope: string; target: string }>> = {
    srv1: [{ scope: 'application', target: 'Servers' }, { scope: 'location', target: 'HQ' }],
    srv2: [{ scope: 'application', target: 'Servers' }, { scope: 'location', target: 'HQ' }],
    'sw-b2': [{ scope: 'application', target: 'Network' }, { scope: 'location', target: 'Branch 2' }],
    'prn-b2': [{ scope: 'application', target: 'Printers' }, { scope: 'location', target: 'Branch 2' }],
};
const route = (id: number, name: string, scope: string, target: string, emails: string[], topic: string | null, mode: string, sev: string) =>
    ({ id: String(id), name, scope, target, emails, ntfy_topic: topic, mode, min_severity: sev, enabled: true, note: null, updated_by: 't', updated_ts: NOW });
// The operator's three (the plan's table).
const THREE = [
    route(1, 'Server team', 'application', 'Servers', ['servers@example.net'], null, 'instead', 'warn'),
    route(2, 'Network team', 'application', 'Network', ['netops@example.net'], 'netops', 'instead', 'warn'),
    route(3, 'Branch 2', 'location', 'Branch 2', ['branch2-it@example.net'], null, 'also', 'crit'),
];
let routes: ReturnType<typeof route>[] = THREE;
let groupsRefused = false;
let delivered: string[] = [];
const logged: Array<{ alert: string; event: string; channel: string; ok: boolean; detail: string }> = [];
let groupReads = 0;

stub('notifyRoutes', () => okRows(routes));
stub('notifyEveryone', () => okRows([{ emails: ['page-list@example.net'], ntfy_topic: 'rscanvas', updated_by: 't', updated_ts: NOW }]));
stub('alertGroups', (_lane: string, host: string | null) => { groupReads++; return groupsRefused ? refusedRead() : okRows(GROUPS[host ?? ''] ?? []); });
stub('channelsDelivered', () => okRows(delivered.map((channel) => ({ channel }))));
stub('logNotification', (alertId: string, event: string, channel: string, ok: boolean, detail: string) => {
    logged.push({ alert: alertId, event, channel, ok, detail }); return okRows<Row>([]);
});
stub('logNotifications', (ids: string[], events: string[], channel: string, ok: boolean, detail: string) => {
    ids.forEach((id, i) => logged.push({ alert: id, event: events[i] as string, channel, ok, detail })); return okRows<Row>([]);
});
stub('markNotified', () => okRows<Row>([]));
stub('markRenotified', () => okRows<Row>([]));
stub('groupMembers', () => okRows<Row>([]));
for (const n of ['settleInWindowClears', 'settleUnderPolicyClears', 'settleGroupCoveredClears']) stub(n, () => okRows<Row>([{ n: '0' }]));
let queues: { raise: AlertRecord[]; escalate: AlertRecord[]; clear: AlertRecord[] } = { raise: [], escalate: [], clear: [] };
stub('alertsOwingRaise', () => okRows(queues.raise));
stub('alertsOwingEscalate', () => okRows(queues.escalate));
stub('alertsOwingClear', () => okRows(queues.clear));
stub('alertsOwingRenotify', () => okRows<AlertRecord>([]));

const reset = (): void => { smtp.mails.length = 0; ntfy.posts.length = 0; logged.length = 0; delivered = []; groupReads = 0; };
const mailsTo = (): string[][] => smtp.mails.map((m) => [...m.rcpt].sort());
const topics = (): string[] => ntfy.posts.map((p) => p.topic);
const channels = (): string[] => logged.map((l) => `${l.channel}:${l.ok ? 'ok' : 'FAILED'}`);
const EVERYONE = ['boss@example.net', 'noc@example.net'];

console.log('who is told, through the real dispatch\n');

console.log('what one pass reads:');
{
    const r = await loadRouting('jobs');
    eq('everyone\'s addresses are the environment\'s where it names them - the page\'s list is not read',
        [r.everyone.emails, r.from.emails], [['noc@example.net', 'boss@example.net'], 'environment']);
    eq('...and the page\'s topic where the environment names none', [r.everyone.ntfyTopic, r.from.topic], ['rscanvas', 'page']);
    eq('the routes, as rows become routes', r.routes.map((x) => [x.name, x.scope, x.target, x.mode, x.minSeverity, x.ntfyTopic]),
        [['Server team', 'application', 'Servers', 'instead', 'warn', null], ['Network team', 'application', 'Network', 'instead', 'warn', 'netops'],
            ['Branch 2', 'location', 'Branch 2', 'also', 'crit', null]]);
    stub('notifyRoutes', refusedRead);
    const said: string[] = [];
    const fb = await loadRouting('jobs', (l) => said.push(l));
    eq('a refused read falls back to everyone as the environment names them - and says so',
        [fb.routes.length, fb.everyone.emails, fb.everyone.ntfyTopic, said.length, /telling everyone/.test(said[0] ?? '')],
        [0, ['noc@example.net', 'boss@example.net'], null, 1, true]);
    stub('notifyRoutes', () => { throw new Error('connection refused'); });
    eq('...a read that throws does too', (await loadRouting('jobs')).routes.length, 0);
    stub('notifyRoutes', () => okRows(routes));
    eq('the environment alone', envRouting().from, { emails: 'environment', topic: 'none' });
}

console.log('\nthe operator\'s three routes, event by event:');
{
    reset();
    eq('a server down settles', await dispatchEvent('raise', alert('1', 'srv1')), true);
    eq('...told to the Server team alone: one email, no ntfy, not everyone', [mailsTo(), topics(), channels()], [[['servers@example.net']], [], ['email:ok']]);
    reset();
    await dispatchEvent('raise', alert('2', 'sw-b2'));
    eq('a Branch 2 switch down (crit): ONE email to netops and the branch, and the Network team\'s topic',
        [mailsTo(), topics(), channels().sort()], [[['branch2-it@example.net', 'netops@example.net']], ['netops'], ['email:ok', 'ntfy:Network team:ok']]);
    eq('...both in the To line, so each sees who else was told (ruling 5)', smtp.mails[0]?.to, 'netops@example.net, branch2-it@example.net');
    reset();
    await dispatchEvent('raise', alert('3', 'sw-b2', { severity: 'warn' }));
    eq('the same switch at warn: netops alone - the branch hears crit only', [mailsTo(), topics()], [[['netops@example.net']], ['netops']]);
    reset();
    await dispatchEvent('raise', alert('4', null));
    eq('the collector watchdog: everyone, on everyone\'s topic - no "instead" can take it',
        [mailsTo(), topics(), channels().sort()], [[EVERYONE], ['rscanvas'], ['email:ok', 'ntfy:ok']]);
    reset();
    await dispatchEvent('clear', alert('5', 'srv1', { state: 'cleared', cleared_ts: NOW }));
    eq('a server\'s clear goes where its raise went', mailsTo(), [['servers@example.net']]);
}

console.log('\nan incident that escalates across a floor:');
{
    reset();
    const p = alert('6', 'prn-b2', { severity: 'warn' });
    await dispatchEvent('raise', p);
    eq('a Branch 2 printer at warn: everyone, and not the branch', mailsTo(), [EVERYONE]);
    reset();
    await dispatchEvent('escalate', { ...p, severity: 'crit', escalated_ts: NOW });
    eq('its escalate to crit: everyone and the branch', mailsTo(), [['boss@example.net', 'branch2-it@example.net', 'noc@example.net']]);
    reset();
    routes = [route(1, 'Server team', 'application', 'Servers', ['servers@example.net'], null, 'instead', 'crit')];
    await dispatchEvent('clear', alert('7', 'srv1', { state: 'cleared', cleared_ts: NOW, escalated_ts: ago(5) }));
    eq('"instead, crit only", raised at warn and escalated: the CLEAR tells everyone (who heard the raise) and the team (who heard the crit)',
        mailsTo(), [['boss@example.net', 'noc@example.net', 'servers@example.net']]);
    routes = THREE;
}

console.log('\nwith no route, nothing differs from before:');
{
    reset();
    routes = [];
    await dispatchEvent('raise', alert('8', 'srv1'));
    eq('everyone, on everyone\'s topic - and the alert\'s groups are not even asked for',
        [mailsTo(), topics(), groupReads], [[EVERYONE], ['rscanvas'], 0]);
    routes = [{ ...THREE[0]!, enabled: false }];
    reset();
    await dispatchEvent('raise', alert('9', 'srv1'));
    eq('a route turned off is no route', [mailsTo(), groupReads], [[EVERYONE], 0]);
    routes = THREE;
}

console.log('\na refused read is never a team told nothing:');
{
    reset();
    groupsRefused = true;
    await dispatchEvent('raise', alert('10', 'srv1'));
    eq('the alert\'s groups unreadable: everyone is told', mailsTo(), [EVERYONE]);
    groupsRefused = false;
}

console.log('\na mistyped topic retries alone:');
{
    reset();
    ntfy.failTopics.add('netops');
    const sw = alert('11', 'sw-b2');
    eq('the send does not settle', await dispatchEvent('raise', sw), false);
    eq('email arrived; the route\'s topic failed, under its own name', [mailsTo().length, channels().sort()], [1, ['email:ok', 'ntfy:Network team:FAILED']]);
    eq('the failure does not log the topic\'s name', logged.some((l) => /netops/.test(l.detail)), false);
    reset();
    delivered = ['email'];
    eq('the retry does not settle either', await dispatchEvent('raise', sw, { retry: true }), false);
    eq('...and re-sends ONLY the topic: no second email', [smtp.mails.length, channels()], [0, ['ntfy:Network team:FAILED']]);
    reset();
    delivered = ['email'];
    ntfy.failTopics.clear();
    eq('the topic fixed, the retry settles', await dispatchEvent('raise', sw, { retry: true }), true);
    eq('...with one post and still no second email', [topics(), smtp.mails.length], [['netops'], 0]);
}

console.log('\na relay that takes some addresses and not others:');
{
    reset();
    smtp.refuse.add('branch2-it@example.net');
    eq('the attempt is delivered', await dispatchEvent('raise', alert('12', 'sw-b2')), true);
    eq('...to the address it took', mailsTo(), [['netops@example.net']]);
    eq('...and the one it refused is named in the log, where Health reads it',
        /refused 1 of 2: branch2-it@example\.net/.test(logged.find((l) => l.channel === 'email')?.detail ?? ''), true);
    smtp.refuse.clear();
}

console.log('\na burst over the budget - digests reach the people their own messages would have:');
{
    reset();
    const budget = new NotifyBudget(1, 0.0001, 60_000);
    queues = { raise: [alert('20', 'srv1'), alert('21', 'sw-b2'), alert('22', 'srv2'), alert('23', null)], escalate: [], clear: [] };
    const first = await retryPass(NOW, budget);
    eq('one message goes on each channel; the rest are held, not failed', [first.sent, mailsTo()], [1, [['servers@example.net']]]);
    eq('held per channel', budget.heldCounts(), { email: 3 });
    const at = NOW.getTime() + 61_000;
    eq('three alerts held on email, for three sets of people: three digests', await flushDigests(budget, at), 3);
    const digests = smtp.mails.slice(1).map((m) => [[...m.rcpt].sort().join(','), (m.body.match(/^\d{4}-\d\d-\d\dT/gm) ?? []).length]);
    eq('each digest goes to its own people and lists only their alerts', digests.sort(), [
        ['boss@example.net,noc@example.net', 1],
        ['branch2-it@example.net,netops@example.net', 1],
        ['servers@example.net', 1],
    ]);
    eq('the digests are logged as each alert\'s email, delivered', logged.filter((l) => /digest/.test(l.detail)).map((l) => `${l.alert}:${l.channel}:${l.ok}`).sort(),
        ['21:email:true', '22:email:true', '23:email:true']);
    eq('nothing is held any more', budget.heldCounts(), {});
    queues = { raise: [], escalate: [], clear: [] };
}
{
    // Two held alerts for the SAME people are one digest.
    reset();
    const budget = new NotifyBudget(1, 0.0001, 60_000);
    queues = { raise: [alert('30', 'srv1'), alert('31', 'srv2'), alert('32', 'srv1', { alert_key: 'if:X:down', kind: 'if-down', label: 'srv1 eth0 link' })], escalate: [], clear: [] };
    await retryPass(NOW, budget);
    eq('two more alerts for the Server team, held together: ONE digest, to the team', [await flushDigests(budget, NOW.getTime() + 61_000), mailsTo().slice(1)],
        [1, [['servers@example.net']]]);
    queues = { raise: [], escalate: [], clear: [] };
}

console.log('\na test message:');
{
    reset();
    const r = await sendTest({ emails: ['servers@example.net'], topic: 'netops' }, 'the route Server team');
    eq('it goes to that destination alone, on both of its channels', [r.map((x) => `${x.channel}:${x.ok}`), mailsTo(), topics()],
        [['ntfy:true', 'email:true'], [['servers@example.net']], ['netops']]);
    eq('it says what it is and which destination, and that nothing is wrong',
        [smtp.mails[0]?.subject, /Nothing is wrong/.test(smtp.mails[0]?.body ?? ''), ntfy.posts[0]?.title], ['[RSCanvas] test: the route Server team', true, '[RSCanvas] test: the route Server team']);
    eq('it is logged against no alert', logged.length, 0);
}

console.log('\nan ntfy server that answers with a redirect (2026-11-28):');
{
    // Followed, a 302 turns the POST into a GET of wherever it points, and
    // that page's 200 was recorded as the message delivered.
    reset();
    ntfy.redirectTopics.add('moved');
    ntfy.landed.length = 0;
    const r = await sendTest({ topic: 'moved' }, 'a topic that has moved');
    eq('the send is a failure, and says the server would not take it', [r.length, r[0]?.channel, r[0]?.ok], [1, 'ntfy', false]);
    eq('nothing was posted, and the page the redirect points at was never fetched', [topics(), ntfy.landed], [[], []]);
    const fine = await sendTest({ topic: 'netops' }, 'a topic that has not');
    eq('a topic that answers for itself is delivered as before', [fine[0]?.ok, topics()], [true, ['netops']]);
    ntfy.redirectTopics.clear();
}

console.log('\n"who is told about" a device, for the page:');
{
    const routing = await loadRouting('jobs');
    const w = await whoIsTold('jobs', routing, { host: 'sw-b2', kind: 'device-down', alertKey: 'device:sw-b2' }, ['crit']);
    eq('its groups, the routes that take it, and exactly who',
        'refused' in w ? w : [w.groups.map((g) => `${g.scope}=${g.target}`), w.recipients.routes, w.recipients.emails, w.recipients.topics.map((t) => t.channel), w.recipients.everyone],
        [['application=Network', 'location=Branch 2'], ['Network team', 'Branch 2'], ['netops@example.net', 'branch2-it@example.net'], ['ntfy:Network team'], false]);
    groupsRefused = true;
    eq('a refused read says so rather than answering "everyone"', 'refused' in await whoIsTold('jobs', routing, { host: 'sw-b2', kind: 'device-down', alertKey: 'device:sw-b2' }, ['crit']), true);
    groupsRefused = false;
}

await smtp.close();
await ntfy.close();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
setTimeout(() => process.exit(process.exitCode ?? 1), 200).unref();
