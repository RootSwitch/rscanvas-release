// A repeating window, offered from the alert that keeps its hour
// (src/alerts/window-offer.ts), offline.
//
//   node tools/test-window-offer.ts
//
// When the pattern is said and when the window is offered; the window itself,
// worked by hand beside each case - among them the two the author's network
// had made by hand before this existed, which the rule has to give back; what
// is not offered and why; and the sentences, read as an operator will.

import {
    OFFER_DAYS, OFFER_MAX_MINUTES, OFFER_MIN_MINUTES, OFFER_NIGHTS, OFFER_SAY_NIGHTS, openWords, windowPattern,
    type KeyRaise,
} from '../src/alerts/window-offer.ts';
import { bestStretch, sameTimeOfDay, stretchAt } from '../src/reports/alerts.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

// 2026-03-02 is a Monday; day(0) is it, day(5) the Saturday after.
const day = (n: number): string => new Date(Date.UTC(2026, 2, 2 + n)).toISOString().slice(0, 10);
const at = (h: number, m: number): number => h * 60 + m;
const raise = (n: number, minute: number, openS: number | null = 120, covered = false): KeyRaise => ({ day: day(n), minute, openS, covered });
/** One raise a night for `count` nights from Monday, each at `minute`, open `openS`. */
const nightly = (count: number, minute: number, openS: number | null = 120): KeyRaise[] =>
    Array.from({ length: count }, (_, n) => raise(n, minute, openS));
const brief = (p: ReturnType<typeof windowPattern>): unknown => (p === null ? null : [p.state, p.nights, p.at, p.offer?.summary ?? null]);

console.log('a repeating window, offered from the alert that keeps its hour');

// --- said from three, offered from five ----------------------------------------------
console.log('\nsaid from three nights, offered from five of the last seven:');
eq('the numbers it goes by', [OFFER_DAYS, OFFER_SAY_NIGHTS, OFFER_NIGHTS, OFFER_MIN_MINUTES, OFFER_MAX_MINUTES], [7, 3, 5, 10, 120]);
eq('two nights is not a habit: nothing is said', windowPattern(nightly(2, at(3, 1)), 'dc'), null);
{
    const three = windowPattern(nightly(3, at(3, 1)), 'dc');
    eq('three nights are said, and nothing is offered', brief(three), ['said', 3, '03:00', null]);
    eq('  in its sentence, with when an offer would come', [three?.sentence, three?.note], [
        'It has raised near 03:00 on 3 of the last 7 nights, clearing within 2 min.',
        'A repeating maintenance window is offered here once it has kept its time on 5 of the last 7 nights.',
    ]);
    eq('four nights the same', brief(windowPattern(nightly(4, at(3, 1)), 'dc')), ['said', 4, '03:00', null]);
    // Five nights at 03:01, open two minutes: from 03:00 (03:01 down to the
    // five), the latest clear 03:03 - three minutes in, up to five, and five
    // more: ten.
    const five = windowPattern(nightly(5, at(3, 1)), 'dc');
    eq('five nights are offered a window', brief(five), ['offered', 5, '03:00', 'weekdays at 03:00 for 10 min']);
    eq('  and the offer says whose window it is and what else it holds', five?.note,
        'A repeating maintenance window on dc would hold it: weekdays at 03:00 for 10 min. '
        + 'It holds everything dc raises in those minutes, not this alert alone; whatever is still active when it closes is told then.');
    eq('  with its facts', five && [five.raises, five.near, five.covered, five.longestS, five.outlierS, five.of], [5, 5, 0, 120, null, 7]);
}

