# Changelog

## 0.1.0-beta.2 - 2026-12-11

The second beta: what a season of running the first asked for, all of it
run on the author's network before it was cut. A daily summary by email;
a hardware report - model, serial number and firmware - as a page and a
CSV; what a port was, its speed, description and name, on the day each
changed, and the link changes that happen between two polls; who is told,
set in the page, with routes by location or application; how much each
device logs, and an alert for it; an alerts report that says what the
maintenance windows held; a warning for a watched sensor that stops giving
a reading; and under every level, what it would have done over the
readings kept. Some alerts are now harder to raise by accident: a web or
TCP check is down on two failed runs in a row, a discard alert also asks
what share of the traffic was lost, and a response-time alert is held
across a run that got no answer. The collector's writes no longer wait
for the drive at each commit - close to half of the drive's writing on a
30,000-entity fleet, less on a small one - and a moment without the
database no longer costs the readings being written. Thirty-six fixes
besides, most of them found by an outside review. The candidate ran its week
on the author's network with nothing new in its logs; in that week the
host's own package upgrades restarted PostgreSQL three times and the
service once, and no reading was lost to any of them. The release differs
from the candidate only in its version number, comments, test fixtures
and documents. Built from the public tree on a fresh Linux clone, and a
beta.1 install upgraded to it in one step.

### Added

- **A daily summary by email.** One plain-text message a day, to its own
  list. **Now**: the open alerts, the devices not answering, and how
  RSCanvas itself is - the Health page's problems, or none. **Since the
  last summary**: how many times anything raised, on how many alerts and
  devices, and which raised most; how many raises were told by a message,
  held by a maintenance window, or neither, and which ones a window held;
  messages delivered and failed by channel; the devices that restarted;
  what changed. **Ahead**: certificates within thirty days of expiry, or
  the nearest one. Every list is cut to a few lines and a count, so a
  morning with a hundred raises still reads in a minute.

  **It is off, with nobody on its list, until an administrator turns it
  on**: System, Notifications, Daily summary - a time of day, the
  addresses, and a tick. It is sent at that time in the time zone of the
  browser that saved it, 07:00 to begin with, and **it covers the time
  since the last one**: the night just ended is in it, and a late one
  covers more and says so. **A day with nothing to say is sent too** - a
  morning without it means the monitor or the mail relay is not well. A
  send that fails is tried again on the alerts' own curve until midnight,
  and System, Health says so after three failures. **Send one now** sends
  the last 24 hours to its list, marked as sent by hand, and leaves the
  daily one alone; **Preview** shows that message and sends nothing. It
  leaves by the relay alerts use, and is email only.

- **A hardware report: every device's model, serial number and what it
  runs, on the page and as a CSV.** On the Reports tab, one row a device:
  location, application, model, serial number, OS, boot firmware, address,
  and when the agent's identity last changed; a line of counts over it and
  one filter box. **The serial number is new.** It is read with the rest
  of a device's identity - daily, after a restart, and once for every
  device at the first poll after the upgrade - from the agent's own tree
  where it has one (MikroTik; an APC UPS or rack PDU), and for network
  gear with no rule of its own, and Cisco, from ENTITY-MIB's chassis rows:
  one serial for a switch, one a member for a stack, joined in the one
  value. A switch that answers a serial for its stack, its chassis, a
  module and a power supply gives its chassis's; modules, power supplies
  and optics are not listed.

  **Where the agent gives none, a model and a serial can be typed.** On
  the author's network the agents name a model for seven devices of
  forty-one and a serial for three: hosts, a firewall, access points and
  anything only pinged serve none, and theirs are on a label. So a
  device's page (Modify) has a box for each. A typed value wins on every
  page and is marked "typed", with the agent's own on hover where it says
  something else; blank puts the agent's back. One line of at most eighty
  characters, refused rather than cut. The right that sets a device's
  notes sets these (operator and up), and each change is an audit row
  with what stood before.

  **A serial that changes is recorded** - a unit replaced at the same
  address, a stack's member swapped: old and new on the device's
  timeline, and under the change alert where that is turned on. Typing a
  value is not the device changing, and records nothing there.

  **Everyone signed in reads the report; taking the CSV is operator and
  up, and each export is an audit row** with the number of rows and the
  filter. The CSV adds where each value came from, the agent's own beside
  a typed one, the processor, and when the identity was read. A serial
  number is in no board's or wall's data, and a test holds that.

- **What a port was: its speed, its description and its name, on the day
  one changes.** The poll has always known the moment a port's speed,
  description or name moved - it writes the row only then, the old value in
  one hand and the new in the other - and kept only the new. Each change of
  a tracked port is now on its device's timeline, old and new: a speed that
  dropped from 10 Gb/s to 1 Gb/s, a description put on or taken off, an
  interface renamed. A speed is judged while the link is up, against the
  speed the port last ran at: a port that is down reports 0 on some agents
  and its maximum on others, and a link that goes away at 10G and comes
  back an hour later at 1G is seen all the same. A renumbering after a
  restart is not a rename, a port that is not tracked keeps no record, and
  an agent whose value never settles - a radio's rate - is held to twenty
  rows a field a port a day.

  **And an alert for a port up slower than it was**, off until turned on -
  for a port, a device's ports or every port, in the port's gear ("speed
  drop", Turn on). It is a warning that stands for as long as the port is
  up below the speed it fell from, and clears when the speed is back, or
  when the port's speed is set by hand, which says what its speed is. It
  ships off because it is a rule for uplinks: a desktop asleep holds its
  link at a tenth of its speed, and that belongs on the timeline, not in
  anyone's inbox.

- **A link that changes between two polls is recorded, and shown.** A poll
  reads a port's state at the instant it asks, so a link that drops for
  three seconds between two polls was a port that never moved: nothing
  raised, nothing charted. The poll now also reads the interface's own time
  of its last change (IF-MIB `ifLastChange`, one more column of the walk it
  already makes) and remembers it. A value that moved since the last poll
  is a change in between, whatever the two polls saw - the same state at
  both is a bounce, a different one an ordinary change with its real time
  rather than "somewhere in the last poll interval", and one where the
  admin status moved is somebody's doing. Each is written to a record and
  to the collector's log, for tracked ports only, and a poll where nothing
  moved writes nothing. It is "at least one change, the last at this time",
  never a count: the interface keeps only its last. A port just tracked -
  for the first time, or again after a spell untracked - is read once
  before anything is concluded from it, so what its link did while nobody
  was tracking it is neither recorded nor mistaken for a bounce.

  A poll does not read a port in one instant: its state first, the time of
  its last change a moment later. A port that changes in between is seen
  with its old state and its new time, which reads as a bounce - and then,
  a poll later, as a change with no time. So a port whose time says it
  changed after the poll began to read, in the state it was already in, is
  left for the next poll, which reads both after the change: one change,
  with its states and its time, a poll late. A link coming up is never a
  drop, and a link going down is one drop, not two. It waits one poll and
  no more, so an agent that always answers "just now" is still recorded.

  The device page shows it three ways. The interface table has a **last
  change** column - how long ago, the exact time on hover - with the
  bounces recorded in the last 24 hours beside it. The device's timeline
  lists each bounce and change with its port. And a port's chart marks its
  own, which is the one thing its line could not show: both points beside
  a bounce read "up".

  Where there is no time the column says what is known, never nothing: a
  blank beside a green "up" reads as "stable". *None since agent start* is
  an agent that reports no change since it started - the standard's own
  meaning of zero. *Not reported* is one that does not answer. *Not timed
  by agent* is one seen to leave a change undated; and a change two polls
  saw that its agent did not time reads *about* when the poll noticed it.
  A time is shown only when it can be believed: one that claims to be older
  than the port's previous reading is recorded as a change, without it.

- **A link-flapping alert, off until you give it a level.** A fifth rule
  on every tracked port, beside link down, errors, discards and
  utilization: how many times the link dropped in the last hour. A drop is
  a bounce between two polls, or a change away from "up" that a poll saw -
  a port that vanishes for three seconds and one that goes down a minute
  at a time are the same fault at two speeds - and not a change an admin
  made. It ships with no level, because how many is too many is the port's
  owner's to say: one an hour is news on an uplink and nothing on a port a
  laptop docks on. Set a warn level, a crit level or both from the gear on
  the interface's row - for that port, every port of the device, or every
  port everywhere - and it alerts from the next scan; `ALERT_RULES_JSON`'s
  `ifRules.flap` is the same as a fleet default. Raised at 3 it holds at 2
  and clears at 1, so a port that drops about as often as its level raises
  once rather than every time a drop ages out of the hour; at a level of 1
  it clears when the hour is empty. A device that is down freezes it
  rather than letting an hour of silence clear it. The count is "at
  least": an interface keeps only the time of its last change.

- **Who is told, set in the page - and routes.** One email list and one
  ntfy topic heard every alert, and both were lines in the environment
  file. System has a new section, **Notifications**, for admins. *Everyone*
  is the list and topic every alert goes to. A **route** sends one group's
  alerts to that group's own addresses and ntfy topic: a location, an
  application or the outside-services alert, told *as well as* everyone or
  *instead of* everyone, for every alert or for crit only. So the server
  team can hear the servers and nothing else, the network team the
  network, and a branch's own people its crits on top of whoever else
  hears them. An alert takes every route its device's location and
  application match; one email goes out per alert, To everybody it is for,
  and one ntfy post per topic. A group alert goes by its group, a
  room-temperature alert by its location, a syslog or trap alert by the
  device that sent it (or the rule's own limit, where the sender is not a
  device), and an alert about RSCanvas itself always goes to everyone.
  Syslog forwarding still carries every alert.

  Each channel and each route has a **Test** button. **Who is told about**
  takes a device and answers with its groups, the routes that take it and
  the addresses and topics that follow, at warn and at crit - worked out
  by the code that sends. A route whose group no longer names any device
  says so on its row. Who is told is decided when a message is sent, so a
  route added, changed or removed applies from the next one; maintenance
  windows and notify policies are applied first, as before. Alerts held
  over the sending budget go out as one message for each set of people.
  A route's ntfy topic that fails is retried on its own, and System,
  Health names the route. Every change is in the audit log.

  How a message leaves - the relay, the ntfy server, the syslog collector,
  and their passwords - stays in the environment file, and
  `ALERT_SMTP_TO` and `ALERT_NTFY_TOPIC` keep working and keep winning:
  where one is set, the page shows it and leaves it alone. INSTALL.md
  section 8.

- **Logs shows when the messages came.** A search answered with rows and a
  total; when they arrived was in each row's time and nowhere else, so a
  burst - a scan logged refusal by refusal, a tunnel renegotiating, a
  nightly job - was found by reading. Over the results there are now bars:
  how many messages matched, by time, for the search on screen. Hover one
  for its span and count; click it, or drag across several, to search just
  that time, and **back to the wider window** returns. A bar is as narrow
  as about 120 of them allow: a second for two minutes, 15 seconds for the
  quarter hour around an alert, a minute up to two hours, then 5 and 15
  minutes, an hour, and 3 hours at 14 days. Each starts on the clock in
  your browser's zone, so a bar of a minute or more, clicked, is a window
  the page can name; a narrower one searches the minute it falls in.
  Opening Logs draws the last 24 hours' bars over the newest messages.

  The bars are the count the search already ran, grouped by time: one
  statement where there was one, so they sum to the total beside them.
  Where that count is refused or runs out of time there are no bars, and
  the page now says so - "200 messages shown - counting them ran out of
  time, so there may be more" - where a missing total used to be silent
  and read as all there were.

- **How much a device logs, on its page.** RSCanvas now counts the lines
  each sender sends, minute by minute, as they arrive. A device that has
  logged in the last 24 hours says so on its page, under **Log lines**:
  how many were received from its address in the last five minutes, and
  the last 24 hours as bars - the Logs page's own, so a bar clicked opens
  Logs on that device at that time. It is counted before anything can be
  shed in a flood, so it is what the device sent.

  The same counts draw the Logs page's bars where a search has no filter
  but its window and, at most, a sender's address - the two cases where
  counting by time cost most over the plain count, and what opening Logs
  asks for. On the lab box the bars for 55 minutes holding 15 million
  messages came back in 6 ms, where counting those lines took 777. They
  are exact, not an estimate: a minute's count is settled only once no
  line stamped inside it can still be waiting to be written, by the one
  worker that writes the lines, and the part of a window that is not
  settled yet, or that began before counting did, is counted from the
  lines as before.

- **A log-rate alert, off until you give it a level.** A port scan against
  a firewall is thousands of refused connections logged in a minute; until
  now every line was kept and nothing said so. A device can now alert on
  how many lines - syslog and traps together - arrive from its address in
  five minutes. It ships with no level, because only the device's owner
  knows what it should be saying: 500 lines in five minutes is a scan on a
  quiet firewall and an ordinary afternoon on a busy one. Set a warn level,
  a crit level or both in the device's settings, beside its restart and
  change alerts - for that device, or for every device - and it alerts
  from the next scan; `ALERT_RULES_JSON`'s `logRate` is the same as a
  fleet default. The device's **Log lines** section says which level
  governs it, and the Thresholds list shows the row.

  Raised at 500 it holds down to 400 and clears under that - 80% of
  whatever level you set - so a device hovering at its level raises once.
  A burst raises within two scans of its lines being counted - the count
  is written every ten seconds - and clears five to six minutes after it
  ends, plus two scans. It is judged even
  while the device is down, where link flapping is frozen: a firewall
  under attack may be the device that has stopped answering SNMP. A muted
  device raises nothing, and a maintenance window holds it like any other
  alert of the device's. Devices that share an address share its count, so
  they raise one alert between them, on the first by name.

  `tools/replay-log-rate.ts` runs the rule over a sender's past lines at a
  level you give it and lists what would have raised and cleared, for
  choosing a level before setting one.

- **An alerts report, with what the maintenance windows held.** On
  Reports, beside availability: every alert that raised over a period -
  by alert, by device or by kind, noisiest first, on the page or as CSV.
  For each, how many times it raised; how many of those were **sent** - a
  delivered message on record, so an install with no notification channel
  reads as none sent - and how many a maintenance window **held** - raised
  and cleared inside one, with nobody told; the messages it cost, raises and clears alike, and any
  that failed; the usual and the longest time from raise to clear; and
  the days it raised on. A line above the table says the same for the
  whole period.

  The last column is the **same time of day**: the most nights the alert
  raised inside one 40-minute stretch of the clock, shown from three
  nights and marked from five when they are at least half the days it
  raised on. A backup that stuns a server every night at 03:00 reads
  "near 03:00 on 24 nights" - and beside it, whether a window is already
  holding it. The report says when; whether it wants a repeating window is
  yours to decide.

  What a window held is now written down at the moment it is decided, so
  a window you cancel when the work finishes early still held what it
  held. Alerts from before this version carry no such record and are
  judged by the windows that exist today.

- **Switches built on Aricent's ISS**, the software under QNAP's QSW
  managed switches and other makers' gear. Such a switch says nothing of
  itself a rule can use - its object ID is the bare MIB-2 root and its
  description one word - so until now it was read as its interfaces and a
  model. It is now known by its own tree answering, and gets its
  **memory** and its **flash**, each a percentage (the switch gives no
  sizes, and the card says so), under the usual memory and disk alerts;
  its **temperature** and its **processor**, both listed but left
  untracked - the temperature while it reads exactly its own upper limit,
  which is the limit read back where the stack is wired to no sensor, and
  the processor because on the switch these were built from it reads 0 or
  99 and nothing between; and its OS in words - "Aricent ISS (firmware
  6.7.2)" - in place of the one-word description. A switch
  already on record gains the words at its first poll and the sensors at
  its next daily inventory, or at once from Rediscover.

  The version is the stack's own. A QSW walked before and after a
  firmware update served the same version strings both times: the maker's
  firmware version is not something these switches say over SNMP, and an
  update to it does not show as a change (KNOWN-ISSUES).

