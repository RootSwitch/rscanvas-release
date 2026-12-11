// Sensor discovery itself, against the SHIPPED discoverSensors driven by a
// fake net-snmp session that serves a table of OIDs - no network, no agent,
// no database. tools/test-sensors.ts holds the choices; this holds the walker
// that applies them, for the paths nothing else exercises offline:
//
//   - AN AGENT KNOWN ONLY BY ITS OWN TREE (2026-11-14). An ISS switch names no
//     vendor in its sysObjectID or its description; discovery asks the probe
//     OIDs once, for an agent nothing else matched, and never for one that
//     was matched.
//   - A PERCENTAGE WITH NO SIZES is discovered as memory and as a filesystem
//     in the 'pct' style.
//   - A READING ON ITS OWN LIMIT is listed and not watched.
//
// The values are the ISS system group's as a QNAP QSW served them in
// November 2026 (the operator's walk; nothing here identifies a network).
//
//   node tools/test-discover.ts

import { discoverSensors } from '../src/collector/probe.ts';
import { readIdentity } from '../src/collector/poll.ts';
import { osText } from '../src/collector/identity.ts';
import { sensorSample, type SensorExtra } from '../src/collector/sensors.ts';
import { summarizeReadings } from '../src/collector/summary.ts';
import type { Session } from '../src/collector/snmp.ts';

let pass = 0;
let fail = 0;
const eq = (l: string, got: unknown, want: unknown): void => {
    const g = JSON.stringify(got);
    const w = JSON.stringify(want);
    if (g === w) { pass++; console.log(`  ok   ${l}`); } else { fail++; console.log(`  FAIL ${l} got ${g}, wanted ${w}`); }
};

type Served = Record<string, number | string>;
const NO_SUCH_OBJECT = 128;   // net-snmp ObjectType.NoSuchObject

/** A session over a fixed table: GET answers what it has and NoSuchObject for
 *  the rest; a subtree walk feeds what lies under the base, in order, then
 *  ends. `refuse` makes every GET that names one of those OIDs fail whole,
 *  as SNMPv1 fails a request for one missing name. */
function fakeAgent(served: Served, refuse: string[] = []): { session: Session; gets: string[][] } {
    const gets: string[][] = [];
    const vb = (oid: string): { oid: string; type: number; value: unknown } => {
        const v = served[oid];
        if (v === undefined) return { oid, type: NO_SUCH_OBJECT, value: null };
        return typeof v === 'number' ? { oid, type: 2, value: v } : { oid, type: 4, value: Buffer.from(v, 'utf8') };
    };
    const cmp = (a: string, b: string): number => {
        const x = a.split('.').map(Number);
        const y = b.split('.').map(Number);
        for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
        return x.length - y.length;
    };
    const session: Session = {
        close: () => { /* nothing to close */ },
        lastError: null,
        v3Level: null,
        aborted: null,
        abort: (reason: string) => { session.aborted = reason; },
        inner: {
            get: (oids: string[], cb: (err: Error | null, varbinds: unknown[]) => void): void => {
                gets.push(oids);
                if (oids.some((o) => refuse.includes(o))) { cb(new Error('NoSuchName: one of the names is not served'), []); return; }
                cb(null, oids.map(vb));
            },
            subtree: (
                base: string,
                feed: (v: Array<{ oid: string; type: number; value: unknown }>) => boolean | void,
                done: (err: Error | null) => void,
            ): void => {
                const rows = Object.keys(served).filter((o) => o.startsWith(`${base}.`)).sort(cmp).map(vb);
                if (rows.length > 0) feed(rows);
                done(null);
            },
        },
    } as unknown as Session;
    return { session, gets };
}

const ISS = '1.3.6.1.4.1.2076.81.1';
const PROBE = `${ISS}.1.0`;
/** The ISS system group as walked: the name, the two versions, the limits and the readings. */
const QSW: Served = {
    [`${ISS}.1.0`]: 'QSW-M408-4C', [`${ISS}.2.0`]: '5.9.1', [`${ISS}.3.0`]: '6.7.2',
    [`${ISS}.64.0`]: 10, [`${ISS}.65.0`]: 40, [`${ISS}.66.0`]: 40,
    [`${ISS}.67.0`]: 100, [`${ISS}.68.0`]: 0,
    [`${ISS}.69.0`]: 230, [`${ISS}.70.0`]: 100, [`${ISS}.71.0`]: 230,
    [`${ISS}.72.0`]: 100, [`${ISS}.73.0`]: 66, [`${ISS}.74.0`]: 100, [`${ISS}.75.0`]: 58,
};
const brief = (e: { kind: string; snmpIndex: string; name: string; tracked: boolean; extra: SensorExtra | null }): unknown =>
    [e.kind, e.name, e.tracked, e.extra?.style, e.extra?.valueOid ?? e.extra?.oids?.[0]];
