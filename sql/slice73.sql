-- Slice 73 (2026-11-11): who is told - routes, and everyone's list.
-- SLICE-NOTIFY-ROUTING-PLAN.md, step 1: the store and the match. Nothing
-- reads these yet; with no route and no list here, notifications go exactly
-- where ALERT_SMTP_TO and ALERT_NTFY_TOPIC send them today.
--
-- A ROUTE gives one location, one application, or the outside-services group
-- its own destination: a list of email addresses, an ntfy topic, or both. It
-- is told AS WELL AS everyone ('also') or INSTEAD of everyone ('instead'),
-- from a lowest severity up. Several routes may name the same group; an
-- alert in two groups with routes is told to both.
--
--   scope, target   'location' or 'application' and its value - the group as
--                   a notify policy and a maintenance window name it - or
--                   'outside' with target 'services' (slice 59's group).
--   emails          addresses, checked before they are stored
--                   (src/alerts/routes.ts); at most 50.
--   ntfy_topic      a topic on the server the environment names, or NULL.
--   min_severity    'warn' hears everything; 'crit' hears crit only.
--
-- EVERYONE is the default destination: one row, kept only for an install
-- whose environment does not set ALERT_SMTP_TO / ALERT_NTFY_TOPIC. Where the
-- environment sets one, that is everyone's and this column is not read - no
-- variable changes meaning (beta promise 2).
--
-- HOW a message leaves the box - the relay, its login, From, the ntfy server
-- and token - stays in the environment with every secret (ruling 1).

CREATE TABLE IF NOT EXISTS notify_routes (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name         text NOT NULL UNIQUE CHECK (name <> ''),
    scope        text NOT NULL CHECK (scope IN ('location', 'application', 'outside')),
    target       text NOT NULL CHECK (target <> ''),
    emails       text[] NOT NULL DEFAULT '{}',
    ntfy_topic   text CHECK (ntfy_topic IS NULL OR ntfy_topic <> ''),
    mode         text NOT NULL DEFAULT 'also' CHECK (mode IN ('also', 'instead')),
    min_severity text NOT NULL DEFAULT 'warn' CHECK (min_severity IN ('warn', 'crit')),
    enabled      boolean NOT NULL DEFAULT true,
    note         text,
    updated_by   text,
    updated_ts   timestamptz NOT NULL DEFAULT now(),
    -- A route that tells nobody is a typo, not a route.
    CONSTRAINT notify_routes_dest_ck CHECK (cardinality(emails) > 0 OR ntfy_topic IS NOT NULL),
    CONSTRAINT notify_routes_emails_ck CHECK (cardinality(emails) <= 50),
    CONSTRAINT notify_routes_outside_ck CHECK (scope <> 'outside' OR target = 'services')
);

-- The match reads routes by group.
CREATE INDEX IF NOT EXISTS notify_routes_scope_target_idx
    ON notify_routes (scope, target);

CREATE TABLE IF NOT EXISTS notify_everyone (
    -- One row: the key can only be true.
    one        boolean PRIMARY KEY DEFAULT true CHECK (one),
    emails     text[] NOT NULL DEFAULT '{}',
    ntfy_topic text CHECK (ntfy_topic IS NULL OR ntfy_topic <> ''),
    updated_by text,
    updated_ts timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT notify_everyone_emails_ck CHECK (cardinality(emails) <= 50)
);

-- WHICH GROUPS AN ALERT IS IN, as (scope, target) rows - the question a route
-- asks, answered the way the maintenance and policy gates answer it
-- (src/store/ops.ts ALERT_IN_MAINTENANCE, ALERT_UNDER_POLICY), and read when
-- an event is SENT, as they are: a device moved between its raise and its
-- clear has its clear told to its new groups (ruling 11).
--
--   a device's own alert      its location and its application, as the
--                             devices row says now - any alert whose host
--                             names a device, a log rule's included;
--   a group alert             its own group, from its key
--                             group:<scope>:<target> ('outside:services'
--                             for the outside-services alert);
--   a room's change from      its location, from its key
--   normal                    temp-room:location:<location>;
--   a log rule's alert whose  the rule's own scope, when it is limited to a
--   host names no device      location or an application - or, limited to
--                             one device, that device's groups (slice 70);
--   anything else             none - the collector watchdog, an unscoped
--                             rule's alert from a sender that is no device.
--                             No row here means "everyone", always: nothing
--                             routes RSCanvas's own smoke detector away.
--
-- tools/test-scratch-db.ts holds this against the two gates over one
-- fixture: an alert under a policy on a group is in that group here, and
-- the other way about.
CREATE OR REPLACE FUNCTION alert_groups(a_host text, a_kind text, a_key text)
RETURNS TABLE(scope text, target text)
LANGUAGE sql STABLE AS $$
    SELECT g.scope, g.target
      FROM devices d
     CROSS JOIN LATERAL (VALUES ('location', d.location), ('application', d.application)) AS g(scope, target)
     WHERE a_host IS NOT NULL AND d.name = a_host
       AND g.target IS NOT NULL AND g.target <> ''
    UNION ALL
    SELECT split_part(a_key, ':', 2), substr(a_key, length(split_part(a_key, ':', 2)) + 8)
     WHERE a_kind = 'group-down' AND a_key LIKE 'group:%:_%'
    UNION ALL
    SELECT 'location', substr(a_key, 20)
     WHERE a_kind = 'temp-room' AND a_key LIKE 'temp-room:location:_%'
    UNION ALL
    SELECT g.scope, g.target
      FROM event_rules r
      LEFT JOIN devices sd ON r.scope_kind = 'device' AND sd.name = r.scope_value
     CROSS JOIN LATERAL (VALUES
            ('location',    CASE r.scope_kind WHEN 'location' THEN r.scope_value WHEN 'device' THEN sd.location END),
            ('application', CASE r.scope_kind WHEN 'application' THEN r.scope_value WHEN 'device' THEN sd.application END)
          ) AS g(scope, target)
     WHERE a_kind = 'event' AND a_key LIKE 'event|%|%'
       AND split_part(a_key, '|', 2) ~ '^[0-9]{1,18}$'
       AND r.id = split_part(a_key, '|', 2)::bigint
       AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.name = a_host)
       AND g.target IS NOT NULL AND g.target <> ''
$$;
