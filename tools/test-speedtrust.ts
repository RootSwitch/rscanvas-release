// Speed trust, offline. The rule is small and every branch has cost somebody
// something, so every branch has a control.
//
//   node tools/test-speedtrust.ts

import { readFileSync } from 'node:fs';
import { speedTrust, speedChangeLiftsConviction, SPEED_TRUST_MARGIN } from '../src/collector/speedtrust.ts';

let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); }
    else { fail++; console.log(`  FAIL ${label} - wanted ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
};
const G = 1_000_000_000;
const base = { advertisedBps: G, overrideBps: null, untrusted: false, inBps: null, outBps: null };

console.log('the conviction:');
eq('idle traffic on a 1G link is trusted at 1G',
    speedTrust({ ...base, inBps: 10e6, outBps: 5e6 }).trustedBps, G);
eq('exactly at the margin is NOT convicted - 10% is jitter',
    speedTrust({ ...base, inBps: G * SPEED_TRUST_MARGIN }).convictNow, false);
eq('one bit past the margin convicts',
    speedTrust({ ...base, inBps: G * SPEED_TRUST_MARGIN + 1 }).convictNow, true);
eq('and the convicting poll already reports utilization SUSPENDED, not computed',
    speedTrust({ ...base, inBps: 1.4 * G }).trustedBps, null);
eq('the worst direction is what convicts - out alone at 218% (the TrueNAS vtnet case)',
    speedTrust({ ...base, inBps: 100e6, outBps: 2.18 * G }).convictNow, true);
eq('worstBps names the rate that did it, for the log line',
    speedTrust({ ...base, inBps: 100e6, outBps: 2.18 * G }).worstBps, 2.18 * G);

console.log('\nprecedence:');
eq('an override outranks the advertised speed',
    speedTrust({ ...base, overrideBps: 10 * G }).trustedBps, 10 * G);
eq('an override is NEVER second-guessed - traffic far past it does not convict',
    speedTrust({ ...base, overrideBps: 100e6, inBps: 5 * G }).convictNow, false);
eq('and utilization still uses the override under that traffic',
    speedTrust({ ...base, overrideBps: 100e6, inBps: 5 * G }).trustedBps, 100e6);
eq('an already-untrusted speed stays suspended and does not re-convict',
    speedTrust({ ...base, untrusted: true, inBps: 5 * G }),
    { trustedBps: null, convictNow: false, worstBps: 5 * G });
eq('an override lifts a standing conviction for utilization purposes',
    speedTrust({ ...base, untrusted: true, overrideBps: 2 * G, inBps: 5 * G }).trustedBps, 2 * G);

console.log('\nno claim at all:');
eq('no advertised speed means nothing to trust and nothing to convict',
    speedTrust({ ...base, advertisedBps: null, inBps: 5 * G }),
    { trustedBps: null, convictNow: false, worstBps: 5 * G });
eq('a zero advertised speed is the same as none',
    speedTrust({ ...base, advertisedBps: 0, inBps: 5 * G }).convictNow, false);
eq('null rates convict nothing - counters settling are not evidence',
    speedTrust({ ...base, inBps: null, outBps: null }).convictNow, false);

console.log('\nlifting the conviction:');
eq('a changed advertised speed lifts it - the link re-negotiated',
    speedChangeLiftsConviction(true, G, 10 * G), true);
eq('an unchanged speed does not',
    speedChangeLiftsConviction(true, G, G), false);
eq('nothing to lift when not convicted',
    speedChangeLiftsConviction(false, G, 10 * G), false);

// 2026-11-22, found by the port-change drill on the lab: a port back at 10G
// from 1G was convicted on the poll that saw it rise - its rate judged
// against the row's old 1G, the mark written after the row had the new 10G -
// and its utilization stayed suspended at 10G.
console.log('\nthe poll that sees the claim change:');
const changed = { ...base, changedNow: true };
eq('a rate past the claim convicts nothing on the poll the claim changed - the interval ran under two claims',
    speedTrust({ ...changed, inBps: 5 * G }).convictNow, false);
eq('and utilization is computed against the new claim on that poll',
    speedTrust({ ...changed, advertisedBps: 10 * G, inBps: 1.5 * G }).trustedBps, 10 * G);
eq('a standing conviction - of the old claim - is not carried to the new one',
    speedTrust({ ...changed, advertisedBps: 10 * G, untrusted: true, inBps: 1.5 * G }),
    { trustedBps: 10 * G, convictNow: false, worstBps: 1.5 * G });
eq('the next poll, the claim unchanged, convicts as ever',
    speedTrust({ ...base, changedNow: false, inBps: 1.5 * G }).convictNow, true);
eq('an override still outranks everything on that poll',
    speedTrust({ ...changed, overrideBps: 2 * G, inBps: 5 * G }).trustedBps, 2 * G);
eq('a claim that changed to none leaves nothing to trust',
    speedTrust({ ...changed, advertisedBps: null, inBps: 5 * G }).trustedBps, null);

// The rule above is only as good as what the poll hands it: the defect was
// in the call, not in the rule. Read from the source, as the tracked-writer
// tests are.
console.log('\nwhat the poll hands it:');
{
    const poll = readFileSync(new URL('../src/collector/poll.ts', import.meta.url), 'utf8');
    const call = /speedTrust\(\{[^}]*\}\)/.exec(poll)?.[0] ?? '';
    eq('the speed this poll READ, not the row\'s', /advertisedBps: speedBps\b/.test(call), true);
    eq('and whether that speed is new',
        /changedNow: speedChangedNow\b/.test(call) && poll.includes('const speedChangedNow = speedBps !== row.speed_bps;'), true);
    eq('the log line names the speed that was judged',
        poll.includes('exceeds advertised ${Math.round((speedBps ?? 0) / 1e6)} Mbps'), true);
    eq('the device summary takes the new speed on that poll, not the old',
        poll.includes('((row.speed_untrusted && !speedChangedNow) || trust.convictNow) ? null : speedBps'), true);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