const probed = (gets: string[][]): number => gets.filter((g) => g.includes(PROBE)).length;

console.log('sensor discovery, the shipped walker over a served table\n');

console.log('an ISS switch: mib-2 for an object ID, one word for a description');
{
    const a = fakeAgent(QSW);
    const found = await discoverSensors(a.session, '1.3.6.1.2.1', 'SNMPV2');
    eq('memory and flash watched; the temperature listed, not watched - it reads its own limit; the processor listed, not watched - it is no gauge',
        found.map(brief), [
            ['cpu', 'CPU', false, 'gauge-avg', `${ISS}.68.0`],
            ['temp', 'Temp: Switch', false, 'div', `${ISS}.66.0`],
            ['mem', 'Memory', true, 'pct', `${ISS}.73.0`],
            ['fs', 'Flash', true, 'pct', `${ISS}.75.0`],
        ]);
    eq('...four sensors, and nothing made of the supply voltage that reads its own surge limit',
        [found.length, found.some((f) => JSON.stringify(f.extra).includes(`${ISS}.71.0`))], [4, false]);
    eq('the vendor was asked for once, in a request of its own', [probed(a.gets), a.gets.find((g) => g.includes(PROBE))], [1, [PROBE]]);
    eq('memory and flash say percent on the card and the chart (the unit rides with the instruction)',
        found.filter((f) => f.kind === 'mem' || f.kind === 'fs').map((f) => f.extra?.unit), ['%', '%']);
    // The readings the poll would take from it, and what the roster shows.
    const read = (oid: string): unknown => QSW[oid];
    const readings = found.map((f) => ({
        kind: f.kind, name: f.name, tracked: f.tracked, ...sensorSample(f.kind, f.extra as SensorExtra, read),
    }));
    eq('sampled: memory 66 of 100, flash 58 of 100, processor 0',
        readings.filter((r) => r.kind !== 'temp').map((r) => [r.kind, r.v0, r.v1]), [['cpu', 0, null], ['mem', 66, 100], ['fs', 58, 100]]);
    const s = summarizeReadings([], readings.filter((r) => r.tracked));
    eq('the roster: memory 66%, fullest filesystem Flash at 58%, and neither a processor nor a temperature',
        [s.mem_pct, s.fs_pct, s.fs_name, s.cpu_pct, s.temp_c], [66, 58, 'Flash', null, null]);
}

console.log('\nthe same family where the temperature is a reading');
{
    const a = fakeAgent({ ...QSW, [`${ISS}.66.0`]: 38 });
    const found = await discoverSensors(a.session, '1.3.6.1.2.1', 'SNMPV2');
    eq('38 against a limit of 40: watched', found.find((f) => f.kind === 'temp')?.tracked, true);
    const b = fakeAgent({ ...QSW, [`${ISS}.65.0`]: 55 });
    eq('40 against a limit of 55: watched', (await discoverSensors(b.session, '1.3.6.1.2.1', 'SNMPV2')).find((f) => f.kind === 'temp')?.tracked, true);
    const noLimit: Served = { ...QSW };
    delete noLimit[`${ISS}.65.0`];
    const c = fakeAgent(noLimit);
    eq('40 and no limit served: watched - there is nothing to read it against',
        (await discoverSensors(c.session, '1.3.6.1.2.1', 'SNMPV2')).find((f) => f.kind === 'temp')?.tracked, true);
    const noTemp: Served = { ...QSW };
    delete noTemp[`${ISS}.66.0`];
    const d = fakeAgent(noTemp);
    eq('no temperature served: no temperature, the other three as they were',
        (await discoverSensors(d.session, '1.3.6.1.2.1', 'SNMPV2')).map((f) => f.kind).sort(), ['cpu', 'fs', 'mem']);
    const e = fakeAgent({ ...QSW, [`${ISS}.66.0`]: 0, [`${ISS}.65.0`]: 40 });
    eq('a temperature of 0: listed, not watched (the plausibility gate, as for any other)',
        (await discoverSensors(e.session, '1.3.6.1.2.1', 'SNMPV2')).find((f) => f.kind === 'temp')?.tracked, false);
}

