// An alert's page, its PURE half (2026-11-24): the words for where an open
// alert clears, and which form on its device's page an alert's rule is set
// on. No DOM, no fetch - app.js draws what this decides, and
// tools/test-alert-page.ts asserts the decisions against this same file
// (parse.js's rule: anything pure that wants a test comes out).
//
// Both came from the operator's own pages. A disk at 89.5% against a level
// of 90% sat open for hours under "0 consecutive normal of 2 needed to
// clear": held inside the band under its level, which is the machine
// working and which nothing on the page said. And, an alert open in front of
// them: "I'm not entirely sure where the advisor stuff would be" - it is
// under the level forms on the device's page, and nothing here led there.

/**
 * Where an open alert clears, in words, or null where there is nothing to
 * add to the level already on the page (a kind with no band clears at its
 * level). `a.clear` is the server's - alerts/hysteresis.ts clearLine, the
 * machine's own two tests - and `fmt(value, unit)` is the page's way of
 * writing a reading.
 */
export function clearWords(a, fmt) {
    const c = a?.clear;
    if (!c || (a.state !== 'active' && a.state !== 'clearing')) return null;
    if (!c.atZero && c.at === a.threshold) return null;
    const at = fmt(c.at, a.unit);
    const where = c.atZero ? `when it reads ${at}` : `${c.side} ${at}`;
    const why = c.atZero ? 'a count clears at none, however low its level'
        : c.why === 'band' ? `${fmt(c.band, a.unit)} ${c.side} its level, so a reading that sits at the level does not clear and raise again`
            : c.why === 'share' ? `${c.pct}% of its level, for the same reason`
                : 'the level a normal reading is judged by now';
    const held = c.held && a.value !== null && a.value !== undefined
        ? ` Held now: ${fmt(a.value, a.unit)} is back ${c.side} its level and not yet ${c.atZero ? 'at none' : `${c.side} ${at}`},`
          + ' so it counts neither as a breach nor toward the clear.'
        : '';
    return `${where} - ${why}.${held}`;
}

/** Kinds whose rule is a device's, an event rule's or a group's: no form of
 *  their own to open. */
const NO_RULE_FORM = new Set(['device-down', 'event', 'reboot', 'device-change', 'ping-loss']);

/**
 * Which form an alert's rule is set on - { device, form, code, kind, what } -
 * or null where there is none of its own. `form` is 'sensor' (the card's
 * cog), 'port' (the interface row's cog), 'check' (the check's alerts form)
 * or 'lograte' (the log-rate row under Modify); `what` is the button's
 * words.
 */
export function ruleTarget(a) {
    if (!a || !a.host) return null;
    const kind = String(a.kind ?? '');
    if (kind === 'log-rate') return { device: a.host, form: 'lograte', code: null, kind, what: "this device's log rate level" };
    if (!a.code || NO_RULE_FORM.has(kind)) return null;
    if (kind.startsWith('if-')) return { device: a.host, form: 'port', code: a.code, kind, what: "this interface's alert settings" };
    if (kind.startsWith('svc-') || kind.startsWith('path-')) return { device: a.host, form: 'check', code: a.code, kind, what: "this check's alert settings" };
    return { device: a.host, form: 'sensor', code: a.code, kind, what: "this sensor's alert settings" };
}
