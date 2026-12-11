// Discards judged against the traffic on the port: the share, the rule that
// asks for it, the tiers it is set through, and the advisor's replay of it.
//
//   node tools/test-discard-share.ts
//
// The numbers of the first section are a real network's: every discard alert
// it raised in two months, with the traffic each port carried that way. The
// rule exists because nine of the eleven were big transfers losing almost
// nothing, and the test holds it to exactly that split.

import {
    evaluate, buildOverrideIndex, resolveRuleInfo, discardShare, discardsJudged,
    DISCARD_SHARE_KIND, DISCARD_FRAME_BYTES, IF_RULE_KINDS,
    type Levels, type Override, type RulesConfig, type ScanDoc, type ScanInterface,
} from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import {
    advisable, readingOf, advise, adviceLines, scanCondition, ADVISOR_IF_COLUMNS, ADVISOR_IF_TRAFFIC, SCAN_READ, SCAN_FROZEN,
    type AdvisorClock, type Readings, type Segment,
} from '../src/alerts/advisor.ts';

// An early exit without a verdict must read as FAILURE.
process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};
const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const MB = 1e6;

console.log('discards as a share of the traffic');

// --- the share ---------------------------------------------------------------------------
console.log('\nthe share, worked out from bits:');
eq('a packet is taken as a full-size frame', DISCARD_FRAME_BYTES, 1500);
eq('300.8 a second of 2,521 Mb/s is one in seven hundred', r3(discardShare(300.8, 2521 * MB)), 0.143);
eq('18.1 a second of 6.55 Mb/s is one in thirty', r3(discardShare(18.1, 6.55 * MB)), 3.21);
eq('no discards is no share, whatever the traffic', [discardShare(0, 1e9), discardShare(0, 0), discardShare(-1, 1e9)], [0, 0, 0]);
eq('discards with no traffic at all, or none known: every packet was one',
    [discardShare(5, 0), discardShare(5, null), discardShare(5, undefined), discardShare(5, NaN), discardShare(5, -3)], [100, 100, 100, 100, 100]);
eq('it never passes 100 and falls as the traffic grows',
    [1e3, 1e6, 1e9, 1e10].map((b) => r3(discardShare(50, b))), [99.834, 37.5, 0.06, 0.006]);

// --- what the rule judges ----------------------------------------------------------------
console.log('\nwhat the rule judges from one reading:');
eq('with no share asked for, the worse direction, as it always was',
    discardsJudged(3, 7, 1e9, 1e9, 0), { judged: 7, worst: 7 });
eq('a share of 0, less than 0 or a non-number asks for none',
    [0, -1, NaN].map((g) => discardsJudged(300, 0, 2.5e9, 0, g)?.judged), [300, 300, 300]);
eq('a busy direction losing little does not count; the reading still says what it lost',
    discardsJudged(300.8, 0, 2521 * MB, 1e6, 0.5), { judged: 0, worst: 300.8 });
eq('each direction is judged against its OWN traffic: in is busy, out is not',
    discardsJudged(300, 6, 2500 * MB, 1 * MB, 0.5), { judged: 6, worst: 300 });
eq('and the other way about', discardsJudged(6, 300, 1 * MB, 2500 * MB, 0.5), { judged: 6, worst: 300 });
eq('both count: the worse of the two', discardsJudged(8, 20, 1 * MB, 2 * MB, 0.5), { judged: 20, worst: 20 });
eq('exactly at the share counts', discardsJudged(10, 0, (10 / 0.005 - 10) * 12000, 0, 0.5)?.judged, 10);
eq('one direction not read is judged on the other', discardsJudged(null, 7, null, 1 * MB, 0.5), { judged: 7, worst: 7 });
eq('neither read is no reading, and a non-number is none either - the rule freezes',
    [discardsJudged(null, null, 1e9, 1e9, 0.5), discardsJudged(undefined, undefined, null, null, 0), discardsJudged(NaN, 3, 1e9, 1e9, 0.5)],
    [null, null, null]);
eq('traffic not read cannot excuse discards: they count', discardsJudged(60, 0, null, null, 0.5), { judged: 60, worst: 60 });

