// One poll of one device: discover what is there, read the counters, turn
// counter deltas into rates.
//
// The rate arithmetic is the part with sharp edges, and all of them are
// semantics the handoff calls one-way doors - a wrong number here is stored
// forever and looks entirely plausible on a chart.

import { summarizeReadings, type DeviceSummary, type IfReading, type SensorReading } from './summary.ts';
import { SYS, HR, IF, IFX, IF_STATUS_WALK, DEFAULT_TRACKED_IFTYPES, defaultTracked } from './oids.ts';
import {
    createSession, get, walk, walkMany, walkColumns, asNumber, asString, asCounter, SnmpError,
    type SnmpValue, type Target,
} from './snmp.ts';
import { rate32, needsOctets32 } from './counters.ts';
import { judgeRestart, type RestartVerdict } from './restart.ts';
import { judgeLinkChange, type LinkEvent } from './linkchange.ts';
import { judgePortChange, type PortChange } from './portchange.ts';
import { credentialFields, sessionVersion, type Credential } from '../credentials/v3.ts';
import { generateCode } from './codes.ts';
import { discoverSensors } from './probe.ts';
import { guessStencil } from '../export/stencil.ts';
import { sensorSample, planSensorRepin, hrUnitsOid, type SensorExtra } from './sensors.ts';
import { speedTrust } from './speedtrust.ts';
import { planRekey, parkLine } from './rekey.ts';
import { capEntities, ENTITY_CAPS } from './caps.ts';
import { CONFIG } from '../config.ts';
import { OPS, storeFailureLane, storeRefusal, type SampleRow } from '../store/index.ts';
import { inDomain } from '../store/bounds.ts';
import {
    IDENT_OIDS, familyOf, osText, cleanModel, apcModel, pickEntityModel, routerosBoardFromDescr,
    unifiModelFromDescr, wantsEntityModel, wantsIdentityRead, cleanSerial, pickEntitySerials, wantsEntitySerial,
    processorName,
} from './identity.ts';

/** What the identity read found (slice 66); a null is "not answered", never "is none". */
export interface IdentityRead {
    sysObjectId: string | null;
    osVersion: string | null;
    hwModel: string | null;
    fwVersion: string | null;
    fwUpgrade: string | null;
    /** Slice 78: the agent's serial number - a vendor tree's, else
     *  ENTITY-MIB's chassis rows (identity.ts pickEntitySerials). */
    serial: string | null;
}

/** An identity read that answered nothing: every field "not answered". */
export const NO_IDENTITY: Readonly<IdentityRead> = Object.freeze({
    sysObjectId: null, osVersion: null, hwModel: null, fwVersion: null, fwUpgrade: null, serial: null,
});

export interface PollResult {
    ok: boolean;
    /** The roster summary folded from this poll's readings (slice 20); null when the poll failed. */
    summary: DeviceSummary | null;
    deviceId: string;
    /** Wall time for the whole SNMP conversation. Stored per sample; cannot be backfilled. */
    rttMs: number;
    samples: SampleRow[];
    /** Entities whose counters must be saved for the next poll's delta. */
    counters: Array<{ id: string; ts: Date; c: Array<bigint | null> }>;
    /** The FRESH set: only entities this poll actually heard from belong
     *  here. The batch write clears any went-quiet stamp on these rows;
     *  entities ABSENT from this list keep their old values, and the
     *  collector's markInterfacesStale sweep stamps interfaces with when
     *  they went quiet. */
    lastValues: Array<{
        id: string; ts: Date; status: number | null; rttMs: number | null;
        v: Array<number | null>;
    }>;
    discovered: number;
    /** Slice 32: the device-type guess for wall icons; null when the evidence
     *  was ambiguous, which leaves the stored guess alone rather than
     *  blanking a tile on one odd poll. */
    stencil: string | null;
    /** Interfaces whose advertised speed this poll DISPROVED. Named so the
     *  caller logs each once; the row flag prevents a second conviction. */
    speedConvictions: string[];
    /** Interfaces re-keyed to a new ifIndex this poll (re-enumeration). */
    rekeyed: string[];
    /** Tracked interfaces whose ifLastChange moved, or whose state the two
     *  polls saw differ (linkchange.ts). Empty on a quiet poll - the steady
     *  state writes nothing. `ticks` is the value to store, null to leave
     *  it; `event` is what to record, null when nothing is concluded (a
     *  first reading, a restart). changeTs is the agent's own time of the
     *  last change, null when its value did not move. */
    /** Tracked interfaces whose speed, description or name moved, and those
     *  whose "was" - the speed they fell from - is to be kept or cleared
     *  (portchange.ts). Empty on a quiet poll. */
    portChanges: Array<{ id: string; name: string; events: PortChange[]; was?: number | null; dropped: boolean }>;
    linkChanges: Array<{
        id: string; name: string; ticks: number | null; upTicks: number | null;
        /** When the stored value says the port last changed; with `ticks`. */
        lcTs: Date | null;
        event: (LinkEvent & { changeTs: Date | null }) | null;
        /** The poll before this one held the port (linkMidRead), and this
         *  one concluded something: said in the collector's line. */
        afterHold: boolean;
    }>;
    /** Tracked ports this poll found changed DURING ITS OWN READ - the state
     *  the row already held, and an ifLastChange dated at or after this
     *  poll's sysUpTime read (linkchange.ts). `held`: nothing was concluded
     *  or stored for the port, and the next poll judges it; false when the
     *  last poll had found it so already and this one judged it as it
     *  stands. The caller keeps the list and hands it to the device's next
     *  poll - a port is held for one poll, never two running. */
    linkMidRead: Array<{ id: string; held: boolean }>;
    sysName: string | null;
    sysDescr: string | null;
    sysLocation: string | null;
    /**
     * The CPU model, when an inventory refresh was due AND the agent answered.
     * null covers both "not due this poll" and "agent does not expose
     * HOST-RESOURCES", which is why `inventoryTried` is separate - the caller
     * must be able to tell a value it did not ask for from one it asked for
     * and did not get.
     */
    cpuModel: string | null;
    /** sysUpTime in seconds, read on every successful poll (slice 21). */
    uptimeS: number | null;
    /** Slice 62: that uptime judged against the last good poll's. A
     *  restart voids this poll's rates and is recorded by the poll's write. */
    restart: RestartVerdict;
    /** Inventory facts (slice 21): null when the agent does not expose HOST-RESOURCES. */
    cpuCores: number | null;
    ramKb: number | null;
    /** Whether this poll ATTEMPTED the inventory read. Stamps the backoff. */
    inventoryTried: boolean;
    /** Slice 66: the identity read, when this poll made one (inventory,
     *  restart, or never read before); null when it did not. */
    identity: IdentityRead | null;
    /** Slice 66: the OS in words, from this poll's own sysDescr; null on a
     *  failed poll or an agent with no sysDescr. */
    osSummary: string | null;
    /** Beta list S6: the optional reads the poll's deadline cut short, named
     *  for the log ("the sensor readings (12 of 800)"); empty when none. The
     *  poll itself stands - its interfaces were read before them. */
    cutShort: string[];
    /** Slice 76: some watched sensor was not read on this poll - the
     *  deadline ended the sensor pass before it, or the pass failed on
     *  something other than our own database. The caller counts a blank
     *  poll for each one this poll did not write (OPS.countUnreadSensors);
     *  false on every ordinary poll, which then runs no statement for it. */
    sensorsUnread: boolean;
    /** Beta list S6: new interfaces this poll did not add, because the device
     *  is at CONFIG.maxInterfacesPerDevice. */
    capRefused: number;
    /** Why the one walk across the status columns was not enough for this
     *  device, when it was not and the columns were read one at a time
     *  instead (settleIfStatus); null on every ordinary poll. Named so the
     *  collector can say which agent needs it. */
    statusFallback: string | null;
    error: string | null;
    /** store (2026-10-06): the poll failed on OUR database, not on the
     *  device - the caller must not count it against the device. */
    errorKind: 'timeout' | 'auth' | 'other' | 'store' | null;
}

