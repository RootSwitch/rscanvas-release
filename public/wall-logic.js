// The wall's PURE half: pref parsing, the auto-column arithmetic, the
// drawn-board fit, the age formatter. No DOM, no fetch, no module state -
// wall.js owns those; this module owns the decisions, and
// tools/test-wall-logic.ts asserts them offline.
//
// Extracted 2026-09-01 under parse.js's own rule ("anything pure that wants
// a test has to come out; that is the whole rule"), after the cost of NOT
// having done so was paid twice in one week: fitAxis shipped an
// operator-reported defect (the percentile trim) and was rewritten with
// still zero tests, and the then-autoCols height formula ignored half the
// dials that change real tile height. That formula is gone: chooseCols
// below fits against the wall's real arithmetic (same-day layout
// investigation, operator-reported jumpiness). The functions are imported
// by wall.js, so a test exercises the shipped code - the dom.js argument:
// a copy cannot rot in the same direction as the original.

export function clampNum(raw, lo, hi, def) {
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return def;
    return Math.min(hi, Math.max(lo, n));
}

/** The display-side pref vocabulary: URL-as-state (slice 31). Parsers only -
 *  reading the query string and writing it back is wall.js's business. */
export const PREF_SPEC = {
    cols: { def: '', parse: (v) => v },              // '' = the board's own choice
    hide: { def: '', parse: (v) => v },              // csv of field keys hidden HERE
    show: { def: '', parse: (v) => v },              // csv of allowed keys shown HERE beyond the board's defaults
    gap: { def: 8, parse: (v) => clampNum(v, 0, 40, 8) },
    pad: { def: 6, parse: (v) => clampNum(v, 2, 24, 6) },
    minh: { def: 0, parse: (v) => clampNum(v, 0, 400, 0) },
    // 'auto' (2026-10-31, IDEAS-2026-10-31-WALL item 1) fits the text to
    // the screen - chooseLayout below; a number is a size set by hand. The
    // ceiling rose with it from 220% to 300%, auto's own.
    scale: { def: 'auto', parse: (v) => (v === 'auto' ? 'auto' : clampNum(v, 60, 300, 100)) },
    // 'center' - names and values together, the block centred - is the
    // default since 2026-10-31 (item 2): spread across a wide tile, a name
    // and its value sat 200px apart. 'split' keeps the old layout.
    align: { def: 'center', parse: (v) => (v === 'split' ? 'split' : 'center') },
    // A thin bar under a percentage (item 7): off unless asked for.
    bars: { def: 'off', parse: (v) => (v === 'on' ? 'on' : 'off') },
    icon: { def: 40, parse: (v) => clampNum(v, 16, 96, 40) },
    // Where the device icon sits. 'side' is slice 32's original mockup - a
    // column beside the readings, one centred title line. 'top' stacks it
    // above the name and pays in HEIGHT instead of width, which is the
    // right trade exactly when the readings need every pixel of width: the
    // operator's all-values board, where the icon and two reading columns
    // were fighting over a 280px tile.
    iconpos: { def: 'side', parse: (v) => (v === 'top' ? 'top' : 'side') },
    // 'auto' picks from the board's own value count (pickFcols below); an
    // explicit 1..3 pins it. Auto is the DEFAULT because the operator's
    // all-values board made the case: sixteen readings in one column is a
    // ribbon, and expecting every wall's owner to discover the dial that
    // fixes it is the dial failing at its job.
    fcols: { def: 'auto', parse: (v) => (v === 'auto' ? 'auto' : clampNum(v, 1, 3, 1)) },
    blanks: { def: 'auto', parse: (v) => (v === 'show' ? 'show' : 'auto') },
    only: { def: 'all', parse: (v) => (v === 'problems' ? 'problems' : 'all') },
    // Burn-in guards (2026-09-27), under the Canvas Suite kiosk's own names
    // so a wall URL carries across: themes/themeInterval/themeOrder rotate
    // the palette (themeRoster and shuffled below), shift/shiftInterval move
    // the whole wall a few pixels (nextShift below). Two defaults differ
    // from the kiosk: themeInterval is 5 minutes rather than 15, the
    // operator's own setting on every wall they run, and the shift is
    // capped at 50 px because here it is paid for in margin (a band that
    // wide is kept clear on every side so nothing is ever clipped).
    themes: { def: '', parse: (v) => String(v).trim() },
    themeInterval: { def: 300, parse: (v) => clampNum(v, 30, 86400, 300) },
    themeOrder: { def: 'list', parse: (v) => (String(v).toLowerCase() === 'shuffle' ? 'shuffle' : 'list') },
    shift: { def: 0, parse: (v) => Math.round(clampNum(v, 0, 50, 0)) },
    shiftInterval: { def: 300, parse: (v) => clampNum(v, 30, 3600, 300) },
};

