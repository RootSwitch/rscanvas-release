'use strict';
// Multi-agent SNMP fleet for scale testing SNMPCanvas.
//
// Runs FLEET_SIZE fake devices in ONE process, on consecutive UDP ports, so a
// few hundred targets cost one node process instead of a few hundred VMs. The
// shape of each device is a knob, because entities-per-device drives the sample
// rate as hard as device count does: one 48-port switch with 8 filesystems is
// 56 tracked entities, so twenty of those outweigh two hundred trivial hosts.
//
//   FLEET_SIZE=50 IFACES_PER=24 node mock-fleet.js
//
// Env:
//   FLEET_SIZE    devices to serve            (default 25)
//   BASE_PORT     first UDP port              (default 16100)
//   INDEX_OFFSET  first device INDEX to serve (default 0); device i always
//                 answers on BASE_PORT+i as the same device, so one fleet can be
//                 split across processes: FLEET_SIZE=100 INDEX_OFFSET=100 serves
//                 exactly what a single 400-device process served on 16200-16299
//   IFACES_PER    interfaces per device       (default 8)
//   STORAGE_PER   filesystems per device      (default 3)
//   STORAGE_SWAP  1 serves the disks at their indexes in REVERSE order - a
//                 reboot that mounted them the other way round, as net-snmp
//                 numbers mounts in mount order (2026-10-22: a production
//                 GPU server traded /mnt/models and /boot/efi this way).
//                 Restart a mock with it to drill the re-pin (default 0)
//   STORAGE_REPLACE  1 serves the LAST disk's index under a new name,
//                 /mnt/replaced - a filesystem replaced where another was,
//                 its old name gone. Restart a mock with it to drill the
//                 re-pin's parking (2026-10-30, rule 3) (default 0)
//   CPUS_PER      processors per device       (default 2)
//   DEAD_PCT      percent of the port range left UNBOUND (default 10)
//   TICK_MS       counter movement interval   (default 5000)
//   RENAME_PCT    percent of interfaces whose ifName/ifDescr differ (default 0)
//   RESPONSE_MS   slowest device's reply time in ms; the fleet is spread
//                 deterministically across 0..RESPONSE_MS   (default 0 = instant)
//   STALL_MS      EVERY device answers every request after exactly this long,
//                 overriding RESPONSE_MS - the broken agent that answers just
//                 inside the timeout, which the poll's deadline exists for
//                 (beta list S6, 2026-10-31)                 (default 0 = off)
//   GROW_EVERY_S / GROW_BY   every GROW_EVERY_S seconds each device serves
//                 GROW_BY more interfaces at climbing indexes - churning
//                 tunnels, or an agent that means harm; the device's interface
//                 cap exists for it (beta list S6)            (default 0 = off)
//   LASTCHANGE    how each device keeps ifLastChange (SLICE-LINK-BOUNCE-PLAN):
//                   honest  sysUpTime at the port's last change (the default)
//                   zero    served, and 0 for ever - an agent that does not
//                           keep it
//                   none    the column is not served at all
//                   now     reads the current sysUpTime on every tick - a
//                           runaway agent whose value moves without the port
//                           changing
//   BOUNCE_EVERY_S / BOUNCE_MS / BOUNCE_IF / BOUNCE_DEVICES   every
//                 BOUNCE_EVERY_S seconds the first BOUNCE_DEVICES live devices
//                 take interface BOUNCE_IF down for BOUNCE_MS and bring it
//                 back - a link that bounces BETWEEN two polls when BOUNCE_MS
//                 is shorter than the poll interval, an ordinary outage when
//                 it is longer. Each is printed with its two times, the
//                 answer key the record is checked against. In `zero` and
//                 `none` the port still goes down and up; only the agent's
//                 memory of it differs.  (default 0 = off, 3000, 1, 1)
//   STRADDLE_EVERY_S   a port that changes WHILE A POLL IS READING IT. Every
//                 STRADDLE_EVERY_S seconds, interface BOUNCE_IF of the first
//                 BOUNCE_DEVICES live devices changes state - up to down, or
//                 back - at the instant its ifOperStatus has been answered:
//                 the reader has the old state, and reads the new
//                 ifLastChange a moment later in the same walk. One change,
//                 which a reader that trusts the pair records as a bounce
//                 and then as a change with no time. Each is printed, the
//                 answer key. Give it a multiple of the poll interval and a
//                 single reader. It straddles a reader that walks the status
//                 columns in ONE walk; one that walks them a column at a
//                 time is answered the port's state first as the overrun of
//                 its admin walk, so the change comes before the state it
//                 keeps, and it reads both new.         (default 0 = off)
//   DISCARD_FILE / DISCARD_IF / DISCARD_DEVICES   a port whose traffic and
//                 discards are SET, for the discards rule (which judges a
//                 port's discards against the traffic it moved). While
//                 DISCARD_FILE holds four numbers - megabits a second in,
//                 discards a second in, megabits a second out, discards a
//                 second out - interface DISCARD_IF of the first
//                 DISCARD_DEVICES live devices moves exactly those, with no
//                 jitter; the file is read every tick, so a drill writes it
//                 and removes it. Absent or unreadable: the port is as any
//                 other.                       (default none, 1, 1)
//   PORT_FILE / PORT_IF / PORT_DEVICES   a port whose speed, state,
//                 description and name are SET, for the record of what a
//                 port was. While PORT_FILE holds lines of key=value -
//                 speed=<megabits a second>, oper=up|down, alias=<text>,
//                 name=<text>, any of them - interface PORT_IF of the first
//                 PORT_DEVICES live devices reports those, and what a line
//                 does not name stays as the port was built. The file is
//                 read every tick; removing it puts the port back. A port
//                 taken down stops counting, and (LASTCHANGE honest) its
//                 ifLastChange moves with its state. Its traffic keeps its
//                 SHARE of the speed it reports, as a link that came up
//                 slower carries less; a line traffic=built keeps the rate
//                 it was built with instead - a port that reports 1 Gbit/s
//                 and moves 2, which is an adapter whose speed is a number
//                 its host made up.                     (default none, 1, 1)
//   NO_HC_DEVICES / NO_HC_IF   agents without 64-bit octet counters. The first
//                 NO_HC_DEVICES live devices serve no ifHCInOctets or
//                 ifHCOutOctets at all - a legacy agent, read by its 32-bit
//                 counters. NO_HC_IF=n instead leaves interface n alone
//                 without them on those devices (its ifXTable row is not
//                 served): a wired port with, a Wi-Fi adapter without. The
//                 poll asks for the 32-bit columns only for such devices.
//                                                    (default 0 = none, 0)
//   BULK_MAX / BULK_MAX_DEVICES   the first BULK_MAX_DEVICES live devices
//                 answer NO GetBulk that asks for more than BULK_MAX rows -
//                 silence, as from an agent or a path that cannot carry the
//                 larger reply. The poll's one walk across the status columns
//                 asks 48; with BULK_MAX=20 it times out on those devices
//                 and the poll must read the columns singly instead.
//                                                    (default 0 = off, 1)
//   TEMPS_PER     LM-SENSORS temperature rows per device    (default 0 = none)
//   SENSOR_MODE   how sensor values move over time         (default 'drift')
//                   drift  wander inside a band that never crosses a default
//                          threshold - the boring, healthy fleet
//                   step   SENSOR_STEP_PCT percent of sensors JUMP by a large
//                          fixed amount at SENSOR_STEP_AFTER_S seconds after
//                          boot and STAY there - the dead-fan case
//                   flap   SENSOR_FLAP_PCT percent of sensors oscillate across
//                          the default warn threshold every few ticks - the
//                          raise/clear churn case
//   SENSOR_STEP_PCT / SENSOR_FLAP_PCT   which fraction of sensors misbehave
//                                       (default 10)
//   SENSOR_STEP_AFTER_S                 seconds after boot before the step
//                                       (default 300)
//   SENSOR_STEP_C                       how far a step jumps, in C (default
//                                       30, the dead fan; 5 is a closet whose
//                                       AC failed, every sensor in it at once)
//   TEMP_NAMES    comma-separated names for the temperature rows, cycled
//                 (default coretemp's "Core N"). Change from normal (slice 65)
//                 decides by name which sensors follow the room, and every
//                 coretemp core follows work - so a fleet that is to exercise
//                 it serves names like SYSTIN or mlx5-pci-0100:sensor0.
//   FANS_PER      fans per device, served as NET-SNMP extend rows named
//                 fan-<name> - the way an agent owner publishes one, and so
//                 vendor-free (default 0 = none). Spinning at 3800..4200 rpm.
//   FAN_NAMES     comma-separated names for them, cycled (default ChassisN);
//                 no spaces, as an extend's name has none
//   FAN_PARK      names that read 0 throughout - a graphics card's fan,
//                 parked while the card is idle (default none)
//   FAN_STOP      names that STOP (read 0) at FAN_STOP_AFTER_S seconds after
//                 boot and turn again at FAN_START_AFTER_S, 0 = never - the
//                 dead fan the stopped-fan alert exists for (default none)
//   MOCK_ROUTEROS=1   every device answers as a MikroTik (slice 66's identity
//                 read): sysObjectID 14988.1, sysDescr "RouterOS <board>", and
//                 MIKROTIK-MIB's version, RouterBOOT and board scalars.
//   ROS_BOARD / ROS_VERSION / ROS_FIRMWARE   the board, RouterOS version and
//                 installed RouterBOOT (default CRS354-48G-4S+2Q+, 7.20.6, 7.7);
//                 the RouterBOOT on offer is ROS_VERSION, as on a real one
//   ROS_DESCR_VERSION=1   sysDescr carries the version too, as RouterOS 7.2x
//                 does: "RouterOS <board> <version> (stable)". Restart the
//                 mock with new values to stage an upgrade.
//   ROS_SERIAL    its serial number (mtxrSerialNumber, slice 78); default
//                 "HLAB" and the port, twelve characters like a real one's.
//                 Restart the mock with another to stage a replaced unit.
//   SHIFT_INDEXES N   every ifIndex is offset by N while ifName stays put -
//                     a PCIe re-enumeration. Seed a fleet at 0, restart at N:
//                     Gi0/1 that was ifIndex 1 now arrives on ifIndex 1+N.
//                     The OPPOSITE of RENAME_PCT (same index, new name), and
//                     the case where an index-only poller splices one port's
//                     history onto another. (default 0)
//
// WHY THE SENSOR KNOBS EXIST. For three weeks the soak's cpu jittered inside
// 2..27%, storage sat at a constant 16% and 38%, RAM at 38%, and there was no
// temperature at all - so no sensor value in the fleet could ever cross a
// default threshold, and every threshold rule for cpu/mem/disk/temp got its
// first exercise on a real estate, where the first thing it produced was three
// classes of false positive. A fleet that cannot alarm is a fleet that cannot
// test alerting. These knobs make the alert machine's raise, clear, flap and
// device-down-freeze paths reachable at 400 devices, and give the two-window
// step detector something with a KNOWN onset to be measured against.
//
// RENAME_PCT exists to exercise SNMPCanvas's `stale` flag, which nothing else
// in this harness can reach. Seed a fleet at 0, then restart at N: the same
// ifIndexes come back under new names, which is exactly what a module swap or
// a reindex-on-reboot looks like from the poller's side.
//
// DEAD_PCT is the important one. A fleet of uniformly healthy clones is an
// optimistic fiction: real estates always contain boxes that are powered off or
// firewalled, and those cost a full SNMP timeout per poll while holding one of
// the poller's few concurrency slots. Leaving ports unbound reproduces that
// exactly - the socket simply never answers.

