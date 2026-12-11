-- Slice 78 (2026-11-22): a device's serial number, and a model and a serial
-- an operator typed. PATH-TO-BETA2.md item 7.
--
-- The operator asked for a hardware inventory: model, serial and firmware,
-- a page and a CSV. The model and the firmware were kept already (slice
-- 66). Read against the operator's own network, SNMP names a model for
-- seven devices of forty-one and could give a serial for three - the
-- MikroTiks. Hosts, the firewall, an ISS switch and the access points
-- serve none. So the agent's serial is read where there is one, and a
-- model and a serial can be TYPED where there is not.
--
--   serial        the agent's own: a vendor tree's (MikroTik, APC), else
--                 ENTITY-MIB's chassis rows - one for a switch, one a
--                 member for a stack, joined (identity.ts pickEntitySerials).
--                 Kept when a read does not answer, like the model.
--   serial_ts     the last ATTEMPT at the serial read; NULL = never. Its
--                 own stamp, not identity_ts: the installer applies this
--                 file while the old service still polls, and an old
--                 build asked to read "a device never read" would stamp
--                 identity_ts without the serial - a fleet's first serials
--                 would then wait a day for the inventory. The old build
--                 never writes this column, so every device is read once
--                 by the first build that knows how.
--   model_typed   the operator's: a typed value WINS where the page shows
--   serial_typed  a model or a serial, is marked as typed, and never
--                 writes a change row - typing is the operator's statement,
--                 recorded in the audit, not the device changing.
--
-- device_changes gains the field 'serial': the AGENT's serial moving from
-- one known value to another - a unit replaced at the same address, a
-- stack member swapped. A first value is not a change.
--
-- Constant-free adds and a constraint on a table of a few hundred rows: a
-- catalogue change, rewriting nothing. Applied at every upgrade like every
-- slice: each statement is a no-op the second time.

ALTER TABLE devices ADD COLUMN IF NOT EXISTS serial       text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS serial_ts    timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS model_typed  text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS serial_typed text;

ALTER TABLE device_changes DROP CONSTRAINT IF EXISTS device_changes_field_check;
ALTER TABLE device_changes ADD CONSTRAINT device_changes_field_check
    CHECK (field IN ('os', 'hardware', 'firmware', 'serial'));
