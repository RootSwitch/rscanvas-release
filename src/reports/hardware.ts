// The hardware report (slice 78, PATH-TO-BETA2.md item 7): what every device
// IS - its model, its serial number, what it runs - one row a device, for a
// page and a CSV.
//
// Pure: OPS.hardwareReport reads the rows, the route calls these.
// tools/test-hardware-report.ts holds them.
//
// --- the two sources -------------------------------------------------------------
//
// A value here is the AGENT's - a vendor's own tree or ENTITY-MIB, read by the
// poll (src/collector/identity.ts) - or one an operator TYPED on the device's
// page. On the operator's own network the agents name a model for seven
// devices of forty-one and a serial for three: hosts, a firewall, access
// points and modems serve none, and their serials are on a label. So:
//
//   - A TYPED VALUE WINS, wherever one is set, and is marked as typed. It is
//     a person vouching for it, as a typed port speed is.
//   - The agent's value is kept BESIDE a typed one only where it says
//     something else - the two agreeing is not news.
//   - Blank is blank: no "unknown", no dash. A list of what is not known is
//     the list of labels still to be read.
//
// A device's row is its CHASSIS's: a stack's members' serials are joined in
// the one cell (identity.ts pickEntitySerials); modules, power supplies and
// optics are not listed.

import { csvRow } from '../export/csv.ts';
import { CHANGE_FIELD_WORDS } from '../collector/identity.ts';

/** A typed model or serial: one line, at most this many characters. */
export const TYPED_MAX = 80;

export type Source = 'typed' | 'agent' | null;

/** What a page shows for one value, and where it came from. */
export interface Shown {
    value: string | null;
    source: Source;
    /** The agent's own value, only when a typed one hides a different one. */
    agent: string | null;
}

const text = (v: string | null | undefined): string | null => {
    const s = String(v ?? '').trim();
    return s === '' ? null : s;
};

/** A typed value wins; the agent's is kept beside it only where it differs. */
export function shown(typed: string | null | undefined, agent: string | null | undefined): Shown {
    const t = text(typed);
    const a = text(agent);
    if (t !== null) return { value: t, source: 'typed', agent: a !== null && a !== t ? a : null };
    return { value: a, source: a === null ? null : 'agent', agent: null };
}

/** OPS.hardwareReport's row. */
export interface HardwareRow {
    name: string; host: string; enabled: boolean; snmp_enabled: boolean;
    location: string | null; application: string | null;
    hw_model: string | null; model_typed: string | null; serial: string | null; serial_typed: string | null;
    os_summary: string | null; fw_version: string | null; fw_upgrade: string | null;
    cpu_model: string | null; sys_object_id: string | null;
    identity_ts: Date | string | null; changed_ts: Date | string | null; changed_field: string | null;
}

export interface HardwareLine {
    name: string; host: string; location: string | null; application: string | null;
    model: string | null; modelSource: Source; modelAgent: string | null;
    serial: string | null; serialSource: Source; serialAgent: string | null;
    os: string | null;
    /** A MikroTik's RouterBOOT, and the one its RouterOS offers when that is another. */
    firmware: string | null; firmwareOffered: string | null;
    /** What a host's agent names instead of a model. */
    processor: string | null;
    /** How RSCanvas reaches it: nothing is read from a device only pinged, or one turned off. */
    polled: 'snmp' | 'ping' | 'off';
    /** When the agent's identity was last read, and when it last changed and in what (ISO, or null). */
    readAt: string | null; changedAt: string | null; changedField: string | null;
}