/**
 * The themes a ?themes= value rotates through, in order: 'all', or a csv
 * whose items are each a theme key ('ink') or a GROUP name ('night').
 *
 * The kiosk's rule, including why items are matched one at a time: matching
 * a group only when the WHOLE value was one meant `night,ink` silently
 * rotated nothing. Case is ignored, an unknown name drops out rather than
 * emptying the rotation, and a theme named twice (directly and by its group)
 * comes round once.
 */
export function themeRoster(spec, themes) {
    const keys = Object.keys(themes ?? {});
    const s = String(spec ?? '').trim();
    if (s === '') return [];
    if (s.toLowerCase() === 'all') return keys;
    const out = [];
    for (const item of s.split(',')) {
        const want = item.trim().toLowerCase();
        if (want === '') continue;
        for (const k of keys) {
            const group = String(themes[k].group ?? '').toLowerCase();
            if ((k.toLowerCase() === want || group === want) && !out.includes(k)) out.push(k);
        }
    }
    return out;
}

/**
 * A shuffled copy (Fisher-Yates), for ?themeOrder=shuffle. The themes are
 * authored in groups, so a listed rotation spends its first hour in the
 * pale Paper palettes before a dark one appears; shuffled, the groups mix
 * from the first change. `notFirst` is the theme on screen when the ring
 * wraps and is reshuffled: it must not come round again straight away,
 * which would read as a rotation that stalled.
 */
export function shuffled(list, rand = Math.random, notFirst = undefined) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.min(i, Math.floor(rand() * (i + 1)));
        [out[i], out[j]] = [out[j], out[i]];
    }
    if (out.length > 1 && out[0] === notFirst) {
        const k = 1 + Math.min(out.length - 2, Math.floor(rand() * (out.length - 1)));
        [out[0], out[k]] = [out[k], out[0]];
    }
    return out;
}

/**
 * Where the wall moves next, for ?shift=: each axis a whole number of pixels
 * drawn uniformly from [-n, n], never the spot it is leaving.
 *
 * Random rather than the kiosk's nine-point ring, deliberately. Burn-in
 * follows the EDGES that never move - tile outlines, the header's rule - and
 * a ring of radius n parks every edge on three lines per axis, a third of the
 * time each. Uniform draws spread the same edge across 2n+1 lines, so no line
 * of pixels holds it for more than its share. The move is a jump and never a
 * slide: a tween would cost a small kiosk box real CPU for something meant to
 * go unnoticed.
 */
export function nextShift(n, prev = { x: 0, y: 0 }, rand = Math.random) {
    const r = Math.floor(Number(n));
    if (!(r > 0)) return { x: 0, y: 0 };
    const draw = () => Math.min(r, Math.floor(rand() * (2 * r + 1)) - r);
    for (let i = 0; i < 8; i++) {
        const p = { x: draw(), y: draw() };
        if (p.x !== prev.x || p.y !== prev.y) return p;
    }
    // A generator stuck on one value still moves the wall: one pixel along
    // x, inward, so the result stays in range.
    return { x: prev.x > -r ? prev.x - 1 : prev.x + 1, y: prev.y };
}

export function fmtAge(ms) {
    const s = Math.round(ms / 1000);
    if (s < 90) return `${s}s`;
    if (s < 5400) return `${Math.round(s / 60)}m`;
    return `${Math.round(s / 3600)}h`;
}

/**
 * A rate on a wall tile, in WHOLE numbers (2026-10-31, the operator: traffic
 * "jumps around in length as decimal points come and go"). "7 Mb/s",
 * "158 kb/s", "340 Mb/s"; only Gb/s under ten keeps a decimal, so a tile
 * never reads "1 Gb/s" for 1.4. At most eight characters - "999 Mb/s" -
 * which the wall reserves whatever the reading, so a rate crossing 10 or
 * 100 changes its digits and nothing else on the screen.
 */
