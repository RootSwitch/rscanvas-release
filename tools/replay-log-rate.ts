// What the log-rate alert (src/alerts/lograte.ts) WOULD HAVE DONE over a
// stretch of one sender's history, at a level you give it: every raise,
// escalation and clear, with the reading at each and the incident's peak.
// For choosing a level before setting one, and for the plan's done-when
// ("replayed over production's week ... each of the three scans raises, and
// each is one raise and one clear").
//
//   node tools/replay-log-rate.ts counts.csv --warn 500 [--crit 2000]
//        [--window 5] [--scan 30] [--flush 10] [--raise 2] [--clear 2]
//        [--phase 7] [--tz -360] [--quiet HH:MM-HH:MM]
//
// counts.csv is "epoch seconds of a bin's start,lines received in it", one
// bin a row, any order, empty bins left out - what this gives for a sender:
//
//   SELECT (extract(epoch FROM ts)::bigint / 10) * 10, count(*)
//     FROM messages WHERE source_ip = '<address>' AND ts >= ... GROUP BY 1
//
// The bin width is taken from the data (the commonest gap; --bin overrides).
// --tz is minutes east of UTC for the times printed. --quiet marks raises
// that begin inside a daily span, as a repeating maintenance window would
// hold them, and says whether each was over before the span ended.
//
// NOT A MODEL OF THE RULE: it runs the rule. The reading is the scan's own
// windowLines over counts that become visible when the ingest worker would
// have written them; the judgement is logRateConditions; raising, holding
// in the clear band and clearing are the alert machine's step(). What is
// modelled is only time: a scan every --scan seconds, counts written every
// --flush seconds, a bin's lines taken as written at the first write after
// the bin ends.

import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { logRateConditions, windowLines, logRateWindow, LOG_RATE_KIND } from '../src/alerts/lograte.ts';
import { step, type AlertRow, type MachineConfig } from '../src/alerts/machine.ts';
import { DEFAULT_RULES } from '../src/alerts/scan.ts';
import type { Condition, RulesConfig } from '../src/alerts/rules.ts';

export interface ReplayOptions {
    warn: number | null; crit: number | null;
    windowMin: number; scanS: number; flushS: number; binS: number;
    raiseScans: number; clearScans: number;
    /** Seconds past a multiple of scanS at which each scan runs. */
    phaseS: number;
}

export interface Incident {
    /** Epoch seconds. clearedAt is null while it is still open at the end. */
    raisedAt: number; clearedAt: number | null;
    raisedValue: number; peak: number; severity: string;
    escalatedAt: number | null;
}

export const REPLAY_DEFAULTS: ReplayOptions = {
    warn: null, crit: null, windowMin: 5, scanS: 30, flushS: 10, binS: 10, raiseScans: 2, clearScans: 2, phaseS: 7,
};

/** The reading a scan at second `s` would take, from bins visible by then. */
export function readingAt(bins: Map<number, number>, s: number, o: ReplayOptions): number {
    const w = logRateWindow(o.windowMin);
    const m0 = Math.floor(s / 60) * 60;
    let whole = 0, oldest = 0;
    for (let b = m0 - w * 60; b <= s; b += o.binS) {
        const n = bins.get(b);
        if (n === undefined) continue;
        // Written at the first flush at or after the bin's end.
        const visibleAt = Math.ceil((b + o.binS) / o.flushS) * o.flushS;
        if (visibleAt > s) continue;
        if (b < m0 - (w - 1) * 60) oldest += n; else whole += n;
    }
    return windowLines(whole, oldest, s - m0);
}

/** Run the rule and the machine over [fromS, toS], one scan every scanS. */
export function replay(bins: Map<number, number>, fromS: number, toS: number, o: ReplayOptions): Incident[] {
    const cfg: RulesConfig = {
        ...DEFAULT_RULES,
        overrides: [{ scope: 'host-kind', host: 'sender', kind: LOG_RATE_KIND, warn: o.warn, crit: o.crit, enabled: true }],
    };
    const mc: MachineConfig = { raiseScans: o.raiseScans, clearScans: o.clearScans, missingScans: 3 };
    const out: Incident[] = [];
    let row: AlertRow | null = null;
    let open: Incident | null = null;
    const first = Math.ceil((fromS - o.phaseS) / o.scanS) * o.scanS + o.phaseS;
    for (let s = first; s <= toS; s += o.scanS) {
        const value = readingAt(bins, s, o);
        const cond = logRateConditions(
            { devices: [{ name: 'sender', host: '192.0.2.1', status: 'up', logLines: value }] }, cfg, o.windowMin)[0] as Condition | undefined;
        if (cond === undefined) return out;   // no usable level: nothing is judged
        const act = step(row, cond, mc, new Date(s * 1000));
        if (act.action === 'none') continue;
        if (act.action === 'delete') { row = null; continue; }
        row = act.row;
        if (open !== null && value > open.peak) open.peak = value;
        if (act.event === 'raise') {
            open = { raisedAt: s, clearedAt: null, raisedValue: value, peak: value, severity: act.row.severity ?? '', escalatedAt: null };
            out.push(open);
        } else if (act.event === 'escalate' && open !== null) {
            open.escalatedAt = s; open.severity = 'crit';
        } else if (act.event === 'clear' && open !== null) {
            open.clearedAt = s; open = null; row = null;
        }
    }
    return out;
}

