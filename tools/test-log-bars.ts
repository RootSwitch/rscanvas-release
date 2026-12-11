// The Logs page's bars, offline (SLICE-LOG-RATE-PLAN.md step 1).
//
//   node tools/test-log-bars.ts
//
// The bars are the search's own count, grouped by time. What can go wrong
// without a database is the arithmetic around that statement, and each piece
// of it is here: how wide a bar is for a window, where its edges fall, that
// the frame covers every instant the search does and no other, that empty
// time is a zero and not a missing bar, and that the page's half - the spans
// it draws, the bar under a pointer, the window a drag picks - agrees with
// the server's. The statement itself against real rows is the scratch
// database's (tools/test-scratch-db.ts).

import {
    BAR_WIDTHS_S, MAX_BARS, barSeconds, barFrame, barStartMs, fillBars, parseTzMin,
} from '../src/search/bars.ts';
import { buildWhere, type TrgmCoverageDay } from '../src/store/ops.ts';

const { barSpans, barAt, barRange, barWidthWords } = await import('../public/charts.js' as string) as {
    barSpans: (b: { fromMs: number; toMs: number; startMs: number; sec: number; counts: number[] }) =>
        Array<{ i: number; t0: number; t1: number; n: number }>;
    barAt: (spans: Array<{ t0: number; t1: number }>, tMs: number) => number;
    barRange: (spans: Array<{ t0: number; t1: number }>, a: number, b: number) => { fromMs: number; toMs: number } | null;
    barWidthWords: (sec: number) => string;
};

let pass = 0;
let fail = 0;
const eq = (l: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${l}`); }
    else { fail++; console.log(`  FAIL ${l} - got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); }
};

const H = 3_600_000;
const D = 24 * H;
const at = (iso: string): Date => new Date(iso);

console.log('the bars over the Logs page\n');

console.log('how wide a bar is');
eq('one minute is cut by the second', barSeconds(60_000), 1);
eq('2 minutes is still by the second (120 bars)', barSeconds(120_000), 1);
eq('a second past 2 minutes is by 5 seconds', barSeconds(121_000), 5);
eq('10 minutes by 5 seconds', barSeconds(10 * 60_000), 5);
eq('15 minutes - the logs around an alert - by 15 seconds', barSeconds(15 * 60_000), 15);
eq('30 minutes by 15 seconds', barSeconds(30 * 60_000), 15);
eq('a second past 30 minutes is by the minute', barSeconds(30 * 60_000 + 1000), 60);
eq('2 hours is still by the minute (120 bars)', barSeconds(2 * H), 60);
eq('a second past 2 hours is by 5 minutes', barSeconds(2 * H + 1000), 300);
eq('10 hours by 5 minutes', barSeconds(10 * H), 300);
eq('24 hours by 15 minutes', barSeconds(24 * H), 900);
eq('30 hours by 15 minutes', barSeconds(30 * H), 900);
eq('7 days by 3 hours', barSeconds(7 * D), 10_800);
eq('5 days by the hour', barSeconds(5 * D), 3600);
eq('14 days, the shipped ceiling, by 3 hours', barSeconds(14 * D), 10_800);
eq('a ceiling raised to 30 days by 6 hours', barSeconds(30 * D), 21_600);
eq('120 days by the day', barSeconds(120 * D), 86_400);
eq('past every listed width: whole days, as many as it takes', barSeconds(300 * D), 3 * 86_400);
eq('a window of no length still has a width', barSeconds(0), 1);
{
    let worst = 0;
    let unsorted = 0;
    for (let i = 1; i < BAR_WIDTHS_S.length; i++) if (BAR_WIDTHS_S[i]! <= BAR_WIDTHS_S[i - 1]!) unsorted++;
    // Every span from a second to 400 days, in uneven steps, in three zones.
    for (let span = 1000; span <= 400 * D; span = Math.ceil(span * 1.013) + 791) {
        for (const tz of [0, -360, 345]) {
            const from = at('2026-11-07T19:53:41.250Z');
            const f = barFrame(from, new Date(from.getTime() + span), tz);
            if (f.count > worst) worst = f.count;
        }
    }
    eq('the widths are listed narrowest first', unsorted, 0);
    eq(`no window is cut into more than ${MAX_BARS} whole bars and a part one`, worst <= MAX_BARS + 1, true);
}

