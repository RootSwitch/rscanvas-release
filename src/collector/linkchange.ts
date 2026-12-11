// Did a port change state since the last poll - even when both polls read
// the same state? Pure, so tools/test-linkchange.ts holds it without an agent
// or a database. SLICE-LINK-BOUNCE-PLAN.md is the plan; this is its step 1.
//
// THE POLL READS THE STATE NOW. Two polls that both read "up" say nothing
// about the thirty seconds between them: a link that drops for three seconds
// is caught only when a poll lands inside the drop, about one time in ten.
// IF-MIB has carried the answer since RFC 1213: ifLastChange, the agent's
// sysUpTime at the moment the port last changed operational state. The poll
// reads it beside ifOperStatus and remembers it. If it has MOVED since the
// last poll, the port changed at least once in between, whatever the two
// polls saw:
//   * the same state at both ends - it went away and came back: a BOUNCE;
//   * a different state           - an ordinary CHANGE, now with its real
//     time: sysUpTime less ifLastChange is how long ago, to the hundredth
//     of a second, not "somewhere in the last 30 s";
//   * the admin status moved, or the port is shut - somebody did it: ADMIN.
//
// "AT LEAST ONCE", NEVER A COUNT. ifLastChange holds only the last change. A
// modem that reboots bounces its links twice in twenty seconds, and what
// this can say is "changed, last at 07:19:59". Where a device sends syslog,
// its log is the count.
//
// WHEN NOTHING IS CONCLUDED, and the stored value is simply replaced:
//   * the first reading for a row, or a row this poll created or re-keyed -
//     another port's value is no comparison;
//   * the first reading after a port is tracked, or tracked AGAIN: only
//     tracked ports are judged, so a value kept from before a spell
//     untracked is no comparison either, and the statements that write
//     `tracked` clear it (ops.ts) - the row arrives here holding none;
//   * a poll the restart judgement called a restart, or could not judge
//     (restart.ts): the agent's clock started again and every ifLastChange
//     with it;
//   * sysUpTime reading LOWER than the last poll's without a wrap. The
//     restart judgement allows two minutes before it says "restarted" - right
//     for an alert, wrong here: an agent restarted twice inside that
//     allowance has still reset every value, and each would read as a bounce.
//
// AN AGENT THAT DOES NOT KEEP IT. Some return 0 for ever, some only the time
// they started, and one that reads link state from a cache cannot see a
// bounce shorter than its refresh. So the poll's OWN evidence is recorded
// too: a state that differs between two polls while ifLastChange stood still
// is a change the agent did not date (moved: false, no time). A week of
// those against the dated ones is how each agent kind is told apart -
// supported, start time only, or not at all - before any page claims
// anything (the plan's step 1).
//
// THE WRAP. TimeTicks are 32-bit hundredths: sysUpTime returns to zero after
// 497.1 days and ifLastChange values from before it stay as they were, so
// "moved" is any difference, never "greater", and the age is taken modulo
// 2^32. An ifLastChange a little AHEAD of sysUpTime is not a wrap: the poll
// reads sysUpTime first and the column a moment later, and a port that
// changed in between is dated after the read (a negative age).
//
// A CHANGE DURING THE READ (2026-11-13). A poll is not an instant. It reads
// sysUpTime first and the status columns after it, one after another: every
// port's ifOperStatus, and only then every port's ifLastChange (poll.ts -
// the one walk and the single walks both keep that order). A port that
// changes between its own two reads is seen with its OLD state and its NEW
// time. Judged as it stands that is a bounce - the same state at both
// polls, the value moved - and the next poll, finding the state changed and
// the value where it was, adds a change "the agent did not date". Two rows
// for one change: for a link coming up, a bounce that never happened; for a
// link going down, one drop on record twice.
//
// The value itself says when this may be so: it dates the change AT OR
// AFTER this poll's own sysUpTime read (an age of zero or less), and the
// state read beside it is the state the row already held. That state
// cannot be trusted to be later than the change, so the poll does not judge
// the port and stores nothing. The row stays as the last poll left it, and
// the next poll - which reads the state long after the change - judges the
// two together: one row, with its kind, its states and its time. A bounce
// whose return landed inside the read is one row too, a poll late.
//
// ONE POLL, NEVER TWO RUNNING. An agent that answers ifLastChange with
// "now" says "changed during this read" on every poll, and so does a port
// that really drops as each poll arrives. Held every time, neither would
// ever be recorded. So the caller remembers which ports the last poll
// found so (midRead), and a port found so on two polls running is judged
// as it stands - what was done before this existed, a poll later. The
// memory is the collector's and goes with it: losing it costs one more poll
// of waiting, never a wrong row.
//
// WHAT THIS DOES NOT REACH. The admin status is read before the state, so
// a port shut between THOSE two reads is still recorded as a change rather
// than an admin's. An agent whose own ifOperStatus lags its ifLastChange
// by longer than a read answers like a port that changed before the poll
// began: a bounce, then an undated change, as before. And a port that
// changes twice around one read - once before its state is read, once
// after - is a change (the state differs, so nothing is held) dated by
// the second, with the second recorded undated a poll later.
//
// A TIME THE PAGE MAY SHOW (step 2, sql/slice72.sql). The row keeps WHEN its
// value says the port last changed, on this box's clock, worked out once -
// at the poll that stored the value, when the agent's clock has drifted
// least from it - and never re-derived on a quiet poll. Three readings give
// no time, and say so rather than guess:
//   * 0. IF-MIB's own meaning: the port has not changed since the agent
//     started. "None since then" is knowledge; a time is not.
//   * a value AHEAD of sysUpTime by more than the allowance, on a poll that
//     concludes nothing. It is either a wrap (the agent has been up 497
//     days) or an agent that counts the column on some other clock, and the
//     two cannot be told apart from one reading.
//   * a change between two polls whose time is older than the row's last
//     reading allows. The port changed after that reading - that is what
//     "moved" means - so an older time is the agent's clock, not the port.
//     The change is still recorded; it is recorded without a time.
// A row stored before this existed takes its time at its next quiet poll,
// once. A poll that concludes nothing (a restart, mostly) and finds the SAME
// value takes the time again only when it lands far from the one held: the
// agent's clock began again, and the same number now means another moment.

