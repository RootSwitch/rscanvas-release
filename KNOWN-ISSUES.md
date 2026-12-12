# Known issues, as of 0.1.0-beta.2

Written 2026-09-15 for the first alpha and revised 2026-09-26, 2026-09-28,
2026-09-30, 2026-10-01, 2026-10-03, 2026-10-08, 2026-10-17, 2026-10-21, 2026-10-23, 2026-10-25, 2026-10-31, 2026-11-08, 2026-12-10 and 2026-12-11 for the second alpha to the second beta. Everything here is
known, and apart from the section that records what was fixed and measured,
unbuilt; nothing here is hidden behind a feature that pretends to work. Grouped by
how much it would cost someone using the software. `CHANGELOG.md` lists
what each release fixed.

On 2026-10-30 every open item was triaged for the first beta, by the
operator's ruling: each is either **accepted for beta** - it ships as
documented here - or **to be fixed for beta**, and the few to be fixed are
marked where they stand.

## Rough edges you will meet

All accepted for beta (2026-10-30). The one marked to be fixed then - a
filesystem replaced at its index - is fixed, and what remains of it is
below.

- **The installer cannot move the database to another disk.** It says
  where PostgreSQL's data is going and how full that disk is, asks once when
  it is the system disk, and takes the days kept (`--raw-days`,
  `--message-days`); but a separate data disk has to be mounted at
  `/var/lib/postgresql` before the first install, and moving an existing
  database is PostgreSQL's own procedure. WAL archiving is never turned on.
- **SNMPv3 traps are not accepted, and not planned** (2026-10-01). v1 and
  v2c traps are; a v3 trap is refused before it is parsed, and counted
  (until 2026-10-01 a noAuthNoPriv one was accepted). Receiving v3 means a user
  and keys per sending device, configured on both ends, for little a v2c
  trap does not already say. SNMPv3 polling is supported and documented in
  INSTALL.md section 3.
- **An alert's page says where it clears for alerts with a warn or crit
  level** (beta.2), and not for the others.
  - **A temperature's change from normal is not covered.** Its line is
    worked out from the sensor's own week and is not a level the page is
    given, so that alert's page says its value and its gate and not where
    it clears - a degree under the gate.
  - **A critical alert usually has no band on the way down.** It stays
    critical until its reading is normal, and then clears as soon as the
    reading is under the warn level: its band is measured down from the
    critical level and, unless the two levels are closer together than the
    band is wide, ends above the warn level. A reading that then hovers at
    the warn level raises a new warning. The page says which line applies;
    the behaviour is as it has been.
  - **A level nearer the end of its range than its band is wide never
    clears by its reading** (found 2026-11-25). The band is not cut off
    where a reading cannot go: a processor warning at 5% or under would
    have to read under zero, a disk's or a memory's at 3% or under the
    same, and a battery's at 95% or over would have to read over 100% -
    set at 99, it raises at 98% and is still open with the battery full
    again. The page says so in so many words ("clears: over 104%"); the
    alert stays open until its level is moved or its sensor muted. As it
    has been since the band was added.
  - **The button to an alert's rule is for a role that can write alert
    rules.** The forms it opens are built for no other, so an operator or
    a viewer does not see it, nor what a level would have done.
- **A processor is called unnamed for one phrase only**, "Unknown
  Processor Type" (beta.2): the one a real fleet's agents gave.
  Another agent's placeholder is stored and shown as a name until it is
  met and added. One has been met since (2026-11-26): a FreeBSD-based
  firewall's agent answers "cpu0: ACPI CPU", the device's description
  and not a model, and it is shown as the processor for now.
- **After a database crash or a power cut, the collector's last half
  second or so of readings may be missing** (beta.2). Its
  commits no longer wait until PostgreSQL has them on the drive; that
  wait was more than half of everything the drive was asked to write. The
  database is consistent after such a crash - it is as it would have been
  had the crash come that much sooner - and a reading lost is taken again
  by the next poll, an event of that instant (a link change, a device
  going down) written at the next cycle instead.
  - **Only the collector's own writes.** Alerts, notifications, sign-ins,
    settings, the audit trail and received log lines wait for the drive
    as before, and so does what a person chooses on a page - Rediscover
    and the track boxes go through the collector's share of the database
    from the web server, and are not set this way.
  - **`COLLECTOR_SYNC_COMMIT=1` puts the wait back**, for an install that
    would rather pay the writes.
  - **What was drilled, and what was not.** Every PostgreSQL process was
    killed under a 30,000-entity fleet's load. A session committing two
    hundred times a second without the wait had been told of 3,922
    commits and 3,914 were there afterwards, unbroken from the first: its
    last 40 ms. Started again, the database recovered in thirteen seconds
    with no complaint; the service carried on without a restart, the
    fleet was being polled again within the minute, and nothing was
    recorded twice. A power cut also
    takes what the operating system had not yet put on the drive -
    PostgreSQL's own documentation gives three of its writer's cycles,
    0.6 s, as the most - and that was not drilled.
  - **A poll can start up to half a second after it is due.** A poll
    starts when another finishes, or at the scheduler's tick, 500 ms by
    default. With the writes no longer slowing each poll, fewer polls
    overlap and more of them wait for the tick; at the tick's old second
    that left 73% of that fleet's samples within a quarter second of
    their interval where 84 to 90% had been, and at 500 ms it is 88 to
    89%. A rate is worked out over the time actually between two samples,
    so no value depends on it. `POLL_TICK_MS=250` brings over 99% within
    the quarter second and costs a large fleet about a tenth more
    processor time than the old second did, about twice what the half
    second costs (the changelog has the figures); 1000 is the old
    behaviour.
