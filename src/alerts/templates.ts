// Alert formatting: `{{variable}}` substitution into user-editable subject,
// body and syslog templates.
//
// PORTED FROM alertcanvas/server/templates.js, 2026-07-27. The first module of
// the slice 6 merge, chosen because it is genuinely free: no database, no
// module-level state, no I/O, no thread affinity. It depends on none of the
// seven assumptions the triage enumerated, which is what "free move" means.
//
// THE DIFF AGAINST THE PARENT IS THE REVIEW ARTIFACT, and every behavioural
// difference has to be intentional and named. SyslogCanvas's `filter.js` is why:
// it escaped its LIKE patterns correctly from its first commit, the fork's port
// silently lost that, and nothing caught it because a ported file reads fine on
// its own merits.
//
// So, exhaustively, what differs from the parent:
//
//   1. TYPES ADDED. `Alert` and `AlertEvent` below. The parent takes an
//      untyped alerts-table row. Nothing about the RENDERING changes; what
//      changes is that the shape is now declared, because this project has
//      already paid twice for untyped contracts between components.
//   2. `varsFor` returns `Record<string, string>` explicitly. In the parent
//      every value was already a string by construction; this states it, so
//      `render`'s substitution cannot silently interpolate an object.
//   3. `fmtDuration` takes `number | null` rather than an implicit any. Same
//      null/negative handling, same output.
//
// NOTHING ELSE DIFFERS. Same variable list, same `detailFor` branches in the
// same order, same UTC timestamp format, same "unknown variables render as-is"
// rule, same `reading` suppression for null values and `state` alarms. The
// arithmetic in `fmtDuration` is character-for-character the parent's.
//
// The behaviours worth not losing, called out because a reader would otherwise
// have to infer that they are deliberate:
//
//   * UNKNOWN VARIABLES RENDER AS THEMSELVES, so `{{hsot}}` appears in the mail
//     rather than becoming an empty string. A typo in a user-edited template is
//     visible instead of silent.
//   * `detailFor` exists because the generic template produced
//     "value -- (threshold --)" for alarms with no numeric reading - a device
//     that fell out of the feed, a downed link, a reboot. Each of those gets a
//     plain statement instead.
//   * TIMESTAMPS ARE UTC with an explicit trailing Z. The server has no
//     reliable local-timezone context, and UTC stays unambiguous across mail,
//     syslog and ntfy. This matches the fork's TimeZone=UTC pinning rather than
//     fighting it.

/** The rendering event. Drives wording, not just which template is chosen. */
export type AlertEvent = 'raise' | 'clear' | 'escalate' | 'renotify' | 'test';

/**
 * One alerts-table row, as the formatter needs it.
 *
 * Declared here rather than inferred from the parent's row shape, and
 * deliberately NOT exported from a store module: this file must stay free of
 * the database so it can be tested without one. When the rules engine lands it
 * supplies values of this type; if the two ever disagree, `tsc` says so.
 */
export interface Alert {
    kind: string;
    severity: string;
    label?: string | null;
    host?: string | null;
    code?: string | null;
    unit?: string | null;
    value?: number | null;
    threshold?: number | null;
    raised_ts?: number | null;
    first_breach_ts?: number | null;
    cleared_ts?: number | null;
}

/** Every substitutable name, for the template editor's help text. */
export const VARS = [
    'label', 'host', 'metric', 'kind', 'code', 'value', 'unit',
    'threshold', 'severity', 'event', 'time', 'duration', 'detail', 'reading',
] as const;

/**
 * A natural-language clause describing WHY an alarm is active, chosen by kind.
 *
 * Metric breaches keep the classic "value X (threshold Y)". Alarms with no
 * numeric reading get a plain statement instead of the bare
 * "value -- (threshold --)" the generic template used to produce.
 */