import type { RestartVerdict } from './restart.ts';

/** TimeTicks wrap: 2^32 hundredths of a second. */
export const TICKS_WRAP = 2 ** 32;

/** How far ahead of sysUpTime an ifLastChange may read and still mean "after
 *  the read" rather than "before the wrap": five minutes, several times the
 *  poll's own deadline. */
export const AHEAD_TICKS = 5 * 60 * 100;

/** How much older than the row's last reading a change between two polls
 *  may claim to be, in seconds. The reading is stamped when its poll ENDS
 *  and the status was read near its start, so the allowance is a poll's
 *  length, generously; a clock that is wrong is wrong by far more. */
export const DATE_SLACK_S = 120;

/** How far a time taken again must land from the one held to replace it, in
 *  seconds - on a poll that concluded nothing and found the same value. */
export const REDATE_S = 600;

export interface LinkInput {
    /** The ifLastChange the row holds from the last poll that stored one. */
    storedTicks: number | null;
    /** This poll's ifLastChange; null when the agent did not serve it here. */
    nowTicks: number | null;
    /** This poll's sysUpTime in ticks; null when it was not answered. */
    upTicks: number | null;
    /** ifOperStatus the row held, and this poll's. */
    prevOper: number | null;
    nowOper: number | null;
    /** ifAdminStatus the row held, and this poll's. */
    prevAdmin: number | null;
    nowAdmin: number | null;
    /** The poll's restart verdict (restart.ts). */
    restart: RestartVerdict['kind'];
    /** sysUpTime read lower than the last poll's, and it was not the wrap. */
    uptimeFell: boolean;
    /** The row was created or re-keyed by this poll. */
    fresh: boolean;
    /** The time the row holds for its stored value (entities.lc_ts), ms on
     *  this box's clock; null when it holds none. */
    storedAtMs: number | null;
    /** When this poll read sysUpTime, ms on this box's clock. */
    readMs: number;
    /** When the row was last read (entities.lv_ts), ms; null when never. */
    lastReadMs: number | null;
    /** The last poll found this port changed during its own read (its
     *  verdict's midRead), whether it held the port or judged it. The
     *  caller's memory; false when it has none. */
    midReadLast: boolean;
}

export interface LinkEvent {
    kind: 'bounce' | 'change' | 'admin';
    fromOper: number | null;
    toOper: number | null;
    /** Whether ifLastChange moved. False is a change the two polls saw and
     *  the agent did not date. */
    moved: boolean;
    /** How long before the sysUpTime read the agent says the port last
     *  changed, in seconds; negative when it changed after the read. Null
     *  when the value did not move, no sysUpTime was read, or the time is
     *  older than the row's last reading allows (the header says why). */
    agoS: number | null;
}

