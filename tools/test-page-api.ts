// The page's one request helper always answers (public/app.js `api`,
// 2026-11-28). Offline, and on the SHIPPED text: the function is cut out of
// app.js as it stands and run against a stand-in fetch, so what is tested is
// what a browser gets, not a copy.
//
// What it is for: fetch throws when the server cannot be reached, and
// res.json() throws when the reply is not JSON. Neither was caught, and at
// the first request of a page load that left a blank page.
//
//   node tools/test-page-api.ts

import fs from 'node:fs';

process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

const page = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const start = page.indexOf('async function api(path, opts) {');
const end = page.indexOf('\n}\n', start);
if (start === -1 || end === -1) throw new Error('could not find api() in public/app.js');
const source = page.slice(start, end + 2);

type Reply = { status: number; json: () => Promise<unknown> };
type Api = (path: string, opts?: unknown) => Promise<Record<string, unknown>>;
const withFetch = (fetch: (path: string, opts: unknown) => Promise<Reply>): Api =>
    new Function('fetch', `${source}\nreturn api;`)(fetch) as Api;

const reply = (status: number, body: unknown): Reply => ({ status, json: async () => body });
const notJson = (status: number): Reply => ({ status, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } });

console.log('1. the server answers');
{
    let sent: unknown = null;
    const api = withFetch(async (_p, opts) => { sent = opts; return reply(200, { ok: true, devices: [1, 2] }); });
    eq('a reply comes back with its status beside its fields', await api('/api/devices'), { status: 200, ok: true, devices: [1, 2] });
    await api('/api/x', { method: 'POST', body: '{}' });
    eq('the request carries the session cookie and what the caller asked for', sent, { credentials: 'same-origin', method: 'POST', body: '{}' });
    eq('a refusal with its reason passes through as it was sent',
        await withFetch(async () => reply(400, { ok: false, detail: 'name is required' }))('/api/x'), { status: 400, ok: false, detail: 'name is required' });
}

console.log('2. the server does not answer, or answers with something else');
{
    const down = withFetch(async () => { throw new TypeError('Failed to fetch'); });
    let threw = false;
    let got: Record<string, unknown> = {};
    try { got = await down('/api/me'); } catch { threw = true; }
    eq('a request that cannot reach the server is an answer, not a throw', [threw, got], [false, { ok: false, status: 0, detail: 'cannot reach the server' }]);

    const proxy = withFetch(async () => notJson(502));
    threw = false;
    try { got = await proxy('/api/me'); } catch { threw = true; }
    eq('a proxy\'s error page is an answer too, with its status', [threw, got.ok, got.status, String(got.detail).includes('502')], [false, false, 502, true]);
    eq('a reply that parses and is not an object is not taken for one',
        [(await withFetch(async () => reply(200, null))('/x')).ok, (await withFetch(async () => reply(200, 7))('/x')).ok], [false, false]);
    eq('a 200 whose body is not JSON does not read as success', (await withFetch(async () => notJson(200))('/x')).ok, false);
}

console.log('3. signed out, or not allowed');
{
    eq('a 401 keeps its status, which is what every caller looks at',
        await withFetch(async () => reply(401, { ok: false, detail: 'not signed in' }))('/x'), { ok: false, status: 401, detail: 'not signed in' });
    eq('a 403 keeps the server\'s reason - it was thrown away',
        await withFetch(async () => reply(403, { ok: false, detail: 'your role cannot delete a device' }))('/x'),
        { ok: false, status: 403, detail: 'your role cannot delete a device' });
    eq('a 401 with no body is still a 401, with no reason invented', await withFetch(async () => notJson(401))('/x'), { ok: false, status: 401 });
    eq('a body cannot turn a 403 into a success', (await withFetch(async () => reply(403, { ok: true, status: 200 }))('/x')), { ok: false, status: 403 });
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
