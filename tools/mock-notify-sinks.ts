// A mail relay and an ntfy server that deliver nothing and remember
// everything: who each message was FOR. For tools/test-notify-routing.ts,
// which starts them in-process, and for a lab drill, which runs this file:
//
//   node tools/mock-notify-sinks.ts --smtp 2525 --ntfy 2586 [--bind 127.0.0.1] [--log sinks.jsonl]
//
// It then prints (and appends to --log) one JSON line a message:
//   {"at":"...","via":"smtp","rcpt":["a@x","b@x"],"to":"a@x, b@x","subject":"...","body":"..."}
//   {"at":"...","via":"ntfy","topic":"netops","title":"...","priority":"5","body":"..."}
//
// SLICE-NOTIFY-ROUTING-PLAN.md, Testing: "a mock SMTP server and ntfy
// receiver in tools/, recording what arrived and for whom". The envelope
// (RCPT TO) is what a relay delivers by, so that is what is recorded - the
// To header is kept beside it because rulings 4 and 5 are about both.
//
// No TLS and no AUTH: point RSCanvas at it with ALERT_SMTP_MODE=none. It
// can be told to refuse an address (a relay that takes some and not others)
// and to fail a topic (a mistyped one).

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';

const CRLF = '\r\n';

export interface SunkMail { at: number; from: string; rcpt: string[]; to: string; subject: string; body: string }
export interface SunkPost { at: number; topic: string; title: string; priority: string; tags: string; body: string; auth: boolean }

export interface SmtpSink { port: number; mails: SunkMail[]; refuse: Set<string>; close: () => Promise<void> }
export interface NtfySink {
    port: number; posts: SunkPost[]; failTopics: Set<string>;
    /** Topics answered 302 to /landing, which answers 200 to anything. */
    redirectTopics: Set<string>;
    /** Requests that reached /landing, by method. */
    landed: string[];
    close: () => Promise<void>;
}

const header = (data: string, name: string): string => {
    const m = new RegExp(`^${name}:[ \\t]*(.*(?:\\r\\n[ \\t].*)*)`, 'im').exec(data);
    return m === null ? '' : (m[1] as string).replace(/\r\n[ \t]+/g, ' ').trim();
};

/** A minimal SMTP sink. An address in `refuse` gets 550 at RCPT TO. */
export function startSmtpSink(port = 0, bind = '127.0.0.1', onMail?: (m: SunkMail) => void): Promise<SmtpSink> {
    const mails: SunkMail[] = [];
    const refuse = new Set<string>();
    const server = net.createServer((sock) => {
        let buf = '';
        let inData = false;
        let data = '';
        let from = '';
        let rcpt: string[] = [];
        sock.write(`220 mock-relay ESMTP${CRLF}`);
        sock.on('error', () => { /* the client hangs up its own way */ });
        sock.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            let idx: number;
            while ((idx = buf.indexOf(CRLF)) >= 0) {
                const line = buf.slice(0, idx);
                buf = buf.slice(idx + 2);
                if (inData) {
                    if (line === '.') {
                        inData = false;
                        const split = data.indexOf(CRLF + CRLF);
                        const m: SunkMail = {
                            at: Date.now(), from, rcpt,
                            to: header(data, 'To'), subject: header(data, 'Subject'),
                            body: (split < 0 ? '' : data.slice(split + 4)).replace(/\r\n/g, '\n').trim(),
                        };
                        mails.push(m);
                        onMail?.(m);
                        data = ''; from = ''; rcpt = [];
                        sock.write(`250 2.0.0 queued${CRLF}`);
                    } else {
                        data += (line.startsWith('..') ? line.slice(1) : line) + CRLF;
                    }
                    continue;
                }
                const verb = line.slice(0, 4).toUpperCase();
                const addr = /<([^>]*)>/.exec(line)?.[1] ?? '';
                if (verb === 'EHLO') sock.write(`250-mock-relay${CRLF}250 8BITMIME${CRLF}`);
                else if (verb === 'HELO') sock.write(`250 mock-relay${CRLF}`);
                else if (verb === 'MAIL') { from = addr; rcpt = []; sock.write(`250 2.1.0 ok${CRLF}`); }
                else if (verb === 'RCPT') {
                    if (refuse.has(addr.toLowerCase())) sock.write(`550 5.1.1 no such user${CRLF}`);
                    else { rcpt.push(addr); sock.write(`250 2.1.5 ok${CRLF}`); }
                } else if (verb === 'DATA') {
                    if (rcpt.length === 0) sock.write(`554 5.5.1 no valid recipients${CRLF}`);
                    else { inData = true; sock.write(`354 go ahead${CRLF}`); }
                } else if (verb === 'RSET') { from = ''; rcpt = []; sock.write(`250 2.0.0 ok${CRLF}`); }
                else if (verb === 'QUIT') { sock.write(`221 2.0.0 bye${CRLF}`); sock.end(); }
                else sock.write(`250 2.0.0 ok${CRLF}`);
            }
        });
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bind, () => resolve({
            port: (server.address() as net.AddressInfo).port, mails, refuse,
            close: () => new Promise<void>((done) => server.close(() => done())),
        }));
    });
}

