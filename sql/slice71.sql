-- Slice 71 (2026-11-09): links that change between two polls.
-- SLICE-LINK-BOUNCE-PLAN.md, step 1: the record, and nothing shown yet.
--
-- The poll reads a port's state at the instant it asks. A link that drops
-- for three seconds between two polls was, to every rule RSCanvas has, a
-- port that never moved. IF-MIB's ifLastChange is the agent's sysUpTime when
-- the port last changed state; the poll now reads it beside ifOperStatus,
-- and a value that MOVED since the last poll is a change in between,
-- whatever the two polls saw (src/collector/linkchange.ts).
--
-- entities.lc_ticks is the last value read: TimeTicks, 0 to 2^32 - 1, on
-- tracked interface rows only. NULL = never read, or the agent does not
-- serve it. Written only on a poll where it moved - the steady state costs
-- one more column of the walk and no write.
--
-- link_events is what was concluded, one row a change:
--   kind       bounce - the same state at both polls, and the value moved;
--              change - a different state; admin - the admin status moved
--              too, or the port is shut.
--   ts         when the poll that noticed it was written.
--   change_ts  the agent's own time of the port's LAST change (the poll's
--              sysUpTime read, less sysUpTime minus ifLastChange). NULL when
--              ifLastChange did not move: a change two polls saw and the
--              agent did not date - which is how an agent that does not
--              keep ifLastChange is told from one that does.
--   lc_ticks, up_ticks  the two readings as the agent gave them, kept so a
--              week of rows can be judged per agent kind before any page
--              shows a time taken from them.
-- "At least one change, the last at change_ts": ifLastChange holds only the
-- last, so a row is never a count.
--
-- Volume is bounded by how often links change, and a runaway agent is held
-- to a hundred rows a port a day by the write. Kept LINK_EVENT_RETENTION_DAYS
-- (30), pruned by age with the alert history's job.
--
-- ON DELETE CASCADE from both: an interface or a device that goes takes its
-- record, and the removal preview needs no new clause.

ALTER TABLE entities ADD COLUMN IF NOT EXISTS lc_ticks bigint;

CREATE TABLE IF NOT EXISTS link_events (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity_id bigint NOT NULL REFERENCES entities (id) ON DELETE CASCADE,
    device_id bigint NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    ts        timestamptz NOT NULL DEFAULT now(),
    change_ts timestamptz,
    kind      text NOT NULL CHECK (kind IN ('bounce', 'change', 'admin')),
    from_oper smallint,
    to_oper   smallint,
    lc_ticks  bigint,
    up_ticks  bigint
);

-- One port's changes newest-first (the write's daily cap reads this too).
CREATE INDEX IF NOT EXISTS link_events_entity_ts_idx
    ON link_events (entity_id, ts DESC);
-- One device's, for its timeline.
CREATE INDEX IF NOT EXISTS link_events_device_ts_idx
    ON link_events (device_id, ts DESC);
-- Retention deletes by age.
CREATE INDEX IF NOT EXISTS link_events_ts_idx
    ON link_events (ts);