console.log('\nwhere the edges fall');
{
    // 13:17:23 to 14:17:23 in a zone six hours behind UTC.
    const f = barFrame(at('2026-11-12T19:17:23Z'), at('2026-11-12T20:17:23Z'), -360);
    eq('an hour is cut by the minute', f.sec, 60);
    eq('the first bar starts on the minute before the window does', new Date(barStartMs(f, 0)).toISOString(), '2026-11-12T19:17:00.000Z');
    eq('61 bars: 59 whole minutes and a part one at each end', f.count, 61);
    eq('the last bar starts on the minute the window ends in', new Date(barStartMs(f, f.count - 1)).toISOString(), '2026-11-12T20:17:00.000Z');
}
{
    const f = barFrame(at('2026-11-12T19:17:00Z'), at('2026-11-12T20:17:00Z'), -360);
    eq('a window that ends on an edge has no bar past it (the end is exclusive)', f.count, 60);
}
{
    // 24 hours by 15 minutes, in a zone 5:45 ahead: edges on the local quarter hour.
    const f = barFrame(at('2026-11-11T02:10:00Z'), at('2026-11-12T02:10:00Z'), 345);
    const local = new Date(barStartMs(f, 0) + 345 * 60_000).toISOString().slice(11, 16);
    eq('15-minute bars start on the quarter hour of the zone asked for', local, '07:45');
}
{
    // 3 days by the hour, in a zone 5:30 ahead: UTC edges would fall on the half hour.
    const f = barFrame(at('2026-11-09T04:00:00Z'), at('2026-11-12T04:00:00Z'), 330);
    const local = new Date(barStartMs(f, 1) + 330 * 60_000).toISOString().slice(14, 19);
    eq('hour bars start on the hour of the zone, not of UTC', local, '00:00');
    const utc = barFrame(at('2026-11-09T04:00:00Z'), at('2026-11-12T04:00:00Z'), 0);
    eq('and with no zone given, on the hour of UTC', new Date(barStartMs(utc, 0)).toISOString().slice(14, 19), '00:00');
}
{
    // 14 days by 3 hours, six hours behind UTC: local midnight is an edge.
    const f = barFrame(at('2026-10-29T15:00:00Z'), at('2026-11-12T15:00:00Z'), -360);
    let midnight = 0;
    for (let i = 0; i < f.count; i++) {
        if (new Date(barStartMs(f, i) - 360 * 60_000).toISOString().slice(11, 19) === '00:00:00') midnight++;
    }
    eq('3-hour bars put an edge on each local midnight', midnight, 14);
}

console.log('\nthe frame covers what the search covers, and nothing else');
{
    // The statement's own arithmetic, in the same words: floor((epoch + off) / sec).
    const bucket = (ms: number, tzMin: number, sec: number): number => Math.floor((ms / 1000 + tzMin * 60) / sec);
    let outside = 0;
    let unused = 0;
    let seed = 20261112;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let k = 0; k < 400; k++) {
        const tz = [-720, -360, 0, 60, 330, 345, 840][Math.floor(rnd() * 7)]!;
        const from = at('2026-11-01T00:00:00Z').getTime() + Math.floor(rnd() * 10 * D);
        const to = from + 1 + Math.floor(rnd() * 14 * D);
        const f = barFrame(new Date(from), new Date(to), tz);
        // The first and last instants the search can match, and some between.
        for (const ms of [from, to - 0.001, from + (to - from) * rnd(), from + (to - from) * rnd()]) {
            const i = bucket(ms, tz, f.sec) - f.first;
            if (i < 0 || i >= f.count) outside++;
        }
        // And no bar lies wholly outside the window.
        if (barStartMs(f, 0) + f.sec * 1000 <= from || barStartMs(f, f.count - 1) >= to) unused++;
    }
    eq('400 windows: no instant inside one falls outside its bars', outside, 0);
    eq('and no bar lies wholly outside its window', unused, 0);
}

console.log('\nempty time is a zero, and the bars sum to the total');
{
    // Ten seconds, cut by the second: ten bars.
    const f = barFrame(at('2026-11-12T13:00:00Z'), at('2026-11-12T13:00:10Z'), 0);
    const filled = fillBars(f, [{ b: String(f.first + 2), n: '693' }, { b: String(f.first + 7), n: '5' }]);
    eq('ten bars, two of them busy', filled.counts, [0, 0, 693, 0, 0, 0, 0, 5, 0, 0]);
    eq('the total is their sum', filled.total, 698);
    eq('nothing strayed', filled.strays, 0);
    const none = fillBars(f, []);
    eq('no rows is every bar at zero, not no bars', none.counts.length, 10);
    const stray = fillBars(f, [{ b: String(f.first - 1), n: '4' }, { b: String(f.first + 10), n: '1' }, { b: String(f.first), n: '2' }]);
    eq('a row outside the frame is counted apart, never folded into an edge', [stray.counts[0], stray.total, stray.strays], [2, 2, 5]);
    eq('a count that is not a number is left out', fillBars(f, [{ b: String(f.first), n: 'x' }]).total, 0);
}

