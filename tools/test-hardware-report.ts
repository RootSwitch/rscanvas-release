// The hardware report (src/reports/hardware.ts) and who may do what with it,
// offline.
//
//   node tools/test-hardware-report.ts
//
// What a page shows for a value that may be the agent's or typed; the lines,
// the counts, the filter and the CSV; what typing refuses; the three rights
// (read, export, type) by role; and that no board's projection names a
// serial. Every serial here is made up.

import fs from 'node:fs';
import {
    shown, hardwareLines, filterLines, hardwareSummary, summaryWords, hardwareCsv, cleanTyped,
    HARDWARE_CSV_COLUMNS, TYPED_MAX, type HardwareRow,
} from '../src/reports/hardware.ts';
import { authorize, type Principal } from '../src/auth/authorize.ts';

process.exitCode = 1;
let pass = 0, fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

console.log('the hardware report');

// --- one value, two sources -----------------------------------------------------------
console.log('\na value that may be typed:');
eq('the agent\'s, where nothing is typed', shown(null, 'CRS326-24G-2S+'), { value: 'CRS326-24G-2S+', source: 'agent', agent: null });
eq('a typed value wins, and the agent\'s is kept beside it where it says something else',
    shown('MS-01', 'To Be Filled By O.E.M.'), { value: 'MS-01', source: 'typed', agent: 'To Be Filled By O.E.M.' });
eq('...and is not repeated where the two agree', shown('CRS326-24G-2S+', 'CRS326-24G-2S+'), { value: 'CRS326-24G-2S+', source: 'typed', agent: null });
eq('typed where the agent gives none', shown('SB8200', null), { value: 'SB8200', source: 'typed', agent: null });
eq('neither: blank, and no source', shown(null, null), { value: null, source: null, agent: null });
eq('a typed value of spaces is none - the agent\'s shows', shown('   ', 'AP7811B'), { value: 'AP7811B', source: 'agent', agent: null });

// --- the lines --------------------------------------------------------------------------
const row = (o: Partial<HardwareRow>): HardwareRow => ({
    name: 'x', host: '10.0.0.1', enabled: true, snmp_enabled: true, location: null, application: null,
    hw_model: null, model_typed: null, serial: null, serial_typed: null, os_summary: null, fw_version: null,
    fw_upgrade: null, cpu_model: null, sys_object_id: null, identity_ts: null, changed_ts: null, changed_field: null, ...o,
});
const ROWS: HardwareRow[] = [
    row({ name: 'sw-10', host: '10.0.0.10', location: 'Floor 2', application: 'Network', hw_model: 'CRS326-24G-2S+',
        serial: 'HXX0LAB00010', os_summary: 'RouterOS 7.25.1', fw_version: '7.7', fw_upgrade: '7.25.1',
        identity_ts: new Date('2026-11-22T16:01:33Z'), changed_ts: new Date('2026-11-22T15:58:03Z'), changed_field: 'os' }),
    row({ name: 'sw-2', host: '10.0.0.2', location: 'Floor 0', application: 'Network', hw_model: 'C9300-48H',
        serial: 'CHASSIS0001, CHASSIS0002', os_summary: 'IOS-XE 17.12.5', fw_version: '7.25.1', fw_upgrade: '7.25.1',
        changed_ts: '2026-11-20T02:00:00.000Z', changed_field: 'serial' }),
    row({ name: 'Host-A', host: '10.0.0.20', location: 'Floor 1', application: 'Hosts', os_summary: 'Linux 6.8.0-149-generic',
        cpu_model: 'Intel(R) N150', model_typed: 'MS-01', serial_typed: 'TYPED0001' }),
    row({ name: 'host-b', host: '10.0.0.21', os_summary: 'Linux 6.8.0-149-generic', cpu_model: 'Intel(R) N150', changed_field: 'os' }),
    row({ name: 'Modem', host: '192.0.2.1', snmp_enabled: false, serial_typed: 'MODEM0001', location: '  ' }),
    row({ name: 'Old', host: '10.0.0.99', enabled: false, hw_model: 'AP7811B', serial: 'ZALABPDU0000001', serial_typed: 'ZALABPDU0000009' }),
];
const lines = hardwareLines(ROWS);
console.log('\nthe lines:');
eq('one a device, by name - letters whatever their case, and sw-2 before sw-10',
    lines.map((l) => l.name), ['Host-A', 'host-b', 'Modem', 'Old', 'sw-2', 'sw-10']);
