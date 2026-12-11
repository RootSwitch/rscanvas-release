// Traps as message rows (src/syslog/trap.ts), offline. The PDUs are the
// shapes the 2026-09-28 real-agent drill captured: net-snmp's snmptrap on
// rs-test-1 sending v1 and v2c traps to an installed RSCanvas.
//
//   node tools/test-trap.ts

import dgram from 'node:dgram';
import {
    renderTrap, deviceForAddress, hostForMessage, v1TrapOid, renderValue,
    keptVarbinds, TRAP_VALUE_CHARS, TRAP_VARBINDS_MAX,
} from '../src/syslog/trap.ts';
import { snmpVersion, guardTrapReceiver, logSafe } from '../src/syslog/trap-guard.ts';
import { parse } from '../src/syslog/parse.ts';
import { explainCommunityTimeout } from '../src/credentials/v3.ts';
import { escapeControl, safeLogArgs } from '../src/logsafe.ts';

// House rule since test-walk: fail unless the run reaches its verdict.
process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};
const has = (label: string, text: string, part: string): void => eq(label, text.includes(part), true);

console.log('v2c - the standard traps are named, and the varbinds follow unchanged:');
{
    const linkDown = {
        varbinds: [
            { oid: '1.3.6.1.2.1.1.3.0', value: 1024174 },
            { oid: '1.3.6.1.6.3.1.1.4.1.0', value: '1.3.6.1.6.3.1.1.5.3' },
            { oid: '1.3.6.1.2.1.2.2.1.1.2', value: 2 },
        ],
    };
    const t = renderTrap(linkDown);
    eq('it reads as linkDown, with its trap OID written out',
        t.startsWith('linkDown trap=1.3.6.1.6.3.1.1.5.3 '), true);
    has('the old text is still there, so a rule written against it still matches', t,
        '1.3.6.1.2.1.1.3.0=1024174 1.3.6.1.6.3.1.1.4.1.0=1.3.6.1.6.3.1.1.5.3 1.3.6.1.2.1.2.2.1.1.2=2');
    const vendor = renderTrap({ varbinds: [{ oid: '1.3.6.1.6.3.1.1.4.1.0', value: '1.3.6.1.4.1.318.0.5' }] });
    eq('an unnamed vendor trap still leads with its OID', vendor.startsWith('trap trap=1.3.6.1.4.1.318.0.5'), true);
    eq('no snmpTrapOID: the varbinds alone, as before', renderTrap({ varbinds: [{ oid: '1.2.3', value: 4 }] }), '1.2.3=4');
    eq('nothing at all says so', renderTrap({ varbinds: [] }), 'trap with no varbinds');
}

console.log('\nv1 - the identity in the PDU header is kept, and maps to the v2 trap OID:');
{
    // NET-SNMP-EXAMPLES enterprise trap 6/17 - stored as "...2.1=123" alone before.
    const ups = {
        enterprise: '1.3.6.1.4.1.8072.2.3', agentAddr: '198.18.50.51', generic: 6, specific: 17,
        varbinds: [{ oid: '1.3.6.1.4.1.8072.2.3.2.1', value: 123 }],
    };
    const t = renderTrap(ups);
    eq('enterprise-specific, with enterprise, generic, specific and agent',
        t, 'enterpriseSpecific trap=1.3.6.1.4.1.8072.2.3.0.17 v1 enterprise=1.3.6.1.4.1.8072.2.3 '
        + 'generic=6 specific=17 agent=198.18.50.51 1.3.6.1.4.1.8072.2.3.2.1=123');
    const other = renderTrap({ ...ups, specific: 18 });
    eq('two different traps from one enterprise now read differently', t === other, false);
    const v1LinkDown = renderTrap({ enterprise: '1.3.6.1.4.1.9', agentAddr: '10.0.0.1', generic: 2, specific: 0, varbinds: [] });
    eq('a v1 linkDown is named, and carries the SAME trap OID as a v2c one (RFC 3584)',
        v1LinkDown.startsWith('linkDown trap=1.3.6.1.6.3.1.1.5.3 '), true);
    eq('the mapping, generic', v1TrapOid('1.3.6.1.4.1.9', 0, 0), '1.3.6.1.6.3.1.1.5.1');
    eq('the mapping, enterprise-specific', v1TrapOid('1.3.6.1.4.1.318', 6, 5), '1.3.6.1.4.1.318.0.5');
    eq('an out-of-range generic is named by number, not lost',
        renderTrap({ enterprise: '1.2.3', generic: 9, specific: 1, varbinds: [] }).startsWith('generic-9 '), true);
}

