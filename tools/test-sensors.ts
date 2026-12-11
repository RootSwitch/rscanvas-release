// The sensors slice's pure half: the parent's selection rules and value
// table, held to assertions so the port cannot drift from the choices it
// promised to carry. Same standing as test-machine, test-reach, test-events.
//
// PROVEN ABLE TO FAIL, 2026-08-14 - eight defects planted in the shipped
// module, every one caught, each named for the OPERATIONAL failure it would
// cause rather than the code it changes:
//
//   FS_NOISE loosened (containers flood the tracked set)        -> 9
//   RAM preference flattened (a UMA zone wins on pfSense)       -> 3
//   implausible temps tracked (unconnected headers page at 0C)  -> 3
//   alloc units dropped (bytes become blocks)                   -> 1
//   unknown state reads as ALARM (a UPS with no data pages)     -> 1
//   "Not Available" becomes zero (a BMC gap = a dead fan)       -> 1
//   extend takes the first line (upsc's banner poisons it)      -> 1
//   a >100 core reading stays in the CPU average                -> 1
//
// And the suite's own first failure was the AUTHOR's: 986 tenths-F asserted
// as 36.9C when 98.6F is exactly 37.0C - the one temperature everybody
// knows, miscalculated in the expectation while the ported code had it
// right. Kept in the record because a test that corrects its author is
// doing the same job as one that corrects the code.

import {
    matchVendor, pickRamRow, fsTracked, plausibleC, fanTracked, stateTracked, tempNameValid,
    sensorRaw, sensorSample, VENDORS, decodeExtendName, extendKind, CISCO_ENVMON_STATE_TEXTS,
    atOwnLimit, vendorsToProbe, vendorFromProbe, hrUnitsOid,
    type SensorExtra,
} from '../src/collector/sensors.ts';

let pass = 0;
let fail = 0;
const ok = (l: string): void => { pass++; console.log(`  ok   ${l}`); };
const bad = (l: string, d?: unknown): void => {
    fail++; console.log(`  FAIL ${l}`, d === undefined ? '' : String(d));
};
const eq = (l: string, got: unknown, want: unknown): void => {
    const g = JSON.stringify(got);
    const w = JSON.stringify(want);
    if (g === w) ok(l); else bad(l, `got ${g}, wanted ${w}`);
};

const lookup = (m: Record<string, unknown>) => (oid: string): unknown => m[oid];

