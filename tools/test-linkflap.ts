// The link-flapping rule (src/alerts/linkflap.ts), offline: the rule, its
// clear band through the REAL machine, and the words an email carries.
//
//   node tools/test-linkflap.ts
//
// SLICE-LINK-BOUNCE-PLAN.md step 3, ruling 3 (2026-11-11): a level the
// operator sets, counted over every drop the link record knows of, and no
// level shipped - so nothing raises until one is set.

import { linkFlapConditions, linkFlapKey, flapUnit, LINK_FLAP_KIND } from '../src/alerts/linkflap.ts';
import {
    resolveRuleInfo, buildOverrideIndex, BOOL_RULE_KINDS, IF_RULE_KINDS,
    type Condition, type Override, type RulesConfig, type ScanDoc,
} from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import { insideClearBand, CLEAR_BAND } from '../src/alerts/hysteresis.ts';
import { step, type AlertRow, type MachineConfig } from '../src/alerts/machine.ts';
import { varsFor } from '../src/alerts/templates.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (l: string, got: unknown, want: unknown): void => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; console.log(`  ok   ${l}`); } else { fail++; console.log(`  FAIL ${l}\n       got  ${g}\n       want ${w}`); }
};

const WINDOW = 60;
type If = NonNullable<ScanDoc['interfaces']>[number];
const port = (code: string, drops: number | null | undefined, over: Partial<If> = {}): If => ({
    id: `sw1:${code}`, code, name: `ether${code.slice(-1)}`, device: { name: 'sw1', host: '192.0.2.1', status: 'up' },
    adminStatus: 'up', operStatus: 'up', linkDrops: drops, ...over,
});
const doc = (interfaces: If[], devices: ScanDoc['devices'] = [{ name: 'sw1', host: '192.0.2.1', status: 'up' }]): ScanDoc =>
    ({ devices, interfaces, metrics: [] });
const cfg = (overrides: Override[], flap: RulesConfig['ifRules']['flap'] = null): RulesConfig =>
    ({ ...DEFAULT_RULES, ifRules: { ...DEFAULT_RULES.ifRules, flap }, overrides });
const onPort = (code: string, warn: number | null, crit: number | null = null): Override =>
    ({ scope: 'code', code, kind: LINK_FLAP_KIND, warn, crit, enabled: true });
const sev = (cs: Condition[]): unknown[] => cs.map((c) => [c.key, c.severity, c.value, c.threshold, c.frozen]);
const run = (d: ScanDoc, c: RulesConfig): Condition[] => linkFlapConditions(d, c, WINDOW);

console.log('link flapping (SLICE-LINK-BOUNCE-PLAN.md step 3)\n');

console.log('a level, not a switch - and none shipped:');
eq('it is one of the interface rules, and not a yes/no one',
    [(IF_RULE_KINDS as readonly string[]).includes(LINK_FLAP_KIND), BOOL_RULE_KINDS.has(LINK_FLAP_KIND)], [true, false]);
eq('OFF by default: fifty drops in the hour raise nothing until a level is set', run(doc([port('IFA1', 50)]), DEFAULT_RULES), []);
eq('the device page reads it as off, from no row and no default',
    resolveRuleInfo(buildOverrideIndex([]), DEFAULT_RULES, LINK_FLAP_KIND, 'IFA1', 'sw1'), { source: 'none', muted: false, levels: null });

console.log('\na level on the port:');
{
    const c = cfg([onPort('IFA1', 3)]);
    const [three] = run(doc([port('IFA1', 3, { alias: 'Cable-2' })]), c);
    eq('three drops against warn 3: a warn, with its count, its level, its key and its words', three, {
        key: 'if:IFA1:flap', kind: 'if-flap', host: 'sw1', code: 'IFA1',
        label: 'sw1 ether1 (Cable-2) link flapping', unit: ' in the last hour',
        severity: 'warn', frozen: false, value: 3, threshold: 3,
    });
    eq('the key is an interface aspect, beside link down', linkFlapKey('IFA1'), 'if:IFA1:flap');
    eq('two is under it: severity null WITH its count and the level, so an open alert can clear',
        sev(run(doc([port('IFA1', 2)]), c)), [['if:IFA1:flap', null, 2, 3, false]]);
    eq('none at all is a reading of zero, not an absence', sev(run(doc([port('IFA1', 0)]), c)), [['if:IFA1:flap', null, 0, 3, false]]);
    eq('a port with no level beside it emits nothing', sev(run(doc([port('IFA1', 9), port('IFA2', 9)]), c)),
        [['if:IFA1:flap', 'warn', 9, 3, false]]);
    eq('the page reads the port\'s own level', resolveRuleInfo(buildOverrideIndex(c.overrides), c, LINK_FLAP_KIND, 'IFA1', 'sw1'),
        { source: 'override', muted: false, levels: { warn: 3, crit: null } });
}

