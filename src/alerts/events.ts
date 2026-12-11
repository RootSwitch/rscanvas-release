// Event-driven alerting: the pure half. Rule compilation, per-message
// matching, and the flush accumulator. No database, no sockets, no timers -
// the ingest worker owns the I/O, tools/test-events.ts owns these decisions.
//
// THE CENTRAL PROPERTY, from the decided design (SLICE-6-PLAN, 2026-08-02):
// an edge never raises through a scan-counting machine. A matching message
// births an alert ACTIVE in one step, and the upsert keyed by
// event|<ruleId>|<host> IS the rate limiter - the pre-registered requirement
// is 10,000 matching messages producing ONE row and ONE notification. The
// first stage of that limiter lives here: matches accumulate in memory per
// key, and a flush emits ONE row per key however many messages fed it.

import { sharedRun, sharedRunDetail } from './regex-shape.ts';

export interface EventRule {
    id: string;
    name: string;
    pattern: string;
    isRegex: boolean;
    source: 'any' | 'syslog' | 'trap';
    severity: 'warn' | 'crit';
    /** The device names a scoped rule listens to (slice 70), resolved from
     *  its device, location or application when the rules load; null or
     *  absent for a rule that hears every sender. An empty list hears no
     *  one - a scope whose group has emptied is not "everywhere". */
    scopeDevices?: string[] | null;
}

/** What a rule's scope can name (slice 70). */
export const RULE_SCOPE_KINDS = ['device', 'location', 'application'] as const;
export type RuleScopeKind = typeof RULE_SCOPE_KINDS[number];

/**
 * A scope as a request sends it: no kind (or "everywhere") is every sender;
 * otherwise a known kind and a non-empty name. Pure - the route then asks
 * the store whether any device answers to it.
 */
export function parseRuleScope(
    kind: unknown, value: unknown,
): { ok: true; kind: RuleScopeKind | null; value: string | null } | { ok: false; detail: string } {
    if (kind === undefined || kind === null || kind === '' || kind === 'everywhere') {
        return { ok: true, kind: null, value: null };
    }
    if (!(RULE_SCOPE_KINDS as readonly unknown[]).includes(kind)) {
        return { ok: false, detail: 'a rule\'s scope is a device, a location or an application, or everywhere' };
    }
    const v = String(value ?? '').trim();
    if (v === '') return { ok: false, detail: `name the ${String(kind)} the rule listens to` };
    if (v.length > 200) return { ok: false, detail: 'a scope name is at most 200 characters' };
    return { ok: true, kind: kind as RuleScopeKind, value: v };
}

/** The scope in words, for the page and the audit log. */
export function scopeWords(kind: string | null | undefined, value: string | null | undefined): string {
    return kind ? `${kind} ${value ?? ''}`.trim() : 'every sender';
}

export interface CompiledRule {
    rule: EventRule;
    /** The scope as lower-cased names, or null for every sender. */
    scope: Set<string> | null;
    /** True when this message text matches. Never throws. */
    test: (msg: string) => boolean;
    /** Can this test backtrack at all? Only regex rules can; a substring
     *  match is linear, so only these are worth timing. */
    risky: boolean;
    /** Why this rule would be refused if it were written today, when it was
     *  armed all the same because it is already stored (compileRule). */
    warning?: string;
}

/** Patterns longer than this are refused at compile - a length cap is the
 *  cheap half of the ReDoS posture recorded in SLICE-10-PLAN item 4. */
export const MAX_PATTERN_LENGTH = 512;

