// The no-reading alert (src/alerts/noreading.ts), offline.
//
//   node tools/test-noreading.ts
//
// The hold as polls and as minutes, who takes part at each tier, the
// device's state (muted, down, transient), a count that was not read, and
// the words a notification carries. Then two replays: the incident the rule
// exists for - a processor reading lost to an update, the device answering
// throughout - and production's own two weeks of stretches with no reading,
// every one of which ended by itself and none of which may raise.

import {
    noReadingConditions, noReadingState, noReadingKey, holdPolls, blankMinutes,
    NO_READING_KIND, NO_READING_MIN_POLLS,
} from '../src/alerts/noreading.ts';
import {
    buildOverrideIndex, resolveRuleInfo, BOOL_RULE_KINDS, NO_READING_DEFAULT,
    type Override, type RulesConfig, type ScanDevice, type ScanDoc, type ScanMetric,
} from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import { varsFor, render } from '../src/alerts/templates.ts';
import { insideClearBand } from '../src/alerts/hysteresis.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

console.log('the no-reading alert');

// --- the rule's place among the others -------------------------------------------------
console.log('\nthe rule ships on, warn, and is a yes/no rule:');
eq('the default', NO_READING_DEFAULT, { enabled: true, severity: 'warn' });
eq('DEFAULT_RULES carries it', DEFAULT_RULES.noReading, NO_READING_DEFAULT);
eq('a yes/no kind: an override takes no level', BOOL_RULE_KINDS.has(NO_READING_KIND), true);
eq('resolveRuleInfo knows it', resolveRuleInfo(buildOverrideIndex([]), DEFAULT_RULES, NO_READING_KIND, 'C1', 'dc'),
    { source: 'default', muted: false, levels: null });
eq('no clear band: a sensor reading again is recovered', insideClearBand(NO_READING_KIND, 0, 60), false);
eq('the key', noReadingKey('C1'), 'noreading:C1');

// --- the hold --------------------------------------------------------------------------
console.log('\nthe hold, in polls and back in minutes:');
eq('an hour at a poll every 30 s is 120 polls', holdPolls(60, 30), 120);
eq('an hour at a poll every 60 s is 60', holdPolls(60, 60), 60);
eq('an hour at a poll every 5 min is 12', holdPolls(60, 300), 12);
eq('an hour at a poll every 7 min rounds up: 9 polls, 63 min', [holdPolls(60, 420), blankMinutes(holdPolls(60, 420), 420)], [9, 63]);
eq(`never fewer than ${NO_READING_MIN_POLLS} polls: a poll every half hour holds 90 min`,
    [holdPolls(60, 1800), blankMinutes(holdPolls(60, 1800), 1800)], [NO_READING_MIN_POLLS, 90]);
eq('a hold of nothing is still three polls', holdPolls(0, 30), NO_READING_MIN_POLLS);
eq('119 polls at 30 s reads as 60 min, and is not yet the hold', [blankMinutes(119, 30), 119 >= holdPolls(60, 30)], [60, false]);

// --- conditions ------------------------------------------------------------------------
const dev = (name: string, over: Partial<ScanDevice> = {}): ScanDevice => ({ name, host: '10.0.0.1', status: 'up', ...over });
const sen = (code: string, host: string, name: string, blankPolls: number | null, pollS: number | null = 30,
    kind = 'cpu'): ScanMetric =>
    ({ code, host, kind, value: blankPolls === 0 ? 12 : null, unit: '%', display: name, blankPolls, pollS });
const doc = (devices: ScanDevice[], metrics: ScanMetric[]): ScanDoc => ({ devices, metrics });
const cfgWith = (overrides: Override[], extra: Partial<RulesConfig> = {}): RulesConfig => ({ ...DEFAULT_RULES, ...extra, overrides });
const run = (d: ScanDoc, overrides: Override[] = [], extra: Partial<RulesConfig> = {}, holdMin = 60) => {
    const cfg = cfgWith(overrides, extra);
    return noReadingConditions(d, cfg, holdMin, buildOverrideIndex(cfg.overrides));
};
const brief = (cs: ReturnType<typeof run>) => cs.map((c) => [c.key, c.severity, c.frozen, c.value, c.threshold]);