// --- the eleven alerts on record ---------------------------------------------------------
console.log('\nevery discard alert a real network raised in two months, replayed:');
const cfg = (share: Levels | null | undefined, overrides: Override[] = []): RulesConfig => ({
    thresholds: {},
    ifRules: {
        down: { enabled: false }, errors: { warn: 1, crit: 10 }, discards: { warn: 5, crit: 50 }, util: null,
        ...(share === undefined ? {} : { discardShare: share }),
    },
    deviceDown: { enabled: true, severity: 'crit' },
    overrides,
});
const port = (over: Partial<ScanInterface>): ScanDoc => ({
    interfaces: [{
        code: 'P1', name: 'ether1', device: { name: 'edge', host: '10.0.0.1', status: 'up' },
        adminStatus: 'up', operStatus: 'up', speedBps: 1e10,
        inBps: 1 * MB, outBps: 1 * MB, inErrorsPerSec: 0, outErrorsPerSec: 0, inDiscardsPerSec: 0, outDiscardsPerSec: 0, ...over,
    }],
});
const judge = (doc: ScanDoc, c: RulesConfig, aspect = 'discards') => {
    const k = evaluate(doc, c).find((x) => x.key === `if:P1:${aspect}`);
    return k === undefined ? 'no rule' : k.frozen ? 'frozen' : (k.severity ?? 'normal');
};
// [what it was, discards a second, traffic that way in Mb/s, the direction]
const RECORD: Array<[string, number, number, 'in' | 'out']> = [
    ['a server\'s quiet port', 6.2, 0.2, 'in'],
    ['a firewall\'s LAN port, a nightly backup', 69.8, 1543, 'out'],
    ['a firewall port, a copy', 97.3, 2553, 'out'],
    ['the same port, a copy at 2.5 Gbit/s', 300.8, 2521, 'out'],
    ['a desktop, a download', 17.8, 748, 'in'],
    ['the same download', 20.5, 748, 'in'],
    ['the same download', 15.8, 748, 'in'],
    ['the same download', 17.4, 748, 'in'],
    ['the same download, an hour on', 53.9, 757, 'in'],
    ['the firewall port, a download', 27.7, 1545, 'out'],
    ['the desktop, with nothing moving', 18.1, 6.55, 'in'],
];
const reading = ([, dps, mbps, dir]: (typeof RECORD)[number]): Partial<ScanInterface> => (dir === 'in'
    ? { inDiscardsPerSec: dps, inBps: mbps * MB } : { outDiscardsPerSec: dps, outBps: mbps * MB });
eq('as the rule was, all eleven alert - four of them critical',
    RECORD.map((x) => judge(port(reading(x)), cfg(null))),
    ['warn', 'crit', 'crit', 'crit', 'warn', 'warn', 'warn', 'warn', 'crit', 'warn', 'warn']);
eq('at half a percent, the two that traffic did not explain alert and the nine transfers do not',
    RECORD.map((x) => judge(port(reading(x)), cfg({ warn: 0.5, crit: null }))),
    ['warn', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'warn']);
eq('the shares, at most: nothing lies between 0.15% and 3%',
    RECORD.map(([, dps, mbps]) => r3(discardShare(dps, mbps * MB))),
    [27.114, 0.054, 0.046, 0.143, 0.029, 0.033, 0.025, 0.028, 0.085, 0.022, 3.21]);
eq('the shipped rule is that one: warn 5, crit 50, from half a percent of the traffic',
    [DEFAULT_RULES.ifRules.discards, DEFAULT_RULES.ifRules.discardShare], [{ warn: 5, crit: 50 }, { warn: 0.5, crit: null }]);
eq('and the shipped rules judge the record the same way',
    RECORD.map((x) => judge(port(reading(x)), { ...DEFAULT_RULES, overrides: [] })).filter((s) => s !== 'normal').length, 2);