const iso = (v: Date | string | null | undefined): string | null => {
    if (v === null || v === undefined) return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** One line a device, by name - "sw-2" before "sw-10". */
export function hardwareLines(rows: readonly HardwareRow[]): HardwareLine[] {
    return rows.map((r): HardwareLine => {
        const model = shown(r.model_typed, r.hw_model);
        const serial = shown(r.serial_typed, r.serial);
        const fw = text(r.fw_version);
        const offered = text(r.fw_upgrade);
        return {
            name: r.name, host: r.host, location: text(r.location), application: text(r.application),
            model: model.value, modelSource: model.source, modelAgent: model.agent,
            serial: serial.value, serialSource: serial.source, serialAgent: serial.agent,
            os: text(r.os_summary),
            firmware: fw, firmwareOffered: fw !== null && offered !== null && offered !== fw ? offered : null,
            processor: text(r.cpu_model),
            polled: !r.enabled ? 'off' : r.snmp_enabled ? 'snmp' : 'ping',
            readAt: iso(r.identity_ts), changedAt: iso(r.changed_ts),
            changedField: r.changed_ts === null || r.changed_ts === undefined ? null : text(r.changed_field),
        };
    }).sort((a, b) => byName.compare(a.name, b.name));
}

/**
 * The filter box: what is typed, as ONE PHRASE, must be inside one of the
 * line's values - its name, address, grouping, model, serial, OS, firmware,
 * processor, or the agent's value a typed one hides - whatever the case.
 * Blank is every line. A phrase, not words: "floor 2" split into words
 * also finds every Floor 1 device with a 2 in its address, which the first
 * test of this caught.
 */
export function filterLines(lines: readonly HardwareLine[], q: string | null | undefined): HardwareLine[] {
    const needle = String(q ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (needle === '') return [...lines];
    return lines.filter((l) => [l.name, l.host, l.location, l.application, l.model, l.modelAgent, l.serial, l.serialAgent,
        l.os, l.firmware, l.processor].some((x) => x !== null && x.replace(/\s+/g, ' ').toLowerCase().includes(needle)));
}

export interface HardwareSummary {
    devices: number;
    withModel: number; modelTyped: number;
    withSerial: number; serialTyped: number;
    /** Neither a model nor a serial: the labels still to be read. */
    neither: number;
}

export function hardwareSummary(lines: readonly HardwareLine[]): HardwareSummary {
    const s: HardwareSummary = { devices: lines.length, withModel: 0, modelTyped: 0, withSerial: 0, serialTyped: 0, neither: 0 };
    for (const l of lines) {
        if (l.model !== null) { s.withModel++; if (l.modelSource === 'typed') s.modelTyped++; }
        if (l.serial !== null) { s.withSerial++; if (l.serialSource === 'typed') s.serialTyped++; }
        if (l.model === null && l.serial === null) s.neither++;
    }
    return s;
}

/** "41 devices: a model for 7, a serial for 3 (1 typed); 34 with neither." */
export function summaryWords(s: HardwareSummary): string {
    if (s.devices === 0) return 'no device';
    const typed = (n: number): string => (n > 0 ? ` (${n} typed)` : '');
    const head = `${s.devices} device${s.devices === 1 ? '' : 's'}: a model for ${s.withModel}${typed(s.modelTyped)}, `
        + `a serial for ${s.withSerial}${typed(s.serialTyped)}`;
    return s.neither > 0 ? `${head}; ${s.neither} with neither.` : `${head}.`;
}

export const HARDWARE_CSV_COLUMNS = [
    'device', 'address', 'location', 'application',
    'model', 'model_from', 'model_agent',
    'serial', 'serial_from', 'serial_agent',
    'os', 'boot_firmware', 'boot_firmware_offered', 'processor',
    'reached_by', 'identity_read', 'identity_changed', 'changed_field',
] as const;

/**
 * The CSV: the page's columns, and beside each value where it came from and
 * the agent's own where a typed one hides it; the processor, and when the
 * identity was read. Every cell through csvCell (export/csv.ts): a typed
 * value is somebody's text, and "=..." in it must not be a formula.
 */
export function hardwareCsv(lines: readonly HardwareLine[]): string {
    let out = csvRow([...HARDWARE_CSV_COLUMNS]);
    for (const l of lines) {
        out += csvRow([
            l.name, l.host, l.location ?? '', l.application ?? '',
            l.model ?? '', l.modelSource ?? '', l.modelAgent ?? '',
            l.serial ?? '', l.serialSource ?? '', l.serialAgent ?? '',
            l.os ?? '', l.firmware ?? '', l.firmwareOffered ?? '', l.processor ?? '',
            l.polled, l.readAt ?? '', l.changedAt ?? '',
            l.changedField === null ? '' : CHANGE_FIELD_WORDS[l.changedField] ?? l.changedField,
        ]);
    }
    return out;
}

/**
 * WHAT TYPING MAY STORE: one line of at most TYPED_MAX characters, or
 * nothing. Blank is "none" - it puts the agent's value back on the page.
 * Refused rather than cut or cleaned, like a device's notes: a serial
 * silently shortened is a wrong serial, and the person who typed it should
 * be the one to decide what it should have been.
 */
export function cleanTyped(raw: unknown, what: 'model' | 'serial'): { ok: true; value: string | null } | { ok: false; detail: string } {
    if (raw === null || raw === undefined) return { ok: true, value: null };
    if (typeof raw !== 'string') return { ok: false, detail: `${what} must be text` };
    if (/[\r\n]/.test(raw.replace(/[\r\n]+$/, ''))) return { ok: false, detail: `a ${what} is one line` };
    const s = raw.trim();
    if (s === '') return { ok: true, value: null };
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(s)) return { ok: false, detail: `a ${what} cannot hold a control character` };
    const n = [...s].length;
    if (n > TYPED_MAX) return { ok: false, detail: `a ${what} is at most ${TYPED_MAX} characters - this is ${n}` };
    return { ok: true, value: s };
}