const by = (n: string) => lines.find((l) => l.name === n)!;
eq('a switch: the agent\'s model and serial, its firmware and the one on offer when that is another',
    [by('sw-10').model, by('sw-10').modelSource, by('sw-10').serial, by('sw-10').serialSource, by('sw-10').firmware, by('sw-10').firmwareOffered],
    ['CRS326-24G-2S+', 'agent', 'HXX0LAB00010', 'agent', '7.7', '7.25.1']);
eq('firmware that is the one on offer names no offer', [by('sw-2').firmware, by('sw-2').firmwareOffered], ['7.25.1', null]);
eq('a stack\'s members are the one cell', by('sw-2').serial, 'CHASSIS0001, CHASSIS0002');
eq('a host: what was typed, marked, and the processor kept apart from the model',
    [by('Host-A').model, by('Host-A').modelSource, by('Host-A').serial, by('Host-A').serialSource, by('Host-A').processor],
    ['MS-01', 'typed', 'TYPED0001', 'typed', 'Intel(R) N150']);
eq('a host nobody typed for: no model and no serial - its processor is not a model',
    [by('host-b').model, by('host-b').serial, by('host-b').processor], [null, null, 'Intel(R) N150']);
eq('how each is reached', lines.map((l) => l.polled), ['snmp', 'snmp', 'ping', 'off', 'snmp', 'snmp']);
eq('a typed serial over a different one from the agent keeps the agent\'s beside it',
    [by('Old').serial, by('Old').serialSource, by('Old').serialAgent], ['ZALABPDU0000009', 'typed', 'ZALABPDU0000001']);
eq('when the identity was read and last changed, as ISO; a field with no time is no change',
    [by('sw-10').readAt, by('sw-10').changedAt, by('sw-10').changedField, by('sw-2').changedAt, by('host-b').changedField],
    ['2026-11-22T16:01:33.000Z', '2026-11-22T15:58:03.000Z', 'os', '2026-11-20T02:00:00.000Z', null]);
eq('a blank location is none', by('Modem').location, null);

// --- the filter ---------------------------------------------------------------------------
console.log('\nthe filter:');
const names = (q: string | null) => filterLines(lines, q).map((l) => l.name);
eq('blank is every line', [names('').length, names('   ').length, names(null).length], [6, 6, 6]);
eq('part of a serial, whatever the case', names('chassis0002'), ['sw-2']);
eq('a model', names('crs326'), ['sw-10']);
eq('a location, as a phrase: "floor 2" is not a Floor 1 device with a 2 in its address', names('floor 2'), ['sw-10']);
eq('...spaces in it are spaces of any length', names('  Floor   2 '), ['sw-10']);
eq('a phrase is inside one value - words from two of them find nothing', names('network floor'), []);
eq('the agent\'s serial a typed one hides can still be found', names('PDU0000001'), ['Old']);
eq('an address', names('192.0.2'), ['Modem']);
eq('a processor finds the hosts', names('n150'), ['Host-A', 'host-b']);

// --- the counts -----------------------------------------------------------------------------
console.log('\nthe counts:');
const s = hardwareSummary(lines);
// By hand: models - sw-10, sw-2, Old (agent), Host-A (typed) = 4, 1 typed. Serials - sw-10, sw-2 (agent),
// Host-A, Modem, Old (typed) = 5, 3 typed. Neither - host-b = 1.
eq('counted', s, { devices: 6, withModel: 4, modelTyped: 1, withSerial: 5, serialTyped: 3, neither: 1 });
eq('...and said', summaryWords(s), '6 devices: a model for 4 (1 typed), a serial for 5 (3 typed); 1 with neither.');
eq('nothing typed says nothing of typing', summaryWords(hardwareSummary(hardwareLines([ROWS[0]!, ROWS[3]!]))),
    '2 devices: a model for 1, a serial for 1; 1 with neither.');
eq('one device, all known', summaryWords(hardwareSummary(hardwareLines([ROWS[0]!]))), '1 device: a model for 1, a serial for 1.');
eq('none', summaryWords(hardwareSummary([])), 'no device');

// --- the CSV ----------------------------------------------------------------------------------
console.log('\nthe CSV:');
const csv = hardwareCsv(lines).split('\n');
eq('a header and a row a device', [csv.length - 1, csv[csv.length - 1]], [7, '']);
eq('the header', csv[0], HARDWARE_CSV_COLUMNS.map((c) => `"${c}"`).join(','));
eq('a switch\'s row, every cell quoted',
    csv[6], '"sw-10","10.0.0.10","Floor 2","Network","CRS326-24G-2S+","agent","","HXX0LAB00010","agent","","RouterOS 7.25.1",'
        + '"7.7","7.25.1","","snmp","2026-11-22T16:01:33.000Z","2026-11-22T15:58:03.000Z","OS"');