const snmp = require('net-snmp');

const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const SIZE     = int(process.env.FLEET_SIZE, 25);
// SHARDING (2026-09-23, the lab-1/lab-3 A/B). One node process answering for 450
// devices is ONE queue, and real devices never share one: every agent answers
// for itself. On a 4-core N150 the single process saturated in bursts and HEAD
// polls - a few more requests each - waited on it, which read as the product
// being five times slower. Splitting by index keeps every device identical
// (sysName, interfaces, dead ports are all functions of i) while giving each
// shard its own event loop.
const OFFSET   = int(process.env.INDEX_OFFSET, 0);
const BASE     = int(process.env.BASE_PORT, 16100);
const IFACES   = int(process.env.IFACES_PER, 8);
const STORES   = int(process.env.STORAGE_PER, 3);
const STORAGE_SWAP = process.env.STORAGE_SWAP === '1';
const STORAGE_REPLACE = process.env.STORAGE_REPLACE === '1';
const CPUS     = int(process.env.CPUS_PER, 2);
const DEAD_PCT = int(process.env.DEAD_PCT, 10);
const TICK_MS  = int(process.env.TICK_MS, 5000);
const RENAME_PCT = int(process.env.RENAME_PCT, 0);
const RESPONSE_MS = int(process.env.RESPONSE_MS, 0);
const STALL_MS = int(process.env.STALL_MS, 0);
const GROW_EVERY_S = int(process.env.GROW_EVERY_S, 0);
const GROW_BY = int(process.env.GROW_BY, 0);
const SHIFT    = int(process.env.SHIFT_INDEXES, 0);
const LASTCHANGE = (process.env.LASTCHANGE || 'honest').toLowerCase();
const NO_HC_DEVICES = int(process.env.NO_HC_DEVICES, 0);
const NO_HC_IF = int(process.env.NO_HC_IF, 0);
const BULK_MAX = int(process.env.BULK_MAX, 0);
const BULK_MAX_DEVICES = int(process.env.BULK_MAX_DEVICES, 1);
const BOUNCE_EVERY_S = int(process.env.BOUNCE_EVERY_S, 0);
const BOUNCE_MS = int(process.env.BOUNCE_MS, 3000);
const BOUNCE_IF = int(process.env.BOUNCE_IF, 1);
const BOUNCE_DEVICES = int(process.env.BOUNCE_DEVICES, 1);
const STRADDLE_EVERY_S = int(process.env.STRADDLE_EVERY_S, 0);
const DISCARD_FILE = process.env.DISCARD_FILE || '';
const DISCARD_IF = int(process.env.DISCARD_IF, 1);
const DISCARD_DEVICES = int(process.env.DISCARD_DEVICES, 1);
const PORT_FILE = process.env.PORT_FILE || '';
const PORT_IF = int(process.env.PORT_IF, 1);
const PORT_DEVICES = int(process.env.PORT_DEVICES, 1);
/** PORT_FILE's lines as an object, {} when there is no file or nothing in it. */
function portPlan() {
    if (PORT_FILE === '') return {};
    try {
        const out = {};
        for (const line of require('fs').readFileSync(PORT_FILE, 'utf8').split(/\r?\n/)) {
            const m = /^(speed|oper|alias|name|traffic)=(.*)$/.exec(line.trim());
            if (m) out[m[1]] = m[2];
        }
        return out;
    } catch { return {}; }
}
/** Make the set port report what PORT_FILE says, or what it was built with. */
function applyPortPlan(d, plan, now) {
    const i = d.ifaces.find((x) => x.idx === PORT_IF + SHIFT);
    if (!i || i.name0 === undefined) return;
    const mbps = plan.speed !== undefined && Number.isFinite(Number(plan.speed)) ? Number(plan.speed) : i.mbps;
    const oper = plan.oper === 'down' ? 2 : plan.oper === 'up' ? 1 : i.oper0;
    const alias = plan.alias !== undefined ? plan.alias : i.alias0;
    const name = plan.name !== undefined && plan.name !== '' ? plan.name : i.name0;
    // What it counts at: its share of the speed it reports, or (traffic=built)
    // of the speed it was built with whatever it reports.
    const rateMbps = plan.traffic === 'built' ? i.mbps : mbps;
    const key = `${mbps}|${oper}|${alias}|${name}|${rateMbps}`;
    if (i.portKey === key) return;
    i.portKey = key;
    i.rateMbps = rateMbps;
    d.mib.setTableSingleCell('ifTable', 5, [i.idx], Math.min(mbps * 1e6, 4294967295));
    if (i.hasX) {
        d.mib.setTableSingleCell('ifXTable', 1, [i.idx], name);
        d.mib.setTableSingleCell('ifXTable', 15, [i.idx], mbps);
        d.mib.setTableSingleCell('ifXTable', 18, [i.idx], alias);
    }
    if (oper !== i.oper) {
        i.oper = oper;
        d.mib.setTableSingleCell('ifTable', 8, [i.idx], oper);
        if (LASTCHANGE === 'honest') d.mib.setTableSingleCell('ifTable', 9, [i.idx], d.ticksAt(now));
    }
    console.log(`port: ifIndex ${i.idx} now speed ${mbps} Mb/s, ${oper === 1 ? 'up' : 'down'}, alias ${JSON.stringify(alias)}, name ${JSON.stringify(name)}`
        + `${rateMbps !== mbps ? `, counting as a ${rateMbps} Mb/s port` : ''} at ${new Date(now).toISOString().slice(11, 23)}Z`);
}
/** The four numbers of DISCARD_FILE, or null: Mb/s in, discards/s in, Mb/s out, discards/s out. */
function discardPlan() {
    if (DISCARD_FILE === '') return null;
    try {
        const p = require('fs').readFileSync(DISCARD_FILE, 'utf8').trim().split(/\s+/).map(Number);
        return p.length === 4 && p.every((x) => Number.isFinite(x) && x >= 0) ? p : null;
    } catch { return null; }
}
const TEMPS    = int(process.env.TEMPS_PER, 0);
const SENSOR_MODE = (process.env.SENSOR_MODE || 'drift').toLowerCase();
const STEP_PCT = int(process.env.SENSOR_STEP_PCT, 10);
const FLAP_PCT = int(process.env.SENSOR_FLAP_PCT, 10);
const STEP_AFTER_MS = int(process.env.SENSOR_STEP_AFTER_S, 300) * 1000;
const STEP_C = int(process.env.SENSOR_STEP_C, 30);
const TEMP_NAMES = (process.env.TEMP_NAMES || '').split(',').map((x) => x.trim()).filter((x) => x !== '');
const FANS     = int(process.env.FANS_PER, 0);
const names    = (v) => (v || '').split(',').map((x) => x.trim()).filter((x) => x !== '');
const FAN_NAMES = names(process.env.FAN_NAMES);
const FAN_PARK = new Set(names(process.env.FAN_PARK));
const FAN_STOP = new Set(names(process.env.FAN_STOP));
const FAN_STOP_AFTER_MS = int(process.env.FAN_STOP_AFTER_S, 0) * 1000;
const FAN_START_AFTER_MS = int(process.env.FAN_START_AFTER_S, 0) * 1000;
const ROS = process.env.MOCK_ROUTEROS === '1';
const ROS_BOARD = process.env.ROS_BOARD || 'CRS354-48G-4S+2Q+';
const ROS_VERSION = process.env.ROS_VERSION || '7.20.6';
const ROS_FIRMWARE = process.env.ROS_FIRMWARE || '7.7';
const ROS_DESCR_VERSION = process.env.ROS_DESCR_VERSION === '1';
const ROS_SERIAL = process.env.ROS_SERIAL || '';
if (!['drift', 'step', 'flap'].includes(SENSOR_MODE)) {
    console.error(`SENSOR_MODE must be drift, step or flap - got ${JSON.stringify(SENSOR_MODE)}`);
    process.exit(2);
}

