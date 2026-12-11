// Who is told: routes and everyone's list, and the one function that turns an
// alert's groups into recipients. SLICE-NOTIFY-ROUTING-PLAN.md.
//
// A DESTINATION is a list of email addresses, an ntfy topic, or both.
// EVERYONE is the default destination - ALERT_SMTP_TO and ALERT_NTFY_TOPIC,
// or the page's list where the environment sets none. A ROUTE gives one
// location, one application or the outside-services group its own, told AS
// WELL AS everyone or INSTEAD of everyone, from a lowest severity up
// (sql/slice73.sql).
//
// Pure: the alert's groups, the routes and everyone's list arrive as
// arguments - the store reads them, the sender reads this - so
// tools/test-routes.ts holds every row of the plan's table without a
// database or a relay. HOW a message leaves the box is not here and never
// will be: the relay, the ntfy server and every secret stay in the
// environment (ruling 1).
//
// THE RULES, each a ruling or a decision of the plan:
//
//   * A route MATCHES an alert in its group, at or above its lowest
//     severity. Two matching routes are both told.
//   * EVERYONE is told unless a matching route says "instead". A route that
//     does not match - another group's, or one whose floor the alert is
//     under - takes nothing away: an "instead, crit only" route leaves a
//     warn with everyone, where a floor that silenced it would be a mute
//     nobody wrote.
//   * AN ALERT IN NO GROUP IS EVERYONE'S, whatever any route says (ruling
//     8). That is the collector watchdog and its kin, and it is by
//     construction rather than by an exception: no group, no match.
//   * ONE EMAIL to everyone concerned, each address once (ruling 4) - so a
//     person on two matching lists gets one message, and the delivery
//     record stays one per alert per channel. Addresses compare without
//     case; the first spelling met is the one sent to.
//   * ntfy is ONE SEND PER TOPIC, each its own channel so a mistyped topic
//     retries alone: "ntfy" for everyone's, "ntfy:<route>" for a route's.
//     Two routes naming one topic are one send, under the first's name; a
//     route naming everyone's topic adds nothing.
//   * A CLEAR GOES TO WHOEVER THE INCIDENT WAS TOLD TO. Recipients are
//     worked out at each send, from the alert as it is then (ruling 11) -
//     and an alert that raised at warn and escalated to crit has crossed
//     every "crit only" floor since its raise. Its clear is therefore told
//     at both levels: the people who heard the warn, and the people who
//     heard the crit. Nobody hears of an incident's start and not its end.

export type Severity = 'warn' | 'crit';
export type RouteScope = 'location' | 'application' | 'outside';
export type RouteMode = 'also' | 'instead';

export interface Route {
    id: string;
    name: string;
    scope: RouteScope;
    target: string;
    emails: string[];
    ntfyTopic: string | null;
    mode: RouteMode;
    minSeverity: Severity;
    enabled: boolean;
}

/** The default destination. */
export interface Everyone {
    emails: string[];
    ntfyTopic: string | null;
}

/** One of an alert's groups, as alert_groups() gives them. */
export interface Group { scope: string; target: string }

export interface Recipients {
    /** Each address once: everyone's first, then each matching route's. */
    emails: string[];
    /** Each topic once, with the channel name its deliveries are logged under. */
    topics: Array<{ channel: string; topic: string }>;
    /** The routes that matched, by name - for "who is told about". */
    routes: string[];
    /** Whether everyone's destination is among them. */
    everyone: boolean;
}

/** The most addresses one list may hold (the schema holds the same line). */
export const MAX_ADDRESSES = 50;
/** RFC 5321's limit on a path. */
export const MAX_ADDRESS_LENGTH = 254;
/** Everyone's ntfy channel; a route's is `ntfy:<route name>`. */
export const NTFY_CHANNEL = 'ntfy';
export const routeChannel = (routeName: string): string => `${NTFY_CHANNEL}:${routeName}`;

