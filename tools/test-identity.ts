// Device identity (src/collector/identity.ts) and the change alert
// (src/alerts/changes.ts), offline.
//
//   node tools/test-identity.ts
//
// The OS words over every sysDescr production's agents sent on 2026-10-19,
// the operator's shelf walks (snmpwalks: APC, Cisco IOS-XE under CML, Dell,
// FS, Netgear), and SNMPCanvas's own identity checks - each rule traced to
// a real string, and the strings no rule knows left as the agent wrote them.
// Then the model helpers, and the change alert at its edges.

import {
    summarizeOS, osText, familyOf, firstLine, routerosBoardFromDescr, unifiModelFromDescr, apcModel,
    pickEntityModel, firmwareLags, wantsEntityModel, cleanModel, wantsIdentityRead, isShippedIss,
    cleanSerial, pickEntitySerials, wantsEntitySerial, CHANGE_FIELD_WORDS, SERIAL_MAX, SERIAL_MEMBERS_MAX,
    processorName, PROCESSOR_UNNAMED,
} from '../src/collector/identity.ts';
import { deviceChangeConditions, deviceChangeKey, DEVICE_CHANGE_KIND } from '../src/alerts/changes.ts';
import {
    buildOverrideIndex, resolveRuleInfo, evaluate, BOOL_RULE_KINDS, DEVICE_CHANGE_DEFAULT, CHANGE_HOLD_S,
    type Override, type RulesConfig, type ScanDevice,
} from '../src/alerts/rules.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import { varsFor } from '../src/alerts/templates.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

const E = '1.3.6.1.4.1.';
console.log('device identity');

// --- production's agents, 2026-10-19 (sysObjectID not yet stored there: the words must not need it) ----
console.log('\nproduction\'s own descriptions, without a sysObjectID:');
const prod: Array<[string, string]> = [
    ['Hardware: AMD64 Family 26 Model 68 Stepping 0 AT/AT COMPATIBLE - Software: Windows Version 6.3 (Build 20348 Multiprocessor Free)',
        'Windows Server 2022 (build 20348)'],
    ['Hardware: Intel64 Family 15 Model 107 Stepping 1 AT/AT COMPATIBLE - Software: Windows Version 6.3 (Build 20348 Multiprocessor Free)',
        'Windows Server 2022 (build 20348)'],
    ['Linux pve-a 7.0.14-17-pve #1 SMP PREEMPT_DYNAMIC PMX 7.0.14-17 (2026-09-10T10:16Z) x86_64', 'Linux 7.0.14-17-pve (Proxmox)'],
    ['Linux rocky-a 6.12.0-211.66.1.el10_2.x86_64 #1 SMP PREEMPT_DYNAMIC Thu Oct 15 11:25:08 UTC 2026 x86_64',
        'Linux 6.12.0-211.66.1.el10_2.x86_64'],
    ['Linux ml-box 6.8.0-142-generic #142-Ubuntu SMP PREEMPT_DYNAMIC Wed Sep  2 14:24:27 UTC 2026 x86_64', 'Linux 6.8.0-142-generic'],
    ['Linux bench-a 7.0.0-38-generic #38-Ubuntu SMP PREEMPT_DYNAMIC Fri Sep  4 09:10:14 UTC 2026 x86_64', 'Linux 7.0.0-38-generic'],
    ['Linux raspberrypi 6.18.34+rpt-rpi-v8 #1 SMP PREEMPT Debian 1:6.18.34-1+rpt1 (2026-06-09) aarch64', 'Linux 6.18.34+rpt-rpi-v8'],
    ['RouterOS CRS326-24G-2S+ 7.24.5 (stable)', 'RouterOS 7.24.5 (stable)'],
    ['RouterOS CRS354-48G-4S+2Q+', 'RouterOS'],
    ['RouterOS CRS312-4C+8XG', 'RouterOS'],
    ['TrueNAS-13.0-U6.8 (0a1b2c3d4e). Hardware: amd64 AMD EPYC 4464P 12-Core Processor           running at 3700 MHz. Software: FreeBSD 13.1-RELEASE-p9 (revision 199506)',
        'TrueNAS 13.0-U6.8'],
    ['Windows 11 Home Build 26200.9711 x64; rsnmpagent 0.1', 'Windows 11 Home (build 26200.9711)'],
    ['Windows 11 Pro Build 26200.9711 x64; rsnmpagent 0.1', 'Windows 11 Pro (build 26200.9711)'],
    ['pfSense fw.example.lan 2.9.0-RELEASE FreeBSD 16.0-CURRENT amd64', 'pfSense 2.9.0 (FreeBSD 16.0-CURRENT)'],
];
for (const [d, want] of prod) eq(`${d.slice(0, 54)}... -> ${want}`, summarizeOS(null, d), want);
eq('UniFi without its family: no rule - the agent\'s own words stand', [summarizeOS(null, 'U6-Lite 6.6.77.15402'),
    osText(null, 'U6-Lite 6.6.77.15402')], [null, 'U6-Lite 6.6.77.15402']);

