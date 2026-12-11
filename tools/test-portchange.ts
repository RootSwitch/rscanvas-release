// What a tracked port was when its speed, description or name changes, and
// the optional alert for a port up slower than it was.
//
//   node tools/test-portchange.ts
//
// The judgement (src/collector/portchange.ts), the alert's conditions
// (src/alerts/speeddrop.ts), the words a message carries read through the
// shipped templates, and the places a rule has to be known in.

import fs from 'node:fs';
import {
    judgePortChange, lastUpSpeed, portText, portChangeLine, speedWords, OPER_UP, PORT_TEXT_MAX,
    type PortBefore, type PortNow,
} from '../src/collector/portchange.ts';
import { speedDropConditions, speedDropKey, SPEED_DROP_KIND } from '../src/alerts/speeddrop.ts';
import {
    resolveRuleInfo, buildOverrideIndex, BOOL_RULE_KINDS, IF_RULE_KINDS, SPEED_DROP_DEFAULT,
    type Override, type RulesConfig, type ScanDoc, type ScanInterface,
} from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import { varsFor, render, linkSpeedWords } from '../src/alerts/templates.ts';

// An early exit without a verdict must read as FAILURE.
process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

const G = 1e9, M = 1e6, DOWN = 2;
const before = (o: Partial<PortBefore> = {}): PortBefore => ({
    name: 'ether1', alias: 'uplink', speed_bps: 10 * G, oper_status: OPER_UP, speed_up_bps: 10 * G, speed_was_bps: null, ...o,
});
const now = (o: Partial<PortNow> = {}): PortNow => ({ name: 'ether1', alias: 'uplink', speedBps: 10 * G, operStatus: OPER_UP, ...o });
const T = { tracked: true, fresh: false };
const judge = (b: Partial<PortBefore>, n: Partial<PortNow>, o = T) => judgePortChange(before(b), now(n), o);

console.log('what a port was');

// --- nothing moved ------------------------------------------------------------------------
console.log('\na quiet poll:');
eq('nothing changed: nothing to record, nothing to keep', judge({}, {}), { events: [], dropped: false });
eq('down at the same speed: nothing', judge({ oper_status: DOWN }, { operStatus: DOWN }), { events: [], dropped: false });

// --- the speed ----------------------------------------------------------------------------
console.log('\nthe speed, judged while the link is up:');
eq('up at 10G, now up at 1G: recorded, and the port has a "was"',
    judge({}, { speedBps: 1 * G }), { events: [{ field: 'speed', old: '10000000000', new: '1000000000' }], was: 10 * G, dropped: true });
eq('up at 1G, now at 10G: recorded as a rise, and no "was" to speak of',
    judge({ speed_bps: 1 * G, speed_up_bps: 1 * G }, {}), { events: [{ field: 'speed', old: '1000000000', new: '10000000000' }], dropped: false });
eq('a port that goes down reporting 0 has not dropped its speed',
    judge({}, { operStatus: DOWN, speedBps: 0 }), { events: [], dropped: false });
eq('nor one that goes down still claiming its speed, or its maximum',
    [judge({}, { operStatus: DOWN }), judge({}, { operStatus: DOWN, speedBps: 40 * G })], [{ events: [], dropped: false }, { events: [], dropped: false }]);
eq('down for an hour reporting 0, back at 1G: judged against the 10G it was last UP at',
    judge({ oper_status: DOWN, speed_bps: 0 }, { speedBps: 1 * G }),
    { events: [{ field: 'speed', old: '10000000000', new: '1000000000' }], was: 10 * G, dropped: true });
eq('down for an hour reporting 0, back at the 10G it had: nothing happened to its speed',
    judge({ oper_status: DOWN, speed_bps: 0 }, {}), { events: [], dropped: false });
eq('up with no speed reported is no reading: nothing concluded',
    [judge({}, { speedBps: null }), judge({}, { speedBps: 0 }), judge({}, { speedBps: NaN })].map((v) => v.events.length + (v.was === undefined ? 0 : 1)), [0, 0, 0]);
