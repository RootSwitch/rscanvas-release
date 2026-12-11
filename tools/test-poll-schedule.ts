// The poll schedule (src/collector/schedule.ts), offline. Two cases made it
// what it is: a device polled every 31 s against a 30 s interval, because
// each poll counted from when the last one finished (2026-09-30); and a
// fleet due all in the same second for ever after a restart, because a late
// poll started a new grid where it ran (2026-11-10).
//
//   node tools/test-poll-schedule.ts

import { pollTiming, pollPlaceMs, MIN_GAP_FRACTION, PollStartSpread } from '../src/collector/schedule.ts';

// House rule since test-walk: fail unless the run reaches its verdict.
process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};
const I = 30_000;
/** When a poll starting at `startMs` leaves the device next due. */
const nextDue = (id: string | number, startMs: number, intervalS = 30, last: number | null = startMs - 1, anchor: number | null = null): number =>
    pollTiming(last, anchor, intervalS, startMs, id).anchorMs + intervalS * 1000;
/** Devices due in each second of a 30 s cycle. */
const perSecond = (dues: number[], intervalMs = I): number[] => {
    const out = new Array<number>(intervalMs / 1000).fill(0);
    for (const d of dues) out[Math.floor((((d % intervalMs) + intervalMs) % intervalMs) / 1000)]!++;
    return out;
};

console.log('a device\'s place in its interval:');
{
    const ids = Array.from({ length: 30_000 }, (_, i) => i + 1);
    const places = ids.map((id) => pollPlaceMs(id, I));
    eq('inside the interval, for 30,000 ids', places.every((p) => Number.isInteger(p) && p >= 0 && p < I), true);
    eq('the same for the same id, as a number or as the string the store hands over',
        [pollPlaceMs(4711, I), pollPlaceMs('4711', I)], [pollPlaceMs(4711, I), pollPlaceMs(4711, I)]);
    const sec = perSecond(places);
    eq('30,000 ids handed out in a row fill every second within 1% of evenly (1,000 each)',
        [Math.min(...sec) >= 990, Math.max(...sec) <= 1010], [true, true]);
    const lab = perSecond(ids.slice(0, 1554).map((id) => pollPlaceMs(id, I)));
    eq('1,554 devices: no second holds more than 55 (even is 51.8) - it was 213 after one restart',
        Math.max(...lab) <= 55, true);
    const prod = perSecond(ids.slice(0, 31).map((id) => pollPlaceMs(id, I)));
    eq('31 devices: at most 2 in any second - it was 24', Math.max(...prod) <= 2, true);
    const sparse = perSecond(Array.from({ length: 1554 }, (_, i) => pollPlaceMs(10_001 + i * 7, I)));
    eq('ids with gaps between them spread as well', Math.max(...sparse) <= 60 && Math.min(...sparse) >= 44, true);
    const big = pollPlaceMs('9007199254740993', I);
    eq('an id past 2^53 has a place too', Number.isInteger(big) && big >= 0 && big < I, true);
    const odd = [pollPlaceMs('core-sw', I), pollPlaceMs('core-sw', I), pollPlaceMs('core-sx', I)];
    eq('an id that is not a number is stable, inside the interval, and its own',
        [odd[0] === odd[1], odd[0]! >= 0 && odd[0]! < I, odd[0] !== odd[2]], [true, true, true]);
    eq('the place is within the device\'s OWN interval: 60 s and 300 s',
        [pollPlaceMs(7, 60_000) < 60_000, pollPlaceMs(7, 300_000) < 300_000,
            Math.max(...Array.from({ length: 2000 }, (_, i) => pollPlaceMs(i + 1, 300_000))) > 290_000], [true, true, true]);
}