console.log('\nthe zone a request asks for');
eq('absent is UTC', parseTzMin(null), { ok: true, tzMin: 0 });
eq('empty is UTC', parseTzMin(''), { ok: true, tzMin: 0 });
eq('six hours behind', parseTzMin('-360'), { ok: true, tzMin: -360 });
eq('5:45 ahead', parseTzMin('345'), { ok: true, tzMin: 345 });
eq('the furthest ahead any zone is', parseTzMin('840').ok, true);
eq('past it is refused', parseTzMin('841').ok, false);
eq('a fraction is refused', parseTzMin('1.5').ok, false);
eq('a word is refused, and named', (parseTzMin('CST') as { detail: string }).detail.includes('"CST"'), true);

console.log('\nthe statement reads its window where the frame does');
{
    const covered: TrgmCoverageDay[] = [];
    const from = at('2026-11-12T00:00:00Z');
    const to = at('2026-11-12T06:00:00Z');
    const built = buildWhere({ from, to, host: 'fw' }, covered);
    const v = 'ok' in built ? [] : built.values;
    eq('the first two values bound are the window, start then end', [v[0], v[1]], [from, to]);
    // after: and before: narrow it, and the bars must be cut for what is left.
    const narrowed = buildWhere({
        from, to,
        clauses: [{ kind: 'after', ts: at('2026-11-12T02:00:00Z'), negate: false },
            { kind: 'before', ts: at('2026-11-12T03:00:00Z'), negate: false }] as never,
    }, covered);
    const n = 'ok' in narrowed ? [] : narrowed.values;
    eq('narrowed by after: and before:, they are the narrowed window',
        [(n[0] as Date).toISOString(), (n[1] as Date).toISOString()], ['2026-11-12T02:00:00.000Z', '2026-11-12T03:00:00.000Z']);
}

console.log('\nthe page: what it draws and what a pointer picks');
{
    // Ten 1-minute bars, the window starting and ending mid-minute. (The
    // server would cut ten minutes finer; the page draws what it is given.)
    const fromMs = at('2026-11-12T13:00:20Z').getTime();
    const toMs = at('2026-11-12T13:09:40Z').getTime();
    const f = { sec: 60, first: Math.floor(fromMs / 60_000), count: 10, tzMin: 0 };
    const bars = { fromMs, toMs, startMs: barStartMs(f, 0), sec: f.sec, counts: [1, 0, 693, 0, 0, 0, 0, 5, 0, 2] };
    const spans = barSpans(bars);
    eq('every bar is drawn, the empty ones too (as a place to point at)', spans.length, 10);
    eq('the first is clipped to where the window starts', spans[0]!.t0, fromMs);
    eq('the last to where it ends', spans[9]!.t1, toMs);
    eq('a whole bar keeps its minute', spans[2]!.t1 - spans[2]!.t0, 60_000);
    eq('the spans join end to start', spans.every((s, k) => k === 0 || s.t0 === spans[k - 1]!.t1), true);
    eq('an instant finds its bar', barAt(spans, at('2026-11-12T13:02:30Z').getTime()), 2);
    eq('a bar ends before its end instant', barAt(spans, spans[2]!.t1), 3);
    eq('before the window is no bar', barAt(spans, fromMs - 1), -1);
    eq('the window\'s end is no bar', barAt(spans, toMs), -1);
    eq('one bar picked is its own span', barRange(spans, 2, 2), { fromMs: spans[2]!.t0, toMs: spans[2]!.t1 });
    eq('a drag is the span from its first bar to its last', barRange(spans, 2, 7), { fromMs: spans[2]!.t0, toMs: spans[7]!.t1 });
    eq('dragged right to left is the same span', barRange(spans, 7, 2), barRange(spans, 2, 7));
    eq('every bar picked is the window itself', barRange(spans, 0, 9), { fromMs, toMs });
    // A window inside one bar: one span, as wide as the window.
    const tiny = barSpans({ fromMs: fromMs + 1000, toMs: fromMs + 5000, startMs: barStartMs(f, 0), sec: 60, counts: [3] });
    eq('a window inside one bar draws one bar, as wide as the window', [tiny.length, tiny[0]!.t1 - tiny[0]!.t0], [1, 4000]);
}
eq('a bar\'s width in words: a minute', barWidthWords(60), '1 minute');
eq('15 minutes', barWidthWords(900), '15 minutes');
eq('a second', barWidthWords(1), '1 second');
eq('15 seconds', barWidthWords(15), '15 seconds');
eq('an hour', barWidthWords(3600), '1 hour');
eq('3 hours', barWidthWords(10_800), '3 hours');
eq('a day', barWidthWords(86_400), '1 day');
eq('3 days', barWidthWords(3 * 86_400), '3 days');

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