eq('a state not known is not "up"', judge({}, { operStatus: null, speedBps: 1 * G }), { events: [], dropped: false });

console.log('\na first value is not a change:');
eq('never seen up, and down at the last poll: comes up at 1G, nothing to compare with',
    judge({ oper_status: DOWN, speed_bps: 0, speed_up_bps: null }, { speedBps: 1 * G }), { events: [], dropped: false });
eq('a row from before the column existed, up at the last poll: its stored speed is what it was up at',
    [lastUpSpeed(before({ speed_up_bps: null })), judge({ speed_up_bps: null }, { speedBps: 1 * G }).events.length], [10 * G, 1]);
eq('such a row that was DOWN at the last poll has no speed to trust', lastUpSpeed(before({ speed_up_bps: null, oper_status: DOWN })), null);
eq('the last speed up outranks whatever the row holds now', lastUpSpeed(before({ speed_bps: 0, oper_status: DOWN, speed_up_bps: 25 * G })), 25 * G);

console.log('\nthe speed it fell from, while it runs slower:');
eq('falls again, 1G to 100M: the "was" stays the 10G it began at',
    judge({ speed_bps: 1 * G, speed_up_bps: 1 * G, speed_was_bps: 10 * G }, { speedBps: 100 * M }),
    { events: [{ field: 'speed', old: '1000000000', new: '100000000' }], was: 10 * G, dropped: true });
eq('rises part of the way, 100M to 1G: recorded, and still slower than it was - the "was" is left alone',
    judge({ speed_bps: 100 * M, speed_up_bps: 100 * M, speed_was_bps: 10 * G }, { speedBps: 1 * G }),
    { events: [{ field: 'speed', old: '100000000', new: '1000000000' }], dropped: false });
eq('back at 10G: recorded, and the "was" is cleared',
    judge({ speed_bps: 1 * G, speed_up_bps: 1 * G, speed_was_bps: 10 * G }, {}),
    { events: [{ field: 'speed', old: '1000000000', new: '10000000000' }], was: null, dropped: false });
eq('better than it was: cleared too',
    judge({ speed_bps: 1 * G, speed_up_bps: 1 * G, speed_was_bps: 10 * G }, { speedBps: 25 * G }).was, null);
eq('at its old speed with a "was" still set and no step seen (the write that would have cleared it was refused): cleared now',
    judge({ speed_was_bps: 10 * G }, {}), { events: [], was: null, dropped: false });
eq('down while slower: the "was" is neither kept nor cleared by a poll that cannot see a speed',
    judge({ speed_bps: 1 * G, speed_up_bps: 1 * G, speed_was_bps: 10 * G }, { operStatus: DOWN, speedBps: 0 }), { events: [], dropped: false });
eq('a fall from a higher speed than the "was" raises it: 25G was reached in between',
    judge({ speed_bps: 25 * G, speed_up_bps: 25 * G, speed_was_bps: 10 * G }, { speedBps: 1 * G }).was, 25 * G);

// --- the description and the name ---------------------------------------------------------
console.log('\nthe description and the name:');
eq('a description changed', judge({}, { alias: 'to core' }).events, [{ field: 'description', old: 'uplink', new: 'to core' }]);
eq('a description taken off is a change, and so is one put on',
    [judge({}, { alias: '' }).events, judge({ alias: null }, { alias: 'uplink' }).events],
    [[{ field: 'description', old: 'uplink', new: '' }], [{ field: 'description', old: '', new: 'uplink' }]]);
eq('none and empty are the same description', [judge({ alias: null }, { alias: '' }).events, judge({ alias: '' }, { alias: null }).events], [[], []]);
eq('spacing and a control character are not a change', judge({ alias: 'uplink' }, { alias: '  uplink\u0000 ' }).events, []);
eq('a name changed', judge({}, { name: 'wan' }).events, [{ field: 'name', old: 'ether1', new: 'wan' }]);
eq('a name that is missing either side is not a rename', [judge({ name: null }, {}).events, judge({}, { name: '' }).events], [[], []]);
eq('all three on one poll, the name first',
    judge({}, { name: 'wan', alias: 'to isp', speedBps: 1 * G }).events.map((e) => e.field), ['name', 'description', 'speed']);
