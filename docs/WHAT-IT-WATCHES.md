# What RSCanvas watches, and what can alert

Everything RSCanvas collects or tests, the values it keeps, the alerts each can
raise and their shipped defaults, as of 0.1.0-beta.2 (what beta.2 added is
marked "beta.2", what an alpha added is marked with that alpha). Thresholds are changed
per sensor, per kind on one device, or per kind everywhere - from a sensor
card's cog, a port's gear, or the Thresholds list on System - and an override
always beats the default. Under the level boxes of the cog and the gear, the
page says what those levels would have done over the raw readings kept: how
many alerts, how long open, and the highest the reading ever held long enough
to alert (beta.2; sensors, and a port's errors, discards, the
share of traffic its discards must reach, and utilization).

Severities are **warn** and **crit**. An alert raises after its condition holds
for 2 scans (a scan runs every 30 s) and clears after 2 normal scans.

## 1. The device itself

| Alert | What it watches | Shipped default | Notes |
|---|---|---|---|
| **Device down** | SNMP devices: polls failing (down after 2 failed polls in a row). Ping-only devices: their reachability probe | crit, on | Never raises for a device marked **transient**; nothing at all raises for a **muted** device. While down, its interface and sensor alerts freeze rather than clear |
| **Restarted** | sysUpTime against the last reading plus the time between, so a restart quicker than a poll is caught; the 497-day wrap is told apart | warn, **off** (turn on per device or for all) | Stays raised 30 minutes and clears without an email. Never for a restart inside a maintenance window (recorded as planned) or a transient device. It is the SNMP agent's uptime, so an agent restart counts too |
| **Collector watchdog** | the newest poll older than 3 poll intervals, or no device ever polled | crit, on | "All quiet" and "not looking" never look the same |
| **Changed** (alpha.10) | its OS, hardware model, boot firmware or serial number moving from one value to another, as the agent reports it - its description, object ID or version moved; new words for the same report are not a change (alpha.11) | warn, **off** (turn on per device or for all) | Every change is on the device's timeline either way. Stays raised 30 minutes and clears without an email; never inside a maintenance window or for a transient device |
| **Ping loss** (alpha.12) | an outside target (below) losing 10% or more of its pings over the last 5 minutes | warn, **off** (turn on per device or for every outside target) | Never while the target is down - all lost is device-down's alert - and not for a muted or transient device. Its loss is on the roster, its page and its timeline either way |
| **Log rate** (beta.2) | how many lines - syslog and traps together - arrived from the device's address in the last 5 minutes | **no default** - alerts once you set a level on a device, or for every device | Raised at its level, it clears once the count is back under 80% of it. Judged even while the device is down: a firewall under attack may be the one that stopped answering. Not for a muted device. Devices that share an address share one alert |

**What it is** (alpha.10): the OS in words from the agent's own
description, read every poll, with a vendor's version where the description
lacks one (MIKROTIK-MIB; Aricent's ISS, the stack's own); the device model
from the vendor's own tree (MikroTik, APC, UniFi, QNAP) or ENTITY-MIB, else
the processor model; and a MikroTik's boot firmware against the one its
RouterOS offers. Read daily, after a restart, and when the description
changes.

**Its serial number** (beta.2) is read with them, where the agent has one: its own
tree (MikroTik; an APC UPS or rack PDU), or ENTITY-MIB's chassis rows on
network gear with no rule here and on Cisco - a stack's members joined in
one value. Hosts and anything only pinged have none to read: a model and a
serial can be typed on the device's page, and a typed value wins and is
marked. The **hardware report** on the Reports tab lists every device with
both, on the page for everyone signed in and as a CSV for operators and
admins, each export recorded. No board or wall carries a serial.

**Reachability** is probed every 10 s by ICMP ping (or a TCP connect, per
device): up, **degraded** (round trip at or over 150 ms), or down. It drives
device-down for ping-only devices; for SNMP devices it is shown beside the poll
state, and degraded is shown, never alerted.

An **outside target** (alpha.12) - a device with a public address, or
one marked so on its page - gets 5 pings a sweep, a second apart, because
across the internet some loss is the path's weather: it is down only when
all 5 are lost, and **degraded** when the last minute's 30 pings lose 10% or
more (until under 5%), with the loss shown on the roster, its page and its
timeline. A busy internet link reads "degraded 15% loss" rather than
flapping down. Loss is what it lost while it answered: a sweep with every
ping lost is down time, counted by availability, so a target back from an
outage reads up, not degraded on the outage's own pings.

## 2. Interfaces (IF-MIB, 64-bit counters)

