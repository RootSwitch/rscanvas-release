// An alert's page, its decisions (2026-11-24): public/alert-page.js, imported
// as shipped (the dom.js argument - a copy cannot rot in the same direction
// as the original). What the server sends for the clear line is made by the
// real function (alerts/hysteresis.ts clearLine), so the words are held
// against what the machine would do and not against a hand-written object.
//
//   node tools/test-alert-page.ts

import { clearLine } from '../src/alerts/hysteresis.ts';
import type { Levels } from '../src/alerts/rules.ts';

const { clearWords, ruleTarget } = await import('../public/alert-page.js' as string) as {
    clearWords: (a: Record<string, unknown>, fmt: (v: number | null, unit?: string) => string) => string | null;
    ruleTarget: (a: Record<string, unknown> | null) => { device: string; form: string; code: string | null; kind: string; what: string } | null;
};

// An early exit without a verdict must read as FAILURE (the test-walk incident).
process.exitCode = 1;

let pass = 0;
let fail = 0;
const ok = (l: string): void => { pass++; console.log(`  ok   ${l}`); };
const bad = (l: string, d?: unknown): void => {
    fail++; console.log(`  FAIL ${l}`, d === undefined ? '' : JSON.stringify(d));
};
const eq = (l: string, got: unknown, want: unknown): void => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) ok(l); else bad(l, `got ${g}, wanted ${w}`);
};

// The page's own way of writing a reading (app.js fmtValue), as it is.
const fmt = (v: number | null, unit?: string): string => {
    if (v === null || v === undefined) return '';
    const n = Math.abs(v) >= 100 ? Math.round(v).toLocaleString('en-US') : v;
    return `${n}${unit || ''}`;
};

/** An alert as its page receives it, with the server's clear line made by the real function. */
function alert(kind: string, stored: number, levels: Levels, value: number | null, over: Record<string, unknown> = {}): Record<string, unknown> {
    const state = (over.state as string | undefined) ?? 'active';
    return {
        kind, state, threshold: stored, value, unit: '%', host: 'app-7', code: 'APP7X',
        ...(state === 'active' || state === 'clearing' ? { clear: clearLine(kind, stored, levels, value) } : {}),
        ...over,
    };
}

console.log('where an open alert clears, in words:');
eq('the operator\'s disk, held under its level',
    clearWords(alert('disk', 90, { warn: 90, crit: 95 }, 89.5), fmt),
    'under 87% - 3% under its level, so a reading that sits at the level does not clear and raise again.'
    + ' Held now: 89.5% is back under its level and not yet under 87%, so it counts neither as a breach nor toward the clear.');
eq('the same alert while it is still over its level: the line, and nothing held',
    clearWords(alert('disk', 90, { warn: 90, crit: 95 }, 92.1), fmt),
    'under 87% - 3% under its level, so a reading that sits at the level does not clear and raise again.');
eq('and once past the line, counting toward its clear: the line, and nothing held',
    clearWords(alert('disk', 90, { warn: 90, crit: 95 }, 86.4, { state: 'clearing' }), fmt),
    'under 87% - 3% under its level, so a reading that sits at the level does not clear and raise again.');
eq('a temperature, in its own unit', clearWords(alert('temp', 45, { warn: 45, crit: 55 }, 44.5, { unit: 'C' }), fmt),
    'under 43C - 2C under its level, so a reading that sits at the level does not clear and raise again.'
    + ' Held now: 44.5C is back under its level and not yet under 43C, so it counts neither as a breach nor toward the clear.');
eq('a critical incident clears under the warn level, and says which line that is',
    clearWords(alert('disk', 95, { warn: 90, crit: 95 }, 93), fmt),
    'under 90% - the level a normal reading is judged by now.');
eq('a kind with no band has nothing to add to its level', clearWords(alert('if-errors', 1, { warn: 1, crit: 10 }, 0.4, { unit: '/s' }), fmt), null);
eq('a warn with no band, a level changed since it fired: the line that applies now',
    clearWords(alert('if-errors', 1, { warn: 5, crit: 10 }, 2, { unit: '/s' }), fmt),
    'under 5/s - the level a normal reading is judged by now.');
eq('a share of the level', clearWords(alert('log-rate', 1000, { warn: 1000, crit: 1500 }, 900, { unit: ' lines' }), fmt),
    'under 800 lines - 80% of its level, for the same reason.'
    + ' Held now: 900 lines is back under its level and not yet under 800 lines, so it counts neither as a breach nor toward the clear.');
