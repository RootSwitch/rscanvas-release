-- Slice 79 (2026-11-23): the daily summary email - its setting and its record.
-- PATH-TO-BETA2 item 8; src/alerts/daily-summary.ts says when one is due, what it
-- covers and what it says.
--
-- ONE ROW, and none until an administrator saves the setting: an install that
-- has just upgraded has no row, which reads as off with nobody on its list.
-- Nobody starts receiving a daily message because of an upgrade.
--
--   enabled, at_minute, tz   on or off, and the minute of the local day it is
--                            due from (420 is 07:00) in the named zone - the
--                            zone of the browser that saved it.
--   emails                   its OWN list; not everyone's, not a route's.
--                            Checked before it is stored (src/alerts/routes.ts),
--                            at most 50.
--
-- THE RECORD, on the same row because there is one summary:
--
--   sent_ts, sent_day        when the last DELIVERED daily summary was made, and
--                            the local day it was for. The next one covers from
--                            sent_ts; none is due again on sent_day.
--   try_ts, try_ok,          the last try: when, whether the relay took it (NULL
--   try_detail, tries        while it is being sent), what the relay said, and
--                            how many tries have failed in a row. A send is
--                            CLAIMED by moving try_ts from the value that was
--                            read, so two processes at once send one.
--
-- HOW a message leaves the box - the relay, its login, From - stays in the
-- environment with every secret, as for alerts.
--
-- A new table: no build before this one reads or writes it, so it does not
-- matter that the installer applies this while the old service still runs.

CREATE TABLE IF NOT EXISTS daily_summary (
    -- One row: the key can only be true.
    one        boolean PRIMARY KEY DEFAULT true CHECK (one),
    enabled    boolean NOT NULL DEFAULT false,
    at_minute  smallint NOT NULL DEFAULT 420 CHECK (at_minute BETWEEN 0 AND 1439),
    tz         text NOT NULL DEFAULT 'UTC' CHECK (tz <> ''),
    emails     text[] NOT NULL DEFAULT '{}',
    updated_by text,
    updated_ts timestamptz NOT NULL DEFAULT now(),
    sent_ts    timestamptz,
    sent_day   date,
    try_ts     timestamptz,
    try_ok     boolean,
    try_detail text,
    tries      integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
    CONSTRAINT daily_summary_emails_ck CHECK (cardinality(emails) <= 50),
    -- A summary that is on tells somebody.
    CONSTRAINT daily_summary_on_ck CHECK (NOT enabled OR cardinality(emails) > 0)
);
