// An IPv6 address read by its bytes, and the three places that read one by
// its spelling (src/net/addr.ts, 2026-11-28). Offline.
//
// The case that started it: `http://[::ffff:169.254.169.254]/` accepted as a
// service check's target. Link-local is the one range the checks refuse -
// cloud metadata lives there - and a URL parser respells that address past
// the pattern that was looking for it.
//
//   node tools/test-addr.ts

import { embeddedIpv4, ipv6Groups, mappedIpv4 } from '../src/net/addr.ts';
import { addressRefusal, isPublicAddress, parseCheckDef } from '../src/checks/model.ts';
import { inetOrNull } from '../src/http/respond.ts';
import { addressKey } from '../src/auth/index.ts';

process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};
const hex = (g: number[] | null): string | null => (g === null ? null : g.map((n) => n.toString(16)).join(':'));

console.log('1. an address is its bytes, however it is written');
{
    const loopbackMapped = '0:0:0:0:0:ffff:7f00:1';
    for (const s of ['::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1', '::FFFF:7F00:0001', '0000:0000:0000:0000:0000:ffff:127.0.0.1']) {
        eq(`${s} is the same eight groups`, hex(ipv6Groups(s)), loopbackMapped);
    }
    eq(':: in the middle', hex(ipv6Groups('2001:db8::8:800:200c:417a')), '2001:db8:0:0:8:800:200c:417a');
    eq(':: at the end, and alone', [hex(ipv6Groups('fe80::')), hex(ipv6Groups('::'))], ['fe80:0:0:0:0:0:0:0', '0:0:0:0:0:0:0:0']);
    eq('a zone after % is left off', hex(ipv6Groups('fe80::1%eth0')), 'fe80:0:0:0:0:0:0:1');
    eq('what is not an IPv6 address is null: an IPv4 one, a name, nine groups, a bad digit, nothing',
        [ipv6Groups('192.0.2.1'), ipv6Groups('example.com'), ipv6Groups('1:2:3:4:5:6:7:8:9'), ipv6Groups('::g'), ipv6Groups('')],
        [null, null, null, null, null]);
}

console.log('2. the IPv4 address inside one');
{
    eq('IPv4-mapped, in four spellings',
        ['::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:a9fe:a9fe', '::FFFF:A9FE:A9FE'].map(mappedIpv4),
        ['169.254.169.254', '169.254.169.254', '169.254.169.254', '169.254.169.254']);
    eq('not mapped: an ordinary address, ::1, IPv4-translated, NAT64',
        ['2001:db8::1', '::1', '::ffff:0:a9fe:a9fe', '64:ff9b::a9fe:a9fe'].map(mappedIpv4), [null, null, null, null]);
    eq('carried, for a rule about where a connection may go: mapped, translated and NAT64 alike',
        ['::ffff:a9fe:a9fe', '::ffff:0:a9fe:a9fe', '64:ff9b::a9fe:a9fe', '64:ff9b::169.254.169.254'].map(embeddedIpv4),
        ['169.254.169.254', '169.254.169.254', '169.254.169.254', '169.254.169.254']);
    eq('and nothing is carried by an address that only looks alike', ['::fffe:a9fe:a9fe', '64:ff9c::a9fe:a9fe', '2001:db8::a9fe:a9fe'].map(embeddedIpv4), [null, null, null]);
}