// --- the window ------------------------------------------------------------------------
console.log('\nthe window: from the earliest raise down to five minutes, to five past the latest clear:');
{
    // The server whose backup took it off the network at 03:00: six nights,
    // raised at 03:00 or 03:01, open 90 to 180 s. From 03:00; the latest clear
    // is the 03:01 raise's, two and a half minutes on - 03:04, four minutes
    // in - up to five, and five more: ten. Six nights with a Saturday among
    // them: every day. The window its operator had made by hand.
    const backup = [raise(0, 180, 180), raise(1, 181, 150), raise(2, 180, 120), raise(3, 181, 120), raise(4, 180, 120), raise(5, 180, 90)];
    eq('a nightly backup: every day at 03:00 for 10 min', windowPattern(backup, 'dc')?.offer, {
        days: [1, 2, 3, 4, 5, 6, 7], at: '03:00', minutes: 10, summary: 'every day at 03:00 for 10 min',
    });
    eq('  said as', windowPattern(backup, 'dc')?.sentence, 'It has raised near 03:00 on 6 of the last 7 nights, clearing within 3 min.');
    // The controller that restarts itself at 05:01, its restart alert held
    // thirty minutes: from 05:00, clear at 05:31 - 31 minutes in, up to 35,
    // and five more: forty. The other window made by hand.
    eq('a nightly restart held 30 minutes: 05:00 for 40 min', windowPattern([...nightly(5, at(5, 1), 1800), raise(5, at(5, 1), 1800)], 'wifi')?.offer?.summary,
        'every day at 05:00 for 40 min');
    // Raised at 03:03 and 03:04, open two minutes: from 03:00, three minutes
    // of lead; the 03:04 raise clears at 03:06 - six in, up to ten, and five.
    eq('the start is rounded down, and its lead counted in the length',
        windowPattern([raise(0, 183), raise(1, 184), raise(2, 183), raise(3, 184), raise(4, 183), raise(5, 183)], 'dc')?.offer?.summary, 'every day at 03:00 for 15 min');
    eq('never under ten minutes', windowPattern([...nightly(6, at(3, 0), 5)], 'dc')?.offer?.minutes, 10);
    // Monday to Friday at 22:00.
    eq('every one of its nights a weekday: weekdays', windowPattern(nightly(5, at(22, 0)), 'dc')?.offer?.days, [1, 2, 3, 4, 5]);
    eq('a Saturday among them: every day', windowPattern([...nightly(4, at(22, 0)), raise(5, at(22, 0))], 'dc')?.offer?.days, [1, 2, 3, 4, 5, 6, 7]);
    // ACROSS MIDNIGHT: 23:55 on Monday, Tuesday and Wednesday night, 00:05 in
    // the small hours after Thursday and after Friday - the last of them on a
    // Saturday by the calendar. Five nights, each once, and all of them
    // weekday nights: the window starts on the evening, not the morning.
    // From 23:55; the 00:05 raises clear at 00:07, twelve minutes in - up to
    // fifteen, and five more.
    const late = [raise(0, at(23, 55)), raise(1, at(23, 55)), raise(2, at(23, 55)), raise(4, at(0, 5)), raise(5, at(0, 5))];
    eq('a stretch across midnight is one night each, starts before it, and takes the evening\'s weekday',
        [windowPattern(late, 'dc')?.nights, windowPattern(late, 'dc')?.offer], [5, { days: [1, 2, 3, 4, 5], at: '23:55', minutes: 20, summary: 'weekdays at 23:55 for 20 min' }]);
    eq('a raise still open among them is not what sizes it',
        windowPattern([...nightly(5, at(3, 1)), raise(5, at(3, 1), null)], 'dc')?.offer?.summary, 'every day at 03:00 for 10 min');
    // The longest a window is offered for: 03:00, clear 115 minutes on, and five more is two hours.
    eq('two hours is offered; five minutes more is not',
        [windowPattern(nightly(6, at(3, 0), 115 * 60), 'dc')?.offer?.summary, windowPattern(nightly(6, at(3, 0), 116 * 60), 'dc')?.state],
        ['every day at 03:00 for 2 h', 'long']);
}

