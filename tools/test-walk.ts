// The walk's termination guarantees, against the SHIPPED walk() driven by a
// fake net-snmp session - no network, no agent, no database.
//
// AUDIT-2026-09-01 finding 1 demonstrated that the row cap's stop signal
// could not fire on the failure mode that leaks a poll slot: `out` is keyed
// by OID suffix, so a cycling or non-advancing agent re-delivers suffixes
// the map already holds, size never grows, and the walk ran 100,000 batches
// without stopping. The audit replicated the feed-callback loop body to
// show it; this suite drives the real function, so the demonstration cannot
// drift from the code it indicts.
//
//   node tools/test-walk.ts

import { walk, walkColumns, walkMany, ROWS_PER_REQUEST, type Session } from '../src/collector/snmp.ts';
import { tryIfStatusWalk, settleIfStatus, walkStatusSingly } from '../src/collector/poll.ts';

let pass = 0;
let fail = 0;
const ok = (l: string): void => { pass++; console.log(`  ok   ${l}`); };
const bad = (l: string, d?: unknown): void => {
    fail++; console.log(`  FAIL ${l}`, d === undefined ? '' : JSON.stringify(d));
};

const BASE = '1.3.6.1.2.1.2.2.1.2';
const vb = (suffix: string): { oid: string; type: number; value: unknown } =>
    ({ oid: `${BASE}.${suffix}`, type: 4, value: `if-${suffix}` });

/** A fake session whose subtree feeds batches from a generator until the
 *  feed callback returns true or the generator ends. `done` then fires with
 *  no error, exactly net-snmp's contract. A batch budget guards the suite
 *  itself: a regression to never-stopping must fail the assertion, not hang
 *  npm test. */
function fakeSession(batches: () => Generator<Array<{ oid: string; type: number; value: unknown }>>,
    opts: { neverDone?: boolean } = {}): { session: Session; batchesFed: () => number } {
    let fed = 0;
    const session: Session = {
        close: () => { /* nothing to close */ },
        lastError: null,
        v3Level: null,
        aborted: null,
        abort: (reason: string) => { session.aborted = reason; },
        inner: {
            subtree: (
                _oid: string,
                feed: (v: Array<{ oid: string; type: number; value: unknown }>) => boolean | void,
                done: (err: Error | null) => void,
            ): void => {
                void (async () => {
                    for (const batch of batches()) {
                        fed++;
                        if (fed > 5000) return;   // the suite's own belt
                        if (feed(batch) === true) break;
                        // Yield the loop so the deadline timer can fire in
                        // the never-done case.
                        await new Promise((r) => setImmediate(r));
                    }
                    if (!opts.neverDone) done(null);
                })();
            },
        },
    };
    return { session, batchesFed: () => fed };
}

/** The same, for walkColumns: net-snmp's walk() rather than subtree(), so
 *  nothing trims a batch at a subtree's edge - the caller's feed callback
 *  must end it. Records where the walk started and how many rows a request
 *  it asked for. */
const ENTRY = '1.3.6.1.2.1.2.2.1';
const cell = (col: number, idx: string, value: unknown = 1): { oid: string; type: number; value: unknown } =>
    ({ oid: `${ENTRY}.${col}.${idx}`, type: col === 9 ? 67 : 2, value });
function fakeWalkSession(batches: () => Generator<Array<{ oid: string; type: number; value: unknown }>>,
    opts: { neverDone?: boolean } = {}): { session: Session; batchesFed: () => number; asked: () => { oid: string; rows: number } } {
    let fed = 0;
    let asked = { oid: '', rows: 0 };
    const session: Session = {
        close: () => { /* nothing to close */ },
        lastError: null,
        v3Level: null,
        aborted: null,
        abort: (reason: string) => { session.aborted = reason; },
        inner: {
            walk: (
                oid: string, maxRepetitions: number,
                feed: (v: Array<{ oid: string; type: number; value: unknown }>) => boolean | void,
                done: (err: Error | null) => void,
            ): void => {
                asked = { oid, rows: maxRepetitions };
                void (async () => {
                    for (const batch of batches()) {
                        fed++;
                        if (fed > 5000) return;
                        if (feed(batch) === true) break;
                        await new Promise((r) => setImmediate(r));
                    }
                    if (!opts.neverDone) done(null);
                })();
            },
        },
    };
    return { session, batchesFed: () => fed, asked: () => asked };
}