// --- it can only take alerts away --------------------------------------------------------
console.log('\na second condition, never a second alert:');
{
    let seed = 7;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const rank = (s: string): number => (s === 'crit' ? 2 : s === 'warn' ? 1 : 0);
    let worse = 0, frozenDiffers = 0, n = 0;
    for (let i = 0; i < 4000; i++) {
        const pick = (): number | null => (rnd() < 0.08 ? null : rnd() < 0.5 ? 0 : Math.round(rnd() * 400 * 10) / 10);
        const bps = (): number | null => (rnd() < 0.05 ? null : Math.round(10 ** (rnd() * 7 + 3)));
        const doc = port({ inDiscardsPerSec: pick(), outDiscardsPerSec: pick(), inBps: bps(), outBps: bps() });
        const before = judge(doc, cfg(null)), after = judge(doc, cfg({ warn: [0.05, 0.5, 2, 20][i % 4] as number, crit: null }));
        n++;
        if ((before === 'frozen') !== (after === 'frozen')) frozenDiffers++;
        if (rank(after) > rank(before)) worse++;
    }
    eq(`${n} random readings: none is more severe with a share than without, and what froze still freezes`, [worse, frozenDiffers], [0, 0]);
}
eq('one direction under the share, the other over: the alert is the one that counts, and shows its rate',
    (({ severity, value, threshold }) => [severity, value, threshold])(
        evaluate(port({ inDiscardsPerSec: 300, inBps: 2500 * MB, outDiscardsPerSec: 6, outBps: 1 * MB }), cfg({ warn: 0.5, crit: null }))
            .find((x) => x.kind === 'if-discards')!),
    ['warn', 6, 5]);
eq('nothing counting: no alert, not frozen, and the reading still says what the port is dropping',
    (({ severity, frozen, value }) => [severity, frozen, value])(
        evaluate(port({ outDiscardsPerSec: 300.8, outBps: 2521 * MB }), cfg({ warn: 0.5, crit: null })).find((x) => x.kind === 'if-discards')!),
    [null, false, 300.8]);
eq('counters settling freeze the rule, share or none',
    [judge(port({ inDiscardsPerSec: null, outDiscardsPerSec: null }), cfg({ warn: 0.5, crit: null })),
        judge(port({ inDiscardsPerSec: null, outDiscardsPerSec: null }), cfg(null))], ['frozen', 'frozen']);
eq('errors are not judged against traffic: 20 a second at 2.5 Gbit/s is still critical',
    judge(port({ inErrorsPerSec: 20, inBps: 2500 * MB }), cfg({ warn: 0.5, crit: null }), 'errors'), 'crit');
eq('a config that says nothing of a share has none - the rule as it was',
    judge(port({ outDiscardsPerSec: 300.8, outBps: 2521 * MB }), cfg(undefined)), 'crit');

// --- the tiers ---------------------------------------------------------------------------
console.log('\nset like a level - a port, a device, everywhere:');
const big = port({ outDiscardsPerSec: 300.8, outBps: 2521 * MB });
const ov = (o: Partial<Override>): Override => ({ kind: DISCARD_SHARE_KIND, scope: 'kind', warn: null, crit: null, enabled: true, ...o } as Override);
const half = { warn: 0.5, crit: null };
eq('the default holds the big copy back', judge(big, cfg(half)), 'normal');
eq('this port set to 0: judged on its rate alone, as before',
    judge(big, cfg(half, [ov({ scope: 'code', code: 'P1', warn: 0 })])), 'crit');
eq('this port set to 0.1%: the copy at 0.14% alerts', judge(big, cfg(half, [ov({ scope: 'code', code: 'P1', warn: 0.1 })])), 'crit');
eq('another port\'s setting does not reach this one', judge(big, cfg(half, [ov({ scope: 'code', code: 'P2', warn: 0 })])), 'normal');
eq('its device set to 0', judge(big, cfg(half, [ov({ scope: 'host-kind', host: 'edge', warn: 0 })])), 'crit');
eq('everywhere set to 0', judge(big, cfg(half, [ov({ scope: 'kind', warn: 0 })])), 'crit');
eq('the port outranks its device, the device outranks everywhere',
    [judge(big, cfg(half, [ov({ scope: 'host-kind', host: 'edge', warn: 0 }), ov({ scope: 'code', code: 'P1', warn: 5 })])),
        judge(big, cfg(half, [ov({ scope: 'kind', warn: 5 }), ov({ scope: 'host-kind', host: 'edge', warn: 0 })]))],
    ['normal', 'crit']);
eq('a share row suspended is no share: the rate alone', judge(big, cfg(half, [ov({ scope: 'code', code: 'P1', enabled: false })])), 'crit');
eq('with no default, one port can still be given a share',
    [judge(big, cfg(null)), judge(big, cfg(null, [ov({ scope: 'code', code: 'P1', warn: 0.5 })]))], ['crit', 'normal']);
eq('the discards rule muted is no rule, whatever the share',
    judge(port({ inDiscardsPerSec: 18.1, inBps: 6.55 * MB }),
        cfg(half, [{ kind: 'if-discards', scope: 'code', code: 'P1', warn: null, crit: null, enabled: false } as Override])), 'no rule');