console.log('\na vendor whose processor reading IS a gauge is watched as before');
{
    // Cisco's 5-minute CPU, one row a processor: nothing in its entry says otherwise.
    const CPM = '1.3.6.1.4.1.9.9.109.1.1.1.1.8';
    const c = fakeAgent({ [`${CPM}.1`]: 7, [`${CPM}.2`]: 9 });
    const found = await discoverSensors(c.session, '1.3.6.1.4.1.9.1.2494', 'Cisco IOS Software');
    eq('watched, both rows averaged', found.filter((f) => f.kind === 'cpu').map((f) => [f.tracked, f.extra?.oids?.length]), [[true, 2]]);
}

console.log('\nwho is asked');
{
    const silent = fakeAgent({});
    eq('an agent that names nobody and serves nothing: asked once, no vendor, no sensors',
        [(await discoverSensors(silent.session, null, null)).length, probed(silent.gets)], [0, 1]);
    const other = fakeAgent({ ...QSW });
    const mt = await discoverSensors(other.session, '1.3.6.1.4.1.14988.1', 'RouterOS CRS326-24G-2S+ 7.20.6 (stable)');
    eq('an agent its object ID already names is never asked - and gets its own vendor\'s sensors, not these',
        [probed(other.gets), mt.some((f) => f.name === 'Memory' || f.name === 'Flash')], [0, false]);
    const v1 = fakeAgent({}, [PROBE]);
    eq('an agent that fails the whole request for the one missing name (SNMPv1): no vendor, and discovery goes on',
        [(await discoverSensors(v1.session, null, 'Some old agent')).length, probed(v1.gets)], [0, 1]);
    const blank = fakeAgent({ [PROBE]: '   ' });
    eq('an empty answer at the probe OID names no vendor', (await discoverSensors(blank.session, null, null)).length, 0);
}

console.log('\nthe identity read of the same agent (poll.ts readIdentity)');
{
    const SYS_OID = '1.3.6.1.2.1.1.2.0';
    const a = fakeAgent(QSW);
    const id = await readIdentity(a.session, 'SNMPV2');
    eq('the model is the stack\'s switch name, the version the stack\'s own firmware; no boot firmware, no hardware revision',
        id, { sysObjectId: null, osVersion: '6.7.2', hwModel: 'QSW-M408-4C', fwVersion: null, fwUpgrade: null, serial: null });
    eq('...which with the agent\'s one word and its object ID reads as its OS',
        osText('1.3.6.1.2.1', 'SNMPV2', id.osVersion), 'Aricent ISS (firmware 6.7.2)');
    const stray: Served = { [`${ISS}.3.0`]: '9.9.9' };
    eq('a version with no model beside it is not an ISS tree: nothing is taken from it',
        (await readIdentity(fakeAgent(stray).session, 'Some agent')).osVersion, null);
    eq('an agent that serves neither: every field unanswered',
        await readIdentity(fakeAgent({}).session, 'Some agent'),
        { sysObjectId: null, osVersion: null, hwModel: null, fwVersion: null, fwUpgrade: null, serial: null });
    const mt = fakeAgent({ ...QSW, [SYS_OID]: '1.3.6.1.4.1.14988.1' });
    const mid = await readIdentity(mt.session, 'RouterOS CRS326-24G-2S+ 7.20.6 (stable)');
    eq('an agent of a family with its own rule is not asked the ISS names',
        [mt.gets.some((g) => g.includes(`${ISS}.1.0`)), mid.osVersion], [false, null]);
}

