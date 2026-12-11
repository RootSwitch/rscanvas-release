// The link-change judgement (src/collector/linkchange.ts), offline.
//
//   node tools/test-linkchange.ts
//
// The cases are the plan's (SLICE-LINK-BOUNCE-PLAN.md, Testing): a bounce,
// an ordinary change, an admin change, a restart, a wrap, an agent stuck at
// 0, an agent that only ever reports its start time, and a re-dealt index -
// plus the ones that decide whether the steady state writes nothing, and
// (step 2) the ones that decide what time a page may show for a port and
// what it says when there is none.
//
// And a port that changes DURING a poll's read (2026-11-13): its state is
// read before its ifLastChange, so the poll sees the old state with the new
// time. Those cases are run as whole sequences of polls, the row carried
// from one to the next as poll.ts and the collector carry it, because the
// defect was never in one verdict - it was in what two of them added up to.

import {
    judgeLinkChange, changeAgoS, standingAgoS, betweenAgoS, duringRead, validTicks, linkLine, linkView,
    TICKS_WRAP, AHEAD_TICKS, DATE_SLACK_S, REDATE_S, type LinkInput,
} from '../src/collector/linkchange.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

const UP = 1, DOWN = 2;
const DAY_TICKS = 8_640_000, DAY_MS = 86_400_000;
/** When the poll read sysUpTime. */
const T = 1_800_000_000_000;
/** A quiet poll of a port up for a day on a box up ten, read thirty seconds
 *  after its last reading; the row holds the value and its time. */
const base: LinkInput = {
    storedTicks: 9 * DAY_TICKS, nowTicks: 9 * DAY_TICKS, upTicks: 10 * DAY_TICKS,
    prevOper: UP, nowOper: UP, prevAdmin: UP, nowAdmin: UP,
    restart: 'running', uptimeFell: false, fresh: false,
    storedAtMs: T - DAY_MS, readMs: T, lastReadMs: T - 30_000, midReadLast: false,
};
const j = (over: Partial<LinkInput>): ReturnType<typeof judgeLinkChange> => judgeLinkChange({ ...base, ...over });
const QUIET = { event: null };
/** The time a value `ticks` gives against base's sysUpTime, ms. */
const atFor = (ticks: number, upTicks = base.upTicks!): number => T - (upTicks - ticks) * 10;

console.log('link-change judgement');

console.log('\nthe steady state writes nothing:');
eq('nothing moved, same state: no store, no event', j({}), QUIET);
eq('the store key is absent, not null, on a quiet poll', 'store' in j({}) && j({}).store === undefined, true);
eq('a port down at both polls with the value unmoved is quiet too', j({ prevOper: DOWN, nowOper: DOWN }), QUIET);
eq('an agent stuck at 0 on a port that never changes is quiet - 0 gives no time, so none is owed',
    j({ storedTicks: 0, nowTicks: 0, storedAtMs: null }), QUIET);

console.log('\na bounce - the case the poll alone cannot see:');
{
    // Up at both polls; ifLastChange moved to 12.34 s before the sysUpTime read.
    const v = j({ nowTicks: base.upTicks! - 1234 });
    eq('up at both polls and the value moved: a bounce, dated 12.34 s before the read - and the row takes that time', v, {
        store: base.upTicks! - 1234, at: T - 12_340,
        event: { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: 12.34 },
    });
    const d = j({ prevOper: DOWN, nowOper: DOWN, nowTicks: base.upTicks! - 500 });
    eq('down at both polls and the value moved is a bounce as well (something was plugged in and out)',
        d.event, { kind: 'bounce', fromOper: DOWN, toOper: DOWN, moved: true, agoS: 5 });
}

console.log('\nan ordinary change, now with its real time:');
eq('up -> down and the value moved: a change, dated',
    j({ nowOper: DOWN, nowTicks: base.upTicks! - 2900 }).event,
    { kind: 'change', fromOper: UP, toOper: DOWN, moved: true, agoS: 29 });
eq('a state the row never had (null before) cannot be called a bounce: a change',
    j({ prevOper: null, nowTicks: base.upTicks! - 100 }).event,
    { kind: 'change', fromOper: null, toOper: UP, moved: true, agoS: 1 });