// MOCK_EVIL: serve hostile strings from the DEVICE-CONTROLLED fields, so the
// XSS invariant can be tested end to end instead of asserted. Ported in spirit
// from SNMPCanvas's mock-agent MOCK_EVIL=1: the fields an operator never types
// (sysName, ifName, ifAlias, ifDescr, sysLocation) are exactly the ones an
// attacker who owns a device CAN set, and they land in HTML, JSON and CSV. A
// leading `=` is the CSV-formula payload; the rest are markup and a quote
// breakout. Applied to the first device only (i === 0) so the rest of the
// fleet stays measurable - one poisoned agent is all a round-trip test needs,
// and a whole poisoned fleet would drown the throughput numbers.
const EVIL = process.env.MOCK_EVIL === '1';
const EVIL_STRINGS = {
    // Each names the sink it targets, so a failure points at the fix.
    sysName:     '<script>alert(1)</script>evil-node',       // HTML: script tag
    sysLocation: 'Rack " onmouseover="alert(2)',             // HTML: attribute breakout
    ifName:      '"><img src=x onerror=alert(3)>',           // HTML: tag-then-event
    ifAlias:     '=cmd|&#39;/c calc&#39;!A1',                // CSV: leading-= formula
    ifDescr:     "'; DROP TABLE messages; --",               // SQL-shaped (must survive as literal text)
};