// THE SERIAL NUMBER (slice 78), read as the poll reads it. The OIDs are the
// ones the operator's shelf walks answered on; every value is made up, in
// the shape the walk's had.
console.log('\nthe serial number, read with the identity (poll.ts readIdentity)');
{
    const SYS_OID = '1.3.6.1.2.1.1.2.0';
    const ENT = '1.3.6.1.2.1.47.1.1.1.1';
    const MT = '1.3.6.1.4.1.14988.1.1';
    const APC = '1.3.6.1.4.1.318.1.1';
    // A RouterOS switch as walked (its model a stand-in): the serial at 7.3, RouterBOOT at 7.4 and 7.7, the board at 7.9.
    const ros = fakeAgent({
        [SYS_OID]: '1.3.6.1.4.1.14988.1', [`${MT}.4.4.0`]: '7.20.6', [`${MT}.7.3.0`]: 'HXX0LAB00001',
        [`${MT}.7.4.0`]: '7.7', [`${MT}.7.7.0`]: '7.20.6', [`${MT}.7.9.0`]: 'CRS326-24G-2S+',
    });
    eq('a MikroTik: its serial from its own tree, beside what was read before',
        await readIdentity(ros.session, 'RouterOS CRS326-24G-2S+'),
        { sysObjectId: '1.3.6.1.4.1.14988.1', osVersion: '7.20.6', hwModel: 'CRS326-24G-2S+', fwVersion: '7.7',
            fwUpgrade: '7.20.6', serial: 'HXX0LAB00001' });
    eq('...in the one request it already made, and ENTITY-MIB is not walked for it',
        [ros.gets.filter((g) => g.includes(`${MT}.7.3.0`)).length, ros.gets.length], [1, 2]);
    const ups = fakeAgent({
        [SYS_OID]: '1.3.6.1.4.1.318.1.3.27', [`${APC}.1.1.1.1.0`]: 'Smart-UPS SRT 2200', [`${APC}.1.1.2.5.0`]: 'SRT2200XLA',
        [`${APC}.1.1.2.3.0`]: 'ASLABUPS0000001',
    });
    const u = await readIdentity(ups.session, 'APC Web/SNMP Management Card (MB:v4.2.9 PF:v2.5.5.1)');
    eq('an APC UPS: the UPS\'s serial', [u.hwModel, u.serial], ['Smart-UPS SRT 2200 (SRT2200XLA)', 'ASLABUPS0000001']);
    // An AP7811B as walked answers BOTH the rack PDU's serial and the older switched PDU's, with the same value.
    const pdu = fakeAgent({
        [SYS_OID]: '1.3.6.1.4.1.318.1.3.4.8', [`${APC}.12.1.5.0`]: 'AP7811B', [`${APC}.12.1.6.0`]: 'ZALABPDU0000001',
        [`${APC}.4.1.5.0`]: 'ZALABPDU0000001',
    });
    const p = await readIdentity(pdu.session, 'APC Web/SNMP Management Card (MB:v4.2.9 PF:v3.0.0.12)');
    eq('an APC rack PDU: the PDU\'s serial', [p.hwModel, p.serial], ['AP7811B', 'ZALABPDU0000001']);
    const old = fakeAgent({ [SYS_OID]: '1.3.6.1.4.1.318.1.3.4.5', [`${APC}.4.1.5.0`]: 'WALABOLD0000001' });
    eq('...and one that answers only the older name', (await readIdentity(old.session, 'APC Web/SNMP Management Card')).serial,
        'WALABOLD0000001');
    // A Catalyst 9300's ENTITY-MIB as walked, by class: the stack at 1, the
    // chassis at 1000, a power supply at 1009, an uplink module at 1040.
    const C9300: Served = {
        [SYS_OID]: '1.3.6.1.4.1.9.1.2494',
        [`${ENT}.5.1`]: 11, [`${ENT}.5.1000`]: 3, [`${ENT}.5.1009`]: 6, [`${ENT}.5.1040`]: 9, [`${ENT}.5.1041`]: 10,
        [`${ENT}.11.1`]: 'STACK000001', [`${ENT}.11.1000`]: 'CHASSIS0001', [`${ENT}.11.1009`]: 'POWER000001',
        [`${ENT}.11.1040`]: 'MODULE00001', [`${ENT}.11.1041`]: '',
        [`${ENT}.13.1`]: 'C9300-48H', [`${ENT}.13.1000`]: 'C9300-48H',
    };
    const cat = await readIdentity(fakeAgent(C9300).session, 'Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.12.5');
    eq('a Catalyst: the chassis row\'s serial of the four it answers', [cat.hwModel, cat.serial], ['C9300-48H', 'CHASSIS0001']);
    const stack = await readIdentity(fakeAgent({ ...C9300, [`${ENT}.5.2000`]: 3, [`${ENT}.11.2000`]: 'CHASSIS0002' }).session, 'Cisco IOS Software');
    eq('...and with a second member, both', stack.serial, 'CHASSIS0001, CHASSIS0002');
    const bare = fakeAgent({ [`${ENT}.11.1`]: 'ONLYONE0001' });
    eq('gear no rule knows, answering serials and no class: the first', (await readIdentity(bare.session, 'Some switch')).serial, 'ONLYONE0001');
    const host = fakeAgent({ [SYS_OID]: '1.3.6.1.4.1.8072.3.2.10', [`${ENT}.11.1`]: 'NOTASKED' });
    eq('a host is not walked for one: nothing is taken from a table nobody asked',
        (await readIdentity(host.session, 'Linux box 6.8.0-149-generic')).serial, null);
    const iss = await readIdentity(fakeAgent(QSW).session, 'SNMPV2');
    eq('an ISS switch serves none: the model as before, no serial', [iss.hwModel, iss.serial], ['QSW-M408-4C', null]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