eq('the device\'s strings are kept as one line, cut at 200 characters',
    [portText(' a\tb\r\nc  '), portText('x'.repeat(500)).length, PORT_TEXT_MAX, portText(null), portText(undefined)], ['a b c', 200, 200, '', '']);

// --- when nothing is concluded ------------------------------------------------------------
console.log('\nwhen nothing is concluded:');
const everything: Partial<PortNow> = { name: 'wan', alias: 'to isp', speedBps: 1 * G };
eq('a port that is not tracked keeps no record and no "was"', judge({}, everything, { tracked: false, fresh: false }), { events: [], dropped: false });
eq('a row this poll created or moved to another index: a renumbering is not a rename',
    judge({}, everything, { tracked: true, fresh: true }), { events: [], dropped: false });
eq('not tracked, slower already and now back: its "was" is not this poll\'s to clear (untracking cleared it)',
    judge({ speed_was_bps: 10 * G }, {}, { tracked: false, fresh: false }), { events: [], dropped: false });

// --- the words -----------------------------------------------------------------------------
console.log('\nthe words:');
eq('a speed as a person says it', [10 * G, 2.5 * G, 1 * G, 100 * M, 10 * M, 54 * M, 64_000, 0].map(speedWords),
    ['10 Gb/s', '2.5 Gb/s', '1 Gb/s', '100 Mb/s', '10 Mb/s', '54 Mb/s', '64 kb/s', 'no speed']);
eq('the collector\'s lines', [
    portChangeLine({ field: 'speed', old: '10000000000', new: '1000000000' }),
    portChangeLine({ field: 'speed', old: '1000000000', new: '10000000000' }),
    portChangeLine({ field: 'description', old: 'uplink', new: '' }),
    portChangeLine({ field: 'name', old: 'ether1', new: 'wan' }),
], [
    'speed dropped: 10 Gb/s -> 1 Gb/s (as advertised, with the link up)',
    'speed rose: 1 Gb/s -> 10 Gb/s (as advertised, with the link up)',
    'description changed: "uplink" -> (none)',
    'renamed: "ether1" -> "wan"',
]);

// --- the alert -----------------------------------------------------------------------------
console.log('\nthe alert, off until turned on:');
const cfg = (overrides: Override[] = [], speedDrop?: RulesConfig['ifRules']['speedDrop']): RulesConfig => ({
    thresholds: {},
    ifRules: { down: { enabled: true, severity: 'crit' }, errors: null, discards: null, util: null, ...(speedDrop ? { speedDrop } : {}) },
    deviceDown: { enabled: true, severity: 'crit' }, overrides,
});
const ov = (o: Partial<Override>): Override => ({ kind: SPEED_DROP_KIND, scope: 'kind', warn: null, crit: null, enabled: true, ...o } as Override);
const port = (o: Partial<ScanInterface> = {}, device: Record<string, unknown> = {}): ScanDoc => ({
    interfaces: [{
        code: 'P1', name: 'sfp1', alias: 'uplink', device: { name: 'core', host: '10.0.0.1', status: 'up', ...device },
        adminStatus: 'up', operStatus: 'up', speedBps: 1 * G, advSpeedBps: 1 * G, speedOverridden: false, speedWasBps: 10 * G, ...o,
    }],
});
const ON = [ov({ scope: 'code', code: 'P1' })];
const one = (doc: ScanDoc, c: RulesConfig) => {
    const k = speedDropConditions(doc, c);
    return k.length === 0 ? 'no rule' : k[0]!.frozen ? 'frozen' : (k[0]!.severity ?? 'normal');
};
eq('shipped off: no rule for any port, and the default says so',
    [one(port(), cfg()), one(port(), { ...DEFAULT_RULES, overrides: [] }), SPEED_DROP_DEFAULT, DEFAULT_RULES.ifRules.speedDrop ?? null],
    ['no rule', 'no rule', { enabled: false, severity: 'warn' }, null]);