const OT = snmp.ObjectType;
const RO = snmp.MaxAccess['read-only'];
const c64 = (big) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(big)); return b; };

// Deterministic dead set, so a re-run reproduces the same fleet: every Nth port
// is left unbound rather than picking at random.
const deadEvery = DEAD_PCT > 0 ? Math.max(2, Math.round(100 / DEAD_PCT)) : 0;
const isDead = (i) => deadEvery > 0 && i % deadEvery === deadEvery - 1;

const devices = [];   // { port, mib, ifaces:[{idx,mbps,util,oper}], counters:Map, bootMs }
// THE STEP CLOCK IS THE FLEET'S, NOT EACH DEVICE'S. bootMs is backdated per
// device by i minutes so sysUpTime staggers realistically - which meant the
// step's "seconds since boot" was already past its threshold at the first tick
// for every device with i >= STEP_AFTER_S/60. On a 100-device fleet with a
// 600s step, 38 of 40 chosen sensors were hot from their FIRST sample and the
// detector, correctly, saw no step in them. A one-device test could not show
// this because device 0 is not backdated. Measured 2026-08-18.
const FLEET_START_MS = Date.now();

function buildDevice(i) {
    const port = BASE + i;
    // Backdated a minute a device, so sysUpTime staggers realistically.
    const bootMs = Date.now() - (i * 60000);
    const ticksAt = (ms) => Math.floor((ms - bootMs) / 10) % 4294967296;
    // No 64-bit octet counters on this device: on every interface, or on one.
    const legacy = devices.length < NO_HC_DEVICES;
    const noHcAll = legacy && NO_HC_IF === 0;
    const noHcIf = legacy ? NO_HC_IF : 0;
    const agent = snmp.createAgent({ port, disableAuthorization: false }, (err) => {
        if (err) console.error(`agent ${port}: ${err.message}`);
    });
    const auth = agent.getAuthorizer();
    auth.addCommunity('public');
    const mib = agent.getMib();
    // AN AGENT THAT CANNOT CARRY A LARGE REPLY: no answer at all to a
    // GetBulk asking for more than BULK_MAX rows. Decided when the request
    // arrives, by how many devices this process has built so far.
    if (BULK_MAX > 0 && devices.length < BULK_MAX_DEVICES) {
        const answer = agent.getBulkRequest.bind(agent);
        agent.getBulkRequest = (socket, message, rinfo) => {
            if ((message.pdu.maxRepetitions || 0) > BULK_MAX) return;
            answer(socket, message, rinfo);
        };
    }

    // How long THIS device takes to answer a request. Every measurement before
    // this knob existed used agents replying in under a millisecond - i.e. a
    // fleet made entirely of Catalyst-class kit, which is not an estate anyone
    // owns. Real agents differ by orders of magnitude: a switch with a real CPU
    // answers instantly, a PDU is a microcontroller, and a BMC is famously the
    // slowest thing in the rack. Since the poll loop's ceiling is slot-SECONDS,
    // response time multiplies straight into capacity.
    //
    // Spread deterministically across 0..RESPONSE_MS so the fleet contains both
    // fast and poky members rather than one uniform speed, and so a restart
    // reproduces the same fleet.
    //
    // The handler defers done() instead of computing anything: net-snmp counts
    // completed varbinds and sends the response from inside done(), so delaying
    // it delays the reply while leaving the value the MIB would have returned
    // untouched. All varbinds of one PDU wait in parallel, so a request costs
    // `delay`, not delay x varbinds - which is how a real agent behaves.
    const devDelayMs = STALL_MS > 0 ? STALL_MS
        : RESPONSE_MS > 0 ? Math.round(RESPONSE_MS * (((i * 37) % 100) + 1) / 100) : 0;
    const slow = devDelayMs > 0
        ? { handler: (req) => setTimeout(() => req.done(), devDelayMs) }
        : {};

    const evil = EVIL && i === 0;
    // NAMED BY PORT, unique by construction. Devices are unique by NAME in
    // RSCanvas, and naming by index within the process gave every process a
    // lab-node-001: the 2026-08-29 30k run lost 1,235 devices to it, and its
    // commit (6539da6) said the generator was fixed to name off the port -
    // but the fix went into the lab box's copy, never this file, so the
    // lab-5 ingest run met the same collision on 2026-09-24. Fixed here now.
    const name = evil ? EVIL_STRINGS.sysName : `lab-node-${port}`;
    for (const [n, oid, type, value] of [
        ['sysDescr', '1.3.6.1.2.1.1.1', OT.OctetString, ROS
            ? `RouterOS ${ROS_BOARD}${ROS_DESCR_VERSION ? ` ${ROS_VERSION} (stable)` : ''}`
            : `SNMPCanvas fleet mock - Linux ${name} 6.8.0 x86_64`],
        ['sysObjectID', '1.3.6.1.2.1.1.2', OT.OID, ROS ? '1.3.6.1.4.1.14988.1' : '1.3.6.1.4.1.8072.3.2.10'],
        // MIKROTIK-MIB's identity scalars (slice 66), at the OIDs the
        // operator's shelf walk of a CRS answered them on.
        ...(ROS ? [
            ['mtxrLicVersion', '1.3.6.1.4.1.14988.1.1.4.4', OT.OctetString, ROS_VERSION],
            ['mtxrSerialNumber', '1.3.6.1.4.1.14988.1.1.7.3', OT.OctetString, ROS_SERIAL || `HLAB${String(port).padStart(8, '0')}`],
            ['mtxrFirmwareVersion', '1.3.6.1.4.1.14988.1.1.7.4', OT.OctetString, ROS_FIRMWARE],
            ['mtxrFirmwareUpgradeVersion', '1.3.6.1.4.1.14988.1.1.7.7', OT.OctetString, ROS_VERSION],
            ['mtxrBoardName', '1.3.6.1.4.1.14988.1.1.7.8', OT.OctetString, ROS_BOARD],
            ['mtxrBoard', '1.3.6.1.4.1.14988.1.1.7.9', OT.OctetString, ROS_BOARD],
        ] : []),
        ['sysUpTime', '1.3.6.1.2.1.1.3', OT.TimeTicks, 0],
        ['sysContact', '1.3.6.1.2.1.1.4', OT.OctetString, 'lab@example.net'],
        ['sysName', '1.3.6.1.2.1.1.5', OT.OctetString, name],
        // sysLocation drives zone grouping on import, so spread the fleet over
        // a few sites to keep the resulting board readable.
        ['sysLocation', '1.3.6.1.2.1.1.6', OT.OctetString,
            evil ? EVIL_STRINGS.sysLocation : `Lab / Rack ${1 + (i % 4)}`],
        // THE FOUR SNMP-FRAMEWORK ENGINE SCALARS, which every real agent
        // serves and which sit lexically AFTER every enterprise subtree.
        // Without them a GETBULK that runs off the end of this agent's tree
        // is answered with NoSuchInstance at the requested oid rather than
        // endOfMibView, and a walker re-asks it until its deadline - the
        // probe's 8s stall on every mock device (found by RSFleet,
        // DEMO-FLEET-PLAN section 11; the walker now also stops itself).
        // With them, the walk steps into 1.3.6.1.6.3.10 and ends honestly.
        ['snmpEngineID', '1.3.6.1.6.3.10.2.1.1', OT.OctetString, Buffer.from([0x80, 0x00, 0x1f, 0x88, 0x80, i & 0xff, (i >> 8) & 0xff, 0x01])],
        ['snmpEngineBoots', '1.3.6.1.6.3.10.2.1.2', OT.Integer, 1],
        ['snmpEngineTime', '1.3.6.1.6.3.10.2.1.3', OT.Integer, 0],
        ['snmpEngineMaxMessageSize', '1.3.6.1.6.3.10.2.1.4', OT.Integer, 65507]
    ]) {
        // sysUpTime IS EXACT AT THE READ, not as of the last tick: a port's
        // last change is dated by sysUpTime less ifLastChange, and a
        // sysUpTime up to TICK_MS stale would misdate every one by as much.
        const exact = n === 'sysUpTime'
            ? { handler: (req) => {
                const answer = () => { mib.setScalarValue('sysUpTime', ticksAt(Date.now())); req.done(); };
                if (devDelayMs > 0) setTimeout(answer, devDelayMs); else answer();
            } }
            : slow;
        mib.registerProvider({ name: n, type: snmp.MibProviderType.Scalar, oid, scalarType: type, maxAccess: RO, ...exact });
        mib.setScalarValue(n, value);
    }

    // A STRADDLE (see the header): the port changes the moment its
    // ifOperStatus has been answered. done() takes the value as it stands,
    // so the reader keeps the old state; the port's ifLastChange, answered
    // later in the same walk, is already the new one.
    const straddle = { due: false };
    const straddleOid = `1.3.6.1.2.1.2.2.1.8.${BOUNCE_IF + SHIFT}`;
    const ifProvider = STRADDLE_EVERY_S > 0
        ? { handler: (req) => {
            const answer = () => {
                req.done();
                if (!straddle.due || req.oid !== straddleOid) return;
                straddle.due = false;
                const iface = ifaces.find((x) => x.idx === BOUNCE_IF + SHIFT);
                if (!iface) return;
                const ms = Date.now();
                const was = iface.oper;
                iface.oper = was === 1 ? 2 : 1;
                mib.setTableSingleCell('ifTable', 8, [iface.idx], iface.oper);
                if (LASTCHANGE === 'honest') mib.setTableSingleCell('ifTable', 9, [iface.idx], ticksAt(ms));
                console.log(`straddle: udp/${port} ifIndex ${iface.idx} ${was === 1 ? 'up -> down' : 'down -> up'} at `
                    + `${new Date(ms).toISOString().slice(11, 23)}Z, after its ifOperStatus was answered`
                    + ` (ifLastChange ${LASTCHANGE === 'honest' ? ticksAt(ms) : LASTCHANGE})`);
            };
            if (devDelayMs > 0) setTimeout(answer, devDelayMs); else answer();
        } }
        : slow;
    mib.registerProvider({
        ...ifProvider,
        name: 'ifTable', type: snmp.MibProviderType.Table, oid: '1.3.6.1.2.1.2.2.1',
        tableColumns: [
            { number: 1, name: 'ifIndex', type: OT.Integer, maxAccess: RO },
            { number: 2, name: 'ifDescr', type: OT.OctetString, maxAccess: RO },
            { number: 3, name: 'ifType', type: OT.Integer, maxAccess: RO },
            { number: 5, name: 'ifSpeed', type: OT.Gauge, maxAccess: RO },
            { number: 7, name: 'ifAdminStatus', type: OT.Integer, maxAccess: RO },
            { number: 8, name: 'ifOperStatus', type: OT.Integer, maxAccess: RO },
            ...(LASTCHANGE === 'none' ? [] : [{ number: 9, name: 'ifLastChange', type: OT.TimeTicks, maxAccess: RO }]),
            { number: 10, name: 'ifInOctets', type: OT.Counter, maxAccess: RO },
            { number: 13, name: 'ifInDiscards', type: OT.Counter, maxAccess: RO },
            { number: 14, name: 'ifInErrors', type: OT.Counter, maxAccess: RO },
            { number: 16, name: 'ifOutOctets', type: OT.Counter, maxAccess: RO },
            { number: 19, name: 'ifOutDiscards', type: OT.Counter, maxAccess: RO },
            { number: 20, name: 'ifOutErrors', type: OT.Counter, maxAccess: RO }
        ],
        tableIndex: [{ columnName: 'ifIndex' }]
    });
    mib.registerProvider({
        ...slow,
        name: 'ifXTable', type: snmp.MibProviderType.Table, oid: '1.3.6.1.2.1.31.1.1.1',
        tableColumns: [
            { number: 1, name: 'ifName', type: OT.OctetString, maxAccess: RO },
            ...(noHcAll ? [] : [
                { number: 6, name: 'ifHCInOctets', type: OT.Counter64, maxAccess: RO },
                { number: 10, name: 'ifHCOutOctets', type: OT.Counter64, maxAccess: RO },
            ]),
            { number: 15, name: 'ifHighSpeed', type: OT.Gauge, maxAccess: RO },
            { number: 18, name: 'ifAlias', type: OT.OctetString, maxAccess: RO }
        ],
        tableAugments: 'ifTable'
    });

    const ifaces = [];
    const counters = new Map();
    const addIface = (n) => {
        // A tenth of the ports are administratively up but operationally down -
        // exactly the shape that leaves speedBps null, which is the case that
        // caused the un-unmutable-interface bug in AlertCanvas.
        const oper = (n % 10 === 0) ? 2 : 1;
        const mbps = (n % 8 === 0) ? 10000 : 1000;
        const util = oper === 1 ? 0.05 + ((n * 7) % 40) / 100 : 0;
        // The WIRE index is n + SHIFT; the name below stays Gi0/n. Everything
        // internal keys on the wire index so the tick loop needs no change.
        const wireIdx = n + SHIFT;
        // name0, alias0 and oper0 are the port as built: what PORT_FILE's
        // set port goes back to when the file is removed.
        ifaces.push({ idx: wireIdx, mbps, util, oper, oper0: oper, name0: undefined, alias0: undefined, hasX: false });
        counters.set(wireIdx, { in: 0n, out: 0n, inDisc: 0, inErr: 0 });
        // RENAME_PCT reproduces the ONE thing that makes an entity go stale in
        // SNMPCanvas: an ifIndex that starts reporting a DIFFERENT ifName than
        // the one recorded at discovery - a module swapped, a VLAN interface
        // deleted and recreated, a chassis reindexed on reboot. The index is
        // reused, so the poller keeps polling it and gets someone else's
        // counters under the old name.
        //
        // Deterministic, not random: the same ports rename on every restart, so
        // "seed clean, restart with RENAME_PCT=N" is a repeatable experiment
        // rather than a different fleet each run. ifDescr moves with ifName
        // because real hardware changes both.
        const renamed = RENAME_PCT > 0 && ((i * 131 + n * 17) % 100) < RENAME_PCT;
        const ifName  = evil ? EVIL_STRINGS.ifName  : renamed ? `Te1/${n}` : `Gi0/${n}`;
        const ifDescr = evil ? EVIL_STRINGS.ifDescr : renamed
            ? `Broadcom BCM57810 port ${n}` : `Intel I350 port ${n}`;
        const ifAlias = evil ? EVIL_STRINGS.ifAlias : `link ${n}`;
        // An honest agent's ports came up in its first half minute; one that
        // does not keep the value says 0.
        const lastChange = LASTCHANGE === 'honest' ? 500 + (n * 37) % 2500 : 0;
        mib.addTableRow('ifTable', [wireIdx, ifDescr, 6,
            Math.min(mbps * 1e6, 4294967295), 1, oper,
            ...(LASTCHANGE === 'none' ? [] : [lastChange]), 0, 0, 0, 0, 0, 0]);
        // The one interface without 64-bit counters has no ifXTable row at
        // all (the poll names it by ifDescr, as it does on such agents).
        if (n !== noHcIf) {
            mib.addTableRow('ifXTable', noHcAll
                ? [wireIdx, ifName, mbps, ifAlias]
                : [wireIdx, ifName, c64(0), c64(0), mbps, ifAlias]);
        }
        Object.assign(ifaces[ifaces.length - 1], { name0: ifName, alias0: ifAlias, hasX: n !== noHcIf });
    };
    for (let n = 1; n <= IFACES; n++) addIface(n);

    mib.registerProvider({
        ...slow,
        name: 'hrProcessorTable', type: snmp.MibProviderType.Table, oid: '1.3.6.1.2.1.25.3.3.1',
        tableColumns: [
            { number: 1, name: 'hrProcessorFrwID', type: OT.Integer, maxAccess: RO },
            { number: 2, name: 'hrProcessorLoad', type: OT.Integer, maxAccess: RO }
        ],
        tableIndex: [{ columnName: 'hrProcessorFrwID' }]
    });
    for (let c = 0; c < CPUS; c++) mib.addTableRow('hrProcessorTable', [196608 + c, 10 + (c % 15)]);

    mib.registerProvider({
        ...slow,
        name: 'hrStorageTable', type: snmp.MibProviderType.Table, oid: '1.3.6.1.2.1.25.2.3.1',
        tableColumns: [
            { number: 1, name: 'hrStorageIndex', type: OT.Integer, maxAccess: RO },
            { number: 2, name: 'hrStorageType', type: OT.OID, maxAccess: RO },
            { number: 3, name: 'hrStorageDescr', type: OT.OctetString, maxAccess: RO },
            { number: 4, name: 'hrStorageAllocationUnits', type: OT.Integer, maxAccess: RO },
            { number: 5, name: 'hrStorageSize', type: OT.Integer, maxAccess: RO },
            { number: 6, name: 'hrStorageUsed', type: OT.Integer, maxAccess: RO }
        ],
        tableIndex: [{ columnName: 'hrStorageIndex' }]
    });
    mib.addTableRow('hrStorageTable', [1, '1.3.6.1.2.1.25.2.1.2', 'Physical memory', 4096, 4194304, 1594884]);
    for (let s = 1; s < STORES; s++) {
        mib.addTableRow('hrStorageTable', [STORAGE_SWAP ? STORES + 2 - s : s + 2, '1.3.6.1.2.1.25.2.1.4',
            // Used wraps inside the size: past the eighth disk the old 20M + 9M x s
            // ran over it, and at the 237th over Integer32, which stopped the
            // device's build halfway (2026-10-31, the S6 drill's 300 disks).
            STORAGE_REPLACE && s === STORES - 1 ? '/mnt/replaced' : `/mnt/vol${s}`, 4096, 122070312, 20000000 + (s * 9000000) % 90000000]);
    }

    // LM-SENSORS temperatures, on the OIDs RSCanvas's discoverSensors walks
    // (lmTempSensorsDevice / lmTempSensorsValue, milli-degrees). Names follow
    // the real coretemp shape so the tempNameValid gate admits them.
    //
    // WHICH SENSORS MISBEHAVE IS DETERMINISTIC - device index and sensor
    // index, never Math.random() - because a step with an unknown onset and
    // an unknown subject cannot be measured against. A test that plants
    // "10% of sensors step at +300s" has to be able to name which ten.
    const temps = [];
    if (TEMPS > 0) {
        mib.registerProvider({
            name: 'lmTempSensorsTable', type: snmp.MibProviderType.Table,
            oid: '1.3.6.1.4.1.2021.13.16.2.1',
            tableColumns: [
                { number: 1, name: 'lmTempSensorsIndex', type: OT.Integer, maxAccess: RO },
                { number: 2, name: 'lmTempSensorsDevice', type: OT.OctetString, maxAccess: RO },
                { number: 3, name: 'lmTempSensorsValue', type: OT.Gauge, maxAccess: RO },
            ],
            tableIndex: [{ columnName: 'lmTempSensorsIndex' }],
        });
        for (let t = 0; t < TEMPS; t++) {
            // A healthy band that never reaches the default warn of 45C:
            // 32..40C baseline per sensor, jitter of about +-1C on top.
            const base = 32 + ((i * 7 + t * 3) % 9);
            // A TRUE FRACTION of the fleet, not "global sensor number under
            // PCT": the first draft used (i*TEMPS+t) % 100 < PCT, which on a
            // 4-device fleet made every sensor misbehave at 34%, because the
            // global numbers 0..11 are all under 34. Spread the chosen ones
            // evenly instead - every k-th sensor - so 10% means one in ten
            // whatever the fleet size, and small fleets get a sane count.
            const pct = SENSOR_MODE === 'step' ? STEP_PCT : SENSOR_MODE === 'flap' ? FLAP_PCT : 0;
            const g = i * TEMPS + t;
            const misbehaves = pct > 0 && (Math.floor(g * pct / 100) !== Math.floor((g - 1) * pct / 100) || (g === 0 && pct > 0));
            temps.push({ idx: t + 1, base, misbehaves, stepped: false });
            const name = TEMP_NAMES.length > 0 ? TEMP_NAMES[t % TEMP_NAMES.length] : `coretemp-isa-0000 Core ${t}`;
            mib.addTableRow('lmTempSensorsTable', [t + 1, name, base * 1000]);
        }
    }

    // FANS, as NET-SNMP-EXTEND output rows: the table is indexed by the
    // extend's name as a length-prefixed string (fan-Chassis1 is
    // 12.102.97.110...), which RSCanvas decodes (decodeExtendName) and reads
    // the kind from the prefix of.
    const fans = [];
    if (FANS > 0) {
        mib.registerProvider({
            name: 'nsExtendOutput1Table', type: snmp.MibProviderType.Table,
            oid: '1.3.6.1.4.1.8072.1.3.2.3.1',
            tableColumns: [
                { number: 1, name: 'nsExtendOutput1Line', type: OT.OctetString, maxAccess: RO },
                { number: 2, name: 'nsExtendOutputFull', type: OT.OctetString, maxAccess: RO },
                { number: 100, name: 'nsExtendToken', type: OT.OctetString, maxAccess: snmp.MaxAccess['not-accessible'] },
            ],
            tableIndex: [{ columnName: 'nsExtendToken' }],
        });
        for (let f = 0; f < FANS; f++) {
            // Cycled names get a suffix past the first round: two rows with
            // one name would be one index twice.
            const n = FAN_NAMES.length > 0 ? FAN_NAMES[f % FAN_NAMES.length] : `Chassis${f + 1}`;
            const name = FAN_NAMES.length > 0 && f >= FAN_NAMES.length ? `${n}-${Math.floor(f / FAN_NAMES.length) + 1}` : n;
            const fan = { token: `fan-${name}`, rpm: 3800 + ((i * 13 + f * 7) % 400), parked: FAN_PARK.has(n), stops: FAN_STOP.has(n) };
            fans.push(fan);
            const v = String(fan.parked ? 0 : fan.rpm);
            mib.addTableRow('nsExtendOutput1Table', [v, v, fan.token]);
        }
    }

    devices.push({ port, mib, ifaces, counters, temps, fans, bootMs, ticksAt, fleetIndex: i, noHcAll, noHcIf,
        addIface, lastIf: IFACES, straddle });
}