- **A watched sensor that stops giving a reading raises a warning.** A
  sensor with no reading cannot be judged, so its alerts freeze where they
  were - a reading nobody has is not a comfortable number - and until now
  that was all that happened: the card went blank and nothing was sent. A
  processor reading lost when an update renumbered an agent's tables, a
  filesystem that was unmounted, a part that was pulled: each read as
  quiet. Now a watched sensor that has given no reading for an hour of its
  device answering raises **no reading**, a warn, and clears when it reads
  again. It is on for every watched SNMP sensor; a sensor's card has the
  switch for that one sensor behind its cog. (The rule also answers to a
  row for a whole device or for everywhere, and to `noReading` in
  `ALERT_RULES_JSON`; the page makes only the sensor's.) Nothing of a
  muted device raises, and a device that is down speaks for itself.

  The hour is counted in polls the device answered, not on the clock. A
  device switched off overnight has not gone ten hours without a reading,
  and neither has anything while RSCanvas itself was stopped: only a poll
  that got an answer from the device and none from the sensor counts. That
  includes a sensor the poll never reached because the poll's deadline
  ended first. The card says how long - "no reading for 17 min" - from the
  first poll, with when it will warn.

  An hour, because shorter absences are ordinary: over two weeks of one
  network a dataset went unread for a quarter hour every night while it
  was replicated to, a laptop's graphics card for twenty minutes at a time
  asleep, and a processor for a poll or three after each restart - 43
  stretches of five polls or more, the longest 26 minutes, none of them a
  fault. `NO_READING_ALERT_MIN` moves it. What to do is in the message:
  Rediscover on the device's page re-pins a sensor its agent renumbered,
  and stops watching one it no longer serves.

- **What a level would have done, said beside the level.** The threshold
  form on a sensor's card, and the gear on an interface's row for its
  errors, discards or utilization, now say three things under the boxes:
  where that reading has been over the raw history kept - nine readings in
  ten, and the highest, with when; the highest it ever held for as long as
  an alert needs, above which a level would have stayed silent; and what
  the levels in the boxes would have done in that time - how many alerts,
  how many reaching crit, how long open, when the last began. It follows
  the boxes as they are typed in, so "would 90 have been quiet?" is
  answered before the level is set. Nothing is applied by it: Set is still
  the button that sets.

  The count is not an estimate of the rule, it is the rule: the stored
  readings go through the judgement the alert scan makes and the same
  raise, hold and clear counters, a scan at a time. The device's own down
  time freezes it as it does live - by ping from the record of its
  transitions, by SNMP from the polls that stored nothing - and a device
  declared transient has its alerts cleared as it leaves. Held against one
  network's fortnight: of 339 sensors and ports, 21 reached a shipped warn
  level in some reading; 95 rules were replayed, on those and on 23 ports
  more. All 19 threshold alerts that really raised in that time were
  found, and no rule's real count fell outside what the advisor says. What
  the record cannot settle - a breach that lasted about as long as an
  alert needs, where it turns on when in each half-minute the scans ran -
  is replayed at six timings and said as a range: "none to 2 alerts". Two
  of the 95 rules got one.

  It reads the raw readings, so it reaches back `RAW_RETENTION_DAYS` (14
  by default) and no further. The read happens when a form is opened -
  about a third of a second for a fortnight of one sensor on that network,
  two seconds for eight days of one on a 30,000-entity lab - and is kept
  for a minute and a half while levels are typed, each of which then
  answers in hundredths of a second. It is one of the long reads the
  server rations: a fifth asked for while four are running is told the
  history is busy, and to ask again.
  `GET /api/thresholds/history?code=&kind=&warn=&crit=` is the same answer
  for a script, behind the permission that reads the rules.

  **It answers for link flapping, the log rate and a check's levels too.**
  None of those is a stored reading's value, so each is replayed from the
  record it is judged by. A port's link drops, counted over the rule's
  hour from the link record: "this port's link dropped at least 5 times in
  the last 12.8 days; the most in any hour was 1". A device's log lines,
  from the counts kept by the minute: where the last five minutes have
  sat, the most they held, and what a level would have done. And a
  check's six levels from its runs - a response time as two slow runs in a
  row, a certificate's days, a voice test's loss and jitter on the worse
  direction and its MOS, a bandwidth test's slower direction. A check
  whose device is not answering its poll is frozen in the replay from when
  it last answered, as its alerts are frozen live, and the advice says
  since when. The
  judgement, the clear band and the counters are the ones every other
  level is replayed through; what is new is only what a scan would have
  read. Held against one network's record: seven flapping alerts and three
  log-rate alerts had really raised under the levels set there, and the
  replay found each of the ten, begun within half a minute of when it did,
  and no other.

  The log rate's answer is asked for when its form on the device's page is
  first touched, not by the page opening; for that rule the route takes
  `device=` in place of `code=`. A flapping level is replayed over the
  port's raw readings, which say when it was not being read, so it reaches
  back as far as they do and not the link record's full month. A minute's
  count does not say when in the minute its lines came, so a log-rate
  alert's start can be a minute out (KNOWN-ISSUES).

- **A check's alerts are set on its card.** A check's rules - down,
  content, response time, certificate; a voice test's no answer, loss,
  jitter and MOS; a bandwidth test's no answer and rate - have been
  resolved through the three tiers since checks were added, and the page
  could only mute one, from an open alert: a level had to be sent to the
  API by hand, and the bandwidth rate, which ships with none, had nowhere
  to be given one. A card's actions now have **alerts**: pick the alert,
  where it applies (this check, every check on the device, every check),
  type the levels and Set - or Mute, Turn on for a yes/no alert under a
  wider mute, and Back to the default where something is set. The form
  says what governs each rule now and where that comes from, and the
  advisor above sits under its levels. A card with a level of its own or
  its device's says "alert levels set"; a muted one says so as before.

- **An alert that keeps its hour says so on its page, and offers the
  window.** A nightly job that takes a device away for two minutes raises
  its alert, and sends its two messages, every night until somebody
  notices the pattern and makes a repeating maintenance window. The alerts
  report can show the pattern; the alert's own page now says it - "It has
  raised near 03:00 on 6 of the last 7 nights, clearing within 3 min" -
  from three nights near one time. From five of the last seven it puts the
  window in front of whoever may make one, filled in: on the alert's
  device, every day (weekdays, when every one of those nights was one),
  from the earliest raise rounded down to five minutes until five minutes
  past the latest clear. **Add repeating window** makes the same window
  the device's page makes, and nothing is made without that press.

  A window is the device's: it holds everything that device raises in
  those minutes, and the offer says so. What is not offered is said
  instead. Where every one of those raises already fell inside a window on
  record, a window holds it, and the device's windows are named. An alert
  that names no device has none to put a window on. Something that stays
  raised for hours - a port down from one in the morning until evening -
  is a state and not a blip, and the remedy is the alert's own rule: a
  window is offered only for what is over within two hours. And an alert
  that raises round the clock keeps no hour at all, however many nights
  its raises can be found near any one time.

  Replayed over one network's alerts, an evening at a time, it offered two
  windows in two months, and both were ones its operator went on to make
  by hand - the same days, the same time, the same length - five days
  after the offer would first have stood there, and a fortnight after.
  `GET /api/alert?id=&tz=` carries it as `pattern`, judged in the zone
  given: the zone a window made from that page is kept in.

### Changed

- **The collector's writes no longer wait for the drive at every commit.**
  The collector commits about seven small transactions for each device it
  polls, and each one waited until PostgreSQL had its write-ahead log on
  the drive - a part-filled block, written again at the next commit.
  Measured on a fleet of 30,000 entities, by PostgreSQL's own counters:
  with the wait, 136 flushes a second and 145 GB of log written a day for
  49 made - three times over; without it 5 flushes a second and 51 GB,
  the log written once. The drive's own counter had read 221 to 224 GB a
  day for a fortnight; over the first two hours without the wait it read
  124. A small install saves less of its writing: on one of 41 devices
  the flushes at commits fell from 5 a second to none, and the log
  written again from 3.8 GB a day to 1.1, of some 10 written in all -
  PostgreSQL's own writer still flushes a part-filled block a few times
  a second there.
  PostgreSQL's own writer now
  flushes that log several times a second, in whole blocks. What it
  costs: if PostgreSQL crashes or the power fails, the collector's last
  half second or so of readings may be missing afterwards - with every
  PostgreSQL process killed under that fleet's load it was 40 ms of
  them. The database is consistent, and the next poll takes them again.
  Alerts, notifications, sign-ins, settings, the audit trail and
  received log lines are written as before, and so is a choice made on a
  page. `COLLECTOR_SYNC_COMMIT=1` puts the wait back.
- **The scheduler looks for due devices twice a second, where it looked
  once.** A poll starts when another finishes, or at the
  scheduler's own tick, so a poll that came due while nothing else was
  finishing started up to a second late and its sample was stamped that
  much off its place in the interval. A busy fleet used to hide it: each
  poll was held some tens of milliseconds by its own commits, completions
  overlapped, and something was nearly always finishing. With the commits
  no longer waiting (above) the tick showed through - on a fleet of
  30,000 entities 73% of samples came within a quarter second of their
  interval, where 84 to 90% had - and a small fleet had always waited on
  it: 33 devices ran a median 480 ms behind their schedule. No value was
  wrong either way; a rate is worked out over the time actually between
  two samples. The tick is now 500 ms: on the large fleet 88 to 89% of
  samples come within the quarter second again, and a small one waits
  half as long. **Why not shorter: it is not free on a large fleet.** Over like
  quarter hours the service and PostgreSQL together used 137 to 140% of
  one processor core at the old tick and 145 to 147% at 500 ms; at 250
  ms, 153 to 154% for 99.7% of samples within the quarter second. A
  small fleet pays nothing that shows at any of the three.
  `POLL_TICK_MS=1000` is the old behaviour, and 250 the tighter one.
- **An open alert's page says where it clears.** Most levelled alerts
  clear a little past their level and not at it - a disk three points
  under, a temperature two degrees, a log rate at four fifths - so that a
  reading sitting at the line does not clear and raise again. A reading
  back under its level and still inside that band is held: it counts
  neither as a breach nor toward the clear, and the page showed "0
  consecutive normal of 2 needed to clear" beside a value under its level
  with no word why. The page now has a line for it - "clears: under 87%",
  the reason, and, while the reading is held, that it is and how far it
  has to go. It is the alert machine's own two tests, so the page cannot
  say other than the machine does. Said where the line is not simply the
  level: a critical alert clears under the warn level, a count at a level
  of one clears at none, and a kind with no band says nothing new.
- **From an alert to its rule in one click.** An alert's page has a
  button that opens its device's page with that alert's own rule form
  open - a sensor's settings, a port's row with the alert's rule picked,
  a check's alerts form, the log-rate row - and under it what that level
  would have done over the sensor's, port's or check's own history. That
  answer was always there, under the level forms on a device's page, and
  nothing on an alert's page led to it. For a role that can write alert
  rules; on a cleared alert too.
- **A response-time alert is held across a run that got no answer.** A
  response-time alert needs two slow runs in a row, and a slow run whose
  run before went unanswered was read as normal: it starts no streak. But
  to an alert already open, a normal reading counts toward clearing - so
  one unanswered run in the middle of a slow stretch cleared the alert on
  the run after it and raised it again on the next: a clear and a raise
  for a service that had not changed. Such a run now holds. At or over a
  level, with no answered run before it to make two, it neither raises nor
  clears; a run in good time still clears whatever came before it, and a
  streak is still two answered runs. Read out of the rule by the threshold
  advisor's replay of it - at a level under every run of one check it
  counted seven alerts in a week, split at that check's unanswered runs -
  and not seen as a real pair of messages on either network looked at:
  response-time alerts are rare, and this needs one open across a silence.

- **A discard alert also asks what share of the traffic was lost.** The
  level is discards a second - warn at 5, crit at 50 - and one number
  cannot be right for every port. On the author's network a firewall port
  copying at 2.5 Gbit/s dropped 300 packets a second, one in seven hundred,
  and was a critical alert; of eleven discard alerts in two months, nine
  were big transfers losing 0.14% or less. The rate that reaches a level
  must now also be at least half a percent of what the port moved that way,
  each direction against its own traffic. It is a second condition, not a
  second alert: it only takes alerts away, and the two on that record that
  traffic did not explain (3% and 27% lost) are raised as before. The share
  is one number in a port's gear, under discards, set for a port, a
  device's ports or every port like any level; 0 judges a port on its rate
  alone, as it was, and the gear says what a share would have done over
  the port's history. The share is worked out from bits, because the poll
  reads no packet counter: packets are taken as full 1,500-byte frames,
  the fewest those bits can be, so the share is the largest it can be and
  the estimate errs toward alerting - except on a jumbo-frame port, where
  it understates by up to six times. `ALERT_RULES_JSON`'s
  `ifRules.discardShare` sets the default (`{"warn": 0.5}`); `null` there
  is the rule as it was. Errors are judged as before.

- **A web or TCP check is down on two failed runs in a row, and a first
  failure is checked again within half a minute.** One run that fails is a
  lost packet as often as it is an outage: on the author's network a check
  of an outside site every five minutes missed one answer in about 4,400
  runs, and that one was a critical alert for five minutes and two
  messages. The alert scan saw that single run many times before the next,
  so "two scans in a row" was passed by one miss. Down is now this run and
  the run before, both failed - any failure counts, a refusal after a
  timeout included, and an answer of any kind does not. So that a real
  outage does not wait a whole interval for its second run, a first failed
  run is followed by one more thirty seconds after it ended (half the
  check's interval where that is sooner). That run is an ordinary one,
  recorded and charted; the check's schedule stays where it was, and a
  check that stays down gets that one extra run and no more. A real outage
  is told about half a minute later than before - the timeout once more,
  and the wait. An answer with the wrong content still alerts from its
  first run: a wrong page is an answer, not a lost packet. A voice or
  bandwidth test's own "no answer" is unchanged, and so is the
  outside-services alert, which counts each outside check by its last run.
  A check's card shows its last run, so after one miss it reads "no answer
  in time" for up to half a minute with no alert behind it.

- **The poll reads a port's admin status, its state and its last change in
  one walk.** The three are neighbouring columns of the interface table, so
  one walk across them replaces three: fewer requests to every device than
  a poll made before the last-change column was read at all - 46 where it
  was 48 for a 52-port switch, 15 where it was 16 for a three-port host.
  It asks sixteen rows of each column a request, so the reply stays inside
  one network frame. A device whose agent, or the path to it, does not
  answer that walk in full is read one column at a time as before - on that
  device only, for a day before the one walk is tried again - and the
  collector's log names it and says why.
- **The 32-bit traffic counters are asked for only where a port needs
  them.** The poll walked both 32-bit octet columns on every device on
  every poll, and used them only for a port with no 64-bit counter. They
  are now a second, short round, made only when some interface the device
  lists answered no 64-bit counter - decided from the same poll's own
  64-bit walks, so nothing is remembered and a firmware change that takes
  the 64-bit counters away, or brings them, is seen by the poll it happens
  on. A device whose every interface has them is spared two walks of
  sixteen; one without is read exactly as before. With the one walk above,
  the interface part of a poll costs 40 requests for a 52-port switch where
  it cost 48, and 13 for a three-port host where it cost 16.

### Fixed

- **A disk read double, or half, after its agent changed the unit it
  counts in.** An agent fitting a large filesystem into the table's 32-bit
  columns picks the unit by the filesystem's size, and works it out again
  at every refresh: a filesystem whose size crosses a power of two of its
  units - a ZFS dataset with no quota, whose size is its own used space
  plus the pool's free space, or a volume grown or shrunk - is answered
  with its counts doubled and its unit halved, or the other way. The unit
  was read once, at discovery, and a Rediscover did not read it again, so
  the used and total sizes read double or half while the percent, and so
  every disk alert, stayed right. The unit is now asked with the counts on
  every poll (one more value per disk and memory reading); the one kept
  from discovery is used only when the agent gives none.
- **Seven small ones from the same outside review**, each with a test
  that fails against the code as it was:
  - A stored credential whose integrity tag had been cut short - to as
    little as four of its sixteen bytes - still decrypted. Only a whole
    tag is taken now.
  - A password record with an empty digest verified every password. Only
    the application writes that column, always in full, so it took a hand
    in the database; such a record now verifies nothing.
  - The log's guard against control characters let the C1 range through
    (0x80 to 0x9f), in which one character does what ESC [ does to a
    terminal that reads eight-bit controls.
  - An ntfy server answering with a redirect was followed, as a GET of
    wherever it pointed, and that page's 200 was recorded as the message
    delivered. A redirect is now a failed send, and says so.
  - Probing a device to add it walked eight columns at once, where
    polling keeps to `SNMP_WALK_CONCURRENCY` (6) because some agents drop
    requests past that. The probe keeps to the same bound.
  - A rule that the ingest thread had disarmed, and that was then
    deleted, stayed in its count of disarmed rules until a restart.
  - The page checker that refuses unsafe DOM writes missed three things:
    a sink on a line after a string holding `//`; a link beginning `//`,
    which names another host; and `window.open`, `location.assign`,
    `srcdoc` and two more it did not know. Nothing in the pages was
    getting through; the one `window.open` there now carries its reason.

- **Rediscover gives each of several agents on one address its own
  result.** Rediscover probes the devices it is asked about and then
  looked each one's result up by address alone, so of two devices on one
  address - told apart by port, as agents behind one NAT address are -
  each took the first result for that address, and one device's
  interfaces and sensors were written onto the other. A result now says
  which port it was asked on, and a device is matched by its address and
  port. An install with one agent to an address was never affected. Found
  by an outside review.

- **With TLS on, the plain-HTTP redirect on the web port builds its
  answer only from a host that is one.** A request in plain HTTP to the
  TLS port is redirected to https at the same host and path, and both
  were written into the answer as they came: a Host header that was not
  a host, an empty one, or a request target naming another host each
  produced a Location that was nonsense or pointed elsewhere. A malformed
  or empty Host is now refused, as the web server itself has refused one
  since 2026-10-01, and the target is reduced to its path and query.
  Found by an outside review.

- **Four requests that answered "internal error" answer for what they
  are:** an audit list asked for with a limit that is not a number (the
  default is used); a list of ping targets holding an address that is not
  one, or an entry that is not an entry (skipped, by name, like any other
  bad row - and the rows before it are no longer left added behind an
  error); an id of digits past what any id can be, in a query or a body
  (no such id, as a path already answered); and a display link minted
  for a board that does not exist (no such board). And every reply now
  says not to guess its content type - the pages, scripts, CSV downloads
  and metrics did not.

- **The installer's "roles hardened and verified" is now a verification.**
  The hardening step ends by asking the database four things as the
  application's own role - can it still insert, does it no longer own
  its tables, can it no longer create any, can it read every table a
  backup must lock - and printing the answers. Nothing read them: a line
  saying "HARDENING DID NOT TAKE" or "pg_dump WILL FAIL ENTIRELY" left
  the step at success, and the installer printed "roles hardened and
  verified" under it. A fault among the four, or fewer than four
  answers, now stops the step and the installer with it, naming the
  fault. Found by an outside review.

  With it: `--db`, `--user`, `--http-port` and `--dir` are held to their
  shapes before `--check` uses any of them (a check was the one path
  where `--db` reached SQL as typed), and a flag that takes a value,
  given as the last word, says so instead of ending in the shell's own
  "unbound variable".

- **Two administrators removing each other at the same instant can no
  longer leave none.** The last administrator cannot be deleted or
  demoted, and the guard was one statement so that two requests could
  not slip past each other. They could: each statement locked only the
  row it changed and read the other administrator from its own snapshot,
  so two that overlapped each saw the other still there and both went
  through - no administrator left, and no way back from the page. It
  took two people in the same few milliseconds; shown on a test database
  by holding the two at one instant, where both deletes succeeded. The
  guard now locks the administrators it reads, so the second request
  waits for the first and then sees what is true. Found by an outside
  review.

  The same pattern in the log counts' bookkeeping is closed with it: two
  closes of one minute at one instant both added their lines (fourteen
  stored for seven, on the test database). One service has one closer,
  so it took a second instance on the same database to meet it.

- **A service-down alert is no longer cleared by a failing run.** Down
  needs two failed runs in a row, so one failed run after a good one is
  not down - and it was counted as a healthy reading, which to an alert
  already open is a step toward clearing. An outage with one answered
  request in the middle of it was cleared by the failing run after that
  request and raised again by the next: a "resolved" sent for a service
  that was failing as it went out, then a second raise. One failed run is
  now evidence of neither an outage nor a recovery: nothing raises on it
  and nothing clears. The response-time rule learned the same on
  2026-11-22. Found by an outside review, and reproduced through the
  rule and the alert machine.

- **A reminder that fails on a channel is tried again on it.** With
  `ALERT_RENOTIFY_H` set, a critical alert still open is told again every
  so many hours. A reminder that failed on one channel was meant to be
  retried there; instead the retry asked which channels had delivered
  since the alert was *raised*, found that every one had - the raise
  itself, hours earlier - and settled the debt with nothing sent, the
  clock restarted for another period. The retry now counts from the
  reminder. Reminders are off unless that setting is given. Found by an
  outside review.

- **A line break in a syslog sender's host name no longer reaches an
  alert.** The host of an event alert is the name the sender claimed,
  and a header split on spaces keeps a line break inside one. It then
  became the alert's host: an email's subject, a push's title, and a
  parameter of the line forwarded to a syslog collector, which it broke
  in two. Control characters in a claimed host are now replaced where
  the alert is made, and a forwarded line is held to one line whatever
  it carries. Found by an outside review.

- **A service check's refusal of link-local addresses holds for every
  way of writing one.** Checks may target the LAN and the monitor itself,
  and refuse one range: link-local, because that is where a cloud's
  metadata service lives. An address that carries an IPv4 address was
  recognised in one spelling, `::ffff:169.254.169.254`; a URL parser
  hands the same address back as `::ffff:a9fe:a9fe`, so
  `http://[::ffff:169.254.169.254]/` was accepted as a target and passed
  again at every run. Only an administrator can add a check, and an
  install on a LAN has no metadata service to reach; on a cloud host the
  one refusal was undone by a spelling. An address is now read by its
  bytes, in the three places that read one by its text: the checks (and
  their inside-or-outside judgement, which called a hex-spelled loopback
  address public); the audit and session records, which turned
  `::ffff:7f00:1` into `7f00:1` and failed the request on it; and the
  sign-in limiter, which put a hex-spelled IPv4 client in one bucket with
  every other. Found by an outside review.

- **Signing in while the database is away is not counted as a wrong
  password.** A sign-in is checked against the store, and when the store
  refuses or is away the check fails without an answer. Both places that
  check a password - sign-in, and "current password" when changing your
  own - ended every such attempt as a failure. Five tries during a
  database restart, by one person or five, locked the address and the
  account for a minute, doubling; and each answered "internal error". An
  attempt nobody could judge now releases its place and counts for
  nothing, and the answer says the sign-in could not be checked just now.
  A guess that was looked at counts exactly as before. Found by an
  outside review.

- **A device whose agent has no system name is added under its address;
  it was added with no name at all.** A probed device is named for what
  it calls itself, or by its address when it says nothing. An agent whose
  system name was never set says the empty string, which is not nothing:
  the device went into the roster as a blank row with no name to rename
  it by, and the second such device was refused as a collision with the
  first. And a system name went in as it came - a line break, three
  hundred characters - where the same name typed on the add form is
  refused. What a device calls itself is now tidied as a name is read:
  control characters and runs of spaces become one space, the ends are
  trimmed, it is cut to 120 characters, and if nothing is left the
  address is the name. The probe table, the already-known check and the
  add all ask the same function, so the name shown is the name stored.
  Found by an outside review.

  With it: the probe's port must be a whole number from 1 to 65535 (-5,
  70000 and 161.5 used to go on to the probe, and a forced add could
  store them), and a poll interval sent to the add is whole seconds from
  30 to a day.

- **A page opened while the server is away shows the sign-in form and
  says why; it was blank.** The page's one request helper caught neither
  a request that could not reach the server nor a reply that was not the
  server's own - a proxy's error page, a restart mid-answer. If the first
  request of a page load met either, the sign-in form and the app both
  stayed hidden until someone reloaded; a sign-in met it with nothing
  said; the refresh stopped its clock without a word. A review raised it
  on 2026-09-01 and it was left; an outside one raised it again. A failed
  request now comes back as every caller already reads one: not ok, with
  a status and words to show. A refusal for a role's lack of permission
  keeps the server's reason, which the helper had been throwing away.

- **A wall no longer draws a device that has never answered in green.**
  A device added and not yet reached has no verdict, and a grid tile
  showed it as unknown. A drawn board had its own copy of that ladder
  without the rung, and painted it up - for as long as a day - and the
  `?only=problems` filter hid it as if it were fine. Both now read one
  ladder, in the wall's tested half. Found by an outside review.

- **"Re-enter secret" on an SNMPv3 profile now re-enters its passphrases;
  it stored a community and said it was done.** The button opened a
  browser prompt asking for "the new community" on every profile and sent
  the answer as one. On a v3 profile the server stored it in a column
  that profile never uses, changed neither passphrase, and answered that
  the secret had been re-entered - and the prompt showed what was typed,
  where the form beside it does not. The device then failed
  authentication with the old passphrase still in use. Found by an
  outside review.

  The button now opens a row under the profile that asks for what that
  profile has, in password boxes: a community for v1 and v2c; for v3 the
  auth passphrase and, at authPriv, the privacy passphrase, either left
  empty to keep it. A noAuthNoPriv profile has nothing to re-enter and
  its button says so. **The server refuses a secret the profile does not
  have, in words** - a community for a v3 profile, a passphrase for a v2c
  one - where it stored whatever it was sent. And the page now shows the
  server's own answer after a save: what re-entering in place risks while
  the device's secret and the stored one differ, which it had been
  replacing with a line of its own.

- **Signing out, or a session ending, reloads the page.** It used to
  hide the app behind the sign-in form with everything still in it: the
  last user's tables, a display link minted a minute earlier, timers
  still asking, and every remembered selection, waiting for whoever
  signed in next on that screen. A fresh page forgets all of it at once.

- **The guard on alert rules refuses a third shape of slow pattern, and a
  stored rule that has it says so on its row.** A regular-expression rule
  is tested against every message on the thread that receives them, a
  regex cannot be interrupted, and the line is whatever a sender sends -
  so a pattern that can take seconds on one line is refused where it is
  written. Two shapes were: a repeat of a group that repeats, and more
  than one `.*`. An outside review measured others through the guard at
  seconds to never on a line of one to four thousand characters -
  `(a+){3}$`, `\S+y\S+y\S+z`, `[\s\S]*error[\s\S]*timeout[\s\S]*x` - and
  they are one shape: **two repeats that could each have taken the same
  run of characters, with more of the pattern after them.**
  `user \S+@\S+ logged in` has it too: on a line of at-signs the engine
  tries every way of dividing them between the two.

  That shape is now refused when a rule is saved, naming the two repeats
  and what to write instead (`[^@\s]+@\S+`). Repeats that share nothing
  are untouched: `user=\S+ src=\S+ dst=\S+ denied`, `(\d+\.){3}\d+`,
  `[^"]*"[^"]*"`. **A rule already stored is not disarmed by the
  upgrade.** It keeps matching; the log says at start that one crafted
  line could hold the thread; and its row under System, Syslog and trap
  alert rules wears SLOW ON A CRAFTED LINE with the reason. A stored rule
  the guard will not run at all - one written by hand in the database -
  wears NOT ARMED, where it showed nothing.

- **An SNMPv3 trap is refused however its version is spelled.** The trap
  port refuses version 3 before the SNMP library parses it, by reading
  the version from the datagram's first bytes. That read took the
  version's length to be the one short byte every agent writes; the
  encoding also allows the same length in long form, and leading zeros,
  and the library decodes both. A version 3 trap spelled that way was read
  as "not SNMP", passed the check, and was delivered - under any user
  name, as before 2026-10-01 - and a version 3 discovery spelled that way
  was answered with a Report to whatever address it claimed, 111 bytes
  for 61. Shown against the real receiver after an outside review found
  it by reading.

  The version is now read as the encoding defines it, and the check is
  turned round: **only version 1 and 2c messages go on to the library**;
  a 3 is counted as refused, and anything else - text, another version, a
  header this cannot read - is dropped as malformed without being parsed.
  A v1 or v2c trap spelled the long way is still a trap and still arrives.
  The polling side reads the version the same way, so a Report in a v2c
  answer is recognised in either spelling.

- **A board's "add missing" can no longer be made to run for ever.**
  Reconciling a sourced board appends a shape for each newly arrived
  device, numbering them on from the highest `g<n>` id in the document. A
  document holding an id at or past 9007199254740991 - a number where
  adding one changes nothing - left that count unable to advance: the
  request never returned, and because it ran on the web server's one
  thread, neither did any other until the service was restarted. No
  generator writes such an id, but the editor's save takes any document,
  so a signed-in operator could. Such an id is now left as it is and the
  numbering continues from the highest one it can count on from. Found by
  an outside review.

- **Renaming a device carries the syslog and trap rule scoped to it, and
  the keys of four more kinds of alert.** An alert rule for syslog and
  traps that is scoped to one device holds that device's name. The rename
  left it behind, the rule then matched no device, and it went silent - a
  rule that hears nothing looks exactly like a rule with nothing to hear.
  And the alerts for a restart, a change, ping loss and log rate are
  keyed by the device's name, as device-down is: only device-down's key
  was rewritten, so an open one of the four cleared as "source removed"
  at the next scan and was raised again under the new name. Both now
  travel in the rename's one statement with everything else that hangs on
  the name; the device page names "1 syslog/trap rule" among what was
  carried, and the rule hears the device under its new name at once.
  Found by an outside review: each came after the list in that statement
  was written.

- **Reports, repeating windows and the daily summary no longer fail for a
  browser that names its time zone the older way.** The page sends the
  browser's own zone. The server checked that name against the runtime's
  list, and the queries then handed it to PostgreSQL, which reads the
  operating system's zone files - and some distributions no longer install
  the tz database's older names (Ubuntu 24.04 moved them to a package of
  their own, `tzdata-legacy`), while a browser can still say
  `Asia/Calcutta` or `Europe/Kiev`. On such a box the four reports
  answered "internal error", a repeating maintenance window was refused,
  an alert's page lost its suggestion of a window, and a daily summary
  saved from that browser was accepted and never sent. An outside review
  found the daily summary's half by reading; the rest was measured on a
  test box.

  A zone name is now resolved before a query sees it: the name as given,
  then what the runtime resolves it to, then the name the tz database
  files that zone under today (its 151 links, written into
  `src/reports/zone-names.ts` by `tools/make-zone-renames.mjs`) - the
  first of those the database says it knows, asked once a name and
  remembered. The same zone under another name converts every instant
  alike, so no figure moves. A name with no zone file under any name is
  refused in words where it was an error, and the daily summary will not
  be saved under one. **An install whose browsers use today's names sees
  no change**, and a daily summary already saved under an older name
  starts sending without being saved again.

- **A moment without the database no longer costs the alerts a log rule
  had just matched.** A line that matches an event rule waits up to a
  second to be written as an alert. A write the database *refused* put its
  matches back; a write that *threw* - a refused or dropped connection,
  PostgreSQL restarting under the service - lost every match waiting in
  it, and a line that matched once is the only notice there will be. It is
  the hole closed for samples the day before, and an outside review found
  it by reading; no install is known to have lost an alert to it. The
  matches are now kept and written by the next write that works.

  What is kept is bounded as it always was - 10,000 keys, the rest folded
  into each rule's "more than N hosts" row - **and putting back now keeps
  to that bound, which it did not**: a database refusing writes while
  invented host names arrived grew the map by its whole bound every
  second. The counts of lines by sender had the same slip and have the
  same fix. A match whose content the database refuses is left out alone,
  and named, where it would have failed every write after it.

  The log says `event alert write failed (...) - N matched alert(s) kept
  for the next try` at the first three tries and every fifteenth, and
  `recovered` when it is over. At a stop with the database away, the
  ingest and collector threads now reach their own exit whatever throws on
  the way; a thrown reload in either is logged as an error and read again
  by its timer.

- **A moment without the database no longer costs the samples being
  written.** The collector writes the fleet's samples once a second, and a
  write that failed lost its rows. Found on an installed box: the host's
  own package upgrade restarted PostgreSQL under the service, the database
  was away a fifth of a second, and the one write that met the refused
  connection lost ten rows - a poll each of two devices - where the write
  a second later would have taken them. A batch the database does not take
  is now kept and written by the next write that works: a refused or
  dropped connection, a shutdown, a missing partition, a full disk.

  **For four minutes, not for ever.** The hourly rollup closes an hour
  five minutes after it ends and does not open it again, so a row written
  later than that would be in the raw table and in no rollup. A kept row
  older than that margin less a minute (`ROLLUP_SETTLE_MINUTES`, five by
  default) is given up, the oldest first, and so is anything past 250,000
  rows; what is given up is counted and logged as an alarm. While the
  database is away the collector starts no poll - its look for due devices
  is a query - so what waits is what was in flight, and through a long
  outage the gap in a chart is the outage's own.

  **A row already there does not wedge the rest.** A write can commit and
  lose its answer, and its rows written again would be refused by the
  table's key - the whole batch, at every try. Such a row is left out
  alone, as a row refused on its content already was, and the rest is
  written.

  The log says the first three failed tries, then every fifteenth, and one
  line when it is over; a batch that is waiting is not an alarm, a row
  lost is. Stopping the service while the database is away now waits its
  drain deadline (15 s) for the database before it gives the rows up. On
  `/metrics`, `sample_write_failures_total` now counts failed tries rather
  than batches lost, and two new counters hold what is lost:
  `samples_shed_total` (given up while writes failed) and
  `samples_refused_total` (refused on content). System, Health words a
  short partition runway to match: the collector keeps a few minutes of
  samples and loses the rest.
- **"Unknown Processor Type" is no longer shown as a device's hardware.**
  A Windows guest's agent answers the processor's name with those words
  when it cannot name a virtual processor, and they were stored and shown
  where a model would be: on the hardware report and its CSV, in the
  Devices page's hardware column and on the device's own page. An agent
  that answers so is now recorded as naming no processor, and that answer
  clears what was stored - at each device's next daily identity read, so
  within a day of the upgrade. A read that gets no answer still keeps
  what was there.
- **A port that comes back to a higher speed no longer loses its
  utilization.** An interface whose measured traffic is more than 10% over
  the speed it advertises has that speed marked untrusted and its
  utilization suspended - right for an adapter whose speed is a number its
  host made up. But the poll that saw a port's speed change judged the
  traffic of that interval against the speed from the poll before, and
  marked the port after it had taken the new one: a link back at 10 Gbit/s
  from 1, already carrying 2 for most of that half minute, was left
  "untrusted" at 10 Gbit/s, with no utilization and no utilization alert,
  until its speed was set by hand or changed again. The poll that sees a
  speed change now marks nothing - its traffic ran under both speeds - and
  the next poll judges the new one. An interface marked this way in the
  past is not unmarked by the upgrade: a physical port shown with an
  untrusted speed is the sign, and setting its speed by hand restores its
  utilization (the mark itself lifts at its next change of speed).
- **The collector's log no longer says an interface is gone when a restart
  only renumbered it.** When a device restarts and hands its interfaces
  new numbers in a ring - each taking the number of the one before - every
  row was moved to its new number with its history, correctly, and the log
  first said of each that "its adapter is no longer there". A renumbered
  interface now has one line, saying where it went; only an interface whose
  number was taken and which was not found again is reported as set aside.
  The log's words only: no row, chart or alert was wrong.

- **A restart no longer leaves every device due at the same moment.** Each
  device is polled on a grid, one interval after it was last due, and a
  poll that started more than a quarter interval late began a new grid
  where it ran - so that lateness was never paid back as a burst. But
  whatever was late together took the same new grid: after a restart, a
  stall, or a fleet added in one import, the devices were polled in one
  burst and stayed due together for good. On the author's network 24 of 31
  devices were due in the same second of every thirty; on the 30,000-entity
  lab, a thousand of 1,550 within six seconds, every cycle, queueing for
  the poll slots. Each device now has its own place in its interval,
  decided by its id, and is next due at the first of its places at least
  half an interval after its last poll started. A poll on time is due
  exactly one interval later, as before; a late one is followed by one gap
  of between half an interval and one and a half, once, and then the fleet
  is spread evenly whatever happened to it. Rates are computed from the
  real time between polls, so no reading changes. The first poll after
  upgrading moves each device to its place. On that lab the busiest second
  now holds 51 devices of 1,473 where it held 213, and - with nothing else
  changed - a 52-port device's poll takes 42 ms where it took 84: its
  agents had been asked all at once.

- **Rebuilding the scratch test database gave one of the wrong shape.**
  `tools/make-test-db.sh`, run over a database it had built before, dropped
  only the oldest tables - and with them the foreign keys of every table
  added since, which stayed behind with the last run's rows. The scratch
  tests then failed in twenty-two places, none of them real. A rebuild now
  starts from an empty schema, and the script refuses a database name that
  is not nominated as disposable (`rscanvas_test`, a name beginning with
  it, or the one `DESTRUCTIVE_TEST_DB` names).
- **A version read for the first time is not recorded as a change.** A
  device's OS words can gain a version the day a release learns to read
  it, or the first time its tree answers. The change record took that for
  the device changing, and the change alert, where it is on, would have
  raised. Only a version that replaces a stored one counts now.

### Upgrading

- A disk's unit is read on every poll (Fixed, above). Nothing to do: a
  disk that was reading double or half reads right from the first poll,
  with no Rediscover. What was recorded before stays as it was recorded.
- The guard on alert rules refuses one more shape of pattern (Fixed,
  above). A rule saved before this release keeps running whatever its
  shape. Look once at System, Syslog and trap alert rules: a row marked
  SLOW ON A CRAFTED LINE is worth rewriting as its hint says.
- A rename now carries a syslog and trap rule scoped to the device
  (Fixed, above). **A device renamed before this release, while such a
  rule was scoped to it, left that rule naming the old device:** it hears
  nothing until its scope is set to the device again (System, Syslog and
  trap alert rules). Nothing else to do.
- A sample batch the database does not take is kept and written when it
  answers (Fixed, above). Nothing to do: no schema change and no new
  setting.
- The collector's commits no longer wait for the drive (Changed, above).
  Nothing to do and no schema change. One new optional setting,
  `COLLECTOR_SYNC_COMMIT` (0): set to 1, each of the collector's commits
  waits for its flush again, as before this release. Anything but 0 or 1
  stops the service at start, naming the setting. The collector's line in
  the log at start says which it is doing.
- The scheduler's tick is half a second by default (Changed, above).
  Nothing to do. `POLL_TICK_MS` (500) is not new, only its default: an
  install that sets it keeps what it set, and 1000 is the old behaviour.
  The collector's line in the log at start says the tick in force. While
  the database cannot be reached the collector logs a line for each look
  that fails, so about two a second where it was one.
- Adds one table and two columns (`sql/slice71.sql`, `sql/slice72.sql`);
  the installer applies them. One new optional setting,
  `LINK_EVENT_RETENTION_DAYS` (30): how long the record of link changes is
  kept. The first poll of each device after the upgrade writes once more
  than usual, to give the values it already holds their time. One more
  optional setting, `LINK_FLAP_WINDOW_MIN` (60): the window the
  link-flapping alert counts drops over.
- Adds two small tables for the counts of log lines (`sql/slice74.sql`);
  the installer applies them. Counting starts when the upgraded service
  does: a device's page shows its lines from then on, and a search that
  reaches back before that moment counts lines as it did. Two optional
  settings: `LOG_COUNT_FLUSH_MS` (10000), how often the received counts
  are written, and `LOG_COUNT_SENDERS_MAX` (20000), how many senders a
  minute are counted by name before the rest are counted together. One
  more, `LOG_RATE_WINDOW_MIN` (5): the minutes the log-rate alert's level
  is a count over. Nothing alerts on how much a device logs until a level
  is set.
- Adds one column to the alerts (`sql/slice75.sql`); the installer applies
  it. Nothing to do. It records why an alert's notifications were waived -
  a maintenance window, a notify policy or a group alert - from the
  upgrade on; alerts already on record keep none.
- Adds one column to the entities (`sql/slice76.sql`); the installer
  applies it, and it must be applied before the upgraded service starts -
  the poll's own write names it. The no-reading warning is on from the
  upgrade: a watched sensor that is already blank starts counting at its
  first poll afterwards, so one that has been blank for a month raises a
  warn an hour after the upgrade, once. Read it as the list of sensors that
  were not being watched while they looked watched; Rediscover on the
  device's page deals with most of them, and a sensor's card can leave
  that sensor out. One optional setting, `NO_READING_ALERT_MIN` (60).
- Adds two tables and one function for who is told (`sql/slice73.sql`);
  the installer applies them. Nothing to do: with no route, every alert
  goes where it went before, and an install with `ALERT_SMTP_TO` or
  `ALERT_NTFY_TOPIC` set keeps telling the same people. A relay with no
  `ALERT_SMTP_TO` was reported as half set; it is whole now once the page
  names an address, and System, Health says where to name one.
- Adds one table and three columns for what a port was
  (`sql/slice77.sql`); the installer applies them, and they must be applied
  before the upgraded service starts - the poll's own read names the new
  columns. Nothing to do: every port starts from the speed, description and
  name it has, and nothing is recorded until one changes. The speed alert
  is off until turned on.
- Two alert rules are quieter from the upgrade, with nothing to apply. A
  web or TCP check alerts down on its second failed run in a row, the
  second taken about half a minute after the first. A port's discards
  alert only where they are at least half a percent of its traffic that
  way; a port that should alert on any discard at its level, as before,
  takes a share of 0 in its gear, and `ifRules.discardShare: null` in
  `ALERT_RULES_JSON` is the old rule everywhere. A discards level already
  set on a port keeps its numbers and gains the share.
- Adds one table for the daily summary's setting and its record
  (`sql/slice79.sql`); the installer applies it. Nothing to do, and
  nothing is sent: the summary is off, with an empty list, until an
  administrator turns it on.
- Adds four columns for a device's serial number and what is typed for it
  (`sql/slice78.sql`), and lets the change record hold a serial; the
  installer applies them. Nothing to do. At its first poll after the
  upgrade every device's identity is read once more than usual, which is
  how its serial arrives the same day; a first value is not a change, so
  nothing is recorded and nothing alerts. One new right, the hardware
  report's CSV, held by operators and admins.

## 0.1.0-beta.1 - 2026-11-08

The first beta. Its features are alpha.13's; what it adds is a promise
about them. From here what changes is polish and fixes, not shape, and
the README now says what every beta keeps - upgrades in place, settled
names, backups that restore on the next release - and what RSCanvas has
run on and what it has not. Beside that: the wall rebuilt from the
operator's notes, so a board fills its screen and a changing number moves
nothing; the iperf test called a bandwidth test everywhere; and a form for
telling us how an install went. The candidate for this release ran a week
on the author's network with no restart, no store failure and nothing new
in its logs; the release itself differs from it only in its version
number, comments, test fixtures and documents. Built from the public tree on a fresh Linux clone,
and an alpha.13 install upgraded to it in one step.

### Added

- **What the beta promises, written down.** The README says what every
  beta keeps: upgrades in place from the release before, settled names
  for settings, installer flags and database roles, the HTTP API as the
  page's own rather than a public interface, no security finding above Low
  without a written acceptance, and a backup that restores on the next
  release. Beside them, what it has run on and what it has not.
- **A form for reporting an install.** The public repository's issues
  offer an install report - where it slowed you down, what read wrong,
  what gear it watched - every field optional, and the form says what not
  to paste. The README's "Try it" and the end of `docs/FIRST-HOUR.md` link
  to it.

### Changed

- **The wall, rebuilt from the operator's notes.** It sizes itself to the
  screen: the text as large as the board allows without scrolling, up to
  three times the old size, the tiles, their padding and icons growing with
  it - eleven servers on a 2560x1440 screen filled a quarter of it in
  12.5px type, and now fill it. The width a tile needs is measured from its
  own words, so a large size never cuts a value short. Names and values sit
  together in a compact block, and each tile is its own height, so a
  ping-only device is no longer drawn as tall as the six-reading server
  beside it. A device that is not up says "down 10d" (or "off 3h", "pending
  first contact") in one line instead of listing every field blank. The
  alert line names the worst alert and its reading - "CPU 97%", "link down
  +1" - and a reading whose alert is open wears its colour; a reading the
  board does not allow never reaches the wall, so neither does its value.
  A thin bar under each percentage is a setting, off unless chosen. The
  settings menu lists the values by name in groups ("busiest port's
  traffic", which the tile now calls "traffic" rather than "top") and runs
  in the order a screen is set up, the longer notes behind an (i). A wall
  address saved before keeps its settings; one that set no text size now
  fits its screen.
- **A wall's lengths are fixed, so changing numbers move nothing.** One
  long value had set the width of a whole board: a processor name 45
  characters long made every tile on its wall the width of the screen, one
  to a row. A value that is words - hardware, a port's or a disk's name, an
  address - now takes a line of its own under the readings and stops at 20
  characters, the rest on hover, and a processor's name drops its clock
  speed, "(R)", "CPU" and "with Radeon ..." ("AMD Ryzen 9 7950X"). Each
  number has a set width - traffic "000 Mb/s", a percentage "100%" - and
  the name and value columns are one width across the wall, so a rate going
  from 9.6 to 10.4 Mb/s no longer redraws the tiles, and an icon stays
  where it is. Traffic and bandwidth read in whole numbers (7 Mb/s,
  158 kb/s); only a rate between 1 and 10 Gb/s keeps a decimal.
- **The iperf test is a bandwidth test everywhere.** The Dashboard and the
  reports called it bandwidth; the add form, its alerts, its audit lines
  and the documents called it throughput. A new test is named "Bandwidth
  to <address>" unless you name it, and a test already named keeps its
  name; its alerts read "<name> bandwidth from the site" (or toward it),
  their rate in Mb/s like every other rate on the page.

### Upgrading

No schema change and no new settings: unpack the bundle and re-run the
installer, as for every alpha before it. A wall address saved before keeps its
settings; one that set no text size now fits its screen rather than using
the old fixed size. A bandwidth test keeps the name it was given, so one
named "Throughput to ..." under an earlier alpha reads that way until it
is renamed from its card.

## 0.1.0-alpha.13 - 2026-10-31

The release that clears the beta list. Everything the triage of
2026-10-30 marked to be fixed for the first beta is in it: a deadline on
one device's poll and caps on what a device may have; the search's "did
you mean" bounded; a filesystem replaced at its index no longer read under
the old name; a log rule limited to one device or group; a GPU's fan
gauge out of the utilization rule; a DNS outage drilled; a walkthrough of
the first hour; and a pass over every page at a phone's width and the
normal one. Walking a fresh install found an empty device list quoting the
wrong box and a hostname answering "internal error"; both are fixed, and a
new check keeps the first kind out. A Cisco's power supplies and fans are
watched in its own words. Built from the public tree on a fresh Linux
clone, and an alpha.12 install upgraded to it in one step.

### Added

- **A syslog or trap rule can be limited to one device or group.** A rule
  matched its words from any sender, so "uplink-LAG link down" or "ether1
  link down" meant every switch that logs them. A rule now hears every
  sender, one device, a location or an application - set when it is added,
  or changed later from the rule's row. A sender is known by the address it
  sends from, or by the host a relayed line names; a device that joins a
  location joins the rules scoped to it within 30 seconds. A scope that
  names no device is refused, so a typo cannot arm a rule that hears no
  one. Upgrading adds two columns to the rules (sql/slice70.sql); every
  existing rule keeps hearing every sender.
- **A Cisco's power supplies and fans.** Each supply and fan the switch's
  environment table lists becomes a card in its own words - Normal,
  Warning, Critical, Shutdown, Not present, Not functioning - and anything
  but normal raises the state alert, crit. Cisco serves states only, no fan
  speed or supply watts, so these are cards, not charts of readings. A part
  is watched only if it read normal when the device was added: the
  Catalyst 9300 this was built from reports its empty supply bay as shut
  down, which would otherwise page on the first scan; it is listed, one
  tick from being watched. A Cisco device added before gets them with
  Rediscover.
- **A deadline on one device's poll, and a cap on what a device may have.**
  Each walk had its own limit and each request its timeout, but nothing
  bounded their sum: on the lab, an agent that answered every request
  after 4 seconds, with 238 disks, held its poll slot for 92 seconds every
  poll and 124 on a restart. And nothing bounded what discovery made of an
  agent's tables: 5,000 interfaces became 5,000 rows, and an agent that
  served new ones poll after poll grew without end.
  - A poll, and a probe, now ends at 60 seconds (`POLL_DEADLINE_MS`). The
    interfaces are read first, then the optional reads - identity,
    inventory, the sensor re-pin, the sensor readings - so a deadline
    there cuts them short and the poll stands; the log names what was cut,
    about hourly while it lasts. A sensor pass cut short starts at a
    different place each poll, so every sensor is read every few polls.
    The same agent now polls in 60 seconds, its interfaces and about 105 of
    its 238 sensors each time, and every one of them read within five
    minutes.
  - A device may have 2,000 interfaces and 500 sensors
    (`MAX_INTERFACES_PER_DEVICE`, `MAX_SENSORS_PER_DEVICE`). Discovery keeps
    the ones it would watch first and says what it left out, on the add
    screen and in Rediscover's report; Rediscover and the poll add nothing
    past them, and the poll says so about hourly.
- **The first hour, written down.** `docs/FIRST-HOUR.md` takes a new
  install from signing in to devices watched, alerts reaching someone, a
  wall on a screen and a daily backup, step by step, with where each thing
  is on the page. It was walked on a fresh install, which is where the
  fixes below marked "found on a fresh install" came from.
- **System, Health always says who is told.** The notification channels
  appeared there only once one had sent something, so on a new install,
  where none is set, alerts were raised on the page and reached nobody
  with no word of it but a line in the journal at startup. The section now
  always shows: "none set", with the variables each channel needs; each
  channel that is set, and "nothing sent yet" until it has; and one with
  some of its lines missing as half set.

### Changed

- **A fan's speed in percent is not judged as a load.** A GPU's fan comes
  from `nvidia-smi` as a percentage, so it is published as
  `extend util-fan-GPU`, and the utilization rule raised alerts whenever the
  fan spun up under work - doing its job. A utilization gauge whose name
  says fan now takes no part in the rule; a device-wide or fleet-wide
  utilization row does not sweep it back in, and only a row of its own on
  its card opts it in. The sensor card, the alert detail and the scan
  answer from one rule.
- **A device's response time is its identification and interface walks.**
  The identity, inventory and sensor re-pin reads now come after the
  interfaces rather than before them (the poll's deadline, above), so a
  restart or the daily inventory no longer shows as a spike in the
  device's response time.
- **One line an interface** on a device's page. The interface table let
  its cells wrap, so rows ran two and three lines tall - every row of the
  demo's switches and servers at the normal page width, and more on a
  Windows host, whose interfaces carry names like "Microsoft IP-HTTPS
  Platform Interface". No cell wraps now: a name is cut past 24
  characters and a description past 36, each whole on hover, with a
  name's rule badge kept in view; an untracked row says "not watched",
  the explanation on hover; the "hide untracked" tick takes two lines in
  the heading so the rows fit without scrolling sideways.
- **A consistency pass over every page**, at the normal width and a
  phone's, on a fresh install and on the demo network:
  - one unit for a rate, Mb/s and Gb/s - the traffic charts' axis and the
    service checks said Mbps beside the Top 10's Mb/s; a wall card's rate
    is a whole number from 10 up, so "13.6 M..." no longer loses its unit
    to the card's edge;
  - a device's address in the device list carries its port when it is not
    161, as its page does - two agents on one address read as one address
    twice;
  - a label stays beside its box when a form wraps: on a phone "again" ended
    one line and its password box began the next, and the same for others;
  - the threshold defaults on System read in words and units ("response
    time: warn 2000 ms / crit 5000 ms") rather than rule codes;
  - smaller things: a sub-heading's counts in plain case, not capitals; "vs
    before" for every comparison column; a certificate's days as "84d", like
    every other age; a loss as "0.20%", like every other share; the
    Services report's periods in the same order as the other reports';
    partition sizes as the growth lines above them write sizes, and "-"
    for a partition not yet counted; the audit list's times on one line.

### Fixed

- **An empty device list said `nothing matches "[object HTMLInputElement]"`**
  (found on a fresh install). The message quoted the filter by a name the
  code had dropped in a September rewrite, and a browser makes every
  element with an id a global of that name - so it quoted the Logs tab's
  search box instead. Every filter that matched nothing said the same. A
  new install's list now says how to add the first device, and a filter
  that matches nothing quotes what was typed. A new check in the test suite
  refuses any name the page's scripts use and never declare.
- **A hostname, or an address with a port on it, in the add form answered
  "internal error"** (found on a fresh install). A device is kept by its
  address and nothing looks names up, but the form asked for "IP or
  hostname"; the name reached the database as an address and failed there.
  The probe now refuses it with the reason - "is not an IP address", or for
  `10.0.0.5:1161` to give the port in the port box - and the form asks for
  an IP address. A pasted inventory with both a hostname and an address
  column now reads the address column.
- **Addresses read as `10.0.0.5/32`** in the audit list, the log search's
  rows and the log export; they read as plain addresses, as everywhere
  else.
- **A filesystem replaced at its index stops reading under the old name.**
  Filesystems were followed by name when an agent renumbered them, but one
  gone with another now mounted at its index had no name to follow: its
  row went on reading the newcomer under the old name, and held the index,
  so Rediscover could not add the newcomer either. Now, at the daily
  inventory or a restart, such a row is parked - no longer watched, its
  history kept, its last reading cleared - and Rediscover adds the
  filesystem that is there now. A disk renamed in place reads the same
  way and starts a new row (KNOWN-ISSUES).
- **A search that finds nothing no longer holds a database connection
  looking for what you meant.** An exact `host:` or `app:` that matched
  nothing ran a "did you mean" over the whole window searched - for a month
  that meant scanning every retained day, and `app` has no index at all -
  so one viewer could hold an interactive connection for its whole
  two-second limit, every search (the 2026-09-30 review). The hint now
  looks only as far back as the search index reaches, under a half-second
  limit of its own past which there is simply no hint; when that is less
  than the window, it says from when it looked.
- **A sensor's alert carries its whole name.** An alert's name was cut at
  the first space before a digit, dash or dot - a rule ported from a parent
  whose sensor names had their reading on the end - so numbered sensors on
  one device alerted under one name: a MikroTik switch's "Fan 1" and "Fan 2" as
  "Fan", NVMe "Sensor 1" and "Sensor 2" as "Sensor", and a Catalyst's
  "Switch 1 - Power Supply B" and three fans all as "Switch". None of
  production's numbered sensors had alerted yet; the Cisco supply and fan
  drill on the lab box found it.
- **The Dashboard's boards stay beside the checks' counts.** Each board's
  line spelled out every group it holds and never wrapped, so a board of
  many - the demo's of nine applications - widened the list past the room
  beside the Service health counts, and at the normal page width the whole
  list dropped below them. A board of more than three groups now names two
  and counts the rest, the whole list on hover; a line still too long is
  cut at its edge; and a board of one group named for it no longer says
  its name twice.

### Upgrading

One schema change, additive and applied by the installer as usual:
`sql/slice70.sql`, a scope on syslog and trap rules. Every existing rule
keeps hearing every sender.

Three new settings, whose defaults need no change: `POLL_DEADLINE_MS`
(60 seconds), `MAX_INTERFACES_PER_DEVICE` (2,000) and
`MAX_SENSORS_PER_DEVICE` (500). A device already past a cap keeps what
it has; nothing past it is added.

A GPU fan published in percent (`extend util-fan-*`) is no longer judged
as a load: a utilization row for its device or for everything no longer
reaches it, and a row on its own card brings it back. A filesystem
replaced at its index is set aside at the device's next daily check or
restart, and Rediscover then adds the one there now. The add form takes
an IP address, as the database always required; a name is refused with
the reason rather than an internal error.

## 0.1.0-alpha.12 - 2026-10-25

A release shaped by using the demo and by the author's own internet line.
An internet ping target is now judged by how much it loses - five pings a
sweep, down only when all five are lost, degraded at 10% - so a busy link
no longer reads down and up dozens of times a day. The operator's notes
from the live demo became a release of polish: one-line explanations with
the rest behind an (i), the device page's responsiveness as a table, the
Modify panel grouped, logs one line a message, a degraded column on Device
health, the wall boards on the Dashboard, a board's fields allowed apart
from shown by default, GPU load on a wall, and pages that fit a phone. A
machine resized to more processors renames its CPU, Rediscover follows a
renumbered sensor, and nodemailer is at 10.2.1. Built from the public tree
on a fresh Linux clone, and an alpha.11 install upgraded to it in one step.

### Changed

- **An internet ping target is judged by how much it loses.** A target
  across the internet - a device with a public address, or one marked so
  on its page - got one ping a sweep and read down on any loss, so a busy
  link flapped: a model downloading at 600 Mbit/s cost production's two
  outside targets about one ping in six, and each read down and up dozens
  of times and sent twelve emails. It now gets five pings a sweep, a
  second apart. It is down only when all five are lost, so a real outage
  is seen as fast as before, and degraded when the last minute's pings
  lose 10% or more, shown as "degraded 15% loss" on the roster and with
  its loss on its page, its chart and its timeline. Loss is what it lost
  while it answered - an outage is down time, so a target back from one
  reads up, not degraded. Every other device keeps one ping a sweep.
- **Explanations are one line, the rest behind an (i).** The page carried
  32 written explanations beside its controls, ten of them over 200
  characters, read every time they were passed. Each control now says
  what it does in one short line, and a small (i) beside it opens the
  rest - on hover, on keyboard focus or a tap, closed by Esc - so the
  details were moved, not dropped.
- **The device page's responsiveness is a table**: ping, SNMP and poll
  lag, each with what it reads now and over its recent window, where it
  was one sentence of five facts. Availability sits on the ping row; a
  click still opens the latency chart.
- **The Modify panel is grouped, and closes when another device opens.**
  Its rows sit under four headings - the device, grouping, monitoring,
  alerts - with one line saying that ticks save as they change. It used
  to stay open from device to device under a "Done" button, though every
  tick had already saved; the button now says "Close".
- **Logs are one line a message.** Host and app are cut at a width and the
  message at the window's edge, each whole on hover; a click opens a
  message to its full text and another folds it.

### Added

- **A ping-loss alert for outside targets**, off by default: a warn when
  one loses 10% or more of its pings over five minutes, on per device or
  for every outside target from the device page.
- **Degraded on Device health**: a column between up and down for devices
  that answer but have an alert raised against them, or a slow or lossy
  ping. Up now counts the clean ones, and the columns still add up.
- **The boards on the Dashboard**: each wall board's name beside the
  service checks' counts, opening its display in a new tab - they were a
  fold away on System.
- **What a wall shows by default, apart from what it may show.** A
  board's grid fields were both what its displays may reveal and what
  every display showed, and a display could only hide, so a field a viewer
  might want had to be on for everyone. The grid editor now has a second
  row, "shown by default", under "allowed on its displays": a display
  starts with the default set, and its own settings list every allowed
  field to turn on or off (kept in that screen's address, as before).
  Allowed is still the whole of what a display is sent. Existing boards
  show what they showed.
- **GPU load on a wall**: a "GPU load (each card)" grid field, every
  card's load on one line, busiest first - "87%" for one, "87 / 12%" for
  two, up to four and "+N" past that - from the agent's GPU gauges
  ("Util: GPU0", "Util: GPU1"; a GPU fan's speed is not load). Read with
  each poll, like CPU.

### Fixed

- **A resized machine's CPU takes its new count.** The CPU card and its
  alerts kept the count the device was added with - "CPU (4 cores)" on a
  VM given 10 - while the readings had already moved to all ten: nothing
  ever rewrote the name, and Rediscover could not. The name now follows
  the count when it changes, at a restart, at the daily check or on
  Rediscover, with the sensor's history, code and settings kept. A
  device's cores and memory are also read again at a restart, rather than
  up to a day after a resize.
- **Rediscover follows a sensor the agent renumbered** - a disk that
  moved index at a reboot - where it used to add the disk again as a new
  row. It runs the same re-pin the daily check runs, first, and names
  what it followed.
- **No more "alerts:notify: still running" lines that meant nothing.** The
  notify pass's own timer and the alert scan's ran in step, so the scan's
  prompt kick often found the timer's pass a fraction of a second old and
  logged a skip - 114 on production in a day, every one "began 0.0 s ago".
  Nothing was lost (the running pass delivered), but the line is meant to
  name a pass that is stuck. The timer now runs half a scan apart, and a
  skip means a slow pass again.
- **The page fits a phone.** The top bar laid out 621 px wide on a 375 px
  screen and dragged every page sideways with it. Below 640 px it now
  shows the mark without its name, keeps its labels for screen readers
  only and leaves out Width (the normal page is already wider than a
  phone), and fits one row down to 320 px. Wider screens are unchanged.
- **nodemailer 10.2.1**, from 10.0.12, for three moderate advisories in
  how it parses an address list (GHSA-8c8m-p3m8-cjg8, GHSA-m943-m63m-w62w,
  GHSA-85x2-q946-cp5h: a nested comment, a ";" or a ">" in the wrong place
  could turn display text into a recipient). RSCanvas only mails the
  addresses an admin sets, so it was not exposed to a stranger's text.
  Email was smoke-sent through the notifier's own settings before release.

### Upgrading

Two schema changes, both additive and applied by the installer as usual:
`sql/slice68.sql` (columns on devices, the reachability events and the
ping history) and `sql/slice69.sql` (a board's shown-by-default fields,
empty meaning every allowed field, and each device's GPU loads). A device
with a public address becomes an outside target at its first sweep; mark
one `no` on its page to keep it on one ping. GPU loads appear from each
device's first poll after the upgrade.

A CPU named for the count a device had when it was added - "CPU (4 cores)"
on a machine since given more - takes its count at the device's next
restart, its daily check, or a press of Rediscover. Every board shows
what it showed: a board's new GPU field appears only once the board
allows it, from its grid settings.

## 0.1.0-alpha.11 - 2026-10-23

A short release, most of it from the operator's own network and the demo
built in the week before it. A disk that trades its index with another at
a reboot keeps its own readings; an hourly test's chart draws at every
range; and better words for a device are no longer recorded as a change
to it, which let IOS-XE be named as IOS-XE. The Devices list keeps a
device to one line, a chart shows its worst wherever its points blend
readings, and a board can be divided by the axis it is not picked by - a
server team's applications, by where the servers are. There is a live
demo now, linked from the README. Built from the public tree on a fresh
Linux clone, and an alpha.10 install upgraded to it in one step.

### Added

- **A board can be divided by the other axis.** A board's sections always
  followed the groups that pick its devices, so a team board of
  applications could only be divided by application. The grid settings
  now have "divide by": the board's own groups (in their declared order,
  as before), or location or application, sections sorted by name. A
  server team's board - its applications - can show its servers by where
  they are. A hand-drawn board can be divided too. Every existing board
  keeps its sections.

### Fixed

- **Better words for a device are no longer a change to it.** The OS and
  hardware are RSCanvas's words for what a device's agent reports, and
  alpha.10 recorded a change whenever the words moved - so any release
  that improved a rule would have shown every affected device as changed,
  and raised an alert where change alerts are on. A change is now recorded
  only when the agent's own report moved: its description or object ID,
  and for the OS the version its tree reports. New words for the same
  report are stored without a record.
- **IOS-XE is named as IOS-XE.** An ISR4000 or ASR1000 reports its IOSD
  image and a Catalyst 3850 on 16.x only its image name, so they read as
  "IOS 17.9.4a". The IOSD image, and any version from 16 on, is now
  IOS-XE; classic IOS ended at 15. Found on the demo's ISR4331. Upgrading
  rewords them without recording a change.
- **A test that runs hourly draws its line at every range.** A chart breaks
  its line where readings are more than 2.5 buckets apart, so that an
  outage shows as a gap; a short range's buckets are a minute to a quarter
  of an hour, so an hourly bandwidth test (or a five-minute voice test at
  6 hours) was all gap and drew nothing below 7 days. The chart now judges
  a gap by the slower of its bucket and how often the entity is meant to
  have a reading - a check's interval, a device's poll interval - so a
  missed run still breaks the line. A reading alone between two gaps is
  drawn as a dot rather than not at all.
- **Disks that trade places at a reboot keep their own readings.** A Linux
  agent numbers filesystems in mount order, so a reboot can hand one disk's
  index to another - a production GPU server's models disk and its EFI
  partition traded indexes at a kernel update, and from then each row read
  the other's numbers: the models disk filling up was warned about as
  "/boot/efi". The daily re-pin matched by index first, and could not move
  two rows onto each other's index at all. Now a filesystem follows its
  name, rows that trade or rotate indexes move together in one transaction,
  and the re-pin also runs on the poll that sees a restart, before that
  poll's readings, so not one reading is crossed.
- **Each site test says when it last ran.** The Dashboard's Sites row had one
  "last run" at its end, under the bandwidth columns, which was the newer of
  the two tests - nearly always the five-minute voice test's. Voice and
  bandwidth now each have their own, beside their own numbers.
- **A bundle leaves out what git ignores.** `tools/make-bundle.sh` packed
  whole directories, so a file git ignores - a local, uncommitted settings
  file in `tools/`, say - went into the tarball with everything else. It
  now leaves out exactly what git ignores, says how many, and reads the
  archive back to refuse one that still has any.

### Changed

- **One line a device.** The Devices list keeps every row on one line: a
  long name or a reach pill no longer wraps a row to two or three lines. A
  name is cut only past 32 characters (whole on hover), the reach pill
  says "down 7h" (the time is on hover), and a list wider than the window
  scrolls sideways in its frame.
- **A chart's worst line at every range that hides peaks.** The 30-day view
  drew each hour's worst beside its average; 24 hours to 7 days averaged up
  to 68 polls a point and showed none. Now any point that blends more than
  two readings carries its worst - 24 hours and up for a device polled every
  30 seconds - and 6 hours, a reading or two a point, stays as it was.
- **RSCanvas's own restarts are not on a device's timeline.** Stopping and
  starting RSCanvas once wrote a ping change to and from "unknown" for every
  device, and they showed on every chart as "ping unknown to up". They are
  left out; a device's first ping reads "first ping: up".
- **The README's pictures show the demo network** - a small company of 38
  devices polled by a real RSCanvas for two weeks - in place of the dressed
  30,000-entity load-test fleet, and the README links the live demo.

### Upgrading

One schema change (`sql/slice67.sql`, additive: one column on boards),
applied by the installer as usual; every board keeps its sections.

A device that read "IOS" while running IOS-XE is reworded on its next poll,
and nothing is recorded as a change. Filesystems that traded indexes at an
earlier reboot are put back on their own rows at the next daily inventory;
readings already stored crossed stay as they were.

## 0.1.0-alpha.10 - 2026-10-21

A short release, most of it asked for by the operator's own network in the
week after alpha.9. A device says what it is - its OS and model in words,
under its name and in the roster - and a change to either is recorded on
its timeline, with an alert to turn on where an upgrade is news. A stopped
fan raises an alert. A port the device no longer has can be removed with
its history. Retention says how fast the database grows and where it
levels off, and a background job that overruns says what it is waiting on.
Built from the public tree on a fresh Linux clone, and an alpha.9 install
upgraded to it in one step.

### Added

- **A stopped fan raises an alert.** A tracked fan that reads 0 raises a
  warn after two scans in a row, about a minute, and clears when it turns
  again. Nothing has to be set first: on by default for every fan. Before
  this, a fan's levels alarmed only on a HIGH reading, so a dead fan raised
  nothing. A graphics card's fan, which stops on purpose while the card is
  idle, is left out by its name. A fan card's settings, behind its cog,
  say whether that fan is watched and why, with a button to include or
  exclude it - for any other fan built to stop.
- **What a device is, in words.** The OS column and a new line under a
  device's name now say "RouterOS 7.24.5 (stable)", "Linux 6.8.0-142-generic",
  "Windows Server 2022 (build 20348)", "pfSense 2.9.0", "TrueNAS 13.0-U6.8",
  "IOS-XE 17.3.8a" rather than the agent's raw description, which is a hover
  away; an agent no rule knows keeps its own words. Hardware is the device's
  model where the vendor's own tree names it - a MikroTik's board, an APC's
  model, a UniFi's, else ENTITY-MIB - and the processor where it does not.
  A MikroTik also shows its boot firmware (RouterBOOT), and says so when it
  is behind the one its RouterOS offers. Read with the daily inventory, after
  a restart, and whenever the description changes, so an upgrade shows on the
  poll that sees it. Ported from SNMPCanvas, which read these only at
  discovery.
- **Changes to what a device is are recorded.** When its OS, hardware model
  or boot firmware moves from one value to another, the device's timeline
  says so, old and new - "OS changed: RouterOS 7.20.6 -> RouterOS 7.24.5
  (stable)". A first value is not a change, so nothing is recorded the day
  this arrives.
- **Change alerts, off until you want them.** On the device page, turn them
  on for that device or for every device: a change then raises a warn that
  stays 30 minutes and clears without an email, naming what changed. Never
  for a change inside a maintenance window, or on a transient device. Off by
  default because a Linux kernel changes with most updates. A Windows box's
  monthly updates do not show: its agent reports the build, not the update.

- **Remove a stale interface.** An interface the device no longer reports -
  a LAG deleted on the switch, a card pulled - stays in its list as stale;
  an admin can now remove it from the device page, with its history and
  its own alert settings. A port the device still reports cannot be removed.
  (The automatic cleanup only takes the leftover duplicates of an interface
  renumbering, never a port that is really gone.)

- **How fast the database grows, and where it levels off.** System >
  Retention now opens with a line per part - raw samples, syslog and traps,
  ping detail, the hourly history kept for good, and the rest - giving its
  size, its rate a day, how long it is kept, how full its window is and
  where it levels off, then the whole: "1.86 GB now; levels off near 2.1 GB
  as the windows fill, then grows about 0.47 GB a year". Rates come from
  the last seven complete days, with the free-text index on the newest
  syslog days counted once, so neither a light first week nor that index
  reads as the rate. PING_HISTORY_DAYS joins the settings listed there.

- **A background job that overruns says what it is waiting on.** When a
  job's next turn finds the last run still going, the log line that counts
  the skip now also says how long that run has been going and the step it
  is on. For alert notifications that means which queue it is reading, or
  which alert it is sending and by which channel. It says whether the run
  is waiting for a database connection, connecting, or in a query, and who
  else holds that connection pool. Before, the line could only be counted.

### Upgrading

One schema change (`sql/slice66.sql`, additive: nine columns and one
table), applied by the installer as usual. Each device reads its identity
on its first poll after the upgrade, so the words and models fill in within
a poll interval; nothing is recorded as a change.

The stopped-fan alert is on by default: after the upgrade, a tracked fan
that reads 0 raises a warn within about a minute. A graphics card's fan is
left out by its name; exclude any other fan built to stop on its card.

## 0.1.0-alpha.9 - 2026-10-17

The week the data started answering more of the questions an operator
asks. RSCanvas notices restarts - from the uptime against the time between
polls, so even one quicker than a poll is caught - and an alert can be
acknowledged with a note. A device's page carries its timeline and its
address, and is a click from its logs; there is an availability report by
ping, notes on a device, and the reports have a tab of their own.
Temperatures that follow the room are judged against their own last week,
alone and as a room, on by default - the rules chosen by replaying a
production network's own history before any of it was built. Maintenance
windows can repeat. Built from the public tree on a fresh Linux clone, and
an alpha.8 install upgraded to it in one step.

### Upgrading

Six schema changes (`sql/slice60.sql` to `sql/slice65.sql`, all
additive: five tables, three functions and seven columns), applied by the
installer as usual. After the upgrade:
- History left by devices deleted before it is found and removed by
  itself in the hours after - one month of rollup an hour, starting once
  the rollup is two hours past the upgrade.
- Restart alerts arrive switched off; the restarts themselves are recorded
  from the first poll.
- The availability report's history is built from the month of pings
  already on disk, four days of them every five minutes, so the report
  covers that month within the first hour.
- Change from normal is on from the start. Each temperature's last week is
  read from the hourly history already kept, a quarter of a minute after
  the service starts and hourly after, so a sensor with three days of
  history is judged at once.

### Added

- **Maintenance windows that repeat.** A nightly backup or a daily reboot
  no longer needs a window made every day: on the device page or on
  System, choose every day, weekdays, weekends or one weekday, a local time
  and a length - "every day at 03:00 for 10 min". While an occurrence is
  open it does what any window does: alerts still raise and show "in
  maintenance", nobody is paged, and anything still active when it closes
  is delivered. Each schedule keeps the time zone it was made in, so 03:00
  stays 03:00 across daylight saving. An occurrence may last up to 12 hours,
  and a repeating window names a device, location or application, never
  everything.
- **Restarts are noticed.** Each poll compares the device's uptime with the
  last one plus the time between, so a restart is seen even when it was
  quicker than a poll and never missed a ping, and even when the device was
  away for an hour and came back with more uptime than before. The device
  page lists its restarts - when it came back and how long it had been up -
  and marks one inside a maintenance window. The uptime is the SNMP
  agent's, so the page and the email say "the device or its SNMP agent".
  Uptime's own wrap after 497 days is not mistaken for a restart.
- **Restart alerts, off until you want them.** On the device page, turn
  them on for that device or for every device. A restart then raises a
  warn that stays on the Alerts page and walls for 30 minutes and clears
  without an email. Never for a restart inside a maintenance window, and
  never for a transient device.
- **Acknowledging an alert.** On the alert's page, an operator or admin can
  say "I am on this", with a note - a ticket number, who has it. The alert
  stays open and visible and clears on its own; what stops is its
  reminder emails (renotify). The Alerts list and the device page mark it
  "acked", with who and the note on hover. It can be taken back, every
  change is in the audit log, and the next incident under the same alert
  starts unacknowledged. An escalation from warn to crit is still emailed.
- **A device's timeline.** The device page lists what happened to it,
  newest first, over the last day, week or month:
  - its alerts raised, escalated, acknowledged and cleared;
  - ping lost and back;
  - restarts;
  - the maintenance windows and repeating occurrences that covered it;
  - for an admin, the changes people made to it - thresholds, mutes,
    renames.

  Alert rows open the alert. The device's charts carry the same moments:
  restarts and ping changes as dotted lines, the charted item's own alerts
  and the device's as dashed ones, maintenance as a shaded band, each named
  on hover.
- **Logs in one click.** An alert's page links to the logs its device sent
  in the ten minutes before it was raised, and around its clear. Every
  timeline row has a link to the logs around it, and the device page opens
  its last hour. The search is by the device's address, set as a filter
  you can see and change on the Logs page.
- **An availability report.** On the Reports tab, for this month, last month,
  the last 7 or 30 days, or any dates: every device, or pooled by location
  or application, worst first, on the page or as CSV. By ping alone:
  - availability is the share of the once-a-minute pings answered, with
    pings inside a maintenance window left out;
  - measured says how much of the period RSCanvas was looking;
  - outages come from the ten-second sweep - down a minute or more is an
    outage, less is a blip, and time down inside maintenance is counted
    apart.

  The pings are kept by the hour from now on, so a month stays reportable
  after the minute-by-minute pings expire. Transient devices are left out
  and named, since off is their state.
- **Notes on a device.** Free text on the device page - owner, who to call,
  asset tag, warranty, where it sits - edited under Modify by operators and
  admins, shown to everyone, kept as written. The device list's filter box
  finds a device by its notes, so an asset tag or an owner's name turns it
  up. Notes never appear on a wall.
- **A Reports tab.** The interface traffic, services and availability
  reports moved off the bottom of the Dashboard to a tab of their own,
  left of System; the Dashboard is what is wrong now and what the fleet
  did, and ends there.
- **Quieter sensor cards.** A card's rule line ("alerts MUTED", its own
  warn and crit) and a temperature's change-from-normal line now fold
  behind its cog and open with the threshold form. A cog with something
  set for that sensor or its device is marked, and its tooltip says what;
  a rule for every sensor of the kind does not mark it. Roles that cannot
  change rules have no cog and still see both lines.
- **The device page, tidier.** The address RSCanvas polls and pings now
  follows the device's name (with its port when that is not 161), instead
  of only inside Modify. "Logs from this device" moved up beside Modify.
  The timeline's heading says what it counts - "8 events in the last 24
  hours" - above its range. And "hide untracked" boxes for the interface
  table (in its header, above the track buttons) and the sensor cards
  (above Services), shown when there is something to hide and remembered
  per browser.
- **Change from normal, for temperatures - on by default.** A temperature
  that follows the room is judged against its own last week, not a fixed
  number, so the failures every threshold misses are seen:
  - **one sensor** more than three times its usual spread, and at least
    8 C, above its week's median for 20 minutes raises a warn - a network
    card whose fan died, 20 C hotter and still under any limit anyone
    would set for it;
  - **a room**: three devices in one location (both, in a location of two)
    each more than 3 C above their week for 10 minutes raise one warn for
    the location - a closet whose AC failed while every switch in it
    stayed inside its own limits. The devices' own alerts are held under
    it, as a group alert holds its members, and a maintenance window or
    policy on the location covers it.

  Which temperatures follow the room is read from their names: a
  motherboard sensor, a network card, a spinning disk, a memory module, a
  switch's chip, an inlet or ambient sensor, a UPS's probes. CPUs, GPUs,
  NVMe drives and the chipset follow the work instead and take no part.
  Each temperature's card says which it is, its week and where it stands
  now, with a button to include or exclude it; the device page turns it
  off for that device or for every device. A sensor is judged once it has
  three days of history, and only upward. Replayed over a production
  network's two weeks, it raised nothing false in eight days and would
  have seen a dead fan in 14 minutes and a failed AC in 14 to 38.

### Fixed

- **A deleted device's hourly history goes with it.** The hourly rollup
  has no link to the devices it describes, and unlike raw samples it is
  never aged out - so a deleted device, a removed service check, or a
  pruned interface duplicate left its hourly rows forever, unreadable and
  uncounted. Four switches deleted and re-added on the demo network left
  2,712. Every delete now queues those rows, and the background jobs
  remove them once the rollup has passed the hour of the delete - within
  a few hours. Raw samples still age out on the retention horizon as
  before.
- **The delete confirmation says what happens to each kind of history.** It
  said a deleted device's history "ages out on the retention horizon",
  which was true of raw samples and false of the hourly rollup. It now
  names both.
- **A deleted device leaves the Dashboard at once.** The Dashboard's lists
  are kept for the rollup hour, so a deleted device stayed in them for up
  to an hour under a name that no longer opened anything. A delete now
  clears them, and the next visit computes them again.
- **An alert's email is sent once.** When several alerts changed in the
  same moment, a raise or a clear could be emailed twice, half a minute
  apart: the prompt "send it now" path and the catch-up of anything still
  owed both delivered it. Seen on a production network when a host and its
  four VMs restarted twice in an evening - nine clears sent twice - and
  now and then for weeks before. The prompt path now skips anything
  already sent.
- **No false traffic spike after a restart.** A device without 64-bit
  counters (Windows Server's own agent among them) restarts with its
  counters at zero, and the poll after read that as one full lap of the
  counter - a spike of traffic that never happened, under the interface's
  speed limit often enough to be charted. A poll that finds a restart now
  leaves that interval's rates blank, on every interface, and the next poll
  is measured as usual.

## 0.1.0-alpha.8 - 2026-10-08

A small alpha the same day as the seventh. Virtual machines keep their VM
icon, and Cisco IOS-XE routers draw as routers rather than servers - both
found by running a simulated company network for the coming demo, whose
cloud VMs and branch routers came out as servers. The installer now names
the commit it installed. Built from the public tree on a fresh Linux clone,
and an alpha.7 install upgraded to it in one step.

### Upgrading

Unpack the bundle over the install and re-run the installer, as `INSTALL.md`
section 4 describes. There is no schema change. Icons correct themselves on
each device's next poll.

### Fixed

- **A virtual machine keeps its VM icon.** The icon is guessed again on
  every poll, but only the daily inventory poll reads the CPU model that
  tells a VM from a server - so every other poll guessed with none, and
  drew the VM as a server again until the next inventory. The guess now
  falls back to the stored CPU model.
- **A Cisco ISR draws as a router.** IOS-XE routers name an image rather
  than a role - an ISR 4331 reports "ISR Software
  (X86_64_LINUX_IOSD-UNIVERSALK9-M)" - and the LINUX in it made the device
  a server. Any `_IOSD` image (ISR, ASR, CSR, Catalyst 8000 Edge) is now a
  router; a Catalyst 9000 says "Switch Software" and stays a switch.
- **The installer names the commit it installed.** Its code line showed the
  manifest's first 60 bytes, which ended just before the commit's value
  ("commit:      )"); it now prints the bundle and commit lines whole.

## 0.1.0-alpha.7 - 2026-10-08

The seventh alpha, and the first with service checks. A device can carry
checks of what it serves - a web page or endpoint, a TCP port, and against
an iperf3 responder at a site, a voice test and a throughput test - each
alerting on its own and charted like a sensor; when everything outside fails
at once, one alert says so instead of one per check. The Dashboard shows
service health site by site, a services report gives each check's average,
worst and standard deviation over any period, and the wall can show a
device's MOS, bandwidth and checks. A DNS outage no longer reads as devices
going down, a poll that fails on RSCanvas's own database no longer counts
against the device, and a restart no longer records every device going
unknown. The release was built from the public tree on a fresh Linux clone,
and an alpha.6 install upgraded to it in one step with nothing lost.

### Upgrading

Unpack the bundle over the install and re-run the installer, as `INSTALL.md`
section 4 describes. Take a backup first with `rscanvas-backup.sh`, and
reload open browser tabs afterwards.

- **Three schema changes**, applied by the installer. Entities gain a
  `source` column, `snmp` for every existing row - every query that means
  "an SNMP sensor" now says so, and a checker in `npm test` refuses one that
  does not - and `lv_peer` and `outside` columns with a small index for
  service checks; a group alert rule may now be the outside-services one.
  Nothing existing behaves differently.
- **The installer adds the iperf3 client**, for voice tests, with the
  package's start-as-a-daemon question answered no - this box is the
  client. It is optional: a box that cannot fetch it warns and carries on,
  and `--check` warns if anything listens on 5201.
- **The hourly rollup keeps more for service checks**: each hour's lowest
  and highest reading and the sum of squares (so a standard deviation) of
  every value a check records, its runs that came back ok, and a voice
  test's runs under MOS 3.6 and 3.1. Written for checks only - NULL for
  every other entity, which costs nothing - by a second, small statement
  in the rollup; measured on the 30,000-entity lab, an hour's rollup took
  the same 4.3 to 4.8 s before and after. After the upgrade the rollup job
  back-fills the checks' hours still in raw samples, once, a week a step,
  and says so in its job line. This is the ground for the services report.
- **The service connects to PostgreSQL at 127.0.0.1** when its database
  URL says localhost, as the installer writes it - so a new connection
  never waits on a name lookup (Fixed, below). Every distribution's
  `pg_hba.conf` admits 127.0.0.1 where it admits localhost; a box whose
  own rules admit only `::1` would refuse the service at start, by name.

### New

- **Service checks.** A device's page has a Services section where an admin
  adds checks that RSCanvas runs itself, from the box it is installed on:
  - **a web page or endpoint** (http or https): the status code against
    the codes you expect (200-299 unless you say otherwise), the response,
    connect and name-lookup times, and the certificate's days left;
  - **a TCP port**: open, refused or silent, with the connect time.

  An https check verifies the certificate against Node's roots plus the
  operating system's, so an internal CA installed with
  `update-ca-certificates` is trusted; unticking verification is for a
  self-signed internal site, and the expiry is still recorded. A check can
  also look at the answer: that the body contains a word, that it does not,
  or that one JSON field (`status`, `checks.db.state`) equals a value or is
  one of several. A check by name resolves every run, or is pinned to its
  device's address while still sending the name, for a site whose address
  never moves. Redirects on the same host are followed; one to another host
  is reported, not followed - expect that status, or check that host.
  Microsoft's sign-in page, for one, redirects to www.office.com; its
  `/common/v2.0/.well-known/openid-configuration` answers 200 with JSON.

  Each check alerts four ways, each mutable on its own: down (no answer, a
  certificate failure, an unexpected status), wrong content (it answers,
  and the assertion fails - never "down"), response time (warn 2 s, crit
  5 s) and certificate days (warn 14, crit 7). A device that is down or
  muted holds its checks' alerts the way it holds its sensors'. The Test
  button runs a check once and shows the outcome and timings; the response
  body is never stored, shown or logged. Checks run every 30 seconds at the
  most, are paused and resumed like a sensor is untracked, and chart their
  response times like a sensor. Adding, editing and testing them is an
  admin's, like adding a device; every one is in the audit trail.
- **One alert when everything outside fails at once.** RSCanvas checks from
  one place, so its own internet going down looks like every outside check
  failing in the same minute. System > Group alerts gains an Outside
  services row: tick it, and when at least half the outside checks (and at
  least three) fail together, one alert says so - naming the checks and
  pointing at RSCanvas's own internet path first - while each check's own
  down notification is held, exactly as a location's group alert holds its
  devices'. Those still failing when it clears are sent then; those that
  recovered under it are never sent. Because checks run on staggered
  schedules, they find an outage - and its end - one after another, so
  while the row is ticked an outside check's own notification waits until
  every outside check has run once (their longest interval and timeout,
  plus two scans) before going out alone, and a held check stays held that
  long after the group clears. A check that fails by itself is sent that
  much later; a blip shorter than the wait is recorded and shown, never
  sent. Drilled against a real outage of the lab's internet, DNS included:
  one notification out, one back, nothing between. A check counts as outside when the
  address it reaches is public, or when it is marked so - the check form
  has the setting for a SaaS reached through a proxy, or a public address
  that is really the next room.
- **Voice tests to a site.** A check kind that places one G.711-shaped call
  - 64 kbps, 50 packets a second, marked EF unless told otherwise - from
  the RSCanvas box to an iperf3 responder at a site, toward it and then
  back, every five minutes by default. It records loss and jitter each way
  and a MOS estimate (the simplified E-model, its delay taken from the
  responder's ping round trip), charts the loss both ways, and alerts on
  the worse direction - loss over 1% warns and over 3% is crit, jitter over
  30 and 50 ms, MOS under 3.6 and 3.1 - naming which way it is. A
  responder that does not answer is a warning, not a crit: it costs a
  measurement, and the box it runs on has its own device-down. A busy
  responder (iperf3 serves one test at a time) is retried once and
  otherwise recorded as a gap; busy twelve tests running reads as taken
  over. INSTALL.md section 3 says how to set up and lock down a responder.
  Drilled against a responder on the lab with 2% loss and 40 +/- 10 ms
  injected on the way back only: it reported 1.0 to 2.8% lost and 5.7 to
  6.9 ms of jitter from the site, clean toward it, and warned on the loss.
- **Throughput tests to a site, and the stagger that keeps tests apart.**
  TCP to the same responder, ten seconds each way after two of slow
  start, hourly by default: capped (the default) proves a rate you give
  without filling the link; uncapped fills it, at any hour or only between
  two hours you choose. Beside each call, an unmarked and an EF-marked
  ping stream measure the latency the load causes - bufferbloat, and
  whether the path's QoS keeps voice out of that queue. Throughput tests run one at a
  time across the install with ten seconds between them, no voice test
  runs beside one, and a waiting throughput test is let in as soon as the
  running voice tests finish; a set that cannot fit is refused when saved.
  A rate alert exists once you set one (only you know what a link should
  carry), judging the slower direction and naming it. Drilled on the lab:
  headroom held its cap to the tenth of a Mbps; uncapped read 941 and 928
  Mbps on a 1 Gb box with no change in the lab's poll failure rate; behind
  a 200 Mbit bottleneck with a deep queue, latency rose from 0.4 ms to 82
  ms for both streams, and with an EF priority queue added, to 131 ms
  unmarked and 3.9 ms marked - the check telling the two apart.
- **Service health on the Dashboard**, below Device health. The checks
  counted by kind - voice, bandwidth, web, TCP - as ok, warning, failing
  or idle; then one row per site with its last voice and bandwidth tests
  side by side: the MOS against the run before and the day's lowest (amber
  under 3.6, red under 3.1, the G.109 bands), loss and jitter in the worse
  direction, the rate both ways against the run before, the latency under
  load; then web and TCP checks with their last result, the share of the
  day's runs that came back ok, and the certificate's days. Coloured by
  the alerts already raised, so a muted or overridden rule reads as the
  engine reads it. A row opens its device.
- **A services report**, on the Dashboard after the interface report: one
  kind of check at a time - voice, bandwidth, or web and TCP - every check
  of the kind or the ones picked, one row per check per day and a total
  over the period, on the page or as CSV. Voice: runs, ok %, MOS average,
  minimum and standard deviation, the runs under 3.6 and 3.1, loss and
  jitter average and worst. Bandwidth: each direction's average, minimum
  and standard deviation, and the latency under load. Web and TCP: the
  response time's average, worst and standard deviation. A period's total
  is computed from the whole period's readings, not from its days'
  figures, so its standard deviation is the period's - the number that
  shows an oversubscribed or intermittently failing link - and the last
  14 days is the default period.
- **Service checks on the wall**: three new glance fields a board can
  tick - mos (the worst MOS of the device's voice tests), bw (the slower
  direction of its bandwidth test) and svc (its web and TCP checks, as
  ok of running, "svc 4/5"). Values only, never a check's name: a board
  shows what it draws, and a check's name is an internal service's. Each
  counts only checks that are running with a recent run, and none is
  ticked on a board until someone ticks it. A failing check already
  raises its device's alert count and colour on the wall.
- **Service cards say less and hide nothing.** Wider cards, two short
  lines each, pause, edit and remove behind one button, and everything
  cut at a card's edge said in full in its tooltip and under the chart it
  opens. Services now sit below the sensor cards, above the interface
  filter.
- **The pages link their own files by relative path** (`app.js`, not
  `/app.js`), so the same files also work served under a path - a static
  copy of the interface, say. An install serves them at the root, where
  nothing changes; the API stays at the root. `npm test`'s link checker
  now resolves relative links against the page and refuses an absolute
  link to anything but the API.

### Fixed

- **A response-time alert needs two slow runs in a row.** One slow run
  raised and cleared on its own, a message each way: the scan sees a run
  many times over (every few seconds, against a check every 30 or 60), so
  its count of breaching scans could never mean "two runs". The scan now
  reads each web and TCP check's run before as well, and the alert is the
  milder of the two - warning when both are over the warning level,
  critical when both are over the critical one; a run before that got no
  answer starts no streak. Found on the lab's first day of long-running
  checks: a 2.9 s Google and a 2.65 s DNS-over-TCP, each alone.
- **A DNS outage no longer reads as devices going down.** Found in the
  operator's second real outage of the lab (2026-10-06, DNS blocked for 21
  minutes): name lookups the DNS server never answered held the process's
  lookup capacity - Node runs at most two at once, on a pool shared by
  every thread - and the database connections to "localhost" queued
  behind them until they timed out, 93 times. Polls that could not reach
  the database were recorded as failed polls, and about a hundred lab
  devices raised and cleared device-down alerts, once a minute, until DNS
  came back. Two changes, either of which is enough on its own, measured
  in a process whose DNS never answers: service checks now hold at most
  one lookup at a time (a check that cannot get it fails as a DNS failure,
  which it is), and the database is connected to by address. A lookup of
  "localhost" behind five stuck checks took 19.5 s before, 1 ms after.
  The outside-services alert itself behaved as built: one message when
  the group formed and one when it cleared, its members held, and the
  name-based checks reading as DNS failures while DNS was blocked.
- **A poll that fails on RSCanvas's own database no longer counts against
  the device.** That accounting is what turned the outage's refused
  connects into device-down alerts, and any database trouble would have
  done the same. The store now names what it throws, and a poll that
  failed on it writes nothing about the device - not down, not up, not
  "polled just now" - and only moves its schedule on, so it is not
  re-polled in a loop. The device keeps its last state; if its polls keep
  failing to record it goes stale on the wall after three intervals, as a
  device nobody can look at should. The health page goes red while any
  poll in the last fifteen minutes could not be recorded, with the count
  and the database's last words, and `/metrics` counts them
  (`polls_unrecorded_total`). Drilled by capping the lab app's database
  connections for three minutes: 1,471 polls could not be recorded, no
  device-down was raised, polling kept its pace, and the log said so in
  87 lines.
- **A restart no longer turns the whole fleet "unknown".** systemd's stop
  signals every process in the service at once, fping included, and fping
  prints its results only as it exits - so a ping sweep in flight at a
  restart came back empty, and every device was recorded going from up to
  unknown, and back to up at the first sweep after the start. It happens
  when a sweep is slow enough to be caught - any unreachable target holds
  one open for the ping timeout. Found by the alpha.7 upgrade drill, 41
  devices at the signal's millisecond, and then in the operator's own
  history: their whole ping fleet at five restarts in two weeks. A sweep fping
  did not finish now changes nothing; the next one decides. Shown with the
  real fping: a sweep sent SIGTERM mid-flight came back empty before, and
  as "nothing to apply" after.
- **The installer's role step names its own revert command.** Every
  install and upgrade printed `Revert with: sudo $0 rscanvas --revert`,
  the `$0` literal; it now prints the script's path. Found in the alpha.7
  upgrade drill.

## 0.1.0-alpha.6 - 2026-10-03

The sixth alpha. Every earlier installer wrote both database passwords into
the system's logs, on every install and upgrade; this one does not, and
`rscanvas-setup.sh --rotate-db-passwords` makes the copies already written
worthless. The health page stops holding one stall against the service
until a restart. Adding a device now asks whether to track all its ports or
only those up, and whether link-down alerts start on or manual - so a switch
with idle ports no longer raises an alert per idle port. Rediscover clears
sensors whose hardware has left, and their history opens without tracking
them again. The rest of the outside review's smaller findings are fixed.
All of it was drilled on a factory-fresh VM, installed from a bundle built
out of the public tree on a fresh Linux clone.

### Upgrading

Unpack the bundle over the install and re-run the installer, as `INSTALL.md`
section 4 describes. Take a backup first with `rscanvas-backup.sh`, and
reload open browser tabs afterwards. There is no schema change.

- **Then change the database passwords**, once, on any install made before
  this release: `sudo ./rscanvas-setup.sh --rotate-db-passwords`. The old
  ones are in `/var/log/auth.log` and the journal until those rotate. The
  service restarts once; nothing else changes. A backup taken before the
  rotation brings the old passwords back if restored - rotate again after.
- **A stall now shows on the health page for fifteen minutes and clears.**
  A VM paused by its host's nightly backup reads red for a quarter of an
  hour after each pause, where it used to stay red until a restart.
- **Adding a device asks two things**: track all ports or only those up,
  and link-down alerts on or manual. The defaults are what adding did
  before; the add step remembers your last choice per browser.
- **Rediscover untracks a sensor the agent no longer serves** and that has
  no reading - a GPU's fan after the card was swapped, say. Its history
  stays and its chart still opens.
- **The installer refuses flags it used to take**: `--user` naming an
  account that can log in (or root), `--db postgres`, `--dir /` and the
  like, and a `--http-port` outside 1-65535 - before changing anything.
  An install that already uses its own account is unaffected.
- **`--uninstall --purge` keeps databases that only look like its copies**
  and says so; it drops `<db>`, `<db>_restore_test` and
  `<db>_pre_restore_<stamp>` alone.
- **Scripts calling the API**: the traffic report takes IANA zone names
  only (`tz=+05` is refused - use `Etc/GMT-5`), an empty search parameter
  means no filter, and `facility` and `severityAtMost` must be on their
  scales.
- **Log lines escape control characters** (`\n`, `\u001b`) inside the line,
  and a device that stays down is logged when it fails and then about
  hourly, not every poll.

### New

- **Choose what a new device tracks and alerts on.** Adding a device used
  to track every ethernet port and alert on every one that was enabled but
  not linked, so a 48-port switch with idle ports raised a critical alert
  per idle port on its first scans. The add step now asks two things for
  the batch: track all ports or only those up now (the report shows "48
  (12 up)" beside the interface count to choose against), and link-down
  alerts on, or manual. Manual writes one device-wide link-down mute; each
  port is then turned on from its row on the device page ("alert on"),
  which outranks the device's setting, and the device's Modify block
  switches it back. Errors,
  discards and utilization are unaffected. An add that names neither gets
  today's behaviour, and a value that is neither choice is refused. An
  existing device can be made manual from Modify the same way.
- **Rediscover untracks sensors the agent no longer serves.** It only
  ever added, so a sensor whose hardware left - a GPU's fan after the card
  was swapped - stayed tracked with no reading forever. A sensor is now
  untracked when the probe no longer lists it AND its poll has no reading;
  both, because sensor discovery skips a section silently when a walk
  fails, and absence alone would let one flaky answer untrack live
  sensors. One that is unlisted but still reads is named and left alone.
  The report and the audit name each one, the history stays, and a tick on
  the device page undoes it. Plain Rediscover does this; "Rediscover +
  reset tracking" is not needed.
- **An untracked sensor or interface opens its history chart.** Only
  tracked ones did, so reading the history of a sensor whose hardware left
  meant tracking it again - which also restarted polling something that is
  not there. Its chart now opens, saying "not watched now: recorded while
  it was", or that nothing was recorded in the range.
- **A link-down override can be "on".** The alert-rule route refused an
  enabled override with no levels, which left the engine's per-port
  enable unreachable for the two yes/no rules (link down, device down);
  it now accepts one, and refuses levels for them instead of storing
  numbers the engine ignores.

### Security

- **The installer no longer writes the database passwords into the
  system's logs.** It set the two role passwords with `psql -c "...
  PASSWORD '...'"` and ran the schema step as `sudo env
  DATABASE_URL=postgres://rscanvas_admin:<password>@...`, so both
  passwords were on a command line - in `ps` while it ran, and in sudo's
  log (`auth.log` and the journal) on every install and upgrade. The
  passwords now go to psql on stdin as a quoted variable, and the admin URL
  in the environment (review F18). Lines written by earlier runs stay until
  the logs rotate; `rscanvas-setup.sh --rotate-db-passwords` (below) makes
  them dead text.
- **`rscanvas-setup.sh --rotate-db-passwords`** gives the `rscanvas` and
  `rscanvas_admin` roles new random passwords, writes them to the env file
  (both password keys and `DATABASE_URL`), proves each logs in, restarts the
  service and waits for `/api/health/work` - nothing else changes. If
  PostgreSQL refuses either change, the roles and the env file are put back
  as they were. Run it once after upgrading an install made before this
  release (INSTALL.md, section 4).
- **`--uninstall --purge` drops only the databases it made, by exact name**
  (review L11). It matched set-aside copies by prefix and split the list on
  spaces, so on a shared PostgreSQL server a database named
  `rscanvas_pre_restore_x postgres` would have dropped `postgres`. Only the
  backup tool's own names (`_restore_test`, `_pre_restore_<stamp>`) are taken
  now, walked as an array; set-aside config directories likewise.
- **The installer checks its flags before changing anything** (review L10).
  `--db` reached SQL as typed; `--dir /` was refused only after packages
  and the kernel setting had changed; and `--user` named any existing
  account - `--user root` would have moved root's home to
  `/var/lib/rscanvas` and run the service as root. Each is refused up front.
- **One log line per log call** (review L9). Device strings - an interface
  name, an agent's error text - could carry a line break into the log and
  forge the next line; every log helper now escapes control characters
  (`\n`, `\u001b`) on the line they belong to.
- **Confirm dialogs show names on one line** (review L7). Board, device and
  credential names were interpolated raw into "are you sure?" dialogs, so
  embedded line breaks could rewrite what an admin agreed to.

### Fixed

- **Signed-in sessions stay signed in** (review L1). The session's
  database row slid its expiry on use but the browser cookie kept the
  30-day Max-Age it got at sign-in, so a daily user was signed out every
  month. The cookie is re-sent whenever the row slides.
- **The page keeps rendering on a slow server** (review L4). Each 10-second
  refresh superseded the one still loading, so a server slower than that
  rendered nothing and took a fresh set of requests every tick. The timer
  now waits for its own round (up to a minute); actions still refresh at
  once.
- **`rscanvas-backup.sh --out` leaves an existing directory's mode alone**
  (review L12). It set 0700 on whatever it was given, so `--out /tmp`
  removed /tmp's sticky bit.
- **Search inputs that passed checks and then failed in the database**
  (review L16): `sev:<=99999` and out-of-range facilities are search text,
  `ip:10.0.0.0/0x18` and other non-decimal prefix lengths do not parse, and
  an empty `sourceIp=` or `facility=` means no filter instead of a 500 or
  facility 0.
- **The traffic report refuses bare UTC offsets** (review L17). `+05` was
  accepted and PostgreSQL reads it as a POSIX zone, west of UTC - days
  summed ten hours off. IANA names only.
- **A device that stays down is not re-logged every poll.** The failure log
  was limited per error kind, fleet-wide, every 30 s - the poll interval -
  so one switched-off transient device logged 2,300 lines a day. A device's
  first failed poll is logged, then a reminder about hourly while it lasts.

- **"credential profiles loaded" is logged when it changes**, not on every
  30-second reload - 2,880 identical lines a day on production. The first
  load and any change (a profile turning undecryptable among them) are
  still logged.

- **One stall no longer holds health red until a restart.** The heartbeat
  verdict read each thread's worst gap since the service started, and a
  maximum never falls: on production the VM host's 06:00 backup held every
  poll up to 2.2 s, and the health page said "stalled" from then until the
  next restart, every morning after one. The verdict now reads the last 15
  minutes, both the single-stall bound (500 ms) and the sustained rate
  (0.1% of ticks); the rate since start also hid a bad day after weeks of
  uptime. The health page shows the 15-minute worst beside the worst since
  start, which keeps its time, and `/metrics` gains
  `rscanvas_heartbeat_recent_worst_gap_ms`
  (`tools/test-heartbeat-window.ts`).

### Documentation

- INSTALL.md names the settings read outside `src/config.ts` (review D5),
  instead of claiming every one is listed there.
- The public tree no longer reads "the the operator workstation" where the
  source said "the" before a host name (review P4).
- The System screenshot shows the health table as it is now: the worst gap
  in the last 15 minutes beside the worst since start, and when.

## 0.1.0-alpha.5 - 2026-10-01

The fifth alpha, and a security release. An outside review of the fourth
found three ways for one packet or one request to stop the service - an
SNMP Inform to the trap port, a crafted answer from any polled device, a
malformed web request - and a backup that could become root on the box
that restored it, along with a list of smaller holes; all of them are
fixed here, each with a test that fails without its fix. The service now
runs in a systemd sandbox with code it cannot change. And the first
retention drop on the 30,000-entity lab found that syslog would never have
been expired at all.

### Upgrading

Unpack the bundle over the install and re-run the installer, as `INSTALL.md`
section 4 describes. Take a backup first with `rscanvas-backup.sh`, and
reload open browser tabs afterwards. There is no schema change; the
installer replaces the retention function.

- **The layout changes, and the installer makes the change.**
  `/opt/rscanvas` becomes root's and the service can no longer write it;
  exports move to `/var/lib/rscanvas/exports` (an `EXPORT_SPOOL_DIR` you set
  yourself is kept), and any export files left in `/opt/rscanvas/data` are
  removed - they were unreachable after a restart anyway. The service
  account's home moves to `/var/lib/rscanvas`.
- **The service runs in a sandbox.** If you added anything to the systemd
  unit by hand, it is rewritten as before; check that a program you run
  from the service, if any, still works with a read-only filesystem.
- **`node` loses the port capability an earlier installer gave it.** The
  unit grants it to the service alone. Anything else on the box that ran
  node on a port below 1024 needs its own arrangement.
- **`BIND_ADDRESS`, if you set it, now binds the web port and traps too**,
  not only syslog.
- **Event rules with two `.*` (or `.+`) in a row are refused** - at
  creation, and an existing one when the rules load, which the log names.
  Keep one wildcard, or split the rule in two.
- **Accounts lock as well as addresses**: five failed sign-ins lock the
  account for a minute, doubling to fifteen.
- **More than 60 alerts at once on a channel** are sent together as one
  message a minute rather than one each.
- **Wall links minted from now on carry the token after `#`.** Displays
  already pointed at a `?token=` link keep working.

### Security

From the 2026-09-30 review. Each fix lands with a regression test that fails
without it.

- **One UDP datagram to the trap port stopped the process.** An SNMP Inform
  carrying a BIT STRING, or an INTEGER outside 32 bits, decoded fine and then
  threw when the SNMP library re-encoded it as the acknowledgement - outside
  its own error handling, so the ingest worker died and the service with it,
  under any community string and from a spoofable source. The trap socket's
  handler is now wrapped; such an Inform is still recorded and only its
  acknowledgement is lost.
- **One SNMP response from any polled v1 or v2c device stopped the
  process.** A device answering a poll - or an onboarding probe - with a
  Report PDU made the SNMP library read v3 security fields a v1/v2c message
  does not have, outside its own error handling, and the collector died and
  the service with it: the weakest device on the watch list could take the
  monitor down. The polling session's socket is now guarded too; such an
  answer is dropped and the poll fails with a reason. A failure not yet
  known still settles its request, which the library would otherwise have
  left waiting for ever. Present in net-snmp up to 3.29.1, the latest.
- **One HTTP request stopped the process.** A `Host` header of `a b`, or a
  request target of `//[`, both accepted by the HTTP parser, threw while the
  request's URL was parsed, before any route's error handling. The URL is
  parsed against a fixed base, and an unparseable target is a 400.
- **SNMPv3 traps were accepted.** With authorization off - the receiver has
  no v3 users - a noAuthNoPriv v3 trap under any user name was delivered,
  and v3 discovery requests were answered. Version 3 is now refused from the
  datagram's first bytes, before it is parsed, as the documentation already
  said. Refused and failed traps are counted and logged at most once a
  minute, with control characters removed: a user name with a line break in
  it had forged a log line.
- **A syslog line could switch off an event rule, or hold ingest for
  seconds.** A rule over its 50 ms budget is disarmed until edited, and
  `.*error` took 54 ms on an 8 KB line, so one line from anyone disarmed
  it; `.*(error|fail).*(timeout|refused).*` took 22.7 s. A leading or
  trailing `.*` - which never changes what a rule matches - is now dropped
  before the rule is compiled, a regex tests at most the first 4,096
  characters of a message, and a pattern with two unbounded wildcards in a
  row (`a.*b.*c`, cubic in the line) is refused when it is created. The
  measured lines now take under 10 ms.
- **A syslog timestamp in year 0 stopped message storage.** It parsed, and
  PostgreSQL refused it, so its 2,000-row batch failed, went back to the
  head of the queue, and nothing was stored until the queue overflowed. A
  message time outside years 1 to 9999 is now no message time, and a batch
  PostgreSQL refuses on its content is written around the refused rows
  rather than retried whole; those rows are counted (`rowsRefused`).
- **One device's value could cost the whole fleet's samples, or stop the
  rollup.** An `ifOperStatus` of 70000 failed the shared sample write for
  every device; a sensor reading of `1e200` made the hourly rollup's average
  overflow, which stopped the rollup and, with it, retention; an absurd
  summary value failed a device's own poll write and showed an answering
  device as down. Values a device reports are now bounded to what their
  columns and the rollup hold before they are written, and statuses to
  their RFC 2863 domains.
- **A backup could give root to whoever could change it.** A manifest value
  reached root's shell arithmetic on `--test`; the configuration archive was
  extracted into `/etc` as root with whatever paths and owners it named; the
  dump was restored, and its tables counted, as the PostgreSQL superuser;
  and a restored environment file's values reached a `sed` program run as
  root. Every manifest line must now have the shape the backup tool writes,
  the configuration archive may hold only plain files under `rscanvas/` and
  is extracted without its owners, the dump is restored and read as the
  installer's `rscanvas_admin` role, the installer writes its environment
  file with `awk` (values as data), and a database password that is not of
  the shape the installer mints stops the installer.
- **A host name could slip past the per-rule event alert cap.** A sender
  naming itself `*|1`, `*|2`, ... made keys that each read as the overflow
  row and opened an alert each. `|`, `*` and `%` in a host are escaped in
  the key, the overflow is one exact key, and the matches waiting for the
  database are bounded too.
- **The service could rewrite scripts that root runs.** The service account
  owned `/opt/rscanvas`, and root runs the installer and the backup tool
  from there, so code execution inside the service - the part that parses
  syslog, traps and SNMP answers from the network - could become root. The
  code is now root's, the service writes only `/var/lib/rscanvas` (where
  exports moved), and the systemd unit is a sandbox: no new privileges, a
  read-only filesystem apart from that directory, private `/tmp` and
  devices, kernel settings out of reach, and two capabilities. The port
  capability is the service's, granted by the unit, instead of being set
  on the system-wide `node`, where every local user's node programs had it
  and a `nodejs` package upgrade silently took it away. Upgrading applies
  all of it; `--check` reports it. Bundles are packed as root's.
- **Nothing limited how many notifications went out.** Each rule caps its
  own alerts, but an outage across many rules - or a flood a sender drives -
  sent one message per alert per channel as fast as they arrived, and mail
  providers throttle well below that. Each channel now sends up to 60 at
  once and then one a second (`ALERT_NOTIFY_BURST`,
  `ALERT_NOTIFY_PER_MINUTE`); anything past that waits and goes out as one
  message a minute listing what is waiting. Nothing is dropped: a waiting
  alert's notification stays owed exactly as an undelivered one does, and
  the System page's notify line says how many are waiting.
- **The application's database role could delete all history and rewrite
  the audit trail.** The retention function's safety limits were arguments
  its caller chose, so the role could ask it, with every limit zeroed, to
  drop every partition; and it could update and delete audit rows. The
  function now enforces its own limits - settings can make retention
  stricter, never looser - the audit trail is append-only for the
  application, and only RSCanvas's own roles may connect to its database.
- **A page on another port or a sibling host could act as a signed-in
  user.** The session cookie's `SameSite=Lax` keeps it off requests from
  another site, but another port on the same box, or another host under the
  same domain, is the same site. A request that changes anything is now
  refused when the browser says it came from anywhere but this page
  (`Sec-Fetch-Site`, or `Origin` from older browsers). Tools that send
  neither, like curl, are unaffected.
- **The sign-in limit could be raced, reset, and sidestepped.** Concurrent
  attempts all passed the check before the first failure counted; a
  successful sign-in cleared its address's count; and only addresses were
  counted, so one account could be guessed at from many. Attempts are now
  reserved before the password is checked, a success clears only its own
  account, IPv6 addresses count by their /64, and each account is counted
  too: five failures lock it for a minute, doubling to fifteen. Changing
  your own password goes through the same limit; it had none.
- **A display's token no longer travels to the server in its URL.** Links
  minted for a wall now carry it after `#`, which the browser keeps to
  itself, instead of `?token=`, which reached proxy logs; a display already
  pointed at a `?token=` link keeps working.
- **`BIND_ADDRESS` bound only the syslog socket.** The web port and the trap
  receiver listened everywhere whatever it said. It now binds all three;
  unset, the web port still listens on every address, IPv6 included.
- **`X-Forwarded-For` was read from the wrong end.** With `TRUST_PROXY=1`
  the client address was the header's first entry, which the client
  chooses even through a proxy that appends; it is now the last, the one
  the proxy wrote, and only when it is an address (junk had been a 500).
- **An `ALERT_SMTP_MODE` typo meant strippable STARTTLS.** `STARTTLS` or
  `ssl` turned off both TLS settings, leaving nodemailer's opportunistic
  upgrade. Case is now ignored, and an unknown value is `starttls` - upgrade
  or fail - with a warning at startup.
- **Smaller:** a malformed `%` escape in a user route was a 500 with a
  stack trace before any check (now 400); device removal read its body
  before authorising (now after); `?theme=constructor` stopped a wall from
  polling; a trap's text had no size limit (now cut like a syslog line);
  and a bundle built from a Linux clone skipped role hardening, because
  `tools/harden-roles.sh` was stored without its executable bit and the
  installer tested for it.

### Documentation

- `RSCANVAS_SECRET` does not sign sessions or tokens, as the README said: it
  encrypts stored credential profiles, and changing it revokes nothing.
- The ports' defaults differ between the installer and a run from source,
  and the README now gives both; `TRUST_PROXY` and `COOKIE_SECURE` are
  documented; the troubleshooting `curl` used a route that needs a session.

### New

- **The installer says where the data lives, and takes the days kept.**
  Before installing anything it reports where PostgreSQL's data is going,
  what that disk holds and how much is free, warns when it is the system
  disk - and on a fresh install, while a data disk can still be mounted
  first, asks once. It prints the days each kind of data is kept with a
  size estimate for them, and `--raw-days` and `--message-days` set those
  days (at least 7; written when given, kept on later runs when not).
  `--check` reports the same.

- **Errors and discards are separate lists on the Dashboard**, each ranked
  and trended on its own, so a link discarding for want of buffers no
  longer hides among links taking bad frames, or the other way round. Six
  top-10 lists now: received, transmitted, errors, discards, CPU, memory.

- **`INGEST_QUEUE_MAX`** sets how many syslog and trap messages may wait in
  memory for the database, 50,000 as before unless set. It is a ceiling,
  not an allocation: the queue fills only during a burst above what the
  database writes, or while the database is down. `INSTALL.md` section 3
  has what a queued message costs, measured (about 770 bytes for a typical
  line), so a site expecting bursts can size it.
- **Operators have the Boards and Thresholds panels** on the System tab,
  which were shown to admins alone although the server has always let
  operators change boards and read thresholds. An operator generates,
  edits, catches up and deletes boards, revokes display tokens, and reads
  every threshold override and default. Minting a display token and
  changing a threshold stay with admins.

### Fixed

- **Syslog retention would never have run.** The samples and messages
  retention jobs fired in the same instant every hour, and the cleanup lets
  one run at a time: messages lost to samples, and its skip reported
  success. Found on the 30,000-entity lab the first night anything was old
  enough to drop - the samples partition went in under a second, the
  messages one stayed. They now take turns. On an install keeping syslog 30
  days, the first syslog drop - the one that would have been skipped, and
  every one after it - is a month after the data began.
- **The docs said a device mute covered its syslog and trap alerts.** It
  never did - a mute silences what the device's polling raises - and now it
  does not by decision: a syslog or trap rule is written on purpose, and a
  BGP peer dropping on a muted router should still be heard. `INSTALL.md`
  and two entries below said otherwise and are corrected.
- **An event rule could open an alert per forged host name.** A syslog
  message's host is whatever its sender says, and an event rule raises one
  alert per host, so a sender that varied the name could open an alert, and
  send a notification, for every name it invented - 500 names were 500
  alerts in a test. A rule now holds at most 20 per-host alerts open
  (`EVENT_ALERT_HOSTS_MAX`); past that, new hosts share one "<rule>: more
  than 20 hosts" alert. Hosts already alerting keep their own, and room
  reopens as they clear.
- **IPMI events say what the BMC said.** A maker's own event types - a
  Supermicro's power-on, its LAN link - decoded as "OEM sensor type 0xc8:
  offset 0". A BMC that sends its own description beside the event now has
  it lead the line ("IPMI: [PWR-0020] First AC Power on"), and a standard
  event quotes it, which names the sensor ("CPU_FAN1"). Every entity the IPMI
  specification names is named now; a sub-chassis printed as a number.
- **An alert could never clear after its threshold was loosened.** An alert
  clears once its reading falls a margin below the threshold it crossed,
  and it kept judging that against the threshold it fired at. Loosen the
  rule mid-incident - an override at 30% deleted so the default 45%
  applies - and a reading of 32%, normal by the new rule, sat inside the
  margin of the old one for good: the alert you changed the threshold to
  silence stayed open, and the way out was to mute the threshold and
  unmute it. It now clears against the more lenient of the two, so it
  clears within the usual few scans. Nothing else changes: with the rule
  unchanged the two are the same line.

## 0.1.0-alpha.4 - 2026-09-30

The fourth alpha: group alerts, device health on the Dashboard, and IPMI
hardware traps decoded, with the fixes from two days of running the third on
a real network and on the 30,000-entity lab. Interfaces were recorded that
nobody tracked while tracked ones of other types were never read, the poll
schedule ran a second late every cycle, a board's catch-up buttons had never
worked, and the pages' cost at scale was measured and cut.

### Upgrading

Unpack the bundle over the install and re-run the installer, as `INSTALL.md`
section 4 describes. Take a backup first with `rscanvas-backup.sh`, and
reload open browser tabs afterwards.

- **Two schema changes**, both applied by the installer: a table for group
  alert rules, and a column holding each device's poll schedule.
- **Untracked interfaces stop recording history.** What they recorded
  before ages out with retention, and the page no longer shows it. If you
  relied on one's history, track it on its device page.
- **Tracked interfaces that are not Ethernet or link aggregates start
  recording** - a Wi-Fi adapter, a tunnel, a VLAN interface someone ticked
  and that was never actually read. Untrack any you do not want.
- **The Boards panel no longer shows the controls for hand-placed
  layouts.** `BOARDS_MANUAL_LAYOUT=1` in `/etc/rscanvas/rscanvas.env`, and
  a service restart, brings them back; a board already drawn by hand renders
  either way.
- **Syslog from a sender that names no host now carries the device's
  name**, so an event rule matching `host:` can start matching messages it
  never saw a host on before.

### New

- **Boards are laid out from the start, and the Boards panel shows only
  that.** Generate makes a board from a group that already fits each
  display's screen; it used to arrive as a set of coordinates waiting for
  someone to find the grid setting. The controls for hand-placed layouts -
  the CrossCanvas layout export and import, empty boards, and drawing from
  coordinates - are off the panel. They are kept, not deleted:
  `BOARDS_MANUAL_LAYOUT=1` in the environment file brings them back, and a
  board already drawn by hand still renders either way.
- **Group alerts.** Tick a location or application on the System tab's
  Group alerts panel, and when enough of its devices are down at once it
  raises one alert instead of an email per device. Each group has a percent
  (of its devices whose status is known) and a minimum count, 50% and 3
  unless changed, so a small group cannot trip on one failure. The
  devices' own alerts still raise and show on the Alerts page and the wall,
  marked "held - group alert"; only their emails wait. The group's email
  names the devices that are down, and any still down when the group
  recovers are emailed then. A maintenance window or notify policy on the
  location or application holds its group alert too. Transient and muted
  devices are not counted. Off for every group until ticked.
- **Device health on the Dashboard.** Between the alerts and the top 10,
  every location and every application with its devices up and down, so
  the Dashboard says how the whole environment stands at a glance.
  Transient devices are left out, pending ones are counted rather than
  dropped, and devices with no location or application are a group of
  their own. The counts use the same status the device list shows and are
  taken on the server, so they stay right past the device list's 5,000-row
  page. Up counts are green and down counts red when not zero. A row opens
  the device list on that group; a down count opens just the ones that are
  down.
- **`location:NAME` and `application:NAME`** in the device list's filter
  match one group exactly (a plain word still matches names, addresses and
  groups by substring). `location:` alone lists the devices with none set.
- **`transient:` and `muted:`** in the same filter list the devices declared
  so, and `transient:no` and `muted:no` the rest - the overview those two
  declarations lacked, when each showed only on its own row. They combine
  with a word or a group: `muted: PAM`, `transient: location:Lab`.
- **IPMI Platform Event Traps are decoded.** A BMC reports a hardware event
  (a fan below its threshold, a power supply failing, a chassis opened) as
  a trap whose meaning is packed into its specific-trap number and one
  binary varbind, which was stored as a hex string no one could read or
  write a rule for. It is now stored as what happened (sensor type and
  event, asserted or deasserted, severity), where (sensor, entity), the raw
  reading and threshold, and when by the BMC's clock, ahead of the trap
  header and varbinds as before. Its severity becomes the message's. Two
  departures from the specification seen on real BMCs are handled and said:
  a manufacturer ID sent low byte first, and a timestamp written as Unix
  time.

### Fixed

- **Devices are polled on their interval, not a second later each time.**
  A device was due one interval after its last poll finished, so every
  cycle added the poll's own length and the wait for the next scheduling
  tick: a 30-second device was polled every 31 seconds, 3% fewer readings
  than configured, and a traffic report showed 97% coverage for an
  interface that answered every poll. The schedule now steps by exactly the
  interval from when each poll was due. A poll that starts well behind
  schedule (after a restart, or a backlog) starts a fresh schedule instead
  of catching up in a burst. This release adds one column to the devices
  table; the installer applies it.
- **The device page says where its lists stop, and lists interfaces in
  order.** The interface table stopped at 100 rows while its heading counted
  them all, and nothing said so; it now says "showing the first 100 of 260"
  and points at the filter. Interfaces were listed 1, 10, 11 ... 19, 2, 20 on
  any device with ten or more; they are in number order now, and a device
  past the server's 500-entity limit says that too instead of being counted
  short. A device's open alerts show the ten worst, with a button to the
  rest on the Alerts page: a site outage used to put forty rows between the
  device's name and its interfaces. In a narrow window a wide table scrolls
  in its own box instead of carrying the whole panel sideways.
- **The alert list and the device roster are sent gzipped.** At 30,000
  entities each was about 1.4 MB, sent as it was every 10 seconds to every
  page showing it; gzipped they are about 60 and 80 KB, a twentieth, which
  matters over Wi-Fi or a VPN. The compression runs off the thread that
  serves the pages, so it costs that thread 2-3 ms. Short answers and
  clients that do not ask for gzip get plain JSON as before.
- **Untracked interfaces were recorded anyway.** Tracking decides which
  interfaces keep a history, and the poller never checked it: every
  interface of an Ethernet or link-aggregate type wrote a sample on every
  poll, tracked or not. On a 37-device network that was 232 untracked
  interfaces against 104 tracked, about 40% of all the rows written, and an
  access point's untracked virtual radio reached the Dashboard's top errors
  with a chart its own device page would not open. Untracked interfaces now
  write no history. Their counters and current state still update, so
  tracking one later starts from a correct first reading. A device with no
  tracked interface at all keeps one row per poll carrying its response
  time, so its response-time chart survives. The Dashboard ranks tracked
  interfaces only, which also hides what was already stored; the raw
  samples age out with retention.
- **Tracking a Wi-Fi adapter or a tunnel recorded nothing.** The poller read
  only the interface types discovery tracks by default (Ethernet and link
  aggregates) and skipped every other one even after someone ticked it: the
  tick was saved and nothing else happened. On a production network two
  laptops' Wi-Fi and a firewall's three OpenVPN interfaces had been tracked
  for a week without one reading. A tracked interface is now read whatever
  its type, and followed like any other when the agent renumbers it. A
  Wi-Fi adapter's speed moves with its signal, so its utilization is
  measured against a moving speed; its traffic and error counts are not
  affected.
- **An open page cost the server time whether or not anyone was looking at
  it.** Every 10 seconds, every open tab fetched the whole alert list and
  device roster - about 1.4 MB each on a 30,000-entity network, and 50-60 ms
  each of the thread that serves the pages - even on the System or Logs tab,
  and even in the background. Now each is fetched every 10 seconds only
  while a view that shows it is open, and once a minute otherwise (other
  views read them too); a tab in the background fetches nothing until it is
  looked at again, and then catches up at once.
- **The wide layout followed you to every tab with no sign of it.** Turned
  on in the Devices columns panel, it widened every page, and the only way
  back was that panel. A Width switch now sits beside Theme at the top right
  of every page; the checkbox in the columns panel is the same setting.
- **The Devices status column is centred**, so a "transient" badge and an
  "up" badge line up on their middles instead of reading ragged.
- **A power sensor's card showed a bare number** - a GPU drawing 287 W read
  "287.0". It says watts now, as its alerts always did.
- **Switching the Dashboard between 6 hours, 24 hours and 7 days was slow**
  on a large network: 1.1 seconds for a day and 3 seconds for a week at
  30,000 entities, on nearly every switch. The lists can only change when
  the hourly rollup moves, but the answer was thrown away after a minute.
  It is now kept until the rollup moves, and once anyone has opened the
  Dashboard the other windows are computed in the background, and again
  after each rollup - so a switch takes a few milliseconds. The first open
  after a restart still computes its window.
- **The Alerts list took most of a second to fetch at scale**, on every
  10-second refresh of every open page: 850 ms with 1,958 open alerts at
  30,000 entities. PostgreSQL was compiling the query to machine code (its
  JIT) for 730 ms to run it in 24 ms, because checks for maintenance
  windows, notify policies and group alerts made the query look expensive
  to the planner. It now answers in about 60 ms. JIT is turned off for the
  connections that run short, frequent queries (the page, alerting,
  notifications, polling, ingest) and left on for the Dashboard, reports
  and the hourly rollup, which measured faster with it. The same compile
  cost was hitting the notification queues at that scale, and would have
  eventually made the Alerts page time out as alerts grew.
- **A board's add, drop and rebuild buttons never worked.** The boards
  list has shown drift (devices missing from a group board, or moved away)
  with a button for each fix since 0.1.0-alpha.1, and every one answered
  "not found": the page sent its request as a GET with no body, and the
  route only answers a POST. The server side was right all along. A new
  check refuses that mistake anywhere in the page. Found adding three
  ping-only devices to a network with an all-devices board.
- **nodemailer 10.0.12**, from 9.1.1, for a moderate advisory
  (GHSA-6vj9-mwq6-2f5v: a process-wide DNS cache reusing one mail server's
  TLS name for another; RSCanvas talks to one relay, so it was not exposed).
  The new version also stops a bare CR ending a message early at a
  receiver that reads it as a line end (SMTP smuggling). Email was drilled
  again in every security mode against a real server before release.
- **A binary trap varbind was stored as mangled text** in the message's raw
  record. It is kept as hex, as the message text always showed it.
- **Syslog from a sender that names no host was nobody's.** A MikroTik with
  its remote logging action at the default sends bare text with no syslog
  header, so its messages were stored with an empty host: the Logs page's
  host column was blank, `host:` could not find them, and an event rule
  firing on one raised its alert against the bare address, outside the
  device's maintenance window and notify policy. A message that names
  no host now takes the name of the device at its source address, when
  exactly one device has it, as traps do since 0.1.0-alpha.3. A message
  that names its host keeps it.

## 0.1.0-alpha.3 - 2026-09-28

The third alpha: backup and restore, an uninstall, burn-in guards for the
wall, and the fixes from ten drills run on clean servers before release -
reboots and power loss, a database outage, no internet, a real SNMP agent,
notifications, the live server's surface, SIGTERM, a full disk, sizing, and
a new user's first fifteen minutes. Neither earlier alpha could be built
from its own instructions outside this project's own workstation; this one
can, on Linux or Windows.

### Upgrading

Unpack the bundle over the install and re-run the installer, as `INSTALL.md`
section 4 describes (`sudo tar`, then `sudo ./rscanvas-setup.sh`). There is
no schema change. Take a backup first; `rscanvas-backup.sh` is new in this
bundle. Reload open browser tabs afterwards.

- **Retention on an existing install stays as it was, which was a dry run.**
  After upgrading, the health page turns red once the dry run is keeping
  data past its keep date, and says so. Set `RETENTION_DRY_RUN=0` in
  `/etc/rscanvas/rscanvas.env` and restart the service; the next hourly run
  drops what is past its date. New installs have retention on.
- The installer keeps the database name, ports, service user and directory
  the install already uses. An upgrade with no flags no longer resets them.
- The installer gives PostgreSQL a restart-on-failure policy (a systemd
  drop-in), so it returns by itself after a full disk is cleared.

### New

- **Backup and restore**: `rscanvas-backup.sh`, beside the installer. One
  file holds the database and `/etc/rscanvas` (with `RSCANVAS_SECRET`, without
  which stored SNMP credentials cannot be read), taken while the service
  runs. Raw samples and messages are left out unless `--full`; the hourly
  rollup always travels. Every table is counted inside the snapshot the dump
  comes from, and the dump is refused if it does not match. `--test` proves
  a backup restores without touching anything live. `--restore` sets the
  current database and configuration aside rather than deleting them,
  compares the restore row for row, and re-runs the installer. Drilled
  across two machines; INSTALL.md section 5 has the procedure.
- **Uninstall**: `rscanvas-setup.sh --uninstall` removes the service, the
  application, node's port capability and the kernel buffer setting, and
  keeps the database, its roles, `/etc/rscanvas` and the service account, so
  installing again resumes where it left off. `--uninstall --purge` removes
  those too, after you type the database name. Neither touches backups or
  the shared packages. The application directory is removed only if it
  holds an RSCanvas install and is not a git checkout. INSTALL.md section 6.

- **Burn-in guards on the wall**, both in its settings panel and both as
  address-bar parameters under the Canvas Suite kiosk's names, so a kiosk URL
  carries across:
  - **Theme rotation** (`?themes=`, `?themeInterval=`, `?themeOrder=`), which
    existed but only for someone who knew the parameters. Rotate every theme
    or one group (Paper, Warm, Cool, Night, Screen), in order or shuffled,
    every 1 to 60 minutes; 5 minutes unless told otherwise. A mixed list
    such as `?themes=night,blueprint` works item by item.
  - **Screen shift** (`?shift=`, `?shiftInterval=`): every few minutes the
    whole wall jumps to a random offset within a few pixels, so tile
    outlines and the header's edge never sit on the same line of pixels for
    long. A margin that wide is kept clear, so nothing is ever cut off. Off
    unless asked; with it off the wall renders exactly as before.

### Fixed

- **A second agent on the same address could not be added.** The probe
  table called a host "already known" when any device had its address,
  whatever the port, and greyed the row out: 198.18.50.2 on port 16100 went
  in, and 16101 on the same address could not. A device is now its address
  and port together. The same table also called a device "already known"
  when another address already used the name it reports; it now says
  "name taken", names the device that owns it, and takes a name of its own.
  Found in the operator's first-15-minutes walkthrough of this release.
- **The install steps extracted the bundle without `sudo`** into the
  directory the step before had created as root, so the documented command
  failed. INSTALL.md, the README, the installer's own hint and the bundle
  builder's printout now all say `sudo tar`.
- **Retention never deleted anything on an installed box.** The application
  defaults to a dry run, and the installer never turned it off: every box
  installed the documented way kept everything and would have grown until
  its disk was full, with the health page green. New installs now get
  retention on (raw samples 14 days, messages 30, the hourly rollup kept).
  Existing installs keep their setting. The health page now turns red when a
  dry run is keeping data past its keep date, and says how to switch it.
- **A database outage was invisible to monitoring.** With PostgreSQL stopped
  for three minutes, `/api/health/work`, the status a monitor polls, answered
  200 throughout, because the collector was still polling on time. It now
  answers 503 once the database has refused the alert scan, or ingest's
  writes, for a minute, and says for how long, why, and how many messages
  are held.
- **Upgrades and restores on an air-gapped box looked hung.** Re-running
  the installer always refreshed the package lists; where outbound traffic
  is silently dropped, that sat for over three minutes with no output before
  carrying on. When everything it needs is already installed, the installer
  no longer contacts the package mirrors at all: an offline upgrade took 10
  seconds, and an offline backup and restore 11.
- **Traps lost their identity, and their device.** Drilled with a real
  net-snmp agent sending to an installed box:
  - A v1 trap was stored as its varbinds alone, without the enterprise,
    generic and specific numbers that say which trap it is, so no rule could
    tell a UPS's "on battery" from its "battery restored". They are kept now.
  - Standard traps are named (linkDown, coldStart and so on), with their
    trap OID, and a v1 trap carries the same OID as its v2 equivalent.
  - A trap's alert was attached to its bare source address, so the device's
    maintenance window and notify policy did not apply to it. It now belongs
    to the device at that address.
  - The varbinds follow as before, so existing rules still match. An open
    trap alert keyed by address will age out, and the next one is keyed by
    the device.
- **RFC 5424 syslog from rsyslog kept a leading space** in every message,
  so a rule anchored at the start matched a line forwarded one way and not
  the other.
- **A wrong v2c community read only "Request timed out"**, the same as a
  dead device. The message now says it also fits a wrong community, as the
  SNMPv3 messages already did for keys. Changing a device's credential was
  also drilled live, wrong and back: down within one poll, up at the next.
- **INSTALL.md now says what hardware to use, measured.** A 4-vCPU, 4 GB
  virtual machine polled the full 30,000-entity test fleet with most of its
  CPU and memory to spare. Disk is what to size, and the guide gives the
  cost of each kind of data.
- **After a full disk, PostgreSQL stayed down until someone started it.**
  With the disk full, PostgreSQL stops, correctly, and RSCanvas holds
  incoming messages in memory. But freeing the space brought nothing back:
  the distribution's unit does not restart it. The installer now gives it a
  restart-on-failure policy, and it came back by itself within 10 seconds
  of the space returning. Uninstall removes the policy.
- **A brand-new install showed red health for its first hour**, because
  the hourly rollup cannot run before the first complete hour. It is green
  until the first pass is due.
- **A malformed request could rewrite a board.** Three board settings routes
  read a body they could not parse as an empty one, and acted on it: a
  truncated request turned a glance-grid board into a drawn one and erased
  the group it was generated from. Every route now refuses a body it cannot
  read. Found by a new sweep of the live server (`tools/live-surface.mjs`),
  which also fixed:
  - a NUL character in a parameter or body, and a numeric id too large for
    the database, each answering 500 instead of 400/404;
  - a fractional `history` count reaching the database as a query limit;
  - log export checking its parameters before checking you may export, so
    a signed-out caller learned which parameters it wanted.

  Signed out, every route now answers 401 or 403, apart from the five
  documented public ones.
- **A notification channel could fail every delivery with health green.**
  Email pointed at a relay that could not do the STARTTLS it requires
  refused every alert (correctly: it never falls back to plaintext), and the
  health status stayed ok. After three failures in a row the health page now
  turns red, naming the channel and when it last delivered.
- **The device-down alert said "unreachable or powered off"** of a box that
  still answered ping, and used "status feed", a term from Canvas Suite.
  It now says the device is not answering SNMP polls, and how the ping
  column tells a dead agent from a dead box.
- **A database outage flooded the log.** Ingest kept every message through
  the outage and wrote them all within seconds of the database returning,
  but it retried once per arriving message and logged each failure: 8,701
  lines in three minutes. Retries now back off to one every 2 seconds, and
  the log says so a handful of times and once more when it recovers.
- **Building a bundle from the repository, as INSTALL.md described it, did
  not work** for anyone outside this project's own Windows workstation. Found
  by building both public alphas the documented way on a Linux machine and
  in a fresh Windows clone, then trying the bundles on a clean server:
  - The dependency step was missing: a fresh clone has no `node_modules`,
    the build failed at the archive step and left a partial file with the
    bundle's name. INSTALL.md now says `npm ci` first, and the builder says
    so itself.
  - On Linux the builder's own verification failed every bundle: a pipe
    check reported every file missing once the file list outgrew the pipe.
  - Git for Windows' default settings gave a fresh clone Windows line
    endings, and the installer built from it failed on Linux with
    `'bash\r': No such file or directory`, even though the build had
    passed. The repository now pins Unix line endings, and the builder
    refuses a script that has Windows ones.
  - The installer arrived non-executable from a Linux clone (see below),
    and the bundle's manifest readable only by root.
- **Upgrading was drilled from 0.1.0-alpha.1 through alpha.2 to this
  release** on a clean server, the way INSTALL.md describes it. Every
  setting, account, device, board and display token came through exactly,
  and no table lost a row.
- **Re-running the installer forgot the flags it was installed with.** An
  upgrade as INSTALL.md describes it (no flags) reset `--db`, `--http-port`,
  `--high-ports` and `--user` to their defaults: a box installed with `--db`
  came back healthy on a new, empty database. They are now kept from the
  existing install unless given again, as `--tls` already was.
- **The installer was not executable in git**, so a bundle built from a
  Linux clone would have answered `sudo ./rscanvas-setup.sh` with "command
  not found". The bundle builder now refuses a bundle where it is not.
- **The wall's "NOT UPDATING" banner was hidden behind the tiles** on glance
  grid boards: the first row painted over it and only slivers of red showed.
  It now sits above the board, as does the "shapes pulled in" note. The
  wall's window title now reads "RSCanvas Wall".
- **The wall no longer overwrites the app's saved theme** in the browser it
  runs in. A rotating wall used to save each palette in turn, so the next
  person to open the app on that machine inherited whatever the wall showed.

## 0.1.0-alpha.2 - 2026-09-26

The second alpha: the collector's stalls at the design ceiling found and
fixed, syslog and trap ingest measured and raised, and a round of the
operator's own usability requests, including a Dashboard.

### New

- **Dashboard**, the page every sign-in lands on: open alerts first (active,
  pending and clearing), then the top 10 interfaces by traffic received and
  sent and by errors and discards, and the top 10 CPU and memory, over 6
  hours, 24 hours or 7 days. Each row shows its change against the window
  before, per hour of data on each side, and opens the device on that
  interface's or sensor's chart.
- **Interface traffic report**: pick interfaces from any devices and a period
  in your own time zone; get GB in and out per day, the peak each way, and
  the share of each day the samples covered, with a total per interface - on
  the page or as CSV. Checked against the raw samples: 0.011% apart.
- **Device mute**: nothing on a muted device raises - down, interfaces,
  sensors - from its page or for a selection on the device list. Operators
  and admins can mute.
- **Per-interface mute**, and the rule that governs each interface shown on
  its row.
- **Controls follow the role.** The page asks the server what the signed-in
  role may do and shows only those controls: viewers no longer meet forms
  the server refuses, and operators get the ones they were always allowed.
- **My account**: everyone can change their own password (the current one
  is required; your other sessions are signed out). Click your name.
- **Device page**: transient and muted as badges beside the name, location
  and application on the same line, and the edit controls folded behind
  Modify. Ping-only devices open on their latency chart.
- **Device list**: a sensors column beside interfaces (each counts only what
  its header says), and a transient device reads "transient" in its status,
  green present and red away.
- **System tab**: every section folds to its header, keeping its summary.
  The syslog and trap alert rules moved here, named for what they do, and
  operators can read them.
- **Logs** opens on the 50 newest messages until you search.
- The Canvas Suite mark as the favicon and header logo, with a real
  `favicon.ico` so Firefox shows it too.

### Fixed

- **The collector thread's stalls at 30,000 entities.** Database rows went to
  the socket one at a time, two writes each, and a timing summary was sorted
  four times a second; the health page read red at the design ceiling. Now
  under one stall in five minutes, health green. Garbage collection was
  measured and ruled out.
- **Ingest throughput.** Message rows had the same one-at-a-time shape; in
  64 KB chunks the lab box takes about 16,400 syslog or 13,700 trap messages a
  second, a fifth more, and the ingest thread no longer stalls under load.
- **Kernel drops under load.** The installer now persists a 16 MB UDP receive
  buffer cap, and the trap socket is sized like the syslog one; without them
  a burst was dropped by the kernel before the application saw it.
- **Message text was trigram-indexed twice**, which cost about a fifth of
  the write ceiling and 108 bytes a message. The duplicate is dropped on
  upgrade.
- **A flush timer firing during a running flush** could leave the last rows
  of a burst in memory until more traffic arrived.
- **Upgrading a TLS install** by the documented steps locked the service out
  of its own certificate.
- **Two devices onboarded at once** could race for the same short code.
- **Table rows out of line** wherever a badge sat beside other content in a
  cell (the device list's transient rows among them).
- **Chart and back navigation**: a chart no longer follows you to the next
  device, and Back sits beside Add device.
- nodemailer 9.1.1 (a high-severity advisory), and the bundle's audit step
  now refuses a bundle with one instead of reading it as "offline".

### Upgrading

Unpack the bundle over the install and re-run `rscanvas-setup.sh`, as
`INSTALL.md` describes. The schema step adds one column and, with the
installer's `--with-retention`, drops the duplicate index (under a 10-second
lock timeout, so it waits rather than stalls ingest). Reload open browser
tabs afterwards.

## 0.1.0-alpha.1 - 2026-09-15

The first public alpha.
