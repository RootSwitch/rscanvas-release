// An IPv6 address read as what it IS, not as how it happens to be spelled
// (2026-11-28). Pure; tools/test-addr.ts holds it.
//
// Three places looked at an address's TEXT to decide something:
//
//   * the service checks refuse link-local targets, because cloud metadata
//     services live there (checks/model.ts) - and read an IPv4-mapped address
//     with /^::ffff:(\d+\.\d+\.\d+\.\d+)$/;
//   * the audit and the sessions store a client's address, with the
//     IPv4-mapped prefix taken off (http/respond.ts) - by `ip.slice(7)`;
//   * the sign-in limiter keys an IPv4-mapped client by its IPv4 address
//     (auth/index.ts) - with the same regex.
//
// An address has many spellings. `::ffff:169.254.169.254` is also
// `::ffff:a9fe:a9fe`, which is how a URL parser writes it back, and
// `0:0:0:0:0:ffff:a9fe:a9fe`. An outside review showed the first of the three
// places accepting `http://[::ffff:169.254.169.254]/` as a check's target -
// the URL parser had already respelled it past the regex - and the second
// turning `::ffff:7f00:1` into `7f00:1`, which no database takes as an address.
// So the three ask here, and here an address is its sixteen bytes.

import net from 'node:net';

/**
 * An IPv6 address as its eight 16-bit groups, or null when it is not one.
 * Any spelling Node's own parser accepts: `::` anywhere, leading zeros, a
 * dotted quad for the last four bytes, a zone after `%` (left off).
 */
export function ipv6Groups(address: string): number[] | null {
    const at = address.indexOf('%');
    const bare = at === -1 ? address : address.slice(0, at);
    if (net.isIP(bare) !== 6) return null;
    let text = bare;
    // A dotted quad at the end is the last two groups.
    const dot = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
    if (dot !== null) {
        const [a, b, c, d] = [Number(dot[2]), Number(dot[3]), Number(dot[4]), Number(dot[5])];
        text = `${dot[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const halves = text.split('::');
    const head = halves[0] === '' || halves[0] === undefined ? [] : halves[0].split(':');
    const tail = halves.length < 2 || halves[1] === '' || halves[1] === undefined ? [] : halves[1].split(':');
    const groups = halves.length < 2
        ? head
        : [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
    if (groups.length !== 8) return null;
    const out = groups.map((g) => parseInt(g, 16));
    return out.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? out : null;
}

const dotted = (hi: number, lo: number): string => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/**
 * The IPv4 address an IPv4-MAPPED IPv6 address stands for (::ffff:0:0/96), in
 * any spelling, or null. This is the form a dual-stack socket reports an IPv4
 * peer in.
 */
export function mappedIpv4(address: string): string | null {
    const g = ipv6Groups(address);
    if (g === null) return null;
    const [a, b, c, d, e, f, hi, lo] = g as [number, number, number, number, number, number, number, number];
    return a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff ? dotted(hi, lo) : null;
}

/**
 * The IPv4 address an IPv6 address CARRIES, or null: IPv4-mapped as above,
 * IPv4-translated (::ffff:0:0:0/96), and the NAT64 well-known prefix
 * (64:ff9b::/96). For a rule about where a connection may go, an address in
 * any of these is judged as the IPv4 address inside it.
 */
export function embeddedIpv4(address: string): string | null {
    const g = ipv6Groups(address);
    if (g === null) return null;
    const [a, b, c, d, e, f, hi, lo] = g as [number, number, number, number, number, number, number, number];
    if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return dotted(hi, lo);
    if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0xffff && f === 0) return dotted(hi, lo);
    if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return dotted(hi, lo);
    return null;
}