console.log('\nwith the family and the vendor\'s version, as the identity read supplies them:');
eq('RouterOS 7.20 has no version in its description: MIKROTIK-MIB\'s fills it in',
    summarizeOS(E + '14988.1', 'RouterOS CRS354-48G-4S+2Q+', '7.20.6'), 'RouterOS 7.20.6');
eq('RouterOS 7.24 carries its own, read every poll, and it wins over a stale MIB read',
    summarizeOS(E + '14988.1', 'RouterOS CRS326-24G-2S+ 7.24.5 (stable)', '7.20.4'), 'RouterOS 7.24.5 (stable)');
eq('UniFi with its family', summarizeOS(E + '41112', 'U6-Mesh 6.6.65.15248'), 'UniFi 6.6.65.15248');
eq('Windows by family alone', summarizeOS(E + '311.1.1.3.1.3', 'Hardware: x86 - Software: Windows Version 6.3 (Build 22631 Multiprocessor Free)'),
    'Windows 11 23H2 (build 22631)');

console.log('\nWindows builds named only where the build says one thing:');
for (const [b, want] of [[20348, 'Windows Server 2022 (build 20348)'], [26100, 'Windows (build 26100)'], [17763, 'Windows (build 17763)'],
    [14393, 'Windows (build 14393)'], [19045, 'Windows 10 22H2 (build 19045)']] as Array<[number, string]>) {
    eq(`build ${b}`, summarizeOS(null, `Hardware: x - Software: Windows Version 6.3 (Build ${b} Multiprocessor Free)`), want);
}

// --- the operator's shelf walks ------------------------------------------------------
console.log('\nthe shelf walks:');
eq('APC AP9641 (UPS card)', summarizeOS(E + '318.1.3.27',
    'APC Web/SNMP Management Card (MB:v4.2.9 PF:v2.5.3.2 PN:apc_hw21_aos_2.5.3.2.bin AF1:v2.5.3.3 AN1:apc_hw21_su_2.5.3.3.bin MN:AP9641 HR:5 SN: SanitizedSerial MD:01/11/2026) (Embedded PowerNet SNMP Agent SW v2.2 compatible)'),
'APC AOS v2.5.3.2');
eq('APC AP7811B (rack PDU), no family needed', summarizeOS(null,
    'APC Web/SNMP Management Card (MB:v4.2.9 PF:v3.0.0.12 PN:apc_hw21_aos_3.0.0.12.bin AF1:v3.0.0.5 AN1:apc_hw21_rpdu2g_3.0.0.5.bin MN:AP7811B HR:B3 SN: SanitizedSerial MD:07/18/2024) '),
'APC AOS v3.0.0.12');
eq('Cisco CSR1000v under CML: IOS-XE', summarizeOS(E + '9.1.1537',
    'Cisco IOS Software [Amsterdam], Virtual XE Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.3.8a, RELEASE SOFTWARE (fc3)'),
'IOS-XE 17.3.8a');
eq('...and its multi-line form, as a real agent sends it', summarizeOS(E + '9.1.1537',
    'Cisco IOS Software [Amsterdam], Virtual XE Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.3.8a, RELEASE SOFTWARE (fc3)\r\nTechnical Support: http://www.cisco.com/techsupport\r\nCopyright (c) 1986-2023 by Cisco Systems, Inc.'),
'IOS-XE 17.3.8a');
eq('classic IOS, the form Cisco documents', summarizeOS(null,
    'Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.0(2)SE11, RELEASE SOFTWARE (fc3)'), 'IOS 15.0(2)SE11');
