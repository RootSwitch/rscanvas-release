// The log-rate rule (src/alerts/lograte.ts), offline: the rule, the reading
// it is judged on, its clear band through the REAL machine, the replay tool
// that runs both over a sender's history, and the words an email carries.
//
//   node tools/test-lograte.ts
//
// SLICE-LOG-RATE-PLAN.md step 3 (rulings 2, 3, 4 and 12, 2026-11-12): a
// level in lines the operator sets, over five minutes, on a device or
// everywhere, clearing under 80% of it - and no level shipped, so nothing
// raises until one is set.

import {
    logRateConditions, logRateKey, logRateUnit, logRateRule, logRateWindow, windowLines, LOG_RATE_KIND,
} from '../src/alerts/lograte.ts';
import {
    resolveRuleInfo, buildOverrideIndex, BOOL_RULE_KINDS,
    type Condition, type Override, type RulesConfig, type ScanDevice, type ScanDoc,
} from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import { insideClearBand, CLEAR_BAND, CLEAR_BELOW_PCT } from '../src/alerts/hysteresis.ts';
import { step, type AlertRow, type MachineConfig } from '../src/alerts/machine.ts';
import { varsFor } from '../src/alerts/templates.ts';
import { replay, readingAt, parseCounts, REPLAY_DEFAULTS, type ReplayOptions } from './replay-log-rate.ts';

const { ALERT_WORDS } = await import('../public/wall-logic.js' as string) as { ALERT_WORDS: Record<string, string> };

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (l: string, got: unknown, want: unknown): void => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; console.log(`  ok   ${l}`); } else { fail++; console.log(`  FAIL ${l}\n       got  ${g}\n       want ${w}`); }
};

const WINDOW = 5;
const dev = (name: string, lines: number | null | undefined, over: Partial<ScanDevice> = {}): ScanDevice =>
    ({ name, host: `192.0.2.${name.length}`, status: 'up', logLines: lines, ...over });
const doc = (...devices: ScanDevice[]): ScanDoc => ({ devices, interfaces: [], metrics: [] });
const cfg = (overrides: Override[], logRate: RulesConfig['logRate'] = null): RulesConfig =>
    ({ ...DEFAULT_RULES, logRate, overrides });
const onDevice = (host: string, warn: number | null, crit: number | null = null): Override =>
    ({ scope: 'host-kind', host, kind: LOG_RATE_KIND, warn, crit, enabled: true });
const everywhere = (warn: number | null, crit: number | null = null): Override =>
    ({ scope: 'kind', kind: LOG_RATE_KIND, warn, crit, enabled: true });
const sev = (cs: Condition[]): unknown[] => cs.map((c) => [c.key, c.severity, c.value, c.threshold, c.frozen]);
const run = (d: ScanDoc, c: RulesConfig): Condition[] => logRateConditions(d, c, WINDOW);

console.log('how much a device logs (SLICE-LOG-RATE-PLAN.md step 3)\n');

console.log('a level, not a switch - and none shipped:');
eq('it is not a yes/no rule', BOOL_RULE_KINDS.has(LOG_RATE_KIND), false);
eq('the shipped rules carry no level for it', DEFAULT_RULES.logRate, null);
eq('OFF by default: fifty thousand lines in five minutes raise nothing until a level is set',
    run(doc(dev('fw', 50_000)), DEFAULT_RULES), []);
eq('the page reads it as off, from no row and no default',
    [resolveRuleInfo(buildOverrideIndex([]), DEFAULT_RULES, LOG_RATE_KIND, null, 'fw'), logRateRule(buildOverrideIndex([]), DEFAULT_RULES, 'fw')],
    [{ source: 'none', muted: false, levels: null }, { levels: null, source: 'none', muted: false }]);