/**
 * Counter delta, handling wrap and reset.
 *
 * Three cases and they must be distinguished, because two of them are
 * legitimate and one is not:
 *
 *   * now >= prev            an ordinary delta.
 *   * now < prev, 64-bit     the agent restarted, or the counter was reset.
 *                            A 64-bit counter does not realistically wrap: at
 *                            100Gb/s it takes about 47 years. So treat a
 *                            decrease as a RESET and emit null rather than
 *                            inventing a number.
 *   * elapsed <= 0           clock went backwards or two polls landed in the
 *                            same instant. No rate is computable.
 *
 * Returning null is the honest answer and it is why the sample columns are
 * nullable. The alternative - a synthesised 0 - is indistinguishable from a
 * genuinely idle interface, which is exactly the distinction `stale` exists to
 * preserve elsewhere.
 */
export function rate(
    now: bigint | null, prev: bigint | null, elapsedS: number,
): number | null {
    if (now === null || prev === null) return null;
    if (elapsedS <= 0) return null;
    if (now < prev) return null;
    return Number(now - prev) / elapsedS;
}

/**
 * A walk that gives up (slice 66). Walking a subtree an agent does not serve
 * can hang with no response, no error and no library timeout - measured on
 * the lab's own mock agent, and the reason probe.ts bounds its discovery
 * walks. The identity read walks ENTITY-MIB, which most agents do not serve;
 * past the deadline it returns nothing, and the abandoned walk dies with the
 * session when the poll closes it.
 */
function boundedWalk(session: ReturnType<typeof createSession>, oid: string, ms: number): Promise<Map<string, unknown>> {
    return Promise.race([
        walk(session, oid) as Promise<Map<string, unknown>>,
        new Promise<Map<string, unknown>>((resolve) => setTimeout(() => resolve(new Map()), ms).unref()),
    ]);
}

/**
 * The identity read (slice 66), SNMPCanvas's collectIdentity ported: the
 * vendor's own tree first - it outranks everything - then ENTITY-MIB for gear
 * no rule knows. Each read answers for itself: a GET the agent refuses
 * leaves its fields null, which the write keeps as "not answered".
 */
export async function readIdentity(
    session: ReturnType<typeof createSession>, sysDescr: string | null,
): Promise<IdentityRead> {
    const out: IdentityRead = { ...NO_IDENTITY };
    const so = await get(session, [SYS.sysObjectID]);
    out.sysObjectId = asString(so.get(SYS.sysObjectID) ?? null);
    const fam = familyOf(out.sysObjectId);
    const read = async (oids: string[]): Promise<Map<string, unknown>> => {
        try { return await get(session, oids) as Map<string, unknown>; } catch { return new Map(); }
    };
    const str = (m: Map<string, unknown>, oid: string): string | null => cleanModel(asString((m.get(oid) ?? null) as never));
    const ser = (m: Map<string, unknown>, oid: string): string | null => cleanSerial(asString((m.get(oid) ?? null) as never));
    const I = IDENT_OIDS;
    if (fam === 'routeros') {
        const g = await read([I.mikrotikVersion, I.mikrotikFirmware, I.mikrotikFirmwareUpgrade, I.mikrotikBoard, I.mikrotikBoardAlt,
            I.mikrotikSerial]);
        out.serial = ser(g, I.mikrotikSerial);
        out.osVersion = str(g, I.mikrotikVersion);
        out.fwVersion = str(g, I.mikrotikFirmware);
        out.fwUpgrade = str(g, I.mikrotikFirmwareUpgrade);
        out.hwModel = str(g, I.mikrotikBoard) ?? str(g, I.mikrotikBoardAlt) ?? routerosBoardFromDescr(sysDescr);
    } else if (fam === 'apc') {
        const g = await read([I.apcUpsModel, I.apcUpsSku, I.apcPduModel, I.apcUpsSerial, I.apcPduSerial, I.apcPduSerialOld]);
        out.hwModel = apcModel(str(g, I.apcUpsModel), str(g, I.apcUpsSku), str(g, I.apcPduModel));
        out.serial = ser(g, I.apcUpsSerial) ?? ser(g, I.apcPduSerial) ?? ser(g, I.apcPduSerialOld);
    } else if (fam === 'unifi') {
        const g = await read([I.unifiModel]);
        out.hwModel = str(g, I.unifiModel) ?? unifiModelFromDescr(sysDescr);
    } else if (fam === null) {
        // Aricent's ISS (QNAP's QSW switches): only an ISS tree answers
        // either. The model is the stack's switch name; the version is the
        // stack's own firmware, taken only where the model answered.
        const g = await read([I.qnapModel, I.issFirmware]);
        out.hwModel = str(g, I.qnapModel);
        if (out.hwModel !== null) out.osVersion = str(g, I.issFirmware);
    }
    if (out.hwModel === null && wantsEntityModel(fam)) {
        const models = await boundedWalk(session, I.entPhysicalModelName, 5_000);
        const names = models.size > 0 ? null : await boundedWalk(session, I.entPhysicalName, 5_000);
        out.hwModel = pickEntityModel(models, names);
    }
    // THE SERIAL, where only ENTITY-MIB can have it (slice 78): its serial
    // column, and the class column only when that answered - an agent with
    // no table costs one request, and one that hangs on it costs the same
    // bound the model's walk does.
    if (out.serial === null && wantsEntitySerial(fam)) {
        const serials = await boundedWalk(session, I.entPhysicalSerialNum, 5_000);
        if (serials.size > 0) {
            out.serial = pickEntitySerials(serials, await boundedWalk(session, I.entPhysicalClass, 5_000));
        }
    }
    return out;
}

/** No port was found changed during the last poll's read. */
const NO_PORTS: ReadonlyMap<string, boolean> = new Map();

type StatusMaps = [Map<string, SnmpValue>, Map<string, SnmpValue>, Map<string, SnmpValue>];

/** What the one walk across the status columns came back with: its three
 *  maps (admin, oper, lastChange), or the error it ended in. */
export type StatusTry = { maps: StatusMaps } | { error: Error };

/**
 * The one walk across ifAdminStatus, ifOperStatus and ifLastChange, as a
 * result rather than a rejection: it runs beside the other walks, and its
 * failure must not fail them - settleIfStatus decides what it means.
 */
export function tryIfStatusWalk(session: ReturnType<typeof createSession>): Promise<StatusTry> {
    return walkColumns(session, IF_STATUS_WALK.entry, [...IF_STATUS_WALK.columns]).then(
        (maps) => ({ maps: maps as StatusMaps }),
        (error: Error) => ({ error }));
}

/**
 * THE STATUS COLUMNS, SETTLED. The one walk is the read; this is what
 * happens when it was not enough.
 *
 * Every agent already answers a GetBulk that crosses from one column into
 * the next - each single-column walk ends by doing exactly that - so the one
 * walk asks nothing new of an agent except a larger reply (walkColumns says
 * how large, and why no larger). An agent, or a path to one, that cannot
 * deliver that reply would otherwise have every port read "unknown", or the
 * whole poll fail, on every poll. So when the one walk FAILED, or answered
 * for fewer interfaces than the device has, the three columns are read one
 * walk each (walkStatusSingly) - on that device, for that poll - and the
 * reason is handed back for the log when the single walks did read more.
 * If they fail too the poll fails, as it always did: a device that is down
 * is down by either read.
 */
export async function settleIfStatus(
    session: ReturnType<typeof createSession>, interfaces: number, tried: StatusTry,
): Promise<{ admin: Map<string, SnmpValue>; oper: Map<string, SnmpValue>; lastChange: Map<string, SnmpValue>; fallback: string | null }> {
    const got = 'maps' in tried ? tried.maps : null;
    // The error's first clause: translate() appends a paragraph about wrong
    // communities to a timeout, which is advice for a device that answers
    // nothing - this one answers everything else.
    const short = got === null ? `it failed (${(tried as { error: Error }).error.message.split(' - ')[0]})`
        : got[0].size < interfaces || got[1].size < interfaces
            ? `it answered for ${Math.min(got[0].size, got[1].size)} of ${interfaces} interfaces`
            : null;
    if (got !== null && short === null) return { admin: got[0], oper: got[1], lastChange: got[2], fallback: null };
    const [admin, oper, lastChange] = await walkStatusSingly(session);
    // Said only when the single walks read MORE: an agent that simply serves
    // a status for fewer rows than it lists is not a failure of the one walk.
    const better = got === null || admin.size > got[0].size || oper.size > got[1].size;
    return { admin, oper, lastChange, fallback: better ? short : null };
}