// IOS-XE that does not say so (2026-10-21): the demo's ISR4331 read "IOS 17.9.4a".
eq('an ISR4000 names only its IOSD image: IOS-XE', summarizeOS(E + '9.1.2068',
    'Cisco IOS Software [Cupertino], ISR Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.9.4a, RELEASE SOFTWARE (fc3)'),
'IOS-XE 17.9.4a');
eq('...so does an ASR1000', summarizeOS(null,
    'Cisco IOS Software [Amsterdam], ASR1000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.3.1, RELEASE SOFTWARE (fc4)'),
'IOS-XE 17.3.1');
eq('a Catalyst 3850 on 16.x names neither: every version from 16 is IOS-XE', summarizeOS(null,
    'Cisco IOS Software [Fuji], Catalyst L3 Switch Software (CAT3K_CAA-UNIVERSALK9-M), Version 16.9.5, RELEASE SOFTWARE (fc1)'),
'IOS-XE 16.9.5');
eq('the older IOS-XE that says so, on version 3', summarizeOS(null,
    'Cisco IOS Software, IOS-XE Software, Catalyst L3 Switch Software (CAT3K_CAA-UNIVERSALK9-M), Version 03.06.06E RELEASE SOFTWARE (fc1)'),
'IOS-XE 03.06.06E');
eq('an ISR G2 on 15.x stays classic IOS', summarizeOS(null,
    'Cisco IOS Software, C2900 Software (C2900-UNIVERSALK9-M), Version 15.7(3)M8, RELEASE SOFTWARE (fc2)'), 'IOS 15.7(3)M8');
eq('NX-OS', summarizeOS(null, 'Cisco NX-OS(tm) n9000, Software (n9000-dk9), Version 9.3(8), RELEASE SOFTWARE'), 'NX-OS 9.3(8)');
eq('ASA', summarizeOS(null, 'Cisco Adaptive Security Appliance Version 9.16(3)'), 'ASA 9.16(3)');
for (const d of ['16-port 10/100/1000 Gigabit Switch', 'Dell Networking X1008 1Gb Switch', 'FS Campus Switch (S5860-20SQ) By FS.COM Inc',
    'GS108Tv2', 'SNMPCanvas fleet mock - Linux lab-node-16100 6.8.0 x86_64']) {
    eq(`no rule for "${d}": its own words`, [summarizeOS(null, d), osText(null, d)], [null, d]);
}

// --- parity with SNMPCanvas's own checks -------------------------------------------------
console.log('\nSNMPCanvas\'s own cases, where the rule carried over:');
eq('Proxmox host', summarizeOS(E + '8072.3.2.10', 'Linux pve-1 6.17.2-1-pve #1 SMP PREEMPT_DYNAMIC PMX 6.17.2-1 (2025-10-21T11:55Z) x86_64'),
    'Linux 6.17.2-1-pve (Proxmox)');
eq('AMI BMC (hostname "(none)")', summarizeOS(E + '8072.3.2.10', 'Linux (none) 3.18.0 #1 Thu Mar 7 09:57:34 CST 2024 armv6l'), 'Linux 3.18.0');
eq('UniFi', summarizeOS(E + '41112', 'U6-LR 6.6.65.15248'), 'UniFi 6.6.65.15248');
eq('RouterOS with nothing to go on', summarizeOS(E + '14988.1', 'RouterOS CRS312-4C+8XG'), 'RouterOS');
eq('an unknown appliance: the parent clipped at 48, here the first line up to 120',
    osText(E + '99999.1', 'Some Appliance OS 4.2 build 7 with a very long tail that goes on and on and on'),
    'Some Appliance OS 4.2 build 7 with a very long tail that goes on and on and on');

