// Whether a lane's commits wait for their flush (src/store/lanes.ts,
// commitWaits), and the options every connection opens with, held to the
// letter. The collector's commits do not wait - in the collector's worker,
// not in the web server's thread, and not when COLLECTOR_SYNC_COMMIT=1 - and
// nothing else about any lane's connection moved when the options were
// gathered into one function.
//
//   node tools/test-lane-commit.ts

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LANES, ALL_LANES, sessionOptions, type Lane } from '../src/store/lanes.ts';

// House rule since test-walk: fail unless the run reaches its verdict.
process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

console.log('which lanes wait:');
eq('the collector\'s commits do not wait for the flush', LANES.collector.commitWaits, false);
for (const lane of ['ingest', 'alerts', 'jobs', 'interactive', 'heavy', 'export', 'maintenance'] as const) {
    eq(`${lane}: waits`, LANES[lane].commitWaits, true);
}
eq('every lane is decided, none by omission', ALL_LANES.every((l) => typeof LANES[l].commitWaits === 'boolean'), true);
eq('and there are eight of them', ALL_LANES.length, 8);

// What each lane's connections were opened with before the options were
// gathered into sessionOptions - written out, not computed, so a lane's
// timeout or JIT choice cannot move with the commit switch unnoticed.
const BEFORE: Record<Lane, string> = {
    collector: '-c TimeZone=UTC -c statement_timeout=10000 -c jit=off',
    ingest: '-c TimeZone=UTC -c statement_timeout=10000 -c jit=off',
    alerts: '-c TimeZone=UTC -c statement_timeout=15000 -c jit=off',
    jobs: '-c TimeZone=UTC -c jit=off',
    interactive: '-c TimeZone=UTC -c statement_timeout=2000 -c jit=off',
    heavy: '-c TimeZone=UTC -c statement_timeout=30000',
    export: '-c TimeZone=UTC',
    maintenance: '-c TimeZone=UTC',
};
const OFF = ' -c synchronous_commit=off';

console.log('\nthe options, every lane in both threads at both settings:');
let withOff = 0;
for (const lane of ALL_LANES) {
    for (const mainThread of [true, false]) {
        for (const collectorSyncCommit of [false, true]) {
            const got = sessionOptions(lane, { mainThread, collectorSyncCommit, allowFixtureDrops: false });
            const expectOff = lane === 'collector' && !mainThread && !collectorSyncCommit;
            if (got.includes('synchronous_commit')) withOff++;
            eq(`${lane}, ${mainThread ? 'the web server\'s thread' : 'a worker'}, COLLECTOR_SYNC_COMMIT=${collectorSyncCommit ? 1 : 0}`
                + `${expectOff ? ': does not wait' : ''}`, got, BEFORE[lane] + (expectOff ? OFF : ''));
        }
    }
}
eq('one case of the thirty-two asks not to wait', withOff, 1);

console.log('\nthe fixture guard\'s option still travels, in its place, and changes nothing else:');
eq('the collector in a worker, with it', sessionOptions('collector', { mainThread: false, collectorSyncCommit: false, allowFixtureDrops: true }),
    '-c TimeZone=UTC -c rscanvas.allow_fixture_drops=1 -c statement_timeout=10000 -c jit=off -c synchronous_commit=off');
eq('the jobs lane, with it', sessionOptions('jobs', { mainThread: false, collectorSyncCommit: false, allowFixtureDrops: true }),
    '-c TimeZone=UTC -c rscanvas.allow_fixture_drops=1 -c jit=off');
eq('the export lane in the web server\'s thread, with it', sessionOptions('export', { mainThread: true, collectorSyncCommit: true, allowFixtureDrops: true }),
    '-c TimeZone=UTC -c rscanvas.allow_fixture_drops=1');

