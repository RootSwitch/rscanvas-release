// What each lane's own session was opened with, asked of the session itself -
// from this thread, and from a worker thread, because one setting differs
// between them: a lane whose commits do not wait for their flush
// (src/store/lanes.ts, commitWaits) is opened that way in a worker only.
//
//   node tools/lane-sessions.ts            a table
//   node tools/lane-sessions.ts --json     one line of JSON
//
// It reads four settings and writes nothing. Run it with the service's own
// environment to see what the service's connections get; a lane this role
// cannot open says so in place of its settings.

import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { ALL_LANES, closeAll, internalUnsafeLane, type Lane } from '../src/store/index.ts';

interface Session { synchronous_commit: string; statement_timeout: string; jit: string; timezone: string }
type Answer = Record<Lane, Session | string>;

async function ask(): Promise<Answer> {
    const out = {} as Answer;
    for (const lane of ALL_LANES) {
        try {
            const r = await internalUnsafeLane<Session>(lane, async (client) => {
                const res = await client.query<Session>(`
                    SELECT current_setting('synchronous_commit') AS synchronous_commit,
                           current_setting('statement_timeout') AS statement_timeout,
                           current_setting('jit') AS jit,
                           current_setting('TimeZone') AS timezone`);
                return { rows: res.rows, rowCount: res.rowCount ?? 0 };
            });
            out[lane] = r.ok && r.rows[0] ? r.rows[0] : `not opened: ${r.ok ? 'no row' : r.reason}`;
        } catch (err) {
            out[lane] = `not opened: ${(err as Error).message.slice(0, 120)}`;
        }
    }
    return out;
}

if (!isMainThread) {
    const answer = await ask();
    await closeAll();
    parentPort?.postMessage(answer);
} else {
    // House rule since test-walk: fail unless the run reaches its end.
    process.exitCode = 1;
    const main = await ask();
    await closeAll();
    const worker = await new Promise<Answer>((resolve, reject) => {
        const w = new Worker(fileURLToPath(import.meta.url), { name: 'lane-sessions' });
        w.once('message', (m: Answer) => resolve(m));
        w.once('error', reject);
        w.once('exit', (code) => { if (code !== 0) reject(new Error(`the worker stopped with ${code}`)); });
    });
    if (process.argv.includes('--json')) {
        console.log(JSON.stringify({ main, worker }));
    } else {
        const line = (a: Session | string): string => (typeof a === 'string' ? a
            : `commit waits ${a.synchronous_commit === 'off' ? 'NO ' : 'yes'}  timeout ${a.statement_timeout.padEnd(6)} jit ${a.jit.padEnd(3)} zone ${a.timezone}`);
        console.log('lane          in this thread (the web server\'s)                      in a worker thread');
        for (const lane of ALL_LANES) console.log(`${lane.padEnd(13)} ${line(main[lane]).padEnd(58)} ${line(worker[lane])}`);
    }
    process.exitCode = 0;
}