console.log('\nthe cadence of a device polled on time:');
{
    // Each poll starts `wait` after it is due and takes `pollMs`.
    const run = (id: number, polls: number, wait: number, pollMs: number): { spacing: number; exact: boolean } => {
        let last: number | null = null;
        let anchor: number | null = null;
        let start = 1_700_000_000_000;
        const starts: number[] = [];
        const dues: number[] = [];
        for (let i = 0; i < polls; i++) {
            if (anchor !== null) start = Math.max(start, anchor + I) + wait;
            starts.push(start);
            const t = pollTiming(last, anchor, 30, start, id);
            anchor = t.anchorMs;
            dues.push(anchor + I);
            last = start + pollMs;
        }
        const from2 = starts.slice(1);
        return {
            spacing: (from2.at(-1)! - from2[0]!) / (from2.length - 1) / 1000,
            exact: dues.slice(1).every((d, i) => i === 0 || d - dues.slice(1)[i - 1]! === I),
        };
    };
    eq('a 500 ms tick wait and a 500 ms poll, a thousand times: 30 s between polls, every due time one interval on',
        run(17, 1000, 500, 500), { spacing: 30, exact: true });
    eq('a 20 s poll (a dead agent\'s retries) keeps the same cadence', run(18, 200, 900, 20_000), { spacing: 30, exact: true });
    // What it replaced: due one interval after the last poll FINISHED.
    let last = 0;
    let start = 0;
    const starts: number[] = [];
    for (let i = 0; i < 200; i++) { start = Math.max(start, i === 0 ? 0 : last + I) + 500; starts.push(start); last = start + 500; }
    eq('finish-anchored, as before slice 56: 31 s - the drift the grid removed',
        Number(((starts.at(-1)! - starts[1]!) / (starts.length - 2) / 1000).toFixed(3)), 31);
}

console.log('\none poll at a time:');
{
    const id = 4711;
    const place = pollPlaceMs(id, I);
    const g = 1_700_000_000_000 - (1_700_000_000_000 % I) + place;     // one of the device's places
    eq('on time: due exactly one interval later', nextDue(id, g + 400, 30, g - 25_000, g - I), g + I);
    eq('...and its lag is its start against when it was due', pollTiming(g - 25_000, g - I, 30, g + 400, id).lagMs, 400);
    eq('started early by the clock (a skew): lag 0, the cadence holds',
        [pollTiming(g - 25_000, g - I, 30, g - 10, id).lagMs, nextDue(id, g - 10, 30, g - 25_000, g - I)], [0, g + I]);
    eq(`late by exactly half an interval (${MIN_GAP_FRACTION}): still one interval after it was DUE`,
        nextDue(id, g + I / 2, 30, g - 25_000, g - I), g + I);
    eq('a millisecond later than that: it waits for its next place - a cycle skipped, never a poll owed',
        nextDue(id, g + I / 2 + 1, 30, g - 25_000, g - I), g + 2 * I);
    eq('late by 8 s keeps its cadence (a quarter-interval rule would have made it wait 52 s)',
        nextDue(id, g + 8_000, 30, g - 25_000, g - I) - (g + 8_000), 22_000);
    eq('after an hour\'s outage: polled once, then its place - not a run of back-to-back polls',
        [pollTiming(g - 3_600_000, g - 3_600_000 - I, 30, g + 11_111, id).lagMs, nextDue(id, g + 11_111, 30, g - 3_600_000, g - 3_600_000 - I)],
        [3_600_000 - I + 11_111 + I, g + I]);
    const first = pollTiming(null, null, 30, g + 20_000, id);
    eq('never polled: no lag, and its next poll is at its place', [first.lagMs, first.anchorMs + I], [null, g + 2 * I]);
    eq('first poll after the upgrade that added the grid (no anchor yet): last_poll_ts stands in for the lag',
        pollTiming(g, null, 30, g + 30_800, id).lagMs, 800);
    const p300 = pollPlaceMs(id, 300_000);
    const g300 = 1_700_000_100_000 - (1_700_000_100_000 % 300_000) + p300;
    eq('the interval is the device\'s own: 300 s, on time, is due 300 s later', nextDue(id, g300 + 1_000, 300, g300 - 200_000, g300 - 300_000), g300 + 300_000);
}