eq('turned on for the port, up at 1G where it was 10G: a warning', one(port(), cfg(ON)), 'warn');
eq('...carrying what it is at and what it was, in megabits a second',
    (({ key, kind, host, code, label, value, threshold, unit }) => [key, kind, host, code, label, value, threshold, unit])(speedDropConditions(port(), cfg(ON))[0]!),
    [speedDropKey('P1'), 'if-speed', 'core', 'P1', 'core sfp1 (uplink) speed', 1000, 10000, ' Mb/s']);
eq('turned on for its device, or everywhere',
    [one(port(), cfg([ov({ scope: 'host-kind', host: 'core' })])), one(port(), cfg([ov({ scope: 'kind' })]))], ['warn', 'warn']);
eq('on everywhere, off for this port: no rule', one(port(), cfg([ov({ scope: 'kind' }), ov({ scope: 'code', code: 'P1', enabled: false })])), 'no rule');
eq('on in the config, at the severity the config gives', one(port(), cfg([], { enabled: true, severity: 'crit' })), 'crit');
eq('it never fell: normal', one(port({ speedWasBps: null }), cfg(ON)), 'normal');
eq('back at its speed with the "was" not yet cleared: normal', one(port({ advSpeedBps: 10 * G }), cfg(ON)), 'normal');
eq('its speed set by hand: the question is closed', one(port({ speedOverridden: true }), cfg(ON)), 'normal');
eq('it fell and is DOWN now: frozen - the link alert speaks, and down is not back',
    [one(port({ operStatus: 'down' }), cfg(ON)), one(port({ operStatus: 'unknown' }), cfg(ON)), one(port({ advSpeedBps: 0 }), cfg(ON))],
    ['frozen', 'frozen', 'frozen']);
eq('its device down: frozen; a transient device down: quiet; a muted device: nothing',
    [one(port({}, { status: 'down' }), cfg(ON)), one(port({}, { status: 'down', transient: true }), cfg(ON)), one(port({}, { muted: true }), cfg(ON))],
    ['frozen', 'normal', 'no rule']);
eq('a port with no code has no key to alert on', speedDropConditions({ interfaces: [{ ...port().interfaces![0]!, code: null }] }, cfg(ON)), []);
eq('2.5G where it was 10G keeps its half', speedDropConditions(port({ advSpeedBps: 2.5 * G }), cfg(ON))[0]!.value, 2500);

console.log('\nthe words a notification carries:');
{
    const a = { kind: SPEED_DROP_KIND, severity: 'warn', value: 1000, threshold: 10000, unit: ' Mb/s', label: 'core sfp1 (uplink) speed', host: 'core' } as never;
    const raise = varsFor(a, 'raise');
    eq('megabits said as a speed', [10000, 2500, 1000, 100, 10].map(linkSpeedWords), ['10 Gb/s', '2.5 Gb/s', '1 Gb/s', '100 Mb/s', '10 Mb/s']);
    eq('the detail starts with the number: what it is at, what it was, what to look at',
        raise.detail,
        '1 Gb/s, where it was 10 Gb/s - the link came up slower than it was: a cable, a module or the far end');
    // A port whose lower speed the collector has stopped believing has no
    // utilization at all (collector/speedtrust.ts); the alert stands on what
    // the port reports, and its words promise nothing they cannot keep.
    eq('and says nothing of utilization', /utiliz/i.test(raise.detail), false);
    // READ TOGETHER, as a message joins them (the shipped templates of alerts/notify.ts).
    eq('the subject', render('[RSCanvas] {{severity}}: {{label}}', raise), '[RSCanvas] warn: core sfp1 (uplink) speed');
    eq('the syslog line',
        render('{{severity}} {{label}} {{detail}}', raise).startsWith('warn core sfp1 (uplink) speed 1 Gb/s, where it was 10 Gb/s - the link came up slower'),
        true);
    eq('the email\'s sentence', render('{{label}} is {{severity}}: {{detail}}.', raise).slice(0, 78),
        'core sfp1 (uplink) speed is warn: 1 Gb/s, where it was 10 Gb/s - the link came');
    eq('no word of the label is said again straight after it', /speed (speed|the speed)/.test(render('{{severity}} {{label}} {{detail}}', raise)), false);
    const clear = varsFor({ ...(a as object), value: 10000, raised_ts: 1_000, cleared_ts: 1_000 + 3_840 } as never, 'clear');
    eq('the clear says the speed it is back at, as a speed',
        render('{{label}} returned to normal after {{duration}}.{{reading}}', clear), 'core sfp1 (uplink) speed returned to normal after 1h 4m. (now 10 Gb/s)');
    eq('with no numbers it still says something true', varsFor({ ...(a as object), value: null, threshold: null } as never, 'raise').detail,
        'the link is up slower than it was');
}