console.log('\ndeviceForAddress - a trap belongs to a device only when the address is unambiguous:');
{
    const map = new Map<string, string[]>([
        ['198.18.50.51', ['rs-test-1']],
        ['198.18.50.1', ['lab-node-16100', 'lab-node-16101']],
    ]);
    eq('the one device at that address', deviceForAddress('198.18.50.51', map), 'rs-test-1');
    eq('an IPv4-mapped IPv6 source is the same address', deviceForAddress('::ffff:198.18.50.51', map), 'rs-test-1');
    eq('several devices on one address: none, rather than a guess', deviceForAddress('198.18.50.1', map), null);
    eq('an unknown address: none', deviceForAddress('192.0.2.9', map), null);
    eq('no address: none', deviceForAddress(null, map), null);
}

console.log('\nhostForMessage - a syslog line with no hostname belongs to the device at its address:');
{
    const map = new Map<string, string[]>([
        ['192.0.2.250', ['core-sw1']],
        ['192.0.2.3', ['nas-1']],
        ['198.18.50.1', ['lab-node-16100', 'lab-node-16101']],
    ]);
    // The shape production stored on 2026-09-28 from a MikroTik whose remote
    // logging action sends no syslog header: no PRI, no timestamp, no host.
    const bare = parse('system,info,account user admin logged out from 192.0.2.10 via winbox', '192.0.2.250');
    eq('a bare RouterOS line parses with no host', bare.host, null);
    eq('and no severity (there is no PRI to read one from)', bare.severity, null);
    eq('so it takes the device at its address', hostForMessage(bare.host, bare.sourceIp, map), 'core-sw1');
    const named = parse('<78>Sep 28 20:05:00 nas-1 cron[42]: job ran', '192.0.2.3');
    eq('a line that names its host keeps it', hostForMessage(named.host, named.sourceIp, map), 'nas-1');
    eq('even when the device at that address is called something else (a relay names each origin)',
        hostForMessage('edge-7', '192.0.2.250', map), 'edge-7');
    eq('an empty name is no name', hostForMessage('', '192.0.2.250', map), 'core-sw1');
    eq('no name from an address no device has: none, as before', hostForMessage(null, '192.0.2.99', map), null);
    eq('no name from an address several devices share: none, rather than a guess',
        hostForMessage(null, '198.18.50.1', map), null);
    const v5424 = parse('<14>1 2026-09-28T20:05:00Z - app 1 - - text', '192.0.2.250');
    eq('an RFC 5424 nil hostname falls back the same way', hostForMessage(v5424.host, v5424.sourceIp, map), 'core-sw1');
}

console.log('\nrenderValue and the v2c timeout hint:');
{
    eq('a printable buffer is text', renderValue(Buffer.from('eth0')), 'eth0');
    eq('a binary buffer is hex', renderValue(Buffer.from([0, 1, 255])), '0x0001ff');
    const h = explainCommunityTimeout();
    eq('the v2c timeout hint names the community and the ping test',
        h.includes('community') && h.includes('ping'), true);
}

console.log('\nthe size of a trap is bounded like a syslog line (review F15):');
{
    const long = renderValue(Buffer.from('x'.repeat(5000)));
    eq('a long value keeps its first characters and says how many it lost',
        long, `${'x'.repeat(TRAP_VALUE_CHARS)}...(+${5000 - TRAP_VALUE_CHARS} chars)`);
    const many = { varbinds: Array.from({ length: TRAP_VARBINDS_MAX + 8 }, (_, i) => ({ oid: `1.3.6.1.4.1.1.${i}`, value: i })) };
    const t = renderTrap(many);
    eq('only the first varbinds are listed', t.includes(`1.3.6.1.4.1.1.${TRAP_VARBINDS_MAX - 1}=`) && !t.includes(`1.3.6.1.4.1.1.${TRAP_VARBINDS_MAX}=`), true);
    has('and the line says how many it left out', t, '(+8 more varbinds)');
    eq('keptVarbinds agrees', keptVarbinds(many.varbinds).more, 8);
}

