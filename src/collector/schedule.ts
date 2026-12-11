// When a device's next poll is due: its own place in its interval, every time.
//
// THE DRIFT THE GRID REPLACED (2026-09-30). A device was due one interval
// after its last poll FINISHED (devices.last_poll_ts), so every cycle added
// the poll's own duration and the wait for the next dispatch tick. Measured
// on the operator's network: 31.01 s between polls of a 30 s device, steady
// over 1,973 polls in a day - 3% fewer samples than configured, and a
// perfectly polled interface reading 97% coverage in a traffic report. The
// rates were never wrong (they use the real elapsed time); the schedule was.
// Slice 56 made it a grid: due one interval after the poll was last DUE.
//
// THE BUNCHING THE GRID THEN SUFFERED (2026-11-10). So that lateness was
// never paid back as a burst of catch-up polls, a poll that started more
// than a quarter of its interval late began a NEW grid at the moment it
// started. Whatever is late TOGETHER - every device after a restart, the
// ones due during a stall, a fleet added in one import - is polled as fast
// as the slots allow, one after another, and each took that moment as its
// grid: the whole backlog anchored inside the burst that cleared it, for
// good, because nothing ever moved a grid again. Measured that evening: 24
// of production's 31 devices due in the same second of every thirty; 213 of
// the lab's 1,473 after one restart, 1,162 within six seconds after a day's
// deploys - a thousand devices queueing for 24 slots every cycle, and the
// agents that serve them taking the same pile-up. A faster poll made it
// worse: the burst cleared sooner, so the devices landed closer together.
//
// THE RULE NOW: EVERY DEVICE HAS ITS OWN PLACE IN ITS INTERVAL, decided by
// nothing but its id (pollPlaceMs), and its next poll is always due at THE
// FIRST OF ITS PLACES AT LEAST HALF AN INTERVAL AFTER THIS POLL STARTED.
//
//   * A poll that ran on time is due exactly one interval later - the grid,
//     as before, with no drift.
//   * A poll up to half an interval late is followed one interval after it
//     was DUE, so a short delay never costs a cycle. (A quarter, the old
//     threshold, would make a poll 8 s late wait 52 s for its next.)
//   * A poll later than that - in the burst after a restart, after a stall,
//     for the first time - has already run; it then waits for its own place:
//     between half an interval and one and a half, ONCE. Lateness is still
//     never paid back as a run of catch-up polls.
//
// After that one gap the fleet is spread evenly, whatever happened to it,
// and no restart can bunch it again: the places do not depend on when
// anything ran. The burst itself still happens once - overdue devices are
// read at once, which is the readings being made current.
//
// WHAT THE ONE IRREGULAR GAP COSTS: nothing that is wrong. Rates use the
// real time between two polls; a traffic report's coverage for that hour is
// short by at most half a poll; and everything that calls a reading stale
// waits three intervals.
//
// devices.poll_anchor_ts keeps the meaning the due-query gives it - one
// interval before the device is next due - so nothing else changes, and
// there is nothing to migrate: the first poll after an upgrade moves each
// device to its place.
//
// Pure, so tools/test-poll-schedule.ts holds it without a database.
// SLICE-RESTART-STAGGER-PLAN.md is the plan and its measurements.

/** The least a device waits between one poll's start and the next being
 *  due, as a share of its interval. */
export const MIN_GAP_FRACTION = 0.5;

export interface PollTiming {
    /** How late the poll started against when it was due, ms; null on a first poll. */
    lagMs: number | null;
    /** What to store as poll_anchor_ts: one interval before the device is next due. */
    anchorMs: number;
}

/**
 * A device's place in its interval, in ms from the interval's start: the same
 * for the same id and interval, always, and spread evenly over the interval
 * for ids handed out one after another.
 *
 * The id times a fixed odd constant, modulo 2^32, is Knuth's multiplicative
 * hash - the constant is 2^32 divided by the golden ratio, so consecutive ids
 * land as far from each other as they can: 31 devices put at most 2 in any
 * second of a 30 s interval, 1,554 put 51 to 53, 30,000 put 999 to 1,002
 * (tools/test-poll-schedule.ts). Devices added together - one host's guests -
 * therefore get places far apart, which nothing else here promises.
 */
