-- Slice 77 (2026-11-22): what a tracked port WAS - its speed, its
-- description, its name - on the day one of them changes.
-- PATH-TO-BETA2.md item 4; IDEAS-2026-10-15.md item 7, the part left.
--
-- The poll has always known the moment one of these moved: it writes a
-- port's row only when the device reports something different (the
-- "actually changed" branch), holding the old value in one hand and the new
-- in the other - and then kept only the new. A 10 Gbit/s uplink that comes
-- back from a bounce at 1 Gbit/s goes down nowhere and alerts nowhere, and
-- its utilization is judged against the smaller speed from then on. A
-- port's description is the operator's own label on the device, and when
-- it changes nobody can say what it said before.
--
-- port_changes: one row each time a TRACKED port's speed, description
-- (ifAlias) or name (ifName) moves from one value to another, written by
-- the poll that saw it, old and new as text - a speed in bits a second.
-- PLANNED, as for a device's changes (sql/slice66.sql): whether a
-- maintenance window covered the device at that moment. A row moved by a
-- re-enumeration is not a rename and writes nothing. A runaway agent - a
-- radio whose rate moves on every poll - is held to twenty rows a field a
-- port a day.
--
-- entities.speed_up_bps: the speed the port advertised the last time it was
-- UP. A port that is down often reports 0, or its last speed, or its
-- maximum; a drop is judged against what it ran at, so a link that goes
-- away at 10G and returns an hour later at 1G is seen. Kept for every port,
-- tracked or not, by the write the poll already makes when a port's state
-- or speed changes - so a port tracked later starts from a current value.
--
-- entities.speed_was_bps / speed_drop_ts: set while a tracked port is up
-- SLOWER than it was - the speed it fell from, and when. Cleared when it is
-- at that speed again, and by the statements that write `tracked` (a port
-- nobody was watching has no "was"). The optional speed alert reads these
-- (src/alerts/speeddrop.ts).
--
-- ON DELETE CASCADE: a port that goes takes its record, and a device its
-- ports'.
--
-- Constant-free adds and one small table: a catalogue change, rewriting
-- nothing. This must be applied before the upgraded service starts - the
-- poll's own read names the new columns.

ALTER TABLE entities ADD COLUMN IF NOT EXISTS speed_up_bps  bigint;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS speed_was_bps bigint;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS speed_drop_ts timestamptz;

CREATE TABLE IF NOT EXISTS port_changes (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity_id bigint NOT NULL REFERENCES entities (id) ON DELETE CASCADE,
    device_id bigint NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    ts        timestamptz NOT NULL DEFAULT now(),
    field     text NOT NULL CHECK (field IN ('speed', 'description', 'name')),
    old_value text NOT NULL,
    new_value text NOT NULL,
    planned   boolean NOT NULL DEFAULT false
);

-- The device's timeline reads a device's rows by time; the cap counts a
-- port's rows of the last day.
CREATE INDEX IF NOT EXISTS port_changes_device_ts_idx
    ON port_changes (device_id, ts DESC);
CREATE INDEX IF NOT EXISTS port_changes_entity_ts_idx
    ON port_changes (entity_id, ts DESC);