console.log('\nan agent that does not keep it:');
{
    const v = j({ storedTicks: 0, nowTicks: 0, storedAtMs: null, nowOper: DOWN });
    eq('stuck at 0, and the two polls saw the port go down: recorded as a change the agent did not date',
        v, { event: { kind: 'change', fromOper: UP, toOper: DOWN, moved: false, agoS: null } });
    eq('...and nothing is stored for it', v.store, undefined);
    eq('an agent that only reports its start time reads the same: unmoved, undated',
        j({ storedTicks: 4200, nowTicks: 4200, prevOper: DOWN, nowOper: UP }).event,
        { kind: 'change', fromOper: DOWN, toOper: UP, moved: false, agoS: null });
    eq('not served at all (no value): nothing known, nothing stored, nothing recorded - even across a change',
        j({ nowTicks: null, nowOper: DOWN }), QUIET);
    eq('...and a stored value is not forgotten when one poll\'s walk came back short',
        j({ nowTicks: null }).store, undefined);
    eq('a value outside TimeTicks (negative, fractional, 2^32) is not served',
        [j({ nowTicks: -1 }), j({ nowTicks: 1.5 }), j({ nowTicks: TICKS_WRAP })], [QUIET, QUIET, QUIET]);
}

console.log('\nsomebody did it:');
eq('the admin status moved between the polls: admin, not a bounce or a change',
    j({ nowAdmin: DOWN, nowOper: DOWN, nowTicks: base.upTicks! - 300 }).event,
    { kind: 'admin', fromOper: UP, toOper: DOWN, moved: true, agoS: 3 });
eq('re-enabled: admin too',
    j({ prevAdmin: DOWN, prevOper: DOWN, nowAdmin: UP, nowOper: UP, nowTicks: base.upTicks! - 300 }).event?.kind, 'admin');
eq('shut at both polls and the value moved (opened and shut again in between): admin',
    j({ prevAdmin: DOWN, nowAdmin: DOWN, prevOper: DOWN, nowOper: DOWN, nowTicks: base.upTicks! - 300 }).event?.kind, 'admin');
eq('an admin status the agent did not report leaves it a bounce',
    j({ prevAdmin: null, nowAdmin: null, nowTicks: base.upTicks! - 300 }).event?.kind, 'bounce');

console.log('\nnothing is concluded, and the value is simply replaced - with the time it gives:');
eq('the first reading for a row: stored with its time (a day before the read), nothing recorded',
    j({ storedTicks: null, storedAtMs: null }), { store: base.nowTicks, at: T - DAY_MS, event: null });
eq('...even when the two polls saw the state differ', j({ storedTicks: null, storedAtMs: null, nowOper: DOWN }).event, null);
eq('a restart reset every value to 0: stored, the time it held cleared, nothing recorded',
    j({ restart: 'restarted', nowTicks: 0, upTicks: 4000 }), { store: 0, at: null, event: null });
eq('a verdict that could not be reached is treated like a restart',
    j({ restart: 'unknown', nowTicks: 77 }), { store: 77, at: atFor(77), event: null });
eq('sysUpTime fell inside the restart judgement\'s two-minute allowance: still no bounce',
    j({ uptimeFell: true, nowTicks: 150, upTicks: 2000 }), { store: 150, at: T - 18_500, event: null });
eq('a restart poll where the value happens not to have moved, and gives the time the row holds, writes nothing',
    j({ restart: 'restarted' }), QUIET);
eq('a row this poll re-keyed holds another port\'s value: stored, nothing recorded',
    j({ fresh: true, nowTicks: 123_456 }), { store: 123_456, at: atFor(123_456), event: null });

console.log('\na port tracked again after a spell untracked (production, 2026-11-17):');
{
    // The row as that poll found it. The port was untracked for a day and
    // more; its link came up 25 h 13 min before this poll, in that spell.
    // Only tracked ports are judged, so the value the row holds is from
    // the day it was last tracked - and its state, kept on every poll
    // tracked or not, is this morning's. Fifteen seconds after tracking:
    const AGO_S = 25 * 3600 + 13 * 60;
    const cameUp = base.upTicks! - AGO_S * 100;
    const stale = { storedTicks: 7 * DAY_TICKS, storedAtMs: T - 3 * DAY_MS, nowTicks: cameUp, lastReadMs: T - 30_000 };
    eq('the old value set against the agent\'s, beside a state that never stopped being current: a bounce with no time - that never happened',
        j(stale), { store: cameUp, at: null, event: { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: null } });
    // What the judgement is given since: the statements that write
    // `tracked` clear the value and its time (held to it below).
    eq('with the value cleared when it was tracked: a first reading - stored with the time the link really came up, nothing recorded',
        j({ ...stale, storedTicks: null, storedAtMs: null }), { store: cameUp, at: T - AGO_S * 1000, event: null });
    eq('...whatever the state did meanwhile',
        j({ ...stale, storedTicks: null, storedAtMs: null, prevOper: DOWN }).event, null);
    const next = j({ storedTicks: cameUp, storedAtMs: T - AGO_S * 1000, nowTicks: cameUp, readMs: T + 30_000, lastReadMs: T });
    eq('and the poll after that is a quiet one', next, QUIET);
    const real = j({ storedTicks: cameUp, storedAtMs: T - AGO_S * 1000, nowTicks: base.upTicks! + 2000, upTicks: base.upTicks! + 3000,
        readMs: T + 30_000, lastReadMs: T });
    eq('a bounce after it has been read once is recorded as ever, with its time',
        real.event, { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: 10 });
}