console.log('\nwarn and crit:');
{
    const c = cfg([onPort('IFA1', 3, 6)]);
    eq('six is crit, judged against the crit level; five is warn against the warn',
        [sev(run(doc([port('IFA1', 6)]), c)), sev(run(doc([port('IFA1', 5)]), c))],
        [[['if:IFA1:flap', 'crit', 6, 6, false]], [['if:IFA1:flap', 'warn', 5, 3, false]]]);
    eq('a crit level alone: under it is normal, and the level shown is the crit',
        sev(run(doc([port('IFA1', 5)]), cfg([onPort('IFA1', null, 6)]))), [['if:IFA1:flap', null, 5, 6, false]]);
    eq('a level of 1 - any drop at all, which an uplink wants - raises on one', sev(run(doc([port('IFA1', 1)]), cfg([onPort('IFA1', 1)]))),
        [['if:IFA1:flap', 'warn', 1, 1, false]]);
}

console.log('\nthe three scopes, the narrower outranking the wider:');
{
    const other = port('IFB1', 4, { id: 'sw2:IFB1', device: { name: 'sw2', host: '192.0.2.2', status: 'up' } });
    const two = doc([port('IFA1', 4), port('IFA2', 1), other],
        [{ name: 'sw1', host: '192.0.2.1', status: 'up' }, { name: 'sw2', host: '192.0.2.2', status: 'up' }]);
    eq('every port of one device: both of its ports are judged, the other device\'s is not',
        sev(run(two, cfg([{ scope: 'host-kind', host: 'sw1', kind: LINK_FLAP_KIND, warn: 3, enabled: true }]))),
        [['if:IFA1:flap', 'warn', 4, 3, false], ['if:IFA2:flap', null, 1, 3, false]]);
    eq('every port everywhere', sev(run(two, cfg([{ scope: 'kind', kind: LINK_FLAP_KIND, warn: 3, enabled: true }]))),
        [['if:IFA1:flap', 'warn', 4, 3, false], ['if:IFA2:flap', null, 1, 3, false], ['if:IFB1:flap', 'warn', 4, 3, false]]);
    eq('a port\'s own level outranks the fleet\'s: 10 on the port, 3 everywhere, 4 drops - normal',
        sev(run(doc([port('IFA1', 4)]), cfg([{ scope: 'kind', kind: LINK_FLAP_KIND, warn: 3, enabled: true }, onPort('IFA1', 10)]))),
        [['if:IFA1:flap', null, 4, 10, false]]);
    eq('a mute on the port under a fleet level: no condition at all, so an open alert retires as source-removed',
        sev(run(doc([port('IFA1', 9), port('IFA2', 9)]),
            cfg([{ scope: 'kind', kind: LINK_FLAP_KIND, warn: 3, enabled: true }, { scope: 'code', code: 'IFA1', kind: LINK_FLAP_KIND, enabled: false }]))),
        [['if:IFA2:flap', 'warn', 9, 3, false]]);
    eq('...and the page says MUTED for it',
        resolveRuleInfo(buildOverrideIndex([{ scope: 'code', code: 'IFA1', kind: LINK_FLAP_KIND, enabled: false }]), DEFAULT_RULES, LINK_FLAP_KIND, 'IFA1', 'sw1').muted, true);
    eq('a default from ALERT_RULES_JSON (ifRules.flap) is a level everywhere, and reads as the default',
        [sev(run(doc([port('IFA1', 2)]), cfg([], { warn: 2, crit: null }))),
            resolveRuleInfo(buildOverrideIndex([]), cfg([], { warn: 2, crit: null }), LINK_FLAP_KIND, 'IFA1', 'sw1').source],
        [[['if:IFA1:flap', 'warn', 2, 2, false]], 'default']);
}

console.log('\nno evidence is frozen, never normal:');
{
    const c = cfg([{ scope: 'kind', kind: LINK_FLAP_KIND, warn: 3, enabled: true }]);
    eq('a DOWN device has stopped adding to its record: frozen, so an hour of silence cannot clear the alert',
        sev(run(doc([port('IFA1', 0)], [{ name: 'sw1', host: '192.0.2.1', status: 'down' }]), c)), [['if:IFA1:flap', null, null, null, true]]);
    eq('...down by the interface\'s own device block too, when the roster does not list it',
        sev(run(doc([port('IFA1', 0, { device: { name: 'sw1', status: 'down' } })], []), c)), [['if:IFA1:flap', null, null, null, true]]);
    eq('a TRANSIENT device that is down is quiet instead: its absence is declared not to be a fault',
        sev(run(doc([port('IFA1', 9)], [{ name: 'sw1', host: '192.0.2.1', status: 'down', transient: true }]), c)), [['if:IFA1:flap', null, null, null, false]]);
    eq('a transient device that is PRESENT still alerts', sev(run(doc([port('IFA1', 9)], [{ name: 'sw1', status: 'up', transient: true }]), c)),
        [['if:IFA1:flap', 'warn', 9, 3, false]]);
    eq('nothing of a MUTED device raises - no condition', run(doc([port('IFA1', 9)], [{ name: 'sw1', status: 'up', muted: true }]), c), []);
    eq('a port whose readings are stale, or a scan whose read of the record failed (null): frozen',
        sev(run(doc([port('IFA1', null), port('IFA2', undefined)]), c)),
        [['if:IFA1:flap', null, null, null, true], ['if:IFA2:flap', null, null, null, true]]);
    eq('a count that is no count (NaN, negative) is frozen too',
        sev(run(doc([port('IFA1', Number.NaN), port('IFA2', -1)]), c)).map((r) => (r as unknown[])[4]), [true, true]);
    eq('an interface with no code has no key: skipped', run(doc([port('IFA1', 9, { code: null })]), c), []);
}