function main(): void {
    console.log('sensors offline: the ported choices\n');

    console.log('vendor matching');
    eq('longest prefix wins (Smart-UPS beats a bare APC arc would-be)',
        matchVendor('1.3.6.1.4.1.318.1.3.27.3', null)?.key, 'apc-smartups');
    eq('the Rack PDU branch is its own device type',
        matchVendor('1.3.6.1.4.1.318.1.3.4.6', null)?.key, 'apc-rpdu');
    eq('a bare enterprise root still matches its own prefix (trailing-dot compare)',
        matchVendor('1.3.6.1.4.1.14988', null)?.key, 'mikrotik');
    eq('no vendor is null, not a guess', matchVendor('1.3.6.1.4.1.99999.1', null), null);
    eq('sysObjectID absent falls through to nothing without a descr',
        matchVendor(null, null), null);

    console.log('\nfilesystem noise (discovered untracked, never hidden)');
    for (const noisy of ['/run', '/run/lock', '/dev/shm', '/proc', '/sys/fs/cgroup',
        '/snap/core/1', '/tmp', '/var/db/system/cores', '/pool/.zfs/snapshot/x']) {
        eq(`${noisy} is noise`, fsTracked(noisy), false);
    }
    for (const real of ['/', '/boot', '/boot/efi', '/var', '/var/lib/postgresql',
        '/home', '/mnt/tank', '/rundeck']) {
        eq(`${real} is tracked by default`, fsTracked(real), true);
    }

    console.log('\nthe RAM row (bsnmpd lists every UMA zone as hrStorageRam)');
    {
        const rows = [
            { idx: '1', descr: 'UMA zone: mbuf', alloc: 1, bytes: 5e9 },
            { idx: '2', descr: 'Physical memory', alloc: 4096, bytes: 8e9 },
            { idx: '3', descr: 'Real memory', alloc: 4096, bytes: 8e9 },
        ];
        eq('"Physical memory" wins whatever its size', pickRamRow(rows)?.idx, '2');
        eq('"Real memory" is second preference', pickRamRow(rows.filter((r) => r.idx !== '2'))?.idx, '3');
        eq('otherwise the LARGEST row - the zone rows are subsets of it',
            pickRamRow([
                { idx: '1', descr: 'UMA zone: mbuf', alloc: 1, bytes: 5e9 },
                { idx: '4', descr: 'Memory buffers', alloc: 1, bytes: 16e9 },
            ])?.idx, '4');
        eq('no rows is null, not a throw', pickRamRow([]), null);
    }

    console.log('\nplausibility gates');
    eq('0C is an unconnected header, untracked', plausibleC(0), false);
    eq('a wrapped negative is untracked', plausibleC(-273), false);
    eq('110C and past is a decode artifact', plausibleC(110), false);
    eq('a real reading tracks', plausibleC(48), true);
    eq('null never tracks', plausibleC(null), false);
    eq('a stopped fan (0 rpm) is untracked at discovery', fanTracked(0), false);
    eq('a spinning fan tracks', fanTracked(3990), true);
    eq('60000 rpm is a decode artifact', fanTracked(60000), false);
    eq('the FS/Ruijie padding row "dev:invalid" is no sensor', tempNameValid('dev:invalid'), false);
    eq('an empty name is no sensor', tempNameValid('  '), false);
    eq('SYSTIN is a sensor', tempNameValid('SYSTIN'), true);

    console.log('\nsensorRaw (string-flavoured agents)');
    eq('extend output takes the FIRST NUMERIC LINE - upsc prints a banner first',
        sensorRaw({ style: 'extend' }, 'SSL connect prohibited\n27.4\n'), 27.4);
    eq('extend with no numeric line is null', sensorRaw({ style: 'extend' }, 'error: no UPS'), null);
    eq('BMC "600.00rpm" parses leniently', sensorRaw({ style: 'asrock-str' }, '600.00rpm'), 600);
    eq('BMC "Not Available" is null, NEVER zero', sensorRaw({ style: 'asrock-str' }, 'Not Available'), null);
    eq('numeric styles pass through', sensorRaw({ style: 'div' }, '42'), 42);

    console.log('\nsensorSample: the value table, branch by branch');
    {
        const extra: SensorExtra = { style: 'gauge-avg', oids: ['a', 'b', 'c'] };
        eq('cpu is ONE entity, cores averaged',
            sensorSample('cpu', extra, lookup({ a: 10, b: 20, c: 30 })).v0, 20);
        eq('a core past 100 is a decode artifact and drops from the average',
            sensorSample('cpu', extra, lookup({ a: 10, b: 20, c: 400 })).v0, 15);
        eq('no cores answering is null, not zero',
            sensorSample('cpu', extra, lookup({})).v0, null);
    }
    {
        const extra: SensorExtra = { style: 'hr-storage', allocUnits: 4096, usedOid: 'u', sizeOid: 's' };
        const s = sensorSample('fs', extra, lookup({ u: 1000, s: 5000 }));
        eq('hr-storage multiplies allocation units into BYTES', [s.v0, s.v1], [4096000, 20480000]);
        eq('used answering without size keeps used',
            sensorSample('fs', extra, lookup({ u: 1000 })).v1, null);
    }
    {
        // net-snmp picks a filesystem's unit by its size: a size falling
        // under a power of two of its units halves the unit and doubles the
        // counts between two polls (2026-12-03: four datasets read double).
        // The unit kept from discovery here is 4,096; the agent now says 2,048.
        const ST = '1.3.6.1.2.1.25.2.3.1';
        const extra: SensorExtra = {
            style: 'hr-storage', allocUnits: 4096, usedOid: `${ST}.6.31`, sizeOid: `${ST}.5.31`,
        };
        const U = `${ST}.4.31`;
        eq('the unit is asked from the same row of the table', hrUnitsOid(extra), U);
        const halved = sensorSample('fs', extra, lookup({ [`${ST}.6.31`]: 2000, [`${ST}.5.31`]: 10000, [U]: 2048 }));
        eq('the unit given with the counts wins over the one kept from discovery - the same bytes, not double',
            [halved.v0, halved.v1], [4096000, 20480000]);
        const doubled = sensorSample('fs', extra, lookup({ [`${ST}.6.31`]: 500, [`${ST}.5.31`]: 2500, [U]: 8192 }));
        eq('and the other way, a unit doubled reads the same bytes, not half',
            [doubled.v0, doubled.v1], [4096000, 20480000]);
        const cases: Array<[string, unknown]> = [
            ['not answered', undefined], ['zero', 0], ['negative', -4096], ['not a number', 'noSuchInstance'],
        ];
        for (const [label, unit] of cases) {
            const m: Record<string, unknown> = { [`${ST}.6.31`]: 1000, [`${ST}.5.31`]: 5000 };
            if (unit !== undefined) m[U] = unit;
            const s = sensorSample('fs', extra, lookup(m));
            eq(`a unit ${label} falls back to the one kept from discovery`, [s.v0, s.v1], [4096000, 20480000]);
        }
        eq("a row whose OIDs are not the table's has no unit to ask",
            hrUnitsOid({ style: 'hr-storage', allocUnits: 4096, usedOid: 'u', sizeOid: 's' }), undefined);
        eq('nor has a row of another style', hrUnitsOid({ style: 'used-free', sizeOid: `${ST}.5.31` }), undefined);
        eq('nor a size OID with no index', hrUnitsOid({ style: 'hr-storage', sizeOid: `${ST}.5.` }), undefined);
        eq('the memory row is read the same way',
            hrUnitsOid({ style: 'hr-storage', allocUnits: 65536, usedOid: `${ST}.6.2`, sizeOid: `${ST}.5.2` }), `${ST}.4.2`);
    }
    {
        const extra: SensorExtra = { style: 'used-free', usedOid: 'u', freeOid: 'f' };
        const s = sensorSample('mem', extra, lookup({ u: 3e9, f: 1e9 }));
        eq('used-free computes total as used+free', [s.v0, s.v1], [3e9, 4e9]);
        eq('free missing means total unknown, used still real',
            sensorSample('mem', extra, lookup({ u: 3e9 })).v1, null);
    }
    {
        const extra: SensorExtra = { style: 'div', valueOid: 'v', div: 10 };
        eq('MikroTik tenths divide to degrees',
            sensorSample('temp', extra, lookup({ v: 385 })).v0, 38.5);
    }
    {
        const extra: SensorExtra = { style: 'tenthF', valueOid: 'v' };
        eq('the budget-PDU tenthF style converts to celsius (986 tenths-F = 98.6F = 37.0C)',
            sensorSample('temp', extra, lookup({ v: 986 })).v0, 37);
    }
    {
        const extra: SensorExtra = { style: 'div', valueOid: 'v', div: 100 };
        eq('runtime is TimeTicks/100 in seconds',
            sensorSample('runtime', extra, lookup({ v: 360000 })).v0, 3600);
        eq('a runtime past 1e7 seconds is a decode artifact, null',
            sensorSample('runtime', extra, lookup({ v: 1e12 })).v0, null);
    }
    {
        const extra: SensorExtra = {
            style: 'state', valueOid: 'v', okValues: [2], unknownValues: [1],
        };
        eq('online is 0/ok with the up badge',
            sensorSample('state', extra, lookup({ v: 2 })), { v0: 0, v1: null, status: 1 });
        eq('on battery is 1/alarm with the down badge',
            sensorSample('state', extra, lookup({ v: 3 })), { v0: 1, v1: null, status: 2 });
        eq('unknown (1) is null - no data, not ok, not alarm',
            sensorSample('state', extra, lookup({ v: 1 })), { v0: null, v1: null, status: null });
        eq('boost/trim/bypass (any non-ok enum) also read as the alarm state',
            sensorSample('state', extra, lookup({ v: 7 })).v0, 1);
    }

    console.log('\nCisco power supplies and fans (CISCO-ENVMON-MIB state tables)');
    {
        const cisco = VENDORS.find((v) => v.key === 'cisco');
        const psu = cisco?.states?.find((t) => t.what === 'psu');
        const fan = cisco?.states?.find((t) => t.what === 'fan');
        eq('the Cisco entry walks the supply table',
            [psu?.descrOid, psu?.stateOid], ['1.3.6.1.4.1.9.9.13.1.5.1.2', '1.3.6.1.4.1.9.9.13.1.5.1.3']);
        eq('and the fan table',
            [fan?.descrOid, fan?.stateOid], ['1.3.6.1.4.1.9.9.13.1.4.1.2', '1.3.6.1.4.1.9.9.13.1.4.1.3']);
        eq('only normal(1) is well', [psu?.ok, fan?.ok], [[1], [1]]);
        // The C9300-48H walked (2026-10-30): bay A empty and reported as
        // shutdown(4), bay B normal. Watching A would page on day one.
        eq('a supply reading normal at discovery is watched', stateTracked(1, [1]), true);
        eq('an empty bay reported as shutdown is listed, not watched', stateTracked(4, [1]), false);
        eq('notPresent is not watched either', stateTracked(5, [1]), false);
        eq('no answer is not watched', stateTracked(null, [1]), false);
        const extra: SensorExtra = {
            style: 'state', valueOid: 'v', okValues: [1], unknownValues: [],
            okText: 'Normal', alarmText: 'Fault', texts: CISCO_ENVMON_STATE_TEXTS,
        };
        eq('normal is 0/ok, and the raw state rides in v1 for the card\'s word',
            sensorSample('state', extra, lookup({ v: 1 })), { v0: 0, v1: 1, status: 1 });
        eq('a supply gone to shutdown is the alarm, v1 = 4',
            sensorSample('state', extra, lookup({ v: 4 })), { v0: 1, v1: 4, status: 2 });
        eq('a fan at warning is the alarm too - a part the agent flags is one to look at',
            sensorSample('state', extra, lookup({ v: 2 })).v0, 1);
        eq('every Cisco state has a word', [1, 2, 3, 4, 5, 6].map((n) => CISCO_ENVMON_STATE_TEXTS[n] !== undefined), [true, true, true, true, true, true]);
        eq('no answer is still null, no raw value',
            sensorSample('state', extra, lookup({})), { v0: null, v1: null, status: null });
    }

    console.log('\nNET-SNMP-EXTEND: the length-prefixed index and the naming convention');
    {
        // "temp-GPU" = 8 chars, then its ASCII codes. Off by one here and the
        // sensor never appears, with no error anywhere - which is why the
        // decode is a named function with its own assertions.
        const enc = (s: string): string =>
            [s.length, ...[...s].map((c) => c.charCodeAt(0))].join('.');
        eq('a name round-trips through the length-prefixed index',
            decodeExtendName(enc('temp-GPU')), 'temp-GPU');
        eq('names with dashes and digits survive',
            decodeExtendName(enc('runtime-UPS1')), 'runtime-UPS1');
        eq('a truncated index (length longer than the chars) is refused, not half-read',
            decodeExtendName('9.116.101.109.112'), null);
        eq('a zero length is refused', decodeExtendName('0'), null);
        eq('non-printable codes are refused rather than becoming control chars',
            decodeExtendName('2.7.9'), null);

        eq('batt- becomes a battery card called Batt:',
            extendKind('batt-UPS1'), { kind: 'battery', name: 'Batt: UPS1' });
        eq('util- becomes a GAUGE (percent), not a unit-less number',
            extendKind('util-UPS1-Load'), { kind: 'gauge', name: 'Util: UPS1-Load' });
        eq('runtime- keeps its seconds semantics',
            extendKind('runtime-UPS1'), { kind: 'runtime', name: 'Runtime: UPS1' });
        eq('temp- is a temperature', extendKind('temp-GPU'), { kind: 'temp', name: 'Temp: GPU' });
        eq('the prefix match is case-insensitive', extendKind('TEMP-GPU')?.kind, 'temp');
        eq('an unprefixed extend is NOT a sensor - the convention is the interface',
            extendKind('myscript'), null);
        eq('a prefix with no name is not a sensor', extendKind('temp-'), null);
    }

    console.log('\nthe vendor data itself');
    {
        const mikrotik = VENDORS.find((v) => v.key === 'mikrotik');
        if (mikrotik !== undefined && mikrotik.metrics?.every((m) => m.kind === 'fan')) {
            ok('mikrotik maps fans and temps ONLY - the PSU states with unknown polarity stay unmapped');
        } else bad('mikrotik vendor entry drifted from the recorded decision');
        const apc = VENDORS.find((v) => v.key === 'apc-smartups');
        const runtime = apc?.metrics?.find((m) => m.kind === 'runtime');
        eq('the APC runtime divisor is 100 (TimeTicks to seconds)', runtime?.div, 100);
    }

    // Aricent's ISS (2026-11-14): a QNAP QSW walked in July and again in
    // November. PROVEN ABLE TO FAIL with tools/test-discover.ts beside it -
    // the ledger (IDEAS-2026-11-12.md) lists the defects planted.
    console.log('\nan ISS switch: known by its own tree, read as percentages');
    {
        const iss = VENDORS.find((v) => v.key === 'aricent-iss');
        eq('nothing it says of itself matches a vendor: mib-2 for an object ID, one word for a description',
            matchVendor('1.3.6.1.2.1', 'SNMPV2'), null);
        eq('it is named by the one OID asked of an agent nobody matched',
            vendorsToProbe().map((v) => [v.key, v.probe]), [['aricent-iss', '1.3.6.1.4.1.2076.81.1.1.0']]);
        eq('whoever answers that with text is the vendor; nothing, and blanks, are not',
            [vendorFromProbe(() => 'QSW-M408-4C')?.key ?? null, vendorFromProbe(() => null), vendorFromProbe(() => undefined),
                vendorFromProbe(() => '  ')], ['aricent-iss', null, null, null]);
        eq('only the probe OID is listened to', vendorFromProbe((oid) => (oid === iss?.probe ? null : 'text')), null);
        eq('its processor is one scalar, listed and not watched; its memory and flash percentages with no sizes; its temperature has its limit beside it',
            [iss?.cpu, iss?.metrics?.map((m) => [m.kind, m.name, m.oid, m.pct]),
                iss?.temp?.style === 'scalars' ? iss.temp.sensors.map((t) => [t.oid, t.limitOid, t.div]) : null],
            [{ style: 'scalar-gauge-pct', oid: '1.3.6.1.4.1.2076.81.1.68.0', tracked: false },
                [['mem', 'Memory', '1.3.6.1.4.1.2076.81.1.73.0', true], ['fs', 'Flash', '1.3.6.1.4.1.2076.81.1.75.0', true]],
                [['1.3.6.1.4.1.2076.81.1.66.0', '1.3.6.1.4.1.2076.81.1.65.0', 1]]]);
        eq('the supply voltage that read its own surge limit, and the stack\'s two versions, are not sensors',
            JSON.stringify(iss).match(/2076\.81\.1\.(2|3|69|70|71)\.0/g) ?? [], []);

        eq('no other vendor\'s processor is left unwatched', VENDORS.filter((v) => v.cpu?.tracked === false).map((v) => v.key), ['aricent-iss']);
        eq('40 against a limit of 40 is the limit read back; one off either way, or no limit to hold it against, is a reading',
            [atOwnLimit(40, 40), atOwnLimit(39, 40), atOwnLimit(41, 40), atOwnLimit(40, null), atOwnLimit(null, 40)],
            [true, false, false, false, false]);

        const pct: SensorExtra = { style: 'pct', valueOid: 'm', div: 1, unit: '%' };
        const none = { v0: null, v1: null, status: null };
        eq('66 percent is 66 of 100 - what every reader of used-over-total divides',
            sensorSample('mem', pct, lookup({ m: 66 })), { v0: 66, v1: 100, status: null });
        eq('0 percent is a reading, and so is 100',
            [sensorSample('fs', pct, lookup({ m: 0 })), sensorSample('fs', pct, lookup({ m: 100 }))],
            [{ v0: 0, v1: 100, status: null }, { v0: 100, v1: 100, status: null }]);
        eq('past 100, below 0, or unanswered: no reading - and never a total with nothing used against it',
            [sensorSample('mem', pct, lookup({ m: 101 })), sensorSample('mem', pct, lookup({ m: -1 })),
                sensorSample('mem', pct, lookup({}))], [none, none, none]);
        eq('a divisor is applied before the bounds (tenths of a percent)',
            sensorSample('mem', { ...pct, div: 10 }, lookup({ m: 663 })), { v0: 66.3, v1: 100, status: null });
    }

    console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
    process.exit(fail === 0 ? 0 : 1);
}

main();