/** A minimal ntfy receiver: POST /<topic>. A topic in `failTopics` answers 404. */
export function startNtfySink(port = 0, bind = '127.0.0.1', onPost?: (p: SunkPost) => void): Promise<NtfySink> {
    const posts: SunkPost[] = [];
    const failTopics = new Set<string>();
    const redirectTopics = new Set<string>();
    const landed: string[] = [];
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            const topic = decodeURIComponent((req.url ?? '/').split('?')[0]!.replace(/^\/+/, ''));
            // A server that has moved: the topic answers with a redirect, and
            // where it points answers 200 to whatever arrives - as a sign-in
            // page or a proxy's front page does.
            if (topic === 'landing') {
                landed.push(String(req.method));
                res.writeHead(200, { 'content-type': 'text/html' });
                res.end('<html>welcome</html>');
                return;
            }
            if (redirectTopics.has(topic)) {
                res.writeHead(302, { location: '/landing' });
                res.end();
                return;
            }
            if (req.method !== 'POST' || topic === '' || failTopics.has(topic)) {
                res.writeHead(failTopics.has(topic) ? 404 : 400, { 'content-type': 'text/plain' });
                res.end('no such topic');
                return;
            }
            const h = (n: string): string => String(req.headers[n] ?? '');
            const p: SunkPost = {
                at: Date.now(), topic, title: h('title'), priority: h('priority'), tags: h('tags'),
                body: Buffer.concat(chunks).toString('utf8'), auth: h('authorization') !== '',
            };
            posts.push(p);
            onPost?.(p);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ id: String(posts.length), event: 'message', topic }));
        });
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bind, () => resolve({
            port: (server.address() as net.AddressInfo).port, posts, failTopics, redirectTopics, landed,
            close: () => new Promise<void>((done) => server.close(() => done())),
        }));
    });
}

// --- standalone, for a lab drill -------------------------------------------------
if (process.argv[1] !== undefined && /mock-notify-sinks\.ts$/.test(process.argv[1])) {
    const arg = (name: string): string | null => { const i = process.argv.indexOf(name); return i === -1 ? null : process.argv[i + 1] ?? null; };
    const bind = arg('--bind') ?? '127.0.0.1';
    const logPath = arg('--log');
    const say = (o: Record<string, unknown>): void => {
        const line = JSON.stringify(o);
        console.log(line);
        if (logPath !== null) fs.appendFileSync(logPath, line + '\n');
    };
    const refuse = (arg('--refuse') ?? '').split(',').map((a) => a.trim().toLowerCase()).filter((a) => a !== '');
    const failTopics = (arg('--fail-topic') ?? '').split(',').map((a) => a.trim()).filter((a) => a !== '');
    const stamp = (at: number): string => new Date(at).toISOString();
    if (arg('--smtp') !== null) {
        const s = await startSmtpSink(Number(arg('--smtp')), bind, (m) =>
            say({ at: stamp(m.at), via: 'smtp', rcpt: m.rcpt, to: m.to, subject: m.subject, body: m.body }));
        for (const a of refuse) s.refuse.add(a);
        console.error(`mock relay on ${bind}:${s.port}${refuse.length > 0 ? `, refusing ${refuse.join(', ')}` : ''}`);
    }
    if (arg('--ntfy') !== null) {
        const n = await startNtfySink(Number(arg('--ntfy')), bind, (p) =>
            say({ at: stamp(p.at), via: 'ntfy', topic: p.topic, title: p.title, priority: p.priority, body: p.body }));
        for (const t of failTopics) n.failTopics.add(t);
        console.error(`mock ntfy on ${bind}:${n.port}${failTopics.length > 0 ? `, failing ${failTopics.join(', ')}` : ''}`);
    }
}