function detailFor(alert: Alert): string {
    const unit = alert.unit || '';
    // Binary status alarms first: their value/threshold are 1/1, and
    // "value 1 (threshold 1)" helps no one. The label already carries the
    // device's own wording ("Power On battery").
    if (alert.kind === 'state') return 'reporting an alarm condition';
    // Slice 65: the value is a RISE over the sensor's own week, not a
    // reading, and "value 21.3C (threshold 8C)" would read as a temperature.
    if (alert.kind === 'temp-change') {
        return alert.value != null
            ? `${alert.value} C warmer than its median over the last week (it raises past +${alert.threshold ?? '?'} C`
              + ' - three times its usual spread, or 8 C)'
            : 'warmer than its last week';
    }
    if (alert.kind === 'temp-room') {
        return 'several devices in one location warmer than their own last week at once'
            + (alert.value != null ? `, at least ${alert.value} C each` : '')
            + ' - the room, not one device: check its cooling';
    }
    // A stopped fan (2026-10-18): its reading is 0, and saying so as
    // "value 0rpm" would bury the news. The tachometer may be what died, so
    // both are named.
    if (alert.kind === 'fan-stopped') {
        return 'reading 0 - the fan has stopped turning, or its speed sensor has stopped reporting it';
    }
    // A watched sensor with no reading (alerts/noreading.ts): the value is
    // minutes of its device answering without one. Said as what is known -
    // the device answers, this reading is not being had - and what to do,
    // because the remedy is one button and not an obvious one.
    // The label ends "not reading", and a message joins the two, so this
    // starts with what the label has not said.
    if (alert.kind === 'no-reading') {
        return (alert.value != null && alert.value > 0
            ? `it has given nothing for ${alert.value} min while its device answers`
            : 'it has given nothing while its device answers')
            + ', so none of its alerts can be judged until it reads again.'
            + " Rediscover on the device's page re-pins a sensor the agent renumbered"
            + ' and stops watching one it no longer serves';
    }
    // Slice 68: an outside target losing pings. It still answers - all lost
    // is device-down - so the news is the path to it, not the target.
    if (alert.kind === 'ping-loss') {
        return `${alert.value ?? '?'}% of its pings lost${alert.threshold != null ? ` (warn at ${alert.threshold}%)` : ''}`
            + ' - the path to it is congested or failing, though it still answers';
    }
    // Link flapping (alerts/linkflap.ts): the value is a count of drops, and
    // its unit is the window. "At least": an interface keeps only the time
    // of its last change, so several between two polls are recorded as one.
    if (alert.kind === 'if-flap') {
        const n = alert.value;
        return n != null
            ? `the link dropped at least ${n} time${n === 1 ? '' : 's'}${unit || ' in the last hour'}`
              + (alert.threshold != null ? ` (it raises at ${alert.threshold})` : '')
              + ' - each a bounce between two polls, or a drop a poll saw'
            : 'the link has been dropping repeatedly';
    }
    // A port up slower than it was (alerts/speeddrop.ts): the value is the
    // speed it advertises now and the level the speed it fell from, both in
    // megabits a second. The label ends "speed", and a message joins the
    // two, so this starts with the number.
    //
    // IT SAYS NOTHING OF UTILIZATION, and did until the lab's first line
    // (2026-11-22): a port that reports the lower speed and then carries
    // more than it has that speed marked untrusted and its utilization
    // suspended (collector/speedtrust.ts), and "judged against the lower
    // speed" would have been untrue in every message about it. The alert
    // goes by what the port reports; so do its words.
    if (alert.kind === 'if-speed') {
        const words = linkSpeedWords;
        return alert.value != null && alert.threshold != null
            ? `${words(alert.value)}, where it was ${words(alert.threshold)} - the link came up slower than it was:`
              + ' a cable, a module or the far end'
            : 'the link is up slower than it was';
    }
    // How much a device logs (alerts/lograte.ts): the value is a count of
    // lines received from its address, and its unit is the window. Said as
    // what happened - "value 2847 (threshold 500)" would not say of what.
    if (alert.kind === 'log-rate') {
        const n = alert.value;
        const count = (v: number): string => v.toLocaleString('en-US');
        return n != null
            ? `sent ${count(n)} log line${n === 1 ? '' : 's'}${unit || ' in the last 5 minutes'}`
              + (alert.threshold != null ? ` - it raises at ${count(alert.threshold)}` : '')
            : 'sending more log lines than its level';
    }
    if (alert.value != null && alert.threshold != null) {
        return `value ${alert.value}${unit} (threshold ${alert.threshold}${unit})`;
    }
    switch (alert.kind) {
        // Said as what is KNOWN (2026-09-28, the notification drill): the
        // email for an agent stopped on a box that still answered ping read
        // "unreachable or powered off" - neither was true - and "status
        // feed" is the parent suite's word, not this product's. The poll is
        // what failed; the ping column is what tells the two cases apart.
        case 'device-down': return 'not answering SNMP polls (if it still answers ping, suspect '
            + 'the agent or its credential; if not, the device or the network)';
        case 'if-down':     return 'link is down';
        case 'ping-down':   return alert.severity === 'warn'
            ? `answering ping slowly${alert.value != null ? ` (${alert.value} ms)` : ''}`
            : 'not answering ping';
        // Slice 62. sysUpTime is the AGENT's uptime, so what is known is that
        // one of the two restarted - said as that, the device-down lesson.
        case 'reboot':      return 'restarted - the device, or its SNMP agent (its uptime started again from zero)';
        // Slice 66: the label carries what changed, old and new.
        case 'device-change': return 'what the device runs or is changed - an upgrade, a downgrade, or a part swapped';
        case 'watchdog':    return 'a status feed is unavailable or stale';
        default:            return alert.value != null ? `value ${alert.value}${unit}` : 'state changed';
    }
}