/**
 * The channels that exist NOW, by the names the delivery record keeps them
 * under: the ones that are on, with everyone's ntfy only while everyone has
 * a topic, and one for each route that is on and has one.
 *
 * WHY (found in the lab drill, 2026-11-11). The record of what was sent is
 * kept for a week under the channel's name, and Health reads a channel's
 * run of failures from it. A route's topic that was mistyped fails until it
 * is put right - and the ordinary ways to put it right are to rename the
 * route, take the topic off it, or delete it and make another. Each of
 * those leaves the old name behind with failures as its last word, and
 * Health would have stayed red for a week about a route that is gone. A
 * channel that no longer exists has nobody left to fail to tell.
 */
export function liveChannels(enabled: readonly string[], everyone: Everyone, routes: readonly Route[]): Set<string> {
    const live = new Set<string>();
    for (const ch of enabled) {
        if (ch !== NTFY_CHANNEL) { live.add(ch); continue; }
        if ((everyone.ntfyTopic ?? '').trim() !== '') live.add(NTFY_CHANNEL);
        for (const r of routes) {
            if (r.enabled && (r.ntfyTopic ?? '').trim() !== '') live.add(routeChannel(r.name));
        }
    }
    return live;
}

const rank = (s: Severity): number => (s === 'crit' ? 2 : 1);

/** Does this route take an alert in these groups at this severity? */
export function routeMatches(route: Route, groups: readonly Group[], severity: Severity): boolean {
    return route.enabled && rank(severity) >= rank(route.minSeverity)
        && groups.some((g) => g.scope === route.scope && g.target === route.target);
}

/**
 * The severities an event is told at. A raise, an escalate and a renotify
 * are told at the alert's severity as it stands; a clear at every level the
 * incident was told at - both, for one that escalated (the header says why).
 */
export function severitiesFor(
    event: 'raise' | 'escalate' | 'renotify' | 'clear' | 'test', severity: string, escalated: boolean,
): Severity[] {
    const now: Severity = severity === 'crit' ? 'crit' : 'warn';
    if (event === 'clear' && escalated) return ['warn', 'crit'];
    return [now];
}

/**
 * Who is told of an event on an alert in `groups`, told at `severities`.
 * The union over the severities: a destination told at either is told.
 */
export function recipientsFor(
    severities: readonly Severity[], groups: readonly Group[], routes: readonly Route[], everyone: Everyone,
): Recipients {
    const matched: Route[] = [];
    let everyoneTold = false;
    for (const sev of severities.length > 0 ? severities : (['warn'] as const)) {
        const m = routes.filter((r) => routeMatches(r, groups, sev));
        for (const r of m) if (!matched.includes(r)) matched.push(r);
        if (!m.some((r) => r.mode === 'instead')) everyoneTold = true;
    }
    matched.sort((a, b) => Number(a.id) - Number(b.id) || a.name.localeCompare(b.name));

    const emails: string[] = [];
    const seenEmail = new Set<string>();
    const addEmails = (list: readonly string[]): void => {
        for (const raw of list) {
            const a = raw.trim();
            if (a === '' || seenEmail.has(a.toLowerCase())) continue;
            seenEmail.add(a.toLowerCase());
            emails.push(a);
        }
    };
    const topics: Recipients['topics'] = [];
    const seenTopic = new Set<string>();
    const addTopic = (channel: string, topic: string | null): void => {
        const t = (topic ?? '').trim();
        if (t === '' || seenTopic.has(t)) return;
        seenTopic.add(t);
        topics.push({ channel, topic: t });
    };

    if (everyoneTold) {
        addEmails(everyone.emails);
        addTopic(NTFY_CHANNEL, everyone.ntfyTopic);
    }
    for (const r of matched) {
        addEmails(r.emails);
        addTopic(routeChannel(r.name), r.ntfyTopic);
    }
    return { emails, topics, routes: matched.map((r) => r.name), everyone: everyoneTold };
}

/** The key a digest groups held emails by: the same people, in any order. */
export function recipientKey(emails: readonly string[]): string {
    return [...new Set(emails.map((a) => a.trim().toLowerCase()).filter((a) => a !== ''))].sort().join(',');
}

// --- what is refused -------------------------------------------------------------

/** Why this is not an address to send to, or null. Deliberately not RFC
 *  5322: one @ with something either side, no spaces or separators, and no
 *  longer than a path may be - enough to catch the typo, and a relay judges
 *  the rest. */