export function fmtWallBps(bps) {
    const n = Number(bps);
    if (bps === null || bps === undefined || !Number.isFinite(n) || n < 0) return '';
    if (n >= 9.95e9) return `${Math.round(n / 1e9)} Gb/s`;
    if (n >= 999.5e6) return `${(n / 1e9).toFixed(1)} Gb/s`;
    if (n >= 999.5e3) return `${Math.round(n / 1e6)} Mb/s`;
    if (n >= 999.5) return `${Math.round(n / 1e3)} kb/s`;
    return `${Math.round(n)} b/s`;
}

/** The same, for a value already in Mb/s (the bandwidth test). */
export const fmtWallMbps = (mbps) => (mbps === null || mbps === undefined ? '' : fmtWallBps(Number(mbps) * 1e6));

/** The longest text value a tile shows, in characters (2026-10-31): a
 *  hardware string ran to 45 and made one tile the width of the screen. A
 *  longer value is cut with an ellipsis, whole on hover. */
export const TEXT_CAP = 20;

/**
 * A processor's or device's model, without the parts that only make it
 * long: "Intel(R) Xeon(R) E-2288G CPU @ 3.70GHz" is "Intel Xeon E-2288G",
 * "AMD Ryzen 9 7950X 16-Core Processor" is "AMD Ryzen 9 7950X", and
 * "AMD Ryzen 5 3500U with Radeon Vega Mobile Gfx" is "AMD Ryzen 5 3500U".
 * "CPU" and "Processor" go only from the END, so "QEMU Virtual CPU version
 * 2.5+" keeps its words; a switch's model passes through untouched.
 */