eq('the share is not an alert of its own: no condition carries its kind, and it is not among the interface rules',
    [evaluate(big, cfg(half, [ov({ scope: 'code', code: 'P1', warn: 0 })])).filter((x) => x.kind === DISCARD_SHARE_KIND).length,
        (IF_RULE_KINDS as readonly string[]).includes(DISCARD_SHARE_KIND)], [0, false]);
{
    const info = (c: RulesConfig) => {
        const i = resolveRuleInfo(buildOverrideIndex(c.overrides), c, DISCARD_SHARE_KIND, 'P1', 'edge');
        return [i.source, i.muted, i.levels?.warn ?? null];
    };
    eq('the page reads it through the same tiers: the default, a port\'s own, a suspended one, none',
        [info(cfg(half)), info(cfg(half, [ov({ scope: 'code', code: 'P1', warn: 0 })])),
            info(cfg(half, [ov({ scope: 'host-kind', host: 'edge', enabled: false })])), info(cfg(null))],
        [['default', false, 0.5], ['override', false, 0], ['host override', true, null], ['none', false, null]]);
}

// --- the advisor -------------------------------------------------------------------------
console.log('\nthe threshold advisor replays it:');
eq('it answers for the share, reading the discard columns beside the traffic',
    [advisable(DISCARD_SHARE_KIND), ADVISOR_IF_COLUMNS[DISCARD_SHARE_KIND], ADVISOR_IF_TRAFFIC[DISCARD_SHARE_KIND], ADVISOR_IF_TRAFFIC['if-discards']],
    [true, ['v4', 'v5'], ['v0', 'v1'], ['v0', 'v1']]);
