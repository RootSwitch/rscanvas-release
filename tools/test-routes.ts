// Who is told (src/alerts/routes.ts), offline.
//
//   node tools/test-routes.ts
//
// SLICE-NOTIFY-ROUTING-PLAN.md, Testing: recipientsFor over the operator's
// three routes - as well as and instead, two matching routes, a severity
// floor, an escalate from warn to crit crossing a floor, the watchdog, a
// device with no location, a rule alert whose host is no device - the
// digest's grouping, and what is refused. WHICH groups an alert is in is the
// database's to answer (alert_groups, tools/test-scratch-db.ts); here they
// arrive as given.

import {
    recipientsFor, severitiesFor, routeMatches, recipientKey, emailProblem, parseEmailList, topicProblem,
    checkRoute, routeChannel, liveChannels, MAX_ADDRESSES, MAX_ADDRESS_LENGTH, NTFY_CHANNEL,
    type Route, type Everyone, type Group,
} from '../src/alerts/routes.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (l: string, got: unknown, want: unknown): void => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; console.log(`  ok   ${l}`); } else { fail++; console.log(`  FAIL ${l}\n       got  ${g}\n       want ${w}`); }
};

const route = (id: number, name: string, over: Partial<Route>): Route => ({
    id: String(id), name, scope: 'application', target: 'Servers', emails: [], ntfyTopic: null,
    mode: 'also', minSeverity: 'warn', enabled: true, ...over,
});
// The operator's three (the plan's table).
const servers = route(1, 'Server team', { scope: 'application', target: 'Servers', emails: ['servers@example.net'], mode: 'instead' });
const network = route(2, 'Network team', { scope: 'application', target: 'Network', emails: ['netops@example.net'], ntfyTopic: 'netops', mode: 'instead' });
const branch2 = route(3, 'Branch 2', { scope: 'location', target: 'Branch 2', emails: ['branch2-it@example.net'], mode: 'also', minSeverity: 'crit' });
const ROUTES = [servers, network, branch2];
const EVERYONE: Everyone = { emails: ['noc@example.net', 'boss@example.net'], ntfyTopic: 'rscanvas' };
const g = (...pairs: Array<[string, string]>): Group[] => pairs.map(([scope, target]) => ({ scope, target }));
const who = (sev: Array<'warn' | 'crit'>, groups: Group[], routes = ROUTES, everyone = EVERYONE) => {
    const r = recipientsFor(sev, groups, routes, everyone);
    return { emails: r.emails, topics: r.topics.map((t) => `${t.channel}=${t.topic}`), routes: r.routes, everyone: r.everyone };
};

console.log('who is told (SLICE-NOTIFY-ROUTING-PLAN.md)\n');

console.log('with no route, everyone - exactly as before:');
eq('no routes at all: everyone\'s list and topic, whatever the alert\'s groups',
    who(['crit'], g(['location', 'HQ'], ['application', 'Servers']), []),
    { emails: ['noc@example.net', 'boss@example.net'], topics: ['ntfy=rscanvas'], routes: [], everyone: true });

console.log('\nthe operator\'s three routes:');
eq('a server going down tells the Server team alone - "instead of everyone"',
    who(['crit'], g(['location', 'HQ'], ['application', 'Servers'])),
    { emails: ['servers@example.net'], topics: [], routes: ['Server team'], everyone: false });
eq('a switch at Branch 2 down (crit) tells netops and the branch: two matching routes are both told, and not everyone',
    who(['crit'], g(['location', 'Branch 2'], ['application', 'Network'])),
    { emails: ['netops@example.net', 'branch2-it@example.net'], topics: ['ntfy:Network team=netops'], routes: ['Network team', 'Branch 2'], everyone: false });
eq('the same switch at warn: the branch hears crit only, so netops alone',
    who(['warn'], g(['location', 'Branch 2'], ['application', 'Network'])),
    { emails: ['netops@example.net'], topics: ['ntfy:Network team=netops'], routes: ['Network team'], everyone: false });
eq('a printer at Branch 2 (no team\'s application) at crit: the branch AS WELL AS everyone',
    who(['crit'], g(['location', 'Branch 2'], ['application', 'Printers'])),
    { emails: ['noc@example.net', 'boss@example.net', 'branch2-it@example.net'], topics: ['ntfy=rscanvas'], routes: ['Branch 2'], everyone: true });
