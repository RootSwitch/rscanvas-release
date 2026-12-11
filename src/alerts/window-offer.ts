// A repeating window, offered from the alert that keeps its hour
// (PATH-TO-BETA2.md item 6; IDEAS-2026-10-15 item 5, the part the report did
// not build).
//
// THE CASE: a nightly backup took a server off the network for two minutes
// at 03:00. Its down alert raised and was mailed, and cleared and was mailed,
// every night for a fortnight before a person made the repeating window that
// holds it. The alerts report can show that an alert keeps its hour; this is
// the alert's own page saying so, and - when it has kept it on five of the
// last seven nights - putting the window in front of whoever is reading,
// filled in. The machine notices and a person decides
// (DECISIONS-2026-09-01 ruling 8): nothing here makes a window.
//
// SAID FROM THREE NIGHTS, OFFERED FROM FIVE OF THE LAST SEVEN (the operator,
// 2026-11-22). On the author's network, replayed day by day, five of seven
// spoke for two devices in six weeks and both were windows the operator went
// on to make by hand; three of seven added two that may be coincidence.
//
// WHAT "THE SAME TIME" IS is the report's own (reports/alerts.ts
// bestStretch): the 40 minutes of the clock, starting at one of its raises,
// that hold raises on the most nights. One more condition here, because
// seven days are few: at least half of ALL its raises in those days are
// inside the stretch. An alert that raises round the clock puts a raise in
// any forty minutes on most nights by chance, and a window would not help it.
//
// THE WINDOW IS THE DEVICE'S (the same ruling). A repeating window belongs
// to a device, a location or an application (sql/slice61.sql) and holds
// everything of it while an occurrence is open. So the offer is that window
// on the alert's device, and the words say what else it holds. An alert that
// names no device - the watchdog, a group's - is told its pattern and
// offered nothing.
//
// HOW LONG: from the earliest raise in the stretch, rounded down to five
// minutes, to five minutes past the latest clear, rounded up; never under
// ten minutes. It has to be open when the alert RAISES (that is when a
// message is owed) and still open when it CLEARS (an alert that outlasts its
// window is told as the window closes). On that network the rule gives back
// the two windows the operator made by hand: 03:00 for 10 minutes, 05:00 for
// 40. One night far longer than the rest - a real outage that began at the
// backup's hour - does not size it, and is said.
//
// AND NOT FOR SOMETHING THAT STAYS. The same replay offered a third window
// nobody had made: "every day at 00:55 for 12 h", on a core switch, for a
// port that went down near 01:15 and stayed down eighteen hours - a desk
// asleep. That is a state, not a blip, and holding everything a core switch
// says for half of every day is no answer to it. A window is offered only
// up to OFFER_MAX_MINUTES; past that the pattern is said, with what the
// remedy would be instead - the alert's own rule. A person can still make
// any window by hand, to the twelve hours a schedule may run.
//
// ALREADY HELD: each raise comes with whether it fell inside a maintenance
// window ON RECORD NOW (the store's alertInMaintenanceAt). Every one inside:
// a window holds it, and none is offered. Some: said, and still offered -
// the window on record may start a minute too late.
//
// Pure. tools/test-window-offer.ts holds it.

import { SAME_TIME_MIN_DAYS, SAME_TIME_OFTEN_DAYS, bestStretch, stretchAt } from '../reports/alerts.ts';
import { describeLength, describeRepeat } from './maintenance-schedule.ts';

/** The local days looked back over: "the last seven nights". */
export const OFFER_DAYS = 7;
/** Nights near one time before the page says so... */
export const OFFER_SAY_NIGHTS = SAME_TIME_MIN_DAYS;
/** ...and before it offers the window. */
export const OFFER_NIGHTS = SAME_TIME_OFTEN_DAYS;
/** A window is never offered shorter than this, minutes. */
export const OFFER_MIN_MINUTES = 10;
/** ...nor longer than this: past it the alert is a state, not a blip. */
export const OFFER_MAX_MINUTES = 120;
/** Past the latest clear, and the step times are rounded to, minutes. */
export const OFFER_MARGIN_MIN = 5;

/** One raise of the alert: its local day and minute, how long it was open
 *  (seconds; null while it is), and whether a window on record covers it. */
export interface KeyRaise { day: string; minute: number; openS: number | null; covered: boolean }

export interface WindowOffer {
    /** ISO weekdays, as a schedule takes them: every day, or Monday to Friday. */
    days: number[];
    /** Local start, HH:MM, and length in minutes. */
    at: string; minutes: number;
    /** "every day at 03:00 for 10 min" - the schedule's own sentence. */
    summary: string;
}

export interface WindowPattern {
    /** Nights it raised near `at`, of the last `of`. */
    nights: number; of: number; at: string;
    /** Its raises in those days, how many were near `at`, and how many of
     *  those fell inside a window on record now. */
    raises: number; near: number; covered: number;
    /** The longest it was open on those nights, seconds - one night far
     *  longer than the rest set apart as `outlierS`. */
    longestS: number | null; outlierS: number | null;
    /**
     * said      under five nights: stated, nothing offered
     * offered   a window is offered
     * held      a window on record already holds every one of them
     * no-device it names no device, and a window is a device's
     * open      none of them has cleared: nothing to size a window by
     * long      it stays raised too long for a window to be the answer
     */
    state: 'said' | 'offered' | 'held' | 'no-device' | 'open' | 'long';
    offer: WindowOffer | null;
    /** The pattern in a sentence, and what follows from it. */
    sentence: string; note: string;
}

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const WEEKDAYS = [1, 2, 3, 4, 5];

