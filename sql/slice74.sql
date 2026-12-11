-- Slice 74 (2026-11-12): how many lines each sender sends, minute by minute.
-- SLICE-LOG-RATE-PLAN.md, step 2: the count, recorded and shown. Nothing
-- alerts on it yet.
--
-- log_counts is one row per sender per minute in which it said anything,
-- and holds TWO counts, because they answer two questions:
--
--   received  lines that reached the ingest worker, counted where every
--             line crosses (enqueue) BEFORE the queue can shed - what the
--             device sent. Added to in one statement every few seconds.
--             What a device's page shows, and what a level will judge.
--   stored    lines of that minute in `messages`, counted FROM the table
--             once the minute is closed - what a search can find. NULL
--             until then; NULL on a closed minute means none were stored
--             (all shed). The Logs page's bars are drawn from it where a
--             search has no filter but a sender, in place of counting the
--             lines themselves.
--
-- The two agree unless ingest shed or refused lines, or the service
-- stopped uncleanly with counts not yet written. `stored` is the exact one:
-- a search's bars must sum to its total, and a count kept beside the table
-- could not promise that across a crash. It is taken from the table, a
-- closed minute at a time, by the one worker that knows no older line is
-- still waiting to be written.
--
-- source_ip is the address the lines came from; a line with none (which the
-- socket paths cannot produce) is counted under 0.0.0.0.
--
-- log_count_state is the one row that says how far `stored` can be trusted:
--   since          the first minute stored counts cover whole. A search
--                  reaching before it counts lines, as it always did.
--   exact_through  minutes before this are closed and counted. It moves
--                  only when there were lines to count, so a quiet server
--                  writes nothing.
--
-- Kept as long as the lines: pruned to the oldest message partition, by the
-- retention job, so a count never outlives or predates what it counts.

CREATE TABLE IF NOT EXISTS log_counts (
    source_ip inet        NOT NULL,
    minute    timestamptz NOT NULL,
    received  integer     NOT NULL DEFAULT 0,
    stored    integer,
    PRIMARY KEY (source_ip, minute)
);

-- Every sender over a span: the unfiltered bars, the close of a minute, and
-- retention's delete by age. One sender over a span rides the primary key.
CREATE INDEX IF NOT EXISTS log_counts_minute_idx
    ON log_counts (minute);

CREATE TABLE IF NOT EXISTS log_count_state (
    one           boolean     PRIMARY KEY DEFAULT true CHECK (one),
    since         timestamptz NOT NULL,
    exact_through timestamptz NOT NULL
);
