// A stored password record that is not one this application wrote verifies
// nothing (src/auth/password.ts, 2026-11-28). Offline.
//
// The digest's own length is the length asked of scrypt, so a record with an
// EMPTY digest was compared with an empty result, and equal: every password
// verified. Only hashPassword writes the column, so it took a hand in the
// database - which is the hand this is about.
//
//   node tools/test-password.ts

import { hashPassword, verifyPassword } from '../src/auth/password.ts';

process.exitCode = 1;
let pass = 0;
let fail = 0;
const eq = (label: string, got: unknown, want: unknown): void => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${label}`); } else {
        fail++; console.log(`  FAIL ${label}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
    }
};

const record = await hashPassword('correct horse battery staple');
const [scheme, params, salt, digest] = record.split('$') as [string, string, string, string];

console.log('a record hashPassword wrote:');
eq('has a sixteen-byte salt and a thirty-two-byte digest', [scheme, Buffer.from(salt, 'base64').length, Buffer.from(digest, 'base64').length], ['scrypt', 16, 32]);
eq('verifies its password, and no other', [await verifyPassword('correct horse battery staple', record), await verifyPassword('wrong', record)], [true, false]);

console.log('\na record with no digest, or next to none:');
eq('an empty digest verifies nothing - it verified everything',
    [await verifyPassword('anything', `${scheme}$${params}$${salt}$`), await verifyPassword('', `${scheme}$${params}$${salt}$`)], [false, false]);
eq('nor does one byte of the real digest, nor fifteen',
    [await verifyPassword('correct horse battery staple', `${scheme}$${params}$${salt}$${Buffer.from(digest, 'base64').subarray(0, 1).toString('base64')}`),
        await verifyPassword('correct horse battery staple', `${scheme}$${params}$${salt}$${Buffer.from(digest, 'base64').subarray(0, 15).toString('base64')}`)],
    [false, false]);
eq('nor a record with no salt to speak of', await verifyPassword('anything', `${scheme}$${params}$$${digest}`), false);
eq('nor one with every field empty, another scheme, or no fields at all',
    [await verifyPassword('x', 'scrypt$$$'), await verifyPassword('x', `bcrypt$${params}$${salt}$${digest}`), await verifyPassword('x', ''), await verifyPassword('x', 'x')],
    [false, false, false, false]);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
