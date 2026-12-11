// What a tracked port WAS when its speed, its description or its name
// changes (sql/slice77.sql; PATH-TO-BETA2.md item 4).
//
// The poll compares what a device reports for each interface with the row
// it holds, and writes the row only when something differs. This is what it
// concludes from that difference before the old value is gone. Pure, so
// tools/test-portchange.ts holds it; the poll collects the verdicts and the
// collector writes them, one statement a device, only on a poll where
// something moved.
//
// WHEN NOTHING IS CONCLUDED
//   - A port that is not tracked keeps no record, like its link changes.
//   - A row this poll created, or moved to another index (a re-enumeration:
//     src/collector/rekey.ts): what it holds is another reading's, or
//     none. A renumbering is not a rename.
//   - A first value. A port never seen up has no speed to have fallen from.
//
// THE SPEED IS JUDGED WHILE THE LINK IS UP, AGAINST THE LAST SPEED IT WAS UP
// AT. A port that is down reports 0 on some agents, its last speed on
// others, its maximum on a third; none of them is a speed it ran at. So a
// reading taken while down concludes nothing, and a port that comes back
// is compared with what it advertised the last time it was up
// (entities.speed_up_bps, kept by the write that stores the new state) -
// which is how a 10G link that returns from an outage at 1G is seen at
// all. A row written before that column existed falls back on its stored
// speed, if the last poll had it up.
//
// "WAS" is the speed a port fell from, kept while it runs slower: the
// highest of them if it falls twice, cleared once it is back at that speed
// or better - whether or not this poll saw the step that brought it back.
// The optional alert reads it (src/alerts/speeddrop.ts); the record is
// written either way.
//
// The strings are the device's own. They are kept as one line, cut at 200
// characters, and shown as text.

export const OPER_UP = 1;
export const PORT_TEXT_MAX = 200;

export type PortField = 'speed' | 'description' | 'name';

/** The row as the last poll left it. */
export interface PortBefore {
    name: string | null; alias: string | null;
    speed_bps: number | null; oper_status: number | null;
    speed_up_bps: number | null; speed_was_bps: number | null;
}

/** What this poll read. */
export interface PortNow { name: string | null; alias: string | null; speedBps: number | null; operStatus: number | null }

export interface PortChange { field: PortField; old: string; new: string }

export interface PortVerdict {
    /** What to record; empty on a quiet poll. */
    events: PortChange[];
    /** The speed the port fell from: a number to store, null to clear it,
     *  absent to leave what the row holds. */
    was?: number | null;
    /** `was` is set because the port fell on THIS poll - its time is now. */
    dropped: boolean;
}

/** A device's string as stored: one line, trimmed, at most 200 characters. */
export function portText(v: unknown): string {
    // eslint-disable-next-line no-control-regex
    return String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, PORT_TEXT_MAX);
}

const positive = (v: number | null | undefined): number | null =>
    (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** The speed the port advertised the last time it was up, or null. */
export function lastUpSpeed(b: PortBefore): number | null {
    return positive(b.speed_up_bps) ?? (b.oper_status === OPER_UP ? positive(b.speed_bps) : null);
}

export function judgePortChange(before: PortBefore, now: PortNow, o: { tracked: boolean; fresh: boolean }): PortVerdict {
    const events: PortChange[] = [];
    if (!o.tracked || o.fresh) return { events, dropped: false };

    const oldName = portText(before.name), newName = portText(now.name);
    if (oldName !== '' && newName !== '' && oldName !== newName) events.push({ field: 'name', old: oldName, new: newName });

    // A description may be empty either side: a label taken off is a change.
    const oldAlias = portText(before.alias), newAlias = portText(now.alias);
    if (oldAlias !== newAlias) events.push({ field: 'description', old: oldAlias, new: newAlias });

    let was: number | null | undefined;
    let dropped = false;
    const speed = positive(now.speedBps);
    if (now.operStatus === OPER_UP && speed !== null) {
        const ref = lastUpSpeed(before);
        const held = positive(before.speed_was_bps);
        if (ref !== null && speed !== ref) {
            events.push({ field: 'speed', old: String(Math.round(ref)), new: String(Math.round(speed)) });
            if (speed < ref) { was = Math.max(held ?? 0, ref); dropped = true; }
        }
        // Back at the speed it fell from, or better: over, however it got
        // there. A fall on this same poll cannot also be a return.
        if (!dropped && held !== null && speed >= held) was = null;
    }
    return was === undefined ? { events, dropped } : { events, was, dropped };
}

/** "10 Gb/s", "2.5 Gb/s", "100 Mb/s" - a link's speed as a person says it. */
export function speedWords(bps: number): string {
    const trim = (v: number): string => String(Math.round(v * 100) / 100);
    if (!(bps > 0)) return 'no speed';
    if (bps >= 1e9) return `${trim(bps / 1e9)} Gb/s`;
    if (bps >= 1e6) return `${trim(bps / 1e6)} Mb/s`;
    if (bps >= 1e3) return `${trim(bps / 1e3)} kb/s`;
    return `${Math.round(bps)} b/s`;
}

/** The collector's log line for one change. */
export function portChangeLine(e: PortChange): string {
    if (e.field === 'speed') {
        const o = Number(e.old), n = Number(e.new);
        return `speed ${n < o ? 'dropped' : 'rose'}: ${speedWords(o)} -> ${speedWords(n)} (as advertised, with the link up)`;
    }
    const q = (s: string): string => (s === '' ? '(none)' : JSON.stringify(s));
    return `${e.field === 'name' ? 'renamed' : 'description changed'}: ${q(e.old)} -> ${q(e.new)}`;
}
