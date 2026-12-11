// The rule guard's third refusal: two repeats that can share a run of
// characters, with more of the pattern after them (src/alerts/regex-shape.ts,
// 2026-11-28). Offline.
//
// What is REFUSED is not run here: those are the patterns that take seconds
// to never. What is ARMED is run, through the real compileRule, on lines
// built to be the worst this file can think of for it - the proof that the
// guard did not let a slow one through under an honest-looking name.
//
//   node tools/test-rule-guard.ts

import { sharedRun, sharedRunDetail } from '../src/alerts/regex-shape.ts';
import { compileRule, MATCH_TEXT_MAX, RULE_BUDGET_MS, type EventRule } from '../src/alerts/events.ts';

process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};
const rule = (pattern: string): EventRule => ({
    id: '1', name: 'r', pattern, isRegex: true, source: 'any', severity: 'warn', clearAfterS: 3600, enabled: true,
} as unknown as EventRule);
const armed = (pattern: string): boolean => compileRule(rule(pattern)).ok;

console.log('1. the patterns an outside review measured getting past the guard (seconds to never on one line)');
for (const p of [
    '(a+){3}$',
    '(a+){30}$',
    '[\\s\\S]*error[\\s\\S]*timeout[\\s\\S]*x',
    '[^x]*error[^x]*timeout[^x]*x',
    '.{0,}error.{0,}timeout.{0,}x',
    '\\S+y\\S+y\\S+z',
]) {
    eq(`${p} is refused`, armed(p), false);
}

console.log('2. the same shape in the clothes of an honest rule');
for (const [p, why] of [
    ['user \\S+@\\S+ logged in', 'an at-sign is a character \\S takes: a line of them is the cube'],
    ['\\w+\\w+ failed', 'two adjacent repeats of one class'],
    ['\\d+\\s*\\d+x', 'the optional space between can be nothing'],
    ['(\\w+\\s?){3}$', 'a repeated group whose last piece is optional'],
    ['\\S{1,4000}=\\S{1,4000};', 'a large bound is no bound'],
    ['src=.+ dst=[^ ]+ .+ denied', 'a wildcard and a class that both take the letters between'],
    ['(?:error|a+a+b)', 'inside an alternative of a group'],
    ['(\\S+y\\S+)z', 'the failing part is outside the group that holds the two'],
    ['(?:\\S+y\\S+|q)z', 'and outside a group with alternatives'],
    ['(\\S+,\\S+)+$', 'a group that repeats (the first refusal\'s, still refused)'],
    ['error|a+a+b', 'in the second alternative of the pattern'],
    ['\\w+( )?\\w+ failed', 'an optional group between can be absent'],
    ['\\S+?y\\S+?z', 'lazy repeats are the same shape'],
] as const) {
    eq(`${p} is refused - ${why}`, armed(p), false);
}

console.log('3. what must stay armed: the repeats share nothing, or nothing follows them');
const HONEST = [
    '(\\d+\\.){3}\\d+',
    '\\d+\\.\\d+\\.\\d+\\.\\d+ port \\d+',
    'user=\\S+ src=\\S+ dst=\\S+ denied',
    '[^"]*"[^"]*" rejected',
    '\\w+ \\w+ \\w+ failed',
    '%\\w+-\\d-\\w+: .* changed state',
    '(error|fail).*(timeout|refused)',
    'link (up|down) on port \\d+',
    'Interface \\S+, changed state to down',
    '\\S+@\\S+',
    '[^@\\s]+@\\S+ logged in',
    'a{2,5}b{2,5}c',
    '(?<port>ether\\d+|sfp\\S+) link down',
    '^\\s*\\d+\\s+errors?$',
    'temp(erature)? (is )?\\d+(\\.\\d+)?C',
    '[A-Z]{3}-\\d{4,}',
    'x{3}',
    // A REQUIRED group or anchor between two repeats is something the guard
    // cannot weigh, and it does not guess: timed below like the rest.
    '\\w+( |-)\\w+ failed',
    '\\w+\\b\\W+\\b\\w+ failed',
    'x(?:\\S+,\\S+)?',
];
for (const p of HONEST) eq(`${p} is armed`, armed(p), true);

