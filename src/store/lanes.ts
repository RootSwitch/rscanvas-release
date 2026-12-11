// The lane table. ARCHITECTURE.md section 1 rule 2, and the admission policy
// settled at the top of BUILD-PLAN.md.
//
// A lane IS its limits. Sizes and both timeouts are declared here and applied
// per connection rather than per query, because a caller that could opt out of
// a lane's timeout would defeat the isolation the lane exists to provide.
//
// Eight lanes are defined. Slice 1 calls three of them (ingest, interactive,
// heavy) plus jobs for maintenance reads. collector, alerts and export are
// declared and uncalled on purpose: the table is the design, and a later slice
// adding a caller should not also be re-litigating the sizing.

export type Lane =
    | 'collector'
    | 'ingest'
    | 'alerts'
    | 'jobs'
    | 'interactive'
    | 'heavy'
    | 'export'
    | 'maintenance';

// What the CALLER should do when a lane will not admit it. The store always
// returns the same structured refusal; this records the intended response so
// the decision lives next to the sizing rather than scattered across handlers.
export type ExhaustionPolicy =
    | 'wait-and-alarm'  // failing to acquire is worse than waiting; if it fires, something is badly wrong
    | 'skip'            // drop this cycle, try the next one
    | 'http-503'        // retriable, the client may come straight back
    | 'report-busy'     // tell the human how many are already running
    | 'queue-job';      // hand back an id, do the work out of band

export interface LaneSpec {
    /** Pool size, and the admission ceiling. */
    readonly max: number;
    /** Bounds EXECUTION. null means no server-side limit. */
    readonly statementTimeoutMs: number | null;
    /**
     * Bounds WAITING. The measurement this whole table turns on: six concurrent
     * heavy queries against four connections produced 20.7s of user-visible
     * latency while every individual query finished inside its 30s limit. The
     * statement timeout never fired, because the query was not slow, the queue
     * was.
     */
    readonly connectionTimeoutMs: number;
    readonly onExhaustion: ExhaustionPolicy;
    /**
     * PostgreSQL's JIT compiler, per lane (2026-09-30, the 30k UI
     * measurement). JIT compiles a query to machine code when its ESTIMATED
     * cost passes jit_above_cost (100,000), and fully optimises it past
     * 500,000. The alert queries splice in the maintenance, policy and group
     * gates as per-row subplans; with 1,958 open alerts on lab-5 the planner
     * costed /api/alerts at 980,000 - and PostgreSQL spent 730 ms compiling a
     * query that runs in 24 ms, on every 10 s refresh of every open page, and
     * the same again for the notify pass's owed-raise and renotify queues.
     * The compile time also counts against statement_timeout, so the Alerts
     * page would have started failing outright as alerts grew.
     *
     * false = '-c jit=off' on every connection: the lanes whose queries are
     * short and frequent, where compiling can never pay for itself. null =
     * the server's default: the lanes that aggregate millions of rows, where
     * it measured as a gain - the Dashboard's windows about 8% faster with it,
     * the hourly rollup's aggregation about 12% (8.3 s against 9.5 s at 30k).
     * The rollup runs on jobs and pays that 12% once an hour; the notify pass
     * on the same lane would pay two compiles every pass, so jobs is off.
     */
    readonly jit: false | null;
    /**
     * Whether a commit on this lane waits until its WAL is on the drive
     * (2026-11-26, the write-rate measurement). PostgreSQL's default is that
     * it does, and at 30k entities that default was most of what the drive
     * was asked to write. The collector commits about seven small
     * transactions for each device's poll - 345 a second - and each flush
     * carried some 3 KB of new WAL in an 8 KB block that the next flush
     * wrote again. On the lab, by PostgreSQL's own counters over a quarter
     * hour each: with the wait, 136 flushes a second and 145 GB of WAL
     * written a day for 49 made, three times over; without it the WAL
     * writer flushes every 200 ms, whole blocks, once - 51 GB a day and 5
     * flushes a second for the same work. Some 94 GB a day less, of about
     * 220: the drive's own counter had read 221 to 224 GB a day for a
     * fortnight, and 124 over the first two hours without the wait.
     *
     * (The drive's TOTAL over a quarter hour is no measure of this, and my
     * first figures - 246 GB a day against 98 - were that. It swings with
     * the hour: the checkpoint that follows the hourly rollup writes 1 GB
     * where the other three write 0.4, and the first stretch held it and
     * the second did not. 49 of the 148 between them were that. A
     * two-minute sample is worse again. Read the WAL's own counters, the
     * checkpoint lines in PostgreSQL's log, or the drive over whole hours.)
     *
     * false = '-c synchronous_commit=off' on the lane's connections IN A
     * WORKER THREAD (sessionOptions, below, says why not in the web
     * server's). A crash of PostgreSQL or a power cut can then lose the
     * last half second or so of the lane's commits, with the database
     * consistent: it is as it would have been had the crash come that much
     * sooner. (Every PostgreSQL process killed under the lab's load: 8 of
     * 3,922 commits a session had been told of were gone, 40 ms of them,
     * and what was left was unbroken. A power cut, which also takes what
     * the operating system had not yet written, was not drilled.) Right for the collector, whose every write is a reading the
     * next poll takes again or an event it judges again against the table.
     * Wrong for a lane that records a message sent, a choice made or a line
     * received, which is why every other lane is true.
     * COLLECTOR_SYNC_COMMIT=1 puts the wait back.
     */
    readonly commitWaits: boolean;
    readonly why: string;
}