console.log('\nthe smaller rules:');
eq('families', ['1.3.6.1.4.1.14988.1', '.1.3.6.1.4.1.9.1.1537', '1.3.6.1.4.1.8072.3.2.10', '1.3.6.1.4.1.674.10895.3027', null]
    .map((o) => familyOf(o)), ['routeros', 'cisco', 'netsnmp', null, null]);
eq('empty is nothing, not an empty string', [summarizeOS(null, ''), osText(null, '   '), firstLine(null)], [null, null, null]);
eq('a first line is one line, collapsed and clipped', [firstLine('a  b\r\nc'), firstLine('x'.repeat(200), 10)],
    ['a b', `${'x'.repeat(9)}…`]);
eq('RouterOS board from its description, not a version', [routerosBoardFromDescr('RouterOS CRS354-48G-4S+2Q+'),
    routerosBoardFromDescr('RouterOS 7.24.5'), routerosBoardFromDescr('Linux x')], ['CRS354-48G-4S+2Q+', null, null]);
eq('UniFi model from its description', [unifiModelFromDescr('U6-LR 6.6.77.15402'), unifiModelFromDescr('U6-Mesh 6.6.65.15248'),
    unifiModelFromDescr('Linux x 1.2')], ['U6-LR', 'U6-Mesh', null]);
eq('APC model, with its SKU when it says more', [apcModel('Smart-UPS SRT 2200', 'SRT2200XLA', null), apcModel('SMX3000', 'SMX3000', null),
    apcModel(null, null, 'AP7811B'), apcModel('', '', '')], ['Smart-UPS SRT 2200 (SRT2200XLA)', 'SMX3000', 'AP7811B', null]);
eq('ENTITY-MIB: model names first, then names, the first non-empty', [
    pickEntityModel(new Map([['1', ''], ['2', 'C9300-48P']]), new Map([['1', 'Switch 1']])),
    pickEntityModel(new Map(), new Map([['1', 'Dell Networking X1008']])),
    pickEntityModel(new Map([['1', '  ']]), null)], ['C9300-48P', 'Dell Networking X1008', null]);
eq('a model is one line of at most 80', cleanModel(`${'M'.repeat(100)}\nsecond`)?.length, 80);
eq('boot firmware behind its RouterOS', [firmwareLags('7.7', '7.20.1'), firmwareLags('7.24.5', '7.24.5'), firmwareLags(null, '7.20.1')],
    [true, false, false]);
eq('only gear with no rule (and Cisco) is walked for ENTITY-MIB',
    [wantsEntityModel(null), wantsEntityModel('cisco'), wantsEntityModel('netsnmp'), wantsEntityModel('routeros')], [true, true, false, false]);

// --- the serial number (slice 78) ---------------------------------------------------------
//
// Every value here is MADE UP. The shapes are the shelf walks' - a MikroTik's
// twelve characters, an APC's fifteen, a Catalyst's eleven - and the classes
// and indexes are a Catalyst 9300's as walked: the stack at 1, the chassis at
// 1000, a power supply and an uplink module under it.
console.log('\nthe serial number (slice 78):');
eq('a serial as stored: one line, trimmed; blank is none',
    [cleanSerial('  HXX0LAB00001 \n'), cleanSerial(''), cleanSerial('   '), cleanSerial(null), cleanSerial('FIRST\nSECOND')],
    ['HXX0LAB00001', null, null, null, 'FIRST']);
eq('...at most 64 characters, and an agent\'s own placeholder is kept as sent',
    [cleanSerial('S'.repeat(70))?.length, SERIAL_MAX, cleanSerial('To Be Filled By O.E.M.')], [64, 64, 'To Be Filled By O.E.M.']);
const CLS = new Map<string, unknown>([['1', 11], ['1000', 3], ['1005', 5], ['1009', 6], ['1040', 9], ['1041', 10]]);
const SER = new Map<string, unknown>([['1', 'STACK000001'], ['1000', 'CHASSIS0001'], ['1005', ''], ['1009', 'POWER000001'],
    ['1040', 'MODULE00001'], ['1041', '']]);
eq('a switch: its chassis row\'s serial - not the stack\'s, the power supply\'s or the module\'s',
    pickEntitySerials(SER, CLS), 'CHASSIS0001');