console.log('\na sensor against the hold:');
eq('reading: normal, 0 min', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', 0)]))),
    [['noreading:C1', null, false, 0, 60]]);
eq('one blank poll: normal, and it says how long', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', 1)]))),
    [['noreading:C1', null, false, 1, 60]]);
eq('119 blank polls: one short', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', 119)]))),
    [['noreading:C1', null, false, 60, 60]]);
eq('120: warn', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', 120)]))),
    [['noreading:C1', 'warn', false, 60, 60]]);
eq('a day of them: warn, and the reading is the day', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', 2880)]))),
    [['noreading:C1', 'warn', false, 1440, 60]]);
eq('a device polled every 5 min: 11 polls is not, 12 is',
    [brief(run(doc([dev('sw')], [sen('T1', 'sw', 'Temp', 11, 300, 'temp')])))[0]?.[1],
        brief(run(doc([dev('sw')], [sen('T1', 'sw', 'Temp', 12, 300, 'temp')])))[0]],
    [null, ['noreading:T1', 'warn', false, 60, 60]]);
eq('NO_READING_ALERT_MIN at 10: 20 polls at 30 s', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', 20)]), [], {}, 10)),
    [['noreading:C1', 'warn', false, 10, 10]]);
const one = run(doc([dev('dc')], [sen('C1', 'dc', 'CPU (8 cores)', 120)]))[0];
eq('what the alert carries', [one?.label, one?.kind, one?.unit, one?.host, one?.code],
    ['dc CPU (8 cores) not reading', 'no-reading', ' min', 'dc', 'C1']);
eq('every kind of sensor takes part: a filesystem, a fan, a state',
    run(doc([dev('nas')], [sen('F1', 'nas', '/mnt/pool', 120, 30, 'disk'), sen('N1', 'nas', 'Fan 1', 120, 30, 'fan'),
        sen('S1', 'nas', 'Power', 120, 30, 'state')])).map((c) => c.severity), ['warn', 'warn', 'warn']);
eq('a sensor with no code has no key: nothing', run(doc([dev('dc')], [{ ...sen('C1', 'dc', 'CPU', 500), code: null }])).length, 0);