export interface LinkVerdict {
    /** The value to store - when it differs from the stored one, or when
     *  the row's time for it is owed; undefined leaves the row alone - the
     *  steady state writes nothing. */
    store: number | undefined;
    /** With `store`: when the port last changed by the agent's account, ms
     *  on this box's clock; null when the reading gives no time. Absent
     *  when nothing is stored. */
    at?: number | null;
    event: LinkEvent | null;
    /** Present when the port's state read as the row held it and its value
     *  dates a change at or after this poll's own read (the header, "a
     *  change during the read"). With no event and nothing stored the port
     *  is HELD: the next poll judges it. With an event, the last poll had
     *  found it so already and this one judged it as it stands. Either way
     *  the caller hands it back as the next poll's midReadLast. */
    midRead?: true;
}

/** A TimeTicks reading inside its domain, or null. */
export function validTicks(v: number | null | undefined): number | null {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < TICKS_WRAP ? v : null;
}

/** Seconds between the port's last change and the sysUpTime read. */
export function changeAgoS(upTicks: number | null, lastChangeTicks: number): number | null {
    const up = validTicks(upTicks);
    if (up === null) return null;
    let d = up - lastChangeTicks;
    if (d < -AHEAD_TICKS) d += TICKS_WRAP;
    return d / 100;
}

/** ifAdminStatus down(2). */
const ADMIN_DOWN = 2;

/**
 * How long before the sysUpTime read a STANDING value says the port last
 * changed - a first reading, one after a restart, one stored before the row
 * kept a time: nothing bounds it but the agent's own clock. Null for 0
 * ("not since the agent started"), with no sysUpTime, and for a value ahead
 * of sysUpTime by more than the allowance (a wrap, or another clock).
 */
export function standingAgoS(upTicks: number | null, ticks: number): number | null {
    const up = validTicks(upTicks);
    if (up === null || ticks === 0 || ticks > up + AHEAD_TICKS) return null;
    return (up - ticks) / 100;
}

/**
 * The same for a value that MOVED between two polls: the wrap is allowed
 * (the port did change, so a value from before it is real), and the time
 * may not be older than the row's last reading by more than the slack.
 */
export function betweenAgoS(
    upTicks: number | null, ticks: number, readMs: number, lastReadMs: number | null,
): number | null {
    if (ticks === 0) return null;
    const ago = changeAgoS(upTicks, ticks);
    if (ago === null) return null;
    if (lastReadMs !== null && ago > (readMs - lastReadMs) / 1000 + DATE_SLACK_S) return null;
    return ago;
}

/**
 * Whether a value dates its port's change AT OR AFTER the sysUpTime read it
 * is set against - during the poll that read both, and so possibly after
 * that poll read the port's state. Never for 0 ("not since the agent
 * started"), with no sysUpTime, or for a value past the allowance, which is
 * the wrap and not a moment ago.
 */
export function duringRead(upTicks: number | null, ticks: number): boolean {
    if (ticks === 0) return false;
    const ago = changeAgoS(upTicks, ticks);
    return ago !== null && ago <= 0;
}

export function judgeLinkChange(i: LinkInput): LinkVerdict {
    const ticks = validTicks(i.nowTicks);
    // Not served for this port: nothing is known, and nothing is forgotten.
    if (ticks === null) return { store: undefined, event: null };
    const moved = ticks !== i.storedTicks;
    const atOf = (ago: number | null): number | null => (ago === null ? null : Math.round(i.readMs - ago * 1000));
    if (i.storedTicks === null || i.fresh || i.uptimeFell
        || i.restart === 'restarted' || i.restart === 'unknown') {
        const at = atOf(standingAgoS(i.upTicks, ticks));
        if (moved) return { store: ticks, at, event: null };
        // The same value through a poll that concludes nothing: its time is
        // taken again only when it is owed, or lands far from the one held.
        if (at !== null && (i.storedAtMs === null || Math.abs(at - i.storedAtMs) > REDATE_S * 1000)) {
            return { store: ticks, at, event: null };
        }
        return { store: undefined, event: null };
    }
    const known = i.prevOper !== null && i.nowOper !== null;
    const operChanged = known && i.prevOper !== i.nowOper;
    if (!moved && !operChanged) {
        // A quiet poll. A row that holds a value and no time for it - stored
        // before the row kept one - takes it now, once; a reading that gives
        // none leaves the row alone, so this never writes twice.
        if (i.storedAtMs === null) {
            const at = atOf(standingAgoS(i.upTicks, ticks));
            if (at !== null) return { store: ticks, at, event: null };
        }
        return { store: undefined, event: null };
    }
    // A CHANGE DURING THE READ (the header). The state is the one the row
    // held, and the value says the port changed after this poll began to
    // read: the state may have been read before the change. Held for the
    // next poll - nothing stored, so that poll sees the value move and the
    // state as it then is - unless the last poll found the port so too.
    const midRead = moved && known && !operChanged && duringRead(i.upTicks, ticks);
    if (midRead && !i.midReadLast) return { store: undefined, event: null, midRead: true };
    const adminChanged = i.prevAdmin !== null && i.nowAdmin !== null && i.prevAdmin !== i.nowAdmin;
    const kind: LinkEvent['kind'] = adminChanged || i.nowAdmin === ADMIN_DOWN ? 'admin'
        : known && !operChanged ? 'bounce'
        : 'change';
    if (!moved) {
        return { store: undefined, event: { kind, fromOper: i.prevOper, toOper: i.nowOper, moved, agoS: null } };
    }
    const agoS = betweenAgoS(i.upTicks, ticks, i.readMs, i.lastReadMs);
    return {
        store: ticks, at: atOf(agoS),
        event: { kind, fromOper: i.prevOper, toOper: i.nowOper, moved, agoS },
        ...(midRead ? { midRead: true as const } : {}),
    };
}