console.log('\nthe window, in words:');
eq('sixty minutes is "the last hour"', flapUnit(60), ' in the last hour');
eq('other windows say their own length', [flapUnit(30), flapUnit(120), flapUnit(90), flapUnit(0.2)],
    [' in the last 30 min', ' in the last 2 hours', ' in the last 90 min', ' in the last 1 min']);
eq('the reading carries it', run(doc([port('IFA1', 3)]), cfg([onPort('IFA1', 3)])).length === 1
    && linkFlapConditions(doc([port('IFA1', 3)]), cfg([onPort('IFA1', 3)]), 30)[0]?.unit, ' in the last 30 min');

console.log('\nthe clear band - raised at 3 it holds at 2 and clears at 1:');
eq('the band is one drop', CLEAR_BAND[LINK_FLAP_KIND], 1);
eq('two against a level of three is inside it - held', insideClearBand(LINK_FLAP_KIND, 2, 3), true);
eq('one is past it - clears', insideClearBand(LINK_FLAP_KIND, 1, 3), false);
eq('a level of 1: NONE is never held, though the band reaches down to it', insideClearBand(LINK_FLAP_KIND, 0, 1), false);
eq('a level of 2: one is held, none clears', [insideClearBand(LINK_FLAP_KIND, 1, 2), insideClearBand(LINK_FLAP_KIND, 0, 2)], [true, false]);
eq('the zero rule is this kind\'s alone: a temperature of 0 against warn 2 is still inside its band', insideClearBand('temp', 0, 2), true);
{
    // Through the REAL machine: a port that drops about as often as its level.
    const MC: MachineConfig = { raiseScans: 2, clearScans: 2, missingScans: 3 };
    const T0 = new Date('2026-11-11T00:00:00Z');
    const c = cfg([onPort('IFA1', 3)]);
    const play = (counts: number[]): { events: string[]; last: string | null } => {
        let row: AlertRow | null = null;
        const events: string[] = [];
        counts.forEach((n, i) => {
            const cond = run(doc([port('IFA1', n)]), c)[0] as Condition;
            const r = step(row, cond, MC, new Date(T0.getTime() + i * 30_000));
            if (r.action === 'delete') { row = null; return; }
            if (r.action !== 'none') { row = r.row; if (r.event !== null) events.push(r.event); }
        });
        return { events, last: (row as AlertRow | null)?.state ?? null };
    };
    eq('3, 2, 3, 2, 3 ... (one drop ageing out as the next arrives): raised ONCE and still open',
        play([0, 1, 2, 3, 3, 2, 2, 3, 3, 2, 2, 3, 3, 2, 2]), { events: ['raise'], last: 'active' });
    eq('...and when the drops stop, it clears as the hour empties', play([3, 3, 3, 2, 2, 1, 1, 0, 0]).events, ['raise', 'clear']);
    const one = cfg([onPort('IFA1', 1)]);
    const playOne = (counts: number[]): string[] => {
        let row: AlertRow | null = null;
        const events: string[] = [];
        counts.forEach((n, i) => {
            const r = step(row, run(doc([port('IFA1', n)]), one)[0] as Condition, MC, new Date(T0.getTime() + i * 30_000));
            if (r.action === 'delete') { row = null; return; }
            if (r.action !== 'none') { row = r.row; if (r.event !== null) events.push(r.event); }
        });
        return events;
    };
    eq('at a level of 1, one drop raises and its hour passing clears - it does not hold for ever', playOne([0, 1, 1, 1, 0, 0, 0]), ['raise', 'clear']);
}

console.log('\nwhat an email says:');
{
    const alert = (value: number | null, threshold: number | null = 3) => ({
        kind: LINK_FLAP_KIND, label: 'sw1 ether1 (Cable-2) link flapping', host: 'sw1', code: 'IFA1',
        value, threshold, unit: ' in the last hour', severity: 'warn', raised_ts: 1_800_000_000, first_breach_ts: 1_800_000_000,
    }) as never;
    eq('the count, its window, the level, and that it is a floor',
        varsFor(alert(4), 'raise').detail,
        'the link dropped at least 4 times in the last hour (it raises at 3) - each a bounce between two polls, or a drop a poll saw');
    eq('one is "1 time"', varsFor(alert(1, 1), 'raise').detail.startsWith('the link dropped at least 1 time in the last hour (it raises at 1)'), true);
    eq('a clear carries the count it has fallen to', varsFor(alert(1), 'clear').reading, ' (now 1 in the last hour)');
    eq('no count: still a sentence, never "value --"', varsFor(alert(null, null), 'raise').detail, 'the link has been dropping repeatedly');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