console.log('\na level on the device:');
{
    const c = cfg([onDevice('fw', 500)]);
    const [at] = run(doc(dev('fw', 500)), c);
    eq('500 lines against warn 500: a warn, with its count, its level, its key and its words', at, {
        key: 'lograte:fw', kind: 'log-rate', host: 'fw', code: null,
        label: 'fw log rate', unit: ' in the last 5 minutes',
        severity: 'warn', frozen: false, value: 500, threshold: 500,
    });
    eq('the key is the device\'s, beside its ping-loss one', logRateKey('fw'), 'lograte:fw');
    eq('499 is under it: severity null WITH its count and the level, so an open alert can clear',
        sev(run(doc(dev('fw', 499)), c)), [['lograte:fw', null, 499, 500, false]]);
    eq('no lines at all is a reading of zero, not an absence', sev(run(doc(dev('fw', 0)), c)), [['lograte:fw', null, 0, 500, false]]);
    eq('a device with no level beside it emits nothing', sev(run(doc(dev('fw', 9000), dev('sw1', 9000)), c)),
        [['lograte:fw', 'warn', 9000, 500, false]]);
    eq('the page reads the device\'s own level',
        [resolveRuleInfo(buildOverrideIndex(c.overrides), c, LOG_RATE_KIND, null, 'fw'), logRateRule(buildOverrideIndex(c.overrides), c, 'fw').levels],
        [{ source: 'host override', muted: false, levels: { warn: 500, crit: null } }, { warn: 500, crit: null }]);
}

console.log('\nwarn and crit:');
{
    const c = cfg([onDevice('fw', 500, 2000)]);
    eq('2,000 is crit, judged against the crit level; 1,999 is warn against the warn',
        [sev(run(doc(dev('fw', 2000)), c)), sev(run(doc(dev('fw', 1999)), c))],
        [[['lograte:fw', 'crit', 2000, 2000, false]], [['lograte:fw', 'warn', 1999, 500, false]]]);
    eq('a crit level alone: under it is normal, and the level shown is the crit',
        sev(run(doc(dev('fw', 1500)), cfg([onDevice('fw', null, 2000)]))), [['lograte:fw', null, 1500, 2000, false]]);
    eq('a level of 1 - any line at all, for a device that should be silent - raises on one',
        sev(run(doc(dev('fw', 1)), cfg([onDevice('fw', 1)]))), [['lograte:fw', 'warn', 1, 1, false]]);
}

console.log('\non a device and everywhere, the narrower outranking the wider:');
{
    const two = doc(dev('fw', 600), dev('sw1', 600), dev('core', 10));
    eq('on one device: it is judged, the others are not', sev(run(two, cfg([onDevice('fw', 500)]))), [['lograte:fw', 'warn', 600, 500, false]]);
    eq('everywhere: every device is judged, in name order',
        sev(run(two, cfg([everywhere(500)]))),
        [['lograte:core', null, 10, 500, false], ['lograte:fw', 'warn', 600, 500, false], ['lograte:sw1', 'warn', 600, 500, false]]);
    eq('a device\'s own level outranks the fleet\'s: 2,000 on the firewall, 500 everywhere, 600 lines - normal',
        sev(run(doc(dev('fw', 600)), cfg([everywhere(500), onDevice('fw', 2000)]))), [['lograte:fw', null, 600, 2000, false]]);
    const offOne: Override[] = [everywhere(500), { scope: 'host-kind', host: 'fw', kind: LOG_RATE_KIND, enabled: false }];
    eq('off for one device under a fleet level: no condition at all, so an open alert retires as source-removed',
        sev(run(doc(dev('fw', 9000), dev('sw1', 9000)), cfg(offOne))), [['lograte:sw1', 'warn', 9000, 500, false]]);
    eq('...and the page says so for it, and still knows the fleet\'s level',
        [logRateRule(buildOverrideIndex(offOne), cfg(offOne), 'fw'), logRateRule(buildOverrideIndex(offOne), cfg(offOne), 'sw1')],
        [{ levels: null, source: 'host override', muted: true }, { levels: { warn: 500, crit: null }, source: 'kind override', muted: false }]);
    eq('a default from ALERT_RULES_JSON (logRate) is a level everywhere, and reads as the default',
        [sev(run(doc(dev('fw', 700)), cfg([], { warn: 700, crit: null }))),
            resolveRuleInfo(buildOverrideIndex([]), cfg([], { warn: 700, crit: null }), LOG_RATE_KIND, null, 'fw').source],
        [[['lograte:fw', 'warn', 700, 700, false]], 'default']);
}

