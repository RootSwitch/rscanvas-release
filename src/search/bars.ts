// The bars over the Logs page (SLICE-LOG-RATE-PLAN.md step 1): how many
// lines a search matched, by time. Pure - no store, no SQL, no clock.
//
// THE BARS ARE THE COUNT. Every search already counted its matches before
// fetching them (OPS.countMessages); grouped by time, the same statement
// returns a few dozen numbers instead of one. So the bars sum to the total
// by construction - there is no second number to disagree with - and a count
// that is refused or runs out of time draws none.
//
// CUT ON THE CLOCK, IN THE READER'S ZONE. A bar starts at a whole multiple
// of its width past local midnight - on the minute, the five minutes, the
// hour - so a bar of a minute or more, clicked, is a window the page can say back
// ("07:15 to 07:20"), and the same search drawn twice lines up. The plan
// first said "from the window's own start"; that put every edge at whatever
// second the search happened to run, which no window on the page can name.
// The zone arrives as minutes east of UTC, the browser's at the moment it
// asked: one offset for the whole window, so a window with a clock change
// in it draws its 1-hour and 3-hour bars an hour off on one side of it.
// The labels are the bars' true times either way.
//
// The first and last bars are usually part bars: the window rarely starts
// or ends on an edge. They are drawn at their true width in time.

/**
 * Bar widths in seconds, the narrowest first. Under a minute for a short
 * window - the quarter hour around an alert is cut every 15 seconds, one
 * minute every second - because a minute drawn as one bar says nothing
 * about when in it the lines came. The page's window is to the minute, so
 * a bar that narrow is looked at rather than searched: picking it searches
 * the minute it falls in.
 */
export const BAR_WIDTHS_S: readonly number[] = [1, 5, 15, 60, 300, 900, 3600, 10_800, 21_600, 43_200, 86_400];

/** The most bars a window is cut into. About two pixels each on a phone. */
export const MAX_BARS = 120;

/** The narrowest width that cuts the span into no more than MAX_BARS. */
export function barSeconds(spanMs: number): number {
    const span = Math.max(0, spanMs) / 1000;
    for (const w of BAR_WIDTHS_S) if (span / w <= MAX_BARS) return w;
    // Past 120 days nothing above fits; whole days, as many as it takes.
    return Math.ceil(span / MAX_BARS / 86_400) * 86_400;
}

export interface BarFrame {
    /** One bar's width in seconds. */
    sec: number;
    /** The first bar's index: floor((epoch seconds + offset) / sec). */
    first: number;
    /** How many bars cover the window, part bars included. */
    count: number;
    /** Minutes east of UTC the edges are cut in. */
    tzMin: number;
}

/** The bars that cover [from, to): `to` is exclusive, as the search's is. */
export function barFrame(from: Date, to: Date, tzMin: number): BarFrame {
    const sec = barSeconds(to.getTime() - from.getTime());
    const off = tzMin * 60;
    const first = Math.floor((from.getTime() / 1000 + off) / sec);
    const last = Math.floor(((to.getTime() - 1) / 1000 + off) / sec);
    return { sec, first, count: Math.max(1, last - first + 1), tzMin };
}

/** The instant bar `i` of a frame starts, in epoch milliseconds. */
export function barStartMs(frame: BarFrame, i: number): number {
    return ((frame.first + i) * frame.sec - frame.tzMin * 60) * 1000;
}

/**
 * The database's rows - only the bars that held anything - laid into the
 * frame, the empty ones as zeros. A row outside the frame cannot come from
 * the statement that shares its window; it is counted in `strays` rather
 * than dropped or folded into an edge, so a disagreement is a number.
 */
export function fillBars(
    frame: BarFrame, rows: ReadonlyArray<{ b: string | number; n: string | number }>,
): { counts: number[]; total: number; strays: number } {
    const counts = new Array<number>(frame.count).fill(0);
    let total = 0;
    let strays = 0;
    for (const r of rows) {
        const n = Number(r.n);
        if (!Number.isFinite(n) || n < 0) continue;
        const i = Number(r.b) - frame.first;
        if (!Number.isInteger(i) || i < 0 || i >= frame.count) { strays += n; continue; }
        counts[i] = (counts[i] ?? 0) + n;
        total += n;
    }
    return { counts, total, strays };
}

/**
 * The zone a request asked for its bars in: whole minutes east of UTC.
 * Absent or empty is UTC. Real zones lie between -12:00 and +14:00; anything
 * else, or not a whole number, is refused by name rather than cut in a zone
 * nobody is in.
 */
export function parseTzMin(raw: string | null): { ok: true; tzMin: number } | { ok: false; detail: string } {
    if (raw === null || raw.trim() === '') return { ok: true, tzMin: 0 };
    const n = Number(raw);
    if (!Number.isInteger(n) || n < -720 || n > 840) {
        return { ok: false, detail: `tzmin is whole minutes east of UTC, from -720 to 840, got "${raw}"` };
    }
    return { ok: true, tzMin: n };
}