const OPER_WORDS = ['', 'up', 'down', 'testing', 'unknown', 'dormant', 'not present', 'lower layer down'];
const operWord = (v: number | null): string => (v === null ? 'unknown' : OPER_WORDS[v] ?? `state ${v}`);

/** One recorded change in words, for the collector's log. `afterHold`: the
 *  poll before this one held the port (a change during its own read), so
 *  the line says why it comes a poll late. */
export function linkLine(e: LinkEvent & { changeTs: Date | null }, afterHold = false): string {
    const when = e.changeTs === null ? ' - the agent gave no time for it that can be used'
        : ` - last at ${e.changeTs.toISOString().slice(11, 23)}Z`;
    const held = afterHold ? ' [the poll before saw the value move during its own read, and left it for this one]' : '';
    if (!e.moved) {
        // One change, and all that is known of it: a port's other changes
        // may well be dated (the page decides what it says of the agent).
        return `${operWord(e.fromOper)} -> ${operWord(e.toOper)} between two polls, and the agent's `
            + `ifLastChange did not move (it did not date this change)${held}`;
    }
    if (e.kind === 'bounce') {
        return `link bounced: ${operWord(e.toOper)} at both polls, and it changed at least once between them${when}${held}`;
    }
    const what = `${operWord(e.fromOper)} -> ${operWord(e.toOper)}`;
    return (e.kind === 'admin' ? `changed by an admin (${what})${when}` : `link changed ${what}${when}`) + held;
}

// --- what the page says about a port (step 2) ---------------------------------

/**
 * What is KNOWN about when a port last changed, for the interface table
 * (ruling 6: say what is known, never a blank that reads as "stable"):
 *
 *   at          the agent's own time for it (ts).
 *   seen        two polls saw its state change and the agent gave no time,
 *               so the time is the poll that noticed (ts) - within one poll
 *               interval of the truth, and said so.
 *   none        the agent reports no change since it started (the value 0).
 *   untimed     this agent does not time changes: its value cannot be read
 *               as a time, or it reads 0 on an agent already seen to leave
 *               a change undated.
 *   unreported  the agent does not answer the column for this port.
 */
export type LinkViewState = 'at' | 'seen' | 'none' | 'untimed' | 'unreported';

export interface LinkViewInput {
    /** entities.lc_ticks; null when never read or not served. */
    lcTicks: number | null;
    /** entities.lc_ts, ms. */
    atMs: number | null;
    /** When the newest change WITHOUT the agent's time was noticed on this
     *  port (link_events.ts where change_ts is null), ms; null when none. */
    undatedMs: number | null;
    /** When the newest change WITH it was noticed, ms; null when none. */
    datedSeenMs: number | null;
    /** Any port of the device has an undated change on record. */
    agentUndated: boolean;
}

export function linkView(i: LinkViewInput): { state: LinkViewState; ts: number | null } {
    // An undated change is the last word only until the agent dates one: a
    // dated change noticed after it means the time held is the newer.
    if (i.undatedMs !== null && (i.datedSeenMs === null || i.undatedMs > i.datedSeenMs)
        && (i.atMs === null || i.undatedMs > i.atMs)) {
        return { state: 'seen', ts: i.undatedMs };
    }
    if (i.atMs !== null) return { state: 'at', ts: i.atMs };
    if (i.lcTicks === null) return { state: 'unreported', ts: null };
    if (i.lcTicks === 0) return { state: i.agentUndated ? 'untimed' : 'none', ts: null };
    return { state: 'untimed', ts: null };
}