export const LANES: Readonly<Record<Lane, LaneSpec>> = {
    collector: {
        max: 8,
        statementTimeoutMs: 10_000,
        connectionTimeoutMs: 10_000,
        onExhaustion: 'wait-and-alarm',
        jit: false,
        commitWaits: false,
        why: 'Reserved write capacity that web traffic can never consume. A generous wait, because failing to acquire is worse than waiting here.',
    },
    ingest: {
        max: 4,
        statementTimeoutMs: 10_000,
        connectionTimeoutMs: 10_000,
        onExhaustion: 'wait-and-alarm',
        jit: false,
        commitWaits: true,
        why: 'Never drop a datagram. Blocking briefly is survivable, refusing to write is not.',
    },
    alerts: {
        max: 2,
        statementTimeoutMs: 15_000,
        connectionTimeoutMs: 5_000,
        onExhaustion: 'skip',
        jit: false,
        commitWaits: true,
        why: 'A skipped scan costs one cycle of latency on an alert. Tolerates blocking by design.',
    },
    jobs: {
        max: 2,
        statementTimeoutMs: null,
        connectionTimeoutMs: 30_000,
        onExhaustion: 'skip',
        jit: false,
        commitWaits: true,
        why: 'Long, rare, blocking. Retention is never urgent, so it gives up and retries later rather than queueing the application behind itself.',
    },
    interactive: {
        max: 16,
        statementTimeoutMs: 2_000,
        connectionTimeoutMs: 500,
        onExhaustion: 'http-503',
        jit: false,
        commitWaits: true,
        why: 'Bounded queries only, which is what makes them interactive. A short wait ceiling because a dashboard that is queueing is already broken.',
    },
    heavy: {
        max: 4,
        statementTimeoutMs: 30_000,
        connectionTimeoutMs: 2_000,
        onExhaustion: 'report-busy',
        jit: null,
        commitWaits: true,
        why: 'Four simultaneous 90-day charts is a bad afternoon, not an outage, and the collector keeps its slots throughout. Two seconds because a human will wait two seconds and will not wait twenty.',
    },
    export: {
        max: 2,
        statementTimeoutMs: null,
        connectionTimeoutMs: 1_000,
        onExhaustion: 'queue-job',
        jit: null,
        commitWaits: true,
        why: 'A 400,000 row CSV is minutes. In the heavy lane one export would hold a quarter of capacity for its whole duration, so exports get their own lane and become jobs with ids.',
    },
    maintenance: {
        max: 1,
        statementTimeoutMs: null,
        connectionTimeoutMs: 30_000,
        onExhaustion: 'skip',
        jit: null,
        commitWaits: true,
        why: 'DDL that must run in a session as an owning role: CREATE/DROP INDEX CONCURRENTLY cannot run inside a function, and a hardened app role owns no index. One connection, the admin credential (pool.ts maintenanceConnectionString), the jobs thread only - the one thread that never touches network input.',
    },
} as const;

export const ALL_LANES = Object.keys(LANES) as Lane[];

/** What a connection is opened in, besides its lane. */
export interface SessionContext {
    /** The web server's own thread, as against a worker's. */
    readonly mainThread: boolean;
    /** COLLECTOR_SYNC_COMMIT=1: every commit waits for its flush, PostgreSQL's default. */
    readonly collectorSyncCommit: boolean;
    /** ALLOW_FIXTURE_DROPS=1, the fixture guard's third layer (pool.ts says why it travels here). */
    readonly allowFixtureDrops: boolean;
}

/**
 * The options every connection of a lane opens with - `-c name=value` in the
 * startup packet, so no caller can run a statement without them. Pure: the
 * pool asks it, and tools/test-lane-commit.ts holds each lane's to the
 * letter.
 *
 * synchronous_commit=off is added for a lane whose commits do not wait, and
 * ONLY IN A WORKER. The collector's lane is used from two threads. The
 * collector's worker writes readings, and the events it judges from them.
 * The web server's own thread writes through the same lane for Rediscover
 * and the track boxes - a choice a person made on a page, with its audit row
 * beside it on a lane that does wait. A reading lost to a crash is taken
 * again by the next poll. A choice is not, and its audit row would say it
 * had been made.
 */
export function sessionOptions(lane: Lane, ctx: SessionContext): string {
    const spec = LANES[lane];
    return [
        '-c TimeZone=UTC',
        ctx.allowFixtureDrops ? '-c rscanvas.allow_fixture_drops=1' : null,
        spec.statementTimeoutMs === null ? null : `-c statement_timeout=${spec.statementTimeoutMs}`,
        // Per lane, and the table says which and why: /api/alerts spent 730
        // of its 760 ms JIT-compiling at 30k alerts' worth of rows.
        spec.jit === false ? '-c jit=off' : null,
        !spec.commitWaits && !ctx.mainThread && !ctx.collectorSyncCommit ? '-c synchronous_commit=off' : null,
    ].filter(Boolean).join(' ');
}