eq('...and at warn, under the branch\'s floor: everyone alone - a floor takes nothing away',
    who(['warn'], g(['location', 'Branch 2'], ['application', 'Printers'])),
    { emails: ['noc@example.net', 'boss@example.net'], topics: ['ntfy=rscanvas'], routes: [], everyone: true });

console.log('\nan alert in no group is everyone\'s, whatever "instead" says:');
eq('the collector watchdog (no host, no group)', who(['crit'], []),
    { emails: ['noc@example.net', 'boss@example.net'], topics: ['ntfy=rscanvas'], routes: [], everyone: true });
eq('a device with no location and no application', who(['warn'], g()).everyone, true);
eq('a log rule\'s alert from a sender that is no device, its rule unscoped', who(['crit'], []).routes, []);
eq('a group nobody routes', who(['crit'], g(['location', 'Attic'])).everyone, true);
eq('even with EVERY route "instead": no group, no match',
    who(['crit'], [], ROUTES.map((r) => ({ ...r, mode: 'instead' as const }))).everyone, true);

console.log('\nthe groups a route can name:');
{
    const out = route(4, 'Carrier desk', { scope: 'outside', target: 'services', emails: ['carrier@example.net'], mode: 'also' });
    eq('the outside-services alert is routable like a group',
        who(['crit'], g(['outside', 'services']), [out]).emails, ['noc@example.net', 'boss@example.net', 'carrier@example.net']);
    eq('a location route does not take an application of the same name', routeMatches(branch2, g(['application', 'Branch 2']), 'crit'), false);
    eq('names match whole and by case: "branch 2" is another place', routeMatches(branch2, g(['location', 'branch 2']), 'crit'), false);
    eq('a room\'s change-from-normal alert at Branch 2 (its location\'s) is the branch\'s at crit', routeMatches(branch2, g(['location', 'Branch 2']), 'crit'), true);
    eq('a disabled route matches nothing', who(['crit'], g(['application', 'Servers']), [{ ...servers, enabled: false }]).everyone, true);
}

console.log('\nan incident that escalates across a floor:');
{
    // A Branch 2 printer: warn, then crit, then clear. The branch hears crit only.
    const groups = g(['location', 'Branch 2'], ['application', 'Printers']);
    eq('the raise, at warn: everyone', who(severitiesFor('raise', 'warn', false), groups).emails, ['noc@example.net', 'boss@example.net']);
    eq('the escalate, at crit: everyone and the branch',
        who(severitiesFor('escalate', 'crit', true), groups).emails, ['noc@example.net', 'boss@example.net', 'branch2-it@example.net']);
    eq('the clear: both again', who(severitiesFor('clear', 'crit', true), groups).emails, ['noc@example.net', 'boss@example.net', 'branch2-it@example.net']);
    // The hard one: "instead, crit only". The raise went to everyone; the escalate to the team alone.
    const critOnly = [{ ...servers, minSeverity: 'crit' as const }];
    const sg = g(['application', 'Servers']);
    eq('instead + crit only, the raise at warn: everyone (the route does not take it)',
        who(severitiesFor('raise', 'warn', false), sg, critOnly), { emails: ['noc@example.net', 'boss@example.net'], topics: ['ntfy=rscanvas'], routes: [], everyone: true });
    eq('...the escalate at crit: the team alone',
        who(severitiesFor('escalate', 'crit', true), sg, critOnly), { emails: ['servers@example.net'], topics: [], routes: ['Server team'], everyone: false });
    eq('...and the CLEAR is told to both: nobody hears of an incident\'s start and not its end',
        who(severitiesFor('clear', 'crit', true), sg, critOnly),
        { emails: ['noc@example.net', 'boss@example.net', 'servers@example.net'], topics: ['ntfy=rscanvas'], routes: ['Server team'], everyone: true });
    eq('an alert BORN crit never told everyone: its clear is the team\'s alone',
        who(severitiesFor('clear', 'crit', false), sg, critOnly).emails, ['servers@example.net']);
    eq('a renotify is told at the severity it stands at', severitiesFor('renotify', 'crit', true), ['crit']);
    eq('a clear that never escalated is told at its own level', severitiesFor('clear', 'warn', false), ['warn']);
}