const hhmm = (minute: number): string => {
    const m = ((minute % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** "45 s", "3 min", "1 h 30 min": how long an alert was open. */
export function openWords(seconds: number): string {
    const s = Math.max(0, seconds);
    return s < 90 ? `${Math.round(s)} s` : describeLength(Math.max(1, Math.round(s / 60)));
}

/** A day number (days since 1970-01-01) as an ISO weekday, Monday 1. */
const isoWeekday = (dayNumber: number): number => ((new Date(dayNumber * 86_400_000).getUTCDay() + 6) % 7) + 1;

/**
 * What an alert's raises over the last OFFER_DAYS local days say, or null
 * when they keep no time of day. `device` is the device the alert names
 * (null for none); `onRecord` the repeating windows that device has, in
 * words, said when one of them already holds the alert.
 */
export function windowPattern(rows: KeyRaise[], device: string | null, onRecord: string[] = []): WindowPattern | null {
    const s = bestStretch(rows);
    if (s === null || s.days < OFFER_SAY_NIGHTS) return null;
    // It keeps its hour, or it covers the clock.
    if (s.members.length * 2 < rows.length) return null;

    const at = stretchAt(s);
    const near = s.members.map((i, k) => ({ row: rows[i] as KeyRaise, off: s.offsets[k] as number, night: s.nights[k] as number }));
    const covered = near.filter((n) => n.row.covered === true).length;
    const cleared = near.filter((n) => typeof n.row.openS === 'number' && Number.isFinite(n.row.openS) && n.row.openS >= 0);

    // One night far longer than the rest is another event at the same hour.
    let sizing = cleared, outlierS: number | null = null;
    if (cleared.length >= 3) {
        const by = [...cleared].sort((a, b) => (a.row.openS as number) - (b.row.openS as number));
        const longest = by[by.length - 1]!, next = by[by.length - 2]!;
        const mid = by[Math.floor((by.length - 1) / 2)]!.row.openS as number;
        if ((longest.row.openS as number) > 3 * mid && (longest.row.openS as number) - (next.row.openS as number) > 600) {
            outlierS = longest.row.openS as number;
            sizing = cleared.filter((n) => n !== longest);
        }
    }
    const longestS = sizing.length === 0 ? null : Math.max(...sizing.map((n) => n.row.openS as number));

    const nights = `${s.days} of the last ${OFFER_DAYS} nights`;
    const sentence = `It has raised near ${at} on ${nights}`
        + (longestS === null ? '' : `, clearing within ${openWords(longestS)}`)
        + (outlierS === null ? '.' : ` - but for one night, when it stayed ${openWords(outlierS)}.`);
    const base = {
        nights: s.days, of: OFFER_DAYS, at, raises: rows.length, near: near.length, covered, longestS, outlierS, sentence,
    };

    if (s.days < OFFER_NIGHTS) {
        return {
            ...base, state: 'said', offer: null,
            note: `A repeating maintenance window is offered here once it has kept its time on ${OFFER_NIGHTS} of the last ${OFFER_DAYS} nights.`,
        };
    }
    if (covered === near.length) {
        return {
            ...base, state: 'held', offer: null,
            note: 'Every one of those raises fell inside a maintenance window on record: a window already holds it'
                + (device !== null && onRecord.length > 0 ? ` - ${device} has ${onRecord.join('; ')}.` : '.'),
        };
    }
    if (device === null || device.trim() === '') {
        return {
            ...base, state: 'no-device', offer: null,
            note: 'It names no device, and a repeating maintenance window is a device\'s, a location\'s or an application\'s: none is offered.',
        };
    }
    if (sizing.length === 0) {
        return { ...base, state: 'open', offer: null, note: 'None of those has cleared yet, so there is nothing to size a window by.' };
    }

    // From the earliest raise, down to the five minutes, to five past the
    // latest clear, up to the five minutes. The stretch starts at its own
    // earliest raise, so every offset is from there.
    const atMin = Math.floor(s.start / OFFER_MARGIN_MIN) * OFFER_MARGIN_MIN;
    const lead = s.start - atMin;
    const lastClear = Math.max(...sizing.map((n) => n.off + Math.ceil((n.row.openS as number) / 60)));
    const minutes = Math.max(OFFER_MIN_MINUTES,
        Math.ceil((lead + lastClear) / OFFER_MARGIN_MIN) * OFFER_MARGIN_MIN + OFFER_MARGIN_MIN);
    if (minutes > OFFER_MAX_MINUTES) {
        return {
            ...base, state: 'long', offer: null,
            note: `It stays raised for up to ${openWords(longestS ?? 0)}, and a window is offered only for what is over within ${describeLength(OFFER_MAX_MINUTES)}: `
                + 'if this is expected, it is the alert\'s own rule to change - a level, a mute, or not watching it.',
        };
    }
    // Every day, unless every one of those nights began on a weekday.
    const days = near.every((n) => isoWeekday(n.night) <= 5) ? WEEKDAYS : EVERY_DAY;
    const start = hhmm(atMin);
    const offer: WindowOffer = { days, at: start, minutes, summary: describeRepeat(days, start, minutes) };
    return {
        ...base, state: 'offered', offer,
        note: `A repeating maintenance window on ${device} would hold it: ${offer.summary}. `
            + `It holds everything ${device} raises in those minutes, not this alert alone; whatever is still active when it closes is told then.`
            + (covered > 0 ? ` ${covered} of those raises already fell inside a window on record.` : ''),
    };
}