console.log('3. a check\'s target: link-local is refused in every spelling');
{
    const check = (url: string): string => {
        const r = parseCheckDef('svc-http', { url, intervalS: 60, timeoutS: 5 });
        return r.ok ? `accepted as ${(r.def as { url: string }).url}` : 'refused';
    };
    eq('the address as an IPv4 one', check('http://169.254.169.254/latest/meta-data/'), 'refused');
    eq('IPv4-mapped - which the URL parser hands back in hex, and which was ACCEPTED', check('http://[::ffff:169.254.169.254]/latest/meta-data/'), 'refused');
    eq('written out in full', check('http://[0:0:0:0:0:ffff:169.254.169.254]/'), 'refused');
    eq('IPv4-translated, and through the NAT64 prefix', [check('http://[::ffff:0:169.254.169.254]/'), check('http://[64:ff9b::169.254.169.254]/')], ['refused', 'refused']);
    eq('IPv6 link-local, short and long', [check('http://[fe80::1]/'), check('http://[fe80:0:0:0:0:0:0:1]/'), check('http://[febf::1]/')], ['refused', 'refused', 'refused']);
    eq('the unspecified address, and multicast', [check('http://[::]/'), check('http://[0:0:0:0:0:0:0:0]/'), check('http://[ff02::1]/')], ['refused', 'refused', 'refused']);
    // What a monitor is FOR is not refused: the LAN, and the box itself.
    eq('loopback and private addresses are targets, as they always were',
        [check('http://127.0.0.1/'), check('http://[::1]/'), check('http://192.0.2.1/'), check('http://[::ffff:10.0.0.1]/'), check('http://[fd00::1]/')].map((s) => s.startsWith('accepted')),
        [true, true, true, true, true]);
    eq('a raw address is judged the same way, as the resolver and a TCP check hand it over',
        ['::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:a9fe:a9fe', 'FE80::1', '0::', '::ffff:0:a9fe:a9fe', '64:ff9b::a9fe:a9fe', '2001:db8::1'].map((a) => addressRefusal(a) !== null),
        [true, true, true, true, true, true, false]);
    const tcp = parseCheckDef('svc-tcp', { host: '0:0:0:0:0:ffff:a9fe:a9fe', port: 80, intervalS: 60, timeoutS: 5 });
    eq('and a TCP check on the written-out mapped address is refused', tcp.ok, false);
}

console.log('4. inside or outside: decided by the address, not its spelling');
{
    eq('loopback is not public in any spelling', ['127.0.0.1', '::1', '0:0:0:0:0:0:0:1', '::ffff:7f00:1', '::ffff:127.0.0.1'].map(isPublicAddress), [false, false, false, false, false]);
    eq('nor a private address carried in an IPv6 one', ['::ffff:c0a8:101', '::ffff:10.1.2.3', '0:0:0:0:0:ffff:ac10:1'].map(isPublicAddress), [false, false, false]);
    eq('unique-local, link-local and multicast are not public', ['fd12:3456::1', 'fc00::1', 'fe80::1', 'ff02::1', '::'].map(isPublicAddress), [false, false, false, false, false]);
    eq('a public address is, mapped or not', ['2001:4860:4860::8888', '::ffff:8.8.8.8', '::ffff:808:808', '8.8.8.8'].map(isPublicAddress), [true, true, true, true]);
}

console.log('5. the address the audit and the sessions keep');
{
    eq('an IPv4 client seen through an IPv6 socket is kept as its IPv4 address', inetOrNull('::ffff:192.0.2.7'), '192.0.2.7');
    eq('in hex too - it became "7f00:1", which no database takes, and the request failed', inetOrNull('::ffff:7f00:1'), '127.0.0.1');
    eq('an IPv4-translated address is kept whole: it is not the mapped form', inetOrNull('::ffff:0:192.0.2.1'), '::ffff:0:192.0.2.1');
    eq('an ordinary address is itself', [inetOrNull('192.0.2.7'), inetOrNull('2001:db8::7')], ['192.0.2.7', '2001:db8::7']);
    eq('a zone, "unknown", nothing, or what is not an address at all is null',
        [inetOrNull('fe80::1%eth0'), inetOrNull('unknown'), inetOrNull(''), inetOrNull('not-an-address')], [null, null, null, null]);
}

console.log('6. the sign-in limiter\'s bucket for an address');
{
    eq('an IPv4 client is one bucket however its mapped form is spelled',
        ['192.0.2.7', '::ffff:192.0.2.7', '::ffff:c000:207', '0:0:0:0:0:ffff:c000:207'].map(addressKey), ['ip:192.0.2.7', 'ip:192.0.2.7', 'ip:192.0.2.7', 'ip:192.0.2.7']);
    eq('and is not in ::1\'s bucket, where the hex spelling used to put it', addressKey('::ffff:7f00:1') === addressKey('::1'), false);
    eq('an IPv6 client is keyed by its /64, in one spelling of it',
        [addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), addressKey('2001:0DB8:0001:0002::1'), addressKey('2001:db8:1:2::')],
        ['ip6:2001:db8:1:2::/64', 'ip6:2001:db8:1:2::/64', 'ip6:2001:db8:1:2::/64']);
    eq('::1 keeps the key it had', addressKey('::1'), 'ip6:0:0:0:0::/64');
    eq('what is not an address is keyed as it came', addressKey('unknown'), 'ip:unknown');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