console.log('\none email to everyone concerned, each address once:');
{
    const both = [
        route(1, 'A', { scope: 'location', target: 'HQ', emails: ['Pat@Example.net', 'sam@example.net'] }),
        route(2, 'B', { scope: 'application', target: 'Servers', emails: ['pat@example.net', ' lee@example.net '] }),
    ];
    eq('a person on two matching lists and on everyone\'s gets one message; the first spelling met is kept',
        who(['warn'], g(['location', 'HQ'], ['application', 'Servers']), both, { emails: ['PAT@example.net'], ntfyTopic: null }).emails,
        ['PAT@example.net', 'sam@example.net', 'lee@example.net']);
    eq('routes are told in the order they were made, whatever order they are read in',
        who(['warn'], g(['location', 'HQ'], ['application', 'Servers']), [both[1]!, both[0]!], { emails: [], ntfyTopic: null }).routes, ['A', 'B']);
    eq('everyone with no list, and a route with one: the route alone - an empty list sends nothing, it does not fail',
        who(['warn'], g(['location', 'HQ']), [both[0]!], { emails: [], ntfyTopic: null }),
        { emails: ['Pat@Example.net', 'sam@example.net'], topics: [], routes: ['A'], everyone: true });
}

console.log('\nntfy, one send per topic:');
{
    const topical = [
        route(1, 'Net', { scope: 'application', target: 'Network', ntfyTopic: 'netops' }),
        route(2, 'Net night', { scope: 'application', target: 'Network', ntfyTopic: 'netops' }),
        route(3, 'Same as all', { scope: 'application', target: 'Network', ntfyTopic: 'rscanvas' }),
    ];
    eq('each topic once, logged under its own channel: everyone\'s, then the first route that names a topic',
        who(['warn'], g(['application', 'Network']), topical).topics, ['ntfy=rscanvas', 'ntfy:Net=netops']);
    eq('everyone\'s channel is the one today\'s log already uses', [NTFY_CHANNEL, routeChannel('Net')], ['ntfy', 'ntfy:Net']);
    eq('an "instead" route with a topic and no email: its topic alone, no email at all',
        who(['warn'], g(['application', 'Network']), [{ ...topical[0]!, mode: 'instead' }]),
        { emails: [], topics: ['ntfy:Net=netops'], routes: ['Net'], everyone: false });
}

console.log('\nthe digest groups by who would have been told:');
eq('the same people in another order and another case are one set',
    recipientKey(['b@x.net', 'A@x.net']) === recipientKey([' a@x.net', 'B@X.NET', 'a@x.net']), true);
eq('one more address is another set', recipientKey(['a@x.net']) === recipientKey(['a@x.net', 'b@x.net']), false);
eq('nobody is the empty key', recipientKey([]), '');

console.log('\nwhat is refused:');
eq('a plain address is fine', emailProblem('netops@example.net'), null);
eq('...with a plus, dots and a subdomain too', emailProblem('net.ops+rscanvas@mail.example.co.uk'), null);
eq('no @', emailProblem('netops') !== null, true);
eq('two @', emailProblem('a@b@c') !== null, true);
eq('nothing before or after it', [emailProblem('@example.net') !== null, emailProblem('a@') !== null], [true, true]);
eq('a space, a comma, a bracket, a quote', ['a b@x.net', 'a,b@x.net', '<a@x.net>', '"a"@x.net'].map((a) => emailProblem(a) !== null), [true, true, true, true]);
eq('a header smuggled in by a new line', emailProblem('a@x.net\nBcc: thief@x.net') !== null, true);
eq(`longer than ${MAX_ADDRESS_LENGTH} characters`, [emailProblem(`${'a'.repeat(MAX_ADDRESS_LENGTH - 6)}@x.net`), emailProblem(`${'a'.repeat(MAX_ADDRESS_LENGTH - 5)}@x.net`) !== null], [null, true]);
{
    const l = parseEmailList('netops@example.net, noc@example.net;\n boss@example.net  NOC@example.net');
    eq('a typed list: commas, semicolons, spaces and new lines between; each address once', l, { emails: ['netops@example.net', 'noc@example.net', 'boss@example.net'], problems: [] });
    eq('one bad address names itself and refuses the list', parseEmailList('ok@x.net, nope').problems, ['"nope" needs exactly one @ with a name before it and a domain after']);
    const many = Array.from({ length: MAX_ADDRESSES + 1 }, (_, i) => `p${i}@x.net`);
    eq(`${MAX_ADDRESSES} addresses is a list; one more is refused`, [parseEmailList(many.slice(0, MAX_ADDRESSES)).problems, parseEmailList(many).problems.length], [[], 1]);
    eq('nothing typed is an empty list, not a problem', parseEmailList('  '), { emails: [], problems: [] });
}
eq('a topic is letters, digits, - and _', [topicProblem('net-ops_2'), topicProblem('net ops') !== null, topicProblem('a/b') !== null, topicProblem('x'.repeat(65)) !== null], [null, true, true, true]);
{
    const good = checkRoute({ name: ' Branch 2 ', scope: 'location', target: ' Branch 2 ', emails: 'branch2-it@example.net', ntfyTopic: '', mode: 'also', minSeverity: 'crit' });
    eq('a route as typed becomes the row to store, trimmed', good, {
        ok: true,
        route: { name: 'Branch 2', scope: 'location', target: 'Branch 2', emails: ['branch2-it@example.net'], ntfyTopic: null, mode: 'also', minSeverity: 'crit' },
    });
    const bad = (i: Partial<Parameters<typeof checkRoute>[0]>): string[] => {
        const r = checkRoute({ name: 'R', scope: 'location', target: 'HQ', emails: 'a@x.net', ntfyTopic: null, mode: 'also', minSeverity: 'warn', ...i });
        return r.ok ? [] : r.problems;
    };
    eq('with neither an address nor a topic it tells nobody', bad({ emails: '' }), ['a route tells somebody: an email address, an ntfy topic, or both']);
    eq('a topic alone is a destination', bad({ emails: '', ntfyTopic: 'netops' }), []);
    eq('no name, no group', [bad({ name: ' ' }).length, bad({ target: ' ' }).length], [1, 1]);
    eq('a device is not a group a route can name', bad({ scope: 'device' }), ['a route names a location, an application, or outside services']);
    eq('outside services needs no target typed, and stores "services"',
        (checkRoute({ name: 'Out', scope: 'outside', target: '', emails: 'a@x.net', ntfyTopic: null, mode: null, minSeverity: null }) as { route: { target: string; mode: string; minSeverity: string } }).route,
        { name: 'Out', scope: 'outside', target: 'services', emails: ['a@x.net'], ntfyTopic: null, mode: 'also', minSeverity: 'warn' });
    eq('a mode or a floor that is neither choice is refused, not defaulted', [bad({ mode: 'sometimes' }).length, bad({ minSeverity: 'info' }).length], [1, 1]);
    eq('every problem is said at once', bad({ name: '', emails: 'nope', ntfyTopic: 'a b' }).length, 3);
}