Kept per tracked port: traffic in and out (bits/s), errors in and out (/s),
discards in and out (/s), operational and admin status, speed, and when the
port last changed state by its agent's own account.

| Alert | Fires when | Shipped default | Clears |
|---|---|---|---|
| **Link down** | admin up and operationally not up | crit, on (or **manual**: only on ports turned on) | on link up |
| **Errors** | the worse direction's error rate | warn 1/s, crit 10/s | below the level |
| **Discards** | the worse direction's discard rate, counted only where the discards are at least a share of that direction's traffic (packets worked out from bits at 1,500 bytes each) | warn 5/s, crit 50/s, from 0.5% of the traffic; the share is set in the port's gear, 0 for the rate alone | below the level, or under the share |
| **Utilization** | the busier direction as a share of the port's speed | warn 80%, crit 95% | 5 points under the level |
| **Link flapping** (beta.2) | the link dropped this many times in the last hour: bounces between two polls, and drops a poll saw | **no default** - alerts once you set a level on a port, a device's ports or every port | two under the level, or none at a level of 1 |
| **Speed drop** (beta.2) | a tracked port up at less than the speed it last ran at, as the agent advertises it | **off** - turn it on for a port, a device's ports or every port; warn | when it is back at that speed, or its speed is set by hand |

**What a port was** (beta.2) is recorded when it changes: a tracked port's speed,
description and name, old and new, on the device's timeline. A speed is
judged while the link is up, against the speed the port was last up at, so
a port that reports 0 while down has not dropped its speed and one that
returns from an outage slower has. A renumbering after a restart is not a
rename. Twenty rows a field a port a day, at most.

A speed override replaces the advertised speed. A port measured more than 10%
over its advertised speed has that speed marked untrusted, and its utilization
is suspended rather than computed against a number the agent made up.

**Link changes between two polls** (beta.2) are recorded and shown. The agent's
time of a port's last change (IF-MIB `ifLastChange`) is read with its
state; a value that moved since the last poll is a change in between - a
**bounce** when both polls read the same state, an ordinary change with its
real time when they did not. The device page has each port's last change
and its bounces of the last 24 hours, the device's timeline lists them, and
the port's chart marks them. Each is "at least one, the last at this time":
the agent keeps only its last. A port that changes while a poll is reading
it - after its state was read, before its time was - is judged by the next
poll, so it is recorded once, as what it was, one poll late. An agent that reports no change since it
started, does not answer, or does not time its changes is said to be
exactly that; kept 30 days. **Link flapping** counts them - bounces, and
drops a poll saw, but not an admin's changes - over the last hour
(`LINK_FLAP_WINDOW_MIN`), and has no level until you set one from the gear
on a port's row.

## 3. Sensors

| Kind | Where it comes from | Value | Alert | Shipped default | Clears |
|---|---|---|---|---|---|
| **CPU** | HOST-RESOURCES (average of cores); Cisco 5-minute CPU; Aricent ISS (listed, left untracked - it reads 0 or 99) | % | cpu | warn 85, crit 95 | 5 points under |
| **Memory** | HOST-RESOURCES physical memory; Cisco memory pools; Aricent ISS (a percentage - the switch gives no sizes) | % used | mem | warn 85, crit 95 | 3 points under |
| **Filesystem** | HOST-RESOURCES fixed disks (pseudo and noise filesystems left untracked); an Aricent ISS switch's flash (a percentage) | % used | disk | warn 85, crit 95 | 3 points under |
| **Temperature** | LM-SENSORS; Cisco ENVMON; MikroTik board and CPU; FS.COM/Ruijie; APC UPS battery and universal I/O probes; Aricent ISS (left untracked while it reads exactly its own upper limit); NET-SNMP `extend temp-*` | C | temp | **off** (a shipped override row; remove it for warn 45, crit 55 everywhere) | 2 C under |
| **Fan** | MikroTik; FS.COM/Ruijie; `extend fan-*` | rpm | fan (too fast); **fan stopped** (alpha.10) | fan: none. Fan stopped: warn, on - a tracked fan reading 0, two scans in a row. A graphics card's fan is left out by name, since it stops while the card is idle | fan: 200 rpm under; fan stopped: when it turns again |
| **Power** | APC rack PDU; `extend power-*` | W | power | none | - |
| **Load / utilization** | APC UPS output load; `extend util-*` (GPU utilization) | % | util | warn 70, crit 90. A fan's speed in percent (alpha.13) (`extend util-fan-GPU`: a name with "fan" in it) is not a load and is left out; only its own row opts it in | 5 points under |
| **Battery** | APC UPS charge; `extend batt-*` | % | battery (low is bad) | warn 50, crit 20 | 5 points over |
| **Runtime** | APC UPS runtime remaining; `extend runtime-*` | s | runtime (low is bad) | warn 600, crit 300 | - |
| **Voltage** | APC UPS input and output; rack PDU line | V | meter | none | - |
| **Power source** | APC UPS output status; UPS-MIB (RFC 1628) for any other UPS | online / on battery | state | crit on battery (or boost, trim, bypass) | when online |
| **Power supplies and fans** (alpha.13) | Cisco ENVMON supply and fan status (a state each - Cisco serves no fan speed or supply watts) | the switch's own word: normal, warning, critical, shutdown, not present, not functioning | state | crit on anything but normal | when normal |

