// A time zone name the DATABASE knows, for a name a browser sent (2026-11-28).
// Pure apart from the one question it is handed a way to ask, so
// tools/test-zones.ts decides it offline.
//
// TWO LISTS, AND THEY DIFFER. The page sends the browser's own zone with a
// report, a repeating window and the daily summary, and the server checked it
// against the runtime's list (isTimeZone, traffic.ts). The queries then hand
// it to PostgreSQL in AT TIME ZONE, which reads the operating system's zone
// files. Some distributions no longer install the tz database's OLDER names
// as files - Ubuntu 24.04 moved them to a package of their own - while the
// runtime still accepts them and browsers still hand them out: a browser in
// India can say Asia/Calcutta, one in Ukraine Europe/Kiev. Measured on such a
// box: PostgreSQL answers `time zone "Asia/Calcutta" not recognized`, and the
// runtime resolves that name to itself. So a report asked for from that
// browser answered 500, and a daily summary saved from it never sent. An
// outside review found the daily summary's half by reading; the reports' half
// and the size of it came from checking that on a real box.
//
// So a name is RESOLVED before a query sees it: the name as given, then what
// the runtime resolves it to, then the name the tz database files that zone
// under today (zone-names.ts, written from the database's own link lines) -
// the first of those the database says it knows. One question to the
// database per name, remembered; a name with no answer is refused in words
// where it was a 500.
//
// The same zone under another name is the same zone: every instant converts
// alike, so nothing a report or a schedule computes moves.

import { ZONE_RENAMES } from './zone-names.ts';

/** How many names are remembered. Every name passed isTimeZone first, and the
 *  runtime knows a few hundred, so this is never reached by honest use. */
const REMEMBER_MAX = 1000;
/** A name the database knew is asked about again after this long (zone files
 *  change with a package); one it did not, sooner - the fix is a package too. */
const KNOWN_FOR_MS = 60 * 60_000;
const UNKNOWN_FOR_MS = 5 * 60_000;

/** The names to try for `tz`, in order, each once. */
export function zoneCandidates(tz: string): string[] {
    const out: string[] = [];
    const add = (n: string | undefined): void => { if (n !== undefined && n !== '' && !out.includes(n)) out.push(n); };
    const renamed = (n: string): void => {
        // A link's target is, in some builds of the database, a link itself.
        let cur: string | undefined = n;
        for (let hop = 0; hop < 3 && cur !== undefined; hop++) {
            cur = ZONE_RENAMES.get(cur);
            add(cur);
        }
    };
    add(tz);
    let resolved: string | undefined;
    try {
        resolved = new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
    } catch { /* not a zone the runtime knows: the name alone is tried */ }
    add(resolved);
    renamed(tz);
    if (resolved !== undefined) renamed(resolved);
    return out;
}

export type ZoneAnswer =
    | { ok: true; zone: string }
    /** No name for it that the database knows. */
    | { ok: false; why: 'unknown' }
    /** The database could not be asked just now. */
    | { ok: false; why: 'refused' };

export interface ZoneResolver {
    resolve: (tz: string) => Promise<ZoneAnswer>;
    /** How many names are remembered. */
    size: () => number;
}

export function makeZoneResolver(o: {
    /** Which of these names the database knows; null when it could not be
     *  asked. Must not throw. */
    known: (names: string[]) => Promise<string[] | null>;
    now?: () => number;
}): ZoneResolver {
    const now = o.now ?? Date.now;
    const seen = new Map<string, { zone: string | null; at: number }>();

    async function resolve(tz: string): Promise<ZoneAnswer> {
        const had = seen.get(tz);
        if (had !== undefined && now() - had.at < (had.zone === null ? UNKNOWN_FOR_MS : KNOWN_FOR_MS)) {
            return had.zone === null ? { ok: false, why: 'unknown' } : { ok: true, zone: had.zone };
        }
        const candidates = zoneCandidates(tz);
        const known = await o.known(candidates);
        // Not remembered: the next asker asks again.
        if (known === null) return { ok: false, why: 'refused' };
        const zone = candidates.find((n) => known.includes(n)) ?? null;
        if (seen.size >= REMEMBER_MAX && !seen.has(tz)) {
            const oldest = seen.keys().next();
            if (!oldest.done) seen.delete(oldest.value);
        }
        seen.delete(tz);
        seen.set(tz, { zone, at: now() });
        return zone === null ? { ok: false, why: 'unknown' } : { ok: true, zone };
    }

    return { resolve, size: () => seen.size };
}

/** What a route says when no name for the zone is known to the database. */
export function unknownZoneDetail(tz: string): string {
    return `the database does not know the time zone ${JSON.stringify(tz)}, nor another name for it - `
        + 'its operating system is missing that zone\'s file';
}