console.log('\na level of nothing is not a level:');
{
    eq('warn 0 everywhere would be met by every device that never logs: read as no level, nothing raises',
        run(doc(dev('fw', 0), dev('sw1', 40)), cfg([everywhere(0)])), []);
    eq('...the page reads it as none too', logRateRule(buildOverrideIndex([everywhere(0)]), cfg([everywhere(0)]), 'fw').levels, null);
    eq('warn 0 with crit 100: the crit stands alone', sev(run(doc(dev('fw', 50), dev('sw1', 100)), cfg([everywhere(0, 100)]))),
        [['lograte:fw', null, 50, 100, false], ['lograte:sw1', 'crit', 100, 100, false]]);
    eq('a negative level, and one that is no number: none',
        [run(doc(dev('fw', 5)), cfg([everywhere(-3)])), run(doc(dev('fw', 5)), cfg([everywhere(Number.NaN)]))], [[], []]);
    eq('a level under 1 line is none; 1 is the least', [run(doc(dev('fw', 5)), cfg([everywhere(0.5)])).length, run(doc(dev('fw', 5)), cfg([everywhere(1)])).length], [0, 1]);
}

console.log('\nthe lines are their own evidence:');
{
    const c = cfg([everywhere(500)]);
    eq('a DOWN device is still judged - a firewall under attack may be the one that stopped answering SNMP',
        sev(run(doc(dev('fw', 3000, { status: 'down' })), c)), [['lograte:fw', 'warn', 3000, 500, false]]);
    eq('...and a down device that has gone quiet reads normal, so its alert clears', sev(run(doc(dev('fw', 0, { status: 'down' })), c)),
        [['lograte:fw', null, 0, 500, false]]);
    eq('a transient device is judged like any other: what it sends is not its absence',
        sev(run(doc(dev('fw', 3000, { status: 'down', transient: true })), c)), [['lograte:fw', 'warn', 3000, 500, false]]);
    eq('nothing of a MUTED device raises - no condition', run(doc(dev('fw', 3000, { muted: true })), c), []);
    eq('a scan whose read of the counts failed (null), or never happened: frozen, never normal',
        sev(run(doc(dev('fw', null), dev('sw1', undefined)), c)), [['lograte:fw', null, null, null, true], ['lograte:sw1', null, null, null, true]]);
    eq('a count that is no count (NaN, negative) is frozen too',
        sev(run(doc(dev('fw', Number.NaN), dev('sw1', -1)), c)).map((r) => (r as unknown[])[4]), [true, true]);
    eq('a device with no name has no key: skipped', run({ devices: [{ host: '192.0.2.9', logLines: 9000 }, { name: '', logLines: 9000 }] }, c), []);
    eq('the roster is left in the order it came in', (() => {
        const d = doc(dev('sw1', 1), dev('fw', 1));
        run(d, c);
        return (d.devices ?? []).map((x) => x.name);
    })(), ['sw1', 'fw']);
}