console.log('\nno evidence freezes it - "not read" is not "reading again":');
eq('the count was not read (the schema behind the code, a refused read)',
    brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', null)]))), [['noreading:C1', null, true, null, null]]);
eq('a count with no poll interval beside it', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', 500, null)]))),
    [['noreading:C1', null, true, null, null]]);
eq('a negative count is nonsense', brief(run(doc([dev('dc')], [sen('C1', 'dc', 'CPU', -1)]))),
    [['noreading:C1', null, true, null, null]]);

console.log('\nthe device\'s state governs it:');
eq('down: frozen - device-down speaks, and a sensor nobody can ask has not stopped answering',
    brief(run(doc([dev('dc', { status: 'down' })], [sen('C1', 'dc', 'CPU', 500)]))), [['noreading:C1', null, true, null, null]]);
eq('down and declared transient: quiet, not frozen',
    brief(run(doc([dev('pc', { status: 'down', transient: true })], [sen('C1', 'pc', 'CPU', 500)]))),
    [['noreading:C1', null, false, null, null]]);
eq('a transient device that is up is judged like any other',
    brief(run(doc([dev('pc', { transient: true })], [sen('C1', 'pc', 'CPU', 120)])))[0]?.[1], 'warn');
eq('muted: nothing of it raises', run(doc([dev('dc', { muted: true })], [sen('C1', 'dc', 'CPU', 500)])).length, 0);
eq('a sensor whose device is not on the roster is still judged',
    brief(run(doc([], [sen('C1', 'gone', 'CPU', 120)])))[0]?.[1], 'warn');

// --- who takes part ------------------------------------------------------------------------
console.log('\nwho takes part, tier by tier:');
const row = (o: Partial<Override>): Override => ({ scope: 'code', kind: NO_READING_KIND, enabled: true, ...o } as Override);
const base = doc([dev('dc'), dev('nas')], [sen('C1', 'dc', 'CPU', 120), sen('M1', 'dc', 'Memory', 120, 30, 'mem'),
    sen('F1', 'nas', '/mnt/pool', 120, 30, 'disk')]);
const codes = (cs: ReturnType<typeof run>) => cs.filter((c) => c.severity !== null).map((c) => c.code);
eq('by default: all three', codes(run(base)), ['C1', 'M1', 'F1']);
eq('one sensor left out', codes(run(base, [row({ code: 'F1', enabled: false })])), ['C1', 'M1']);
eq('a device left out', codes(run(base, [row({ scope: 'host-kind', host: 'dc', enabled: false })])), ['F1']);
eq('a device left out, one of its sensors included: its own row wins',
    codes(run(base, [row({ scope: 'host-kind', host: 'dc', enabled: false }), row({ code: 'M1' })])), ['M1', 'F1']);
eq('off for every device: none', codes(run(base, [row({ scope: 'kind', enabled: false })])), []);
eq('off for every device, one device on', codes(run(base, [row({ scope: 'kind', enabled: false }), row({ scope: 'host-kind', host: 'nas' })])), ['F1']);
eq('the config off: none', run(base, [], { noReading: { enabled: false } }).length, 0);
eq('the config off, one sensor on', codes(run(base, [row({ code: 'C1' })], { noReading: { enabled: false } })), ['C1']);
eq('one sensor at crit', brief(run(base, [row({ code: 'C1', severity: 'crit' })])).find((c) => c[0] === 'noreading:C1')?.[1], 'crit');
eq('the config at crit', brief(run(base, [], { noReading: { enabled: true, severity: 'crit' } }))[0]?.[1], 'crit');
eq('a left-out sensor emits no condition at all, so an open alert of its retires as source-removed',
    run(base, [row({ code: 'F1', enabled: false })]).map((c) => c.code), ['C1', 'M1']);

console.log('\nwhat the card is told, from the same function the scan uses:');
const st = (code: string, host: string, overrides: Override[] = [], extra: Partial<RulesConfig> = {}) => {
    const cfg = cfgWith(overrides, extra);
    const s = noReadingState(buildOverrideIndex(cfg.overrides), cfg, code, host);
    return [s.on, s.why, s.severity];
};
eq('by default', st('C1', 'dc'), [true, 'default', 'warn']);
eq('its own row off', st('C1', 'dc', [row({ code: 'C1', enabled: false })]), [false, 'this sensor', null]);
eq('its own row on', st('C1', 'dc', [row({ code: 'C1' })]), [true, 'this sensor', 'warn']);
eq('its device off', st('C1', 'dc', [row({ scope: 'host-kind', host: 'dc', enabled: false })]), [false, 'this device', null]);
eq('its device on, under a fleet off', st('C1', 'dc', [row({ scope: 'kind', enabled: false }), row({ scope: 'host-kind', host: 'dc' })]),
    [true, 'this device', 'warn']);
eq('every device off', st('C1', 'dc', [row({ scope: 'kind', enabled: false })]), [false, 'every device', null]);
eq('the config off', st('C1', 'dc', [], { noReading: { enabled: false } }), [false, 'every device', null]);

// --- words ---------------------------------------------------------------------------------
console.log('\nthe words a notification carries:');
const a = { kind: NO_READING_KIND, severity: 'warn', value: 62, threshold: 60, unit: ' min', label: 'dc CPU not reading', host: 'dc' } as never;
eq('the detail says how long, that the device answers, what it costs, and the one button',
    varsFor(a, 'raise').detail,
    'it has given nothing for 62 min while its device answers, so none of its alerts can be judged until it reads again.'
    + " Rediscover on the device's page re-pins a sensor the agent renumbered and stops watching one it no longer serves");
eq('the metric is the sensor and what is wrong with it', varsFor(a, 'raise').metric, 'CPU not reading');
eq('the clear does not say "(now 0 min)"', varsFor({ ...(a as object), value: 0 } as never, 'clear').reading, '');
// READ TOGETHER, as a message joins them (the shipped templates of
// alerts/notify.ts, copied here because they are the point). The first
// wording passed every line above and met itself on the lab's sink as
// "Memory has no reading no reading for 60 min".
{
    const raise = varsFor(a, 'raise');
    const clear = varsFor({ ...(a as object), value: 0, raised_ts: 1_000, cleared_ts: 1_000 + 3_840 } as never, 'clear');
    eq('the subject', render('[RSCanvas] {{severity}}: {{label}}', raise), '[RSCanvas] warn: dc CPU not reading');
    eq('the syslog line says "reading" once before the dash',
        render('{{severity}} {{label}} {{detail}}', raise).split(',')[0],
        'warn dc CPU not reading it has given nothing for 62 min while its device answers');
    eq('the email\'s sentence',
        render('{{label}} is {{severity}}: {{detail}}.', raise).slice(0, 96),
        'dc CPU not reading is warn: it has given nothing for 62 min while its device answers, so none of');
    eq('the clear', render('{{label}} returned to normal after {{duration}}.{{reading}}', clear),
        'dc CPU not reading returned to normal after 1h 4m.');
    eq('no word of the label is said again straight after it',
        /reading (no reading|not reading|reading)/.test(render('{{severity}} {{label}} {{detail}}', raise)), false);
}
{
    const { ALERT_WORDS, alertLine } = await import('../public/wall-logic.js' as string) as {
        ALERT_WORDS: Record<string, string>;
        alertLine: (s: Record<string, unknown>) => { text: string; sev: string } | null;
    };
    eq('a wall names it in two words', ALERT_WORDS[NO_READING_KIND], 'no reading');
    // The minutes belong to no field a board can allow, so the server sends
    // no value with it and the tile says the words alone.
    eq('and a tile says the words, with no number',
        alertLine({ alerts: 1, status: 'up', worst: { kind: NO_READING_KIND, sev: 'warn', value: null, unit: ' min' } }),
        { text: 'no reading', sev: 'warn' });
}

// --- the incident, replayed ------------------------------------------------------------------
// 2026-09-01: an update renumbered a Windows agent's processors. The pinned
// OIDs died, the device went on answering every poll, and the processor card
// was blank until a person noticed. Replayed poll by poll at 30 s: the count
// climbs by one a poll, the rule raises on the poll that completes the hour
// and on none before, and the poll after a re-pin - a reading - is normal.
console.log('\nthe incident: a processor reading lost to an update, the device answering throughout:');
const sev = (polls: number, d: ScanDevice = dev('dc')) => run(doc([d], [sen('C1', 'dc', 'CPU (8 cores)', polls)]))[0]?.severity ?? null;
let firstRaise = -1;
for (let poll = 1; poll <= 400 && firstRaise < 0; poll++) if (sev(poll) !== null) firstRaise = poll;
eq('it raises on poll 120 - an hour in - and on none before', firstRaise, 120);
eq('it is still raised a day later, where a frozen threshold alert would have said nothing', sev(2880), 'warn');
eq('the re-pin heals it: the next poll reads, and the count is 0', sev(0), null);
// "It must not fire across an ordinary restart" (the ledger's first test).
// A restart costs a processor reading one to three polls before the agent
// has a figure - 15 devices did this in production's two weeks.
eq('an ordinary restart: three blank polls raise nothing', [1, 2, 3].map((p) => sev(p)), [null, null, null]);
// And while the device is away the count does not move at all: a failed
// poll writes no sensor row. Whatever it was before, the scan freezes on a
// down device, and the first good poll either reads (0) or adds one.
eq('down for a night with 5 blank polls behind it: frozen while down, 6 on the first poll back',
    [run(doc([dev('dc', { status: 'down' })], [sen('C1', 'dc', 'CPU', 5)]))[0]?.frozen, sev(6)], [true, null]);

// --- production's two weeks, replayed ----------------------------------------------------------
// Read from the raw history before the rule was written (2026-11-01 to
// 11-15, 213 watched sensors on 33 devices, every device polled each 30 s):
// every stretch of five or more polls in a row with no reading, as the
// number of polls it lasted. Each ended by itself.
console.log('\nproduction\'s two weeks of stretches with no reading:');
const NIGHTLY_DATASET = [34, 35, 34, 33, 35, 30, 30, 29, 33, 34, 32, 36, 36, 53];   // a filesystem unmounted while replicated to, each midnight
const SLEEPING_GPU = [14, 8, 6, 10, 14, 10, 7, 12, 24, 13, 6, 7, 7, 6, 10, 7, 28, 14, 29, 5, 35, 7, 37, 19, 17, 7, 5, 38];   // a laptop's card load
const OTHER = [7];
const stretches = [...NIGHTLY_DATASET, ...SLEEPING_GPU, ...OTHER];
// A stretch of n polls is n counts, 1 to n: it raises if any of them does.
const raisesAt = (n: number, holdMin: number): boolean => {
    for (let p = 1; p <= n; p++) {
        if (run(doc([dev('nas')], [sen('F1', 'nas', '/mnt/pool', p, 30, 'disk')]), [], {}, holdMin)[0]?.severity !== null) return true;
    }
    return false;
};
eq('there are 43 of them, the longest 53 polls', [stretches.length, Math.max(...stretches)], [43, 53]);
eq('at the hold that ships, an hour: not one raises', stretches.filter((n) => raisesAt(n, 60)).length, 0);
eq('with the longest at under half of it', Math.max(...stretches) * 30 / 60 < 30, true);
// The test must be able to tell: a shorter hold is the false alarm it avoids.
eq('at a quarter hour the nightly dataset would have raised on 13 of its 14 nights',
    NIGHTLY_DATASET.filter((n) => raisesAt(n, 15)).length, 13);
eq('and 16 stretches in all', stretches.filter((n) => raisesAt(n, 15)).length, 16);
eq('at five minutes, 30 of the 43', stretches.filter((n) => raisesAt(n, 5)).length, 30);

// --- every writer of `tracked` sets the count back ------------------------------------------------
// The count is kept by polls, and an untracked sensor is not polled: a
// statement that changes `tracked` and leaves the count alone hands the next
// scan a number nothing has updated. Found on the lab, where a sensor tracked
// again was raised on the count it had when it was untracked, fifteen
// seconds before a poll asked it. Read from the source, so a fourth writer
// added later is held to it as well.
console.log('\nevery statement that writes `tracked` sets the blank-poll count with it:');
{
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../src/store/ops.ts', import.meta.url), 'utf8');
    // An assignment in a SET list: from SET to `tracked =` with no FROM or
    // WHERE between (a comparison in a WHERE is not a write).
    const SETS = /\bSET\b((?:(?!\bFROM\b|\bWHERE\b)[^;`])*?)\btracked\s*=/g;
    const writers: Array<{ at: number; ok: boolean }> = [];
    for (let m = SETS.exec(src); m !== null; m = SETS.exec(src)) {
        // The statement: back to the UPDATE that opens it, on to the backtick that closes it.
        const start = src.lastIndexOf('UPDATE', m.index);
        const end = src.indexOf('`', m.index);
        writers.push({ at: src.slice(0, m.index).split('\n').length, ok: src.slice(start, end).includes('lv_blank_polls') });
    }
    eq('three statements write it today (a number that moves is a reason to look, not a failure of theirs)', writers.length, 3);
    eq('and not one leaves the count as it was', writers.filter((w) => !w.ok).map((w) => `ops.ts line ${w.at}`), []);
    // The scan can tell: the same pattern over a statement that forgets.
    const forgets = 'UPDATE entities e\n SET tracked = v.tracked\n FROM (SELECT 1) v WHERE e.tracked = true`';
    SETS.lastIndex = 0;
    const hit = SETS.exec(forgets);
    eq('a statement that sets `tracked` alone is found, and found wanting',
        [hit !== null, hit !== null && forgets.slice(0, forgets.indexOf('`')).includes('lv_blank_polls')], [true, false]);
    SETS.lastIndex = 0;
    eq('a comparison in a WHERE is not taken for a write',
        SETS.exec('UPDATE entities SET lv_blank_polls = lv_blank_polls + 1 WHERE kind <> \'if\' AND tracked = true`'), null);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