console.log('\nthe gap after any poll, whatever happened:');
{
    // A deterministic scatter of ids, start times and intervals.
    let seed = 12345;
    const rnd = (): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
    let lo = Infinity, hi = 0, off = 0;
    for (let i = 0; i < 20_000; i++) {
        const intervalS = [30, 60, 300][Math.floor(rnd() * 3)]!;
        const id = 1 + Math.floor(rnd() * 50_000);
        const start = 1_700_000_000_000 + Math.floor(rnd() * 86_400_000);
        const due = nextDue(id, start, intervalS);
        const gap = (due - start) / (intervalS * 1000);
        lo = Math.min(lo, gap); hi = Math.max(hi, gap);
        if ((due - pollPlaceMs(id, intervalS * 1000)) % (intervalS * 1000) !== 0) off++;
    }
    eq('20,000 polls at any moment: the next is never due in under half an interval, never a full one and a half later',
        [lo >= 0.5, hi < 1.5], [true, true]);
    eq('...and is always at one of the device\'s own places', off, 0);
}

console.log('\na fleet, late all at once:');
{
    const ids = Array.from({ length: 1554 }, (_, i) => 20_000 + i);
    const T = 1_700_000_000_000;
    // A RESTART: every device overdue, cleared by 24 slots in a six-second burst.
    const burst = ids.map((_, i) => T + Math.floor(i / 1554 * 6_000));
    const old = perSecond(burst.map((s) => s + I));      // the old rule: each anchored where it ran
    const now = perSecond(ids.map((id, i) => nextDue(id, burst[i]!)));
    eq('the old rule left the fleet where the burst put it: six seconds hold all 1,554',
        [old.filter((n) => n > 0).length, Math.max(...old) >= 250], [6, true]);
    eq('now, one interval on, no second holds more than 55 of the 1,554', Math.max(...now) <= 55, true);
    const gaps = ids.map((id, i) => (nextDue(id, burst[i]!) - burst[i]!) / I);
    eq('and no device waits less than half an interval or as much as one and a half for it',
        [Math.min(...gaps) >= 0.5, Math.max(...gaps) < 1.5], [true, true]);
    // The second poll after the burst is on time: the spread holds.
    const second = perSecond(ids.map((id, i) => { const d = nextDue(id, burst[i]!); return nextDue(id, d + 300, 30, d - 1, d - I); }));
    eq('the cycle after that is spread the same - nothing re-bunches it', Math.max(...second) <= 55, true);

    // A STALL: the collector stops for 40 s; what was due in it is polled when it resumes.
    const onPlace = ids.map((id) => T - (T % I) + pollPlaceMs(id, I));                 // each device's due time, spread
    const resume = T - (T % I) + 40_000;
    const after = ids.map((id, i) => {
        const due = onPlace[i]!;
        const start = due < resume ? resume + Math.floor(i / 1554 * 4_000) : due + 300;  // overdue ones in a burst
        return nextDue(id, start, 30, due - 1, due - I);
    });
    eq('after a 40 s stall the fleet is on its places again', Math.max(...perSecond(after)) <= 55, true);

    // A BULK ADD: 500 devices never polled, all due at once.
    const added = Array.from({ length: 500 }, (_, i) => 90_000 + i);
    const firsts = perSecond(added.map((id, i) => pollTiming(null, null, 30, T + i * 6, id).anchorMs + I));
    eq('500 devices added in one import start their lives spread (even is 16.7 a second), not in one burst',
        Math.max(...firsts) <= 20, true);
}

console.log('\nthe spread, counted:');
{
    const T = 1_700_000_000_000;
    const even = new PollStartSpread();
    for (let s = 0; s < 300; s++) for (let k = 0; k < 50; k++) even.note(T + s * 1000 + k * 19);
    eq('fifty polls started every second: peak 50, mean 50', even.read(T + 299_999), { peak: 50, mean: 50 });
    const bunched = new PollStartSpread();
    for (let c = 0; c < 10; c++) for (let k = 0; k < 1500; k++) bunched.note(T + c * 30_000 + Math.floor(k / 250) * 1000);
    eq('1,500 polls in the first six seconds of every thirty: the same mean, five times the peak',
        bunched.read(T + 299_999), { peak: 250, mean: 50 });
    eq('seconds older than the window are forgotten', even.read(T + 299_999 + 200_000).mean < 17, true);
    eq('...and all of them, in time', even.read(T + 900_000), { peak: 0, mean: 0 });
    const reused = new PollStartSpread();
    reused.note(T); reused.note(T + 300_000);       // the same slot of the ring, five minutes apart
    eq('a slot reused after five minutes starts again from zero', reused.read(T + 300_000), { peak: 1, mean: 0 });
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