- **A device mute silences its polled alerts only** - device-down,
  interfaces, sensors - by design (2026-10-01). A syslog or trap rule is
  written on purpose and keeps alerting on a muted device; to quiet one,
  disable the rule or open a maintenance window on the device.
- **A device that stops answering is polled on its full schedule** until
  the half of the polling slots kept for silent devices fills (about 36
  devices at the defaults); past that they are polled less often, and the
  devices that answer are never slowed. INSTALL.md section 3 says what it
  costs. A per-device polling backoff was considered and not built
  (2026-09-30): the down-lane cap already keeps the cost where it belongs.
- **A group alert holds its devices' device-down emails only**, by design
  (2026-10-01). Interface, CPU, temperature and UPS alerts on the group's
  devices still email on their own, and so does a syslog rule matching a
  link-down: which of those belong with an outage, and which are worth
  hearing anyway, is not one answer, so a group alert is about devices up
  and down. (A room's change-from-normal alert, alpha.9, likewise holds only
  its own devices' temperature change alerts.)
- **Board access is by role, not per board.** Anyone signed in sees the
  boards their role allows, and an operator may change any of them; a
  screen or a person who should see one board is given a display token
  for it. Per-board rules for people were considered and not built
  (2026-09-30).
- **The Dashboard reads the hourly rollup**, so its windows end at the last
  complete hour and can be up to an hour behind, and the 7-day trend is
  blank until a little over ten days of history exist. The services report
  reads the same rollup, so its last day ends at the last complete hour.
  Memory percentages are only as good as the device's own accounting; some
  devices count caches as used.
- **The alerts report counts an alert where it raised**, so one that raised
  before the period and stayed open through it is not in it. What a
  maintenance window held is recorded from the version that added the
  report; an alert older than that is judged by the windows that exist
  now, so one whose window has since been removed or cancelled reads as
  "not sent for another reason", and a repeating window made later can
  read as having held it. Those alerts leave with alert retention
  (`ALERT_RETENTION_DAYS`, 90). Sent means a delivered message is on
  record for the raise; an alert that raised while no notification channel
  was set, or whose routes named nobody, is counted as not sent, and so is
  one a window covered on an install with no channel - nothing is held
  where nothing would have been sent. The same time of day is a count of
  nights, not a judgement: a marked line may already be under a window -
  the held column beside it says.
- **A traffic report covers an interface's tracked history only.** An
  interface the discovery defaults leave untracked (some sub-interface
  types) has none until it is tracked.
- **"Active ports only" is decided once, when a device is added**
  (2026-10-02). Ports that appear later, a Rediscover, and a device added
  before it ever answered are tracked by the usual discovery rule; a port
  is ticked or unticked by hand on the device page after that.
- **Manual link-down alerts are set one device at a time**, at the add
  step or in the device's Modify block; there is no roster-wide switch. It
  covers link down only - errors, discards and utilization still alert on
  every tracked port. Switching a device back to "on" leaves the ports
  that were turned on with their own setting, which then says the same as
  the device's.
- **A stall shows on the health page for fifteen minutes** (2026-10-02).
  The heartbeat verdict judges the last fifteen minutes, so a VM paused by
  its host - a nightly backup, say - reads red for a quarter of an hour
  after each pause and then clears; the worst stall since start, and when,
  stays in the thread table. Before, one stall held it red until a restart.
- **Change from normal decides by a sensor's name** (alpha.9). A
  motherboard, network card, disk, memory module, switch chip, inlet or UPS
  probe takes part; CPUs, GPUs, NVMe drives and chipsets do not, and a name
  RSCanvas does not recognise takes no part until it is included on its
  card. A sensor that reports a fixed value - some boards' ACPI "temp1"
  reads 27.8 C forever - takes part and can never move, and an unconnected
  input reading 100 C or more is judged like any other; exclude either on
  its card. A sensor is judged after three days of history, upward only,
  and a room needs two devices with a sensor taking part.
- **Restarts are the SNMP agent's** (alpha.9). The uptime read is the
  agent's, so restarting snmpd alone records a restart of the device, and
  the page and email say "the device or its SNMP agent".
- **Availability is by ping alone** (alpha.9), by the operator's ruling: a
  host that answers ping with every service down is available.
- **A Windows server's monthly updates do not show** (alpha.10). Its agent
  reports the build (20348), not the update revision, so its OS line and
  the change record move only with a new build. A Linux kernel or a
  RouterOS upgrade shows on the poll that sees it.
- **A stopped fan is judged by its name** (alpha.10). A fan named for a
  graphics card (GPU, graphics, VGA) is left out, because those park at 0
  while the card is idle. Any other fan built to stop - a zero-RPM case
  fan, a power supply's - raises a warn until it is excluded on its card,
  and so does a graphics card's fan named otherwise.
- **The no-reading warning waits an hour, and one hold serves every
  sensor** (beta.2). A watched sensor that stops giving a
  reading is said on its card from the first poll and raises a warn after
  an hour of its device answering - not sooner, because a filesystem
  unmounted while it is replicated to and a graphics card asleep both go
  unread for a quarter hour and more and are not faults. So a reading lost
  to a renumbered agent is told about after an hour, not at once; and a
  sensor that is absent by design for longer than the hour - a volume
  mounted only for a weekly job - raises the warn each time, until it is
  left out on its card. `NO_READING_ALERT_MIN` moves the hold for the whole
  install; there is no hold per sensor. A device that answers nothing at
  all is device-down's, not this: its sensors freeze while it is away. The
  minutes are polls counted, times the poll interval, so on a device too
  slow to be polled on time they run behind the clock: one whose every
  poll runs to the 60-second deadline is told about after two hours, not
  one.
- **The window an alert's page offers is judged on its last seven days,
  in the reader's zone** (beta.2). A job that runs once a week
  never reaches five nights of seven and is never offered a window; the
  alerts report shows it from three nights over a longer period. Two
  people in different zones are told the same pattern at different times
  of the clock, and a window made from the offer is kept in the zone of
  whoever made it. Whether a window "already holds it" is asked of the
  windows on record now: one made today counts for the nights before it,
  and one removed yesterday counts for none. The length is how long the
  alert stayed raised on those nights, so a job that grows outgrows a
  window made from it - the alert is then told as the window closes, and
  the page offers the longer one. It offers a device's window only: where
  several devices go down together every night, one window on their
  location or application would serve better, and that is made by hand.
  An alert that names no device, one that stays raised for more than two
  hours, and one that raises round the clock are told what they are and
  offered nothing.
- **The threshold advisor answers for one sensor, from the raw readings
  only** (beta.2). What it says under a threshold form is that
  sensor's or port's own history, however wide the scope chosen: set for
  every processor on a device, or everywhere, each of the others is judged
  by the same levels against a history that was not read. It reaches back
  as far as raw readings are kept (`RAW_RETENTION_DAYS`, 14 by default);
  past that only hourly means remain, and a level is judged poll by poll.
  It replays the levels as if they had stood the whole time, with the
  device as it is declared today (transient or not) and today's scan
  settings, and it counts alerts, not messages: mutes, maintenance windows
  and notification policies are no part of it. Where a breach lasted about
  as long as an alert needs it gives a range, because when in each scan
  interval the scans ran is not on record. A device that answered one poll
  late reads as not answering for that scan, which counts neither way. A
  utilization level is judged against the port's speed as it is now.
  Opening a threshold form is what asks for it, whatever the form was
  opened for, and on a large install that is a two-second read of the raw
  table each time (measured at 30,000 entities); the form is usable while
  it reads.

  For link flapping, the log rate and a check's levels it replays a
  record that is not a reading, and each has a limit of its own. *A
  flapping level* is replayed over the port's raw readings - they say
  when the port was not being read, which freezes the rule - so it
  reaches back `RAW_RETENTION_DAYS` and not the thirty days the link
  record is kept; and no further than the link record itself, which
  began with the release that added it. *A log-rate level* is replayed
  from counts kept by the minute, and a minute's count does not say when
  in the minute its lines came: they are taken as arriving evenly, so a
  steady sender is replayed exactly and a burst is placed within its
  minute by estimate. An alert's start and end can each be a minute from
  where they would have been, and a burst that only just reached a level
  comes out as a range. While the server was not receiving, nothing was
  counted, and that stretch reads as quiet - as it did to the rule. *A
  check's level* is replayed with the check as it is defined today - its
  interval, and whether it is https. A check's rules are frozen while its
  device is down, and the replay knows that from two places: ping's
  record, which is exact, and - for a device that is failing its SNMP
  poll now - the time it last answered, from which the replay is frozen
  and the advice says so. A device that stopped answering SNMP and came
  back, while ping stayed up, is replayed as up for that stretch: the
  check's runs do not say when it was, and an alert the replay counts
  there could not have raised.
- **A Cisco supply or fan is watched only if it was normal when added**
  (alpha.13). Cisco reports a state for each, no reading, and an empty
  supply bay can report itself shut down rather than absent - the Catalyst
  9300 these were built from does - so a part not normal at add time is
  listed untracked. A supply already dead when the switch was added is not
  watched until it is ticked on the device page.
- **A switch on Aricent's ISS says less than it seems to** (beta.2).
  On QNAP's QSW managed switches and other gear built on that software,
  memory and flash are percentages with no sizes behind them.
  The temperature is left untracked while it reads exactly its own upper
  limit: the QSW these were built from read 40 against a limit of 40 in
  two walks four months apart, which is the limit read back and not a
  sensor - tick it on the device page on a model where it moves. That
  switch's real temperature and its fan are read by its maker's own
  software over I2C and served over SNMP nowhere - not in the stack's
  tree, and not in ENTITY-MIB, whose five fan rows have no name and no
  reading - so neither can be watched. Its processor reading is listed
  and left untracked as well: over a day it read 0 or 99 and no other
  value, at random around the clock, which is not a load, and two 99s in
  a row raised the CPU alert. The
  version in the OS line is the stack's, not the maker's: that switch
  served the same version strings before and after a firmware update, so
  an update to the maker's firmware does not show as a change. And the OS
  is given in words only where the maker left the system description as
  Aricent shipped it; the sensors come wherever the ISS tree answers.
- **A part swapped for an identical-looking one is not a change**
  (alpha.11). A change is recorded when the agent's own report moves - its
  description or object ID - so that better words in a later release are
  not one. A part swapped for one the agent describes the same way, with
  the same object ID, is stored without a record - unless the agent gives
  a serial number, whose move is recorded from one known value to the
  next.
- **Most hosts have no serial number to read, and no model.** A serial
  comes from the agent's own tree (MikroTik; an APC UPS or rack PDU) or
  from ENTITY-MIB on network gear with no rule here and on Cisco. Linux,
  Windows, TrueNAS and pfSense agents serve neither a model nor a serial,
  nor do UniFi access points or an ISS switch serve a serial, and a device
  that is only pinged has no agent at all: their rows in the hardware
  report are blank until someone types them on the device's page. There
  is no recipe yet for a host to publish its own (a net-snmp `extend`).
  What is typed is not checked against anything, and a typed value hides
  the agent's on every page - the agent's is on hover and in the CSV.
- **A device's serial is its chassis's.** From ENTITY-MIB the rows whose
  class is chassis give the serial, one a stack member, joined in index
  order (sixteen listed, then a count); where no chassis row has one, the
  stack row's; where the agent answers no class at all, the first serial
  it gives; where it answers classes and none is a chassis or a stack,
  nothing. Modules, supervisors, power supplies, fans and optics have
  serials of their own and are not listed anywhere. An agent's
  placeholder - "To Be Filled By O.E.M." and its kin - is shown as sent:
  type the real one over it.
- **A replaced unit shows at the next identity read.** That is daily, or
  at once when the device restarts or its description changes. A stack
  member swapped without a restart of the stack is on the timeline up to
  a day later, dated when it was read, not when it was swapped. A change
  is the agent's serial moving from one known value to another: the first
  serial read for a device is not one, and neither is typing.
- **A serial of digits only may open as a number in a spreadsheet.** The
  hardware report's CSV quotes every cell, and a spreadsheet may still
  read a quoted run of digits as a number and drop its leading zeros.
  Import the column as text.
- **A filesystem renamed in place starts a new row** (alpha.13).
  Filesystems are followed by name when the agent renumbers them, and one
  with another filesystem now at its index and its own name nowhere is
  taken as replaced: its row stops reading - untracked, history kept - and
  Rediscover adds what is there now. A disk relabelled in place (a Windows
  volume's label is part of its name) looks the same, so its history
  carries on in a new row from the relabel. Until alpha.13 such a row read
  the newcomer under the old name.
- **A board of every group sorts its sections by name** (alpha.11). A
  board made from every location or every application, or divided by the
  axis it is not picked by, has no declared order, so its sections run
  alphabetically. A board's own groups can be listed in the order wanted -
  the network first on a NOC wall - but a group added later then joins the
  board only when it is added to the list; the other axis has no list.
- **An internet target's loss is in words, not on its chart**
  (alpha.12). The latency chart has one axis, in milliseconds, so an outside
  target's loss is in the chart's heading, the roster pill, the device page
  and the timeline, not drawn as a line of its own.
- **The round-trip chart can refuse its longer ranges, and mixes in
  service checks** (found 2026-12-11; a fix is planned for the next
  release). It reads more of the history than it needs, so at 7 or 30 days
  it can pass the page's two-second limit and say "store refused
  (statement-timeout)", most often on a device with many tracked sensors;
  up to three days draws as usual. On a device with service checks the
  checks' own response times are drawn into the SNMP line, the worst
  values most of all. The round-trip figures on the device page leave them
  out and are right.
- **A lossy internet target blinks up now and then** (alpha.12). It
  leaves degraded when the last minute lost under 5% of its pings - at most
  one of 30 - so a path losing 15% has a lucky minute about twice in a
  quarter of an hour and reads up for a sweep: two timeline rows, no alert.
- **A pause of about twenty seconds can raise a short device-down**
  (2026-10-28). A host that stops answering for twenty seconds - a virtual
  machine paused for a backup snapshot, say - reads down from the first
  missed check until its next good poll, so a pause that straddles two
  alert scans raises device-down, cleared a minute later. A maintenance
  window covers a pause that comes at a known time.
- **A port's speed is what it advertises** (2026-11-22). The record of a
  port's speed, and the optional speed-drop alert, go by the speed its agent
  reports with the link up - not by a measurement. A port that negotiates
  lower on purpose is recorded like one that failed to: a desktop asleep at
  10 or 100 Mbit/s, an aggregate with a member down, a radio whose rate
  moves (held to twenty rows a day, and the rest said in the log). The
  alert has no time limit: a port moved to slower gear for good keeps
  alerting until its speed is set by hand, the rule is turned off for it,
  or it is untracked and tracked again - turn it on for uplinks, not for
  everything. A port that reports a lower speed and then carries more than
  it - a virtual adapter whose speed is a number its host made up - has
  that speed marked untrusted and its utilization suspended, as before;
  the speed-drop alert still stands on what the port reports, until its
  speed is set by hand. A port that is not tracked keeps no record, and what it did
  while untracked is not recorded afterwards. Two ports that trade names
  without the rest of the table moving are recorded as each renamed. The
  record is kept for good; nothing prunes it.
- **A port's discards are judged against its traffic by an estimate**
  (2026-11-22; before it, a fast transfer raised a discards alert while
  losing very little - 300 a second on a port carrying 2.5 Gbit/s, about
  one packet in 700, was critical). Discards now alert only where they are
  at least half a percent of the traffic that way, and RSCanvas reads no
  packet counter, so the packets are worked out from bits at 1,500 bytes
  each. That is the fewest packets the bits can be, so the share is
  overstated wherever packets are smaller - it errs toward alerting - and
  UNDERSTATED on a port carrying jumbo frames, by up to six times at 9,000
  bytes: there, set the port's share lower, or to 0 to judge it on its
  rate alone. A port carrying almost nothing is unchanged: a handful of
  discards is most of its traffic. The share is not shown beside an
  alert, only the rate that counted; and an alert can clear because the
  traffic rose rather than because the discards stopped.
- **A wall's GPU line does not say which card is which** (alpha.12).
  Loads are drawn busiest first so a tile keeps to one line, and a
  card's place moves with its load; each card is named on the device
  page.
- **A long word is cut on a wall tile** (beta.1). Hardware, a
  port's or a disk's name and an address stop at 20 characters, the rest
  on hover - which a screen with no pointer never shows. A processor's
  name is shortened first, so most fit; a virtual machine's reads "QEMU
  Virtual CPU ver...".
- **A device is added by its IP address** (alpha.13; accepted for beta).
  Names are not looked up, when it is added or afterwards; the add form
  says so when given one. A device that moves gets its new address from
  Modify on its page.
- **How an alert leaves is set in the environment file; who hears it is
  set in the page.** The relay, the ntfy server and the syslog collector,
  with their passwords, are lines in `/etc/rscanvas/rscanvas.env`. The
  addresses and topics are on System, Notifications: everyone, and routes
  for a location, an application or the outside-services alert (INSTALL.md
  section 8). What a route cannot do:
  - **A route is a group, not a device, an alert kind or an hour.** There
    is no "this one switch to that person", no "temperature alerts to
    facilities" and no on-call schedule. A device belongs to one location
    and one application, so it can be in two groups at most.
  - **A clear goes to whoever the alert is for when it clears.** A device
    moved to another location or application while its alert is open has
    the raise told to the old group's people and the clear to the new.
  - **A retry is per channel, not per address.** If a route is changed or
    removed between a failed attempt and its retry, the retry goes to the
    new recipients only on the channel that failed; an email already
    delivered to the old ones is not sent again to the new.
  - **The sending budget is shared by a channel's routes.** A flood for
    everyone uses up the email budget for a route's alert too, which then
    waits up to a minute and arrives as a message listing one alert.
  - **An ntfy topic cannot be checked when it is typed.** A server makes a
    topic the first time it is posted to, so a misspelt one is accepted,
    delivers, and reaches nobody subscribed. The Test button beside the
    route is how to find out. Only a topic the server refuses shows as a
    failure on System, Health.
- **The daily summary is one email, in plain text, to one list** (beta.2).
  What it does not do:
  - **There is one summary for the whole install.** Not one a route, a
    location or a person: everybody on its list reads about every device.
  - **Its time is kept in the zone of the browser that saved it**, shown
    beside it. Saved again from a browser somewhere else, the same clock
    time is then in that browser's zone.
  - **Turned on after its time, today's goes at once.** A summary is due
    when the clock has passed its time and the day's has not been sent, so
    one set for 07:00 and saved in the afternoon is sent within half a
    minute, and the next at 07:00 the morning after.
  - **"Sent" means the relay took it**, as for any email here. A relay
    that accepts a message and drops it is not seen; the summary that
    does not arrive is the signal.
  - **A day that ends unsent is not sent late.** It is tried from its
    time until midnight; the next day's covers both days and says so. No
    summary covers more than seven days.
  - **It can arrive twice.** Its record is written after the relay
    answers, so a service stopped in that moment sends the day's again
    when it starts. A missing summary was judged worse than a repeated
    one.
  - **"Now" is the minute it was made.** What was open or silent at an
    earlier hour and has since recovered appears as a raise that cleared,
    not as a state.
  - **A certificate's days are its check's last run's.** A site served
    from several front ends can hand out certificates with different
    dates, and the days then move by a day or two from one summary to the
    next, as they do on the check's own page.
  - **It knows nothing of backups.** The application keeps no record of
    one, whichever way the machine is backed up.
  - **A relay set for the summary alone reads as half-configured.** With
    a relay and no address anywhere for alerts, System, Health says the
    email channel has nobody to tell - which is true of alerts.
- **The bars on Logs are the search's count, with its limits** (beta.2).
  - **They count messages stored.** What ingest shed in a flood past its
    ceiling is in neither the bars nor the results.
  - **No count, no bars.** Free text with no device over more than a day
    is refused as before, and a count that runs out of time, or finds
    every search place taken, draws nothing; the page says which.
  - **With a host filter alone they cost more than the count did**: 1.3
    times as long on the lab box, 61 ms against 48 for 360,000 messages.
    With a filter that does real work - an app, a severity, text - the
    bars take what the count took; with none, or only a sender's address,
    they are read from counts kept as the lines arrive (below).
  - **Opening Logs asks for the last 24 hours' bars**, once the newest
    messages are on screen. They come from the counts (below), so the day
    after an upgrade - while the window still reaches back before counting
    began - the lines from before it are counted one by one: 8 s for a day
    of 42 million messages on the lab box when none of it was covered,
    0.3 s when all but its first hours were.
  - **A bar under a minute wide is looked at, not searched.** The window
    is kept to the minute, so picking one searches the minute it falls in.
  - **One zone for the whole window.** Bars start on the clock in the zone
    your browser is in when it asks. Across a clock change the hour and
    3-hour bars sit an hour off on one side of it; the times shown on
    them are right.
- **Log lines are counted by the address they come from** (beta.2).
  - **A relay's lines count against the relay**, and devices that share
    an address share a count. A device whose lines arrive from another
    address than the one it is polled at shows none on its page, and a
    log-rate level set on it never raises.
  - **Devices at one address raise one log-rate alert between them**: the
    first by name that a level covers, by that device's level. Their lines
    cannot be told apart, so a level on the second is not judged while the
    first has one.
  - **The last five minutes is an estimate for one minute in five.** Lines
    are counted by the minute, so the minute a burst is leaving the window
    is taken by its share of time: a burst falls out of the count over
    that minute, not at the second each line turns five minutes old. And
    the count is written every ten seconds, so the newest lines can be
    that far behind - an alert raises that much later than the lines
    themselves cross the level.
  - **While RSCanvas is not receiving, the count reads low.** Stopped, or
    restarting, it counts nothing, so a log-rate alert open through a
    restart can clear early. It never reads high.
  - **A log-rate level does not tell a scan from the network's own
    bursts.** A device that logs a burst every night - a backup, a
    scheduled restart - will raise for it; a repeating maintenance window
    on the device at that time holds it.
  - **Counting starts at the upgrade.** A device's page shows its lines
    from then on, and the Logs page's bars come from the counts only for a
    window that starts after it; an earlier one counts lines, as before.
  - **The received count can run a few seconds short after a kill.** It
    is written every ten seconds, and a service killed rather than stopped
    loses what it had not written. The count the Logs bars use is settled
    from the table after a restart, and is not affected.
  - **Past 20,000 senders in ten seconds the rest are counted together**,
    under no address: a sender's address is whatever a packet claims, and
    a flood from invented ones must not grow the table a row a packet.
- **The growth estimate needs a little history** (alpha.10). A part's rate
  needs one complete UTC day of it, and the hourly history's three days of
  the month (or of the month before), so a new install reads "too early to
  give a rate" at first. Where a part levels off assumes today's rate.

## Findings still open

- **The alert list and the device roster are about 1.4 MB each at 30,000
  entities** (with about 2,000 open alerts; 60 and 80 KB gzipped, which is
  how a browser receives them), and each takes the server's page thread
  50-60 ms to build. A view showing one
  refreshes it every 10 seconds, which the health report shows as pauses of
  40-90 ms on that thread, inside its limits. Other views fetch them once a
  minute, and a tab in the background not at all. Accepted for beta
  (2026-10-30).

## Security findings still open

From the 2026-09-30 review. The ones a single packet or request could use
are fixed (`CHANGELOG.md`, 0.1.0-alpha.5); these remain, and each was
decided on 2026-10-30 as marked.

- **Database passwords from earlier installs are in the system's logs.**
  Before 0.1.0-alpha.6 the installer put both database passwords on a command
  line - `psql -c "... PASSWORD '...'"` and the schema step's admin URL - so
  every install and upgrade wrote them into sudo's log (`/var/log/auth.log`
  and the journal, readable by root and the `adm` group) and showed them in
  `ps` while it ran. The installer now passes them on stdin and in the
  environment, but the lines already written stay until the logs rotate.
  Changing the two passwords after upgrading turns them into dead text:
  `sudo ./rscanvas-setup.sh --rotate-db-passwords` (INSTALL.md, section 4).
  Accepted for beta (2026-10-30), as documented: an install from alpha.6
  on never wrote them, and the remedy for an older one is that one step.

- **The service holds the raw-socket capability**, for `fping`. Under the
  unit's `NoNewPrivileges` a program cannot gain a capability its parent
  lacks, so `fping` started by the service cannot use its own; and fping
  5.1's unprivileged mode (`ping_group_range`) receives no replies, measured
  on Ubuntu 24.04. Raw sockets without link-layer access add little to what
  the service already does on the network. Accepted for beta (2026-10-30).
- **Anyone can keep an account locked** by failing to sign in as it five
  times a minute, by design (2026-10-01): accounts lock as well as
  addresses, and the remedy for a sustained attempt is outside the
  application - a firewall rule, or a proxy in front of it. Accepted by the
  operator 2026-10-01, and for beta 2026-10-30.
- **The hardened database roles limit SQL misuse, not a compromised
  service.** The retention function now enforces its own floors and the
  audit trail is append-only for the application (2026-10-01), but the
  service holds the maintenance role's password, for trigram index upkeep,
  so code running inside it can change the schema; and the rollup's
  progress marker, which retention trusts before dropping raw data, is
  writable by the application role. Accepted for beta (2026-10-30): it is
  the design's boundary, not a defect.

## Fixed and measured since the first alpha

`TESTING.md` has the numbers; in short:

- **The collector's stalls at 30,000 entities are fixed.** It used to cross
  50 ms on about 0.25% of its ticks - two and a half times the health
  report's limit, so the health page read red at the design ceiling. A CPU
  profile and a garbage-collection trace attributed it: not garbage
  collection, but database rows handed over one at a time (two socket writes
  each) and a timing summary sorted four times a second. After the fix: under
  one stall in five minutes, health green.
- **Syslog and trap ingest was measured at scale** alongside the 30k fleet:
  nothing lost below 15,000 syslog or 12,500 traps a second, a ceiling near
  16,400 and 13,700 on a mini PC, the ingest thread never stalling, and any
  loss above the ceiling counted by the application rather than hidden in
  the kernel.
- **The pages at 30,000 entities** were exercised on 2026-09-29, the
  operator using every page against the lab box. Two answers were slow: the
  Alerts refresh (about 0.85 s, nearly all of it PostgreSQL compiling a 24 ms
  query to machine code) and switching the Dashboard window (1.6 s for a
  day, 2.9 s for a week). They now take about 60 ms and, once warm, a few
  milliseconds. The same compile cost was behind the notify job logging
  "still running, skipping this one" every five seconds at that scale: 720
  lines an hour before, none since.
- **The slower median poll time** seen on a four-core box after an upgrade
  was attributed on two identical boxes: mostly the test fleet sharing the
  poller's CPU, and the rest the sensors and counters the newer build reads.
- **A slow or broken device can no longer hold a poll slot for minutes, or
  grow without end** (fixed for beta, 2026-10-31). One device's poll and
  one probe end at 60 seconds, and a device may have 2,000 interfaces and
  500 sensors, the rest refused with a message. Drilled on the lab box with
  a test agent answering every request after 4 seconds: polls of 92 and
  124 seconds, each setting off the stuck-poll alarm, became 60 seconds
  with nothing failed; one serving 2,010 interfaces and 521 sensors, adding
  20 a minute, stayed at 2,000 and 500.
- **A DNS outage, drilled** (2026-10-31; owed since the operator's second
  real outage found database connects starving behind unanswered lookups).
  DNS blocked for 15 minutes at a test machine's own firewall, with four
  web checks to public names and one check by address: every lookup sent
  and never answered (one from the shell waited 40 s), and the application
  restarted five minutes in, so its database connections opened while
  lookups hung. The checks read as DNS failures, the ones behind an
  unanswered lookup "not looked up" rather than queued; the check by
  address passed throughout; outside services sent one message when it
  formed and one when it cleared, across the restart, and no check sent its
  own; the database never waited - no poll unrecorded, no connect timed
  out, no device down, the health report at 44 ms throughout.

## Decisions deferred, not built

Accepted for beta as they stand (2026-10-30); an authorization header for
service checks is a feature for after it.

- **Hardening of interface identity** on agents that report no physical
  address.
- **Service checks, as built.** A check cannot send an authorization header yet, so an
  endpoint behind a token is out of reach - and a token in the URL's query
  is stored and shown like the rest of the URL, so do not put one there.
  Every check runs
  from the RSCanvas box only - by design, so nothing at a site takes
  orders - which means it answers "can RSCanvas reach it", not "can that
  site". A down alert needs two failed runs in a row (2026-11-22): a
  first failure is run again about half a minute later, so one lost packet
  is quiet, a real outage is told about half a minute later than it was,
  and until that second run a check's card shows the failure with no
  alert behind it. A response-time alert needs two slow runs in a row
  (2026-10-07),
  so a one-off spike is quiet - the lab's first day had two, at 2.65 and
  2.9 s against medians of 24 and 151 ms - but a page that hovers at its
  threshold can still raise and clear with it; there is no band between
  raising and clearing yet. A slow run that follows one with no answer
  neither raises nor clears (2026-11-22): an open alert stands through an
  unanswered run and the slow one after it, until a run in good time.
- **Voice tests, as built.** A voice test places its two
  calls one after the other, so it holds the responder twice as long as
  the plan meant: iperf3 3.16 (Ubuntu 24.04's) crashed on 3 of 10
  both-ways-at-once calls under loss, the very case the test is for. Its
  chart draws loss; jitter and the MOS are on its card and in its alerts,
  not charted. A responder that requires a login cannot be used yet. Under
  2% injected loss, one test in eleven ended in an iperf3 error whose words
  were not captured; such an error now freezes the test's rules rather
  than reading as the responder down, and every change of a check's
  outcome is logged with its reason, so the next one will say what it was.
- **Bandwidth tests, as built.** One TCP stream each way:
  a path faster than one stream can fill reads low, and there is no
  setting for more yet. Nothing measures past the RSCanvas box's own link.
  An uncapped test on the lab's 1 Gb LAN did not move the 30,000-entity
  lab's poll failure rate, but what one does to polls and pings ACROSS a
  slow WAN link - where the test and the site's polling share the
  bottleneck - is unmeasured, and a site's devices could read degraded
  for the length of the test; the intended answer (hold degraded during
  the window) waits for that measurement. A paused bandwidth test resumed
  later is not re-judged against the hour's budget. Latency under load is
  on the card, not charted, and raises no alert of its own.
- **A link that drops and returns between two polls** raises no link-down
  alert: that rule sees only the state each poll finds. Since the first
  beta it is recorded and shown where the agent keeps the time of a port's
  last change, and the link-flapping alert counts it
  (`docs/WHAT-IT-WATCHES.md`, section 2). What that record cannot do:
  - It is "at least one". An interface keeps only its last change, so
    several drops inside one poll interval are one row and one drop.
  - An agent that does not keep the time shows no bounce at all. A switch
    that sends syslog logs every drop, and a log rule limited to it catches
    each one (`docs/WHAT-IT-WATCHES.md`, gaps).
  - A port that is not tracked keeps no record. Once tracked - for the
    first time or again - its next poll is a first reading: the column
    shows when its link last changed, and nothing from before that poll is
    recorded or counted as a drop.
  - A port that changes while a poll is reading it is recorded by the next
    poll: once and as what it was, but one poll late.
  - A port an admin shuts in the instant between the poll reading its admin
    status and reading its state is recorded as a link change, not as an
    admin's, and so counts as one drop.
  - An agent whose reported state lags its own time of last change by
    longer than one read is recorded as a bounce and then a change with no
    time: two rows for one change. None is known to.

## Tests and drills owed

None for beta: the last, the DNS block, was paid on 2026-10-31 (above).

## Ideas, not promises

A fleet-wide health table (every sensor of one kind across the fleet),
per-location traffic, the anomaly detector's next steps, an ARP and MAC
table scan companion, and the operator's own polish list for the settings
and board-controls pages.