console.log('4. every armed pattern above, timed on the worst lines this file can build for it');
{
    // Lines made of the pattern's own letters and of the usual suspects,
    // each cut to what a rule is tested against.
    const FILLERS = ['a', 'y', '@', '.', ' ', '1', '"', 'x', 'ab', '1.', 'a ', '@a', 'a=', 'error ', 'timeout ', 'error timeout ', '1.1.1.1.'];
    let worst = 0;
    let worstOf = '';
    for (const p of HONEST) {
        const c = compileRule(rule(p));
        if (!c.ok) continue;
        const words = p.match(/[A-Za-z]{2,}/g) ?? [];
        const fillers = [...FILLERS, ...words.map((w) => `${w} `), words.join(' ') + ' '];
        for (const f of fillers) {
            if (f === '') continue;
            for (const tail of ['', '!', '\u0000']) {
                const line = (f.repeat(Math.ceil(MATCH_TEXT_MAX / f.length)).slice(0, MATCH_TEXT_MAX - 1)) + tail;
                const t0 = performance.now();
                c.compiled.test(line);
                const ms = performance.now() - t0;
                if (ms > worst) { worst = ms; worstOf = `${p} on ${JSON.stringify(f)} x${Math.floor(MATCH_TEXT_MAX / f.length)}`; }
            }
        }
    }
    console.log(`       the slowest test was ${worst.toFixed(1)} ms: ${worstOf}`);
    // Held to five times the budget that disarms a rule, not to the budget:
    // one repeat is quadratic by design (about 15 ms here on the machine
    // this was written on) and a slower machine must not fail this for
    // being slow. What it is there to catch takes seconds.
    eq(`no armed pattern came near the seconds a refused one takes (under ${RULE_BUDGET_MS * 5} ms on every line)`, worst < RULE_BUDGET_MS * 5, true);
}

console.log('5. the finding, and its words');
{
    const s = sharedRun('\\S+y\\S+z');
    eq('it names the two repeats, what lies between, and a character they share', s, { first: '\\S+', second: '\\S+', between: 'y', example: 'y' });
    const d = s === null ? '' : sharedRunDetail(s);
    eq('the refusal says which, why, and what to write instead',
        [d.includes('"\\S+" and "\\S+"'), d.includes('"y"'), d.includes('ingest thread'), d.includes('[^@\\s]+')], [true, true, true, true]);
    eq('adjacent repeats have nothing between', sharedRun('a+a+b')?.between, '');
    eq('a pattern it cannot read is not judged', [sharedRun('a)b'), sharedRun('(?#x)a+a+b'), sharedRun('a\\')], [null, null, null]);
    eq('a brace that is no repeat is a brace', sharedRun('a{x}+b'), null);
    eq('a lookahead consumes nothing: what is inside it is judged on its own', sharedRun('(?=a+a+b)c') !== null, true);
    eq('and a pair with nothing able to fail after it is left alone', [sharedRun('a+a+'), sharedRun('a+a+b?'), sharedRun('a+a+$') !== null], [null, null, true]);
    eq('the first two refusals are still theirs: a nested repeat and two wildcards say so in their own words',
        [(compileRule(rule('(a+)+$')) as { detail: string }).detail.includes('repeats a group that already repeats'),
            (compileRule(rule('x.*y.*z')) as { detail: string }).detail.includes('more than one')], [true, true]);
}

console.log('6. refused where a rule is written; a rule already stored stays armed, and says so');
{
    const stored = (pattern: string) => compileRule(rule(pattern), { stored: true });
    const P = 'user \\S+@\\S+ logged in';
    const s = stored(P);
    eq('a stored rule of the new shape is armed all the same - an upgrade does not quietly stop an alert',
        [s.ok, s.ok && s.compiled.test('user root@console logged in')], [true, true]);
    eq('and carries the reason it would be refused today', s.ok && (s.compiled.warning ?? '').includes('can both take the same characters'), true);
    eq('written new, the same pattern is refused with that reason',
        [armed(P), (compileRule(rule(P)) as { detail: string }).detail === (s.ok ? s.compiled.warning : '')], [false, true]);
    eq('a stored rule with nothing wrong carries no warning',
        (stored('link (up|down) on port \\d+') as { compiled: { warning?: string } }).compiled.warning, undefined);
    eq('the two older refusals hold for a stored rule as they always did: it is not armed',
        [stored('(a+)+$').ok, stored('x.*y.*z').ok, stored('(').ok], [false, false, false]);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