// 1. chassis rows, in index order, each distinct serial, joined.
eq('a stack of two: each member\'s, in index order however the walk arrived',
    pickEntitySerials(new Map<string, unknown>([['2000', 'CHASSIS0002'], ...SER]), new Map<string, unknown>([['2000', 3], ...CLS])),
    'CHASSIS0001, CHASSIS0002');
eq('...the index is a number: member 10 comes after member 9',
    pickEntitySerials(new Map<string, unknown>([['10000', 'TENTH'], ['9000', 'NINTH']]), new Map<string, unknown>([['10000', 3], ['9000', 3]])),
    'NINTH, TENTH');
eq('the same serial on two chassis rows is said once',
    pickEntitySerials(new Map<string, unknown>([['1000', 'SAME'], ['2000', 'SAME']]), new Map<string, unknown>([['1000', 3], ['2000', 3]])), 'SAME');
// 2. no chassis row has one: the stack row's.
eq('no chassis row has a serial: the stack row\'s',
    pickEntitySerials(new Map<string, unknown>([['1', 'STACK000001'], ['1000', ''], ['1009', 'POWER000001']]),
        new Map<string, unknown>([['1', 11], ['1000', 3], ['1009', 6]])), 'STACK000001');
// 3. the agent answers no class at all: the first serial it gives.
eq('no class answered at all: the first serial, by index',
    pickEntitySerials(new Map<string, unknown>([['7', 'SEVENTH'], ['1', ''], ['3', 'THIRD']]), new Map()), 'THIRD');
eq('...and with no class map at all', pickEntitySerials(new Map<string, unknown>([['1', 'ONLYONE']]), null), 'ONLYONE');
// 4. classes answered, none a chassis or a stack: nothing.
eq('classes answered and none is a chassis or a stack: nothing - a power supply\'s serial is not the device\'s',
    pickEntitySerials(new Map<string, unknown>([['1009', 'POWER000001'], ['1040', 'MODULE00001']]),
        new Map<string, unknown>([['1009', 6], ['1040', 9]])), null);
// 5. nothing to read.
eq('no serial anywhere: nothing',
    [pickEntitySerials(new Map(), CLS), pickEntitySerials(null, null), pickEntitySerials(new Map<string, unknown>([['1000', '  ']]), CLS)],
    [null, null, null]);
eq('a walk gives buffers and numbers as often as strings',
    pickEntitySerials(new Map<string, unknown>([['1000', Buffer.from('CHASSIS0001')]]), new Map<string, unknown>([['1000', '3']])),
    'CHASSIS0001');
{
    const many = new Map<string, unknown>();
    const cls = new Map<string, unknown>();
    for (let i = 1; i <= 20; i++) { many.set(String(i * 1000), `MEMBER${String(i).padStart(5, '0')}`); cls.set(String(i * 1000), 3); }
    const s = pickEntitySerials(many, cls) ?? '';
    eq('a stack past sixteen members lists sixteen and says how many more',
        [s.split(', ').length, s.startsWith('MEMBER00001, MEMBER00002'), s.endsWith('MEMBER00016 (+4 more)'), SERIAL_MEMBERS_MAX],
        [16, true, true, 16]);
}
eq('ENTITY-MIB is asked for a serial where it is asked for a model, and nowhere else',
    [wantsEntitySerial(null), wantsEntitySerial('cisco'), wantsEntitySerial('routeros'), wantsEntitySerial('apc'),
        wantsEntitySerial('unifi'), wantsEntitySerial('netsnmp'), wantsEntitySerial('windows')],
    [true, true, false, false, false, false, false]);
eq('a recorded change names the field in words', [CHANGE_FIELD_WORDS.serial, CHANGE_FIELD_WORDS.firmware], ['serial number', 'boot firmware']);

console.log('\nAricent\'s ISS as it ships (a QNAP QSW walked in July and again in November 2026):');
eq('one word for a description and mib-2 for an object ID: named - with the stack\'s firmware once its tree has been read',
    [summarizeOS('1.3.6.1.2.1', 'SNMPV2', null), summarizeOS('1.3.6.1.2.1', 'SNMPV2', '6.7.2'), summarizeOS('.1.3.6.1.2.1', ' SNMPV2 ', '6.7.2')],
    ['Aricent ISS', 'Aricent ISS (firmware 6.7.2)', 'Aricent ISS (firmware 6.7.2)']);
