// Notification dispatch: one alert event in, syslog + ntfy out, every attempt
// recorded in the notifications table. Ported from alertcanvas/server/
// {notify,syslog-out,ntfy}.js with the settings table replaced by CONFIG -
// the fork has no settings UI yet, and a channel is enabled by giving it a
// target (ALERT_SYSLOG_HOST, ALERT_NTFY_SERVER + topic).
//
// EMAIL landed 2026-07-28, AND THE STATED REASON FOR DEFERRING IT WAS WRONG.
//
// Two commits claimed "an alert raised today still carries
// notified_raise=false, so the day the channel exists its retry pass delivers
// the backlog". Tested rather than repeated a third time, and it is false: an
// alert delivered by syslog settles notified_raise, so it leaves the owed
// queue and configuring email later does not back-deliver it. With NO channel
// configured the debt settles too, by the deliberate no-phantom-backlog rule
// two paragraphs down.
//
// The behaviour is right - enabling a channel should not flood it with
// history, and a bare deployment should not accrue debt it can never pay. The
// DESCRIPTION was wrong. What enabling email actually picks up is only what
// is still owed: alerts raised while every configured channel was failing,
// and everything raised afterwards. Deferring email cost nothing for the
// pipeline's correctness; it did not bank a deliverable backlog.
//
// THE RETRY CONTRACT. The scan marks what is owed; this module owns delivery.
// An event is "delivered" when every ENABLED channel accepted it - only then
// does markNotified flip the flag and zero the attempt counter. A failure
// increments the counter, and the retry pass re-dispatches with capped
// exponential backoff (60s doubling to 15 minutes, the parent's curve). With
// no channel enabled nothing is owed, so a bare deployment does not
// accumulate a phantom backlog.
//
// Outbound syslog is RFC 5424 over UDP, shaped so a SyslogCanvas-family
// parser stores it first-class - which includes THIS FORK'S OWN INGEST. Point
// ALERT_SYSLOG_HOST at the fork itself and a raised alert becomes a
// searchable message row: the vertical slice's observable end.

import dgram from 'node:dgram';
import os from 'node:os';
// nodemailer 10 ships its own declarations (it was rewritten in TypeScript);
// @types/nodemailer is gone, and Transporter is a named type export there.
import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { CONFIG } from '../config.ts';
import { OPS, type AlertRecord } from '../store/index.ts';
import { NOTIFIER_APP } from './events.ts';
import { varsFor, render, type AlertEvent, type Alert } from './templates.ts';
import { GROUP_KIND, parseGroupKey, groupDetail } from './groups.ts';
import { digestMessage, type NotifyBudget, type HeldNotice } from './notify-budget.ts';
import { step } from '../store/caller.ts';
import { backoffS } from './backoff.ts';
import {
    recipientsFor, severitiesFor, recipientKey, NTFY_CHANNEL,
    type Route, type Everyone, type Group, type RouteScope, type RouteMode, type Severity,
} from './routes.ts';

const NL = String.fromCharCode(10);

/** The parent's shipped templates, verbatim. */
const TMPL = {
    subjectRaise: '[RSCanvas] {{severity}}: {{label}}',
    subjectClear: '[RSCanvas] cleared: {{label}}',
    syslogRaise: '{{severity}} {{label}} {{detail}}',
    syslogClear: 'clear {{label}} after {{duration}}{{reading}}',
    bodyRaise: [
        '{{time}}',
        '{{label}} is {{severity}}: {{detail}}.',
        '',
        '-- RSCanvas',
    ].join(NL),
    bodyClear: [
        '{{time}}',
        '{{label}} returned to normal after {{duration}}.{{reading}}',
        '',
        '-- RSCanvas',
    ].join(NL),
} as const;

/** AlertRecord (Date fields) -> the template module's Alert (epoch seconds). */
function toTemplateAlert(r: AlertRecord): Alert {
    const s = (d: Date | null): number | null => (d === null ? null : Math.floor(d.getTime() / 1000));
    return {
        kind: r.kind, severity: r.severity, label: r.label, host: r.host,
        code: r.code, unit: r.unit, value: r.value, threshold: r.threshold,
        raised_ts: s(r.raised_ts), first_breach_ts: s(r.first_breach_ts),
        cleared_ts: s(r.cleared_ts),
    };
}

interface SendResult { ok: boolean; detail: string }

// --- syslog ------------------------------------------------------------------

/** SD-PARAM values escape backslash, quote and closing bracket (RFC 5424
 *  6.3.3) - and carry no control character: a value here can be a host name
 *  a syslog sender chose, and a line break in it broke the one line a
 *  datagram is (2026-11-28, an outside review). */