eq('a discards reading under a share is what the scan judges: the rate that counts',
    [readingOf('if-discards', 300.8, 0, null, { inBps: 2521 * MB, outBps: 0, gate: 0.5 }),
        readingOf('if-discards', 18.1, 0, null, { inBps: 6.55 * MB, outBps: 0, gate: 0.5 }),
        readingOf('if-discards', 300.8, 0, null, { inBps: 2521 * MB, outBps: 0, gate: 0 }),
        readingOf('if-discards', null, null, null, { inBps: 1, outBps: 1, gate: 0.5 }),
        readingOf('if-discards', 300.8, 0, null)],
    [0, 18.1, 300.8, null, 300.8]);
{
    let seed = 11, bad = 0, n = 0;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 3000; i++) {
        const pick = (): number | null => (rnd() < 0.08 ? null : rnd() < 0.4 ? 0 : Math.round(rnd() * 200 * 10) / 10);
        const bps = (): number | null => (rnd() < 0.05 ? null : Math.round(10 ** (rnd() * 7 + 3)));
        const a = pick(), b = pick(), c = bps(), d = bps(), gate = [0, 0.05, 0.5, 5][i % 4] as number;
        const levels: Levels = { warn: 5, crit: 50 };
        const real = evaluate(port({ inDiscardsPerSec: a, outDiscardsPerSec: b, inBps: c, outBps: d }), cfg({ warn: gate, crit: null }))
            .find((x) => x.kind === 'if-discards')!;
        const v = readingOf('if-discards', a, b, null, { inBps: c, outBps: d, gate });
        const mine = scanCondition('if-discards', v === null ? SCAN_FROZEN : SCAN_READ, v, levels);
        n++;
        if (mine.severity !== real.severity || mine.frozen !== real.frozen || mine.threshold !== real.threshold) bad++;
    }
    eq(`${n} random readings under a share: severity, frozen and the line all as evaluate() has them`, bad, 0);
}
eq('the share as a reading: the larger share among the directions at the alert\'s rate, 0 when neither is',
    [r3(readingOf(DISCARD_SHARE_KIND, 18.1, 0, null, { inBps: 6.55 * MB, outBps: 0, floor: 5 }) as number),
        r3(readingOf(DISCARD_SHARE_KIND, 300.8, 6, null, { inBps: 2521 * MB, outBps: 1 * MB, floor: 5 }) as number),
        readingOf(DISCARD_SHARE_KIND, 4.9, 0, null, { inBps: 1000, outBps: 0, floor: 5 }),
        readingOf(DISCARD_SHARE_KIND, 0, 0, null, { inBps: 1e9, outBps: 1e9, floor: 5 }),
        readingOf(DISCARD_SHARE_KIND, null, null, null, { inBps: 1e9, outBps: 1e9, floor: 5 })],
    [3.21, 6.716, 0, 0, null]);
{
    // "A discard alert with the share set to g" is "the share's reading at or
    // over g", for any g above 0 - which is what lets the share be replayed
    // like a level.
    let seed = 5, bad = 0, n = 0;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 3000; i++) {
        const pick = (): number => (rnd() < 0.4 ? 0 : Math.round(rnd() * 200 * 10) / 10);
        const a = pick(), b = pick(), c = Math.round(10 ** (rnd() * 7 + 3)), d = Math.round(10 ** (rnd() * 7 + 3));
        const g = [0.05, 0.5, 5, 50][i % 4] as number;
        const alerts = judge(port({ inDiscardsPerSec: a, outDiscardsPerSec: b, inBps: c, outBps: d }), cfg({ warn: g, crit: null })) !== 'normal';
        const share = readingOf(DISCARD_SHARE_KIND, a, b, null, { inBps: c, outBps: d, floor: 5 }) as number;
        n++;
        if (alerts !== (share >= g)) bad++;
    }
    eq(`${n} random readings: a discard alert at share g is exactly that reading at or over g`, bad, 0);
}
{
    // A port polled every 30 s for a day: quiet, then a big copy for ten
    // minutes (300 a second of 2.5 Gbit/s), then, hours later, five minutes
    // of 18 a second with almost nothing moving.
    const t: number[] = [], share: Array<number | null> = [], rate: Array<number | null> = [], plain: Array<number | null> = [];
    const end = 1_800_000_000;
    for (let i = 0; i < 2880; i++) {
        const copy = i >= 1000 && i < 1020, odd = i >= 2000 && i < 2010;
        const dps = copy ? 300 : odd ? 18 : 0, bps = copy ? 2500 * MB : 6 * MB;
        t.push(end - (2880 - i) * 30);
        share.push(readingOf(DISCARD_SHARE_KIND, dps, 0, null, { inBps: bps, outBps: 0, floor: 5 }));
        rate.push(readingOf('if-discards', dps, 0, null, { inBps: bps, outBps: 0, gate: 0.5 }));
        plain.push(readingOf('if-discards', dps, 0, null, { inBps: bps, outBps: 0, gate: 0 }));
    }
    const clock: AdvisorClock = { pollS: 30, scanS: 30, raiseScans: 2, clearScans: 2, transient: false, endS: end, down: [] };
    const text = (lines: Segment[][]): string[] => lines.map((l) => l.map((s) => (typeof s === 'string' ? s : '<t>')).join(''));
    const count = (r: Array<number | null>, kind: string, levels: Levels): number | null =>
        advise({ t, v: r } as Readings, kind, null, levels, clock)?.outcome?.alerts ?? null;
    eq('the discards level, replayed under the port\'s share: one alert where the rate alone gave two',
        [count(rate, 'if-discards', { warn: 5, crit: 50 }), count(plain, 'if-discards', { warn: 5, crit: 50 })], [1, 2]);
    eq('the share itself, replayed: at half a percent one alert, at the smallest share there is both, at 5% none',
        [count(share, DISCARD_SHARE_KIND, { warn: 0.5, crit: null }), count(share, DISCARD_SHARE_KIND, { warn: Number.MIN_VALUE, crit: null }),
            count(share, DISCARD_SHARE_KIND, { warn: 5, crit: null })], [1, 2, 0]);
    const said = text(adviceLines(advise({ t, v: share } as Readings, DISCARD_SHARE_KIND, null, { warn: 0.5, crit: null }, clock)!));
    eq('said in words that fit one number and no severity',
        [said[0]?.startsWith('This interface\'s discards as a share of its traffic (where they reached the alert\'s rate), last 24 h'),
            said.some((l) => l.startsWith('Counting discards from 0.5% of the traffic: 1 alert in that time')),
            said.some((l) => /\bwarn\b|\bcrit\b/.test(l))],
        [true, true, false]);
    const zero = advise({ t, v: share } as Readings, DISCARD_SHARE_KIND, null, { warn: 0, crit: null }, clock)!;
    eq('a share of 0 is said as every discard counting',
        text(adviceLines({ ...zero, outcome: { ...zero.outcome!, warn: 0 } })).some((l) => l.startsWith('Counting every discard, whatever the traffic:')), true);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