/**
 * NESTED-QUANTIFIER REFUSAL, the half of the ReDoS posture that was missing
 * (2026-08-31, independent review S3).
 *
 * `MAX_PATTERN_LENGTH` bounds how LONG a pattern is and says nothing about
 * how long it RUNS. `(a+)+$` is seven characters. The subject can be a whole
 * datagram - `MAX_DATAGRAM_BYTES` is 8192 - and `test` runs per message on
 * the INGEST thread, the one thread in the system that owns the UDP sockets
 * and carries the never-drop invariant. A stall there costs
 * accepted-but-unwritten datagrams.
 *
 * THE TRIGGER IS ORDINARY, NOT ADVERSARIAL, which is what makes this worth
 * refusing rather than merely counting. `.*(error|fail).*(timeout|refused).*`
 * is a rule an admin writes at 3am while debugging; the messages arrive from
 * unauthenticated sources by design. The rule was authored honestly and the
 * thread stops.
 *
 * WHY REFUSE AT COMPILE RATHER THAN TIME IT AT RUN. JavaScript cannot
 * interrupt a regex - there is no preemption, no timeout, no way back until
 * the engine returns. So a budget can only ever notice AFTER the stall it was
 * meant to prevent. Refusal happens at authoring time, in front of the person
 * who can fix it, before it has run once. The runtime budget below is the
 * backstop for what this misses, not the primary control.
 *
 * WHAT IT CATCHES: a quantifier applied to a group whose body already
 * contains one - `(a+)+`, `(a*)*`, `([a-z]+){2,}`, `((x+))+`. That is the
 * classic exponential shape and the one that shows up in real incidents.
 *
 * WHAT IT DOES NOT CATCH, stated because a checker with unwritten limits gets
 * trusted for things it never did: overlapping alternations like `(a|a)*`,
 * and polynomial cases like `.*.*=.*`. Deciding those needs real analysis of
 * the automaton rather than a scan. This is a floor, and the runtime disarm
 * is what covers the rest.
 */
export function nestedQuantifier(pattern: string): { at: number; group: string } | null {
    // A tiny scanner rather than a regex over a regex: escapes and character
    // classes both contain characters that would otherwise read as syntax,
    // and getting THAT wrong is how a guard starts refusing valid rules.
    const stack: Array<{ start: number; hasQuant: boolean }> = [];
    let topHasQuant = false;
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '\\') { i += 1; continue; }
        if (ch === '[') {
            while (i < pattern.length && pattern[i] !== ']') {
                if (pattern[i] === '\\') i += 1;
                i += 1;
            }
            continue;
        }
        if (ch === '(') { stack.push({ start: i, hasQuant: topHasQuant }); topHasQuant = false; continue; }
        if (ch === ')') {
            const g = stack.pop();
            const bodyHadQuant: boolean = topHasQuant;
            // Does a quantifier follow the group?
            const next = pattern[i + 1];
            let quantified = next === '*' || next === '+';
            if (next === '{') {
                // {n} is bounded and safe; {n,} and {n,m} with a large m are
                // the repeat that matters.
                const close = pattern.indexOf('}', i + 1);
                const body = close === -1 ? '' : pattern.slice(i + 2, close);
                quantified = body.includes(',');
            }
            if (quantified && bodyHadQuant && g !== undefined) {
                return { at: g.start, group: pattern.slice(g.start, Math.min(i + 2, pattern.length)) };
            }
            // A quantified group is itself a quantifier as far as ITS parent
            // is concerned, so `((a+))+` is caught at the outer level too.
            topHasQuant = (g?.hasQuant ?? false) || bodyHadQuant || quantified;
            continue;
        }
        if (ch === '*' || ch === '+') { topHasQuant = true; continue; }
        if (ch === '{' && pattern.slice(i + 1, pattern.indexOf('}', i) + 1).includes(',')) {
            topHasQuant = true;
        }
    }
    return null;
}

/**
 * THE POLYNOMIAL HALF (2026-10-01, review F3). The refusal above catches the
 * exponential shape; the patterns operators actually write are polynomial, and
 * the review measured them where the budget below could not help:
 * `.*(error|fail).*(timeout|refused).*` took 22.7 s on an 8 KB line of
 * "error error ...", and `.*error` took 54 ms on an 8 KB line with no match -
 * over the budget, so ONE datagram from anyone disarmed the rule. That is an
 * alert-evasion primitive: the line that disarms the rule can come just before
 * the line the rule exists to catch.
 *
 * Three measures, none of which changes what an honest rule matches:
 *
 * 1. searchForm drops a LEADING `.*` and a TRAILING `.*`. A rule is tested,
 *    never anchored, so they mean nothing - `.*error` finds exactly the lines
 *    `error` finds - but the engine pays for a leading one by retrying it from
 *    every position, quadratic in the line. Both measured patterns become
 *    linear or nearly: `error`, and `(error|fail).*(timeout|refused)`.
 * 2. MORE THAN ONE UNBOUNDED WILDCARD (`.*` or `.+`) in one alternative is
 *    refused at compile, after that normalisation. Each one multiplies the
 *    backtracking by the line's length, so two in a row is cubic - billions
 *    of steps on 8 KB - and nothing at run time can interrupt it.
 * 3. A REGEX TESTS AT MOST MATCH_TEXT_MAX characters of the message, which
 *    bounds what one quadratic wildcard can cost (about 15 ms on a crafted
 *    line, under the budget). Substring rules are linear and test the whole
 *    message. The stored message is never cut by this.
 */