console.log('\none alert an address:');
{
    const at = (name: string, lines: number | null, over: Partial<ScanDevice> = {}): ScanDevice =>
        ({ name, host: '198.51.100.7', status: 'up', logLines: lines, ...over });
    const c = cfg([everywhere(500)]);
    const [one, ...rest] = run(doc(at('edge-b', 900), at('edge-a', 900)), c);
    eq('two devices behind one address read one count: ONE alert, on the first by name, whatever order they came in',
        [one?.key, rest.length], ['lograte:edge-a', 0]);
    eq('...and it says the address is shared', one?.label, 'edge-a log rate (its address, 198.51.100.7, is shared with 1 other device)');
    eq('three of them: "2 other devices"', run(doc(at('c', 900), at('a', 900), at('b', 900)), c)[0]?.label,
        'a log rate (its address, 198.51.100.7, is shared with 2 other devices)');
    eq('the first being muted, the next carries it', sev(run(doc(at('edge-a', 900, { muted: true }), at('edge-b', 900)), c)),
        [['lograte:edge-b', 'warn', 900, 500, false]]);
    eq('the first being turned off by its own row, the next carries it',
        sev(run(doc(at('edge-a', 900), at('edge-b', 900)),
            cfg([everywhere(500), { scope: 'host-kind', host: 'edge-a', kind: LOG_RATE_KIND, enabled: false }]))),
        [['lograte:edge-b', 'warn', 900, 500, false]]);
    eq('a level on the second alone: the second carries it, by its own level',
        sev(run(doc(at('edge-a', 900), at('edge-b', 900)), cfg([onDevice('edge-b', 800)]))), [['lograte:edge-b', 'warn', 900, 800, false]]);
    eq('each device\'s level is its own: the first by name carries the alert, by ITS level',
        sev(run(doc(at('edge-a', 900), at('edge-b', 900)), cfg([everywhere(500), onDevice('edge-a', 2000)]))), [['lograte:edge-a', null, 900, 2000, false]]);
    eq('devices at their own addresses each carry their own', run(doc(dev('fw', 900), dev('sw1', 900)), c).map((x) => x.label),
        ['fw log rate', 'sw1 log rate']);
    eq('devices with no address on record are not taken for one another',
        run({ devices: [{ name: 'a', logLines: 900 }, { name: 'b', logLines: 900 }] }, c).map((x) => x.key), ['lograte:a', 'lograte:b']);
}

console.log('\nthe window, in words:');
eq('five minutes', logRateUnit(5), ' in the last 5 minutes');
eq('other windows say their own length; one is "the last minute"', [logRateUnit(1), logRateUnit(10), logRateUnit(4.6)],
    [' in the last minute', ' in the last 10 minutes', ' in the last 5 minutes']);
eq('a window is a whole number of minutes, one at least', [logRateWindow(5), logRateWindow(0), logRateWindow(-2), logRateWindow(Number.NaN), logRateWindow(2.4)],
    [5, 1, 1, 1, 2]);
eq('the reading carries it', logRateConditions(doc(dev('fw', 3)), cfg([onDevice('fw', 3)]), 10)[0]?.unit, ' in the last 10 minutes');

console.log('\nthe last five minutes, from counts kept by the minute:');
eq('as a minute turns: the four whole minutes and ALL of the one before - five minutes', windowLines(400, 100, 0), 500);
eq('half way through: this minute so far, four whole, and half of the oldest', windowLines(450, 100, 30), 500);
eq('at its end: none of the oldest is left inside', windowLines(500, 100, 60), 500);
{
    // A sender at a steady 100 lines a minute: `whole` grows through the
    // minute as its lines arrive, and the share of the oldest shrinks.
    const steady = [0, 7, 15, 29.5, 30, 45, 59, 60].map((s) => windowLines(400 + 100 * s / 60, 100, s));
    eq('a STEADY sender reads the same number all the way round the clock', steady, [500, 500, 500, 500, 500, 500, 500, 500]);
    const wholeMinutesOnly = [0, 30, 59].map((s) => Math.round(400 + 100 * s / 60));
    eq('...where the whole minutes alone would swing from 80% of it to all of it, every minute', wholeMinutesOnly, [400, 450, 498]);
}
eq('a burst in the minute in progress counts in full, at once', windowLines(2714 + 68, 17, 20), 2793);
eq('a burst in the oldest minute falls away across that minute', [0, 15, 30, 45, 60].map((s) => windowLines(68, 2714, s)), [2782, 2104, 1425, 747, 68]);
eq('a whole number of lines, always', [windowLines(10, 1, 40), windowLines(0, 4, 45), windowLines(0, 9, 40)], [10, 1, 3]);
eq('what is no count is nothing, and the clock is kept inside its minute',
    [windowLines(Number.NaN, 5, 0), windowLines(7, Number.NaN, 0), windowLines(-4, -4, 0), windowLines(7, 60, -5), windowLines(7, 60, 75), windowLines(7, 60, Number.NaN)],
    [5, 7, 0, 67, 7, 67]);