// --- what is not offered, and why ----------------------------------------------------
console.log('\nwhat is not offered, and why:');
{
    // Every three hours, every day of the week: 56 raises, and any forty
    // minutes of the clock has one on all seven nights.
    const clock: KeyRaise[] = [];
    for (let n = 0; n < 7; n++) for (let h = 0; h < 24; h += 3) clock.push(raise(n, at(h, 10)));
    eq('an alert raising round the clock keeps no hour, though the report\'s own count says seven nights',
        [windowPattern(clock, 'dc'), sameTimeOfDay(clock, 7)?.days], [null, 7]);
    const half = [...nightly(5, at(3, 1)), ...[9, 11, 13, 15, 17].map((h, n) => raise(n, at(h, 0)))];
    eq('half of its raises near one time is enough; fewer is not',
        [windowPattern(half, 'dc')?.state, windowPattern([...half, raise(5, at(19, 0))], 'dc')], ['offered', null]);

    const heldRows = nightly(6, at(3, 1)).map((r) => ({ ...r, covered: true }));
    eq('every raise inside a window on record: held, nothing offered', brief(windowPattern(heldRows, 'dc')), ['held', 6, '03:00', null]);
    eq('  said, with the windows the device has',
        [windowPattern(heldRows, 'dc')?.note, windowPattern(heldRows, 'dc', ['every day at 03:00 for 10 min', 'Sundays at 06:00 for 1 h (its location, Rack 2)'])?.note], [
            'Every one of those raises fell inside a maintenance window on record: a window already holds it.',
            'Every one of those raises fell inside a maintenance window on record: a window already holds it - dc has every day at 03:00 for 10 min; Sundays at 06:00 for 1 h (its location, Rack 2).',
        ]);
    const some = nightly(6, at(3, 1)).map((r, n) => ({ ...r, covered: n < 2 }));
    eq('some inside a window, not all: still offered, and said', [windowPattern(some, 'dc')?.state, windowPattern(some, 'dc')?.note.endsWith(' 2 of those raises already fell inside a window on record.')],
        ['offered', true]);

    eq('an alert that names no device is told its pattern and offered nothing',
        [brief(windowPattern(nightly(6, at(3, 1)), null)), brief(windowPattern(nightly(6, at(3, 1)), '  ')), windowPattern(nightly(6, at(3, 1)), null)?.note], [
            ['no-device', 6, '03:00', null], ['no-device', 6, '03:00', null],
            'It names no device, and a repeating maintenance window is a device\'s, a location\'s or an application\'s: none is offered.',
        ]);
    eq('  but under five nights it is only said, device or none', windowPattern(nightly(3, at(3, 1)), null)?.state, 'said');

    // Five nights of two minutes and one of three hours: the long one is
    // another event at the same hour. It is said, and the window is the
    // other nights'.
    const outlier = windowPattern([...nightly(5, at(3, 1)), raise(5, at(3, 1), 3 * 3600)], 'dc');
    eq('one night far longer than the rest does not size the window, and is said',
        [outlier?.offer?.summary, outlier?.longestS, outlier?.outlierS, outlier?.sentence], [
            'every day at 03:00 for 10 min', 120, 10800,
            'It has raised near 03:00 on 6 of the last 7 nights, clearing within 2 min - but for one night, when it stayed 3 h.',
        ]);
    eq('two such nights are how long it lasts: too long for a window',
        windowPattern([...nightly(4, at(3, 1)), raise(4, at(3, 1), 3 * 3600), raise(5, at(3, 1), 3 * 3600)], 'dc')?.state, 'long');
    eq('a night a little longer than the rest is not set apart', windowPattern([...nightly(5, at(3, 1)), raise(5, at(3, 1), 500)], 'dc')?.outlierS, null);

    // The port that goes down near 01:15 and stays down eighteen hours - a
    // desk asleep. On the author's network the first form of this offered it
    // "every day at 00:55 for 12 h" on a core switch.
    const asleep = windowPattern([raise(0, at(0, 55), 65040), raise(1, at(1, 15), 60000), raise(2, at(1, 20), 61000), raise(3, at(1, 10), 62000), raise(4, at(1, 15), 64000)], 'core');
    eq('something that stays raised for hours is told its pattern and offered no window', [asleep?.state, asleep?.offer, asleep?.sentence, asleep?.note], [
        'long', null,
        'It has raised near 01:15 on 5 of the last 7 nights, clearing within 18 h 4 min.',
        'It stays raised for up to 18 h 4 min, and a window is offered only for what is over within 2 h: '
        + 'if this is expected, it is the alert\'s own rule to change - a level, a mute, or not watching it.',
    ]);
    eq('none of them cleared yet: nothing to size a window by', [windowPattern(nightly(5, at(3, 1), null), 'dc')?.state, windowPattern(nightly(5, at(3, 1), null), 'dc')?.sentence],
        ['open', 'It has raised near 03:00 on 5 of the last 7 nights.']);
}

// --- the same stretch as the report's ------------------------------------------------
console.log('\nthe stretch is the report\'s own:');
{
    const rows = [raise(0, at(5, 0)), raise(1, at(5, 1)), raise(2, at(5, 30)), raise(3, at(5, 2)), raise(4, at(5, 3)), { day: 'not a day', minute: 300, openS: 60, covered: false }];
    const s = bestStretch(rows);
    eq('it starts at its earliest raise, and says which rows are in it', [s?.start, s?.days, s?.members, s?.offsets], [300, 5, [0, 1, 2, 3, 4], [0, 1, 30, 2, 3]]);
    eq('and the page and the report name the same time', [windowPattern(rows, 'dc')?.at, sameTimeOfDay(rows, 5)?.at, s && stretchAt(s)], ['05:00', '05:00', '05:00']);
    eq('how long it was open, in words', [45, 89, 90, 150, 1800, 5400, 65040].map(openWords), ['45 s', '89 s', '2 min', '3 min', '30 min', '1 h 30 min', '18 h 4 min']);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