// --- the channels that exist now ------------------------------------------------
//
// Health reads a channel's run of failures from a week of record kept under
// the channel's name. A route's topic is a channel named for the route, so a
// route that is renamed, turned off, left with no topic or deleted takes its
// channel with it - or Health stays red for a week about a route that is
// gone (the lab drill, 2026-11-11).
console.log('\nliveChannels - whose failures Health may still speak of:');
{
    const all = ['syslog', 'ntfy', 'email'];
    const net = route(1, 'Network team', { ntfyTopic: 'netops' });
    const srv = route(2, 'Server team', { emails: ['servers@example.net'] });
    const names = (s: Set<string>): string[] => [...s].sort();
    eq('everything on: the three, and one for the route with a topic',
        names(liveChannels(all, { emails: ['noc@example.net'], ntfyTopic: 'all' }, [net, srv])),
        ['email', 'ntfy', 'ntfy:Network team', 'syslog']);
    eq('a route with no topic has no channel of its own - its mail is the email channel',
        names(liveChannels(all, { emails: [], ntfyTopic: 'all' }, [srv])), ['email', 'ntfy', 'syslog']);
    eq('everyone with no topic: "ntfy" is nobody\'s, though a route still posts',
        names(liveChannels(all, { emails: [], ntfyTopic: null }, [net])), ['email', 'ntfy:Network team', 'syslog']);
    eq('a route turned off takes its channel with it',
        names(liveChannels(all, { emails: [], ntfyTopic: 'all' }, [{ ...net, enabled: false }])), ['email', 'ntfy', 'syslog']);
    eq('a route renamed is a new channel; the old name is gone',
        names(liveChannels(all, { emails: [], ntfyTopic: null }, [{ ...net, name: 'Net ops' }])), ['email', 'ntfy:Net ops', 'syslog']);
    eq('a route deleted leaves nothing', names(liveChannels(all, { emails: [], ntfyTopic: null }, [])), ['email', 'syslog']);
    eq('ntfy off (no server): no topic is a channel, whatever the page holds',
        names(liveChannels(['syslog', 'email'], { emails: [], ntfyTopic: 'all' }, [net])), ['email', 'syslog']);
    eq('a channel turned off on purpose is not judged on what it failed at before',
        names(liveChannels(['syslog'], { emails: ['noc@example.net'], ntfyTopic: null }, [])), ['syslog']);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
