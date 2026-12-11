// A browser's time zone name, resolved to one the database knows
// (src/reports/zones.ts, 2026-11-28). Offline: the database is a stand-in
// that knows a list of names, as PostgreSQL knows its host's zone files.
//
//   node tools/test-zones.ts

import { makeZoneResolver, unknownZoneDetail, zoneCandidates } from '../src/reports/zones.ts';
import { ZONE_RENAMES } from '../src/reports/zone-names.ts';
import { isTimeZone } from '../src/reports/traffic.ts';

process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

/** A database whose host installs only today's names - no older ones. */
function db(names: string[]) {
    const s = {
        asked: [] as string[][],
        away: false,
        names: new Set(names),
        async known(candidates: string[]): Promise<string[] | null> {
            s.asked.push([...candidates]);
            if (s.away) return null;
            return candidates.filter((n) => s.names.has(n));
        },
    };
    return s;
}
const TODAY = ['America/Chicago', 'Asia/Kolkata', 'Europe/Kyiv', 'Europe/London', 'Etc/UTC', 'UTC', 'Asia/Ho_Chi_Minh', 'America/Argentina/Buenos_Aires'];

console.log('1. the names to try');
{
    eq('a name of today is tried first, as given', zoneCandidates('America/Chicago')[0], 'America/Chicago');
    eq('an older name is followed by the one the tz database files the zone under',
        [zoneCandidates('Asia/Calcutta')[0], zoneCandidates('Asia/Calcutta').includes('Asia/Kolkata')], ['Asia/Calcutta', true]);
    eq('Europe/Kiev leads to Europe/Kyiv', zoneCandidates('Europe/Kiev').includes('Europe/Kyiv'), true);
    eq('US/Central leads to America/Chicago', zoneCandidates('US/Central').includes('America/Chicago'), true);
    eq('a name in another case leads to its proper spelling (the runtime resolves it)',
        zoneCandidates('america/chicago').includes('America/Chicago'), true);
    eq('no candidate is tried twice', new Set(zoneCandidates('Asia/Calcutta')).size, zoneCandidates('Asia/Calcutta').length);
    eq('a name that is no zone at all is still one candidate, and only one', zoneCandidates('Not/A_Zone'), ['Not/A_Zone']);
    eq('a word that is a property of every object renames to nothing', zoneCandidates('constructor'), ['constructor']);
}

console.log('2. the table of older names');
{
    eq('written from the tz database: well over a hundred names', ZONE_RENAMES.size > 100, true);
    let selfNamed = 0, notZones = 0, targetsNotZones = 0;
    for (const [name, target] of ZONE_RENAMES) {
        if (name === target) selfNamed++;
        if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(name)) notZones++;
        if (!isTimeZone(target)) targetsNotZones++;
    }
    eq('no name renames to itself, and every name has a zone name\'s shape', [selfNamed, notZones], [0, 0]);
    eq('every name it leads to is a zone this runtime knows', targetsNotZones, 0);
    eq('the three that started it', [ZONE_RENAMES.get('Asia/Calcutta'), ZONE_RENAMES.get('Europe/Kiev'), ZONE_RENAMES.get('US/Central')],
        ['Asia/Kolkata', 'Europe/Kyiv', 'America/Chicago']);
}

console.log('3. resolving against a database without the older names');
{
    const d = db(TODAY);
    const z = makeZoneResolver({ known: (n) => d.known(n) });
    eq('a name it knows is itself', await z.resolve('America/Chicago'), { ok: true, zone: 'America/Chicago' });
    eq('Asia/Calcutta is Asia/Kolkata there', await z.resolve('Asia/Calcutta'), { ok: true, zone: 'Asia/Kolkata' });
    eq('Europe/Kiev is Europe/Kyiv', await z.resolve('Europe/Kiev'), { ok: true, zone: 'Europe/Kyiv' });
    eq('US/Central is America/Chicago', await z.resolve('US/Central'), { ok: true, zone: 'America/Chicago' });
    eq('Asia/Saigon is Asia/Ho_Chi_Minh', await z.resolve('Asia/Saigon'), { ok: true, zone: 'Asia/Ho_Chi_Minh' });
    eq('a name with no zone file under any name: refused, in words',
        [await z.resolve('Pacific/Kanton'), /does not know the time zone "Pacific\/Kanton"/.test(unknownZoneDetail('Pacific/Kanton'))],
        [{ ok: false, why: 'unknown' }, true]);
    const before = d.asked.length;
    await z.resolve('Asia/Calcutta'); await z.resolve('America/Chicago'); await z.resolve('Pacific/Kanton');
    eq('each name is asked about once and remembered, the unknown one too', [d.asked.length, z.size()], [before, 6]);
}
{
    // Where the older names ARE installed, the name as given wins: nothing is renamed that need not be.
    const d = db([...TODAY, 'Asia/Calcutta']);
    const z = makeZoneResolver({ known: (n) => d.known(n) });
    eq('a database that knows the older name is given it unchanged', await z.resolve('Asia/Calcutta'), { ok: true, zone: 'Asia/Calcutta' });
}

console.log('4. a database that cannot be asked');
{
    const d = db(TODAY);
    const z = makeZoneResolver({ known: (n) => d.known(n) });
    d.away = true;
    eq('says so, as its own answer', await z.resolve('Asia/Calcutta'), { ok: false, why: 'refused' });
    eq('and that is not remembered', z.size(), 0);
    d.away = false;
    eq('the next asker is answered', await z.resolve('Asia/Calcutta'), { ok: true, zone: 'Asia/Kolkata' });
}

console.log('5. what is remembered expires, and is bounded');
{
    const d = db(TODAY);
    let t = 1_000_000;
    const z = makeZoneResolver({ known: (n) => d.known(n), now: () => t });
    await z.resolve('Asia/Calcutta'); await z.resolve('Pacific/Kanton');
    const n0 = d.asked.length;
    t += 4 * 60_000;
    await z.resolve('Pacific/Kanton');
    eq('an unknown name is not asked about again within five minutes', d.asked.length, n0);
    t += 2 * 60_000;
    d.names.add('Pacific/Kanton');                // the missing zone file is installed
    eq('after five it is asked again - and is found, once its file is there', await z.resolve('Pacific/Kanton'), { ok: true, zone: 'Pacific/Kanton' });
    t += 30 * 60_000;
    const n1 = d.asked.length;
    await z.resolve('Asia/Calcutta');
    eq('a known name is kept for an hour', d.asked.length, n1);
    t += 31 * 60_000;
    await z.resolve('Asia/Calcutta');
    eq('and asked about again after it', d.asked.length, n1 + 1);
}
{
    const d = db(TODAY);
    const z = makeZoneResolver({ known: (n) => d.known(n) });
    for (let i = 0; i < 1500; i++) await z.resolve(`Invented/Zone_${i}`);
    eq('fifteen hundred invented names: a thousand are remembered, no more', z.size(), 1000);
    eq('the newest of them is among those', (await z.resolve('Invented/Zone_1499')).ok === false && d.asked.length === 1500, true);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