eq('the word alone, or the object ID alone, names nothing: the agent\'s own line stands',
    [summarizeOS('1.3.6.1.4.1.99999.1', 'SNMPV2', '6.7.2'), osText(null, 'SNMPV2', '6.7.2'), summarizeOS('1.3.6.1.2.1', 'Some switch', '6.7.2'),
        osText('1.3.6.1.2.1', 'Some switch', '6.7.2')],
    [null, 'SNMPV2', null, 'Some switch']);
eq('a description that names itself wins over a version left behind by another device at the address',
    summarizeOS('1.3.6.1.4.1.8072.3.2.10', 'Linux host 6.8.0-45-generic #45-Ubuntu SMP', '6.7.2'), 'Linux 6.8.0-45-generic');
eq('the pair is both or nothing', [isShippedIss('1.3.6.1.2.1', 'SNMPV2'), isShippedIss(null, 'SNMPV2'), isShippedIss('1.3.6.1.2.1', null),
    isShippedIss('1.3.6.1.2.1.1', 'SNMPV2')], [true, false, false, false]);

console.log('\nwhen the poll reads the identity:');
const want = (o: Partial<Parameters<typeof wantsIdentityRead>[0]>) => wantsIdentityRead({
    inventory: false, neverRead: false, restarted: false, storedOs: 'RouterOS 7.20.6', osNow: 'RouterOS 7.20.6', ...o });
eq('an ordinary poll: no', want({}), false);
eq('the inventory, a device never read, a restart: yes', [want({ inventory: true }), want({ neverRead: true }), want({ restarted: true })],
    [true, true, true]);
eq('a description that moved, with no restart the uptime could show (the lab drill): yes',
    want({ osNow: 'RouterOS 7.24.5 (stable)' }), true);
eq('no stored words yet, or none now: no (the never-read rule covers the first)', [want({ storedOs: null, osNow: 'X' }),
    want({ osNow: null })], [false, false]);
eq('a release that learns a family\'s words - the stored line is the agent\'s one word, the words now name it: read at once',
    want({ storedOs: 'SNMPV2', osNow: osText('1.3.6.1.2.1', 'SNMPV2', null) }), true);

// --- the change alert -----------------------------------------------------------------
console.log('\nthe change alert (alerts/changes.ts):');
eq('ships off, warn, a yes/no rule, held half an hour', [DEVICE_CHANGE_DEFAULT, DEFAULT_RULES.deviceChange, BOOL_RULE_KINDS.has(DEVICE_CHANGE_KIND),
    CHANGE_HOLD_S], [{ enabled: false, severity: 'warn' }, { enabled: false, severity: 'warn' }, true, 1800]);
const dev = (o: Partial<ScanDevice> = {}): ScanDevice => ({
    name: 'R1', host: '10.0.0.1', status: 'up', changeAgeS: 60, changeText: 'OS RouterOS 7.20.6 -> RouterOS 7.24.5 (stable)',
    changePlanned: false, ...o,
});
const on: Override = { scope: 'kind', kind: DEVICE_CHANGE_KIND, enabled: true };
const run = (d: ScanDevice[], overrides: Override[] = [on], extra: Partial<RulesConfig> = {}) =>
    deviceChangeConditions({ devices: d }, { ...DEFAULT_RULES, ...extra, overrides });
eq('off by default: no condition at all', run([dev()], []).length, 0);
const c = run([dev()])[0];
eq('on for every device: a recent change raises its warn, the label says what changed',
    c && [c.key, c.severity, c.label, c.kind], [deviceChangeKey('R1'), 'warn',
        'R1 (10.0.0.1) changed: OS RouterOS 7.20.6 -> RouterOS 7.24.5 (stable)', 'device-change']);