// The pool must ask that function and build no options of its own, or the
// table above describes a string nothing uses.
console.log('\nthe pool asks the table:');
const ROOT = path.join(import.meta.dirname, '..');
const pool = readFileSync(path.join(ROOT, 'src', 'store', 'pool.ts'), 'utf8');
const code = pool.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
eq('its connections\' options are sessionOptions(lane, ...)', /options: sessionOptions\(lane, \{/.test(code), true);
eq('it says which thread it is in', /mainThread: isMainThread,/.test(code), true);
eq('it passes the setting', /collectorSyncCommit: CONFIG\.collectorSyncCommit,/.test(code), true);
eq('it passes the fixture guard\'s', /allowFixtureDrops: process\.env\.ALLOW_FIXTURE_DROPS === '1',/.test(code), true);
// Anywhere in its code, in any string, glued on in any way: a planted
// `}) + ' -c synchronous_commit=off'` passed a first form of this that
// looked only for a string beginning with the option.
eq('and writes no -c option itself', code.match(/-c\s+[A-Za-z_][\w.]*\s*=/g) ?? [], []);
eq('nor names the setting itself', (code.match(/synchronous_commit/g) ?? []).length, 0);
eq('what it passes as options is that call and nothing after it',
    /options: sessionOptions\(lane, \{\n\s+mainThread: isMainThread,\n\s+collectorSyncCommit: CONFIG\.collectorSyncCommit,\n\s+allowFixtureDrops: process\.env\.ALLOW_FIXTURE_DROPS === '1',\n\s+\}\),\n/.test(code), true);
eq('one place gives options', (code.match(/\boptions:/g) ?? []).length, 1);
eq('one place opens a pool', (code.match(/new pg\.Pool\(/g) ?? []).length, 1);

// The setting, read as the service reads it: a child with the environment
// set, importing the configuration module. Anything but 0 or 1 must stop the
// service at start with the setting's name - a typo here must not quietly
// choose a durability.
console.log('\nthe setting:');
const PROBE = `
    try {
        const { CONFIG } = await import('./src/config.ts');
        console.log(JSON.stringify({ ok: true, wait: CONFIG.collectorSyncCommit }));
    } catch (err) {
        console.log(JSON.stringify({ ok: false, said: String(err.message) }));
    }`;
function read(value: string | undefined): { ok: boolean; wait?: boolean; said?: string } {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.COLLECTOR_SYNC_COMMIT;
    if (value !== undefined) env.COLLECTOR_SYNC_COMMIT = value;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], { env, encoding: 'utf8', cwd: ROOT });
    const line = r.stdout.trim().split('\n').pop() ?? '';
    try {
        return JSON.parse(line) as { ok: boolean; wait?: boolean; said?: string };
    } catch {
        throw new Error(`the probe gave no verdict:\n${r.stdout}\n${r.stderr}`);
    }
}
eq('not set: the collector does not wait', read(undefined), { ok: true, wait: false });
eq('set to nothing: the same', read(''), { ok: true, wait: false });
eq('0: does not wait', read('0'), { ok: true, wait: false });
eq('1: waits', read('1'), { ok: true, wait: true });
for (const wrong of ['2', '-1', '0.5', '10']) {
    eq(`${wrong}: the service does not start, and says which setting`, read(wrong),
        { ok: false, said: `COLLECTOR_SYNC_COMMIT must be 0 or 1, got ${JSON.stringify(wrong)}` });
}
for (const wrong of ['on', 'off', 'true', 'yes']) {
    eq(`${wrong}: the same`, read(wrong),
        { ok: false, said: `COLLECTOR_SYNC_COMMIT must be a number, got ${JSON.stringify(wrong)}` });
}

console.log('\nthe collector says which at start:');
const collector = readFileSync(path.join(ROOT, 'src', 'workers', 'collector.ts'), 'utf8');
eq('its ready line has words for both', [/commits \$\{CONFIG\.collectorSyncCommit \? 'wait for the drive \(COLLECTOR_SYNC_COMMIT=1\)' : 'do not wait for the drive'\}/.test(collector)], [true]);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
