# Known issues, as of 0.1.0-beta.1

Written 2026-09-15 for the first alpha and revised 2026-09-26, 2026-09-28,
2026-09-30, 2026-10-01, 2026-10-03, 2026-10-08, 2026-10-17, 2026-10-21, 2026-10-23, 2026-10-25, 2026-10-31 and 2026-11-08 for the second alpha to the first beta. Everything here is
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
- **A Cisco supply or fan is watched only if it was normal when added**
  (alpha.13). Cisco reports a state for each, no reading, and an empty
  supply bay can report itself shut down rather than absent - the Catalyst
  9300 these were built from does - so a part not normal at add time is
  listed untracked. A supply already dead when the switch was added is not
  watched until it is ticked on the device page.
- **A part swapped for an identical-looking one is not a change**
  (alpha.11). A change is recorded when the agent's own report moves - its
  description or object ID - so that better words in a later release are
  not one. A part swapped for one the agent describes the same way, with
  the same object ID, is stored without a record.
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
- **A fast transfer can raise a discards alert while losing very little**
  (alpha.12). The rule counts discards a second, so 300 a second on a
  port carrying 2.5 Gbit/s - about one packet in 700 - is critical at the
  default of 50, where the same count on a quiet port would be real
  trouble. Raise the threshold on a port that routinely carries bulk
  copies; judging discards as a share of the traffic needs packet
  counters RSCanvas does not read yet.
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
- **Alert channels, and who hears them, are set in the environment file**
  (alpha.13; accepted for beta). Email, ntfy and syslog forwarding take
  their settings from `/etc/rscanvas/rscanvas.env`, and one email list and
  one ntfy topic hear every alert; System, Health shows which channels are
  set. Choosing who hears which location or application, with the
  destinations set in the page, is planned for after the first beta.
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
  site". A response-time alert needs two slow runs in a row (2026-10-07),
  so a one-off spike is quiet - the lab's first day had two, at 2.65 and
  2.9 s against medians of 24 and 151 ms - but a page that hovers at its
  threshold can still raise and clear with it; there is no band between
  raising and clearing yet.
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
- **A link that drops and returns between two polls** raises nothing from
  the interface alerts, which see only the state each poll finds. A switch
  that sends syslog logs every drop, and a log rule limited to it catches
  each one (`docs/WHAT-IT-WATCHES.md`, gaps). Reading the interface's own
  change time to see the drops a poll missed is planned for after the
  first beta.

## Tests and drills owed

None for beta: the last, the DNS block, was paid on 2026-10-31 (above).

## Ideas, not promises

A fleet-wide health table (every sensor of one kind across the fleet),
per-location traffic, the anomaly detector's next steps, an ARP and MAC
table scan companion, and the operator's own polish list for the settings
and board-controls pages.