eq('past the hold: severity null, so it clears - with the same words', (() => {
    const x = run([dev({ changeAgeS: CHANGE_HOLD_S })])[0];
    return x && [x.severity, x.label.endsWith('(stable)')];
})(), [null, true]);
eq('a stack\'s member replaced: the alert\'s words are the record\'s', run([dev({
    changeText: 'serial number CHASSIS0001, CHASSIS0002 -> CHASSIS0001, CHASSIS0003',
})])[0]?.label, 'R1 (10.0.0.1) changed: serial number CHASSIS0001, CHASSIS0002 -> CHASSIS0001, CHASSIS0003');
eq('inside a maintenance window: recorded, raises nothing', run([dev({ changePlanned: true })])[0]?.severity, null);
eq('no change on record: a condition, severity null', run([dev({ changeAgeS: null, changeText: null })])[0]?.severity, null);
eq('transient or muted: nothing', [run([dev({ transient: true })]).length, run([dev({ muted: true })]).length], [0, 0]);
eq('one device on, the rest off', run([dev(), dev({ name: 'R2' })], [{ scope: 'host-kind', host: 'R2', kind: DEVICE_CHANGE_KIND, enabled: true }])
    .map((x) => x.host), ['R2']);
eq('on for every device, one turned off', run([dev(), dev({ name: 'R2' })], [on, { scope: 'host-kind', host: 'R1', kind: DEVICE_CHANGE_KIND, enabled: false }])
    .map((x) => x.host), ['R2']);
eq('the config can turn it on, at crit', run([dev()], [], { deviceChange: { enabled: true, severity: 'crit' } })[0]?.severity, 'crit');
eq('resolveRuleInfo knows it (off: no rule)', resolveRuleInfo(buildOverrideIndex([]), DEFAULT_RULES, DEVICE_CHANGE_KIND, null, 'R1'),
    { source: 'none', muted: false, levels: null });
eq('evaluate() is untouched by it', evaluate({ devices: [dev()] }, { ...DEFAULT_RULES, overrides: [on] })
    .some((x) => x.kind === DEVICE_CHANGE_KIND), false);
eq('the detail a notification carries', varsFor({ kind: DEVICE_CHANGE_KIND, severity: 'warn', value: null, unit: '' } as never, 'raise').detail,
    'what the device runs or is changed - an upgrade, a downgrade, or a part swapped');

// A PROCESSOR ITS AGENT CANNOT NAME (2026-11-24). Two Windows guests on a
// real fleet answered the processor's name with "Unknown Processor Type",
// and it was stored and shown where a model would be. Three answers, each
// told apart, because the store does a different thing with each.
console.log('\nthe processor as its agent names it:');
eq('a name is kept as written', processorName('AMD Ryzen 9 7950X 16-Core Processor'), 'AMD Ryzen 9 7950X 16-Core Processor');
eq('less the vendor prefix, as before', [processorName('GenuineIntel: Intel(R) N150'), processorName('AuthenticAMD: AMD EPYC 7302P')],
    ['Intel(R) N150', 'AMD EPYC 7302P']);
eq('its inner spacing is the agent\'s own', processorName('Intel(R) Core(TM) i7-8700 CPU  @ 3.20GHz'), 'Intel(R) Core(TM) i7-8700 CPU  @ 3.20GHz');
eq('the placeholder is an answer of none', processorName('Unknown Processor Type'), PROCESSOR_UNNAMED);
eq('whatever its case and spacing', [processorName('  unknown   processor TYPE '), processorName('UNKNOWN PROCESSOR TYPE')], ['', '']);
eq('and after a vendor prefix', processorName('GenuineIntel: Unknown Processor Type'), '');
eq('no answer is no answer', [processorName(null), processorName(undefined)], [null, null]);
eq('an empty answer keeps what is stored, as before', [processorName(''), processorName('   ')], [null, null]);
eq('a name that only contains the words is a name', processorName('Unknown Processor Type 2 (rev B)'), 'Unknown Processor Type 2 (rev B)');
eq('a virtual processor that names itself is kept', processorName('QEMU Virtual CPU version 2.5+'), 'QEMU Virtual CPU version 2.5+');
eq('an answer of none is the empty string and nothing else', PROCESSOR_UNNAMED, '');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