/**
 * THE STATUS COLUMNS ONE WALK EACH, AND ONE AFTER ANOTHER - in the order the
 * one walk reads them: every port's admin status, then its state, then its
 * last change. Not three in flight together, as they were. The link
 * judgement holds a port whose ifLastChange says it changed during the
 * poll's own read, on the ground that the port's state was read BEFORE that
 * value (linkchange.ts, "a change during the read"). Three walks at once
 * read a port's two in either order, and the other order is the same defect
 * with nothing to see it by: a change with no time, then a bounce that never
 * happened. A device read this way is rare - the one walk was not enough
 * for it - and pays two more turns of a short walk.
 */
export async function walkStatusSingly(session: ReturnType<typeof createSession>): Promise<StatusMaps> {
    const admin = await walk(session, IF.ifAdminStatus);
    const oper = await walk(session, IF.ifOperStatus);
    const lastChange = await walk(session, IF.ifLastChange);
    return [admin, oper, lastChange];
}

/** Whose failure a thrown poll error is: the device's (by SNMP's own kind),
 *  the store's, or other. Exported for tools/test-poll-store.ts. */
export function pollErrorKind(err: unknown): NonNullable<PollResult['errorKind']> {
    if (err instanceof SnmpError) return err.kind;
    return storeFailureLane(err) !== null ? 'store' : 'other';
}