export function emailProblem(address: string): string | null {
    const a = address.trim();
    if (a === '') return 'empty';
    if (a.length > MAX_ADDRESS_LENGTH) return `longer than ${MAX_ADDRESS_LENGTH} characters`;
    if (/[\s,;<>()"\\]/.test(a)) return 'has a space or a separator in it';
    const at = a.indexOf('@');
    if (at <= 0 || at !== a.lastIndexOf('@') || at === a.length - 1) return 'needs exactly one @ with a name before it and a domain after';
    if (/[\x00-\x1f\x7f]/.test(a)) return 'has a control character in it';
    return null;
}

/**
 * A typed list - commas, semicolons, spaces or new lines between addresses -
 * as the addresses to store, each once, or what is wrong with it.
 */
export function parseEmailList(text: string | readonly string[] | null | undefined): { emails: string[]; problems: string[] } {
    const parts = (Array.isArray(text) ? text.map(String) : String(text ?? '').split(/[\s,;]+/))
        .map((p) => p.trim()).filter((p) => p !== '');
    const emails: string[] = [];
    const seen = new Set<string>();
    const problems: string[] = [];
    for (const p of parts) {
        const why = emailProblem(p);
        if (why !== null) { problems.push(`"${p.slice(0, 60)}" ${why}`); continue; }
        if (seen.has(p.toLowerCase())) continue;
        seen.add(p.toLowerCase());
        emails.push(p);
    }
    if (emails.length > MAX_ADDRESSES) problems.push(`${emails.length} addresses - a list holds at most ${MAX_ADDRESSES}`);
    return { emails, problems };
}

/** Why this is not an ntfy topic, or null: the characters ntfy itself takes. */
export function topicProblem(topic: string): string | null {
    const t = topic.trim();
    if (t === '') return 'empty';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(t)) return 'a topic is 1 to 64 letters, digits, - or _';
    return null;
}

export interface RouteInput {
    name: string;
    scope: string;
    target: string;
    emails: string | readonly string[] | null | undefined;
    ntfyTopic: string | null | undefined;
    mode: string | null | undefined;
    minSeverity: string | null | undefined;
}

/**
 * A route as typed, checked: the row to store, or every reason it is
 * refused. Whether its group names a device is the store's to answer and
 * the caller's to ask; everything a string can say is decided here.
 */
export function checkRoute(i: RouteInput): { ok: true; route: Omit<Route, 'id' | 'enabled'> } | { ok: false; problems: string[] } {
    const problems: string[] = [];
    const name = String(i.name ?? '').trim();
    if (name === '') problems.push('a route needs a name');
    else if (name.length > 80) problems.push('a route\'s name is at most 80 characters');
    else if (/[\x00-\x1f\x7f]/.test(name)) problems.push('a route\'s name has a control character in it');
    const scope = String(i.scope ?? '');
    if (scope !== 'location' && scope !== 'application' && scope !== 'outside') {
        problems.push('a route names a location, an application, or outside services');
    }
    const target = scope === 'outside' ? 'services' : String(i.target ?? '').trim();
    if (target === '') problems.push(`which ${scope === 'application' ? 'application' : 'location'}?`);
    const list = parseEmailList(i.emails);
    problems.push(...list.problems);
    const topic = String(i.ntfyTopic ?? '').trim();
    if (topic !== '') { const why = topicProblem(topic); if (why !== null) problems.push(why); }
    if (list.emails.length === 0 && topic === '' && list.problems.length === 0) {
        problems.push('a route tells somebody: an email address, an ntfy topic, or both');
    }
    const mode = i.mode === 'instead' ? 'instead' : i.mode === 'also' || i.mode == null || i.mode === '' ? 'also' : null;
    if (mode === null) problems.push('a route is told as well as everyone, or instead of everyone');
    const sev = i.minSeverity === 'crit' ? 'crit' : i.minSeverity === 'warn' || i.minSeverity == null || i.minSeverity === '' ? 'warn' : null;
    if (sev === null) problems.push('a route hears warn and crit, or crit only');
    if (problems.length > 0 || mode === null || sev === null) return { ok: false, problems };
    return {
        ok: true,
        route: {
            name, scope: scope as RouteScope, target, emails: list.emails,
            ntfyTopic: topic === '' ? null : topic, mode, minSeverity: sev,
        },
    };
}