export const MATCH_TEXT_MAX = 4096;

/** A pattern with the leading and trailing `.*` a test never needs dropped. */
export function searchForm(pattern: string): string {
    let p = pattern;
    for (;;) {
        const lead = /^\.\*\??/.exec(p);
        if (lead === null || lead[0].length === p.length) break;
        p = p.slice(lead[0].length);
    }
    for (;;) {
        const tail = /\.\*\??$/.exec(p);
        if (tail === null || tail.index === 0) break;
        // Not when the dot is escaped: `\.*` is "any number of full stops".
        let slashes = 0;
        for (let i = tail.index - 1; i >= 0 && p[i] === '\\'; i--) slashes++;
        if (slashes % 2 === 1) break;
        p = p.slice(0, tail.index);
    }
    return p;
}

/** The most unbounded wildcards (`.*`, `.+`) in any one top-level alternative,
 *  escapes and character classes skipped. */
export function wildcardRuns(pattern: string): number {
    let most = 0;
    let here = 0;
    let depth = 0;
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '\\') { i += 1; continue; }
        if (ch === '[') {
            while (i < pattern.length && pattern[i] !== ']') {
                if (pattern[i] === '\\') i += 1;
                i += 1;
            }
            continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (ch === '|' && depth === 0) { most = Math.max(most, here); here = 0; }
        else if (ch === '.' && (pattern[i + 1] === '*' || pattern[i + 1] === '+')) here++;
    }
    return Math.max(most, here);
}

/**
 * A single rule test slower than this on ONE message is not slow, it is
 * pathological: a normal test is microseconds. Used by the ingest worker to
 * disarm the rule rather than keep paying it - see matchMessage's onSlow.
 */
export const RULE_BUDGET_MS = 50;

/**
 * Compile one rule, or say exactly why not.
 *
 * A BROKEN RULE MUST NOT BREAK THE OTHERS: the ingest path compiles what it
 * can and reports what it cannot, the same per-item isolation the probe and
 * the parent's poller both converged on. A regex that fails to compile is
 * refused HERE, at arm time - never discovered per-message on the latency
 * thread.
 */
export function compileRule(
    rule: EventRule, opts: { stored?: boolean } = {},
): { ok: true; compiled: CompiledRule } | { ok: false; detail: string } {
    if (rule.pattern.length === 0) return { ok: false, detail: 'empty pattern' };
    if (rule.pattern.length > MAX_PATTERN_LENGTH) {
        return { ok: false, detail: `pattern longer than ${MAX_PATTERN_LENGTH} characters` };
    }
    const scope = rule.scopeDevices == null ? null : new Set(rule.scopeDevices.map((n) => n.toLowerCase()));
    if (!rule.isRegex) {
        const needle = rule.pattern;
        return { ok: true, compiled: { rule, scope, risky: false, test: (msg) => msg.includes(needle) } };
    }
    const nested = nestedQuantifier(rule.pattern);
    if (nested !== null) {
        return {
            ok: false,
            detail: `"${nested.group}" repeats a group that already repeats, at position `
                + `${nested.at}. On a long line that can take exponential time and this `
                + 'pattern runs per message on the ingest thread, so it is refused rather '
                + 'than armed. Drop the outer repeat, or match the part that identifies '
                + 'the line rather than the whole of it.',
        };
    }
    let re: RegExp;
    try {
        // Compiled as written first, so a syntax error names the operator's
        // pattern rather than its search form.
        new RegExp(rule.pattern);
        re = new RegExp(searchForm(rule.pattern));
    } catch (err) {
        return { ok: false, detail: `regex does not compile: ${(err as Error).message}` };
    }
    if (wildcardRuns(re.source) > 1) {
        return {
            ok: false,
            detail: 'more than one ".*" or ".+" between the parts of the pattern. Each one '
                + 'multiplies the work by the length of the line, so on a long line two of them '
                + 'can hold the ingest thread for seconds; the pattern is refused rather than armed. '
                + 'Keep one wildcard, or split it into two rules. A leading or trailing ".*" is '
                + 'fine - a rule matches anywhere in the line already, so those are dropped.',
        };
    }
    // Two repeats that can share a run of characters, with more of the
    // pattern after them (regex-shape.ts, 2026-11-28): the cubic shapes the
    // two refusals above do not see - `(a+){3}$`, `\S+y\S+y\S+z`,
    // `[\s\S]*a[\s\S]*b` - measured at seconds to never on one line.
    //
    // REFUSED WHERE A RULE IS WRITTEN; A RULE ALREADY STORED STAYS ARMED. The
    // two refusals above have stood since the guard was built, so no stored
    // rule has their shapes. This one is new, and a rule it would refuse may
    // have been matching for months: disarming it at an upgrade would trade
    // a stall somebody has to cause for an alert nobody gets. `stored` (the
    // ingest worker's reload, and the list the page reads) arms it and
    // carries the reason as a warning, which the worker logs and the page
    // puts on the rule's row; the runtime budget stays behind it as before.
    const shared = sharedRun(re.source);
    const warning = shared === null ? undefined : sharedRunDetail(shared);
    if (warning !== undefined && opts.stored !== true) return { ok: false, detail: warning };
    // re.test carries lastIndex state only with the g/y flags, which user
    // patterns here never get - the constructor above adds none.
    // `risky` is what the runtime budget times: a substring rule is linear
    // and cannot backtrack, so timing it would be pure overhead on the
    // latency thread for a case that cannot occur.
    return {
        ok: true,
        compiled: {
            rule, scope, risky: true,
            test: (msg) => re.test(msg.length > MATCH_TEXT_MAX ? msg.slice(0, MATCH_TEXT_MAX) : msg),
            ...(warning !== undefined ? { warning } : {}),
        },
    };
}