// --- every writer of a port's `tracked` clears the stored value ------------------------------------
// Read from the source (as tools/test-noreading.ts reads it for the
// blank-poll count), so a statement added later is held to it as well.
console.log('\nevery statement that writes a port\'s `tracked` clears its stored ifLastChange:');
{
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../src/store/ops.ts', import.meta.url), 'utf8');
    // An assignment in a SET list: from SET to `tracked =` with no FROM or
    // WHERE between (a comparison in a WHERE is not a write).
    const SETS = /\bSET\b((?:(?!\bFROM\b|\bWHERE\b)[^;`])*?)\btracked\s*=/g;
    const clears = (stmt: string): boolean => /\blc_ticks\s*=\s*NULL\b/.test(stmt) && /\blc_ts\s*=\s*NULL\b/.test(stmt);
    const writers: Array<{ at: number; clears: boolean; sensorsOnly: boolean }> = [];
    for (let m = SETS.exec(src); m !== null; m = SETS.exec(src)) {
        const stmt = src.slice(src.lastIndexOf('UPDATE', m.index), src.indexOf('`', m.index));
        // The sensors' re-pin parks a FILESYSTEM row (repinSensors: its rows
        // come from sensorRowsForRepin, kind <> 'if'). It writes no port.
        writers.push({ at: src.slice(0, m.index).split('\n').length, clears: clears(stmt), sensorsOnly: /\bu\.park\b/.test(stmt) });
    }
    eq('three statements write `tracked` today (a number that moves is a reason to look)', writers.length, 3);
    eq('the two that can reach a port clear the value and its time',
        writers.filter((w) => !w.sensorsOnly).map((w) => w.clears), [true, true]);
    eq('and the one that does not is the sensors\' re-pin',
        writers.filter((w) => !w.clears).map((w) => w.sensorsOnly), [true]);
    eq('a statement that sets `tracked` and leaves the value is found wanting',
        clears('UPDATE entities e\n SET tracked = v.tracked, lv_blank_polls = 0\n FROM (SELECT 1) v'), false);
    eq('...and so is one that clears the value and keeps its time',
        clears('UPDATE entities e SET tracked = v.tracked, lc_ticks = NULL FROM (SELECT 1) v'), false);
}

console.log('\nthe 497-day wrap:');
{
    // sysUpTime wrapped an hour ago; the port last changed a day before the wrap.
    const up = 360_000, lc = TICKS_WRAP - DAY_TICKS;
    eq('a value from before the wrap is aged modulo 2^32', changeAgoS(up, lc), (360_000 + DAY_TICKS) / 100);
    eq('a wrapped poll still sees a bounce: any difference is "moved", never only "greater"',
        j({ restart: 'wrapped', storedTicks: TICKS_WRAP - DAY_TICKS, nowTicks: 359_000, upTicks: up }).event,
        { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: 10 });
    eq('a value SMALLER than the stored one without a restart is a change, not a reset',
        j({ storedTicks: TICKS_WRAP - 100, nowTicks: 50, upTicks: 80 }).event?.kind, 'bounce');
    eq('a quiet poll across the wrap (value unmoved) is quiet', j({ restart: 'wrapped' }), QUIET);
    eq('a bounce dated from just before the wrap keeps its time: the port did change, so the old value is real',
        j({ restart: 'wrapped', storedTicks: 5, nowTicks: TICKS_WRAP - 1000, upTicks: 500 }).event?.agoS, 15);
}

console.log('\nthe age:');
eq('changed after the sysUpTime read (the column is walked a moment later): a negative age, not a wrap',
    changeAgoS(1_000_000, 1_000_150), -1.5);
eq('just inside the allowance is still "after the read"', changeAgoS(1_000_000, 1_000_000 + AHEAD_TICKS), -AHEAD_TICKS / 100);
eq('past the allowance it is before the wrap',
    changeAgoS(1_000_000, 1_000_000 + AHEAD_TICKS + 1), (TICKS_WRAP - AHEAD_TICKS - 1) / 100);
eq('no sysUpTime read: no age', changeAgoS(null, 500), null);
eq('...and the bounce is still recorded, undated - its value stored with no time',
    j({ upTicks: null, nowTicks: 12345 }), {
        store: 12345, at: null, event: { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: null },
    });
eq('validTicks keeps 0 and the last tick, refuses the rest',
    [validTicks(0), validTicks(TICKS_WRAP - 1), validTicks(TICKS_WRAP), validTicks(null), validTicks(Number.NaN)],
    [0, TICKS_WRAP - 1, null, null, null]);

console.log('\na time the page may show - a standing value (a first reading, a restart):');
eq('a value behind sysUpTime: that long ago', standingAgoS(10 * DAY_TICKS, 9 * DAY_TICKS), 86_400);
eq('0 is IF-MIB\'s "not since the agent started": no time', standingAgoS(10 * DAY_TICKS, 0), null);
eq('...so a first reading of 0 is stored with none', j({ storedTicks: null, storedAtMs: null, nowTicks: 0 }),
    { store: 0, at: null, event: null });
eq('a moment AFTER the read (walked later): a time just past it',
    j({ storedTicks: null, storedAtMs: null, nowTicks: base.upTicks! + 150 }).at, T + 1500);
eq('just inside the allowance still gives a time', standingAgoS(1_000_000, 1_000_000 + AHEAD_TICKS), -AHEAD_TICKS / 100);
eq('AHEAD of sysUpTime past the allowance - a wrap, or another clock - gives none: not a time 497 days old',
    standingAgoS(1_000_000, 1_000_000 + AHEAD_TICKS + 1), null);
eq('...and the value is still stored, so a later movement is seen',
    j({ storedTicks: null, storedAtMs: null, nowTicks: base.upTicks! + AHEAD_TICKS + 1 }),
    { store: base.upTicks! + AHEAD_TICKS + 1, at: null, event: null });
eq('no sysUpTime: no time', [standingAgoS(null, 500), j({ storedTicks: null, storedAtMs: null, upTicks: null }).at], [null, null]);

console.log('\na row stored before it kept a time takes one - once:');
eq('a quiet poll, a value held and no time for it: the same value stored again with its time',
    j({ storedAtMs: null }), { store: base.nowTicks, at: T - DAY_MS, event: null });
eq('...and with the time held, the next quiet poll writes nothing', j({ storedAtMs: T - DAY_MS }), QUIET);
eq('a time held that the agent\'s clock has since drifted from is NOT taken again on a quiet poll',
    j({ storedAtMs: T - DAY_MS - 3_600_000 }), QUIET);
eq('a value that gives no time is never written to say so: ahead of sysUpTime',
    j({ storedAtMs: null, storedTicks: base.upTicks! + AHEAD_TICKS + 1, nowTicks: base.upTicks! + AHEAD_TICKS + 1 }), QUIET);
eq('...nor with no sysUpTime read', j({ storedAtMs: null, upTicks: null }), QUIET);
eq('an undated change on such a row records the change and leaves the time for the next quiet poll',
    j({ storedAtMs: null, nowOper: DOWN }), { event: { kind: 'change', fromOper: UP, toOper: DOWN, moved: false, agoS: null } });

console.log('\nthe same value through a restart:');
eq('the agent\'s clock began again and the same number now means another moment: the time is taken again',
    j({ restart: 'restarted', storedAtMs: T - 40 * DAY_MS }), { store: base.nowTicks, at: T - DAY_MS, event: null });
eq('...at just past ten minutes from the one held', j({ restart: 'restarted', storedAtMs: T - DAY_MS - REDATE_S * 1000 - 1 }).store, base.nowTicks);
eq('...and not at ten minutes: a verdict that was no restart must not write on every poll',
    j({ restart: 'unknown', storedAtMs: T - DAY_MS - REDATE_S * 1000 }), QUIET);
eq('a row holding no time takes one through a restart too',
    j({ uptimeFell: true, storedAtMs: null }), { store: base.nowTicks, at: T - DAY_MS, event: null });
eq('0 before and 0 after a restart: nothing to write', j({ restart: 'restarted', storedTicks: 0, nowTicks: 0, storedAtMs: null }), QUIET);

console.log('\na change between two polls whose time the row\'s last reading does not allow:');
{
    const since = 30;
    eq('thirty seconds since the last reading, dated 29 s ago: believed', betweenAgoS(1_000_000, 1_000_000 - 2900, T, T - since * 1000), 29);
    eq('dated as old as the last reading plus the slack: still believed (the reading is stamped when its poll ends)',
        betweenAgoS(1_000_000, 1_000_000 - (since + DATE_SLACK_S) * 100, T, T - since * 1000), since + DATE_SLACK_S);
    eq('a tick older than that: no time', betweenAgoS(1_000_000, 1_000_000 - (since + DATE_SLACK_S) * 100 - 1, T, T - since * 1000), null);
    eq('a row never read before has nothing to bound it', betweenAgoS(1_000_000, 100, T, null), 9999);
    eq('a value that moved TO 0 gives no time', betweenAgoS(1_000_000, 0, T, T - 30_000), null);
    const v = j({ nowTicks: base.upTicks! - 3 * 360_000 });
    eq('a bounce the agent dates three hours back, thirty seconds after the last reading: recorded, stored, and neither given a time', v, {
        store: base.upTicks! - 3 * 360_000, at: null,
        event: { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: null },
    });
    eq('a device unreachable for an hour: a change dated forty minutes back is inside what its last reading allows',
        j({ lastReadMs: T - 3_600_000, nowOper: DOWN, nowTicks: base.upTicks! - 240_000 }).event?.agoS, 2400);
}

console.log('\na change during the read - one verdict:');
{
    const up = base.upTicks!;
    // Up at the last poll and up at this one; the value says the port
    // changed 0.45 s AFTER this poll read sysUpTime.
    const v = j({ nowTicks: up + 45 });
    eq('the state the row held, and a value dated after this poll\'s read: held - nothing concluded', v, { event: null, midRead: true });
    eq('...and nothing stored: the next poll must see the value move', v.store, undefined);
    eq('dated exactly at the read is "at or after" it: held', j({ nowTicks: up }), { event: null, midRead: true });
    const before = j({ nowTicks: up - 1 });
    eq('one tick BEFORE the read the state was read after the change: a bounce, as ever',
        before.event, { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: 0.01 });
    eq('...and that poll is not marked', 'midRead' in before, false);
    eq('found so at the last poll too: judged as it stands, and still marked - never held two polls running',
        j({ nowTicks: up + 45, midReadLast: true }), {
            store: up + 45, at: T + 450,
            event: { kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: -0.45 }, midRead: true,
        });
    const changed = j({ nowOper: DOWN, nowTicks: up + 45 });
    eq('a state that DIFFERS was read after the change, whenever the value says: recorded at once, with its time',
        changed, { store: up + 45, at: T + 450, event: { kind: 'change', fromOper: UP, toOper: DOWN, moved: true, agoS: -0.45 } });
    eq('a state the row never had cannot be "the same": not held',
        j({ prevOper: null, nowTicks: up + 45 }).event?.kind, 'change');
    eq('shut at both polls and the value dated after the read: held like any other',
        j({ prevAdmin: DOWN, nowAdmin: DOWN, prevOper: DOWN, nowOper: DOWN, nowTicks: up + 45 }), { event: null, midRead: true });
    eq('just inside the allowance is still "after the read": held', j({ nowTicks: up + AHEAD_TICKS }), { event: null, midRead: true });
    const wrap = j({ nowTicks: up + AHEAD_TICKS + 1 });
    eq('past the allowance it is the wrap, 497 days ago and not a moment ago: recorded, not held',
        [wrap.event?.kind, 'midRead' in wrap], ['bounce', false]);
    eq('no sysUpTime read: nothing says when, so nothing is held',
        'midRead' in j({ upTicks: null, nowTicks: 12345 }), false);
    eq('a poll that concludes nothing (a restart) stores the value as it always did, and holds nothing',
        j({ restart: 'restarted', nowTicks: up + 45 }), { store: up + 45, at: T + 450, event: null });
    eq('duringRead: at the read, after it, before it, 0, no sysUpTime, the wrap',
        [duringRead(1000, 1000), duringRead(1000, 1045), duringRead(1000, 999), duringRead(0, 0),
            duringRead(null, 5), duringRead(1_000_000, 1_000_000 + AHEAD_TICKS + 1)],
        [true, true, false, false, false, false]);
}

// --- a port across polls ------------------------------------------------------
//
// One row carried from poll to poll the way poll.ts and the collector carry
// it: the state and the reading time are the row's after every poll, the
// value and its time only when the verdict stores them, and the collector
// remembers a port found mid-read (and whether it was held) for one poll.

/** sysUpTime at the first poll of a sequence, ticks. */
const UP0 = 10 * DAY_TICKS;
/** The agent's ticks at `s` seconds after the first poll's sysUpTime read. */
const ticksAt = (s: number): number => UP0 + Math.round(s * 100);
/** What the agent answers at one poll: when (seconds after the first poll's
 *  read), the port's state, and the moment its ifLastChange dates on the
 *  same scale - null for a value of 0. */
interface Answer { atS: number; oper: number; changedAtS: number | null; admin?: number }
interface Row { poll: number; kind: string; from: number | null; to: number | null; atS: number | null; afterHold: boolean }
function across(
    start: { oper: number; admin?: number; ticks?: number },
    answers: Answer[],
    /** The collector restarted before this poll: its memory is gone. */
    forgetBefore = -1,
): { rows: Row[]; held: number[]; writes: number } {
    let storedTicks = start.ticks ?? UP0 - DAY_TICKS;
    let storedAtMs: number | null = storedTicks === 0 ? null : T - DAY_MS;
    let prevOper = start.oper, prevAdmin = start.admin ?? UP, lastReadMs = T - 30_000;
    // undefined: the last poll did not find it mid-read; else whether it held it.
    let memory: boolean | undefined;
    const rows: Row[] = [], held: number[] = [];
    let writes = 0;
    answers.forEach((a, poll) => {
        if (poll === forgetBefore) memory = undefined;
        const readMs = T + a.atS * 1000;
        const v = judgeLinkChange({
            storedTicks, nowTicks: a.changedAtS === null ? 0 : ticksAt(a.changedAtS), upTicks: ticksAt(a.atS),
            prevOper, nowOper: a.oper, prevAdmin, nowAdmin: a.admin ?? UP,
            restart: 'running', uptimeFell: false, fresh: false,
            storedAtMs, readMs, lastReadMs, midReadLast: memory !== undefined,
        });
        if (v.event !== null) {
            rows.push({
                poll, kind: v.event.kind, from: v.event.fromOper, to: v.event.toOper,
                atS: v.event.agoS === null ? null : Math.round((a.atS - v.event.agoS) * 100) / 100,
                afterHold: memory === true,
            });
        }
        if (v.store !== undefined || v.event !== null) writes++;
        if (v.store !== undefined) { storedTicks = v.store; storedAtMs = v.at ?? null; }
        if (v.midRead && v.event === null) held.push(poll);
        memory = v.midRead ? v.event === null : undefined;
        prevOper = a.oper; prevAdmin = a.admin ?? UP; lastReadMs = readMs;
    });
    return { rows, held, writes };
}
/** What the flapping rule counts in those rows (ops.ts alertScanLinkDrops):
 *  a bounce, or a change that left "up". */
const drops = (rows: Row[]): number =>
    rows.filter((r) => r.kind === 'bounce' || (r.kind === 'change' && r.from === UP && r.to !== UP)).length;

console.log('\na change during the read - across polls:');
{
    // THE CASE PRODUCTION SHOWED. The port is down; it comes up 0.45 s after
    // the poll's sysUpTime read - after its state was read, before its
    // ifLastChange was. The next two polls find it up, the value unmoved.
    const up = across({ oper: DOWN }, [
        { atS: 0, oper: DOWN, changedAtS: 0.45 }, { atS: 30, oper: UP, changedAtS: 0.45 }, { atS: 60, oper: UP, changedAtS: 0.45 },
    ]);
    eq('a link that comes UP between a port\'s two reads is ONE row: a change, down to up, at its own time',
        up.rows, [{ poll: 1, kind: 'change', from: DOWN, to: UP, atS: 0.45, afterHold: true }]);
    eq('...it is not a drop', drops(up.rows), 0);
    eq('...the first poll held it and wrote nothing; one write in all', [up.held, up.writes], [[0], 1]);

    const down = across({ oper: UP }, [{ atS: 0, oper: UP, changedAtS: 0.45 }, { atS: 30, oper: DOWN, changedAtS: 0.45 }]);
    eq('the mirror - a link that goes DOWN between them - is one row, up to down, at its own time',
        down.rows, [{ poll: 1, kind: 'change', from: UP, to: DOWN, atS: 0.45, afterHold: true }]);
    eq('...and ONE drop, not two', drops(down.rows), 1);

    const back = across({ oper: UP }, [
        { atS: 0, oper: UP, changedAtS: 0.2 }, { atS: 30, oper: UP, changedAtS: 0.2 }, { atS: 60, oper: UP, changedAtS: 0.2 },
    ]);
    eq('a real bounce whose return landed inside the read is one bounce, a poll late, at its own time',
        back.rows, [{ poll: 1, kind: 'bounce', from: UP, to: UP, atS: 0.2, afterHold: true }]);

    const two = across({ oper: UP }, [{ atS: 0, oper: UP, changedAtS: -12 }, { atS: 30, oper: DOWN, changedAtS: 15 }]);
    eq('a bounce BEFORE the read and a separate change after it stay two rows: the value moved twice',
        two.rows, [
            { poll: 0, kind: 'bounce', from: UP, to: UP, atS: -12, afterHold: false },
            { poll: 1, kind: 'change', from: UP, to: DOWN, atS: 15, afterHold: false },
        ]);
    eq('...two drops, nothing held', [drops(two.rows), two.held], [2, []]);

    const undone = across({ oper: UP }, [{ atS: 0, oper: UP, changedAtS: 0.45 }, { atS: 30, oper: UP, changedAtS: 10 }]);
    eq('a drop inside the read that came back before the next poll: one bounce, dated by its return',
        undone.rows, [{ poll: 1, kind: 'bounce', from: UP, to: UP, atS: 10, afterHold: true }]);

    const missed = across({ oper: DOWN }, [{ atS: 0, oper: DOWN, changedAtS: 0.45 }, { atS: 60, oper: UP, changedAtS: 0.45 }]);
    eq('held, and the device then missed a poll: still one change, still dated',
        missed.rows, [{ poll: 1, kind: 'change', from: DOWN, to: UP, atS: 0.45, afterHold: true }]);

    const shut = across({ oper: UP }, [
        { atS: 0, oper: UP, changedAtS: 0.45 }, { atS: 30, oper: DOWN, admin: DOWN, changedAtS: 0.45 },
    ]);
    eq('a port an admin shut between its two reads is one row, and an admin\'s',
        shut.rows, [{ poll: 1, kind: 'admin', from: UP, to: DOWN, atS: 0.45, afterHold: true }]);
    eq('...so it is not a drop', drops(shut.rows), 0);

    const enabled = across({ oper: DOWN, admin: DOWN }, [
        { atS: 0, oper: DOWN, admin: UP, changedAtS: 0.45 }, { atS: 30, oper: UP, admin: UP, changedAtS: 0.45 },
    ]);
    eq('a port enabled before the poll whose link came up inside its read: one row, down to up',
        enabled.rows, [{ poll: 1, kind: 'change', from: DOWN, to: UP, atS: 0.45, afterHold: true }]);
}

console.log('\nwhat must stay as it was:');
{
    const never = across({ oper: UP, ticks: 0 }, [{ atS: 0, oper: DOWN, changedAtS: null }, { atS: 30, oper: UP, changedAtS: null }]);
    eq('an agent that never dates a change (0 for ever): each change recorded as the polls saw it, undated, at once',
        never.rows, [
            { poll: 0, kind: 'change', from: UP, to: DOWN, atS: null, afterHold: false },
            { poll: 1, kind: 'change', from: DOWN, to: UP, atS: null, afterHold: false },
        ]);
    eq('...nothing held', never.held, []);

    // An agent that answers ifLastChange with "now": every poll's value says
    // "changed during this read". Held every time it would never be heard of.
    const now = across({ oper: UP }, [0, 30, 60, 90].map((atS) => ({ atS, oper: UP, changedAtS: atS + 0.3 })));
    eq('an agent whose value is always "now" is held ONCE, then recorded on every poll as before',
        [now.held, now.rows.map((r) => [r.poll, r.kind, r.atS, r.afterHold])],
        [[0], [[1, 'bounce', 30.3, true], [2, 'bounce', 60.3, false], [3, 'bounce', 90.3, false]]]);
    const forgot = across({ oper: UP }, [0, 30, 60, 90].map((atS) => ({ atS, oper: UP, changedAtS: atS + 0.3 })), 2);
    eq('the collector restarted and lost its memory: one more poll of waiting, and no row that is wrong',
        [forgot.held, forgot.rows.map((r) => [r.poll, r.kind])], [[0, 2], [[1, 'bounce'], [3, 'bounce']]]);
}

console.log('\nwhat the page says about a port:');
{
    const v = (o: Partial<Parameters<typeof linkView>[0]>): ReturnType<typeof linkView> => linkView({
        lcTicks: 5000, atMs: T - 3_600_000, undatedMs: null, datedSeenMs: null, agentUndated: false, ...o,
    });
    eq('a time the agent gave: that time', v({}), { state: 'at', ts: T - 3_600_000 });
    eq('0 and nothing on record: none since the agent started', v({ lcTicks: 0, atMs: null }), { state: 'none', ts: null });
    eq('no value at all: not reported - never "none"', v({ lcTicks: null, atMs: null }), { state: 'unreported', ts: null });
    eq('a value that could not be read as a time: this agent does not time changes', v({ atMs: null }), { state: 'untimed', ts: null });
    eq('0 on an agent seen to leave a change undated cannot be trusted to mean "none"',
        v({ lcTicks: 0, atMs: null, agentUndated: true }), { state: 'untimed', ts: null });
    eq('...but its ports that DO carry a time keep it', v({ agentUndated: true }), { state: 'at', ts: T - 3_600_000 });
    eq('two polls saw a change the agent did not date, after the time held: about when it was noticed',
        v({ undatedMs: T - 60_000 }), { state: 'seen', ts: T - 60_000 });
    eq('...on a port at 0 as well', v({ lcTicks: 0, atMs: null, undatedMs: T - 60_000, agentUndated: true }), { state: 'seen', ts: T - 60_000 });
    eq('an undated change OLDER than the time held is history: the time held stands',
        v({ undatedMs: T - 7_200_000 }), { state: 'at', ts: T - 3_600_000 });
    eq('a dated change noticed after the undated one: the agent has dated since, and its time stands - even an earlier one',
        v({ atMs: T - 90_000, undatedMs: T - 60_000, datedSeenMs: T - 30_000 }), { state: 'at', ts: T - 90_000 });
    eq('a dated change noticed BEFORE the undated one does not hide it',
        v({ undatedMs: T - 60_000, datedSeenMs: T - 3_500_000 }), { state: 'seen', ts: T - 60_000 });
}

console.log('\nthe log line:');
{
    const at = new Date('2026-11-05T03:55:49.420Z');
    eq('a bounce says both polls, "at least once" and the time',
        linkLine({ kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: 3, changeTs: at }),
        'link bounced: up at both polls, and it changed at least once between them - last at 03:55:49.420Z');
    eq('a change names both states',
        linkLine({ kind: 'change', fromOper: UP, toOper: DOWN, moved: true, agoS: 3, changeTs: at }),
        'link changed up -> down - last at 03:55:49.420Z');
    eq('an admin change says so',
        linkLine({ kind: 'admin', fromOper: UP, toOper: DOWN, moved: true, agoS: 3, changeTs: at }),
        'changed by an admin (up -> down) - last at 03:55:49.420Z');
    eq('an undated change says the agent did not date it',
        linkLine({ kind: 'change', fromOper: DOWN, toOper: UP, moved: false, agoS: null, changeTs: null }),
        'down -> up between two polls, and the agent\'s ifLastChange did not move (it did not date this change)');
    eq('a change the poll before held says why it comes a poll late',
        linkLine({ kind: 'change', fromOper: DOWN, toOper: UP, moved: true, agoS: 29.55, changeTs: at }, true),
        'link changed down -> up - last at 03:55:49.420Z [the poll before saw the value move during its own read, and left it for this one]');
    eq('...and so does a bounce', linkLine({ kind: 'bounce', fromOper: UP, toOper: UP, moved: true, agoS: 29.8, changeTs: at }, true)
        .endsWith('last at 03:55:49.420Z [the poll before saw the value move during its own read, and left it for this one]'), true);
    eq('a state outside the words is named by number, and a value that moved with no usable time says that',
        linkLine({ kind: 'change', fromOper: 7, toOper: 9, moved: true, agoS: null, changeTs: null }),
        'link changed lower layer down -> state 9 - the agent gave no time for it that can be used');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
