// The 32-bit counter rate (slice 28), pure so tools/test-counters.ts holds
// it without a database.
//
// A Counter32 wraps at 2^32 octets - under 4 seconds at 10Gb/s, 34 seconds
// at 1Gb/s - so on a 30-second poll a single wrap is NORMAL operation on a
// busy gigabit port, and the modulo below recovers it exactly. What cannot
// be recovered is a DOUBLE wrap (the counter lapped twice between polls):
// the delta aliases to a small, wrong, confident number. The parent
// (SNMPCanvas poller.js speedTrustAndClamp) carried a clamp for exactly
// this garbage; the fork dropped it when it went HC-only, and the
// operator's iperf drill brought the need back - their Windows Server DCs
// serve no ifHC at all.
//
// Two honest rules, one deliberate limitation:
//
//   1. A decrease is a WRAP, once. now < prev adds 2^32 and the delta is
//      exact - this is the working case, not the edge case.
//   2. THE CLAMP SAYS NULL, NOT A NUMBER. A rate that exceeds what the
//      interface's own speed can carry (past the same 1.5x margin
//      speed-trust uses for jitter) is aliasing or a reset misread as a
//      wrap - and inventing a clamped-to-ceiling reading would be a lie
//      told with confidence. null is "no reading", which the samples
//      schema, the charts and the alert rules already treat honestly.
//   3. LIMITATION, accepted with eyes open: a counter RESET (reboot) reads
//      as a wrap and can produce one plausible-but-false sample if it
//      lands under the clamp. The parent lived with the same; the alert
//      hysteresis (two breaching scans) absorbs a one-poll spike, and a
//      64-bit agent never enters this function at all. NARROWED BY SLICE
//      62: when sysUpTime shows the restart (collector/restart.ts), the poll
//      voids every rate for that interval and never calls this. What is
//      left is a reset the uptime cannot see - counters cleared by hand on
//      a running device, or an agent with no readable uptime.
//
// THE GATE THE CODE PRE-NAMED: speedtrust.ts has said since it was ported
// that "only a 64-bit counter may convict" an advertised speed - a 32-bit
// rate can itself be wrap garbage, and a false conviction would let that
// garbage into the graphs forever. The poll enforces it by passing
// speed-trust null rates for any interface on this path.

export const WRAP32 = 1n << 32n;

/**
 * Does this poll need the 32-bit octet counters at all?
 *
 * The poll reads them only for an interface that answered NEITHER 64-bit
 * counter (poll.ts, "THE 32-BIT FALLBACK": hasHc is the same test). Slice 28
 * walked both 32-bit columns on every device, always, because the poll had
 * no way to know before walking who would need them. It still has none -
 * but it does not need to know BEFORE: the 64-bit walks of this same poll
 * say it. So the 32-bit columns are a second, short round, asked only when
 * some interface the agent lists came back with no 64-bit counter. A device
 * whose every interface has them - most of any fleet - is spared two of the
 * poll's walks; one with none, or some, is read exactly as before, a round
 * later. Nothing is remembered between polls, so a firmware change that
 * takes the 64-bit counters away, or brings them, is seen by the poll it
 * happens on.
 *
 * `interfaces` is every index the agent listed (the ifType walk), not only
 * the ones tracked: an interface someone tracks may be of any type, and
 * asking for a superset costs a walk, where asking for too little would
 * blank a port's traffic.
 */
export function needsOctets32(
    interfaces: Iterable<string>, hcIn: { has: (idx: string) => boolean }, hcOut: { has: (idx: string) => boolean },
): boolean {
    for (const idx of interfaces) {
        if (!hcIn.has(idx) && !hcOut.has(idx)) return true;
    }
    return false;
}

/**
 * Octets per second from two Counter32 readings, wrap-adjusted and clamped
 * against the interface's own speed claim (override outranks advertised,
 * as everywhere). speedBps null means no claim - the structural bound
 * (a delta can never exceed 2^32 after the modulo) is then the only cap.
 */
export function rate32(
    now: bigint | null, prev: bigint | null, elapsedS: number,
    speedBps: number | null,
): number | null {
    if (now === null || prev === null) return null;
    if (elapsedS <= 0) return null;
    let delta = now - prev;
    if (delta < 0n) delta += WRAP32;
    if (delta < 0n || delta >= WRAP32) return null;   // not Counter32 arithmetic at all
    const octetsPerS = Number(delta) / elapsedS;
    if (speedBps !== null && speedBps > 0 && octetsPerS * 8 > speedBps * 1.5) return null;
    return octetsPerS;
}