export const sdEscape = (v: string): string =>
    v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/[\\"\]]/g, (c) => `\\${c}`);

/**
 * One RFC 5424 line, whole. ONE LINE: whatever reaches it - the message was
 * already flattened, the structured data was not - no line break leaves here.
 */
export function syslogLine(
    pri: number, ts: string, hostname: string, app: string, pid: number, event: string, sd: string, message: string,
): string {
    return `<${pri}>1 ${ts} ${hostname} ${app} ${pid} ${event.toUpperCase()} ${sd} ${message}`
        .replace(/[\r\n\u0085\u2028\u2029]+/g, ' ');
}

const clamp = (v: number, lo: number, hi: number, dflt: number): number =>
    Number.isInteger(v) && v >= lo && v <= hi ? v : dflt;

/** raise/escalate/renotify carry the alert's severity; clear is notice. */
function syslogSeverity(event: AlertEvent, severity: string): number {
    if (event === 'clear' || event === 'test') return 5;
    return severity === 'crit' ? 2 : 4;
}

function sendSyslog(event: AlertEvent, alert: AlertRecord, message: string): Promise<SendResult> {
    const sd = `[rscanvas@0 event="${sdEscape(event)}" severity="${sdEscape(alert.severity)}"`
        + ` kind="${sdEscape(alert.kind)}" host="${sdEscape(alert.host ?? '')}"`
        + (alert.code !== null ? ` code="${sdEscape(alert.code)}"` : '') + ']';
    return sendSyslogDatagram(syslogSeverity(event, alert.severity), event, sd, message);
}

/** One RFC 5424 datagram to the configured host: an alert's, or a digest's. */
function sendSyslogDatagram(severity: number, event: string, sd: string, message: string): Promise<SendResult> {
    const host = CONFIG.alertSyslogHost.trim();
    if (host === '') return Promise.resolve({ ok: false, detail: 'no syslog host configured' });
    const port = clamp(CONFIG.alertSyslogPort, 1, 65535, 514);
    const facility = clamp(CONFIG.alertSyslogFacility, 0, 23, 16);

    const pri = facility * 8 + severity;
    const ts = new Date().toISOString();
    // One datagram is one message: embedded newlines would make a
    // nonconforming multi-line payload.
    const flat = message.replace(/[\r\n]+/g, ' ');
    // NOTIFIER_APP, not a literal: the event matcher skips messages carrying
    // this APP-NAME to break the self-feeding loop (a notification matching
    // its own rule - see the constant's comment in events.ts). One constant,
    // two ends, no drift.
    const line = syslogLine(pri, ts, os.hostname(), NOTIFIER_APP, process.pid, event, sd, flat);

    return new Promise((resolve) => {
        const sock = dgram.createSocket('udp4');
        const buf = Buffer.from(line, 'utf8');
        const done = (ok: boolean, detail: string): void => {
            try { sock.close(); } catch { /* already closed */ }
            resolve({ ok, detail });
        };
        // 'error' listener attached BEFORE send - the SNMPCanvas remote-crash
        // lesson, an unlistened 'error' event is thrown, applies to every
        // socket this project ever opens.
        sock.once('error', (err) => done(false, err.message));
        sock.send(buf, 0, buf.length, port, host, (err) =>
            (err ? done(false, err.message) : done(true, `${host}:${port}`)));
    });
}

// --- ntfy --------------------------------------------------------------------

/** Priority and tag follow ntfy conventions: crit pages, warn is high. */
const ntfyPriority = (event: AlertEvent, severity: string): string =>
    event === 'clear' || event === 'test' ? '3' : severity === 'crit' ? '5' : '4';
const ntfyTag = (event: AlertEvent, severity: string): string =>
    event === 'clear' ? 'white_check_mark'
        : event === 'test' ? 'mag'
            : severity === 'crit' ? 'rotating_light' : 'warning';

/** HTTP headers must stay latin1; a fancy title loses a character, not the send. */
const headerSafe = (s: string): string => s.replace(/[^\x20-\x7E]/g, '?').slice(0, 250);

function sendNtfy(
    event: AlertEvent, alert: AlertRecord, title: string, message: string, topic: string,
): Promise<SendResult> {
    return sendNtfyMessage(title, message, ntfyPriority(event, alert.severity), ntfyTag(event, alert.severity), topic);
}

/** One ntfy message to one topic: an alert's, a digest's, or a test. The
 *  SERVER and its token are the environment's; the topic is everyone's or a
 *  route's (alerts/routes.ts). */
async function sendNtfyMessage(
    title: string, message: string, priority: string, tag: string, topicName: string,
): Promise<SendResult> {
    const server = CONFIG.alertNtfyServer.trim().replace(/\/+$/, '');
    const topic = topicName.trim();
    if (server === '' || topic === '') return { ok: false, detail: 'ntfy server/topic not configured' };
    if (!/^https?:\/\//i.test(server)) return { ok: false, detail: 'ntfy server must start with http:// or https://' };

    try {
        const res = await fetch(`${server}/${encodeURIComponent(topic)}`, {
            method: 'POST',
            // A redirect is a failure, said as one (2026-11-28). Followed, a
            // 301 or 302 turns this POST into a GET of wherever it points,
            // and that page's 200 was recorded as the message delivered.
            redirect: 'error',
            body: message,
            headers: {
                Title: headerSafe(title),
                Priority: priority,
                Tags: tag,
                ...(CONFIG.alertNtfyToken !== '' ? { Authorization: `Bearer ${CONFIG.alertNtfyToken}` } : {}),
            },
            signal: AbortSignal.timeout(15_000),
        });
        await res.text().catch(() => ''); // drain: an unread body pins the socket
        // The topic is not in what is logged: on a public ntfy server a
        // topic's name is all that keeps a stranger from subscribing, and
        // the notifications log is read by everyone who can read alerts.
        if (!res.ok) return { ok: false, detail: `${server}: HTTP ${res.status}` };
        return { ok: true, detail: server };
    } catch (err) {
        return { ok: false, detail: (err as Error).message };
    }
}

// --- email --------------------------------------------------------------------

/**
 * Built per send rather than pooled. At alert volume - a few messages a day at
 * worst - connection reuse buys nothing, and rebuilding means a configuration
 * change takes effect on the next alert rather than the next restart. The
 * parent's reasoning, and it holds here.
 */
function smtpConfig(): SMTPTransport.Options {
    const mode = CONFIG.alertSmtpMode;
    const cfg: SMTPTransport.Options = {
        host: CONFIG.alertSmtpHost.trim(),
        port: CONFIG.alertSmtpPort,
        secure: mode === 'tls',            // implicit TLS from byte one
        requireTLS: mode === 'starttls',   // UPGRADE OR FAIL, never silently plaintext
        ignoreTLS: mode === 'none',
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
        tls: { rejectUnauthorized: !CONFIG.alertSmtpAllowSelfSigned },
    };
    const user = CONFIG.alertSmtpUser.trim();
    if (user !== '') cfg.auth = { user, pass: CONFIG.alertSmtpPassword };
    return cfg;
}

/** ALERT_SMTP_TO as a list: everyone's addresses, where the environment
 *  names them. */
const recipients = (): string[] =>
    CONFIG.alertSmtpTo.split(',').map((a) => a.trim()).filter((a) => a !== '');

/**
 * Plain text only - an alert is a sentence, not a newsletter.
 *
 * WHAT ok=true MEANS HERE IS WEAKER THAN ON THE OTHER CHANNELS, and it is
 * worth naming: the relay ACCEPTED the message. It does not mean anyone
 * received it, and a relay that accepts and then silently drops is
 * indistinguishable from one that delivers. Email is the channel where the
 * notifications log is least able to answer "did anyone get told" - which is
 * an argument for having more than one channel, not against having this one.
 */
async function sendMail(subject: string, body: string, to: readonly string[]): Promise<SendResult> {
    const cfg = smtpConfig();
    if (cfg.host === undefined || cfg.host === '') return { ok: false, detail: 'no SMTP host configured' };
    const from = CONFIG.alertSmtpFrom.trim();
    if (from === '') return { ok: false, detail: 'no From address configured' };
    if (to.length === 0) return { ok: false, detail: 'no recipients configured' };

    let transport: Transporter | null = null;
    try {
        transport = nodemailer.createTransport(cfg);
        // ONE MESSAGE TO EVERYONE CONCERNED, all in To (rulings 4 and 5): each
        // sees who else was told. A relay may refuse some addresses and take
        // the rest; the attempt is then delivered, and the ones it refused
        // are named in the log line, where Health reads them.
        const info = await transport.sendMail({ from, to: [...to], subject, text: body });
        const refused = (info.rejected ?? []).map((a) => String(a));
        return {
            ok: true,
            detail: (info.response ?? 'accepted')
                + (refused.length > 0 ? ` - the relay refused ${refused.length} of ${to.length}: ${refused.join(', ')}` : ''),
        };
    } catch (err) {
        return { ok: false, detail: (err as Error).message };
    } finally {
        // In a finally, because a transport left open after a throw holds a
        // socket until its own timeout - and the retry pass builds another
        // one every backoff interval.
        transport?.close();
    }
}

// --- dispatch ----------------------------------------------------------------

const syslogEnabled = (): boolean => CONFIG.alertSyslogHost.trim() !== '';

// --- who is told (SLICE-NOTIFY-ROUTING-PLAN.md) -------------------------------

/**
 * Who is told, as one pass reads it: everyone's destination and the routes
 * (alerts/routes.ts). WHO lives in the page and the database; HOW a message
 * leaves the box - the relay, From, the ntfy server and token - and every
 * secret stay in the environment (ruling 1).
 *
 * EVERYONE is ALERT_SMTP_TO and ALERT_NTFY_TOPIC wherever the environment
 * sets them, exactly as before this existed - no variable changed meaning -
 * and the page's list only where it sets none. `from` says which, for the
 * page to show.
 */
export interface Routing {
    everyone: Everyone;
    routes: Route[];
    from: { emails: 'environment' | 'page' | 'none'; topic: 'environment' | 'page' | 'none' };
}

/** Everyone's destination from the environment alone: what applies with no
 *  database to ask, and what applied before routes existed. */
export function envRouting(): Routing {
    const emails = recipients();
    const topic = CONFIG.alertNtfyTopic.trim();
    return {
        everyone: { emails, ntfyTopic: topic === '' ? null : topic },
        routes: [],
        from: { emails: emails.length > 0 ? 'environment' : 'none', topic: topic !== '' ? 'environment' : 'none' },
    };
}

/**
 * Read who is told. A REFUSED READ FALLS BACK TO THE ENVIRONMENT'S EVERYONE
 * and says so: the alerting must never wait on this feature's tables - code
 * that arrives before its schema, a lane that is busy - and telling everyone
 * something a route would have kept to one team is the safe way to be wrong.
 */
export async function loadRouting(lane: 'jobs' | 'interactive', warn?: (line: string) => void): Promise<Routing> {
    const base = envRouting();
    try {
        const [routes, everyone] = [await OPS.notifyRoutes(lane), await OPS.notifyEveryone(lane)];
        if (!routes.ok || !everyone.ok) {
            warn?.(`routes unreadable (${!routes.ok ? routes.reason : (everyone as { reason?: string }).reason}) - `
                + 'telling everyone, as the environment names them, until they read again');
            return base;
        }
        const page = everyone.rows[0];
        const pageTopic = (page?.ntfy_topic ?? '').trim();
        return {
            everyone: {
                emails: base.everyone.emails.length > 0 ? base.everyone.emails : [...(page?.emails ?? [])],
                ntfyTopic: base.everyone.ntfyTopic ?? (pageTopic === '' ? null : pageTopic),
            },
            routes: routes.rows.map((r): Route => ({
                id: r.id, name: r.name, scope: r.scope as RouteScope, target: r.target, emails: [...r.emails],
                ntfyTopic: r.ntfy_topic, mode: r.mode as RouteMode, minSeverity: r.min_severity as Severity, enabled: r.enabled,
            })),
            from: {
                emails: base.everyone.emails.length > 0 ? 'environment' : (page?.emails ?? []).length > 0 ? 'page' : 'none',
                topic: base.everyone.ntfyTopic !== null ? 'environment' : pageTopic !== '' ? 'page' : 'none',
            },
        };
    } catch (err) {
        warn?.(`routes unreadable (${(err as Error).message}) - telling everyone, as the environment names them`);
        return base;
    }
}

/** Is there any address at all to mail - everyone's, or an enabled route's? */
const anyEmails = (r: Routing): boolean =>
    r.everyone.emails.length > 0 || r.routes.some((x) => x.enabled && x.emails.length > 0);
/** ...and any ntfy topic? */
const anyTopics = (r: Routing): boolean =>
    r.everyone.ntfyTopic !== null || r.routes.some((x) => x.enabled && x.ntfyTopic !== null);

/** The relay half of email: where it leaves from. Who it goes to is the routing's. */
const smtpRelaySet = (): boolean => CONFIG.alertSmtpHost.trim() !== '' && CONFIG.alertSmtpFrom.trim() !== '';

/** Is there a relay and a From to send mail by? The daily summary has its
 *  own list (alerts/daily-summary.ts) and asks only this of the environment. */
export const mailRelaySet = smtpRelaySet;

/**
 * THE DAILY SUMMARY, sent: one plain-text message to its own list, by the
 * relay the environment names. It belongs to no alert, so nothing is written
 * to the notifications log - the caller keeps its record (daily_summary) -
 * and it takes nothing from the alerts' sending budget. What ok means is
 * what it means for any mail here: the relay accepted it.
 */
export function sendSummaryMail(subject: string, body: string, to: readonly string[]): Promise<{ ok: boolean; detail: string }> {
    return sendMail(subject, body, to);
}
const ntfyServerSet = (): boolean => CONFIG.alertNtfyServer.trim() !== '';

/**
 * A relay, a From and SOMEBODY to send to. A half-configured channel is OFF,
 * not broken: without this a deployment that set only ALERT_SMTP_HOST would
 * accrue an unpayable debt on every alert and never deliver one.
 */
const emailEnabled = (r: Routing = envRouting()): boolean => smtpRelaySet() && anyEmails(r);

/**
 * WHICH CHANNELS ARE CONFIGURED, AND WHICH ARE HALF-CONFIGURED.
 *
 * "Off rather than broken" is right at startup and produces a SILENT FAILURE
 * when it meets the no-phantom-backlog rule: set ALERT_SMTP_HOST and
 * ALERT_SMTP_FROM, fat-finger ALERT_SMTP_TO, and email does not exist -
 * alerts then settle as delivered because nothing owed them, and nothing
 * anywhere reports that notifications went nowhere. That is
 * fail-open-on-absent-data, in the notification path, which is the one place
 * this project has been most careful about everywhere else.
 *
 * The discrimination is the same one used for every other absence here:
 *
 *   ZERO of a channel's variables set   a DECISION. Silent.
 *   SOME BUT NOT ALL set                a MISTAKE. Loud at startup, and a
 *                                       health problem until it is fixed.
 *
 * Nothing configured at all is legitimate - somebody may simply watch the
 * page - but it is REPORTED rather than inferred, because "why was I not
 * alerted" deserves a visible answer.
 */
export interface ChannelConfig {
    enabled: string[];
    /** channel -> what is missing. Present means half-configured. */
    incomplete: Record<string, string[]>;
}

/**
 * `routing` is who is told as the database has it (loadRouting). With it, a
 * channel's recipient half is satisfied by ANY address or topic - everyone's
 * in the page, or a route's - not only by its variable; without it (no
 * database yet, or a caller that has none) the environment alone is judged,
 * as before.
 */
export function channelConfig(routing?: Routing): ChannelConfig {
    const enabled: string[] = [];
    const incomplete: Record<string, string[]> = {};
    const r = routing ?? envRouting();
    // Named so the fix is findable from the line: the variable, or the page.
    const orPage = (name: string, what: string): string =>
        (routing === undefined ? name : `${name} (or ${what} on System, Notifications)`);

    if (syslogEnabled()) enabled.push('syslog');

    const ntfyParts = {
        ALERT_NTFY_SERVER: CONFIG.alertNtfyServer.trim(),
        [orPage('ALERT_NTFY_TOPIC', 'a topic')]: anyTopics(r) ? 'set' : '',
    };
    const ntfyMissing = Object.entries(ntfyParts).filter(([, v]) => v === '').map(([k]) => k);
    if (ntfyMissing.length === 0) enabled.push('ntfy');
    else if (ntfyMissing.length < Object.keys(ntfyParts).length) incomplete.ntfy = ntfyMissing;

    const smtpParts = {
        ALERT_SMTP_HOST: CONFIG.alertSmtpHost.trim(),
        ALERT_SMTP_FROM: CONFIG.alertSmtpFrom.trim(),
        [orPage('ALERT_SMTP_TO', 'a list')]: anyEmails(r) ? 'set' : '',
    };
    const smtpMissing = Object.entries(smtpParts).filter(([, v]) => v === '').map(([k]) => k);
    if (smtpMissing.length === 0) enabled.push('email');
    else if (smtpMissing.length < Object.keys(smtpParts).length) incomplete.email = smtpMissing;

    return { enabled, incomplete };
}

/**
 * The health verdict. Half-configured is UNHEALTHY - it is a typo standing
 * between an alert and the person who needs it. Nothing configured is
 * healthy-but-reported: the problem string is absent, and the caller shows
 * `enabled: []` on the health endpoint, which is where "nobody is being
 * told" becomes visible instead of silent.
 */
export function isNotifyConfigSane(cfg = channelConfig()): { healthy: boolean; problem?: string } {
    const broken = Object.entries(cfg.incomplete);
    if (broken.length === 0) return { healthy: true };
    return {
        healthy: false,
        problem: broken
            .map(([ch, missing]) => `notification channel "${ch}" is half-configured: `
                + `${missing.join(' and ')} not set, so it is silently disabled`)
            .join('; '),
    };
}
const ntfyEnabled = (r: Routing = envRouting()): boolean => ntfyServerSet() && anyTopics(r);

async function recordAttempt(
    alertId: string, channel: string, event: string, r: SendResult,
): Promise<void> {
    const log = await OPS.logNotification(alertId, event, channel, r.ok, r.detail.slice(0, 500));
    if (!log.ok) throw new Error(`lane refused the notification log (${log.reason})`);
}

/**
 * Send one event on the enabled channels, record every attempt, and settle
 * the debt on the row. Returns whether every enabled channel has delivered.
 *
 * raise, escalate and renotify all settle the RAISE debt; clear settles the
 * clear debt - the same folding the parent did, so the retry pass needs only
 * two queues.
 *
 * ON RETRY, DELIVERY IS PER CHANNEL. The debt flag on the row is one bit,
 * so without this a single misconfigured channel turned every alert into a
 * repeat on the channels that WORK: syslog fine, ntfy URL typo'd, and the
 * retry re-sent syslog every backoff interval forever - with the symptom
 * pointing at syslog, the one part behaving correctly. A retry consults the
 * notifications log (scoped to this incident's debt by raised_ts/cleared_ts)
 * and skips channels that already delivered, so a permanently broken channel
 * retries ALONE and its growing failure log names the actual culprit.
 *
 * Only retries skip. A fresh escalate or renotify is a NEW message and goes
 * to every channel even though the raise already delivered - which is also
 * why delivering any of raise/escalate/renotify settles that channel's debt.
 */
export async function dispatchEvent(
    event: AlertEvent, alert: AlertRecord,
    opts: { retry?: boolean; budget?: NotifyBudget; now?: number; routing?: Routing } = {},
): Promise<boolean> {
    step(`${event} for alert ${alert.id}`);
    // When this dispatch began: a reminder's clock is stamped with it (below).
    const startedAt = new Date();
    // WHO IS TOLD (alerts/routes.ts). The pass hands its one reading of the
    // routes down; a caller with none reads them here. With no route there
    // is nothing to match and the alert's groups are not asked for: every
    // event goes to everyone, exactly as before routes existed.
    const routing = opts.routing ?? await loadRouting('jobs');
    const to = await recipientsOf(event, alert, routing);
    const vars = varsFor(toTemplateAlert(alert), event);
    const isClear = event === 'clear';
    // A group alert (slice 55) names the devices it stands in for, looked up
    // as it is sent: the member notifications it holds would each have
    // named one. A refused lookup keeps the generic detail, never the send.
    if (alert.kind === GROUP_KIND && !isClear) {
        const g = parseGroupKey(alert.alert_key);
        // Caught as well as checked: a driver error throws, and the names are
        // garnish on a send that must still happen.
        const m = g === null ? null
            : await OPS.groupMembers('jobs', g.axis, g.value).catch(() => null);
        if (m !== null && m.ok) {
            const down = m.rows.filter((x) => x.st === 'down').map((x) => x.name);
            vars.detail = groupDetail(down, Number(alert.threshold ?? 0), Number(m.rows[0]?.min_down ?? 0), g?.axis);
        }
    }
    const title = render(isClear ? TMPL.subjectClear : TMPL.subjectRaise, vars);
    const line = render(isClear ? TMPL.syslogClear : TMPL.syslogRaise, vars);

    let done = new Set<string>();
    if (opts.retry === true) {
        // For an escalate retry the debt is scoped by escalated_ts: a
        // channel that delivered any of raise/escalate/renotify SINCE the
        // escalation has heard about the crit by some name and is settled;
        // one that only heard the WARN raise has not.
        //
        // A raise debt that a FAILED REMINDER reopened is scoped by that
        // reminder (raiseDebtSince): since the raise, every channel has
        // delivered - the raise itself - and the retry settled the debt
        // without sending anything.
        const since = (event === 'escalate' ? alert.escalated_ts
            : isClear ? alert.cleared_ts : raiseDebtSince(alert)) ?? alert.first_breach_ts;
        const d = await OPS.channelsDelivered(
            alert.id, isClear ? ['clear'] : ['raise', 'escalate', 'renotify'], since);
        if (!d.ok) throw new Error(`lane refused channelsDelivered (${d.reason})`);
        done = new Set(d.rows.map((r) => r.channel));
    }

    let allOk = true;
    let attempted = false;
    // Held for a digest because the channel's budget is spent (review F19;
    // notify-budget.ts). Not a failure: no attempt is counted against the
    // alert, and its debt stays open until the digest or a later send.
    let held = false;
    const now = opts.now ?? Date.now();
    const deliver = async (channel: string, send: () => Promise<SendResult>): Promise<void> => {
        attempted = true;
        if (done.has(channel)) return;
        const key = `${alert.id}|${event}|${channel}`;
        if (opts.budget !== undefined && !opts.budget.take(channel, now)) {
            // Held with WHO it was for, so the digest reaches the same people.
            const topic = to.topics.find((t) => t.channel === channel)?.topic;
            opts.budget.hold(channel, key, {
                alertId: alert.id, event, severity: alert.severity, line, heldAt: now,
                ...(channel === 'email' ? { to: to.emails } : topic !== undefined ? { topic } : {}),
            });
            held = true;
            return;
        }
        opts.budget?.release(channel, key);
        // Named for the skip line (store/caller.ts): a send is the one await
        // in this pass that is not the database.
        step(`${event} for alert ${alert.id} by ${channel}`);
        const r = await send();
        await recordAttempt(alert.id, channel, event, r);
        allOk = allOk && r.ok;
    };

    // Syslog forwarding is not routed: a collector is told everything.
    if (syslogEnabled()) await deliver('syslog', () => sendSyslog(event, alert, line));
    // ntfy, one send per topic, each its own channel: a mistyped topic then
    // retries alone and its failures name it.
    if (ntfyServerSet()) {
        for (const t of to.topics) await deliver(t.channel, () => sendNtfy(event, alert, title, line, t.topic));
    }
    // Email, one message to everyone concerned. An alert whose routes leave
    // nobody to mail owes the channel nothing.
    if (smtpRelaySet() && to.emails.length > 0) {
        await deliver('email', () => sendMail(title, render(isClear ? TMPL.bodyClear : TMPL.bodyRaise, vars), to.emails));
    }

    // No channel enabled: nothing owed, and saying otherwise would accumulate
    // a phantom backlog that fires in full the day a channel is configured.
    // An escalate settles its OWN debt (and, on success, the raise debt with
    // it - see markNotified); renotify keeps settling the raise debt, the
    // parent's folding, so a failed renotify re-enters the raise queue and
    // retries per channel.
    const delivered = attempted ? allOk : true;
    const which = isClear ? 'clear' : event === 'escalate' ? 'escalate' : 'raise';
    if (held && delivered) {
        // Everything that was sent arrived, and the rest waits for a digest:
        // leave the debt open WITHOUT counting a failure, so the next pass
        // finds it due and the retry, seeing which channels the log says are
        // done, settles it. A renotify still restarts its clock - the other
        // channels were told - or it would repeat on them every pass.
        if (event === 'renotify') {
            const r = await OPS.markRenotified(alert.id, startedAt);
            if (!r.ok) throw new Error(`lane refused markRenotified (${r.reason})`);
        }
        return false;
    }
    const m = await OPS.markNotified(alert.id, which, delivered, new Date());
    if (!m.ok) throw new Error(`lane refused markNotified (${m.reason})`);
    if (event === 'renotify') {
        // Stamped with when this dispatch BEGAN, not when it ended: what the
        // reminder delivered is then on record at or after the stamp, and a
        // retry of what it did not deliver can tell the two apart.
        const r = await OPS.markRenotified(alert.id, startedAt);
        if (!r.ok) throw new Error(`lane refused markRenotified (${r.reason})`);
    }
    return delivered;
}

/**
 * WHERE A RAISE DEBT'S DELIVERIES ARE COUNTED FROM (2026-11-28, an outside
 * review). A retry skips the channels that have already delivered this debt,
 * and "this debt" was everything since the alert was raised. That is right
 * for a raise that never got through. It is wrong for a REMINDER that failed
 * on a channel: the failure reopens the raise debt, the retry asks who has
 * delivered since the raise, the answer is every channel - each delivered
 * the raise, hours ago - and the debt was settled with nothing sent. The
 * comments said a failed reminder "retries per channel from there"; it was
 * dropped, and its clock restarted.
 *
 * A reminder goes only to an alert whose raise is settled, so an open raise
 * debt on an alert with a reminder stamped after its raise IS that
 * reminder's, and its deliveries count from the stamp - which is when the
 * reminder's dispatch began (dispatchEvent), so the channels it did reach
 * are on record after it and are skipped.
 */
export function raiseDebtSince(a: Pick<AlertRecord, 'raised_ts' | 'renotified_ts'>): Date | null {
    if (a.raised_ts !== null && a.renotified_ts !== null && a.renotified_ts > a.raised_ts) return a.renotified_ts;
    return a.raised_ts;
}

/**
 * Who an event on this alert is told to, now: its groups as the database
 * gives them at this send (ruling 11), matched against the routes. A refused
 * read of the groups is an alert in no group - everyone's - for the reason
 * loadRouting falls back: never silent, and never a team told nothing.
 */
async function recipientsOf(
    event: AlertEvent, alert: Pick<AlertRecord, 'host' | 'kind' | 'alert_key' | 'severity' | 'escalated_ts'>, routing: Routing,
): Promise<ReturnType<typeof recipientsFor>> {
    let groups: Group[] = [];
    if (routing.routes.some((r) => r.enabled)) {
        const g = await OPS.alertGroups('jobs', alert.host, alert.kind, alert.alert_key).catch(() => null);
        if (g !== null && g.ok) groups = g.rows;
    }
    return recipientsFor(severitiesFor(event, alert.severity, alert.escalated_ts !== null), groups, routing.routes, routing.everyone);
}

/** The same question for the page's "who is told about": an alert that does
 *  not exist yet, described by what it would carry. */
export async function whoIsTold(
    lane: 'jobs' | 'interactive', routing: Routing,
    alert: { host: string | null; kind: string; alertKey: string }, severities: Severity[],
): Promise<{ groups: Group[]; recipients: ReturnType<typeof recipientsFor> } | { refused: string }> {
    const g = await OPS.alertGroups(lane, alert.host, alert.kind, alert.alertKey);
    if (!g.ok) return { refused: g.reason };
    return { groups: g.rows, recipients: recipientsFor(severities, g.rows, routing.routes, routing.everyone) };
}

/**
 * A TEST MESSAGE to one destination, sent at once: a channel as the
 * environment has it, everyone's list or topic, or one route's. It names
 * the destination it was sent to, owes nothing and is logged against no
 * alert - the caller writes the audit line. The first-hour walkthrough had
 * to arm a log rule and run `logger` to see a channel work.
 */
export async function sendTest(
    dest: { emails?: readonly string[]; topic?: string | null; syslog?: boolean }, name: string,
): Promise<Array<{ channel: string; ok: boolean; detail: string }>> {
    const out: Array<{ channel: string; ok: boolean; detail: string }> = [];
    const title = `[RSCanvas] test: ${name}`;
    const line = `test of ${name} - sent from System, Notifications; nothing is wrong`;
    if (dest.syslog === true) {
        out.push({ channel: 'syslog', ...await sendSyslogDatagram(5, 'test', `[rscanvas@0 event="test"]`, line) });
    }
    if (dest.topic != null && dest.topic.trim() !== '') {
        out.push({ channel: 'ntfy', ...await sendNtfyMessage(title, line, '3', 'mag', dest.topic) });
    }
    if (dest.emails !== undefined && dest.emails.length > 0) {
        const body = [new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z'),
            `This is a test of ${name}, sent from System, Notifications. Nothing is wrong.`, '', '-- RSCanvas'].join(NL);
        out.push({ channel: 'email', ...await sendMail(title, body, dest.emails) });
    }
    return out;
}

/** An alert as OPS.getAlert reads it: the row and its live gates. */
export type GatedAlert = AlertRecord & {
    in_maintenance: boolean; under_policy: boolean; in_group: boolean;
    group_overlap: boolean; settling: boolean;
};

/** Why a queued event is not sent, or 'send'. */
export type QueuedEventVerdict =
    'send' | 'already-sent' | 'maintenance' | 'policy' | 'group' | 'settling' | 'group-overlap';

/**
 * Should a QUEUED scan event still go out, given the alert as it stands
 * NOW? The notify pass (workers/jobs.ts alertNotify) asks this of every
 * event it drains, before dispatchEvent. Pure, so the whole matrix is
 * asserted offline (tools/test-notify-orchestration.ts); it lived inline in
 * the worker, where nothing could test it, until 2026-10-11.
 *
 * ALREADY SENT (2026-10-11). The event queue only buys promptness - the
 * owed queues are the record of what is owed - and an event can be stale
 * by the time it is drained. The 30-second timer pass and the scan's kick
 * collide ("alerts:notify: still running from the last tick, skipping"):
 * the running pass had drained the queue just BEFORE the scan pushed five
 * clears, its retryPass then delivered those clears from alertsOwingClear,
 * and the next pass drained the five stale events and sent every clear a
 * second time - nine duplicate emails on production on 2026-10-10, single
 * ones going back weeks, and the occasional duplicate raise the same way.
 * A debt the row already shows as paid is not paid again.
 *
 * THE SECOND HALF OF THE MAINTENANCE GATE (slice 22), and the drill
 * that shipped the first half could not see this one: it inserted
 * alerts by SQL, so every delivery went through the owed queues,
 * which are gated in ops.ts. A LIVE raise arrives here first -
 * dispatched immediately at its true type, before retryPass runs -
 * and without this check a window suppressed the queue while the
 * scan's own event stream paged anyway. Skipping leaves every debt
 * unsettled, and since ruling 1 that sentence covers ESCALATES too:
 * escalated_ts and notified_escalate open a debt the moment the
 * scan's batch write records the transition, and
 * alertsOwingEscalate delivers it when the window closes. SO DO NOT
 * "FIX" THIS SKIP - dispatching an escalate inside the window is
 * the one edit that would defeat the gate for exactly the event
 * type ruling 1 made safe to skip. (Two earlier versions of this
 * comment were each wrong in turn: the first claimed the scan
 * re-emits escalates - it never did - and the second claimed a
 * skipped escalate is lost forever, which ruling 1 had already
 * fixed by the time the comment landed; AUDIT-2026-09-01 finding 2
 * called the second "a comment describing a hazard the code no
 * longer has ... worse than a stale comment, because it argues for
 * reintroducing it". Renotify has its generator now too, opt-in
 * via ALERT_RENOTIFY_H.)
 *
 * under_policy rides the same gate for the same reason (slice 25):
 * the live-raise path must consult every filter the owed queues
 * apply, or a policy quiets the queue while the scan's own event
 * stream pages anyway.
 *
 * And the group gate (slice 55), in both of its forms. A member's
 * raise (or escalate) while its group alert is open is held - the
 * owed queue delivers it if the member is still down when the group
 * clears. A member's CLEAR whose raise was never told, under or
 * across a group outage, is not told either: settleGroupCoveredClears
 * waives it on this same pass, and dispatching it here first would
 * send "resolved" for an incident only the group email named.
 *
 * An outside check settling (slice 59) is held the same way: the
 * owed queue sends it if no outside-services alert forms to name it.
 */
export function queuedEventGate(type: 'raise' | 'escalate' | 'clear', a: GatedAlert): QueuedEventVerdict {
    if ((type === 'raise' && a.notified_raise) || (type === 'escalate' && a.notified_escalate)
        || (type === 'clear' && a.notified_clear)) return 'already-sent';
    if (a.in_maintenance) return 'maintenance';
    if (a.under_policy) return 'policy';
    if (type !== 'clear' && a.in_group) return 'group';
    if (type !== 'clear' && a.settling) return 'settling';
    if (type === 'clear' && !a.notified_raise && a.group_overlap) return 'group-overlap';
    return 'send';
}

/** The parent's curve: 60s doubling per failure, capped at 15 minutes
 *  (alerts/backoff.ts, which the daily summary's retries read too). */
export { backoffS };

// The backoff gates FAILURES, not attempts. notify_attempts is zeroed on every
// success, so a zero counter means nothing is being retried and the event is
// due now - without that, a clear arriving after a delivered raise waited out
// a 60s backoff it never earned, because last_attempt_ts still carried the
// raise's timestamp. tools/test-notify.ts caught exactly that.
const due = (r: AlertRecord, now: Date): boolean =>
    r.notify_attempts === 0
    || r.last_attempt_ts === null
    || (now.getTime() - r.last_attempt_ts.getTime()) / 1000 >= backoffS(r.notify_attempts);

/** What one pass found and did (easy-win E6): the depths and the age of
 *  the oldest untold incident are the "is anybody being told" numbers, and
 *  they ran through this function every pass while only `sent` came out. */
export interface RetryReport {
    sent: number;
    owed: { raise: number; escalate: number; clear: number; renotify: number };
    /** Oldest first_breach_ts across the raise and escalate queues - the
     *  age of the oldest incident nobody has fully heard about. */
    oldestOwedTs: Date | null;
}

/**
 * Drain the owed queues: raises still unsent on active alerts, clears still
 * unsent on recently cleared ones. This is ALSO the first-attempt path for
 * anything the scan raised while dispatch was failing or absent - the queue
 * is the database, so nothing depends on which process was alive when.
 */
export async function retryPass(now = new Date(), budget?: NotifyBudget, routes?: Routing): Promise<RetryReport> {
    const routing = routes ?? await loadRouting('jobs');
    if (!syslogEnabled() && !ntfyEnabled(routing) && !emailEnabled(routing)) {
        return { sent: 0, owed: { raise: 0, escalate: 0, clear: 0, renotify: 0 }, oldestOwedTs: null };
    }
    // Maintenance windows (slice 22): the owed queries exclude in-window
    // alerts themselves - one predicate against a table that is small by
    // construction, riding statements this pass already makes. The one case
    // needing an action rather than a filter is settled FIRST: a clear whose
    // raise was never delivered and whose clear landed inside a window must
    // have its debt waived now, or it would deliver as a "resolved" page
    // about an unknown incident once the window expires.
    step('settling clears inside a window');
    const settled = await OPS.settleInWindowClears();
    if (!settled.ok) throw new Error(`lane refused the in-window settle (${settled.reason})`);
    // Slice 25: the policy twin. A raise-and-clear that both happened under
    // a standing policy must have the clear's debt waived while the policy
    // still stands - otherwise DELETING the policy owes a "resolved" page
    // about an incident nobody was told of.
    step('settling clears under a policy');
    const settledPolicy = await OPS.settleUnderPolicyClears();
    if (!settledPolicy.ok) throw new Error(`lane refused the policy settle (${settledPolicy.reason})`);
    // Slice 55: the group twin. A member whose raise was held under its
    // group alert, and never told, has its clear waived: the group's email
    // named it and the group's clear closes it.
    step('settling clears a group covered');
    const settledGroup = await OPS.settleGroupCoveredClears();
    if (!settledGroup.ok) throw new Error(`lane refused the group settle (${settledGroup.reason})`);
    let sent = 0;
    step('reading the raise queue');
    const raises = await OPS.alertsOwingRaise();
    if (!raises.ok) throw new Error(`lane refused the raise queue (${raises.reason})`);
    for (const r of raises.rows) {
        if (!due(r, now)) continue;
        if (await dispatchEvent('raise', r, { retry: true, budget, routing })) sent++;
    }
    // The third queue (DECISIONS-2026-09-01 ruling 1): escalations whose
    // live dispatch was skipped by a window or policy, or failed. Disjoint
    // from the raise queue by construction - it requires notified_raise -
    // and delivered before clears so an incident that worsened and then
    // ended reads in that order on a channel that was down for both.
    step('reading the escalate queue');
    const escalates = await OPS.alertsOwingEscalate();
    if (!escalates.ok) throw new Error(`lane refused the escalate queue (${escalates.reason})`);
    for (const r of escalates.rows) {
        if (!due(r, now)) continue;
        if (await dispatchEvent('escalate', r, { retry: true, budget, routing })) sent++;
    }
    step('reading the clear queue');
    const clears = await OPS.alertsOwingClear();
    if (!clears.ok) throw new Error(`lane refused the clear queue (${clears.reason})`);
    for (const r of clears.rows) {
        if (!due(r, now)) continue;
        if (await dispatchEvent('clear', r, { retry: true, budget, routing })) sent++;
    }
    // The renotify generator (DECISIONS-2026-09-01 ruling 2): OFF unless
    // ALERT_RENOTIFY_H is set, crit-only, ack-aware, clock restarted by any
    // communication. The delivery plumbing below this line existed complete
    // for the fork's whole life with nothing generating the event - a crit
    // active for a month paged exactly once. Not a retry: a renotify is a
    // NEW message and goes to every channel; a failed one folds back into
    // the raise debt (markNotified) and retries per channel from there.
    let renotifyOwed = 0;
    if (CONFIG.alertRenotifyH > 0) {
        step('reading the renotify queue');
        const renotifies = await OPS.alertsOwingRenotify(CONFIG.alertRenotifyH);
        if (!renotifies.ok) throw new Error(`lane refused the renotify queue (${renotifies.reason})`);
        renotifyOwed = renotifies.rows.length;
        for (const r of renotifies.rows) {
            if (!due(r, now)) continue;
            if (await dispatchEvent('renotify', r, { budget, routing })) sent++;
        }
    }
    const untold = [...raises.rows, ...escalates.rows];
    return {
        sent,
        owed: {
            raise: raises.rows.length,
            escalate: escalates.rows.length,
            clear: clears.rows.length,
            renotify: renotifyOwed,
        },
        oldestOwedTs: untold.length === 0 ? null
            : untold.reduce((m, r) => (r.first_breach_ts < m ? r.first_breach_ts : m),
                untold[0]!.first_breach_ts),
    };
}

/**
 * Send each channel's digest, if one is due: what the budget held, as ONE
 * message (review F19; notify-budget.ts). Delivered, it is logged as
 * delivered on that channel for every alert it lists - in one statement,
 * however long the list - so each alert's next retry finds the channel done
 * and settles its debt. Failed, it is logged as failed for each and the
 * notices stay held for the next minute; the alerts' own retries carry on
 * underneath as before. Returns the digests delivered.
 */
export async function flushDigests(budget: NotifyBudget, now = Date.now(), routes?: Routing): Promise<number> {
    let delivered = 0;
    let routing: Routing | undefined = routes;
    for (const { channel, keys, notices } of budget.dueDigests(now)) {
        // ONE DIGEST PER DISTINCT SET OF PEOPLE (alerts/routes.ts): what the
        // budget held is told to exactly whom its own messages would have
        // reached - a route's alerts to the route, never to everyone because
        // they happened to be held together. On syslog there is one set.
        const sets = new Map<string, { keys: string[]; notices: HeldNotice[] }>();
        notices.forEach((n, i) => {
            const k = channel === 'email' ? recipientKey(n.to ?? []) : n.topic ?? '';
            const s = sets.get(k) ?? { keys: [], notices: [] };
            s.keys.push(keys[i] as string);
            s.notices.push(n);
            sets.set(k, s);
        });
        const done: string[] = [];
        for (const set of sets.values()) {
            step(`digest of ${set.notices.length} by ${channel}`);
            const d = digestMessage(set.notices);
            const sev = d.severity === 'crit' ? 2 : d.severity === 'warn' ? 4 : 5;
            let r: SendResult;
            if (channel === 'syslog') {
                r = await sendSyslogDatagram(sev, 'digest', `[rscanvas@0 event="digest" count="${set.notices.length}"]`, d.line);
            } else if (channel === 'email') {
                // A notice held before this build carries no list: everyone's.
                let to = set.notices[0]?.to;
                if (to === undefined) { routing ??= await loadRouting('jobs'); to = routing.everyone.emails; }
                r = await sendMail(d.title, d.body, to);
            } else {
                let topic = set.notices[0]?.topic;
                if (topic === undefined) { routing ??= await loadRouting('jobs'); topic = routing.everyone.ntfyTopic ?? ''; }
                r = await sendNtfyMessage(d.title, d.body, d.severity === 'crit' ? '5' : d.severity === 'warn' ? '4' : '3',
                    d.severity === 'crit' ? 'rotating_light' : 'warning', topic);
            }
            const detail = r.ok ? `in a digest of ${set.notices.length}` : `digest failed: ${r.detail}`.slice(0, 500);
            // WRITE-IN-LOOP-OK: one statement a digest SENT, and a digest is
            // sent per distinct set of people on a channel once a minute -
            // bounded by how many routes there are, never by how many alerts.
            const log = await OPS.logNotifications(
                set.notices.map((x) => x.alertId), set.notices.map((x) => x.event), channel, r.ok, detail);
            if (!log.ok) throw new Error(`lane refused the digest's notification log (${log.reason})`);
            if (r.ok) { done.push(...set.keys); delivered++; }
        }
        budget.digestSent(channel, now, done);
    }
    return delivered;
}