console.log('\nthe clear band - raised at 500 it holds down to 400 and clears under it:');
eq('the band is a share of the level: 80%', CLEAR_BELOW_PCT[LOG_RATE_KIND], 80);
eq('...and not an amount as well', CLEAR_BAND[LOG_RATE_KIND], undefined);
eq('400 against a level of 500 is inside it - held; 399 is under it - clears', [insideClearBand(LOG_RATE_KIND, 400, 500), insideClearBand(LOG_RATE_KIND, 399, 500)], [true, false]);
eq('the band moves with the level: at 2,000 it holds to 1,600; at 40 to 32',
    [insideClearBand(LOG_RATE_KIND, 1600, 2000), insideClearBand(LOG_RATE_KIND, 1599, 2000), insideClearBand(LOG_RATE_KIND, 32, 40), insideClearBand(LOG_RATE_KIND, 31, 40)],
    [true, false, true, false]);
eq('a level of 1: none clears', insideClearBand(LOG_RATE_KIND, 0, 1), false);
{
    // The edge is exactly four fifths, for every level: the least count held
    // is the least whole number at or over 80% of it, in whole-number sums.
    let wrong = 0;
    for (let level = 1; level <= 5000; level++) {
        const least = Math.floor((level * 4 + 4) / 5);
        if (!insideClearBand(LOG_RATE_KIND, least, level) || insideClearBand(LOG_RATE_KIND, least - 1, level)) wrong++;
    }
    eq('exactly four fifths at every level from 1 to 5,000', wrong, 0);
}
eq('no reading, or no level, is never held', [insideClearBand(LOG_RATE_KIND, null, 500), insideClearBand(LOG_RATE_KIND, 450, null)], [false, false]);
eq('the kinds with a fixed band keep it: a temperature two under its line is held, three is not',
    [insideClearBand('temp', 43, 45), insideClearBand('temp', 42, 45), insideClearBand('if-flap', 2, 3), insideClearBand('if-errors', 0.9, 1)],
    [true, false, true, false]);

const MC: MachineConfig = { raiseScans: 2, clearScans: 2, missingScans: 3 };
const T0 = new Date('2026-11-12T00:00:00Z');
const play = (c: RulesConfig, counts: number[]): { events: string[]; last: string | null } => {
    let row: AlertRow | null = null;
    const events: string[] = [];
    counts.forEach((n, i) => {
        const r = step(row, run(doc(dev('fw', n)), c)[0] as Condition, MC, new Date(T0.getTime() + i * 30_000));
        if (r.action === 'delete') { row = null; return; }
        if (r.action !== 'none') { row = r.row; if (r.event !== null) events.push(r.event); }
    });
    return { events, last: (row as AlertRow | null)?.state ?? null };
};
{
    const c = cfg([onDevice('fw', 500)]);
    eq('through the real machine - a sender wobbling about its level (520, 480, 510, 470 ...): raised ONCE and still open',
        play(c, [84, 520, 510, 480, 470, 520, 480, 505, 430, 499, 520, 460]), { events: ['raise'], last: 'active' });
    eq('one scan over the level is not an alert: it never raised', play(c, [84, 900, 84, 84]), { events: [], last: null });
    eq('a burst and its passing: one raise, one clear', play(c, [84, 2800, 2850, 2790, 1400, 420, 410, 96, 84]).events, ['raise', 'clear']);
    eq('settled inside the band it stays open; under it, it clears', [play(c, [600, 600, 450, 450, 450, 450]).last, play(c, [600, 600, 450, 399, 399]).last],
        ['active', 'cleared']);
    eq('a warn that passes the crit level escalates once, and stays crit as it falls back',
        play(cfg([onDevice('fw', 500, 2000)]), [600, 600, 2100, 1900, 2100, 1900, 600]), { events: ['raise', 'escalate'], last: 'active' });
    eq('a crit level alone: raised at 2,000 it holds at 1,600 and clears at 1,599',
        [play(cfg([onDevice('fw', null, 2000)]), [2100, 2100, 1600, 1600]).last, play(cfg([onDevice('fw', null, 2000)]), [2100, 2100, 1599, 1599]).last],
        ['active', 'cleared']);
    eq('with a warn under it, a crit that falls back is still the warn it also is: open until it is under THAT',
        [play(cfg([onDevice('fw', 500, 2000)]), [2100, 2100, 1599, 1599, 700]).last, play(cfg([onDevice('fw', 500, 2000)]), [2100, 2100, 1599, 300, 300]).last],
        ['active', 'cleared']);
}