/**
 * The APP-NAME the notify layer stamps on its own syslog datagrams - ONE
 * constant, imported by notify.ts, so the loop-breaker below and the line
 * builder cannot drift apart.
 *
 * THE LOOP IT BREAKS, found while writing the live test rather than in
 * production: on any box whose alert-syslog channel points at its own ingest
 * (the lab and the sandbox both do), a notification for an event alert
 * carries the alert's label, the label carries the sample line, and the
 * sample contains the pattern - so the notification MATCHES ITS OWN RULE,
 * refreshes last_seen_ts, and the alert can never TTL-clear. Self-sustaining
 * by construction. The cost of the fix is stated plainly: the product cannot
 * event-alert on its own notification stream, which is the correct trade.
 */
export const NOTIFIER_APP = 'rscanvas';

export interface MessageForMatch {
    msg: string;
    host: string | null;
    sourceIp: string;
    proto: string;
    app: string | null;
    ts: Date;
    /** The devices at the sender's address (the ingest worker's address
     *  map), for scoped rules; the message's host counts too. */
    devices?: readonly string[];
}

/**
 * IS THIS SENDER IN A RULE'S SCOPE (slice 70)? A device at the source address,
 * or a device the message's host names - so a line relayed through a syslog
 * collector still finds its device by name. Case-insensitive, as hostnames
 * are. A host field is the sender's claim, but a claim can only narrow a
 * scoped rule to what an unscoped one already heard from everyone.
 */
export function inScope(scope: Set<string>, m: MessageForMatch): boolean {
    if (m.host !== null && scope.has(m.host.toLowerCase())) return true;
    for (const d of m.devices ?? []) if (scope.has(d.toLowerCase())) return true;
    return false;
}

/**
 * THE HOST, AS IT GOES INTO A KEY (2026-10-01, review F11). The key is
 * event|<rule>|<host>, and the per-rule cap's overflow row is event|<rule>|*.
 * The host is the sender's claim, so a sender could name itself `*|1`, `*|2`,
 * ... - keys whose third field read as the overflow's `*`, each kept as its own
 * row and owed its own raise: exactly the flood the 20-host cap exists to stop.
 * `%`, `|` and `*` are written as %25, %7C and %2A, so no host can make a key
 * that splits differently or names the overflow. Only the key changes; the
 * alert's host column keeps the name as it was sent.
 */