/** A link's speed from megabits a second, as a person says it: "10 Gb/s",
 *  "2.5 Gb/s", "100 Mb/s" (the speed alert's value and level). */
export function linkSpeedWords(mb: number): string {
    return mb >= 1000 ? `${Math.round(mb / 10) / 100} Gb/s` : `${mb} Mb/s`;
}

export function fmtDuration(sec: number | null | undefined): string {
    if (sec == null || sec < 0) return '-';
    const t = Math.round(sec);
    const d = Math.floor(t / 86400);
    const h = Math.floor((t % 86400) / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
}

export function varsFor(alert: Alert, event: AlertEvent): Record<string, string> {
    const now = Math.floor(Date.now() / 1000);
    const since = alert.raised_ts || alert.first_breach_ts || now;
    const label = alert.label || `${alert.host || ''} ${alert.kind}`.trim();
    // label is "<host> <metric name>"; metric is the name part alone.
    const metric = alert.host && label.startsWith(`${alert.host} `)
        ? label.slice(alert.host.length + 1) : label;
    return {
        label,
        host: alert.host || '',
        metric,
        kind: alert.kind,
        code: alert.code || '',
        value: alert.value == null ? '--' : String(alert.value),
        unit: alert.unit || '',
        threshold: alert.threshold == null ? '--' : String(alert.threshold),
        severity: alert.severity,
        event,
        // UTC with an explicit Z. The server has no reliable local-timezone
        // context, and UTC stays unambiguous across mail, syslog and ntfy. This
        // is the moment the notification is RENDERED, not the breach.
        time: new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z'),
        duration: fmtDuration((alert.cleared_ts || now) - since),
        detail: detailFor(alert),
        // Recovered reading for clear messages; empty (not "--") when the alarm
        // had no numeric value, so a device-down clear reads cleanly. Binary
        // state alarms skip it too - "(now 0)" adds nothing.
        // A sensor reading again has no minutes without one: "(now 0 min)" adds nothing.
        reading: (alert.value == null || alert.kind === 'state' || alert.kind === 'temp-room'
            || alert.kind === 'no-reading')
            ? ''
            // A rise, said as one (slice 65): "(now 0.4C)" would read as a temperature.
            : alert.kind === 'temp-change' ? ` (now ${alert.value >= 0 ? '+' : ''}${alert.value} C on its week)`
                // A count of lines, grouped as its raise said it (alerts/lograte.ts).
                : alert.kind === 'log-rate' ? ` (now ${alert.value.toLocaleString('en-US')}${alert.unit || ''})`
                    // A speed, said as one (alerts/speeddrop.ts): "(now 10000 Mb/s)" is not how anyone says 10 Gb/s.
                    : alert.kind === 'if-speed' ? ` (now ${linkSpeedWords(alert.value)})`
                        : ` (now ${alert.value}${alert.unit || ''})`,
    };
}

/**
 * Substitute `{{name}}` from `vars`.
 *
 * UNKNOWN NAMES RENDER AS THEMSELVES. That is deliberate and is the parent's
 * behaviour: a typo in a user-edited template shows up in the mail as
 * `{{hsot}}` rather than silently becoming an empty string, which is the
 * difference between a visible mistake and a notification that quietly says
 * less than it should.
 */
export function render(template: string, vars: Record<string, string>): string {
    return String(template).replace(
        /\{\{(\w+)\}\}/g,
        (whole, name: string) => (vars[name] !== undefined ? vars[name] : whole),
    );
}