eq('low is bad: over, not under', clearWords(alert('battery', 50, { warn: 50, crit: 20 }, 52), fmt),
    'over 55% - 5% over its level, so a reading that sits at the level does not clear and raise again.'
    + ' Held now: 52% is back over its level and not yet over 55%, so it counts neither as a breach nor toward the clear.');
eq('a count at a level of one clears at none',
    clearWords(alert('if-flap', 1, { warn: 1, crit: 2 }, 1, { unit: ' in the last hour' }), fmt),
    'when it reads 0 in the last hour - a count clears at none, however low its level.');
eq('a count at a level of three, held at two',
    clearWords(alert('if-flap', 3, { warn: 3, crit: 6 }, 2, { unit: ' in the last hour' }), fmt),
    'under 2 in the last hour - 1 in the last hour under its level, so a reading that sits at the level does not clear and raise again.'
    + ' Held now: 2 in the last hour is back under its level and not yet under 2 in the last hour, so it counts neither as a breach nor toward the clear.');
eq('a large line is written as the page writes large readings',
    clearWords(alert('fan', 5000, { warn: 5000, crit: 6000 }, 4900, { unit: ' rpm' }), fmt)?.slice(0, 44),
    'under 4,800 rpm - 200 rpm under its level, s');

console.log('\nwhen it is not said:');
eq('a cleared alert', clearWords(alert('disk', 90, { warn: 90, crit: 95 }, 80, { state: 'cleared', clear: clearLine('disk', 90, { warn: 90, crit: 95 }, 80) }), fmt), null);
eq('a pending one', clearWords(alert('disk', 90, { warn: 90, crit: 95 }, 91, { state: 'pending', clear: clearLine('disk', 90, { warn: 90, crit: 95 }, 91) }), fmt), null);
eq('an alert the server sent no line for (a yes/no rule, a muted one)', clearWords({ kind: 'if-down', state: 'active', threshold: null, value: null, unit: '' }, fmt), null);
eq('a reading the page does not have: the line, without a held sentence',
    clearWords({ ...alert('disk', 90, { warn: 90, crit: 95 }, 89.5), value: null }, fmt),
    'under 87% - 3% under its level, so a reading that sits at the level does not clear and raise again.');
eq('nothing at all', [clearWords({}, fmt), clearWords({ state: 'active' }, fmt)], [null, null]);

console.log('\nwhich form an alert\'s rule is set on:');
const t = (kind: string, over: Record<string, unknown> = {}) => {
    const r = ruleTarget({ kind, host: 'app-7', code: 'APP7X', ...over });
    return r === null ? null : [r.form, r.kind, r.code, r.what];
};
eq('a disk, a processor, a temperature, a fan: the sensor\'s card',
    ['disk', 'cpu', 'temp', 'fan', 'mem', 'util', 'battery', 'state'].map((k) => t(k)?.[0]), Array(8).fill('sensor'));
eq('and the sensor rules that are yes or no', ['temp-change', 'no-reading', 'fan-stopped'].map((k) => t(k)?.[0]), ['sensor', 'sensor', 'sensor']);
eq('a port\'s alerts: its row, on the alert\'s own rule',
    ['if-down', 'if-errors', 'if-discards', 'if-util', 'if-flap', 'if-speed'].map((k) => t(k)),
    ['if-down', 'if-errors', 'if-discards', 'if-util', 'if-flap', 'if-speed'].map((k) => ['port', k, 'APP7X', "this interface's alert settings"]));
eq('a check\'s alerts: its alerts form',
    ['svc-down', 'svc-content', 'svc-ms', 'svc-cert', 'path-down', 'path-loss', 'path-jitter', 'path-mos', 'path-tput'].map((k) => t(k)?.[0]),
    Array(9).fill('check'));
eq('the log rate is the device\'s: no code needed', [t('log-rate', { code: null }), t('log-rate')],
    [['lograte', 'log-rate', null, "this device's log rate level"], ['lograte', 'log-rate', null, "this device's log rate level"]]);
eq('a device down, an event, a restart, a change, ping loss: no form of their own',
    ['device-down', 'event', 'reboot', 'device-change', 'ping-loss'].map((k) => t(k)), [null, null, null, null, null]);
eq('an alert with no device, or no code: nothing to open',
    [t('disk', { host: null }), t('disk', { host: '' }), t('disk', { code: null }), t('group-down', { code: null }), ruleTarget(null)],
    [null, null, null, null, null]);
eq('the device named is the alert\'s', ruleTarget({ kind: 'if-flap', host: 'edge-2', code: 'E2P16' })?.device, 'edge-2');
eq('the words on the button', [t('disk')?.[3], t('svc-ms')?.[3]], ["this sensor's alert settings", "this check's alert settings"]);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