**Your own numbers**: a NET-SNMP `extend` line whose name starts with `temp-`,
`fan-`, `power-`, `util-`, `batt-` or `runtime-` becomes a sensor of that kind,
tracked as soon as it is discovered - how a GPU's temperature, utilization, fan
and power are published from `nvidia-smi`.

Sensors that read implausibly at discovery (a temperature of 0 or 110 C and
over, a fan at 0 rpm) are listed untracked rather than hidden, one click from
being watched. So is a Cisco supply or fan that is not normal when the device
is added: an empty supply bay can report itself shut down, not absent.

**A watched sensor that gives no reading** cannot be judged, so every alert
in the table above freezes for it - neither raised nor cleared - for as long
as that lasts. **No reading** (beta.2) is the alert for that itself: a warn, on, when
a watched SNMP sensor has given nothing for an hour of its device answering
(`NO_READING_ALERT_MIN`, 60; never fewer than three polls), cleared when it
reads again. The hour is counted in polls the device answered, so a device
that was down, or RSCanvas being stopped, adds nothing to it; a sensor the
poll's deadline never reached counts as one that gave nothing. The card says
how long from the first poll. A sensor is left out on its card, behind the
cog; the page has no switch for a whole device or for everywhere, though
the rule answers to such a row (`POST /api/thresholds`, kind `no-reading`)
and to `noReading` in `ALERT_RULES_JSON`. A device that is
down freezes it like the rest, and a muted one raises nothing. Rediscover on
the device's page is the remedy for the two usual causes: it re-pins a sensor
whose agent renumbered it, and stops watching one the agent no longer serves.

## 4. Change from normal (temperatures)

Judged against each sensor's own last week (7 days of hourly means, from 72
hours of history), upward only. On by default.

| Alert | Fires when | Severity |
|---|---|---|
| **One sensor** | its last 20 minutes run more than 3 times its usual spread, and at least 8 C, above its week's median | warn |
| **A room** | in one location, 3 devices (or every device, in a location of 2) each have a sensor more than 3 times its spread, and at least 3 C, above its week for 10 minutes | warn |

Which temperatures take part is read from the name and the device type:
motherboard, network card, spinning disk, memory module, a switch's chip, inlet
and ambient sensors, a UPS's probes. CPUs, GPUs, NVMe drives and chipsets follow
the work, not the room, and take no part unless included on their card. A room's
alert holds its devices' own change alerts while open, and for 20 minutes after.

## 5. Service checks

Each runs on its own interval from RSCanvas and is attached to a device.

| Check | Measures | Alerts | Shipped default |
|---|---|---|---|
| **Web** (http/https) | answer, status code (expected codes configurable), response time, certificate days left; optionally a keyword present or absent, or one JSON field's value | **down** (no answer, refused, DNS, TLS problems, unexpected status) crit, on two failed runs in a row - a first failure is run again within half a minute; **content** (answered, assertion failed) crit, from one run; **response time** warn 2 s, crit 5 s, on two slow runs in a row; **certificate** warn 14 days, crit 7 | all on |
| **TCP** | whether a port accepts a connection, and how fast | **down** crit, on two failed runs in a row; **response time** warn 2 s, crit 5 s, on two slow runs in a row | all on |
| **Voice** (to a responder) | loss, jitter each way, MOS | **no answer** warn; **loss** warn 1%, crit 3%; **jitter** warn 30 ms, crit 50 ms; **MOS** warn 3.6, crit 3.1 (low is bad) - on the worse direction | all on |
| **Bandwidth** (iperf3, to a responder) | Mb/s each way | **no answer** warn; **rate** (low is bad) on the slower direction | rate: none until you set one |

A check whose device is down freezes with it; a check with no recent run, or
whose prober failed, freezes rather than reading as up.