export async function pollDevice(
    device: {
        id: string; name: string; host: string; snmp_port: number;
        snmp_version: string; credential_ref: string;
        /** The stored CPU model, for the stencil guess on polls that do not
         *  read the inventory. */
        cpu_model?: string | null;
        /** Slice 62: the uptime the last good poll stored, and the
         *  database's age of that poll when this one was dispatched. */
        uptime_s?: number | null;
        since_seen_s?: number | null;
        /** Slice 66: the stored identity, so a poll that does not read it
         *  still words the OS with what the last read found. identity_ts
         *  null means it was never read, and this poll reads it. */
        sys_object_id?: string | null;
        os_version?: string | null;
        identity_ts?: Date | null;
        /** Slice 78: the last attempt at the serial; null means it was
         *  never asked for, and this poll reads the identity for it. */
        serial_ts?: Date | null;
        /** The OS words the last good poll stored: a description that moves
         *  is an upgrade, and reads the identity (wantsIdentityRead). */
        os_summary?: string | null;
    },
    credential: Credential,
    takenCodes: Set<string>,
    /**
     * Read the inventory attributes on this poll. Decided by the CALLER from
     * the device's inventory_ts, not here - this function polls one device and
     * has no business knowing the schedule.
     */
    wantInventory = false,
    /**
     * Read the status columns one walk each, without trying the one walk
     * across them first. The caller's memory, not this function's: a device
     * whose one walk was not enough is not asked it again on every poll
     * (settleIfStatus pays a timeout to find that out), only about daily.
     */
    singleStatusWalks = false,
    /**
     * The ports this device's LAST poll found changed during its own read
     * (that poll's result.linkMidRead), and whether it held each. The
     * caller's memory again: one poll cannot know what the one before it
     * left unjudged. Empty when the caller has none - after a restart, say -
     * and the only cost is that such a port may be held one poll more.
     */
    linkMidReadLast: ReadonlyMap<string, boolean> = NO_PORTS,
): Promise<PollResult> {
    const t0 = performance.now();
    const target: Target = {
        host: device.host,
        port: device.snmp_port,
        // The credential decides the version when it is a v3 profile (slice
        // 29). The rule lives in sessionVersion beside credentialFields, so
        // this site and the probe cannot drift - the probe once applied the
        // credential half of the rule and not this half, which made
        // rediscover time out on any device polling through a v3 profile
        // over a stale 2c row.
        version: sessionVersion(device.snmp_version, credential),
        ...credentialFields(credential),
    };
    const session = createSession(target);

    const ifReadings: IfReading[] = [];
    const sensorReadings: SensorReading[] = [];
    const result: PollResult = {
        ok: false, summary: null, deviceId: device.id, rttMs: 0, samples: [], counters: [], lastValues: [],
        discovered: 0, speedConvictions: [], rekeyed: [], linkChanges: [], portChanges: [], linkMidRead: [], sysName: null, sysDescr: null, sysLocation: null,
        cpuModel: null, uptimeS: null, restart: { kind: 'unknown' }, cpuCores: null, ramKb: null, stencil: null,
        inventoryTried: false, identity: null, osSummary: null, cutShort: [], sensorsUnread: false, capRefused: 0,
        statusFallback: null,
        error: null, errorKind: null,
    };

    // THE POLL'S DEADLINE (beta list S6). Every walk had its own and every GET
    // its timeout, but nothing bounded their sum: a slow agent with many
    // sensors held a poll slot for minutes. At the deadline the session is
    // aborted and every SNMP request fails at once (snmp.ts Session.abort).
    // WHAT IT COSTS depends on where it lands, which is why the order below
    // is what it is: the identification and the interface walks come first,
    // and a deadline in them fails the poll - the device could not be read
    // in time, a timeout like any other. The optional reads come after
    // (identity, inventory, sensor re-pin, sensor readings), so a deadline
    // there cuts them short, names them (cutShort), and keeps the poll. A
    // restart poll that overran therefore still records its uptime, rather
    // than judging the same restart - and overrunning - on every poll after.
    const deadlineS = CONFIG.pollDeadlineMs / 1000;
    const deadline = setTimeout(() => session.abort(
        `the poll ran past its ${deadlineS} s deadline (POLL_DEADLINE_MS) - the agent answers too slowly `
        + 'for what it serves'), CONFIG.pollDeadlineMs);
    deadline.unref();
    const late = (): boolean => session.aborted !== null;

    try {
        // sysUpTime rides the same PDU: one more varbind, no extra round
        // trip. TimeTicks are hundredths of a second.
        const sys = await get(session, [SYS.sysName, SYS.sysDescr, SYS.sysLocation, SYS.sysUpTime]);
        result.sysName = asString(sys.get(SYS.sysName) ?? null);
        result.sysDescr = asString(sys.get(SYS.sysDescr) ?? null);
        result.sysLocation = asString(sys.get(SYS.sysLocation) ?? null);
        const ticks = asNumber(sys.get(SYS.sysUpTime) ?? null);
        // When sysUpTime was read, on this box's clock: ifLastChange is
        // sysUpTime at a port's last change, so this instant less the
        // difference of the two is when the port changed (linkchange.ts).
        const sysReadMs = Date.now();
        result.uptimeS = ticks === null || ticks < 0 ? null : Math.round(ticks / 100);
        // Slice 62: judged here, before any counter is read, because a
        // restart changes what this poll's deltas mean. The age is the
        // database's at dispatch plus this poll's own time so far on the
        // monotonic clock - one clock throughout (restart.ts says why).
        result.restart = judgeRestart(
            device.uptime_s,
            device.since_seen_s == null ? null : device.since_seen_s + (performance.now() - t0) / 1000,
            result.uptimeS);

        // One walk per column. GetBulk makes each cheap, and the alternative -
        // a GET per interface per column - is the 5,200-queries-per-page-load
        // shape the parent had on the read side. BOUNDED concurrency, not
        // Promise.all: fourteen at once overflowed RouterOS's silent request
        // queue and cost a constant timeout-plus-retry on every MikroTik
        // poll - the fleet's "slow switches" were this line. Measurements in
        // walkMany's comment.
        //
        // THE STATUS COLUMNS, IN ONE WALK (2026-11-10). ifAdminStatus,
        // ifOperStatus and ifLastChange are columns 7, 8 and 9 of ifTable,
        // side by side in every agent's tree, so one walk across the three
        // (walkColumns) replaces three walks and pays for finding the end
        // once. It shares the bound below with the single walks. Reading
        // ifLastChange as a seventeenth walk of its own cost the poll 6.5%
        // at 30,000 entities; this is how that was paid for
        // (SLICE-LINK-BOUNCE-PLAN.md).
        //
        // A device the caller knows the one walk is not enough for has the
        // three read one walk each instead - one after another, in the same
        // order (walkStatusSingly), as one conversation under the same bound.
        let statusTry: StatusTry = { error: new Error('not asked') };
        let singles = null as StatusMaps | null;
        const [names, descrs, types, aliases, highSpeed, speed,
            inOct, outOct, inErr, outErr, inDisc, outDisc] = await walkMany(session, [
            IFX.ifName,
            IF.ifDescr,
            IF.ifType,
            IFX.ifAlias,
            IFX.ifHighSpeed,
            IF.ifSpeed,
            IFX.ifHCInOctets,
            IFX.ifHCOutOctets,
            IF.ifInErrors,
            IF.ifOutErrors,
            IF.ifInDiscards,
            IF.ifOutDiscards,
        ], undefined, [singleStatusWalks
            ? async (): Promise<void> => { singles = await walkStatusSingly(session); }
            : async (): Promise<void> => { statusTry = await tryIfStatusWalk(session); }]);
        // admin and oper as ever; lastChange is the port's last change of
        // state, so one between two polls is seen (linkchange.ts). An agent
        // that does not serve it leaves that Map empty. When the one walk
        // was not enough, settleIfStatus reads the columns singly and says
        // why (statusFallback).
        const { admin, oper, lastChange, fallback } = singles !== null
            ? { admin: singles[0], oper: singles[1], lastChange: singles[2], fallback: null }
            : await settleIfStatus(session, types.size, statusTry);
        result.statusFallback = fallback;

        // THE 32-BIT OCTET COUNTERS, ONLY WHEN SOMETHING NEEDS THEM
        // (2026-11-10). Slice 28 walked both columns on every device,
        // always: an agent with no ifHC at all (the operator's Windows
        // Server DCs) is invisible without them, and the poll could not
        // know before walking who that was. It does not have to know
        // before - the 64-bit walks above have just said it. So this is a
        // second, short round, made only when some interface the agent
        // lists answered neither 64-bit counter (counters.ts needsOctets32,
        // the same test as hasHc below). Everything else is spared two
        // walks of sixteen; a device that needs them is read as it always
        // was, a round later. Empty maps are never looked at: the loop
        // reads these only where hasHc is false.
        const [inOct32, outOct32] = needsOctets32(types.keys(), inOct, outOct)
            ? await walkMany(session, [IF.ifInOctets, IF.ifOutOctets])
            : [new Map<string, SnmpValue>(), new Map<string, SnmpValue>()];

        // The response time is the conversation up to here: identification and
        // the interface walks. The optional reads after the interface loop are
        // not in it (since 2026-10-31; they ran before the walks and made a
        // restart or inventory poll's time spike).
        const rtt = performance.now() - t0;
        result.rttMs = Number(rtt.toFixed(1));

        const existing = await OPS.entitiesForDevice(device.id);
        if (!existing.ok) throw storeRefusal('entitiesForDevice', existing);
        const byIndex = new Map(existing.rows.map((r) => [r.snmp_index ?? '', r]));
        // Rows this poll created or moved to another index: their stored
        // ifLastChange is another port's, or none (linkchange.ts, "fresh").
        const freshRows = new Set<string>();
        // Every interface row the device has, parked ones too: the cap counts rows.
        let ifCount = existing.rows.length;

        // RE-ENUMERATION, decided from the whole table BEFORE the per-row
        // loop, because "did this entity move" needs to know which indexes
        // arrived and which did not - a per-row view cannot see displacement.
        // A planned move re-keys the existing row and the loop below then
        // finds it at its new index like any other known interface, keeping
        // its code, history, tracked flag and speed trust. Nothing is
        // inserted for a moved interface and nothing is orphaned. See
        // src/collector/rekey.ts for the rule and what it refuses to do.
        {
            const seen: Array<{ idx: string; name: string }> = [];
            // A tracked interface of any type is seen too (see "THE TYPE LIST
            // IS DISCOVERY'S" below), by its index or by its name, so one the
            // agent renumbers is followed like any Ethernet port.
            const trackedIdx = new Set(existing.rows.filter((r) => r.tracked).map((r) => r.snmp_index));
            const trackedNames = new Set(existing.rows.filter((r) => r.tracked).map((r) => r.name));
            for (const [idx, typeVal] of types) {
                const t = asNumber(typeVal);
                const nm = asString(names.get(idx) ?? null) ?? asString(descrs.get(idx) ?? null) ?? `if${idx}`;
                const ofTrackedType = t !== null && DEFAULT_TRACKED_IFTYPES.has(t);
                if (!ofTrackedType && !trackedIdx.has(idx) && !trackedNames.has(nm)) continue;
                seen.push({ idx, name: nm });
            }
            const plan = planRekey(seen, existing.rows.map((r) => ({
                id: r.id, snmp_index: r.snmp_index, name: r.name,
                lv_ts: r.lv_ts, lv_stale_since: r.lv_stale_since,
            })));
            const rowById = new Map(existing.rows.map((r) => [r.id, r]));
            // PARKS BEFORE MOVES, unconditionally: a re-deal reuses indexes in
            // chains and cycles, and freeing every contested slot first is
            // what lets the moves land without tripping the unique index.
            for (const p of plan.parks) {
                // WRITE-IN-LOOP-OK: fires only under a re-deal (a reboot
                // re-numbering the agent's whole table), not a poll cycle -
                // the same event bound as the moves below.
                const r = await OPS.parkEntity(p.id);
                if (r.ok && r.rows.length > 0) {
                    if (byIndex.get(p.fromIdx)?.id === p.id) byIndex.delete(p.fromIdx);
                    // A row parked to make way for its own move is told by
                    // the move's line below, not here (rekey.ts parkLine).
                    const line = parkLine(plan, p);
                    if (line !== null) result.rekeyed.push(line);
                }
            }
            for (const m of plan.moves) {
                // WRITE-IN-LOOP-OK: fires only on a re-enumeration, which is a
                // hardware event - a card installed, a firmware update, a
                // reboot re-dealing the table - not a poll cycle. Steady-state
                // rate is zero; worst case is one statement per interface on
                // the ONE poll that follows it.
                const r = await OPS.rekeyEntity(m.id, m.toIdx);
                const row = rowById.get(m.id);
                if (r.ok && r.rows.length > 0 && row) {
                    if (m.fromIdx !== null && byIndex.get(m.fromIdx)?.id === m.id) byIndex.delete(m.fromIdx);
                    byIndex.set(m.toIdx, { ...row, snmp_index: m.toIdx });
                    freshRows.add(m.id);
                    result.rekeyed.push(`${m.name}: ifIndex ${m.fromIdx ?? '(parked)'} -> ${m.toIdx} (history kept)`);
                } else {
                    // The target index was taken between plan and write, or
                    // the row vanished. The loop below inserts fresh at that
                    // index, which is the pre-existing behaviour, and the
                    // orphan goes stale as before - named so it is not silent.
                    result.rekeyed.push(`${m.name}: ifIndex ${m.fromIdx ?? '(parked)'} -> ${m.toIdx} REFUSED - target index taken, inserted fresh instead`);
                }
            }
        }

        const now = new Date();
        // See "UNTRACKED MEANS NO HISTORY" below.
        let trackedSampled = false;
        let rttCarrier: { entityId: string; status: number | null } | null = null;

        for (const [idx, typeVal] of types) {
            const ifType = asNumber(typeVal);
            // THE TYPE LIST IS DISCOVERY'S, NOT THE OPERATOR'S (2026-09-30).
            // DEFAULT_TRACKED_IFTYPES decides which NEW interfaces become
            // entities here; it also skipped every existing one of another
            // type, tracked or not, so ticking "track" on a Wi-Fi adapter
            // (ieee80211) or a tunnel saved the tick and read nothing. The
            // operator's two laptops' Wi-Fi, tracked on 2026-09-22, and the
            // firewall's three OpenVPN interfaces had never had one reading.
            // An interface someone tracked is polled whatever its type.
            const ofTrackedType = ifType !== null && DEFAULT_TRACKED_IFTYPES.has(ifType);
            if (!ofTrackedType && byIndex.get(idx)?.tracked !== true) continue;

            // ifName is the operator-facing name and the one a board annotation
            // binds by; ifDescr is the fallback for agents that omit ifXTable.
            const name = asString(names.get(idx) ?? null) ?? asString(descrs.get(idx) ?? null) ?? `if${idx}`;
            const descr = asString(descrs.get(idx) ?? null);
            const alias = asString(aliases.get(idx) ?? null);
            // ifHighSpeed is Mbps and does not saturate; ifSpeed is bps and
            // pins at about 4.29G, which silently understates every 10G port.
            const hs = asNumber(highSpeed.get(idx) ?? null);
            const speedBps = hs !== null && hs > 0 ? hs * 1_000_000 : asNumber(speed.get(idx) ?? null);
            // Inside their RFC 2863 domains or nothing (review F7): an
            // agent's 70000 is not a status the alerting can reason about.
            const adminStatus = inDomain(asNumber(admin.get(idx) ?? null), 1, 3);
            const operStatus = inDomain(asNumber(oper.get(idx) ?? null), 1, 7);

            let row = byIndex.get(idx);
            // THE DEVICE'S INTERFACE CAP (beta list S6): an agent that serves
            // new indexes poll after poll - churning tunnels, or one that
            // means harm - otherwise adds rows without end. Counted, and the
            // collector says so about hourly.
            if (!row && ifCount >= CONFIG.maxInterfacesPerDevice) {
                result.capRefused++;
                continue;
            }
            if (!row) {
                const code = generateCode(device.name, name, takenCodes);
                takenCodes.add(code);
                // WRITE-IN-LOOP-OK: DISCOVERY ONLY. This runs when an
                // interface is seen for the first time, not every poll -
                // the steady-state path is the `else` branch below. Each
                // insert also mints and collision-checks a short code,
                // which is per-row work by construction.
                // THE SAME POLICY THE PROBE APPLIES, as far as this path can
                // see it. An interface appearing AFTER onboarding took the
                // default `tracked = true` unconditionally, so a host that
                // churns virtual interfaces - any Docker box - re-accumulated
                // exactly the plumbing IF_NOISE exists to keep out, one
                // container at a time, forever.
                //
                // TWO of the three tests apply here, and the comment that used
                // to sit in this spot was WRONG about which: it said the poll
                // does not walk ifType. It does, and has since this loop was
                // written - the loop is keyed on `types` and skips anything
                // outside DEFAULT_TRACKED_IFTYPES before reaching this line.
                // Corrected 2026-08-25 by reading rather than by a failure.
                //
                // The one test genuinely missing is ifConnectorPresent, which
                // is walked at discovery only: adding a per-poll walk of the
                // whole ifXTable column to serve first-sight discovery IS the
                // wrong trade. So a Windows pseudo-interface that appears
                // after onboarding is caught by the name list rather than by
                // the MIB, and /api/devices/rediscover remains the
                // authoritative re-evaluation.
                const created = await OPS.insertEntity(
                    device.id, 'if', idx, name, descr, alias, speedBps, code,
                    null, defaultTracked(ifType, name, descr, null),
                );
                if (!created.ok || created.rows.length === 0) continue;
                result.discovered++;
                ifCount++;
                freshRows.add(created.rows[0]?.id as string);
                row = {
                    id: created.rows[0]?.id as string, snmp_index: idx, name,
                    code: created.rows[0]?.code ?? code,
                    descr, alias, speed_bps: speedBps,
                    speed_untrusted: false, speed_override_bps: null,
                    tracked: defaultTracked(ifType, name, descr, null),
                    hc_missing: false,
                    admin_status: null, oper_status: null, lc_ticks: null, lc_ts: null,
                    speed_up_bps: null, speed_was_bps: null,
                    lv_ts: null, lv_stale_since: null,
                    prev_ts: null, prev_c0: null, prev_c1: null,
                    prev_c2: null, prev_c3: null, prev_c4: null, prev_c5: null,
                };
            } else if (
                name !== row.name || descr !== row.descr || alias !== row.alias
                || speedBps !== row.speed_bps
                || adminStatus !== row.admin_status || operStatus !== row.oper_status
            ) {
                // Names and speeds change on a live device. The CODE does not:
                // it was minted once and lives in saved boards.
                //
                // AND THE WRITE HAPPENS ONLY WHEN SOMETHING CHANGED. The
                // unconditional form of this call rewrote name/descr/alias/
                // speed/status for EVERY entity on EVERY poll - values that
                // change when an operator re-labels a port, not every 30s -
                // which was 331 identical-value transactions a second, ~29M
                // no-op tuple versions a day for autovacuum, and a third of
                // the measured 457 GB/day of device writes (SOAK-CRITERIA
                // 2026-08-10). A transaction that modifies no rows still
                // assigns an XID, writes WAL and fsyncs at commit, so the
                // skip must happen HERE, before the statement - a batched
                // no-op write would keep every cost but the fsyncs. The
                // comparison is against columns entitiesForDevice now
                // carries for exactly this purpose.
                //
                // WRITE-IN-LOOP-OK: fires only when a device-reported field
                // actually changed - a re-label or a link flap, not a poll
                // cycle. Steady-state rate ~0; worst case bounded by how
                // much of the fleet an operator re-labels at once.
                await OPS.refreshEntity(row.id, name, descr, alias, speedBps, adminStatus, operStatus);
            }

            // WHAT THE PORT WAS (portchange.ts): its speed, description and
            // name, judged against the row as the last poll left it - the
            // values compared above, before they are gone. Tracked ports
            // only, and never a row this poll created or moved. Nothing is
            // pushed on a quiet poll, so nothing is written.
            {
                const pv = judgePortChange(
                    { name: row.name, alias: row.alias, speed_bps: row.speed_bps, oper_status: row.oper_status,
                        speed_up_bps: row.speed_up_bps, speed_was_bps: row.speed_was_bps },
                    { name, alias, speedBps, operStatus },
                    { tracked: row.tracked, fresh: freshRows.has(row.id) });
                if (pv.events.length > 0 || pv.was !== undefined) {
                    result.portChanges.push({ id: row.id, name, ...pv });
                }
            }

            // DID IT CHANGE BETWEEN THE POLLS (linkchange.ts)? Judged against
            // the row as the last poll left it - the statuses compared above
            // are that poll's. Tracked ports only: an untracked one keeps no
            // history, and takes its first reading the poll after someone
            // tracks it - the statements that write `tracked` clear the
            // stored value, because this guard leaves it as old as the day
            // the port was untracked while the state beside it stays
            // current (ops.ts setEntitiesTrackedByCode; 2026-11-17, one
            // bounce on record that never happened).
            // Nothing is pushed on a quiet poll, so nothing is
            // written (the collector's one statement per device, only when
            // this list has rows). A port whose value says it changed DURING
            // this poll's read, with the state the row held, is not judged
            // by this poll at all: its state was read before its value, and
            // the next poll reads both after the change (linkMidRead).
            if (row.tracked) {
                const lcNow = asNumber(lastChange.get(idx) ?? null);
                const heldLast = linkMidReadLast.get(row.id);
                const verdict = judgeLinkChange({
                    storedTicks: row.lc_ticks === null ? null : Number(row.lc_ticks),
                    nowTicks: lcNow, upTicks: ticks,
                    prevOper: row.oper_status, nowOper: operStatus,
                    prevAdmin: row.admin_status, nowAdmin: adminStatus,
                    restart: result.restart.kind,
                    uptimeFell: result.restart.kind !== 'wrapped' && device.uptime_s != null
                        && result.uptimeS !== null && result.uptimeS < device.uptime_s,
                    fresh: freshRows.has(row.id),
                    storedAtMs: row.lc_ts?.getTime() ?? null,
                    readMs: sysReadMs,
                    lastReadMs: row.lv_ts?.getTime() ?? null,
                    midReadLast: heldLast !== undefined,
                });
                if (verdict.midRead) result.linkMidRead.push({ id: row.id, held: verdict.event === null });
                if (verdict.store !== undefined || verdict.event !== null) {
                    const ago = verdict.event?.agoS ?? null;
                    result.linkChanges.push({
                        id: row.id, name, ticks: verdict.store ?? null, upTicks: ticks,
                        lcTs: verdict.at == null ? null : new Date(verdict.at),
                        event: verdict.event === null ? null : {
                            ...verdict.event,
                            changeTs: ago === null ? null : new Date(sysReadMs - ago * 1000),
                        },
                        afterHold: heldLast === true && verdict.event !== null,
                    });
                }
            }

            // THE 32-BIT FALLBACK (slice 28), decided PER INTERFACE: one
            // agent can serve ifHC for some rows and not others (a laptop:
            // wired yes, Wi-Fi no), and the operator's Windows Server DCs
            // serve none at all. The flag is persistent state, because a
            // delta computed across a source flip is garbage - the flip
            // poll skips its octet deltas and the next one flows.
            const hasHc = inOct.has(idx) || outOct.has(idx);
            let flippedNow = false;
            if (row.hc_missing !== !hasHc) {
                // WRITE-IN-LOOP-OK: fires when an agent's COUNTER CAPABILITY
                // changes - first sight of a legacy agent, or a firmware
                // upgrade growing ifHC. Effectively once per interface.
                await OPS.setHcMissing(row.id, !hasHc);
                row.hc_missing = !hasHc;
                flippedNow = true;
            }
            const c: Array<bigint | null> = [
                hasHc ? asCounter(inOct.get(idx) ?? null) : asCounter(inOct32.get(idx) ?? null),
                hasHc ? asCounter(outOct.get(idx) ?? null) : asCounter(outOct32.get(idx) ?? null),
                asCounter(inErr.get(idx) ?? null),
                asCounter(outErr.get(idx) ?? null),
                asCounter(inDisc.get(idx) ?? null),
                asCounter(outDisc.get(idx) ?? null),
            ];
            const prev: Array<bigint | null> = [
                row.prev_c0, row.prev_c1, row.prev_c2, row.prev_c3, row.prev_c4, row.prev_c5,
            ].map((s) => (s === null ? null : BigInt(s)));

            const elapsedS = row.prev_ts === null ? 0 : (now.getTime() - row.prev_ts.getTime()) / 1000;

            // Octets to BITS per second for throughput; the error and discard
            // columns are already counts, so their rate is per second and
            // FRACTIONAL. One CRC error a minute is 0.0167/s and must not be
            // rounded to zero.
            //
            // 64-bit octets use rate() (a decrease is a reset, null); 32-bit
            // octets use rate32() (a decrease is a WRAP, adjusted exactly,
            // clamped to null past what the interface's own speed claim can
            // carry - see counters.ts for the three rules and the accepted
            // reboot limitation). Errors and discards are Counter32 on every
            // agent and stay on rate(): at error-count rates a wrap takes
            // years, and a decrease there really is a reboot.
            const octetsToBps = (r: number | null): number | null => (r === null ? null : r * 8);
            const clampBps = row.speed_override_bps ?? row.speed_bps;
            const octRate = (nowC: bigint | null, prevC: bigint | null): number | null =>
                flippedNow ? null
                    : hasHc ? rate(nowC, prevC, elapsedS)
                    : rate32(nowC, prevC, elapsedS, clampBps);
            // A RESTART VOIDS THE INTERVAL (slice 62). Every counter started
            // again from zero somewhere inside it, so no delta across it
            // means anything: a 32-bit octet counter reads the reset as a
            // wrap and charts nearly 2^32 octets of traffic that never
            // happened (counters.ts, the limitation this closes), and any
            // counter that climbed back past its old value reads a
            // plausible, wrong rate. Blank for this one poll; the counters
            // below are still saved, so the next poll's deltas are real.
            const restarted = result.restart.kind === 'restarted';
            const v: Array<number | null> = restarted ? [null, null, null, null, null, null] : [
                octetsToBps(octRate(c[0] ?? null, prev[0] ?? null)),
                octetsToBps(octRate(c[1] ?? null, prev[1] ?? null)),
                rate(c[2] ?? null, prev[2] ?? null, elapsedS),
                rate(c[3] ?? null, prev[3] ?? null, elapsedS),
                rate(c[4] ?? null, prev[4] ?? null, elapsedS),
                rate(c[5] ?? null, prev[5] ?? null, elapsedS),
            ];

            // SPEED TRUST, decided from this poll's own rate. Ported from
            // SNMPCanvas poller.js speedTrustAndClamp - see speedtrust.ts for
            // the rule. Only the CONVICTING poll writes; every later poll on
            // an untrusted interface sees the flag in its row and skips this.
            // Deliberately does NOT clamp the HC sample: the parent's clamp
            // exists for 32-bit double-wrap garbage, and on the HC path the
            // rate is real and belongs in the graph - it is the CLAIM that
            // is wrong, not the measurement.
            //
            // THE PRE-NAMED GATE, now real: only a 64-bit counter may
            // convict. A 32-bit rate can itself be wrap garbage, so the
            // fallback path hands speed-trust NO rates - utilization still
            // computes against the claim, but the claim cannot be convicted
            // by evidence this weak.
            //
            // THE CLAIM IS THE ONE THIS POLL READ, and a poll that reads a
            // NEW one convicts nothing (2026-11-22; speedtrust.ts has the
            // case). This judged against the row - the last poll's speed -
            // and wrote its mark after refreshEntity, above, had already
            // given the row the new speed and lifted the old conviction.
            const speedChangedNow = speedBps !== row.speed_bps;
            const trust = speedTrust({
                advertisedBps: speedBps, overrideBps: row.speed_override_bps,
                untrusted: row.speed_untrusted, changedNow: speedChangedNow,
                inBps: hasHc ? v[0] ?? null : null,
                outBps: hasHc ? v[1] ?? null : null,
            });
            if (trust.convictNow) {
                // WRITE-IN-LOOP-OK: fires ONCE per interface, ever - the row
                // flag stops it recurring - so steady-state rate is zero.
                await OPS.markSpeedUntrusted(row.id);
                result.speedConvictions.push(`${name}: measured ${Math.round(trust.worstBps / 1e6)} Mbps `
                    + `exceeds advertised ${Math.round((speedBps ?? 0) / 1e6)} Mbps - speed marked `
                    + 'untrusted, utilization suspended (set a speed override to restore it)');
            }

            // UNTRACKED MEANS NO HISTORY (2026-09-30). Slice 23's schema note
            // says tracked gates the poll's sample writes, and the poll never
            // checked it: every interface of a tracked TYPE wrote a row every
            // poll, tracked or not. On the operator's network that was 232
            // untracked interfaces against 104 tracked - two thirds of the
            // interface rows - and an access point's untracked virtual radio
            // reached the Dashboard's top errors with a chart nobody could
            // open from its device page. Counters and current values still
            // move for an untracked interface: the rekey planner reads lv_ts
            // as evidence of which generation is live, and the first rate
            // after someone tracks it must span one poll, not the months it
            // sat untracked.
            if (row.tracked) {
                result.samples.push({ entityId: row.id, ts: now, status: operStatus, rttMs: result.rttMs, v });
                trackedSampled = true;
            } else if (rttCarrier === null) {
                rttCarrier = { entityId: row.id, status: operStatus };
            }
            ifReadings.push({
                name, tracked: row.tracked, operStatus, adminStatus,
                inBps: v[0] ?? null, outBps: v[1] ?? null, inErrs: v[2] ?? null, outErrs: v[3] ?? null,
                trustedSpeedBps: row.speed_override_bps !== null && row.speed_override_bps > 0
                    ? row.speed_override_bps
                    : ((row.speed_untrusted && !speedChangedNow) || trust.convictNow) ? null : speedBps,
            });
            result.counters.push({ id: row.id, ts: now, c });
            // stale is PRESENT-WHEN-TRUE, and this list is its FRESH half:
            // an interface that answered this poll appears here, and the
            // batch write clears any went-quiet stamp. One that did not
            // answer is ABSENT - it keeps whatever values it had, and the
            // collector's markInterfacesStale sweep stamps when it went
            // quiet. Never a boolean, because a consumer must be able to
            // tell "0 bps" from "we have not heard about this port".
            result.lastValues.push({
                id: row.id, ts: now, status: operStatus, rttMs: result.rttMs, v,
            });
        }

        // The device's response time is stored on its interface rows, so a
        // device with no tracked interface (a Wi-Fi-only laptop, the
        // operator's laptop) would lose its response-time chart with them. It
        // keeps ONE row per poll, on its first interface, carrying the
        // response time and no readings: no traffic or error history for an
        // interface nobody asked to watch.
        if (!trackedSampled && rttCarrier !== null) {
            result.samples.push({
                entityId: rttCarrier.entityId, ts: now, status: rttCarrier.status, rttMs: result.rttMs,
                v: [null, null, null, null, null, null],
            });
        }

        // THE IDENTITY READ (slice 66): what the device is and runs, from the
        // vendor's own tree. With the daily inventory; after a restart, or a
        // description that moved, because that is an upgrade and the record
        // should not wait a day for it; and once for a device never read,
        // which is how a fleet gets its identity the day this lands
        // (identity.ts wantsIdentityRead). Fenced like the inventory:
        // nothing it fails to read can fail the poll.
        //
        // AFTER THE INTERFACES, with the inventory and the re-pin (beta list
        // S6): what the poll's deadline cuts short here is named and costs
        // only itself. A read the deadline ended is stamped like one the
        // agent refused - asked again tomorrow, not on every poll.
        const wantIdentity = wantsIdentityRead({
            inventory: wantInventory, neverRead: device.identity_ts == null || device.serial_ts == null,
            restarted: result.restart.kind === 'restarted', storedOs: device.os_summary,
            osNow: osText(device.sys_object_id ?? null, result.sysDescr, device.os_version ?? null),
        });
        if (wantIdentity && !late()) {
            try {
                result.identity = await readIdentity(session, result.sysDescr);
            } catch {
                // An agent that refuses the tree is the normal case for most
                // of it; identity_ts is stamped regardless (the write), so
                // it is asked again tomorrow, not every poll.
                result.identity = { ...NO_IDENTITY };
            }
        }
        if (wantIdentity && late()) result.cutShort.push('the identity read');
        // The OS in words from THIS poll's sysDescr, with the family and
        // version the identity read found now or last time - so RouterOS
        // 7.2x's own version string shows at its first poll after an
        // upgrade, and an older RouterOS keeps its MIB version between reads.
        result.osSummary = osText(
            result.identity?.sysObjectId ?? device.sys_object_id ?? null, result.sysDescr,
            result.identity?.osVersion ?? device.os_version ?? null);

        // THE INVENTORY READ, and it is deliberately fenced off from the poll.
        //
        // Its own try/catch, because a device that does not expose
        // HOST-RESOURCES must not have its POLL fail - the counters and status
        // above are the product, and losing them because an optional CPU
        // string was unavailable would be the tail wagging the dog. The
        // attempt is recorded either way so the caller can back off.
        //
        // Walk the processor table for indices, then read the matching
        // description. One walk of N cores plus one get, once a day - and
        // after a restart (2026-10-25), as the identity read and the re-pin
        // already were: a VM resized is a VM rebooted, and its cores and
        // memory trailed the resize by up to a day.
        const wantHeavy = wantInventory || result.restart.kind === 'restarted';
        if (wantHeavy && !late()) {
            result.inventoryTried = true;
            try {
                const procs = await walk(session, HR.hrProcessorLoad);
                // walk() keys are SUFFIXES - it strips the base OID itself. An
                // earlier version sliced the base off a second time, producing
                // a junk index and a GET that could never resolve. It shipped
                // for a day because no agent in the lab exposes HOST-RESOURCES,
                // so the read was only ever proven to BACK OFF correctly, never
                // to return a value. The identical mistake in the probe was
                // caught within one run, because the mock fleet does have
                // interfaces.
                // The rows ARE the cores (hrProcessorTable has one per
                // logical processor); the walk was already paid for.
                result.cpuCores = procs.size > 0 ? procs.size : null;
                const memRes = await get(session, [HR.hrMemorySize]);
                const kb = asNumber(memRes.get(HR.hrMemorySize) ?? null);
                result.ramKb = kb !== null && kb > 0 ? kb : null;
                const idx = [...procs.keys()][0];
                if (idx !== undefined) {
                    const d = await get(session, [`${HR.hrDeviceDescr}.${idx}`]);
                    const raw = asString(d.get(`${HR.hrDeviceDescr}.${idx}`) ?? null);
                    // A name, '' for an agent that answered and named
                    // none ("Unknown Processor Type"), or null for no
                    // answer - identity.ts processorName says which and
                    // what the store does with each.
                    result.cpuModel = processorName(raw);
                }
            } catch {
                // Silent by design: an agent without HOST-RESOURCES is the
                // normal case for switches and appliances, not an incident.
                // inventoryTried stays true, so it is asked again tomorrow
                // rather than on every poll forever.
            }
        }
        if (wantHeavy && late()) result.cutShort.push('the inventory read');

        // THE SENSOR RE-PIN ON A RESTART, as well as daily (2026-10-22): a
        // reboot is when an agent renumbers hrStorage, and a day of the
        // wrong disk's readings - a production GPU server's models disk
        // filing as /boot/efi - is a day too long. Before the sensor read
        // below, so the restart's own poll already reads the right disks.
        if (wantHeavy && !late()) {
            // THE SENSOR BACKFILL AND RE-PIN, at the inventory cadence and on a restart.
            // Backfill: devices added before the sensors slice grow sensors
            // without a rediscover button - discover-if-NONE, so an operator
            // who deleted a junk sensor does not get it back every midnight.
            // RE-PIN (2026-09-01, the DC investigation): devices that HAVE
            // sensors get their polling instructions refreshed instead -
            // extra pins literal OIDs at discovery, Windows renumbers
            // hrDeviceIndex and hrStorage across reboots, and no other path
            // could ever heal the pin (backfill never re-runs, rediscover's
            // ON CONFLICT DO NOTHING keeps the stale row). The planner in
            // sensors.ts updates instructions on existing rows only: codes,
            // history, tracked flags and deletions all honoured. Rides here
            // because the cadence question is already answered: once a day
            // per device, on the device's own poll slot.
            try {
                const sc = await OPS.sensorCountForDevice(device.id);
                if (sc.ok) {
                    const so = await get(session, [SYS.sysObjectID]);
                    const found = await discoverSensors(
                        session, asString(so.get(SYS.sysObjectID) ?? null), result.sysDescr);
                    // A discovery the deadline ended is a partial list, and a
                    // partial list must not re-pin or backfill anything (the
                    // planner would read a missing name as a gone one).
                    const sensors = late() ? [] : found;
                    if (late()) {
                        // Named by the line after this block.
                    } else if (sc.rows[0]?.n === 0) {
                        // The backfill INSERTS, so it keeps inside the
                        // device's sensor cap as discovery does; the re-pin
                        // below writes no new row and reads the whole list.
                        for (const s of capEntities(sensors, ENTITY_CAPS()).kept) {
                            const code = generateCode(device.name, s.name, takenCodes);
                            takenCodes.add(code);
                            // WRITE-IN-LOOP-OK: DISCOVERY ONLY, once per
                            // device EVER (the none-gate above), each row
                            // minting its own collision-checked code - the
                            // same shape and justification as the
                            // interface-discovery insert above.
                            const created = await OPS.insertEntity(
                                device.id, s.kind, s.snmpIndex, s.name, s.descr,
                                s.alias, s.speedBps, code,
                                s.extra !== null ? JSON.stringify(s.extra) : null,
                                s.tracked);
                            if (created.ok && created.rows.length > 0) result.discovered++;
                        }
                    } else if (sensors.length > 0) {
                        const rows = await OPS.sensorRowsForRepin(device.id);
                        if (rows.ok) {
                            const plan = planSensorRepin(
                                sensors.flatMap((s) => (s.extra === null ? [] : [{
                                    kind: s.kind, snmpIndex: s.snmpIndex,
                                    name: s.name, extra: s.extra,
                                }])),
                                rows.rows);
                            // ONE write for the whole plan (2026-10-22): two
                            // disks that traded indexes move together or not
                            // at all (OPS.repinSensors). The steady-state
                            // plan is empty and writes nothing.
                            if (plan.length > 0) {
                                const moves = plan.map((u) => ({
                                    id: u.id, snmpIndex: u.snmpIndex, extra: JSON.stringify(u.extra),
                                    name: u.rename?.to ?? null, park: u.park !== undefined,
                                }));
                                const w = await OPS.repinSensors(device.id, moves);
                                const done = new Set(w.ok ? w.rows.map((r) => r.id) : []);
                                for (const u of plan) {
                                    if (!done.has(u.id)) continue;
                                    // The newcomer may be a row of this same
                                    // plan moving home; only a stranger
                                    // waits for Rediscover.
                                    const movedIn = u.park !== undefined
                                        && plan.some((m) => m.park === undefined && m.snmpIndex === u.park?.from);
                                    result.rekeyed.push(u.park !== undefined
                                        ? `${u.name}: no longer served - ${u.park.by} is at its index now; stopped reading it (history kept; `
                                            + `${movedIn ? `${u.park.by}'s own row moved back there` : `Rediscover adds ${u.park.by}`})`
                                        : u.rename !== undefined
                                            ? `${u.rename.from} is now ${u.rename.to}: the agent's processor count changed (history kept)`
                                            : `${u.name}: sensor instruction re-pinned (the agent renumbered; readings resume, history kept)`);
                                }
                            }
                        }
                    }
                }
            } catch {
                // Sensors are the bonus, the poll is the product - same
                // reasoning as the probe's own sensor catch.
            }
        }
        if (wantHeavy && late()) result.cutShort.push('the sensor re-pin');

        // Slice 32: the device-type guess, from the strings this poll just
        // read. Computed here rather than at discovery because sysDescr
        // CHANGES - a firmware upgrade can turn "Linux" into a vendor string
        // that names the model - and an icon that was right in March should
        // not still be wrong in November. Empty stays empty: guessStencil
        // returns '' when the evidence is ambiguous, and coalesce keeps the
        // last confident answer rather than blanking a tile on one odd poll.
        //
        // The CPU model falls back to the STORED one (2026-10-08). Only an
        // inventory poll reads it - about daily - so every other poll guessed
        // with none, and "no CPU model" is honestly "server": a VM was drawn
        // as a vm on its inventory poll and back as a server on the next one,
        // for good. Found by the demo fleet's cloud VMs, which never showed as
        // vms though their QEMU CPU was stored.
        const guessed = guessStencil({
            sysDescr: result.sysDescr, sysName: result.sysName,
            name: device.name, cpuModel: result.cpuModel ?? device.cpu_model ?? null,
        });
        result.stencil = guessed === '' ? null : guessed;

        // --- sensors (the sensors slice) --------------------------------------
        //
        // TRACKED sensors only (the discovery gates exist so junk never
        // reaches samples), each polled by the instruction discovery stored:
        // the OIDs across every extra are folded into deduped, chunked GETs,
        // then sensorSample computes each entity's values pure. The rows ride
        // the SAME writeback lanes as interfaces - samples through the
        // pending batch, current values through the lastValues batch - so no
        // new write path exists to audit. status stays null except for
        // state-like kinds, which reuse the up/down ints; rttMs is null
        // because the device-level rtt already rode in on every interface
        // row and repeating it per sensor would double-count it in any
        // aggregate.
        //
        // Its own try/catch: sensors are the bonus, the poll is the product.
        //
        // AND THE POLL'S DEADLINE STOPS IT (beta list S6): this pass is the
        // one with no bound of its own - a GET per 30 OIDs, and a failed
        // chunk retried one OID at a time. A sensor is written only when
        // every OID it reads was asked before the deadline; the rest keep
        // their last values, and cutShort says how many were read.
        try {
            const sensors = late() ? null : await OPS.sensorsForDevice(device.id);
            if (sensors === null) {
                result.cutShort.push('the sensor readings');
                // Not one was asked: each watched sensor has a blank poll.
                result.sensorsUnread = true;
            } else if (sensors.ok && sensors.rows.length > 0) {
                const oidSet = new Set<string>();
                for (const s of sensors.rows) {
                    const x = s.extra;
                    for (const o of x.oids ?? []) oidSet.add(o);
                    // A disk's unit beside its counts: the agent can change
                    // it between polls (hrUnitsOid says why).
                    for (const o of [x.valueOid, x.usedOid, x.freeOid, x.sizeOid, hrUnitsOid(x)]) {
                        if (o !== undefined) oidSet.add(o);
                    }
                }
                const values = new Map<string, unknown>();
                // The OIDs this pass got an answer about - a value, or the
                // agent's refusal of that one OID - before any deadline.
                const asked = new Set<string>();
                const oids = [...oidSet];
                // 30 varbinds per PDU: comfortably under every agent's limit,
                // and a 4-sensor host is one GET.
                //
                // FROM A CHUNK CHOSEN AT RANDOM, wrapping round: a poll the
                // deadline cuts short reads a different stretch of the device's
                // sensors each time, so every sensor is read every few polls -
                // starting at the first chunk, the lab's stalling mock had the
                // same 105 of 238 read on every poll and the rest never
                // (2026-10-31). A poll that is not cut reads them all either way.
                const chunks = Math.ceil(oids.length / 30);
                const first = chunks > 1 ? Math.floor(Math.random() * chunks) : 0;
                for (let k = 0; k < chunks && !late(); k++) {
                    const i = ((first + k) % chunks) * 30;
                    const slice = oids.slice(i, i + 30);
                    try {
                        const got = await get(session, slice);
                        for (const [k, v] of got) values.set(k, v);
                        for (const o of slice) asked.add(o);
                    } catch {
                        // ONE POISONED VARBIND MUST NOT STARVE THE CHUNK. Some
                        // agents (the stock Windows service among them) answer
                        // a GET containing a vanished OID with an error-status
                        // for the whole PDU rather than a per-varbind
                        // noSuchInstance - which is how a DC froze
                        // cpu, mem AND fs at one shared timestamp when only
                        // the CPU pins had died. Retry one at a time and let
                        // the dead OID be the only blank; the extra round
                        // trips cost only on the poll where something is
                        // already wrong, and the re-pin pass above removes
                        // the dead pin within an inventory cycle.
                        for (const oid of slice) {
                            if (late()) break;
                            try {
                                const got = await get(session, [oid]);
                                for (const [k, v] of got) values.set(k, v);
                                asked.add(oid);
                            } catch {
                                // That one is dead; sensorSample reads it as
                                // absent. Unless the deadline ended it.
                                if (!late()) asked.add(oid);
                            }
                        }
                    }
                }
                let read = 0;
                for (const s of sensors.rows) {
                    const x = s.extra;
                    // The unit too: counts read without it would be read
                    // with the unit kept from discovery.
                    const its = [...(x.oids ?? []), x.valueOid, x.usedOid, x.freeOid, x.sizeOid, hrUnitsOid(x)];
                    if (its.some((o) => o !== undefined && !asked.has(o))) continue;
                    read++;
                    const smp = sensorSample(s.kind, s.extra,
                        (oid) => values.get(oid));
                    const v = [smp.v0, smp.v1, null, null, null, null];
                    result.samples.push({
                        entityId: s.id, ts: now, status: smp.status, rttMs: null, v,
                    });
                    result.lastValues.push({
                        id: s.id, ts: now, status: smp.status, rttMs: null, v,
                    });
                    sensorReadings.push({ kind: s.kind, name: s.name, v0: smp.v0, v1: smp.v1, status: smp.status });
                }
                if (read < sensors.rows.length) {
                    result.cutShort.push(`the sensor readings (${read} of ${sensors.rows.length} read)`);
                    result.sensorsUnread = true;
                }
            }
        } catch (err) {
            // A failed sensor pass costs one cycle of readings - and, since
            // slice 76, one blank poll for each watched sensor it did not
            // write, so a pass that fails on every poll is told about in
            // the end rather than freezing its sensors' rules for good. Not
            // when it failed on OUR database (the lane threw): that says
            // nothing about the device's sensors, as a poll that failed
            // there is not counted against the device.
            if (pollErrorKind(err) !== 'store') result.sensorsUnread = true;
        }

        result.ok = true;
        result.summary = summarizeReadings(ifReadings, sensorReadings);
    } catch (err) {
        result.rttMs = Number((performance.now() - t0).toFixed(1));
        result.error = (err as Error).message;
        result.errorKind = pollErrorKind(err);

        // A session-level error explains the failure better than the timeout
        // it caused. Without this, a device sending an undecodable response
        // looks identical to a device that is switched off - and those need
        // different responses from whoever is holding the pager. Not for a
        // store failure: whatever the session last said is not why.
        if (result.errorKind !== 'store' && session.lastError !== null) {
            result.error = `${result.error} (session error: ${session.lastError.message})`;
        }
    } finally {
        clearTimeout(deadline);
        session.close();
    }

    return result;
}