// --- the places a rule has to be known in -------------------------------------------------
console.log('\nthe places a rule is known in:');
eq('it is a yes/no rule and an interface rule', [BOOL_RULE_KINDS.has('if-speed'), (IF_RULE_KINDS as readonly string[]).includes('if-speed')], [true, true]);
{
    const info = (c: RulesConfig) => {
        const i = resolveRuleInfo(buildOverrideIndex(c.overrides), c, 'if-speed', 'P1', 'core');
        return [i.source, i.muted, i.levels];
    };
    eq('the page reads it through the same tiers: off, on for the port, on for the device, on everywhere but off here',
        [info(cfg()), info(cfg(ON)), info(cfg([ov({ scope: 'host-kind', host: 'core' })])),
            info(cfg([ov({ scope: 'kind' }), ov({ scope: 'code', code: 'P1', enabled: false })]))],
        [['none', false, null], ['override', false, null], ['host override', false, null], ['override', true, null]]);
}
{
    const { ALERT_WORDS } = await import('../public/wall-logic.js' as string) as { ALERT_WORDS: Record<string, string> };
    eq('the wall has a word for it', ALERT_WORDS['if-speed'], 'slow link');
}
{
    // Every statement that writes a port's `tracked` clears the speed it
    // fell from: a port nobody was watching has no "was", and one kept
    // across a spell untracked would raise on the day it is tracked again
    // about a fall nobody was told of. (The lesson of 2026-11-17, held to
    // this value on the day it was added. speed_up_bps is NOT cleared: it
    // is kept for every port, tracked or not, so it is never stale.)
    const src = fs.readFileSync(new URL('../src/store/ops.ts', import.meta.url), 'utf8');
    const writers = [...src.matchAll(/\bSET\b((?:(?!\bFROM\b|\bWHERE\b)[^;`])*?)\btracked\s*=/g)]
        .map((m) => { const at = m.index ?? 0; return src.slice(at, src.indexOf('WHERE', at)); });
    const ports = writers.filter((w) => !/u\.park/.test(w));
    eq('three statements write `tracked`, two of them a port\'s', [writers.length, ports.length], [3, 2]);
    eq('both clear the speed it fell from, and when',
        ports.map((w) => [/speed_was_bps\s*=\s*NULL/.test(w), /speed_drop_ts\s*=\s*NULL/.test(w)]), [[true, true], [true, true]]);
    eq('the write a change of state or speed makes keeps the last speed up, for every port',
        /speed_up_bps = CASE WHEN \$7 = 1 AND \$5 > 0 THEN \$5 ELSE speed_up_bps END/.test(src), true);
    eq('the record holds a port to twenty rows a field a day', /x\.entity_id = ev\.entity_id AND x\.field = ev\.field[\s\S]{0,80}interval '1 day'\) < 20/.test(src), true);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