console.log('\nthe replay (tools/replay-log-rate.ts) - the rule and the machine over a sender\'s history:');
{
    const O = (over: Partial<ReplayOptions>): ReplayOptions => ({ ...REPLAY_DEFAULTS, ...over });
    const DAY = 1_800_000_000 - (1_800_000_000 % 60);
    const steady = (perBin: number, minutes: number): Map<number, number> => {
        const m = new Map<number, number>();
        for (let t = 0; t < minutes * 60; t += 10) m.set(DAY + t, perBin);
        return m;
    };
    eq('a bin\'s lines are read once they would have been written, not before',
        [readingAt(new Map([[DAY, 50]]), DAY + 9, O({})), readingAt(new Map([[DAY, 50]]), DAY + 10, O({}))], [0, 50]);
    eq('...and a slower writer shows them later', [readingAt(new Map([[DAY, 50]]), DAY + 29, O({ flushS: 30 })), readingAt(new Map([[DAY, 50]]), DAY + 30, O({ flushS: 30 }))], [0, 50]);
    eq('they stay in the reading for five minutes, and fall away over the sixth',
        [4 * 60 + 59, 5 * 60, 5 * 60 + 30, 6 * 60].map((s) => readingAt(new Map([[DAY, 60]]), DAY + s, O({}))), [60, 60, 30, 0]);
    {
        // 100 lines a minute against a level of 480: the reading sits a few
        // lines under 500 (the writer is up to ten seconds behind), so it
        // raises once and never clears. With whole minutes alone it would
        // read 400 just after every minute turned.
        const got = replay(steady(100 / 6, 60), DAY, DAY + 3600, O({ warn: 480 }));
        eq('a steady sender over its level: raised once, in the first five minutes, and still open an hour on',
            [got.length, got[0]?.clearedAt, (got[0]?.raisedAt ?? 0) - DAY < 6 * 60], [1, null, true]);
        eq('...and one steadily under its level never raises', replay(steady(100 / 6, 60), DAY, DAY + 3600, O({ warn: 520 })), []);
    }
    {
        // Quiet (17 a minute), then one minute of 2,700 lines at 20:00.
        const m = steady(17 / 6, 60);
        for (let t = 20 * 60; t < 21 * 60; t += 10) m.set(DAY + t, 450);
        const [one, ...more] = replay(m, DAY, DAY + 3600, O({ warn: 500 }));
        eq('a one-minute burst: ONE raise and ONE clear', [more.length, one !== undefined && one.clearedAt !== null], [0, true]);
        eq('raised within two scans of crossing the level (it crosses in the burst\'s second ten seconds)',
            one !== undefined && one.raisedAt - (DAY + 20 * 60 + 10) <= 2 * 30 + 10, true);
        eq('cleared within the window and two scans of the burst ending',
            one !== undefined && one.clearedAt !== null && one.clearedAt - (DAY + 21 * 60) <= 5 * 60 + 2 * 30 + 10, true);
        eq('its peak is the burst and the quiet around it', one !== undefined && one.peak >= 2700 && one.peak <= 2800, true);
        eq('at a level above the burst nothing raises', replay(m, DAY, DAY + 3600, O({ warn: 3000 })), []);
        const [esc] = replay(m, DAY, DAY + 3600, O({ warn: 500, crit: 2000 }));
        eq('with a crit level it is passing: one incident, crit by the end, still one clear',
            [esc?.severity, esc !== undefined && esc.clearedAt !== null, replay(m, DAY, DAY + 3600, O({ warn: 500, crit: 2000 })).length], ['crit', true, 1]);
        eq('no level, no incidents - and none of the readings is judged', replay(m, DAY, DAY + 3600, O({})), []);
        // A second burst twenty minutes after the first: the first incident
        // is over, so this is a new one, raised afresh.
        for (let t = 40 * 60; t < 41 * 60; t += 10) m.set(DAY + t, 450);
        const two = replay(m, DAY, DAY + 3600, O({ warn: 500 }));
        eq('two bursts twenty minutes apart: two incidents, each raised and each cleared',
            [two.length, two.every((i) => i.clearedAt !== null), (two[1]?.raisedAt ?? 0) > (two[0]?.clearedAt ?? Infinity)], [2, true, true]);
    }
    {
        // Three minutes of it: raised in the first, and the most it reached
        // comes two minutes later.
        const m = steady(17 / 6, 60);
        for (let t = 20 * 60; t < 23 * 60; t += 10) m.set(DAY + t, 450);
        const [long] = replay(m, DAY, DAY + 3600, O({ warn: 500 }));
        eq('a longer burst: raised early in it, and the peak is what it reached after, not what it raised at',
            long !== undefined && long.raisedValue < 3000 && long.peak >= 8100 && long.peak <= 8200, true);
    }
    const parsed = parseCounts('1800000000,5\n1800000010,7\n\n# a comment\n1800000020 | 9\n1800000050,1\n1800000010,3\n');
    eq('counts are read from "epoch,count" rows, a repeated bin summed, anything else skipped',
        [[...parsed.bins.entries()], parsed.binS, parsed.fromS, parsed.toS],
        [[[1800000000, 5], [1800000010, 10], [1800000020, 9], [1800000050, 1]], 10, 1800000000, 1800000060]);
}