let live = 0, dead = 0;
for (let i = OFFSET; i < OFFSET + SIZE; i++) {
    if (isDead(i)) { dead++; continue; }
    try { buildDevice(i); live++; }
    catch (e) { console.error(`port ${BASE + i}: ${e.message}`); }
}

// ONE timer for the whole fleet. N intervals would spend more time in timer
// bookkeeping than in the work, and would make the generator itself the thing
// under measurement.
setInterval(() => {
    const now = Date.now();
    const plan = discardPlan();
    const port = PORT_FILE === '' ? null : portPlan();
    for (const d of devices) {
        d.mib.setScalarValue('sysUpTime', Math.floor((now - d.bootMs) / 10) % 4294967296);
        if (port !== null && devices.indexOf(d) < PORT_DEVICES) applyPortPlan(d, port, now);
        // The runaway agent: every port's ifLastChange is "just now".
        if (LASTCHANGE === 'now') for (const i of d.ifaces) d.mib.setTableSingleCell('ifTable', 9, [i.idx], d.ticksAt(now));
        for (const i of d.ifaces) {
            // THE SET PORT (DISCARD_FILE): exactly the traffic and discards
            // asked for, each way, and nothing random about it.
            if (plan !== null && i.idx === DISCARD_IF + SHIFT && devices.indexOf(d) < DISCARD_DEVICES && i.oper === 1) {
                const c = d.counters.get(i.idx);
                const s = TICK_MS / 1000;
                c.in += BigInt(Math.floor(plan[0] * 1e6 / 8 * s));
                c.out += BigInt(Math.floor(plan[2] * 1e6 / 8 * s));
                c.inDisc += Math.round(plan[1] * s);
                c.outDisc = (c.outDisc || 0) + Math.round(plan[3] * s);
                if (!d.noHcAll && i.idx !== d.noHcIf + SHIFT) {
                    d.mib.setTableSingleCell('ifXTable', 6, [i.idx], c64(c.in));
                    d.mib.setTableSingleCell('ifXTable', 10, [i.idx], c64(c.out));
                }
                d.mib.setTableSingleCell('ifTable', 10, [i.idx], Number(c.in % 4294967296n));
                d.mib.setTableSingleCell('ifTable', 16, [i.idx], Number(c.out % 4294967296n));
                d.mib.setTableSingleCell('ifTable', 13, [i.idx], c.inDisc % 4294967296);
                d.mib.setTableSingleCell('ifTable', 19, [i.idx], c.outDisc % 4294967296);
                continue;
            }
            if (i.oper !== 1 || i.util === 0) continue;
            const c = d.counters.get(i.idx);
            const bps = (i.rateMbps ?? i.mbps) * 1e6 / 8 * i.util;
            const jitter = 0.5 + Math.random();
            c.in += BigInt(Math.floor(bps * (TICK_MS / 1000) * jitter));
            c.out += BigInt(Math.floor(bps * (TICK_MS / 1000) * jitter * 0.35));
            if (Math.random() < 0.05) c.inDisc += 1;
            if (Math.random() < 0.02) c.inErr += 1;
            if (!d.noHcAll && i.idx !== d.noHcIf + SHIFT) {
                d.mib.setTableSingleCell('ifXTable', 6, [i.idx], c64(c.in));
                d.mib.setTableSingleCell('ifXTable', 10, [i.idx], c64(c.out));
            }
            d.mib.setTableSingleCell('ifTable', 10, [i.idx], Number(c.in % 4294967296n));
            d.mib.setTableSingleCell('ifTable', 16, [i.idx], Number(c.out % 4294967296n));
            d.mib.setTableSingleCell('ifTable', 13, [i.idx], c.inDisc);
            d.mib.setTableSingleCell('ifTable', 14, [i.idx], c.inErr);
        }
        for (let c = 0; c < CPUS; c++) {
            d.mib.setTableSingleCell('hrProcessorTable', 2, [196608 + c],
                Math.max(2, Math.min(98, 12 + Math.floor(Math.random() * 30 - 15))));
        }

        // SENSOR MOVEMENT, by mode. Values are milli-degrees on the wire.
        //
        //   drift  base +- ~1C. Never reaches the default warn of 45C, so a
        //          drift fleet is a fleet where no temperature alert can fire -
        //          which is the correct baseline, and the one that was missing
        //          from the soak for three weeks (there were no temps at all).
        //   step   the chosen sensors read base until STEP_AFTER_MS past boot,
        //          then base+30 forever. +30 is the dead-fan case: a Mellanox
        //          NIC whose 40mm fan stopped ran exactly that much hotter and
        //          stayed there. Crosses warn (45) and usually crit (55), and
        //          the ONSET IS KNOWN, which is what a step detector needs to
        //          be measured against.
        //   flap   the chosen sensors alternate 43C / 47C on a 3-tick period,
        //          straddling the 45C warn - the raise/clear churn seen live
        //          as five clears in 73 minutes on one sensor. Every other
        //          sensor drifts as normal so the fleet is otherwise quiet.
        const sinceStart = now - FLEET_START_MS;
        for (const t of d.temps) {
            let c;
            if (t.misbehaves && SENSOR_MODE === 'step') {
                if (!t.stepped && sinceStart >= STEP_AFTER_MS) t.stepped = true;
                c = t.stepped ? t.base + STEP_C : t.base;
            } else if (t.misbehaves && SENSOR_MODE === 'flap') {
                c = (Math.floor(now / TICK_MS / 3) % 2 === 0) ? 43 : 47;
            } else {
                c = t.base + (Math.random() * 2 - 1);
            }
            d.mib.setTableSingleCell('lmTempSensorsTable', 3, [t.idx], Math.round(c * 1000));
        }
        for (const f of d.fans) {
            const stopped = f.stops && FAN_STOP_AFTER_MS > 0 && sinceStart >= FAN_STOP_AFTER_MS
                && !(FAN_START_AFTER_MS > 0 && sinceStart >= FAN_START_AFTER_MS);
            const v = String(f.parked || stopped ? 0 : f.rpm + Math.round(Math.random() * 40 - 20));
            d.mib.setTableSingleCell('nsExtendOutput1Table', 1, [f.token], v);
            d.mib.setTableSingleCell('nsExtendOutput1Table', 2, [f.token], v);
        }
    }
}, TICK_MS);