async function main(): Promise<void> {
    console.log('the walk terminates, on every misbehaviour that was measured\n');
    // A SILENT EARLY EXIT IS A FAILURE, enforced rather than hoped: walk()'s
    // deadline timer is unref'd (right for the worker, which must not be
    // held open by an abandoned walk at shutdown), so in a process with
    // nothing else alive the loop can empty and node exits mid-suite - this
    // file's first run printed four ok lines and exited 0 with no verdict,
    // and a PLANTED regression did the same. exitCode starts at 1 and only
    // the verdict line at the bottom hands back 0; the keepalive makes the
    // normal path deterministic rather than a race with the last timer.
    process.exitCode = 1;
    const keepalive = setTimeout(() => { /* the verdict owns the exit */ }, 60_000);

    {
        // Healthy: three batches of fresh suffixes, then the natural end.
        const f = fakeSession(function* () {
            yield [vb('1'), vb('2')];
            yield [vb('3')];
        });
        const rows = await walk(f.session, BASE, 5000, 1000);
        if (rows.size === 3 && rows.get('2') === 'if-2') ok('a healthy walk collects and completes');
        else bad('healthy walk broke', [...rows.entries()]);
    }
    {
        // Oversized: unique suffixes forever. The cap stops it.
        const f = fakeSession(function* () {
            let i = 0;
            for (;;) { yield [vb(String(++i))]; }
        });
        const rows = await walk(f.session, BASE, 50, 5000);
        if (rows.size === 50) ok('an oversized table stops AT the cap');
        else bad('cap did not bind', rows.size);
        if (f.batchesFed() <= 51) ok('and stops ISSUING batches there - time, not just memory');
        else bad('the walk kept pulling past the cap', f.batchesFed());
    }
    {
        // CYCLING: the audit's smoking gun. 24 suffixes re-delivered forever;
        // before the progress guard this ran its full batch budget with
        // size pinned at 24 and the cap never tripping.
        const f = fakeSession(function* () {
            for (;;) {
                for (let i = 0; i < 24; i += 4) {
                    yield [vb(String(i)), vb(String(i + 1)), vb(String(i + 2)), vb(String(i + 3))];
                }
            }
        });
        const rows = await walk(f.session, BASE, 5000, 5000);
        if (rows.size === 24) ok('a cycling agent is stopped with the partial rows kept');
        else bad('cycling walk wrong size', rows.size);
        if (f.batchesFed() === 7) ok('at its FIRST repeated batch, not after a budget');
        else bad('cycle detection was late', f.batchesFed());
    }
    {
        // NON-ADVANCING: one suffix, forever. Size pins at 1.
        const f = fakeSession(function* () {
            for (;;) { yield [vb('1')]; }
        });
        const rows = await walk(f.session, BASE, 5000, 5000);
        if (rows.size === 1 && f.batchesFed() === 2) {
            ok('a non-advancing agent is stopped at its second batch');
        } else bad('non-advancing walk ran on', { size: rows.size, batches: f.batchesFed() });
    }
    {
        // PAST THE END OF THE TREE (DEMO-FLEET-PLAN section 11): an agent
        // that answers with NoSuchInstance at the requested oid, forever.
        // Error varbinds are skipped without counting as data, so the
        // progress guard above never saw these batches and the walk spun
        // to its deadline - measured by RSFleet at 25 batches in 32ms with
        // no progress. Now it stops at the second empty batch, with what it
        // had, through the ordinary resolve path.
        const noSuch = { oid: BASE, type: 129, value: null };   // ObjectType.NoSuchInstance
        const f = fakeSession(function* () {
            yield [vb('1'), vb('2')];
            for (;;) { yield [noSuch, noSuch, noSuch]; }
        });
        const t0 = performance.now();
        const rows = await walk(f.session, BASE, 5000, 5000);
        const ms = performance.now() - t0;
        if (rows.size === 2 && f.batchesFed() === 3 && ms < 1000) {
            ok('an agent answering NoSuchInstance past its tree is stopped at the second empty batch, rows kept');
        } else bad('the past-the-end loop ran on', { size: rows.size, batches: f.batchesFed(), ms: Math.round(ms) });
    }
    {
        // And ONE empty batch is not a stall: a walk whose last batch is a
        // lone endOfMibView ends through done() exactly as before.
        const f = fakeSession(function* () {
            yield [vb('1')];
            yield [{ oid: BASE, type: 130, value: null }];   // ObjectType.EndOfMibView
        });
        const rows = await walk(f.session, BASE, 5000, 5000);
        if (rows.size === 1 && f.batchesFed() === 2) ok('a single trailing error batch is a normal end, not a stall');
        else bad('a normal end was misread', { size: rows.size, batches: f.batchesFed() });
    }
    {
        // THE HANG the probe measured: no callbacks at all, done never
        // fires. Only the deadline can end this one, and it must REJECT as
        // a timeout - a poll cannot fabricate interfaces from silence.
        const f = fakeSession(function* () { /* feeds nothing */ }, { neverDone: true });
        const t0 = performance.now();
        try {
            await walk(f.session, BASE, 5000, 200);
            bad('a silent walk resolved');
        } catch (err) {
            const ms = performance.now() - t0;
            if ((err as { kind?: string }).kind === 'timeout' && ms >= 180 && ms < 2000) {
                ok(`a walk with no answers at all is ENDED by the deadline (${Math.round(ms)}ms), as a timeout`);
            } else bad('wrong rejection', { kind: (err as { kind?: string }).kind, ms });
        }
    }
    {
        // Error varbinds alone are not progress AND not a cycle verdict: a
        // batch with no real data reaches no conclusion, and the natural
        // done ends the walk.
        const errVb = { oid: `${BASE}.9`, type: 129, value: null };
        const orig = await import('net-snmp');
        void orig; // isVarbindError decides; type 129 (noSuchObject) is an error varbind
        const f = fakeSession(function* () {
            yield [vb('1')];
            yield [errVb];
        });
        const rows = await walk(f.session, BASE, 5000, 1000);
        if (rows.size === 1) ok('an all-error batch neither stalls the verdict nor stores garbage');
        else bad('error varbinds mishandled', [...rows.entries()]);
    }

    console.log('\none walk across adjacent columns (walkColumns), under the same guards\n');
    const sizes = (maps: Array<Map<string, unknown>>): number[] => maps.map((m) => m.size);
    {
        // Healthy: columns 7, 8, 9 follow each other in the agent's tree and
        // arrive across batch edges; column 10 is where the walk must end.
        const f = fakeWalkSession(function* () {
            yield [cell(7, '1'), cell(7, '2'), cell(7, '3'), cell(8, '1', 1)];
            yield [cell(8, '2', 2), cell(8, '3', 1), cell(9, '1', 4200), cell(9, '2', 86_400_000)];
            yield [cell(9, '3', 0), cell(10, '1', 999), cell(10, '2', 999)];
            yield [cell(10, '3', 999)];
        });
        const [admin, oper, last] = await walkColumns(f.session, ENTRY, [7, 8, 9], 5000, 1000);
        if (JSON.stringify(sizes([admin!, oper!, last!])) === '[3,3,3]' && oper!.get('2') === 2 && last!.get('2') === 86_400_000) {
            ok('three adjacent columns come back as three maps, keyed by index, across batch edges');
        } else bad('the columns were not split right', [[...admin!], [...oper!], [...last!]]);
        if (f.batchesFed() === 3) ok('and the walk ENDS at the first varbind of the column after - no fourth request');
        else bad('the walk ran past its last column', f.batchesFed());
        const a = f.asked();
        if (a.oid === `${ENTRY}.7` && a.rows === ROWS_PER_REQUEST * 3) {
            ok(`it starts at the first column and asks ${ROWS_PER_REQUEST} rows a column a request (${a.rows})`);
        } else bad('wrong start or request size', a);
    }
    {
        // An agent with no column 9: its tree goes from 8 straight to 10.
        const f = fakeWalkSession(function* () {
            yield [cell(7, '1'), cell(7, '2'), cell(8, '1'), cell(8, '2'), cell(10, '1'), cell(10, '2')];
            yield [cell(13, '1')];
        });
        const [admin, oper, last] = await walkColumns(f.session, ENTRY, [7, 8, 9], 5000, 1000);
        if (JSON.stringify(sizes([admin!, oper!, last!])) === '[2,2,0]' && f.batchesFed() === 1) {
            ok('a column the agent does not serve comes back empty, and the walk still ends at the next');
        } else bad('a missing column was mishandled', { sizes: sizes([admin!, oper!, last!]), batches: f.batchesFed() });
    }
    {
        // A device with no ifTable at all: the first answer is already
        // somewhere else in the tree. Empty, at once, and not a stall.
        const warned: string[] = [];
        const warn = console.warn;
        console.warn = (...a: unknown[]): void => { warned.push(a.join(' ')); };
        const f = fakeWalkSession(function* () {
            for (;;) yield [{ oid: '1.3.6.1.2.1.4.1.0', type: 2, value: 1 }];
        });
        const maps = await walkColumns(f.session, ENTRY, [7, 8, 9], 5000, 1000);
        console.warn = warn;
        if (JSON.stringify(sizes(maps)) === '[0,0,0]' && f.batchesFed() === 1 && warned.length === 0) {
            ok('an agent with none of the columns answers three empty maps in one request, with no stall warning');
        } else bad('an absent table was mishandled', { sizes: sizes(maps), batches: f.batchesFed(), warned });
    }
    {
        // CYCLING inside the range: the progress guard is the shared one.
        const warn = console.warn;
        console.warn = (): void => { /* the STOPPED line is expected here */ };
        const f = fakeWalkSession(function* () {
            for (;;) {
                yield [cell(7, '1'), cell(7, '2')];
                yield [cell(8, '1'), cell(8, '2')];
            }
        });
        const maps = await walkColumns(f.session, ENTRY, [7, 8, 9], 5000, 5000);
        console.warn = warn;
        if (JSON.stringify(sizes(maps)) === '[2,2,0]' && f.batchesFed() === 3) {
            ok('a cycling agent is stopped at its first repeated batch, rows kept');
        } else bad('cycle detection failed across columns', { sizes: sizes(maps), batches: f.batchesFed() });
    }
    {
        // The NoSuchInstance loop past the end of the tree.
        const warn = console.warn;
        console.warn = (): void => { /* expected */ };
        const noSuch = { oid: `${ENTRY}.9`, type: 129, value: null };
        const f = fakeWalkSession(function* () {
            yield [cell(7, '1'), cell(8, '1'), cell(9, '1', 5)];
            for (;;) yield [noSuch, noSuch];
        });
        const maps = await walkColumns(f.session, ENTRY, [7, 8, 9], 5000, 5000);
        console.warn = warn;
        if (JSON.stringify(sizes(maps)) === '[1,1,1]' && f.batchesFed() === 3) {
            ok('an agent answering only NoSuchInstance is stopped at the second empty batch');
        } else bad('the empty-batch guard failed across columns', { sizes: sizes(maps), batches: f.batchesFed() });
    }
    {
        // The row cap is per column spanned: 3 columns at a cap of 10 is 30.
        const warn = console.warn;
        console.warn = (): void => { /* the truncation line is expected */ };
        const f = fakeWalkSession(function* () {
            for (const col of [7, 8, 9]) for (let i = 1; i <= 1000; i++) yield [cell(col, String(i))];
        });
        const maps = await walkColumns(f.session, ENTRY, [7, 8], 10, 5000);
        console.warn = warn;
        const total = maps.reduce((n, m) => n + m.size, 0);
        if (total === 20 && f.batchesFed() <= 21) ok('an oversized table stops at the cap for the columns spanned, and stops asking');
        else bad('the cap did not bind across columns', { total, batches: f.batchesFed() });
    }
    {
        // The hang: no callbacks, done never fires. The deadline is per
        // column spanned (two columns at 100 ms: about 200 ms).
        const f = fakeWalkSession(function* () { /* nothing */ }, { neverDone: true });
        const t0 = performance.now();
        try {
            await walkColumns(f.session, ENTRY, [7, 8], 5000, 100);
            bad('a silent column walk resolved');
        } catch (err) {
            const ms = performance.now() - t0;
            if ((err as { kind?: string }).kind === 'timeout' && ms >= 180 && ms < 2000) {
                ok(`a column walk with no answers is ended by the deadline (${Math.round(ms)}ms), as a timeout`);
            } else bad('wrong rejection', { kind: (err as { kind?: string }).kind, ms });
        }
    }
    {
        // Columns with a gap would end the walk inside the gap: refused.
        const f = fakeWalkSession(function* () { yield [cell(7, '1')]; });
        let refused = '';
        try { await walkColumns(f.session, ENTRY, [7, 9], 5000, 1000); } catch (err) { refused = (err as Error).message; }
        if (refused.includes('consecutive') && f.batchesFed() === 0) ok('columns that are not consecutive are refused before anything is asked');
        else bad('a gap was accepted', { refused, batches: f.batchesFed() });
    }
    {
        // An aborted session (the poll's deadline) refuses at once.
        const f = fakeWalkSession(function* () { yield [cell(7, '1')]; });
        f.session.abort('the poll ran past its deadline');
        let kind = '';
        try { await walkColumns(f.session, ENTRY, [7, 8, 9], 5000, 1000); } catch (err) { kind = (err as { kind?: string }).kind ?? ''; }
        if (kind === 'timeout' && f.batchesFed() === 0) ok('an aborted session is refused as a timeout, nothing asked');
        else bad('an aborted session was walked', { kind, batches: f.batchesFed() });
    }
    {
        // walkMany's bound covers the conversations run alongside it: with a
        // bound of 2, never more than two in flight - and they run first.
        let inFlight = 0, worst = 0;
        const order: string[] = [];
        const slow = (name: string) => async (): Promise<void> => {
            order.push(name);
            inFlight++; worst = Math.max(worst, inFlight);
            await new Promise((r) => setTimeout(r, 15));
            inFlight--;
        };
        const f = fakeSession(function* () { yield [vb('1')]; });
        const maps = await walkMany(f.session, [BASE, BASE, BASE], 2, [slow('a'), slow('b'), slow('c')]);
        if (worst <= 2 && order.join('') === 'abc' && maps.length === 3 && maps.every((m) => m.size === 1)) {
            ok('conversations run alongside walkMany share its bound, start first, and the walks still answer in order');
        } else bad('the bound did not hold', { worst, order, sizes: maps.map((m) => m?.size) });
    }

    console.log('\nthe status columns, settled: the one walk, and the three when it was not enough\n');
    // A session that answers BOTH ways: walk() for the one walk across the
    // columns, subtree() for a single column - each from its own script, and
    // each counted, so "the single walks were never asked" is a number.
    const statusSession = (
        range: () => Generator<Array<{ oid: string; type: number; value: unknown }>>,
        single: Record<number, Array<{ oid: string; type: number; value: unknown }>>,
        rangeError?: Error,
    ): { session: Session; singles: () => number } => {
        let singles = 0;
        const base = fakeWalkSession(range);
        const inner = base.session.inner as Record<string, unknown>;
        if (rangeError !== undefined) {
            inner.walk = (_o: string, _r: number, _f: unknown, done: (err: Error | null) => void): void => { setImmediate(() => done(rangeError)); };
        }
        inner.subtree = (oid: string, feed: (v: Array<{ oid: string; type: number; value: unknown }>) => boolean | void,
            done: (err: Error | null) => void): void => {
            singles++;
            const col = Number(oid.slice(ENTRY.length + 1));
            setImmediate(() => { const rows = single[col] ?? []; if (rows.length > 0) feed(rows); done(null); });
        };
        return { session: base.session, singles: () => singles };
    };
    const three = (n: number): Record<number, Array<{ oid: string; type: number; value: unknown }>> => ({
        7: Array.from({ length: n }, (_, i) => cell(7, String(i + 1))),
        8: Array.from({ length: n }, (_, i) => cell(8, String(i + 1), 1)),
        9: Array.from({ length: n }, (_, i) => cell(9, String(i + 1), 500 + i)),
    });
    {
        const all = three(3);
        const f = statusSession(function* () { yield [...all[7]!, ...all[8]!, ...all[9]!, cell(10, '1')]; }, all);
        const r = await settleIfStatus(f.session, 3, await tryIfStatusWalk(f.session));
        if (r.fallback === null && r.oper.size === 3 && r.lastChange.get('2') === 501 && f.singles() === 0) {
            ok('an agent that answers the one walk in full: its values stand, and no single walk is asked');
        } else bad('the ordinary read went wrong', { fallback: r.fallback, oper: r.oper.size, singles: f.singles() });
    }
    {
        // The one walk answers for 1 of 3 interfaces; the single walks read all 3.
        const all = three(3);
        const f = statusSession(function* () { yield [cell(7, '1'), cell(8, '1'), cell(9, '1', 500), cell(10, '1')]; }, all);
        const r = await settleIfStatus(f.session, 3, await tryIfStatusWalk(f.session));
        if (r.fallback === 'it answered for 1 of 3 interfaces' && r.admin.size === 3 && r.oper.size === 3 && r.lastChange.size === 3 && f.singles() === 3) {
            ok('a one walk that answered for fewer interfaces than the device has: the three single walks read them all, and the reason is told');
        } else bad('a short answer was not settled', { fallback: r.fallback, sizes: [r.admin.size, r.oper.size, r.lastChange.size], singles: f.singles() });
    }
    {
        // The one walk fails outright - an agent or a path that cannot carry the larger reply.
        const all = three(2);
        const f = statusSession(function* () { /* unused */ }, all, new Error('Request timed out'));
        const r = await settleIfStatus(f.session, 2, await tryIfStatusWalk(f.session));
        if ((r.fallback ?? '').startsWith('it failed (Request timed out') && r.oper.size === 2 && f.singles() === 3) {
            ok('a one walk that FAILED does not fail the poll: the single walks read the columns, and the failure is named');
        } else bad('a failed one walk was not settled', { fallback: r.fallback, oper: r.oper.size, singles: f.singles() });
    }
    {
        // An agent that serves a status for fewer rows than it lists, by either read: not the one walk's failure.
        const two = three(2);
        const f = statusSession(function* () { yield [...two[7]!, ...two[8]!, ...two[9]!, cell(10, '1')]; }, two);
        const r = await settleIfStatus(f.session, 3, await tryIfStatusWalk(f.session));
        if (r.fallback === null && r.oper.size === 2 && f.singles() === 3) {
            ok('an agent that serves fewer statuses than interfaces by either read is not reported - the single walks read no more');
        } else bad('an honest shortfall was reported', { fallback: r.fallback, oper: r.oper.size, singles: f.singles() });
    }
    {
        // No interfaces at all: nothing to fall back for.
        const f = statusSession(function* () { yield [{ oid: '1.3.6.1.2.1.4.1.0', type: 2, value: 1 }]; }, {});
        const r = await settleIfStatus(f.session, 0, await tryIfStatusWalk(f.session));
        if (r.fallback === null && r.oper.size === 0 && f.singles() === 0) ok('a device with no interfaces asks nothing more');
        else bad('an empty device fell back', { fallback: r.fallback, singles: f.singles() });
    }
    {
        // Both reads fail: the poll must fail, as it always did.
        const f = statusSession(function* () { /* unused */ }, {}, new Error('Request timed out'));
        (f.session.inner as Record<string, unknown>).subtree = (_o: string, _f: unknown, done: (err: Error | null) => void): void => {
            setImmediate(() => done(new Error('Request timed out')));
        };
        let kind = '';
        try { await settleIfStatus(f.session, 2, await tryIfStatusWalk(f.session)); } catch (err) { kind = (err as { kind?: string }).kind ?? 'thrown'; }
        if (kind === 'timeout') ok('when the single walks fail too, the failure is the poll\'s - a timeout, as before');
        else bad('a dead device was read as alive', kind);
    }
    {
        // THE ORDER OF THE SINGLE WALKS (2026-11-13). The link judgement holds
        // a port whose ifLastChange says it changed during the poll's read,
        // on the ground that the port's STATE was read before that value
        // (linkchange.ts). The one walk reads the columns in that order by
        // the agent's own tree; three single walks in flight together did
        // not. An agent whose state column is slow to answer shows it: the
        // last-change walk must not begin until the state walk has ended.
        const all = three(2);
        const run = async (read: (s: Session) => Promise<unknown>): Promise<{ began: string; worst: number; operDoneFirst: boolean }> => {
            const began: number[] = [];
            let inFlight = 0, worst = 0, operDone = false, operDoneFirst = false;
            const f = statusSession(function* () { /* unused */ }, all, new Error('Request timed out'));
            (f.session.inner as Record<string, unknown>).subtree = (
                oid: string, feed: (v: Array<{ oid: string; type: number; value: unknown }>) => boolean | void,
                done: (err: Error | null) => void): void => {
                const col = Number(oid.slice(ENTRY.length + 1));
                began.push(col);
                if (col === 9) operDoneFirst = operDone;
                inFlight++; worst = Math.max(worst, inFlight);
                setTimeout(() => {
                    inFlight--;
                    if (col === 8) operDone = true;
                    feed(all[col] ?? []);
                    done(null);
                }, col === 8 ? 25 : 2);
            };
            await read(f.session);
            return { began: began.join(','), worst, operDoneFirst };
        };
        const direct = await run((s) => walkStatusSingly(s));
        if (direct.began === '7,8,9' && direct.worst === 1 && direct.operDoneFirst) {
            ok('the single walks run one after another - admin, state, last change - and the last begins only when the state walk has ended');
        } else bad('the single walks were not in the one walk\'s order', direct);
        const settled = await run(async (s) => settleIfStatus(s, 2, await tryIfStatusWalk(s)));
        if (settled.began === '7,8,9' && settled.worst === 1 && settled.operDoneFirst) {
            ok('...and the fallback from a failed one walk reads them the same way');
        } else bad('the fallback read the columns out of order', settled);
    }

    console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
    clearTimeout(keepalive);
    process.exit(fail === 0 ? 0 : 1);
}

void main();