eq('a typed row says where each value came from, and the agent\'s own beside the serial',
    csv[4], '"Old","10.0.0.99","","","AP7811B","agent","","ZALABPDU0000009","typed","ZALABPDU0000001","","","","","off","","",""');
eq('the field a change was in, in words', csv[5]?.endsWith('"2026-11-20T02:00:00.000Z","serial number"'), true);
const hostile = hardwareCsv(hardwareLines([row({ name: 'h', model_typed: '=HYPERLINK("http://x","y")', serial_typed: '+1 800 555' })])).split('\n')[1]!;
eq('typed text that begins like a formula is not one in a spreadsheet, and its quotes are doubled',
    [hostile.includes('"\'=HYPERLINK(""http://x"",""y"")"'), hostile.includes('"\'+1 800 555"')], [true, true]);

// --- what typing may store ----------------------------------------------------------------------
console.log('\ntyping:');
eq('one line, trimmed', cleanTyped('  MS-01 \n', 'model'), { ok: true, value: 'MS-01' });
eq('blank, spaces, null and absent are all "none"',
    [cleanTyped('', 'serial'), cleanTyped('   ', 'serial'), cleanTyped(null, 'serial'), cleanTyped(undefined, 'serial')],
    [{ ok: true, value: null }, { ok: true, value: null }, { ok: true, value: null }, { ok: true, value: null }]);
eq(`${TYPED_MAX} characters are kept`, cleanTyped('S'.repeat(TYPED_MAX), 'serial'), { ok: true, value: 'S'.repeat(80) });
eq('one more is refused, with the count - never cut', cleanTyped('S'.repeat(TYPED_MAX + 1), 'serial'),
    { ok: false, detail: 'a serial is at most 80 characters - this is 81' });
eq('a second line is refused', cleanTyped('ONE\nTWO', 'serial'), { ok: false, detail: 'a serial is one line' });
eq('a control character is refused', cleanTyped('AB\tCD', 'model'), { ok: false, detail: 'a model cannot hold a control character' });
eq('a number is not text', cleanTyped(12345, 'serial'), { ok: false, detail: 'serial must be text' });
eq('letters of any alphabet count one each', cleanTyped('é'.repeat(80), 'model').ok, true);

// --- who may read it, take it away, and type ------------------------------------------------------
console.log('\nthe three rights:');
const user = (role: 'viewer' | 'operator' | 'admin'): Principal => ({ kind: 'user', id: 1, username: 'u', role });
const may = (p: Principal) => (['devices.read', 'hardware.export', 'device.group'] as const).map((a) => authorize(p, a).allowed);
eq('a viewer reads the report and may neither export it nor type', may(user('viewer')), [true, false, false]);
eq('an operator may do all three', may(user('operator')), [true, true, true]);
eq('an admin may do all three', may(user('admin')), [true, true, true]);
eq('a wall display may do none of them', may({ kind: 'display', tokenId: 1, boardId: 1, label: 'wall' }), [false, false, false]);
eq('nobody signed in may do none', may({ kind: 'anonymous' }), [false, false, false]);

// --- no board carries a serial ---------------------------------------------------------------------
//
// A board's projection is one statement (OPS.boardProjection): what a wall
// display with nothing but a token is sent. Held here against its text, with
// its comments taken out - the lab holds it against served bytes.
console.log('\na board\'s projection:');
{
    const src = fs.readFileSync(new URL('../src/store/ops.ts', import.meta.url), 'utf8');
    const a = src.indexOf('    boardProjection: (');
    const next = /\n    [a-zA-Z]+: \(/g;
    next.lastIndex = a + 30;
    const b = next.exec(src)?.index ?? -1;
    const statement = a < 0 || b < 0 ? '' : src.slice(a, b).split('\n').filter((l) => !/^\s*(--|\/\/|\*|\/\*)/.test(l)).join('\n');
    eq('found, whole', [a > 0, b > a, statement.includes('jsonb_build_object'), statement.length > 4000], [true, true, true, true]);
    eq('names no serial, typed or read', /serial/i.test(statement), false);
    eq('its hardware field is the typed model, else the agent\'s, else the processor',
        statement.includes("('hardware', to_jsonb(coalesce(d.model_typed, d.hw_model, d.cpu_model)))"), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail === 0) process.exitCode = 0;