console.log('\nthe SNMP version is read from the first bytes:');
// The review's two Inform packets (REVIEW-2026-09-30 F1): v2c, community
// "anything", an InformRequest whose third varbind is a BIT STRING / an
// INTEGER of 2^32. Both decode, and both threw when net-snmp re-encoded them
// as the acknowledgement.
const INFORM_BITSTRING = Buffer.from('30500201010408616e797468696e67a6410201010201000201003036300d06082b0601020101030043'
    + '01003016060a2b06010603010104010006082b06010401010001300d06072b060104010101030200ff', 'hex');
const INFORM_INT2_32 = Buffer.from('30530201010408616e797468696e67a6440201010201000201003039300d06082b0601020101030043'
    + '01003016060a2b06010603010104010006082b06010401010001301006072b06010401010102050100000000', 'hex');
{
    eq('a v2c message is version 1', snmpVersion(INFORM_BITSTRING), 1);
    eq('a long-form length is stepped over', snmpVersion(Buffer.from('30820005020103', 'hex')), 3);
    eq('a version-3 header reads 3', snmpVersion(Buffer.from('3005020103', 'hex')), 3);
    eq('text is not SNMP', snmpVersion(Buffer.from('<14>hello there')), null);
    eq('a truncated header is not SNMP', snmpVersion(Buffer.from('300502', 'hex')), null);
    eq('an empty datagram is not SNMP', snmpVersion(Buffer.alloc(0)), null);
    // The version INTEGER as BER allows it and no agent writes it (2026-11-28):
    // read as "not SNMP" where the library read 3, and so let through.
    eq('a version whose own length is in long form is still that version', snmpVersion(Buffer.from('300602810103ff', 'hex')), 3);
    eq('and with two length bytes', snmpVersion(Buffer.from('30070282000103ff', 'hex')), 3);
    eq('a version padded with leading zeros to five bytes is still that version', snmpVersion(Buffer.from('30090205000000000300', 'hex')), 3);
    eq('a v2c version spelled the long way reads 1', snmpVersion(Buffer.from('300602810101ff', 'hex')), 1);
    eq('a version field that is not 0, 1 or 3 is read as what it says', snmpVersion(Buffer.from('3005020102', 'hex')), 2);
    eq('a version whose length runs past the datagram is not SNMP', snmpVersion(Buffer.from('30050281090300', 'hex')), null);
    eq('an indefinite length is not read', snmpVersion(Buffer.from('30050280030000', 'hex')), null);
    eq('seventeen bytes of version is not a version', snmpVersion(Buffer.from('3013' + '0211' + '00'.repeat(16) + '03', 'hex')), null);
    const s = logSafe('u2\r\n2026-10-01T00:00:00Z [ingest] forged');
    eq('a CR LF in logged text cannot start a new line', s.includes('\n') || s.includes('\r'), false);

    // EVERY log helper now escapes (src/logsafe.ts, review L9), not only
    // the trap path: a device string is one argument among the line's.
    const forged = escapeControl('sw1\n2026-10-03T00:00:00Z [auth] admin password changed');
    eq('a line break in a device string arrives as a visible \\n', forged, 'sw1\\n2026-10-03T00:00:00Z [auth] admin password changed');
    eq('a terminal escape cannot reach the terminal', escapeControl(`red${String.fromCharCode(27)}[31m`), 'red\\u001b[31m');
    eq('nor a Unicode line separator', escapeControl(`a${String.fromCharCode(0x2028)}b`), 'a\\u2028b');
    eq('a tab stays - it cannot start a line', escapeControl('a\tb'), 'a\tb');
    // The C1 codes (2026-11-28): 0x9b is a one-character CSI to a terminal
    // that reads eight-bit controls. Only NEL of the thirty-two was escaped.
    eq('an eight-bit CSI cannot reach the terminal either', escapeControl(`red${String.fromCharCode(0x9b)}31m`), 'red\\u009b31m');
    eq('nor any other C1 code, nor DEL',
        [0x80, 0x85, 0x90, 0x9f, 0x7f].map((c) => escapeControl(String.fromCharCode(c))), ['\\u0080', '\\u0085', '\\u0090', '\\u009f', '\\u007f']);
    eq('a letter with an accent is a letter', escapeControl(String.fromCharCode(0xe9, 0xa0)), String.fromCharCode(0xe9, 0xa0));
    const err = safeLogArgs([new Error('agent said\nforged')])[0];
    eq('an Error, stack and all, is one line', String(err).includes('\n'), false);
    eq('an object is left to console.log, which escapes inside it', safeLogArgs([{ a: 'x\n' }])[0], { a: 'x\n' });
}