/** "epoch,count" rows to bins; the width is the commonest gap between them. */
export function parseCounts(text: string): { bins: Map<number, number>; binS: number; fromS: number; toS: number } {
    const bins = new Map<number, number>();
    for (const line of text.split(/\r?\n/)) {
        const m = /^\s*(\d+)\s*[,|\t ]\s*(\d+)\s*$/.exec(line);
        if (m === null) continue;
        const t = Number(m[1]), n = Number(m[2]);
        bins.set(t, (bins.get(t) ?? 0) + n);
    }
    const ts = [...bins.keys()].sort((a, b) => a - b);
    const gaps = new Map<number, number>();
    for (let i = 1; i < ts.length; i++) {
        const g = (ts[i] as number) - (ts[i - 1] as number);
        gaps.set(g, (gaps.get(g) ?? 0) + 1);
    }
    let binS = 10, best = 0;
    for (const [g, c] of gaps) if (c > best || (c === best && g < binS)) { best = c; binS = g; }
    return { bins, binS, fromS: ts[0] ?? 0, toS: (ts[ts.length - 1] ?? 0) + binS };
}

function main(): void {
    const args = process.argv.slice(2);
    const file = args[0];
    const opt = (name: string): string | undefined => {
        const i = args.indexOf(`--${name}`);
        return i >= 0 ? args[i + 1] : undefined;
    };
    const num = (name: string, d: number | null): number | null => {
        const v = opt(name);
        if (v === undefined) return d;
        const n = Number(v);
        if (!Number.isFinite(n)) { console.error(`--${name} must be a number`); process.exit(2); }
        return n;
    };
    if (file === undefined || file.startsWith('--') || (opt('warn') === undefined && opt('crit') === undefined)) {
        console.error('usage: node tools/replay-log-rate.ts counts.csv --warn N [--crit N] [--window 5] [--scan 30] [--flush 10]'
            + ' [--raise 2] [--clear 2] [--phase 7] [--bin S] [--tz MINUTES_EAST] [--quiet HH:MM-HH:MM]');
        process.exit(2);
    }
    const parsed = parseCounts(fs.readFileSync(file, 'utf8'));
    if (parsed.bins.size === 0) { console.error(`${file}: no "epoch,count" rows`); process.exit(2); }
    const o: ReplayOptions = {
        warn: num('warn', null), crit: num('crit', null),
        windowMin: num('window', REPLAY_DEFAULTS.windowMin) as number,
        scanS: num('scan', REPLAY_DEFAULTS.scanS) as number,
        flushS: num('flush', REPLAY_DEFAULTS.flushS) as number,
        binS: num('bin', parsed.binS) as number,
        raiseScans: num('raise', REPLAY_DEFAULTS.raiseScans) as number,
        clearScans: num('clear', REPLAY_DEFAULTS.clearScans) as number,
        phaseS: num('phase', REPLAY_DEFAULTS.phaseS) as number,
    };
    if (!(o.binS >= 1 && 60 % o.binS === 0)) { console.error(`bins of ${o.binS} s: the width must divide a minute`); process.exit(2); }
    const tz = num('tz', 0) as number;
    const quiet = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(opt('quiet') ?? '');
    const when = (s: number): string => new Date((s + tz * 60) * 1000).toISOString().slice(0, 19).replace('T', ' ');
    const dayMin = (s: number): number => Math.floor((((s + tz * 60) % 86400) + 86400) % 86400 / 60);
    const inQuiet = (s: number): boolean => {
        if (quiet === null) return false;
        const a = Number(quiet[1]) * 60 + Number(quiet[2]), b = Number(quiet[3]) * 60 + Number(quiet[4]);
        const m = dayMin(s);
        return a <= b ? m >= a && m < b : m >= a || m < b;
    };
    let total = 0;
    for (const n of parsed.bins.values()) total += n;
    const incidents = replay(parsed.bins, parsed.fromS, parsed.toS + (o.windowMin + 2) * 60, o);
    console.log(`${total.toLocaleString('en-US')} lines in ${parsed.bins.size.toLocaleString('en-US')} bins of ${o.binS} s, `
        + `${when(parsed.fromS)} to ${when(parsed.toS)} (UTC${tz === 0 ? '' : `${tz > 0 ? '+' : '-'}${Math.abs(tz) / 60}`})`);
    console.log(`level: warn ${o.warn ?? '-'} / crit ${o.crit ?? '-'} lines in ${o.windowMin} min; a scan every ${o.scanS} s, `
        + `raise after ${o.raiseScans}, clear after ${o.clearScans}`);
    for (const i of incidents) {
        const held = inQuiet(i.raisedAt);
        const over = i.clearedAt !== null && inQuiet(i.clearedAt);
        console.log(`  ${i.severity.padEnd(4)} raised ${when(i.raisedAt)} at ${String(i.raisedValue).padStart(6)}`
            + `, peak ${String(i.peak).padStart(6)}`
            + (i.escalatedAt !== null ? `, crit from ${when(i.escalatedAt).slice(11)}` : '')
            + (i.clearedAt !== null
                ? `, cleared ${when(i.clearedAt).slice(11)} (${Math.round((i.clearedAt - i.raisedAt) / 60)} min)`
                : ', still open at the end')
            + (held ? (over ? '  [inside the quiet span, start to end]' : '  [began inside the quiet span, and outlasted it]') : ''));
    }
    const cleared = incidents.filter((i) => i.clearedAt !== null).length;
    const heldN = incidents.filter((i) => inQuiet(i.raisedAt)).length;
    console.log(`${incidents.length} raise(s), ${cleared} clear(s)`
        + (quiet !== null ? `; ${heldN} began inside ${opt('quiet')}, ${incidents.length - heldN} outside it` : ''));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