export function pollPlaceMs(id: string | number, intervalMs: number): number {
    const s = String(id);
    let low: number;
    if (/^\d{1,18}$/.test(s)) {
        low = Number(BigInt.asUintN(32, BigInt(s)));
    } else {
        // Not a number (no device id is anything else today): FNV-1a over
        // its characters, so the place is still stable and still spread.
        low = 0x811c9dc5;
        for (let i = 0; i < s.length; i++) low = Math.imul(low ^ s.charCodeAt(i), 0x01000193) >>> 0;
    }
    const mixed = Math.imul(low, 2654435761) >>> 0;
    return Math.floor((mixed / 4294967296) * intervalMs);
}

/**
 * The lag of a poll starting at `startMs`, and the anchor to store for it.
 * `lastPollMs` null means never polled (or reset, as an address change
 * does): there is no lag to speak of. `anchorMs` null means no grid yet -
 * the first poll after the upgrade that added it - and last_poll_ts stands
 * in for it once. `deviceId` decides the device's place.
 */
export function pollTiming(
    lastPollMs: number | null, anchorMs: number | null, intervalS: number, startMs: number,
    deviceId: string | number,
): PollTiming {
    const intervalMs = intervalS * 1000;
    const lagMs = lastPollMs === null ? null : Math.max(0, startMs - ((anchorMs ?? lastPollMs) + intervalMs));
    // The first of the device's places at or after the earliest it may be due.
    const place = pollPlaceMs(deviceId, intervalMs);
    const earliest = startMs + intervalMs * MIN_GAP_FRACTION;
    const nextDueMs = place + Math.ceil((earliest - place) / intervalMs) * intervalMs;
    return { lagMs, anchorMs: nextDueMs - intervalMs };
}

/**
 * How evenly polls START, second by second, over the last five minutes: the
 * most that began in any one second, and the mean a second. An even
 * schedule keeps the peak within about twice the mean - not closer: one
 * brief stall of the database is a second with two seconds' polls in it
 * (the lab reads 64 to 119 against 50). A bunched one does not - the lab's
 * fleet had 213 devices due in its busiest second against an even 49, and
 * the burst after a restart starts 170 to 200 a second. A number in the
 * collector's stats, so the spread is read off a running box rather than
 * argued (SLICE-RESTART-STAGGER-PLAN.md, ruling 4).
 *
 * A ring of one counter a second. The caller owns the instance; nothing
 * here is module state.
 */
export class PollStartSpread {
    static readonly WINDOW_S = 300;
    private readonly counts = new Array<number>(PollStartSpread.WINDOW_S).fill(0);
    private readonly stamps = new Array<number>(PollStartSpread.WINDOW_S).fill(-1);

    /** A poll started at `nowMs`. */
    note(nowMs: number): void {
        const s = Math.floor(nowMs / 1000);
        const i = s % PollStartSpread.WINDOW_S;
        if (this.stamps[i] !== s) { this.stamps[i] = s; this.counts[i] = 0; }
        this.counts[i] = (this.counts[i] ?? 0) + 1;
    }

    /** The busiest second and the mean a second, over the window ending at `nowMs`. */
    read(nowMs: number): { peak: number; mean: number } {
        const s = Math.floor(nowMs / 1000);
        let peak = 0;
        let total = 0;
        for (let i = 0; i < PollStartSpread.WINDOW_S; i++) {
            const age = s - (this.stamps[i] ?? -1);
            if (age < 0 || age >= PollStartSpread.WINDOW_S) continue;
            const c = this.counts[i] ?? 0;
            total += c;
            if (c > peak) peak = c;
        }
        return { peak, mean: Number((total / PollStartSpread.WINDOW_S).toFixed(1)) };
    }
}