// BOUNCES (SLICE-LINK-BOUNCE-PLAN): a port goes down and comes back, and the
// agent's ifLastChange says when - or does not, by LASTCHANGE. Each is
// printed with both times to the millisecond: the answer key.
if (BOUNCE_EVERY_S > 0) {
    const iso = (ms) => new Date(ms).toISOString().slice(11, 23);
    const stamp = (d, idx, ms) => {
        if (LASTCHANGE === 'honest') d.mib.setTableSingleCell('ifTable', 9, [idx], d.ticksAt(ms));
    };
    setInterval(() => {
        for (const d of devices.slice(0, BOUNCE_DEVICES)) {
            const idx = BOUNCE_IF + SHIFT;
            const downMs = Date.now();
            d.mib.setTableSingleCell('ifTable', 8, [idx], 2);
            stamp(d, idx, downMs);
            setTimeout(() => {
                const upMs = Date.now();
                d.mib.setTableSingleCell('ifTable', 8, [idx], 1);
                stamp(d, idx, upMs);
                console.log(`bounce: udp/${d.port} ifIndex ${idx} down ${iso(downMs)}Z up ${iso(upMs)}Z`
                    + ` (ifLastChange ${LASTCHANGE === 'honest' ? d.ticksAt(upMs) : LASTCHANGE})`);
            }, BOUNCE_MS);
        }
    }, BOUNCE_EVERY_S * 1000);
}