console.log('\nwhat an email says:');
{
    const alert = (value: number | null, threshold: number | null = 500) => ({
        kind: LOG_RATE_KIND, label: 'fw-edge log rate', host: 'fw-edge', code: null,
        value, threshold, unit: ' in the last 5 minutes', severity: 'warn', raised_ts: 1_800_000_000, first_breach_ts: 1_800_000_000,
    }) as never;
    eq('the count, its window and the level', varsFor(alert(2847), 'raise').detail, 'sent 2,847 log lines in the last 5 minutes - it raises at 500');
    eq('thousands are grouped in the level too', varsFor(alert(21_500, 20_000), 'raise').detail, 'sent 21,500 log lines in the last 5 minutes - it raises at 20,000');
    eq('one is "1 log line"', varsFor(alert(1, 1), 'raise').detail, 'sent 1 log line in the last 5 minutes - it raises at 1');
    eq('a clear carries the count it has fallen to, grouped the same way',
        [varsFor(alert(96), 'clear').reading, varsFor(alert(7302, 10_000), 'clear').reading],
        [' (now 96 in the last 5 minutes)', ' (now 7,302 in the last 5 minutes)']);
    eq('no count: still a sentence, never "value --"', varsFor(alert(null, null), 'raise').detail, 'sending more log lines than its level');
    eq('a wall names it in two words', ALERT_WORDS[LOG_RATE_KIND], 'log rate');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