Each check's alerts are set from its card (**alerts**): on or off for the
yes/no ones, a warn and a crit level for the rest - for that check, every
check on its device, or every check - with what those levels would have done
over the check's own runs said beneath them. That is where a bandwidth test is
given its rate.

## 6. Groups

| Alert | Fires when | Severity |
|---|---|---|
| **Location or application down** (opt-in per group) | at least the set share of its known devices (and at least the minimum count) are down | crit |
| **Outside services** (opt-in) | enough of the checks marked "outside" fail together - what losing RSCanvas's own internet looks like | crit |

While a group alert is open its members' own down emails are held - its email
names them - and a member still down when the group clears is emailed then.

## 7. Logs: syslog and traps

Syslog (UDP) and SNMP traps (v1 and v2c; standard traps and IPMI
Platform Event Traps decoded into words) are kept and searchable. They alert
only through **rules** you write: a text or regular-expression pattern, from
syslog, traps or either, at warn or crit, cleared automatically after a set time
with no new match (at least 60 s; 300 s unless set). A rule hears every sender
unless it is limited to one device, location or application (alpha.13): a sender is known
by the address it sends from, or by the host a relayed line names.

**How much each sender logs** (beta.2) is counted by the minute as lines arrive, by
the address they come from. A device that has logged in the last 24 hours
shows it on its page - the last five minutes as a number, the day as bars
that open Logs at that time. The **log rate** alert (section 1) judges that
five-minute count against a level you set, and has none until you do: a
port scan against a firewall is thousands of refused connections logged in
a minute, and only the device's owner knows how many lines is too many. Set
a warn level, a crit level or both in the device's settings, for that
device or for every device. The window is `LOG_RATE_WINDOW_MIN` (5).

## 8. What decides whether, and when, an alert reaches you

These are not alerts; they shape them.

- **Mute** a device: nothing of it raises (syslog and trap rules still do).
- **Transient** device: off is a state, not a fault - no device-down, no restart alerts.
- **Maintenance windows**, one-off or repeating, on a device, location,
  application or everything: alerts still raise and show "in maintenance";
  nothing is sent until the window closes. An alert that has raised near
  the same time on five of its last seven nights is offered a repeating
  window on its device, filled in, on its own page.
- **Notify policies**: a device, location or application whose alerts never page.
- **Routes** (beta.2; System, Notifications): a location or an application whose
  alerts go to its own addresses and ntfy topic, as well as everyone or
  instead of everyone, for every alert or crit only; the outside-services
  alert can have one too. With no route, every alert goes to everyone.
  Windows and policies are applied first. INSTALL.md section 8.
- **Acknowledge** an alert, with a note: stops its reminders.
- **Escalation**: a warn that reaches crit is emailed again.
- **Reminders**: re-sent for a crit still open after a set number of hours (off
  unless `ALERT_RENOTIFY_H` is set).
- **Sending budget**: 60 messages at once, then 60 a minute per channel; past
  it, alerts wait and go out together, one message for each set of people.
  Nothing is dropped.
- Channels: email (SMTP), ntfy, and syslog forwarding. Syslog forwarding
  carries every alert, whatever the routes say.

## Gaps worth knowing

- **A fan slowing down is not caught**, only one that stops: a fan's levels
  alarm on a HIGH reading, so a failing fan shows when it stops, or by the
  heat it leaves behind (change from normal).
- **An `extend fan-*` line is tracked even when it reads 0 at discovery**,
  because somebody wrote it on purpose. One that is off when the device is
  added raises a stopped-fan alert at once, unless its name says GPU;
  exclude it on its card if it is built to stop.
- **No default for fan, power, voltage or bandwidth**: only you know what
  those should read, so they alert once you set a level.
- **A device too slow for its size has its sensors read a stretch at a
  time** (alpha.13). One poll ends at 60 seconds, its interfaces read first; a sensor
  the poll did not reach keeps its last reading until a later poll reads
  it, every few polls - and one that no poll reaches for an hour raises the
  no-reading warning (section 3). A device past 2,000 interfaces or 500 sensors has the
  rest left unwatched, and its add says so.
- **Temperature thresholds ship off**; change from normal is on in their place.
- **A link that drops and comes back between two polls raises no link-down
  alert**: that rule judges the state each poll finds. It is recorded and
  shown where the agent keeps the time of a port's last change (section 2) -
  on the port's row, the device's timeline and the port's chart - and the
  link-flapping alert counts it, once you give that a level. To be told
  about every single one on an agent that does not keep the time, a switch
  that sends syslog names each drop in its own log, so a rule on its "link
  down" line, limited to that switch (section 7), catches them.