export function shortHardware(raw) {
    return String(raw ?? '')
        .replace(/\((R|TM)\)/gi, '')
        .replace(/\s*@\s*[\d.]+\s*[GM]Hz.*$/i, '')
        .replace(/\s+with\s+Radeon\b.*$/i, '')
        .replace(/\s+(CPU|Processor)\s*$/i, '')
        .replace(/\s+\d+-Core\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

/** How long a state has lasted, as a down tile says it: "40s", "12m",
 *  "5h", "10d". fmtAge's hours run on forever, which a down printer's
 *  "240h" showed is the wrong unit past a couple of days. */
export function fmtSince(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 90) return `${s}s`;
    if (s < 5400) return `${Math.round(s / 60)}m`;
    if (s < 172800) return `${Math.round(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
}

/**
 * THE WORST ALERT, IN A WORD (2026-10-31, IDEAS-2026-10-31-WALL item 5).
 * A tile said "1 alert"; a wall is read from across a room, where nothing
 * is clicked, so the line names what is wrong. One word or two per alert
 * kind - never a name, a port or a log line, which the payload does not
 * carry either - plus the reading when the board allows the value it
 * belongs to (the server sends it only then).
 */
export const ALERT_WORDS = {
    'device-down': 'down', reboot: 'restarted', 'device-change': 'changed', 'ping-loss': 'ping loss',
    'log-rate': 'log rate',
    cpu: 'CPU', mem: 'memory', disk: 'disk', temp: 'temp', 'temp-change': 'temp rising', fan: 'fan',
    'fan-stopped': 'fan stopped', 'no-reading': 'no reading', power: 'power', util: 'load', battery: 'battery', runtime: 'runtime',
    meter: 'voltage', state: 'power state', 'if-down': 'link down', 'if-flap': 'link flapping', 'if-speed': 'slow link', 'if-util': 'traffic',
    'if-errors': 'errors', 'if-discards': 'discards', 'svc-down': 'check down', 'svc-content': 'check content',
    'svc-ms': 'slow check', 'svc-cert': 'certificate', 'path-down': 'no responder', 'path-loss': 'voice loss',
    'path-jitter': 'jitter', 'path-mos': 'MOS', 'path-tput': 'bandwidth', event: 'log', watchdog: 'watchdog',
};

/** An alert's reading in the unit it carries, as short as a tile wants it. */
export function fmtAlertValue(value, unit) {
    const v = Number(value);
    if (value === null || value === undefined || !Number.isFinite(v)) return '';
    const u = String(unit ?? '');
    if (u === '%') return `${Math.round(v)}%`;
    if (u === 'C' || u === 'degc') return `${Math.round(v)}C`;
    if (u === 'pps') return `${Math.round(v * 10) / 10}/s`;
    if (u === 'ms') return `${Math.round(v)} ms`;
    if (u === 'days') return `${Math.floor(v)}d`;
    if (u === 'Mb/s') return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} Mb/s`;
    const n = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
    return u === '' ? String(n) : `${n} ${u}`;
}

/**
 * The line under a tile's readings when it has alerts, or null: the worst
 * alert's word, its reading, and how many more - "CPU 97%", "link down +1".
 * A down device's own down alert is not repeated: its status line already
 * says it (statusLine), so only the rest are counted, and a down device
 * with nothing else open gets no alert line at all. A payload without the
 * worst alert (an older server) falls back to the count.
 */
export function alertLine(shape) {
    const n = Number(shape.alerts) || 0;
    if (n <= 0) return null;
    const w = shape.worst;
    const notUp = (shape.status ?? null) !== 'up';
    if (!w || typeof w.kind !== 'string') return { text: `${n} alert${n === 1 ? '' : 's'}`, sev: 'warn' };
    if (notUp && w.kind === 'device-down') {
        return n > 1 ? { text: `+${n - 1} more`, sev: 'warn' } : null;
    }
    const word = Object.hasOwn(ALERT_WORDS, w.kind) ? ALERT_WORDS[w.kind] : 'alert';
    const value = fmtAlertValue(w.value, w.unit);
    const text = `${word}${value === '' ? '' : ` ${value}`}${n > 1 ? ` +${n - 1}` : ''}`;
    return { text, sev: w.sev === 'crit' ? 'crit' : 'warn' };
}

/**
 * THE LADDER: what a tile wears for a device's state, one answer for every
 * renderer (2026-11-28, an outside review).
 *
 * It was written out twice in wall.js - the grid's tiles and a drawn
 * board's - and the two had drifted: the grid knew `pending` (a device added
 * and not yet answered: no verdict, so the unknown rendering) and the drawn
 * board did not, so on a drawn board such a device fell through to the last
 * rung and was painted green, for up to a day. And the filter beside them,
 * which asks "is this device definitely fine", answered yes for it and hid
 * it under ?only=problems. Both were what the comments above each said must
 * not happen. Here the ladder is one function, the filter is its `up` rung
 * and nothing else, and tools/test-wall-logic.ts holds every state to both.
 *
 * In order: no status, or `pending`, is unknown; down is off when the device
 * is marked as one that is switched off on purpose, else down; anything
 * else with an open alert is warn; and what is left is up.
 */
export function tileState(shape) {
    const status = shape.status ?? null;
    if (status === null || status === 'pending') return 'unknown';
    if (status === 'down') return shape.transient ? 'off' : 'down';
    if (Number(shape.alerts) > 0) return 'warn';
    return 'up';
}

/**
 * The `only=problems` filter's ONE question, and deliberately the narrow
 * one: is this device DEFINITELY fine? The `up` rung of the ladder above,
 * with neither modifier on it. Everything the ladder is unsure or unhappy
 * about therefore survives the filter - unknown, down, off, warn - and so
 * do stale and maintenance, which are modifiers rather than states: hiding
 * errs toward showing, the only safe direction on a screen nobody watches.
 */
export function plainlyUp(shape) {
    return tileState(shape) === 'up' && !shape.stale && !shape.maintenance;
}

/**
 * What a tile that is not up says instead of its readings (item 4), or null
 * for an up device. Slice 37 ruled that a not-up device's blanks were the
 * message - a dead device must not look like one with nothing to say - and
 * the ruling stands; its FORM changed, because a column of empty labels for
 * fields the device never had (a ping-only printer listing CPU, mem, GPU)
 * made the dead device the largest tile on the wall. One line says it.
 */
export function statusLine(shape, now = Date.now()) {
    const status = shape.status ?? null;
    if (status === 'up') return null;
    if (status === 'pending') return 'pending first contact';
    if (status !== 'down') return 'no reading';
    const word = shape.transient ? 'off' : 'down';
    const since = shape.since ? Date.parse(shape.since) : NaN;
    return Number.isFinite(since) ? `${word} ${fmtSince(now - since)}` : word;
}

/**
 * The text field keys one tile will actually render, in declared order.
 * ONE source of truth: gridTile draws exactly this list, and the layout
 * arithmetic below counts it - the two can no longer disagree about what a
 * tile contains, which is how the old column chooser planned for tiles the
 * wall never drew.
 *
 * 'stencil' is excluded ALWAYS: it renders as the icon beside the readings,
 * never as a text row, and counting it gave every icon board a phantom row
 * - one full line of height per tile that nothing ever occupied (the
 * 2026-09-01 layout investigation's first finding: on the operator's own
 * board it alone moved the auto choice from 9 columns to 12).
 *
 * blanks: 'show' keeps every declared slot; 'auto' collapses absent values
 * on UP devices only - a not-up device keeps its blanks because the blanks
 * ARE the message (slice 37, both halves of that argument recorded at the
 * render site).
 */
export function visibleFields(shape, declared, blanks) {
    // A device that is not up shows its status line instead (statusLine):
    // no field slots at all, since 2026-10-31.
    if ((shape.status ?? null) !== 'up') return [];
    return declared.filter((k) => {
        if (k === 'stencil') return false;
        if (blanks === 'show') return true;
        const v = shape.fields ? shape.fields[k] : undefined;
        return v !== undefined && v !== null;
    });
}

/**
 * What one tile renders, in the two kinds of line the height model needs
 * apart: `f`, its readings, which fold into the reading columns; and `w`,
 * the WIDE lines - the status line of a tile that is not up and the alert
 * line - which span the tile whatever the columns. Counting the alert line
 * as a reading (as until 2026-10-31) undercounted it on a two-column tile.
 */
export function tileLineCount(shape, declared, blanks) {
    const shown = visibleFields(shape, declared, blanks);
    const text = shown.filter((k) => TEXT_FIELDS.has(k)).length;
    return {
        f: shown.length - text,
        w: text + (statusLine(shape) === null ? 0 : 1) + (alertLine(shape) === null ? 0 : 1),
    };
}

/**
 * The fields whose values are WORDS, not readings (2026-10-31): a model, a
 * port's name, a disk's name, an address. Each takes a line of its own
 * under the readings - "hw  Intel Xeon E-2288G" - cut at TEXT_CAP, so the
 * readings' value column stays as narrow as a number. Sharing that column,
 * one processor name pushed every "32C" a hardware name's width from "temp".
 */
export const TEXT_FIELDS = new Set(['address', 'hardware', 'topif', 'fsname']);

// The glance tile's vertical anatomy, mirroring wall.css: the label is 16px
// at line-height 1.25, a field line is 12.5px at 1.35, both multiplied by
// --gw-scale; the tile carries --gw-pad top and bottom plus a hair of
// border. Constants of the STYLESHEET, not of this module - a change there
// changes these, and test-wall-logic pins the pairing.
const LABEL_H = 20;      // 16 * 1.25
const LINE_H = 16.9;     // 12.5 * 1.35
const TILE_SLACK = 4;    // borders and rounding
const HEADER_H = 36;     // section head incl. its margins
const SECTION_MARGIN = 14;
const CANVAS_PAD = 24;   // 12px each side
// The width guards are PER READING COLUMN, not per tile. 150..340 was tuned
// for single-column tiles; holding it while fcols multiplied the columns
// sliced a two-column tile into 75px strips and every value ellipsized -
// the operator's second screenshot (2026-09-01, the all-values board). Each
// extra reading column brings most of a first column's width with it:
// slightly less at the floor (the label row amortizes) and at the ceiling
// (two wide columns of readings is already generous before banner-hood).
const MIN_TILE_W = 150;        // narrower is unreadable
const MAX_TILE_W = 340;        // wider is a banner, not a tile
const EXTRA_FCOL_MIN_W = 130;
const EXTRA_FCOL_MAX_W = 170;

/**
 * The reading-column count for a board that asked for 'auto': one column
 * until the stack gets ribbon-shaped, two through the operator's sixteen-
 * value board (eight rows), three beyond. Decided from the DECLARED text
 * fields, not per tile - every tile on a wall lays out the same way, and
 * a count that flapped with blanks:auto would re-shape the wall each time
 * a reading arrived.
 */
export function pickFcols(textFieldCount) {
    if (textFieldCount <= 8) return 1;
    if (textFieldCount <= 16) return 2;
    return 3;
}

/**
 * One tile's height. `lines` is tileLineCount's { f, w }, or a bare number
 * of readings (the older callers' and the tests' shorthand).
 *
 * EVERYTHING SCALES WITH THE TEXT since 2026-10-31: the padding and the
 * icon are drawn as calc(... * var(--gw-scale)) in wall.css, so the height
 * model multiplies them here too. At 100% nothing changed.
 */
function tileHeight(lines, dials) {
    const f = typeof lines === 'number' ? lines : (lines?.f ?? 0);
    const w = typeof lines === 'number' ? 0 : (lines?.w ?? 0);
    const rows = Math.ceil(Math.max(0, f) / Math.max(1, dials.fcols)) + Math.max(0, w);
    // iconH is the top-positioned icon's spend (0 when the icon sits beside
    // the readings, where it costs width the guards already price in). It
    // is charged to every tile: an icon-less tile on an icon-top wall reads
    // slightly taller than it is, which only ever errs toward fitting.
    // iconSide is the icon BESIDE the readings, which spans the body's rows:
    // the body is as tall as the taller of its lines and its icon. Left out
    // until 2026-10-31, a two-reading tile came out 7px under its real
    // height at 115%, and a board of nine sections scrolled by 16px at a
    // size the arithmetic said fitted.
    const body = Math.max(rows * LINE_H * dials.scale, (dials.iconSide ?? 0) * dials.scale);
    const h = LABEL_H * dials.scale + body
        + 2 * dials.pad * dials.scale + TILE_SLACK + (dials.iconH ?? 0) * dials.scale;
    return Math.max(dials.minh, h);
}

/** A section head's height at a text scale: its words grow, its margins
 *  do not. */
const headerH = (scale) => HEADER_H + 17 * (scale - 1);

/** The narrowest and widest readable tile at a dial set - limits on the
 *  TEXT measure, so they grow with the text (2026-10-31): a tile whose text
 *  is twice the size may be twice as wide before it reads as a banner. */
function tileWidths(dials) {
    const extra = Math.max(1, dials.fcols) - 1;
    // textW: the width this board's own text needs at 100% - its widest
    // reading line, its longest name, the icon beside them - measured by
    // the wall (2026-10-31). The fixed floor assumed three-letter labels and
    // no icon, and at 240% "traffic 122 Mb/s" beside an icon was cut to
    // "122 ..." in a tile the floor called readable.
    const floor = Math.max(MIN_TILE_W + extra * EXTRA_FCOL_MIN_W, dials.textW ?? 0);
    return {
        minW: floor * dials.scale,
        maxW: Math.max(MAX_TILE_W + extra * EXTRA_FCOL_MAX_W, floor) * dials.scale,
    };
}

/**
 * The height the wall really needs at a column count. Exported so the test
 * can hold chooseCols to its own arithmetic: "the chosen count fits" is an
 * assertable sentence, not a hope.
 *
 * Sections pack SEPARATELY - a ragged last row is a real row - and a grid
 * row is as tall as its tallest tile, which is what lets one full-height
 * down-tile coexist with a row of collapsed up-tiles without the whole
 * wall being planned around the worst case. This is the arithmetic the
 * old chooser lacked on both counts: it assumed tiles pack perfectly
 * across section boundaries and that every tile is the declared maximum,
 * so its "fewest columns with no scroll" answer scrolled at its own
 * numbers on the operator's board (36 tiles, 6 sections: 1458px claimed
 * fit into 1015).
 */
export function wallHeightNeeded(sectionLines, cols, dials) {
    let h = CANVAS_PAD;
    const multi = sectionLines.length > 1;
    for (const tiles of sectionLines) {
        if (multi) h += headerH(dials.scale) + SECTION_MARGIN;
        for (let i = 0; i < tiles.length; i += cols) {
            const row = tiles.slice(i, i + cols);
            h += Math.max(...row.map((l) => tileHeight(l, dials)));
            if (i + cols < tiles.length) h += dials.gap;
        }
    }
    return h;
}

/**
 * Choose the glance grid's column count: the fewest readable columns whose
 * REAL height fits the canvas, judged by wallHeightNeeded above with every
 * dial (scale, pad, gap, minh, fcols) fed through - the 2026-09-01 review's
 * client finding 7, closed rather than recorded.
 *
 * sectionLines: per section, the per-tile text line counts IN RENDER ORDER
 * (from tileLineCount, so blanks:auto and the alert line are already in).
 * A flat board is one section; only a multi-section board pays for heads.
 *
 * HYSTERESIS, because a wall is glanced at: prevCols is the count currently
 * on screen, and when the fresh ideal differs by only one column the screen
 * keeps what it has - a value arriving on one tile must not reorganize
 * thirty-five others. A two-column difference means the shape genuinely
 * changed, and the wall follows it. prevCols 0 means nothing is on screen
 * yet and the ideal is applied directly.
 */
export function chooseCols(sectionLines, dials, prevCols = 0) {
    const n = sectionLines.reduce((s, t) => s + t.length, 0);
    if (n === 0) return 1;
    const W = Math.max(1, dials.width - CANVAS_PAD);
    const H = Math.max(1, dials.height);
    const { minW, maxW } = tileWidths(dials);
    // c tiles and the c - 1 gaps between them share W (the gaps were left
    // out until 2026-10-31: nine columns at the floor overshot 1080p by
    // 64px, and values the floor had measured were cut by a few pixels).
    const gap = Math.max(0, dials.gap ?? 0);
    const maxCols = Math.max(1, Math.min(Math.floor((W + gap) / (minW + gap)), n));
    const minCols = Math.max(1, Math.min(Math.ceil((W + gap) / (maxW + gap)), maxCols));
    let ideal = maxCols;   // nothing fits: widest readable grid, least scroll
    for (let c = minCols; c <= maxCols; c++) {
        if (wallHeightNeeded(sectionLines, c, dials) <= H) { ideal = c; break; }
    }
    if (prevCols >= minCols && prevCols <= maxCols && Math.abs(prevCols - ideal) <= 1) {
        return prevCols;
    }
    return ideal;
}

/** The fewest readable columns that fit at these dials, or 0 if none does. */
function fittingCols(sectionLines, dials) {
    const n = sectionLines.reduce((s, t) => s + t.length, 0);
    if (n === 0) return 1;
    const W = Math.max(1, dials.width - CANVAS_PAD);
    const { minW, maxW } = tileWidths(dials);
    // c tiles and the c - 1 gaps between them share W (the gaps were left
    // out until 2026-10-31: nine columns at the floor overshot 1080p by
    // 64px, and values the floor had measured were cut by a few pixels).
    const gap = Math.max(0, dials.gap ?? 0);
    const maxCols = Math.max(1, Math.min(Math.floor((W + gap) / (minW + gap)), n));
    const minCols = Math.max(1, Math.min(Math.ceil((W + gap) / (maxW + gap)), maxCols));
    for (let c = minCols; c <= maxCols; c++) {
        if (wallHeightNeeded(sectionLines, c, dials) <= Math.max(1, dials.height)) return c;
    }
    return 0;
}

export const AUTO_SCALE_MAX = 3;      // past 300% a board of three devices reads as a poster
const SCALE_STEP = 0.05;
const SCALE_HOLD = 0.15;              // the size a new reading may NOT move the wall by

/**
 * TEXT SIZE AND COLUMNS TOGETHER (2026-10-31, IDEAS-2026-10-31-WALL item 1).
 *
 * The wall never grew with its screen: text at 12.5px times a hand-set
 * slider, and tiles capped at 340px wide, so a 1920px screen got six or
 * more columns whatever the board held. Eleven servers at 2560x1440 used
 * 27% of the height in 12.5px type. With dials.scale 'auto' this asks the
 * column chooser's question the other way round: the LARGEST scale, from
 * AUTO_SCALE_MAX down to 1 in 5% steps, at which some readable column
 * count fits - or, with columns pinned (dials.pinCols), at which that
 * count fits with tiles still wide enough for their text. Nothing fits at
 * 100%: 100% and the column chooser's own fallback, scrolling.
 *
 * HYSTERESIS on the size as chooseCols has on the columns: the size on
 * screen (prev.scale) is kept while it still fits and the ideal has grown
 * by no more than SCALE_HOLD, so a reading arriving on one tile does not
 * resize the wall; a size that no longer fits is never kept.
 *
 * A number for dials.scale is a size set by hand: the old path, unchanged.
 */
export function chooseLayout(sectionLines, dials, prev = { cols: 0, scale: 0 }) {
    const pin = Math.max(0, Math.floor(dials.pinCols ?? 0));
    const at = (scale) => ({ ...dials, scale });
    if (dials.scale !== 'auto') {
        const scale = Number(dials.scale) || 1;
        return { scale, cols: pin > 0 ? pin : chooseCols(sectionLines, at(scale), prev.scale === scale ? prev.cols : 0) };
    }
    const fitsAt = (scale) => {
        const d = at(scale);
        if (pin === 0) return fittingCols(sectionLines, d);
        const W = Math.max(1, dials.width - CANVAS_PAD);
        const tileW = (W - (pin - 1) * (dials.gap ?? 0)) / pin;
        if (scale > 1 && tileW < tileWidths(d).minW) return 0;
        return wallHeightNeeded(sectionLines, pin, d) <= Math.max(1, dials.height) ? pin : 0;
    };
    let ideal = 0;
    for (let i = Math.round((AUTO_SCALE_MAX - 1) / SCALE_STEP); i >= 0; i--) {
        const s = Math.round((1 + i * SCALE_STEP) * 100) / 100;
        if (fitsAt(s) > 0) { ideal = s; break; }
    }
    if (ideal === 0) return { scale: 1, cols: pin > 0 ? pin : chooseCols(sectionLines, at(1), prev.scale === 1 ? prev.cols : 0) };
    const scale = prev.scale >= 1 && prev.scale <= ideal && ideal - prev.scale <= SCALE_HOLD + 1e-9 && fitsAt(prev.scale) > 0
        ? prev.scale : ideal;
    if (pin > 0) return { scale, cols: pin };
    // The columns at the chosen size: chooseCols with its own hysteresis
    // when the size held, but never a count that scrolls at a size chosen
    // because it fits.
    const d = at(scale);
    let cols = chooseCols(sectionLines, d, scale === prev.scale ? prev.cols : 0);
    if (wallHeightNeeded(sectionLines, cols, d) > Math.max(1, dials.height)) cols = fittingCols(sectionLines, d) || cols;
    return { scale, cols };
}

// FITTING THE LAYOUT, AND WHY THIS IS NOT A PERCENTILE (rewritten
// 2026-08-31, reported by the operator).
//
// It was: trim to the 5th-95th percentile of positions, clamp what falls
// outside, and count those as outliers. A PERCENTILE ALWAYS HAS A TAIL,
// so on any evenly-spread board the top 5% fell outside BY
// CONSTRUCTION. A tidy row of equal cards reported an outlier at every
// size tried from 2 to 40, and the rightmost card was clamped back onto
// its neighbour. Both halves of the report - a banner on a board with
// room to spare, and "most of the cards equidistant, but some pushed
// together" - were that one defect. At three shapes it is unavoidable:
// the 95th percentile of three values IS the middle one.
//
// The trim protects a real case and is kept: one shape parked at x=90000
// would otherwise squash every other shape into a corner, silently, on a
// wall nobody is watching. But "far away" is a statement about a GAP, not
// about a rank - so that is what is measured. Sort the positions, find the
// largest gap between neighbours, and cut there only when that single gap
// dominates the whole extent. A board laid out at any regular spacing has
// no dominating gap and is left exactly as drawn.
export const GAP_SHARE = 0.5;      // one gap must exceed half the extent to count
export const MIN_TO_TRIM = 4;      // below this there is no "rest of the board"

export function fitAxis(los, his) {
    const lo = Math.min(...los), hi = Math.max(...his);
    if (los.length < MIN_TO_TRIM || hi - lo <= 0) return { lo, hi };
    const sorted = [...los].sort((a, b) => a - b);
    let gap = 0, at = -1;
    for (let i = 1; i < sorted.length; i++) {
        const g = sorted[i] - sorted[i - 1];
        if (g > gap) { gap = g; at = i; }
    }
    if (gap <= GAP_SHARE * (hi - lo)) return { lo, hi };
    // Keep the side holding MORE shapes; the minority beyond the gap is
    // what gets pulled in. A tie keeps the low side, which is arbitrary
    // and stated rather than accidental.
    const below = at, above = sorted.length - at;
    return above > below
        ? { lo: sorted[at], hi }
        : { lo, hi: Math.max(...his.filter((v, i) => los[i] < sorted[at])) };
}

/**
 * WHICH FIELDS THIS DISPLAY SHOWS (2026-10-24, IDEAS-2026-10-24 item 7).
 *
 * A board ALLOWS some fields (its exposure: nothing else ever reaches a
 * display) and shows some of those BY DEFAULT; `shownDefault` null means all
 * of them, which is how every board behaved before. A display then hides
 * some of the defaults (`hide`) and adds some of the others (`show`), both
 * kept in its URL. Allowed always bounds the answer: a display can never
 * show what its board withheld, whatever its URL says.
 */
export function shownFields(allowed, shownDefault, hide, show) {
    const allow = new Set(allowed);
    const base = shownDefault === null || shownDefault === undefined ? [...allow] : shownDefault.filter((k) => allow.has(k));
    const out = new Set(base.filter((k) => !hide.has(k)));
    for (const k of show) if (allow.has(k)) out.add(k);
    return allowed.filter((k) => out.has(k));
}