export function keyHost(host: string): string {
    return host.replace(/[%|*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** The rule's overflow key, the one row every host past the cap folds into. */
export function overflowKey(ruleId: string): string {
    return `event|${ruleId}|*`;
}

/** What a host an alert is named for may not carry: C0 and C1 control
 *  characters, DEL, and the Unicode line and paragraph separators. */
const HOST_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** At most this many keys wait in memory for the next flush (review F11). */
export const PENDING_EVENTS_MAX = 10_000;

/** One accumulated alert-to-be, the flush's unit of work. */
export interface PendingEvent {
    alertKey: string;
    ruleId: string;
    ruleName: string;
    severity: 'warn' | 'crit';
    host: string;
    /** Messages folded into this key since the last flush. */
    count: number;
    lastTs: Date;
    /** The FIRST matching line of the window, as the label's evidence - the
     *  first is the one that raised it, and a flood's later lines add count,
     *  not information. */
    sample: string;
}

/**
 * The accumulator: match one message against the compiled set, folding hits
 * into the pending map. Called on the ingest hot path - the work is N cheap
 * tests and a map upsert, and N is the number of ENABLED rules, expected in
 * the dozens.
 *
 * The alert_key's host component falls back to the SOURCE IP when the parser
 * produced no hostname - the recorded trap gap: traps carry host = null
 * until an IP-to-device resolution exists, and a null host would fold every
 * trap-sourced match fleet-wide into one alert, which is the wrong
 * granularity in the common case.
 */
export function matchMessage(
    compiled: CompiledRule[], pending: Map<string, PendingEvent>, m: MessageForMatch,
    onSlow?: (rule: EventRule, ms: number) => void,
    maxPending?: number,
): number {
    // The loop-breaker's recorded cost, stated where it is paid: a sender
    // spoofing APP-NAME as the notifier's own name exempts itself from ALL
    // event alerting. Accepted - the alternative is the self-feeding loop -
    // but it is an exemption an attacker can claim, not only the notifier.
    if (m.app === NOTIFIER_APP) return 0;
    let matched = 0;
    for (const c of compiled) {
        if (c.rule.source !== 'any' && c.rule.source !== m.proto) continue;
        // The scope first: a set lookup is cheaper than the pattern.
        if (c.scope !== null && !inScope(c.scope, m)) continue;
        // THE BACKSTOP, and it can only ever report a stall that already
        // happened - JavaScript cannot interrupt a regex. Its value is that
        // the SECOND message does not pay it too: the worker disarms the rule
        // by id and names it. Timed only for regex rules, because a substring
        // match is linear and clock reads on the latency thread are not free.
        let hit: boolean;
        if (c.risky && onSlow !== undefined) {
            const t0 = performance.now();
            hit = c.test(m.msg);
            const ms = performance.now() - t0;
            if (ms >= RULE_BUDGET_MS) onSlow(c.rule, ms);
        } else {
            hit = c.test(m.msg);
        }
        if (!hit) continue;
        matched += 1;
        // BOUNDED, because HOSTNAME arrives from unauthenticated UDP and
        // nothing upstream caps it - RFC 5424 allows 255 octets, an 8KB
        // datagram allows far more, and this value becomes the alert_key and
        // the alert row's host. An unbounded attacker-controlled key is how
        // the one-row-per-incident upsert stops being a rate limiter. The
        // stored MESSAGE keeps the full host (never-drop applies to the
        // record, not to identity minted from it).
        //
        // AND WITHOUT A CONTROL CHARACTER (2026-11-28, an outside review).
        // The name is the sender's claim, and a parser that splits a header
        // on spaces keeps a line break inside it. From here it becomes the
        // alert's host: the subject of an email, the title of a push, a
        // parameter of a forwarded syslog line - which it broke in two. One
        // visible mark replaces each, here, where identity is minted.
        const host = (m.host ?? m.sourceIp).replace(HOST_CONTROL, '?').slice(0, 255);
        let key = `event|${c.rule.id}|${keyHost(host)}`;
        let existing = pending.get(key);
        if (existing === undefined && maxPending !== undefined && pending.size >= maxPending) {
            // FULL: a new host folds into the rule's overflow key here too
            // (review F11). The database's cap decides between a per-host row
            // and the overflow row; this bounds what is held in memory while
            // it cannot be asked - a database outage under a flood of invented
            // names grew this map without limit.
            key = overflowKey(c.rule.id);
            existing = pending.get(key);
        }
        if (existing === undefined) {
            pending.set(key, {
                alertKey: key,
                ruleId: c.rule.id,
                ruleName: c.rule.name,
                severity: c.rule.severity,
                host: key === overflowKey(c.rule.id) ? '*' : host,
                count: 1,
                lastTs: m.ts,
                sample: m.msg.slice(0, 200),
            });
        } else {
            existing.count += 1;
            if (m.ts > existing.lastTs) existing.lastTs = m.ts;
        }
    }
    return matched;
}

/**
 * The label an alert row carries: rule name plus the evidence line. Built
 * here so the UI renders what was decided, not what it recomposes - the same
 * server-writes-the-sentence rule as the removal gate.
 */
export function eventLabel(p: PendingEvent): string {
    return `${p.ruleName}: ${p.sample}`;
}