// STRADDLES: every STRADDLE_EVERY_S the next read of the port's state is the
// last of its old one (buildDevice's ifTable handler does the rest).
if (STRADDLE_EVERY_S > 0) {
    setInterval(() => { for (const d of devices.slice(0, BOUNCE_DEVICES)) d.straddle.due = true; }, STRADDLE_EVERY_S * 1000);
}

// GROWTH (beta list S6): new interfaces at climbing indexes, every device.
if (GROW_EVERY_S > 0 && GROW_BY > 0) {
    setInterval(() => {
        for (const d of devices) for (let k = 0; k < GROW_BY; k++) d.addIface(++d.lastIf);
        console.log(`grew: every device now serves ${devices[0]?.lastIf ?? 0} interfaces`);
    }, GROW_EVERY_S * 1000);
}

const perDevice = IFACES + STORES + CPUS + TEMPS + FANS;
console.log(`fleet up: ${live} live agents on udp/${BASE + OFFSET}-${BASE + OFFSET + SIZE - 1}, ${dead} dead ports (timeouts by design)`);
console.log(`per device: ${IFACES} interfaces + ${STORES} storage + ${CPUS} cpu + ${TEMPS} temps + ${FANS} fans = ~${perDevice} pollable entities`);
if (FANS > 0) {
    const f0 = devices[0]?.fans ?? [];
    console.log(`fans (extend): ${f0.map((f) => `${f.token}${f.parked ? ' parked at 0' : f.stops ? ` stops at +${FAN_STOP_AFTER_MS / 1000}s${FAN_START_AFTER_MS > 0 ? `, turns again at +${FAN_START_AFTER_MS / 1000}s` : ''}` : ''}`).join(', ')}`);
}
if (TEMPS > 0) {
    // SAY WHICH SENSORS MISBEHAVE, so a test does not have to re-derive the
    // selection rule - it reads the same list the fleet used.
    const bad = [];
    for (const d of devices) for (const t of d.temps) if (t.misbehaves) bad.push(`${d.port}:${t.idx}`);
    console.log(`sensor mode: ${SENSOR_MODE}${SENSOR_MODE === 'step' ? ` (+${STEP_C}C at +${STEP_AFTER_MS / 1000}s)` : SENSOR_MODE === 'flap' ? ' (43/47C across warn 45)' : ' (32..40C, never alarms)'}`);
    // The WHOLE list, one line, however long: this is an answer key and a
    // truncated key scored a harness at 19 misses that were never in it.
    if (bad.length > 0) console.log(`misbehaving sensors (${bad.length}, port:index): ${bad.join(' ')}`);
}
console.log(`fleet total: ~${live * perDevice} entities if everything is tracked`);
if (STALL_MS > 0) console.log(`STALL: every request answered after ${STALL_MS} ms`);
if (GROW_EVERY_S > 0 && GROW_BY > 0) console.log(`GROW: +${GROW_BY} interfaces every ${GROW_EVERY_S} s`);
if (NO_HC_DEVICES > 0) console.log(`NO_HC: the first ${NO_HC_DEVICES} device(s) serve no 64-bit octet counters ${NO_HC_IF > 0 ? `on interface ${NO_HC_IF}` : 'at all'}`);
if (BULK_MAX > 0) console.log(`BULK_MAX: the first ${BULK_MAX_DEVICES} device(s) answer no GetBulk asking for more than ${BULK_MAX} rows`);
if (LASTCHANGE !== 'honest') console.log(`ifLastChange: ${LASTCHANGE}`);
if (BOUNCE_EVERY_S > 0) console.log(`BOUNCE: interface ${BOUNCE_IF} of the first ${BOUNCE_DEVICES} device(s) down for ${BOUNCE_MS} ms every ${BOUNCE_EVERY_S} s`);
if (STRADDLE_EVERY_S > 0) console.log(`STRADDLE: interface ${BOUNCE_IF} of the first ${BOUNCE_DEVICES} device(s) changes state every ${STRADDLE_EVERY_S} s, just after its ifOperStatus is read`);
if (SHIFT !== 0) console.log(`ifIndex SHIFT: +${SHIFT} (Gi0/1 is ifIndex ${1 + SHIFT}) - a re-enumeration`);
console.log('community "public"');