console.log('\none datagram cannot stop the receiver (review F1, F10) - loopback, the app\'s receiver options:');
{
    // Without the guard, either Inform below is an uncaught exception and this
    // process exits before the verdict - the test fails by not finishing.
    const snmp = await import('net-snmp');
    const port = 20000 + Math.floor(Math.random() * 20000);
    const delivered: string[] = [];
    const drops: string[] = [];
    const receiver = snmp.createReceiver(
        { port, address: '127.0.0.1', disableAuthorization: true, includeAuthentication: true },
        (error, n) => {
            if (error) { drops.push(`error: ${error.message}`); return; }
            const pdu = (n as { pdu: { type: number; varbinds?: Array<{ oid: string }> } }).pdu;
            delivered.push(`${pdu.type}:${pdu.varbinds?.at(-1)?.oid ?? ''}`);
        },
    );
    eq('the receiver is guarded', guardTrapReceiver(receiver, (why) => drops.push(why)), 1);
    const sock = dgram.createSocket('udp4');
    const send = (b: Buffer): Promise<void> => new Promise((ok) => sock.send(b, port, '127.0.0.1', () => ok()));
    let answered = 0;
    sock.on('message', () => { answered++; });
    await new Promise((ok) => setTimeout(ok, 200));

    // --- a version 3 message spelled the ways the guard did not read ----------
    // A little BER, enough for a v3 noAuthNoPriv trap, a v3 discovery and a
    // v2c trap, each with its version field written as asked.
    const blen = (n: number): number[] => (n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 0xff]);
    const tlv = (tag: number, body: number[]): number[] => [tag, ...blen(body.length), ...body];
    const int = (v: number): number[] => tlv(0x02, v < 128 ? [v] : [v >> 8, v & 0xff]);
    const str = (s: string | number[]): number[] => tlv(0x04, typeof s === 'string' ? [...Buffer.from(s)] : s);
    const oid = (dotted: string): number[] => {
        const parts = dotted.split('.').map(Number);
        const out = [(parts[0] as number) * 40 + (parts[1] as number)];
        for (const n of parts.slice(2)) {
            const b = [n & 0x7f];
            for (let x = n >> 7; x > 0; x >>= 7) b.unshift((x & 0x7f) | 0x80);
            out.push(...b);
        }
        return tlv(0x06, out);
    };
    const VERSION = {
        usual: (v: number) => [0x02, 0x01, v],
        longForm: (v: number) => [0x02, 0x81, 0x01, v],
        fourBytes: (v: number) => [0x02, 0x04, 0, 0, 0, v],
        fiveBytes: (v: number) => [0x02, 0x05, 0, 0, 0, 0, v],
    };
    const trapVarbinds = (mark: string): number[] => tlv(0x30, [
        ...tlv(0x30, [...oid('1.3.6.1.2.1.1.3.0'), ...tlv(0x43, [1])]),
        ...tlv(0x30, [...oid('1.3.6.1.6.3.1.1.4.1.0'), ...oid('1.3.6.1.6.3.1.1.5.3')]),
        ...tlv(0x30, [...oid(mark), ...str('spelled another way')]),
    ]);
    const V3_MARK = '1.3.6.1.4.1.99999.3';
    const V2_MARK = '1.3.6.1.4.1.99999.2';
    const v3Message = (version: number[], discovery: boolean): Buffer => {
        const engine = discovery ? [] : [...Buffer.from('8000000001020304', 'hex')];
        const global = tlv(0x30, [...int(4242), ...int(65507), ...str([discovery ? 0x04 : 0x00]), ...int(3)]);
        const usm = str(tlv(0x30, [...str(engine), ...int(0), ...int(0), ...str(discovery ? '' : 'anyone'), ...str(''), ...str('')]));
        const pdu = discovery
            ? tlv(0xa0, [...int(7), ...int(0), ...int(0), ...tlv(0x30, [])])
            : tlv(0xa7, [...int(7), ...int(0), ...int(0), ...trapVarbinds(V3_MARK)]);
        return Buffer.from(tlv(0x30, [...version, ...global, ...usm, ...tlv(0x30, [...str(engine), ...str(''), ...pdu])]));
    };
    const v2cTrap = (version: number[]): Buffer => Buffer.from(tlv(0x30, [
        ...version, ...str('public'), ...tlv(0xa7, [...int(9), ...int(0), ...int(0), ...trapVarbinds(V2_MARK)]),
    ]));
    for (const spell of [VERSION.longForm, VERSION.fourBytes, VERSION.fiveBytes]) await send(v3Message(spell(3), false));
    await send(v3Message(VERSION.longForm(3), true));
    await send(v3Message(VERSION.fiveBytes(3), true));
    // The same spellings on a v2c trap are a v2c trap: they must still arrive.
    await send(v2cTrap(VERSION.usual(1)));
    await send(v2cTrap(VERSION.longForm(1)));
    // And what is not v1 or v2c at all stops at the guard, never at the library.
    await send(Buffer.from('<14>hello there, this is not SNMP'));
    await send(Buffer.from(tlv(0x30, [...VERSION.usual(2), ...str('public')])));
    await new Promise((ok) => setTimeout(ok, 300));
    const afterSpellings = { delivered: [...delivered], drops: [...drops], answered };

    await send(INFORM_BITSTRING);
    await send(INFORM_INT2_32);
    // A v3 noAuthNoPriv trap under an invented user name, which net-snmp
    // delivered with authorization disabled, and a CR LF in the name.
    const v3 = (snmp as unknown as {
        createV3Session: (t: string, u: object, o: object) => { trap: (t: number, vb: unknown[], cb: (e: Error | null) => void) => void; close: () => void };
    }).createV3Session('127.0.0.1', { name: 'anyone\r\nforged', level: 1 }, { trapPort: port, version: snmp.Version3 });
    await new Promise<void>((ok) => v3.trap(2, [], () => ok()));
    // And an ordinary v2c trap, which must still arrive.
    const v2 = snmp.createSession('127.0.0.1', 'public', { trapPort: port, version: snmp.Version2c });
    await new Promise<void>((ok) => v2.trap('1.3.6.1.6.3.1.1.5.3', [], () => ok()));
    await new Promise((ok) => setTimeout(ok, 500));
    v3.close(); v2.close(); sock.close(); receiver.close();

    eq('both Informs are still recorded - only their acknowledgement failed',
        delivered.filter((d) => d.startsWith('166:')).length, 2);
    eq('and each failed acknowledgement is counted', drops.filter((d) => d === 'ack').length, 2);
    eq('the v3 trap is refused before the library parses it',
        drops.filter((d) => d === 'v3').length - afterSpellings.drops.filter((d) => d === 'v3').length, 1);
    // The spellings (2026-11-28). Before the version was read as BER, the
    // long-form and five-byte traps were DELIVERED and the discoveries
    // answered with a Report to the sender's address.
    eq('a v3 trap with its version in long form, in four bytes and in five: all three refused as v3, and both discoveries',
        afterSpellings.drops.filter((d) => d === 'v3').length, 5);
    eq('none of them delivered', afterSpellings.delivered.filter((d) => d.endsWith(V3_MARK)).length, 0);
    eq('and nothing sent back to the address that asked', afterSpellings.answered, 0);
    eq('a v2c trap spelled the usual way and the long way both arrive: a spelling is not a refusal',
        afterSpellings.delivered.filter((d) => d === `167:${V2_MARK}`).length, 2);
    eq('text and a version 2 message stop at the guard as malformed', afterSpellings.drops.filter((d) => d === 'malformed').length, 2);
    eq('so the library is never asked to parse them', afterSpellings.drops.filter((d) => d.startsWith('error:')).length, 0);
    eq('so no error text carrying its user name is produced', drops.some((d) => d.includes('forged')), false);
    eq('an ordinary v2c trap still arrives', delivered.filter((d) => d.startsWith('167:') && !d.endsWith(V2_MARK)).length, 1);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
