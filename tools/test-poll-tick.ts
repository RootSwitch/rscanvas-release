// How often the scheduler looks for due devices (src/config.ts, pollTickMs):
// half a second by default since 2026-11-26 (a quarter second for one
// afternoon, until what it cost was measured), a set value kept, and the
// collector's one dispatch timer taking the setting and nothing else. The
// samples' own write stays once a second - it is a second timer, and putting
// it on this setting would commit four times as often.
//
//   node tools/test-poll-tick.ts

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

// House rule since test-walk: fail unless the run reaches its verdict.
process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

const ROOT = path.join(import.meta.dirname, '..');
const text = (...parts: string[]): string => readFileSync(path.join(ROOT, ...parts), 'utf8');
/** A source file without its whole-line comments. */
const codeOf = (src: string): string => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// The setting, read as the service reads it: a child with the environment
// set, importing the configuration module.
console.log('the setting:');
const PROBE = `
    try {
        const { CONFIG } = await import('./src/config.ts');
        console.log(JSON.stringify({ ok: true, tick: CONFIG.pollTickMs }));
    } catch (err) {
        console.log(JSON.stringify({ ok: false, said: String(err.message) }));
    }`;
function read(value: string | undefined): { ok: boolean; tick?: number; said?: string } {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.POLL_TICK_MS;
    if (value !== undefined) env.POLL_TICK_MS = value;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], { env, encoding: 'utf8', cwd: ROOT });
    const line = r.stdout.trim().split('\n').pop() ?? '';
    try {
        return JSON.parse(line) as { ok: boolean; tick?: number; said?: string };
    } catch {
        throw new Error(`the probe gave no verdict:\n${r.stdout}\n${r.stderr}`);
    }
}
eq('not set: half a second', read(undefined), { ok: true, tick: 500 });
eq('set to nothing: the same', read(''), { ok: true, tick: 500 });
eq('1000, the way back: kept', read('1000'), { ok: true, tick: 1000 });
eq('250, the tighter one: kept', read('250'), { ok: true, tick: 250 });
eq('100: kept', read('100'), { ok: true, tick: 100 });
eq('no number: the service does not start, and says which setting', read('fast'),
    { ok: false, said: 'POLL_TICK_MS must be a number, got "fast"' });

console.log('\nwhere the default is written:');
const config = codeOf(text('src', 'config.ts'));
eq('one line of the configuration, and the figure on it', config.match(/^.*POLL_TICK_MS.*$/gm) ?? [],
    ['    pollTickMs: num(\'POLL_TICK_MS\', 500),']);

console.log('\nthe collector\'s timers:');
const collector = codeOf(text('src', 'workers', 'collector.ts'));
const timers = collector.match(/^.*\bset(?:Interval|Timeout)\(.*$/gm) ?? [];
eq('one timer calls the dispatcher, with the setting as its period and nothing done to it',
    timers.filter((l) => /\bdispatch\(/.test(l)),
    ['setInterval(() => { if (running) dispatch().catch(onAsyncError); }, CONFIG.pollTickMs).unref();']);
// A second timer, and not this setting: the samples are written once a
// second whatever the tick, and four writes a second would be four commits.
eq('the samples\' write is its own timer, once a second',
    timers.filter((l) => /\bflush\(/.test(l)),
    ['setInterval(() => { if (running) sampleWriter.flush().catch(onAsyncError); }, 1000).unref();']);
eq('the collector reads the setting twice: the timer, and its line at start',
    (collector.match(/CONFIG\.pollTickMs/g) ?? []).length, 2);
eq('its line at start says the tick in force', /floor \$\{CONFIG\.pollIntervalFloorS\}s, tick \$\{CONFIG\.pollTickMs\} ms, /.test(collector), true);

console.log('\nnothing else reads it:');
const readers: string[] = [];
const walk = (dir: string): void => {
    for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.(ts|js|mjs|cjs)$/.test(e.name) && /pollTickMs|POLL_TICK_MS/.test(codeOf(text(rel)))) readers.push(rel);
    }
};
walk('src');
eq('in src, the configuration and the collector', readers.sort(), ['src/config.ts', 'src/workers/collector.ts']);

console.log('\nwhat the documents say is what the code does:');
const row = (text('README.md').match(/^\| `POLL_TICK_MS` \|.*$/m) ?? [''])[0];
eq('the README\'s table has the setting, its default, the way back and the tighter one',
    [/in milliseconds: 500\./.test(row), /\b1000\b/.test(row), /\b250\b/.test(row)], [true, true, true]);
const unreleased = text('CHANGELOG.md').split(/^## 0\.1\.0-beta\.1\b/m)[0] ?? '';
eq('the changelog\'s upgrade notes name it with its default', /`POLL_TICK_MS` \(500\)/.test(unreleased), true);
const known = text('KNOWN-ISSUES.md');
eq('the known issues say the tick in force, not the second it was nor the quarter second of one afternoon',
    [/scheduler's tick, 500 ms by\s+default/.test(known), /default is still 1000/.test(known), /scheduler's tick, 250 ms by\s+default/.test(known)],
    [true, false, false]);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
