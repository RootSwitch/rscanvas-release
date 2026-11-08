// The wall render.
//
// This page runs for months on a machine nobody logs into, in a corridor,
// watched by people who will not touch it. Two consequences shape everything
// here and neither is cosmetic:
//
//   1. THERE IS NOBODY TO NOTICE IT IS BROKEN. So the page has to notice, and
//      say so, in a way visible from across the room. The failure mode of
//      every naive dashboard is showing a confident green board from a feed
//      that stopped on Tuesday - a screen that is worse than a blank one,
//      because a blank screen prompts somebody to look.
//   2. THE TOKEN IN THE URL IS THE CREDENTIAL. Nothing here renders it, logs
//      it, or puts it anywhere it was not already.
//
// Rendering is textContent-only, like the app - see check-dom-sinks. Board
// labels come from a document a human typed, which is a lower-trust source
// than it looks: the roster pull (recorded seed) would put DEVICE-REPORTED
// strings into board labels automatically, and then the wall is rendering
// hostile input on a screen nobody is watching.

const $ = (id) => document.getElementById(id);

// The token stays in the address bar, DELIBERATELY, and this is a trade
// rather than an oversight. Stripping it with replaceState would shorten the
// shoulder-surf and screenshot window that ARCHITECTURE names - but an
// unattended display that reboots reloads its URL, and a stripped token means
// it comes back to a permission error nobody is there to fix. A wall that
// cannot survive a power cut is not a wall. The mitigation for the leak stays
// where it was designed to be: narrow scope, and revocation that works.
//
// THE FRAGMENT FIRST (2026-10-01, review L6). `#token=` is never sent to the
// server at all - not in the request for this page, so not in a proxy's
// access log - and it survives a reboot exactly as the query form does: a
// display reloads its whole URL, fragment included. Minted links use it now;
// the query form is still read, so a display pointed at one keeps working.
const TOKEN = new URLSearchParams(location.hash.slice(1)).get('token')
    ?? new URLSearchParams(location.search).get('token') ?? '';
/**
 * The signed-in way in (slice 45): ?board=<id> and no token, authorised by
 * the session cookie the operator already has.
 *
 * A token is right for a TV and wrong as the only door, because the secret is
 * stored hashed and is therefore unrecoverable - losing the URL means revoke
 * and re-mint, which an admin looking at their own board should never have to
 * do. TOKEN still WINS when both are present: a URL that carries a capability
 * is a kiosk URL, and it must behave the same whether or not the person
 * holding it happens to have a session in that browser.
 */
const BOARD = new URLSearchParams(location.search).get('board') ?? '';

/**
 * URL parameters, BORROWED FROM PingCanvas's kiosk rather than invented.
 *
 * That kiosk has run on real walls for a long time and its parameter set is
 * the list of things people actually reach for: a theme, a rotation, a margin,
 * a refresh interval. Taking the same NAMES matters as much as the features -
 * an operator who knows `?theme=blueprint` from one wall should not have to
 * learn a different spelling here.
 *
 * numParam carries a real bug story from that file, and it is why this is not
 * just `Number(x)`: `?margin=abc` reached its fitToView as NaN and rendered a
 * blank wall, and a junk interval became setInterval(fn, NaN) firing every
 * ~4ms. A wall URL is typed by hand ONCE and then runs for months, so a junk
 * value has to degrade to the default rather than to NaN - and be clamped,
 * because a negative or zero interval is just as fatal as a NaN one.
 */
function numParam(name, def, min, max) {
    const raw = new URLSearchParams(location.search).get(name);
    if (raw === null || raw === '') return def;
    const v = parseFloat(raw);
    if (!Number.isFinite(v)) return def;
    if (min != null && v < min) return min;
    if (max != null && v > max) return max;
    return v;
}

const REFRESH_MS = numParam('interval', 10, 2, 3600) * 1000;
// After this long with no successful fetch, the board on screen is declared
// untrustworthy. Three missed polls rather than one: a single blip on a
// corridor wifi link should not paint the screen red, and 30 seconds is still
// far inside the time it takes a human to walk past and believe it.
const STALE_AFTER_MS = numParam('staleAfter', 30, 5, 3600) * 1000;

// --- theming, the feature this wall existed without --------------------------
//
// RSCanvas already ships 29 palettes and a picker, but only in the app - the
// wall inherited whatever was last chosen there, which is useless for a screen
// nobody logs into. PingCanvas's kiosk solved this years ago with URL
// parameters, so these are its names: ?theme=, ?themes=, ?themeInterval=.
//
// Rotation is the part that makes a corridor wall pleasant rather than a
// fixture people stop seeing, and it costs a setInterval. It is also the
// cheapest guard against burn-in there is: it repaints the largest, most
// constant areas of the screen - the backdrop and the header - on a timer.
// The rotation's own settings (?themes=, ?themeInterval=, ?themeOrder=) are
// display prefs like any other dial; see PREF_SPEC. Restartable, because
// the panel changes them on a running wall.
let themeTimer = null;

// Painted, never saved: this page's state is its URL (themes.js says why).
function showTheme(name) { window.Themes.applyTheme(name, { persist: false }); }

function startTheming() {
    if (!window.Themes) return;
    if (themeTimer !== null) { clearInterval(themeTimer); themeTimer = null; }
    const themes = window.Themes.THEMES ?? {};
    const single = new URLSearchParams(location.search).get('theme');
    const ordered = themeRoster(prefs.themes, themes);
    let ring = prefs.themeOrder === 'shuffle' ? shuffled(ordered) : ordered;
    // Nothing to rotate: the one ?theme=, else this browser's own choice -
    // which also puts the palette back when the panel turns rotation off.
    if (ring.length === 0) {
        showTheme(single !== null && Object.hasOwn(themes, single) ? single : window.Themes.currentTheme());
        return;
    }
    let i = 0;
    showTheme(ring[0]);
    if (ring.length < 2) return;
    themeTimer = setInterval(() => {
        i = (i + 1) % ring.length;
        if (i === 0 && prefs.themeOrder === 'shuffle') ring = shuffled(ring, Math.random, ring[ring.length - 1]);
        showTheme(ring[i]);
    }, prefs.themeInterval * 1000);
}

// --- burn-in shift -------------------------------------------------------------
//
// Theme rotation repaints; it never MOVES anything, and burn-in follows the
// edges that stay put. So, borrowed from the same kiosk under its names
// (?shift=, ?shiftInterval=), the whole wall - header, banners, canvas -
// jumps to a new offset within `shift` pixels on a slow timer. wall.css keeps
// a band that wide clear on every side so nothing is ever clipped, and widens
// the bars by it so their colour still meets every screen edge. Where it
// jumps to, and why randomly, is nextShift's business.
let shiftTimer = null;
let shiftAt = { x: 0, y: 0 };

function applyShift() {
    const w = $('wall');
    w.style.setProperty('--sx', `${shiftAt.x}px`);
    w.style.setProperty('--sy', `${shiftAt.y}px`);
}

function startShifting() {
    if (shiftTimer !== null) { clearInterval(shiftTimer); shiftTimer = null; }
    // Starts somewhere random too: a kiosk rebooted nightly would otherwise
    // spend the first interval of every day on the same pixels.
    shiftAt = nextShift(prefs.shift, shiftAt);
    applyShift();
    if (prefs.shift <= 0) return;
    shiftTimer = setInterval(() => {
        shiftAt = nextShift(prefs.shift, shiftAt);
        applyShift();
    }, prefs.shiftInterval * 1000);
}

let lastOkAt = 0;
let lastError = '';
let lastBoard = null;
// The auto column count and text size currently ON SCREEN, for
// chooseLayout's hysteresis. Per board: switching boards is a new wall, and
// holding the old board's choice against the new one's ideal would be
// hysteresis against nothing.
let lastAutoCols = 0;
let lastAutoScale = 0;
/**
 * How many devices the all-clear is an all-clear FOR, or null when the canvas
 * is showing tiles.
 *
 * Kept as state rather than written once into the message, because an empty
 * board is the one render whose honesty DECAYS. Tiles carry their own age
 * cues - a stale wall goes dotted, the counts stay on screen - but "nothing
 * is wrong" is a positive claim with nothing left on the canvas to qualify
 * it, and a dead feed renders identically to a healthy fleet. So the sentence
 * is recomposed every second by updateAge, and it changes TENSE when the data
 * goes stale.
 */
let allClear = null;

// --- display settings (slice 31) ---------------------------------------------
//
// WHY THIS IS SAFE, and it is structural rather than promised: BOARD-EXPOSURE
// clause 1 says a display renders what the board DECLARES. The projection
// emits only declared field keys, so everything reachable from this panel is
// already in the payload and already on screen. The panel can therefore only
// ever HIDE - there is no control here that could reveal a field the board
// withheld, because the data for it does not exist on this page. That is why
// a display-side settings panel is not a hole in the exposure model: it
// re-arranges what was granted, and cannot widen the grant.
//
// NOTHING IS SENT BACK. A display token carries board.render and must never
// carry board.write - so these settings are not saved to the board. Instead
// THE URL IS THE STATE: every control rewrites the address bar, which means
// the dialed-in look is a string the operator can copy onto the TV, paste
// into a kiosk config, or mail to themselves. That is the same vocabulary
// PingCanvas's kiosk established and this page already borrowed (?theme=,
// ?margin=, ?interval=), extended rather than replaced - an operator who
// knows one knows the other.
//
// The operator's own framing for why this beats the admin app: dialing a
// wall in is an EYEBALL loop - look, adjust, look - and routing each step
// through a checkbox and a Save in another window makes the loop so slow
// that nobody completes it.

// The pure half lives in wall-logic.js so tools/test-wall-logic.ts can hold
// it without a browser - the dom.js/parse.js posture, adopted here after
// fitAxis shipped an operator-reported defect and was rewritten with still
// zero tests. This file keeps the DOM, the fetch loop, and the state.
import {
    PREF_SPEC, clampNum, fmtAge, chooseLayout, tileLineCount, visibleFields, shownFields, alertLine, statusLine,
    fmtWallBps, fmtWallMbps, shortHardware, TEXT_CAP, TEXT_FIELDS,
    pickFcols, fitAxis, themeRoster, shuffled, nextShift,
} from './wall-logic.js';

const prefs = {};
function loadPrefs() {
    const q = new URLSearchParams(location.search);
    for (const [k, spec] of Object.entries(PREF_SPEC)) {
        prefs[k] = q.has(k) ? spec.parse(q.get(k)) : spec.def;
    }
}

/** Write one preference into the URL and re-render. replaceState rather than
 *  pushState: a wall is not a browsing history, and forty slider steps should
 *  not need forty presses of Back to undo. */
function setPref(key, value) {
    prefs[key] = value;
    const url = new URL(location.href);
    if (value === PREF_SPEC[key].def || value === '') url.searchParams.delete(key);
    else url.searchParams.set(key, String(value));
    history.replaceState(null, '', url);
    applyPrefs();
    if (lastBoard !== null) render(lastBoard);
}

function applyPrefs() {
    const w = document.getElementById('wall');
    w.style.setProperty('--gw-gap', `${prefs.gap}px`);
    w.style.setProperty('--gw-pad', `${prefs.pad}px`);
    w.style.setProperty('--gw-minh', `${prefs.minh}px`);
    // 'auto' resolves against the board and the screen (chooseLayout), so
    // renderGrid sets the var then; a size set by hand applies here.
    if (prefs.scale !== 'auto') w.style.setProperty('--gw-scale', String(prefs.scale / 100));
    w.style.setProperty('--gw-icon', `${prefs.icon}px`);
    // 'auto' resolves against the BOARD (its declared value count), so the
    // glance renderer owns this var - renderGrid sets the resolved number.
    // An explicit pin is board-independent and applies here like any dial.
    if (prefs.fcols !== 'auto') w.style.setProperty('--gw-fcols', String(prefs.fcols));
    document.getElementById('wall-canvas').classList.toggle('gwall-center', prefs.align === 'center');
    document.getElementById('wall-canvas').classList.toggle('gbars', prefs.bars === 'on');
    // The band the burn-in shift moves within. Set before the render that
    // follows, because it narrows the canvas the column choice fits into.
    w.style.setProperty('--shift', `${prefs.shift}px`);
    w.classList.toggle('shifting', prefs.shift > 0);
}

const hiddenFields = () => new Set(prefs.hide === '' ? [] : prefs.hide.split(','));
/**
 * Show or stop showing one allowed field on THIS display (2026-10-24). One
 * of the board's defaults is hidden with `hide`; any other allowed field is
 * added with `show` - each list only ever holds what departs from the
 * board, so a board whose defaults change carries its displays with it.
 */
function setFieldShown(k, on) {
    const defaults = Array.isArray(lastBoard?.grid?.shown) ? lastBoard.grid.shown : null;
    const hide = hiddenFields();
    const show = addedFields();
    if (defaults === null || defaults.includes(k)) {
        if (on) hide.delete(k); else hide.add(k);
        show.delete(k);
    } else {
        if (on) show.add(k); else show.delete(k);
        hide.delete(k);
    }
    prefs.hide = [...hide].join(',');
    setPref('show', [...show].join(','));
    setPref('hide', prefs.hide);
}
/** Allowed fields this display added beyond its board's defaults (2026-10-24). */
const addedFields = () => new Set(prefs.show === '' ? [] : prefs.show.split(','));
/** What this display shows of what its board allows: wall-logic.js shownFields. */
const shownOn = (board) => shownFields((board?.grid?.fields || []).filter((k) => Object.hasOwn(FIELD_FMT, k)),
    Array.isArray(board?.grid?.shown) ? board.grid.shown : null, hiddenFields(), addedFields());

function message(text) {
    const el = $('wall-msg');
    el.textContent = text;
    el.classList.remove('hidden');
    $('wall-canvas').replaceChildren();
    // Any other message outranks the all-clear and stops it recomposing: a
    // revoked token or an empty board is not "nothing is wrong".
    allClear = null;
}

/**
 * The empty canvas, said out loud and kept CURRENT.
 *
 * The two states differ by TENSE, and that is the whole design:
 *
 *   fresh - "all 970 devices healthy - updated 4s ago". A present-tense
 *           claim, which is what an operator walking past should be able to
 *           believe without stopping.
 *   stale - "970 devices were healthy 21m ago - nothing checked since". The
 *           same fact, dated rather than retracted.
 *
 * A frozen sentence would keep asserting the first one over a feed that died,
 * and an empty board has no tiles left to carry the usual age cues - no
 * dotted borders, no greying. Tense is the cheapest honest signal there is,
 * and the staleness bar above still does the shouting.
 */
function renderAllClear() {
    if (allClear === null) return;
    const n = allClear.total;
    const devices = `${n} device${n === 1 ? '' : 's'}`;
    const age = lastOkAt === 0 ? null : Date.now() - lastOkAt;
    const el = $('wall-msg');
    el.textContent = age !== null && age > STALE_AFTER_MS
        ? `${devices} were healthy ${fmtAge(age)} ago - nothing checked since`
        : `all ${devices} healthy${age === null ? '' : ` - updated ${fmtAge(age)} ago`}`;
    el.classList.remove('hidden');
    $('wall-canvas').replaceChildren();
}

// --- glance grid (slice 26) --------------------------------------------------
//
// The grid is RENDERING, not layout: tiles in label order, wrapped at the
// board's declared column count by CSS grid, coordinates never consulted.
// Fields arrive pre-filtered by the projection (clause 1 - only declared
// keys exist in the payload), so everything here is presentation: order,
// formatting, and the uniform-slot rule. Every tile renders every declared
// field line - a missing value is a BLANK slot, never a collapsed one, so
// the grid stays a grid and a blank reads as "no reading", the roster's own
// vocabulary.

// Each field's tile label (short - the room is the tile's), its name in
// words for the settings menu, the group the menu lists it under, and - for
// a percentage - how much of a bar it fills (2026-10-31, IDEAS-2026-10-31-
// WALL items 6 and 7). And its LENGTH, decided once rather than read off
// the data (the operator, the same evening): a number's `template` is the
// widest it can be, so the wall reserves that and a reading gaining a digit
// moves nothing; a value that is words (wall-logic TEXT_FIELDS) takes a
// line of its own, cut at TEXT_CAP characters and whole on hover - one
// 45-character processor name had made a tile the width of the screen.
// The menu used to list the tile labels alone: "top", "if", "fs", "vol"
// said nothing to anyone who had not read this table.
const FIELD_FMT = {
    // Slice 32: not a text line - gridTile draws it as artwork and skips it
    // in the line loop. Present here so the settings panel can list it by a
    // human name like every other field.
    stencil: { label: 'type icon', name: 'device icon', group: 'identity', fmt: (v) => String(v) },
    address: { label: 'addr', name: 'address', group: 'identity', fmt: (v) => String(v) },
    hardware: { label: 'hw', name: 'hardware model', group: 'identity', fmt: (v) => shortHardware(v) },
    cpu: { label: 'CPU', name: 'processor load', group: 'health', template: '100%', fmt: (v) => `${v}%`, pct: (v) => Number(v) },
    mem: { label: 'mem', name: 'memory used', group: 'health', template: '100%', fmt: (v) => `${v}%`, pct: (v) => Number(v) },
    // Every GPU's load on ONE line, busiest first (2026-10-24): a tile's
    // height is counted in lines, so two cards may not take two.
    gpu: { label: 'GPU', name: 'GPU load, each card', group: 'health', fmt: (v) => fmtGpu(v),
        pct: (v) => Math.max(...(Array.isArray(v) ? v : [v]).map(Number).filter(Number.isFinite)) },
    fs: { label: 'fs', name: 'fullest disk, % used', group: 'health', template: '100%', fmt: (v) => `${v}%`, pct: (v) => Number(v) },
    fsname: { label: 'vol', name: "fullest disk's name", group: 'health', fmt: (v) => String(v) },
    temp: { label: 'temp', name: 'temperature', group: 'health', template: '000C', fmt: (v) => `${v}C` },
    uptime: { label: 'up', name: 'time since restart', group: 'health', template: '000.0d', fmt: (v) => fmtDur(v) },
    // "top" read as "top of what?" (the operator, 2026-10-31): it is the
    // busiest port's traffic right now, and the tile says so.
    top: { label: 'traffic', name: "busiest port's traffic", group: 'network', template: '000 Mb/s', fmt: (v) => fmtWallBps(v) },
    topif: { label: 'if', name: "busiest port's name", group: 'network', fmt: (v) => String(v) },
    errs: { label: 'errs', name: 'interface errors a second', group: 'network', template: '00.0/s', fmt: (v) => `${v}/s` },
    ping: { label: 'ping', name: 'ping round trip', group: 'network', template: '000 ms', fmt: (v) => `${v < 1 ? '<1' : v} ms` },
    snmp: { label: 'snmp', name: 'SNMP response time', group: 'network', template: '0000 ms', fmt: (v) => `${v} ms` },
    batt: { label: 'batt', name: 'UPS battery', group: 'power', template: '100%', fmt: (v) => `${v}%`, pct: (v) => Number(v) },
    runtime: { label: 'runtime', name: 'UPS runtime left', group: 'power', template: '00.0h', fmt: (v) => fmtDur(v) },
    // The device's service checks (2026-10-07): the worst MOS of its voice
    // tests, the slower direction of its bandwidth test, and its web and TCP
    // checks as ok of running - values, never a check's name.
    mos: { label: 'MOS', name: 'voice quality (MOS)', group: 'services', template: '0.00', fmt: (v) => Number(v).toFixed(2) },
    bw: { label: 'bw', name: 'bandwidth test', group: 'services', template: '000 Mb/s', fmt: (v) => fmtWallMbps(v) },
    svc: { label: 'svc', name: 'checks passing', group: 'services', template: '00/00', fmt: (v) => `${v.ok}/${v.n}` },
};
/** The settings menu's groups, in the order a person reads a device. */
const FIELD_GROUPS = ['health', 'network', 'power', 'services', 'identity'];

/** "87%", "87 / 12%" - each card's load, busiest first, up to four. */
function fmtGpu(v) {
    const loads = (Array.isArray(v) ? v : [v]).map(Number).filter(Number.isFinite).sort((a, b) => b - a);
    if (loads.length === 0) return '';
    const shown = loads.slice(0, 4).map((n) => Math.round(n));
    return `${shown.join(' / ')}%${loads.length > 4 ? ` +${loads.length - 4}` : ''}`;
}

function fmtDur(s) {
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n >= 172800) return `${(n / 86400).toFixed(1)}d`;
    if (n >= 7200) return `${(n / 3600).toFixed(1)}h`;
    return `${Math.round(n / 60)}m`;
}

/** One state class per tile - the SAME vocabulary as the drawn wall, decided
 *  by the same rules, so red means red on both. */
function stateClasses(el, s) {
    const status = s.status ?? null;
    if (status === null) el.classList.add('unknown');
    // A forced device awaiting first contact must not wear green: 'pending'
    // is "no verdict yet", which is the unknown rendering, not the up one.
    else if (status === 'pending') el.classList.add('unknown');
    else if (status === 'down') el.classList.add(s.transient ? 'off' : 'down');
    else if (Number(s.alerts) > 0) el.classList.add('warn');
    else el.classList.add('up');
    if (s.stale) el.classList.add('stale');
    if (s.maintenance) el.classList.add('maint');
}

/**
 * The `only=problems` filter's ONE question, and it is deliberately the
 * narrow one: is this device DEFINITELY fine?
 *
 * NOT "is this a problem". Deciding what counts as a problem would be a
 * second classification standing beside stateClasses, and the two would
 * drift the first time a state was added to one of them - the same drift
 * ALERT_IN_MAINTENANCE and deviceStatusSql exist to prevent on the server.
 * So this asks for the `up` branch of that same ladder and nothing else.
 *
 * Everything the ladder is unsure or unhappy about therefore SURVIVES the
 * filter: unknown, down, off, warn, and also stale and maintenance, which
 * are modifiers rather than states and are kept because an operator who
 * hides the healthy is asking to see what is not. Hiding errs toward
 * showing, which is the only safe direction on a screen nobody is watching.
 */
function plainlyUp(s) {
    const status = s.status ?? null;
    return status !== null
        && status !== 'down'
        && !(Number(s.alerts) > 0)
        && !s.stale
        && !s.maintenance;
}

/** The counts footer - the all-green line that lets somebody close the tab.
 *  Rendered for BOTH modes; zero categories stay silent except up. */
function renderCounts(shapes) {
    const c = { up: 0, warn: 0, down: 0, off: 0, unknown: 0, maint: 0, stale: 0, pending: 0 };
    for (const s of shapes) {
        const status = s.status ?? null;
        if (status === null) c.unknown++;
        // Counted apart from unknown: "2 pending" says two devices are
        // awaiting first contact, which is a to-do, not a mystery.
        else if (status === 'pending') c.pending++;
        else if (status === 'down') { if (s.transient) c.off++; else c.down++; }
        else if (Number(s.alerts) > 0) c.warn++;
        else c.up++;
        if (s.maintenance) c.maint++;
        if (s.stale) c.stale++;
    }
    const parts = [`${c.up} up`];
    if (c.warn) parts.push(`${c.warn} warn`);
    if (c.down) parts.push(`${c.down} down`);
    if (c.off) parts.push(`${c.off} off`);
    if (c.pending) parts.push(`${c.pending} pending`);
    if (c.unknown) parts.push(`${c.unknown} unknown`);
    if (c.maint) parts.push(`${c.maint} maint`);
    if (c.stale) parts.push(`${c.stale} stale`);
    $('wall-counts').textContent = parts.join(' · ');
}

/**
 * AUTO COLUMNS (cols = 0), computed at render from the one screen that
 * matters: this one. The operator's CrossCanvas story is the spec - a static
 * 4-per-zone default gave an 80-device zone twenty rows while its neighbours
 * sat tiny, and "fit a normal widescreen" was the unsolved part. Here it is
 * arithmetic, because the per-board field set FIXES the tile height before
 * anything renders: rows that fit the height are known, so the fewest
 * columns that avoid scrolling are known, clamped so a tile never gets
 * narrower than readable (scroll instead) nor wider than a banner. Nothing
 * is stored, nothing is laid out - a resize just recomputes.
 */
/**
 * A tile, which is a LINK only when the server said so (slice 45).
 *
 * Two conditions, and both come from the payload rather than from this page:
 * `interactive` is true only for a session principal, and `device` - the
 * binding identity - is only projected for that same principal. So a kiosk
 * has neither the permission nor the name, and cannot manufacture either by
 * editing its own URL. That is the point: a display token is a capability for
 * ONE BOARD, and a tile that navigated into the app would quietly widen it.
 *
 * A real anchor rather than a div with a click handler, so middle-click and
 * ctrl-click open a tab the way they do everywhere else, and so the thing is
 * reachable from a keyboard without inventing a tabindex.
 */
function tileElement(s) {
    const device = typeof s.device === 'string' ? s.device : '';
    if (lastBoard?.interactive !== true || device === '') return document.createElement('div');
    const a = document.createElement('a');
    // `/` and NOT `/index.html`. STATIC_FILES is an allowlist keyed by exact
    // path and it has no `/index.html` entry, so that URL falls through to
    // the API's JSON 404 - which is what a real operator got when they
    // clicked a tile. It passed here because the off-box harness served
    // public/ by filename with no allowlist, so it answered a path the
    // product refuses. A test rig more permissive than the thing it stands in
    // for tests nothing about the thing it stands in for.
    //
    // RELATIVE (2026-10-08): `./` is `/` in the product, where both pages
    // sit at the root, and it stays inside the site when the pages are
    // served under a path - the static demo on GitHub Pages.
    a.href = `./#device=${encodeURIComponent(device)}`;
    a.title = `Open ${device} in RSCanvas`;
    return a;
}

function gridTile(s, declared) {
    const el = tileElement(s);
    el.className = 'node gtile';
    stateClasses(el, s);
    const label = document.createElement('span');
    label.className = 'glabel';
    label.textContent = s.label ?? '';
    el.appendChild(label);

    // THE ICON (slice 32), left of the readings - the operator's own mockup,
    // which put it beside the numbers rather than above the name so the tile
    // keeps one centred title line and gains a column instead of a row.
    //
    // Only when the board DECLARED the stencil field and the device has one:
    // guessStencil returns nothing when the evidence is ambiguous, and a
    // blank space is the honest rendering of "we do not know what this is".
    //
    // innerHTML is used HERE and nowhere else on this page, deliberately and
    // narrowly: the markup is a GENERATED CONSTANT from stencils.js, keyed by
    // a value the server validated against the same vocabulary, and it never
    // contains anything a device reported. check-dom-sinks knows this file;
    // if that provenance ever changes, this line has to change with it.
    const wantIcon = declared.includes('stencil') && s.fields && s.fields.stencil;
    const body = document.createElement('div');
    body.className = 'gbody';
    if (wantIcon) {
        // Object.hasOwn, not a bare index: a stencil value of 'constructor'
        // or 'toString' would otherwise find an inherited function, pass the
        // truthiness check, and stringify it into the sink below. The server
        // validates the vocabulary; this makes the provenance claim true by
        // construction on this side too.
        const lib = window.Stencils ?? {};
        const art = Object.hasOwn(lib, s.fields.stencil) ? lib[s.fields.stencil] : undefined;
        if (art) {
            const icon = document.createElement('div');
            icon.className = 'gicon';
            // DOM-SINK-OK: the markup is a build-time constant from
            // stencils.js (generated by tools/build-stencils.mjs), selected
            // by a key the server validated against the same nine-name
            // vocabulary. No device-reported string reaches this line - the
            // device only influences WHICH constant, never its contents.
            icon.innerHTML = art;
            // Position by pref: beside the readings (slice 32's mockup, a
            // WIDTH spend) or above the name (a HEIGHT spend - the right
            // trade when multi-column readings need every pixel of width).
            // Above goes on the TILE, before the label, so the flex column
            // stacks icon / name / readings; beside stays a body column.
            if (prefs.iconpos === 'top') {
                icon.classList.add('gicon-top');
                el.insertBefore(icon, label);
            } else {
                body.appendChild(icon);
            }
        }
    }
    const lines = document.createElement('div');
    lines.className = 'glines';
    body.appendChild(lines);
    el.appendChild(body);

    // A BLANK MEANS TWO DIFFERENT THINGS, and that is what decides whether
    // to keep the slot (slice 37). The operator saw both and said they could
    // argue it either way - because both arguments are right, about
    // different blanks:
    //
    //   device UP, value absent    this device DOES NOT REPORT IT. A UniFi
    //                              AP serves no memory; the row is a
    //                              permanent hole that will never fill, and
    //                              printing "mem" beside nothing forever is
    //                              the tile lying about what it knows.
    //   device NOT UP, all absent  WE CANNOT SEE ANY OF IT RIGHT NOW. Here
    //                              the blanks ARE the message, and
    //                              collapsing them would make a dead device
    //                              look like a device with nothing to say.
    //
    // The projection blanks every value when a device is not up, so the two
    // cases are distinguishable from the payload alone - no new field, no
    // guess. Strict uniformity stays available for walls that want every
    // tile identical whatever the fleet.
    //
    // The decision itself lives in wall-logic's visibleFields, because the
    // column chooser COUNTS these lines to size the wall - drawing from the
    // same list is what stops the layout planning for tiles this loop never
    // draws (the phantom-stencil-row and declared-maximum defects of the
    // 2026-09-01 layout investigation, both of which were this loop and the
    // old chooser disagreeing about tile contents).
    // A device that is not up says so in one line instead of its readings
    // (statusLine, 2026-10-31): "down 10d", "off 3h", "pending first
    // contact". Slice 37's point - a dead device must not look like one
    // with nothing to say - kept; its column of empty labels gone.
    const status = statusLine(s);
    if (status !== null) {
        const st = document.createElement('span');
        st.className = 'gstatus';
        st.textContent = status;
        lines.appendChild(st);
    }
    const shownKeys = visibleFields(s, declared, prefs.blanks);
    const ordered = [...shownKeys.filter((k) => !TEXT_FIELDS.has(k)), ...shownKeys.filter((k) => TEXT_FIELDS.has(k))];
    for (const k of ordered) {
        const v = s.fields ? s.fields[k] : undefined;
        const line = document.createElement('span');
        line.className = TEXT_FIELDS.has(k) ? 'gfield gtextline' : 'gfield';
        const name = document.createElement('span');
        name.className = 'gfname';
        name.textContent = FIELD_FMT[k].label;
        line.appendChild(name);
        const val = document.createElement('span');
        val.className = 'gfval';
        val.textContent = v === undefined || v === null ? '' : FIELD_FMT[k].fmt(v);
        // A text value is cut at TEXT_CAP characters by the stylesheet
        // (.gtext); the whole of it is on hover.
        if (TEXT_FIELDS.has(k) && v !== undefined && v !== null) {
            val.classList.add('gtext');
            val.title = String(v);
        }
        // A reading whose alert is open wears the alert's colour (item 7):
        // "CPU 97%" red, not the same as "CPU 3%" until the border changes.
        // The server says which, from the device's open alerts, and only
        // for fields this board allows.
        const hot = s.hot && Object.hasOwn(s.hot, k) ? s.hot[k] : null;
        if (hot === 'crit' || hot === 'warn') val.classList.add(`hot-${hot}`);
        // The bar under a percentage, when this screen asked for bars.
        if (prefs.bars === 'on' && FIELD_FMT[k].pct && v !== undefined && v !== null) {
            const pct = FIELD_FMT[k].pct(v);
            if (Number.isFinite(pct)) {
                val.classList.add('gbar');
                val.style.setProperty('--bar', `${Math.max(0, Math.min(100, pct))}%`);
            }
        }
        line.appendChild(val);
        lines.appendChild(line);
    }
    const alert = alertLine(s);
    if (alert !== null) {
        const a = document.createElement('span');
        a.className = `count sev-${alert.sev}`;
        // What is wrong, in a word, and how many more (item 5): "CPU 97%",
        // "link down +1". The count alone said only that something was.
        a.textContent = alert.text;
        // Slice 40b: into the BODY, not the tile. Appended to the tile it sat
        // below gbody and ate height from the bottom, so an alert tile's icon
        // centred 7px higher than every other tile's - measured, and the
        // residual slice 40 deliberately left. Inside the body it is a row of
        // the body's own grid, spanning both columns, so it keeps the tile's
        // centre line while the icon spans both rows and centres on the lot.
        body.appendChild(a);
    }
    return el;
}

/**
 * THE WIDTH THIS BOARD'S TEXT NEEDS, at 100% (2026-10-31). The column
 * chooser's floor was a constant tuned for three-letter labels and no icon;
 * at a large size "traffic 122 Mb/s" beside an icon was cut to "122 ..." in
 * a tile the constant called readable. So the wall measures its own words -
 * with the page's real font, on a canvas - in the shape gridTile draws them:
 * the compact block is a column of names and a column of values; split is
 * one line at a time. The widest of the readings beside the icon, the name,
 * the status line and the alert line is the floor; wall-logic scales it with
 * the text. A name is counted to 300px at most: a very long name is cut
 * rather than shrinking the whole wall to fit it.
 */
let measureCtx = null;
function boardTextWidth(shapes, declared, fcols) {
    if (measureCtx === null) measureCtx = document.createElement('canvas').getContext('2d');
    const family = getComputedStyle($('wall')).fontFamily;
    const width = (text, px, weight) => {
        if (!measureCtx) return String(text).length * px * 0.6;
        measureCtx.font = `${weight} ${px}px ${family}`;
        return measureCtx.measureText(String(text)).width;
    };
    // Values are drawn in tabular figures (every digit as wide as the
    // widest), which a canvas measures as proportional - so digits are
    // measured as zeros, the usual tabular width; measured as written,
    // NOC's "160 Mb/s" came out a few pixels short and seven values were cut.
    const tab = (text) => width(String(text).replace(/[0-9]/g, '0'), 12.5, 400);
    const cap = tab('0'.repeat(TEXT_CAP));
    let names = 0, values = prefs.bars === 'on' ? 3.4 * 12.5 : 0, wide = 0, title = 0, gpus = 0, words = 0;
    const seen = new Set();
    for (const s of shapes) {
        title = Math.max(title, Math.min(300, width(s.label ?? '', 16, 700)));
        const st = statusLine(s);
        if (st !== null) wide = Math.max(wide, width(st, 15, 700));
        const al = alertLine(s);
        if (al !== null) wide = Math.max(wide, width(al.text, 12, 600));
        // (The status line sits with the readings, beside the icon; the
        // alert line spans the whole body. Both are counted as wide: the
        // icon's width is small beside either.)
        for (const k of visibleFields(s, declared, prefs.blanks)) {
            seen.add(k);
            const v = s.fields ? s.fields[k] : undefined;
            if (v === undefined || v === null) continue;
            // A word value: its own line, as long as it is up to the cap.
            if (TEXT_FIELDS.has(k)) words = Math.max(words, Math.min(cap, tab(FIELD_FMT[k].fmt(v))));
            // A number past its template - a ping of 1200 ms, an uptime of
            // 1000 days - widens the column rather than losing its unit to
            // the edge. Rare by design: the template is the usual widest.
            else values = Math.max(values, tab(FIELD_FMT[k].fmt(v)));
            if (k === 'gpu') gpus = Math.max(gpus, Math.min(4, Array.isArray(v) ? v.length : 1));
        }
    }
    for (const k of seen) {
        names = Math.max(names, width(FIELD_FMT[k].label, 12.5, 400));
        // A number: at least its template, whatever it reads now - so a
        // rate crossing 10 or 100 changes its digits and nothing else.
        if (FIELD_FMT[k].template) values = Math.max(values, tab(FIELD_FMT[k].template));
    }
    // The GPU line's length follows how many cards a device has, not their
    // loads: "00 / 00%" for two.
    if (gpus > 0) values = Math.max(values, tab(`${Array.from({ length: gpus }, () => '00').join(' / ')}%`));
    names = Math.ceil(names);
    values = Math.ceil(values) + 2;
    const grid = prefs.align === 'center'
        ? fcols * (names + 12 + values) + (fcols - 1) * 12
        : fcols * (names + 8 + values) + (fcols - 1) * 16;
    // A word line is a name and its words, across the readings.
    const readings = Math.max(grid, words > 0 ? names + 12 + Math.ceil(words) : 0);
    const icon = declared.includes('stencil') && prefs.iconpos !== 'top' ? prefs.icon + 8 : 0;
    // Padding both sides (pad + 2 each), the border, and a few pixels so a
    // value that measures exactly its column is not ellipsized by rounding.
    return {
        names, values,
        tile: Math.ceil(2 * (prefs.pad + 2) + 2 + 6 + Math.max(title, icon + readings, wide)),
    };
}

/**
 * Sections (slice 27): one per declared group, IN DECLARED ORDER - the team
 * that owns the board decided what leads its own dashboard. The all-fleet
 * board has no declared order, so its sections sort alphabetically (the one
 * case where alphabetical is honest). Hand-bound strays from undeclared
 * groups land in a trailing unlabelled section rather than vanishing - a
 * tile that disappears is a device nobody is watching.
 *
 * ONE column count across every section, computed once - per-section column
 * counts were CrossCanvas's tower trap. A big section takes more rows; a
 * small one stays small; the grid stays one grid.
 */
function renderGrid(board) {
    const declaredShapes = [...(board.shapes || [])]
        .sort((a, b) => String(a.label ?? '').localeCompare(String(b.label ?? ''), undefined, { numeric: true }));

    // Slice 44: `only=problems`. Measured against 1,550 devices, where 970 of
    // them were plain `up` and the wall ran to 12.8 screens at 1080p with the
    // first down device three screens in. Hiding the healthy takes that to
    // about half a screen, which is the difference between a wall somebody
    // reads and a wall somebody scrolls.
    //
    // SUBTRACTIVE, so it is free under BOARD-EXPOSURE clause 1 - it shows
    // strictly less than the board declared and can never surface a device
    // the board withheld. The counts footer is deliberately computed BEFORE
    // this, in render(), so the header keeps telling the truth about the
    // whole board while the canvas shows a slice of it.
    const shapes = prefs.only === 'problems'
        ? declaredShapes.filter((s) => !plainlyUp(s))
        : declaredShapes;
    const hiddenHealthy = declaredShapes.length - shapes.length;

    // SAY THAT YOU BOUND IT - the same posture as the drawn mode's outlier
    // banner. A filtered wall that looks unfiltered is the truncated list
    // that looks complete, which is the one failure this file keeps refusing.
    // THE ALL-CLEAR NEEDS WORDS, NOT AN EMPTY SCREEN. A blank wall is what a
    // broken wall looks like, so the one outcome everybody actually wants -
    // nothing is wrong - must not render as the one everybody fears.
    //
    // Handled BEFORE the banner, and the banner is then skipped: with no
    // tiles left, "970 healthy devices hidden" and "all 970 healthy" are the
    // same sentence twice, and they would also collide, since the outliers
    // bar and the staleness bar occupy the same strip.
    if (shapes.length === 0 && hiddenHealthy > 0) {
        allClear = { total: hiddenHealthy };
        renderAllClear();
        return;
    }

    if (hiddenHealthy > 0) {
        const bar = $('wall-outliers');
        bar.textContent =
            `showing problems only - ${hiddenHealthy} healthy `
            + `device${hiddenHealthy === 1 ? '' : 's'} hidden on this screen`;
        bar.classList.remove('hidden');
        // MEASURED, not assumed: the bar wraps to two lines on a narrow panel
        // and a fixed offset would then sit on top of the first section
        // header. Read after unhiding, which is when it has a height.
        $('wall').style.setProperty('--gw-banner', `${bar.offsetHeight}px`);
    }
    // ALLOWED, then what this display shows of it (slice 31, and since
    // 2026-10-24 the board's own defaults with the display's hide and show
    // on top). The order matters and is the safety argument: the board
    // decides what may be shown, the screen decides what it wants of that.
    // hasOwn (in shownOn): a field key of 'constructor' would find an
    // inherited function, survive, and throw at .fmt inside gridTile - where
    // poll's catch would mislabel the render error "cannot reach the server".
    const declared = shownOn(board);
    const canvas = $('wall-canvas');
    canvas.replaceChildren();

    // Group by section when the board is sourced; a flat grid otherwise.
    const bySection = new Map();
    for (const s of shapes) {
        const key = board.grid.sectioned ? (s.section ?? '') : '';
        if (!bySection.has(key)) bySection.set(key, []);
        bySection.get(key).push(s);
    }
    const order = board.grid.sections !== null && Array.isArray(board.grid.sections)
        ? board.grid.sections.filter((v) => bySection.has(v))
        : [...bySection.keys()].filter((k) => k !== '').sort((a, b) => a.localeCompare(b));
    if (bySection.has('') && !order.includes('')) order.push('');
    const multi = order.length > 1;

    // This display's column choice outranks the board's, and 'auto' is a
    // choice too - a 4K panel and a lobby 1080p screen showing ONE board
    // want different answers, which is the whole reason these live per
    // display rather than on the board.
    const override = prefs.cols === '' ? null : prefs.cols === 'auto' ? 0 : Number(prefs.cols);
    const wanted = override !== null ? override : Number(board.grid.cols);
    // Clamped at the one point of use, covering the URL and the board doc
    // both: the URL is the API (numParam's own lesson), and ?cols=9999999
    // must not become nine million grid tracks on an unattended screen. 48
    // is past any panel the glance grid can render legibly.
    // Reading columns: 'auto' follows the board's own value count, so an
    // all-values board folds into two columns without anyone finding the
    // dial (the operator's ribbon report). Resolved HERE because it needs
    // the board, and written to the CSS var so the tiles lay out with the
    // same number the fit arithmetic used.
    const fcols = prefs.fcols === 'auto'
        ? pickFcols(declared.filter((k) => k !== 'stencil').length)
        : prefs.fcols;
    $('wall').style.setProperty('--gw-fcols', String(fcols));

    // The REAL wall, handed to the chooser: per section, each tile's
    // rendered lines - its readings (blanks:auto collapsed) and its wide
    // lines (status, alerts) - so the fit is judged against what gridTile
    // below will draw, with every dial fed through. Columns and text size
    // are chosen together (chooseLayout, 2026-10-31): a pinned column
    // count still lets an 'auto' size fit the screen, and the size on
    // screen is held against a small move as the count is.
    const pinned = wanted >= 1 ? Math.min(Math.floor(wanted), 48) : 0;
    const measured = boardTextWidth(shapes, declared, fcols);
    const textW = measured.tile;
    // ONE block for every tile (2026-10-31): the name and value columns are
    // the wall's, not each tile's, so every tile's readings - and the icon
    // beside them - sit in the same place, and a value growing a digit
    // cannot shift a block. Scaled with the text by the stylesheet's calc.
    $('wall').style.setProperty('--gw-namecol', `calc(${measured.names}px * var(--gw-scale))`);
    $('wall').style.setProperty('--gw-valcol', `calc(${measured.values}px * var(--gw-scale))`);
    const sectionLines = order.length > 0
        ? order.map((key) => bySection.get(key).map((s) => tileLineCount(s, declared, prefs.blanks)))
        : [shapes.map((s) => tileLineCount(s, declared, prefs.blanks))];
    const layout = chooseLayout(sectionLines, {
        width: canvas.clientWidth, height: canvas.clientHeight,
        gap: prefs.gap, pad: prefs.pad, minh: prefs.minh,
        scale: prefs.scale === 'auto' ? 'auto' : prefs.scale / 100, fcols, pinCols: pinned, textW,
        // A top-positioned icon spends height on every tile that has
        // one; 4px is its stacking margin. Beside the readings it
        // spends width instead, which the per-column guards price in.
        iconH: prefs.iconpos === 'top' && declared.includes('stencil')
            ? prefs.icon + 4 : 0,
        // Beside the readings it spends width, and sets a floor on the
        // body's height: a tile is never shorter than its icon.
        iconSide: prefs.iconpos !== 'top' && declared.includes('stencil') ? prefs.icon : 0,
    }, { cols: pinned > 0 ? 0 : lastAutoCols, scale: lastAutoScale });
    const cols = layout.cols;
    lastAutoCols = pinned > 0 ? 0 : cols;   // pinned: column hysteresis restarts when auto returns
    lastAutoScale = layout.scale;
    $('wall').style.setProperty('--gw-scale', String(layout.scale));

    if (!multi) {
        canvas.classList.add('gwall');
        canvas.classList.remove('gwall-outer');
        canvas.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
        for (const s of shapes) canvas.appendChild(gridTile(s, declared));
        return;
    }

    canvas.classList.remove('gwall');
    canvas.classList.add('gwall-outer');
    canvas.style.gridTemplateColumns = '';
    for (const key of order) {
        const head = document.createElement('div');
        head.className = 'gsection-head';
        head.textContent = key === '' ? 'ungrouped' : key;
        canvas.appendChild(head);
        const sec = document.createElement('div');
        sec.className = 'gwall gwall-sec';
        sec.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
        for (const s of bySection.get(key)) sec.appendChild(gridTile(s, declared));
        canvas.appendChild(sec);
    }
}

/**
 * Lay the shapes out to fill the screen.
 *
 * The document's coordinates come from an editor canvas of unknown size, and
 * the display is whatever was mounted on the wall. So the shapes' own bounding
 * box is measured and scaled to fit - uniformly, preserving aspect, because a
 * stretched topology stops matching the room it describes.
 */
function render(board) {
    const sameBoard = (lastBoard?.id ?? lastBoard?.name) === (board.id ?? board.name);
    if (!sameBoard) { lastAutoCols = 0; lastAutoScale = 0; }
    // A refresh must not steal the reader's place: replaceChildren resets
    // the scroller to the top, so a wall taller than its screen snapped
    // back every ten seconds - unreadable below the fold by construction.
    // The position is saved before the rebuild and restored after, on the
    // SAME board only; a board switch starts at the top like any new page.
    const keepScroll = sameBoard ? $('wall-canvas').scrollTop : 0;
    lastBoard = board;
    allClear = null;   // re-established below only if the canvas ends up empty
    const shapes = board.shapes || [];
    $('wall-msg').classList.add('hidden');
    $('wall-name').textContent = board.name || 'board';
    // Cleared up front so an empty board cannot keep a previous render's
    // banner on screen - the stalest thing a wall can show is a note about a
    // board it is no longer displaying.
    $('wall-outliers').classList.add('hidden');
    $('wall').style.removeProperty('--gw-banner');
    renderCounts(shapes);

    const canvas = $('wall-canvas');
    canvas.replaceChildren();
    canvas.classList.remove('gwall');
    canvas.style.gridTemplateColumns = '';
    if (shapes.length === 0) {
        message('this board has no shapes yet');
        return;
    }
    // Slice 26: a board that declares a grid renders as one (cols 0 = auto) -
    // and everything below this line is the drawn mode, untouched.
    if (board.grid) {
        renderGrid(board);
        canvas.scrollTop = keepScroll;
        return;
    }

    // ONE STRAY SHAPE MUST NOT COLLAPSE THE BOARD.
    //
    // Scaling to the outright bounding box means a single shape parked far
    // off-canvas - a forgotten export artefact, something dragged into the
    // void - shrinks every real device to a few unreadable pixels, silently.
    // The wall is watched by nobody, so "silently" is the whole problem.
    //
    // So the layout is fitted to the 5th-95th percentile of positions and the
    // outliers are CLAMPED to that box rather than dropped. Clamped, because a
    // shape that vanishes is a device nobody is looking at any more, and the
    // banner below says how many were pulled in - the same posture as every
    // other cap on these pages: bound the render, say that you did.
    // The largest-gap trim and its whole 2026-08-31 story live with fitAxis
    // in wall-logic.js now, where the tidy-board sizes the operator's report
    // named (2..40, no trim; a genuine stray; two honest clusters) are
    // pinned by test instead of by the prose that once described a
    // percentile the code no longer had.
    const rawX = shapes.map((s) => Number(s.x) || 0);
    const rawY = shapes.map((s) => Number(s.y) || 0);
    const farX = shapes.map((s) => (Number(s.x) || 0) + (Number(s.w) || 80));
    const farY = shapes.map((s) => (Number(s.y) || 0) + (Number(s.h) || 40));
    const fx = fitAxis(rawX, farX);
    const fy = fitAxis(rawY, farY);
    const loX = fx.lo, hiX = fx.hi, loY = fy.lo, hiY = fy.hi;
    const minX = loX;
    const minY = loY;
    const spanX = Math.max(1, hiX - loX);
    const spanY = Math.max(1, hiY - loY);
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    // COUNTED FROM WHAT THE CLAMP ACTUALLY DID, so the banner cannot claim a
    // shape was moved when it was not - these used to be separate tests and
    // could disagree. "Far" means further than the shape's own size: landing
    // a few pixels inside the edge is a fit, not a rescue.
    const outliers = shapes.filter((s) => {
        const x = Number(s.x) || 0, y = Number(s.y) || 0;
        const dx = Math.abs(clamp(x, loX, hiX) - x);
        const dy = Math.abs(clamp(y, loY, hiY) - y);
        return dx > Math.max(40, Number(s.w) || 80) || dy > Math.max(40, Number(s.h) || 40);
    }).length;
    // Said out loud rather than left to be noticed: a board with shapes pulled
    // in from far outside the layout is one somebody should tidy, and the
    // alternative is a wall that looks fine and is subtly not the drawing.
    if (outliers > 0) {
        $('wall-outliers').textContent =
            `${outliers} shape(s) sit far outside the layout and were pulled to its edge`;
        $('wall-outliers').classList.remove('hidden');
    }

    // ?margin=, borrowed name and all. A wall mounted behind a bezel wants
    // more; a small screen wants less.
    const pad = numParam('margin', 24, 0, 400);
    const w = canvas.clientWidth - pad * 2;
    const h = canvas.clientHeight - pad * 2;
    // Never scale UP past 1.5: a three-shape board blown to fill a 4K panel
    // looks like an error, and the empty space is honest about how much of the
    // wall is actually in use.
    const scale = Math.min(1.5, spanX > 0 ? w / spanX : 1, spanY > 0 ? h / spanY : 1);

    for (const s of shapes) {
        const el = tileElement(s);
        el.className = 'node';
        // The classes are decided here, in one place, so "what does red mean"
        // has one answer. Order matters: stale is applied ON TOP of status
        // rather than instead of it, because "it was up when we last heard"
        // is a different claim from "it is up".
        const status = s.status ?? null;
        // Slice 25: down + transient renders OFF - dim, deliberate, counted
        // apart. A parlor of powered-down stations at 02:00 is a quiet grid,
        // and one RED machine on it still means exactly what red means
        // everywhere else. The projection sends the flag only when true.
        if (status === null) el.classList.add('unknown');
        else if (status === 'down') el.classList.add(s.transient ? 'off' : 'down');
        else if (Number(s.alerts) > 0) el.classList.add('warn');
        else el.classList.add('up');
        if (s.stale) el.classList.add('stale');
        // Slice 22: a window is RENDERED, never hidden. The dashed border
        // and the corner tag make a wall in maintenance distinguishable
        // from a quiet wall at a glance - which is the whole design: the
        // page is withheld, the truth is not.
        if (s.maintenance) el.classList.add('maint');

        el.style.left = `${pad + (clamp(Number(s.x) || 0, loX, hiX) - minX) * scale}px`;
        el.style.top = `${pad + (clamp(Number(s.y) || 0, loY, hiY) - minY) * scale}px`;
        el.style.width = `${(Number(s.w) || 80) * scale}px`;
        el.style.height = `${(Number(s.h) || 40) * scale}px`;

        const label = document.createElement('span');
        label.textContent = s.label ?? '';
        el.appendChild(label);

        // Present only when the board declared show_addresses - the projection
        // omits the key entirely otherwise, so there is nothing to decide here.
        if (s.address) {
            const a = document.createElement('span');
            a.className = 'addr';
            a.textContent = s.address;
            label.appendChild(a);
        }
        // The same words as a grid tile (2026-10-31): the worst alert named,
        // or for a device that is not up and has nothing else open, how long.
        const alert = alertLine(s);
        const said = status === null ? null : statusLine(s);
        if (alert !== null || said !== null) {
            const c = document.createElement('span');
            c.className = alert !== null ? `count sev-${alert.sev}` : 'count';
            c.textContent = alert !== null ? alert.text : said;
            label.appendChild(c);
        }
        canvas.appendChild(el);
    }
}

// --- the control panel -------------------------------------------------------
//
// Built fresh on each open rather than kept in sync: it is opened by a human
// standing at a screen, so the cost is irrelevant and the alternative (a
// long-lived panel drifting from the board it describes) is a bug waiting.

function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
}

function heading(panel, text) { panel.appendChild(el('h4', null, text)); }

function selectRow(panel, label, options, current, onPick) {
    const wrap = el('label', 'stack');
    wrap.appendChild(el('span', null, label));
    const sel = el('select');
    for (const [value, text] of options) {
        const o = document.createElement('option');
        o.value = value;
        o.textContent = text;
        if (String(value) === String(current)) o.selected = true;
        sel.appendChild(o);
    }
    sel.addEventListener('change', () => onPick(sel.value));
    wrap.appendChild(sel);
    panel.appendChild(wrap);
}

function sliderRow(panel, label, key, lo, hi, step, unit) {
    const wrap = el('label', 'stack');
    const cap = el('span', null, `${label}: ${prefs[key]}${unit}`);
    wrap.appendChild(cap);
    const s = document.createElement('input');
    s.type = 'range';
    s.min = String(lo); s.max = String(hi); s.step = String(step);
    s.value = String(prefs[key]);
    // `input` rather than `change`: the point of doing this at the wall is
    // watching the wall move as you drag it.
    s.addEventListener('input', () => {
        cap.textContent = `${label}: ${s.value}${unit}`;
        setPref(key, Number(s.value));
    });
    wrap.appendChild(s);
    panel.appendChild(wrap);
}

/** A select's options plus the current value when the URL holds one the list
 *  does not offer - shown as itself, so the select cannot claim a setting
 *  the wall is not running. */
function withCurrent(options, current, unit) {
    return options.some(([v]) => String(v) === String(current))
        ? options : [...options, [current, `${current} ${unit} (from the URL)`]];
}

/** A note under a control: one short line, and - when there is more to say -
 *  an (i) that opens the rest in place (2026-10-31, the app's 2026-10-24
 *  pattern brought to the wall: a long note is read once and skipped after). */
function note(panel, short, more) {
    const n = el('div', 'note');
    n.appendChild(document.createTextNode(short));
    if (more) {
        const b = el('button', 'more', 'i');
        b.type = 'button';
        b.title = 'more about this';
        b.setAttribute('aria-expanded', 'false');
        const m = el('span', 'more-text hidden', ` ${more}`);
        b.addEventListener('click', () => {
            const open = m.classList.toggle('hidden') === false;
            b.setAttribute('aria-expanded', String(open));
        });
        n.appendChild(document.createTextNode(' '));
        n.appendChild(b);
        n.appendChild(m);
    }
    panel.appendChild(n);
}

function buildPanel() {
    const panel = $('wall-panel');
    // Rebuilt in place when a choice adds or withdraws controls, so keep the
    // reader where they were rather than jumping to the top.
    const keepScroll = panel.scrollTop;
    panel.replaceChildren();

    // IN THE ORDER A PERSON SETS UP A SCREEN (2026-10-31, IDEAS-2026-10-31-
    // WALL item 6): what is on a tile, how big, looking after the screen,
    // how often. It opened on the theme rotation - the burn-in guards ahead
    // of the question everybody opens this panel to answer - and ticked the
    // values by their tile labels, "top", "fs" and "vol" among them.
    heading(panel, "what's on a tile");

    // WHICH DEVICES. Offered ONLY on a grid board: a drawn board's geometry
    // IS its information, so hiding the healthy would punch holes in a
    // topology rather than shorten a list, and a control that would mislead
    // is worse than one that is merely absent. No dead controls here.
    if (lastBoard?.grid) {
        selectRow(panel, 'devices', [['all', 'every device'], ['problems', 'problems only']],
            prefs.only, (v) => setPref('only', v));
        note(panel, 'Problems only hides the devices that are up with nothing wrong.',
            'Anything unknown, down, stale or in maintenance stays. The count at the top always describes '
            + 'the whole board, and a banner says how many are hidden on this screen.');
    }

    // THE VALUES - only what the board declared, which is the exposure
    // argument made visible: this list IS the grant, and the ticks only
    // subtract. Named in words and grouped as a device is read; the tile's
    // own short label follows each, so the tick and the tile can be matched.
    // The icon is not in this list (slice 39): it is artwork beside the
    // readings, and has its own controls below.
    const declaredAll = (lastBoard?.grid?.fields || []).filter((k) => FIELD_FMT[k]);
    const declared = declaredAll.filter((k) => k !== 'stencil');
    if (declared.length > 0) {
        const shown = new Set(shownOn(lastBoard));
        for (const group of FIELD_GROUPS) {
            const mine = declared.filter((k) => FIELD_FMT[k].group === group);
            if (mine.length === 0) continue;
            panel.appendChild(el('div', 'fgroup', group));
            const box = el('div', 'fields');
            for (const k of mine) {
                const lab = el('label');
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = shown.has(k);
                cb.addEventListener('change', () => setFieldShown(k, cb.checked));
                lab.appendChild(cb);
                lab.appendChild(el('span', null, FIELD_FMT[k].name));
                lab.appendChild(el('span', 'flabel', FIELD_FMT[k].label));
                box.appendChild(lab);
            }
            panel.appendChild(box);
        }
        note(panel, 'A tick changes this screen alone.',
            'Every value this board allows is listed. The word after each is what the tile prints beside '
            + 'the reading.');
    }

    // Both halves of the icon, together, because they are one decision -
    // offered only when the board declared it: the panel may hide what a
    // board grants and can never reveal what it withheld.
    if (declaredAll.includes('stencil')) {
        selectRow(panel, 'device icon', [['show', 'show'], ['hide', 'hide']],
            shownOn(lastBoard).includes('stencil') ? 'show' : 'hide', (v) => setFieldShown('stencil', v === 'show'));
        // The operator measured these against their own mockup: 40 reasonably
        // legible, 60 very visible, 80 starting to push it at a normal width.
        // It grows with the text, as everything on a tile does.
        sliderRow(panel, 'icon size', 'icon', 16, 96, 2, 'px');
        selectRow(panel, 'icon position', [
            ['side', 'beside the readings'],
            ['top', 'above the name'],
        ], prefs.iconpos, (v) => setPref('iconpos', v));
    }

    heading(panel, 'size and layout');
    selectRow(panel, 'text size', [['auto', 'fit this screen'], ['manual', 'set by hand']],
        prefs.scale === 'auto' ? 'auto' : 'manual', (v) => {
            setPref('scale', v === 'auto' ? 'auto' : Math.round((lastAutoScale || 1) * 100));
            buildPanel();
        });
    if (prefs.scale !== 'auto') sliderRow(panel, 'size', 'scale', 60, 300, 5, '%');
    note(panel, 'Fit this screen draws the board as large as it can without scrolling, up to 300%.',
        'Tiles, padding and the icon grow with the text. A new reading never resizes the wall by a '
        + 'small step; a board that gains or loses devices does.');
    const colOpts = [['', 'board default'], ['auto', 'fit this screen']];
    for (let i = 1; i <= 12; i++) colOpts.push([String(i), `${i} column${i === 1 ? '' : 's'}`]);
    selectRow(panel, 'columns', colOpts, prefs.cols, (v) => setPref('cols', v));
    selectRow(panel, 'reading layout', [
        ['center', 'names and values together'],
        ['split', 'names left, values at the edge'],
    ], prefs.align, (v) => setPref('align', v));
    // Slice 33: two columns of readings keep a tall tile squarer and its
    // icon proportionate - the operator's three screenshots, in order.
    selectRow(panel, 'readings in', [
        ['auto', 'one, two or three columns, by count'],
        ['1', 'one column'],
        ['2', 'two columns'],
        ['3', 'three columns'],
    ], String(prefs.fcols), (v) => setPref('fcols', v === 'auto' ? 'auto' : Number(v)));
    selectRow(panel, 'a reading a device lacks', [
        ['auto', 'leave it out'],
        ['show', 'keep its empty line'],
    ], prefs.blanks, (v) => setPref('blanks', v));
    selectRow(panel, 'bars under percentages', [['off', 'off'], ['on', 'on']],
        prefs.bars, (v) => setPref('bars', v));
    note(panel, 'A thin bar under CPU, memory, disk, GPU and battery, the number kept.');
    sliderRow(panel, 'minimum tile height', 'minh', 0, 320, 4, 'px');
    sliderRow(panel, 'space between tiles', 'gap', 0, 40, 1, 'px');
    sliderRow(panel, 'padding inside tiles', 'pad', 2, 24, 1, 'px');
    note(panel, 'Raise the minimum height to push tiles toward squares; 0 lets each take its own height.');

    // SCREEN CARE - the kiosk's burn-in pair. The theme engine has been here
    // since the wall shipped (?theme= and the ?themes= rotation, borrowed
    // from PingCanvas's kiosk); rotating or not is asked FIRST, because it
    // decides which controls follow - the one-theme picker is withdrawn
    // while a rotation runs, since it would change nothing.
    heading(panel, 'screen care');
    const themes = window.Themes?.THEMES ?? {};
    const names = Object.keys(themes);
    if (names.length > 0) {
        const groups = [...new Set(names.map((n) => themes[n].group).filter(Boolean))];
        const ringOpts = [['', 'off - one theme'], ['all', 'every theme'],
            ...groups.map((g) => [g.toLowerCase(), `${g} themes`])];
        const ringCur = ringOpts.some(([v]) => v === prefs.themes.toLowerCase())
            ? prefs.themes.toLowerCase() : prefs.themes;
        // A hand-written list stays selectable as itself rather than being
        // shown as "off" and lost at the next unrelated change.
        if (!ringOpts.some(([v]) => v === ringCur)) ringOpts.push([ringCur, `the URL's list (${ringCur})`]);
        selectRow(panel, 'rotate themes', ringOpts, ringCur, (v) => {
            setPref('themes', v);
            startTheming();
            buildPanel();
        });
        if (themeRoster(prefs.themes, themes).length >= 2) {
            selectRow(panel, 'change every', withCurrent([
                [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes'],
                [900, '15 minutes'], [1800, '30 minutes'], [3600, '1 hour'],
            ], prefs.themeInterval, 'seconds'), prefs.themeInterval, (v) => {
                setPref('themeInterval', Number(v));
                startTheming();
            });
            selectRow(panel, 'order', [['list', 'as listed'], ['shuffle', 'shuffled']],
                prefs.themeOrder, (v) => {
                    setPref('themeOrder', v);
                    startTheming();
                });
        } else {
            const cur = new URLSearchParams(location.search).get('theme') ?? '';
            selectRow(panel, 'theme', [['', 'default'], ...names.map((n) => [n, n])], cur, (v) => {
                const url = new URL(location.href);
                if (v === '') url.searchParams.delete('theme'); else url.searchParams.set('theme', v);
                history.replaceState(null, '', url);
                // 'default' is this browser's own choice, which the wall no
                // longer overwrites - so it can be painted rather than
                // recovered by a reload.
                startTheming();
            });
        }
        note(panel, 'A rotation repaints the backdrop and header on a timer.',
            'It spreads wear across a screen that otherwise shows one image for months.');
    }
    // The other half: offered on every board - a drawn board's outlines are
    // exactly the fixed edges it guards against.
    selectRow(panel, 'move the wall by up to', withCurrent([
        [0, 'off'], [4, '4 px'], [8, '8 px'], [12, '12 px'], [16, '16 px'], [24, '24 px'],
    ], prefs.shift, 'px'), prefs.shift, (v) => {
        setPref('shift', Number(v));
        startShifting();
        buildPanel();
    });
    if (prefs.shift > 0) {
        selectRow(panel, 'move every', withCurrent([
            [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes'], [900, '15 minutes'],
        ], prefs.shiftInterval, 'seconds'), prefs.shiftInterval, (v) => {
            setPref('shiftInterval', Number(v));
            startShifting();
        });
    }
    note(panel, 'Moves the whole wall a few pixels now and then.',
        'Burn-in follows edges that never move: tile outlines, the header. This jumps the wall to a '
        + 'random offset within that distance, keeping a margin that wide so nothing is cut off.');

    heading(panel, 'refresh');
    const iv = new URLSearchParams(location.search).get('interval') ?? '10';
    selectRow(panel, 'poll every', [['5', '5 seconds'], ['10', '10 seconds'], ['30', '30 seconds'], ['60', '60 seconds']],
        iv, (v) => {
            // Guarded: a value that is not one of the four offered can only
            // arrive from a script driving the page, and writing `interval=`
            // then RELOADING on it would cost a wall its refresh rate for no
            // reason. Found by a drill doing exactly that.
            if (!['5', '10', '30', '60'].includes(v)) return;
            const url = new URL(location.href);
            url.searchParams.set('interval', v);
            // The poll timer is set once at load, so this one genuinely needs
            // a reload - said plainly rather than silently doing nothing.
            // DOM-SINK-OK: a URL object built from location.href, with only a
            // searchParam changed - the scheme and origin are the page's own
            // and cannot be rewritten by setting a query value.
            location.href = url.toString();
        });

    const row = el('div', 'row2');
    const copy = el('button', null, 'Copy this display URL');
    copy.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(location.href);
            $('wall-copied').textContent = 'copied - paste this into the kiosk config for this screen to keep the look';
        } catch {
            // Clipboard needs a secure context; on plain http it refuses. Say
            // so rather than appearing to work.
            $('wall-copied').textContent = 'clipboard blocked here - the address bar holds the same settings';
        }
    });
    const reset = el('button', null, 'Reset');
    reset.addEventListener('click', () => {
        const url = new URL(location.href);
        for (const k of Object.keys(PREF_SPEC)) url.searchParams.delete(k);
        // DOM-SINK-OK: same URL object as above with params REMOVED, which
        // cannot introduce a scheme.
        location.href = url.toString();
    });
    row.appendChild(copy);
    row.appendChild(reset);
    panel.appendChild(row);
    const copied = el('div', null, '');
    copied.id = 'wall-copied';
    panel.appendChild(copied);
    panel.appendChild(el('div', 'note',
        'These settings live in the address bar of this page only. Nothing is written back to the board, '
        + 'and other displays of the same board are untouched.'));
    panel.scrollTop = keepScroll;
}

$('wall-gear').addEventListener('click', () => {
    const panel = $('wall-panel');
    const opening = panel.classList.contains('hidden');
    if (opening) buildPanel();
    panel.classList.toggle('hidden', !opening);
});

// THE CURSOR AUTO-HIDES, which is PingCanvas's kiosk behaviour kept for the
// unattended case - but it RETURNS on movement, because this page has
// controls worth reaching. A wall nobody touches shows no arrow; a wall
// somebody walks up to does.
let idleTimer = null;
function wake() {
    document.getElementById('wall').classList.remove('idle');
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        // Never while the panel is open: hiding the cursor mid-adjustment
        // would be the page fighting the person using it.
        if ($('wall-panel').classList.contains('hidden')) {
            document.getElementById('wall').classList.add('idle');
        }
    }, 5000);
}
window.addEventListener('mousemove', wake);
window.addEventListener('keydown', wake);
wake();

/**
 * The staleness bar. Runs on its own timer rather than only after a fetch,
 * because the case it exists for is the one where fetches have STOPPED
 * HAPPENING - a check that only runs on success can never fire.
 */
function updateAge() {
    const el = $('wall-stale');
    if (lastOkAt === 0) {
        // BEFORE THE FIRST SUCCESS there is no age to report, but a bare
        // return here was this page's own forbidden failure: a wall booted
        // against a down API showed the static "connecting..." forever,
        // retrying invisibly, while lastError held a composed sentence
        // nobody displayed (2026-09-01 review). The terminal states (401,
        // 403, no board named) write their own message and clear lastError,
        // so this branch fires only for the retrying kind - server errors
        // and network failures - which are exactly the ones a person walking
        // past a blank wall needs a sentence about.
        if (lastError !== '') {
            el.textContent = `NOT CONNECTED - nothing has arrived yet (${lastError}) - retrying`;
            el.classList.remove('hidden');
        }
        return;
    }
    const age = Date.now() - lastOkAt;
    $('wall-age').textContent = `updated ${fmtAge(age)} ago`;
    if (age > STALE_AFTER_MS) {
        el.textContent = `NOT UPDATING - this board is ${fmtAge(age)} old`
            + (lastError === '' ? '' : ` (${lastError})`);
        el.classList.remove('hidden');
    } else {
        el.classList.add('hidden');
    }
    // The all-clear is the one render with nothing on the canvas to age
    // visibly, so it is recomposed on this tick rather than at render time.
    renderAllClear();
}

async function poll() {
    if (TOKEN === '' && BOARD === '') {
        message('this URL names no board - a display needs #token=... from the board it shows, '
            + 'or ?board=<id> if you are signed in');
        return;
    }
    try {
        // The token goes in the Authorization header even though it arrived in
        // the query string: it keeps the credential out of the app's own
        // access logs for every poll after the first page load. The signed-in
        // path has no secret to keep out of a log, so the board id rides the
        // query string and the session cookie does the work.
        const res = await fetch(
            TOKEN !== '' ? '/api/display/board'
                : `/api/display/board?board=${encodeURIComponent(BOARD)}`,
            {
                headers: TOKEN !== '' ? { authorization: `Bearer ${TOKEN}` } : {},
                credentials: 'same-origin',
                cache: 'no-store',
            });
        const body = await res.json().catch(() => ({}));
        if (res.status === 401 && TOKEN === '') {
            // The session went away under a signed-in wall. Terminal in the
            // same manner as a revoked token, and said as its own sentence
            // rather than as an HTTP code, because the fix is different: this
            // one is solved by signing in again, not by a new URL.
            message('signed out - sign in to RSCanvas again to keep watching this board');
            $('wall-stale').classList.add('hidden');
            lastOkAt = 0;
            // Cleared so the never-connected branch of updateAge cannot
            // resurface an older network error over this terminal message.
            lastError = '';
            return;
        }
        if (res.status === 403) {
            // Terminal, and said plainly. A revoked token is the expected end
            // of a display's life - somebody decommissioned the screen - so
            // this is not an error to retry silently forever behind a board
            // that still looks live. The signed-in case is a different
            // sentence for the same reason as the 401 above: nothing is wrong
            // with the URL, the account simply may not render this board.
            message(TOKEN !== ''
                ? 'this display token is no longer valid - it was revoked, or never existed'
                : 'this account is not allowed to view this board');
            $('wall-stale').classList.add('hidden');
            lastOkAt = 0;
            lastError = '';
            return;
        }
        if (!res.ok || body.ok !== true) {
            lastError = body.detail || `HTTP ${res.status}`;
            updateAge();
            return;
        }
        render(body);
        lastOkAt = Date.now();
        lastError = '';
        updateAge();
    } catch (err) {
        // A network failure must NOT clear the board. The last known state is
        // still the best information available, and it is now labelled with
        // its age - which is strictly more useful than a blank screen and
        // strictly more honest than a fresh-looking one.
        lastError = 'cannot reach the server';
        updateAge();
    }
}

loadPrefs();
applyPrefs();
startTheming();
startShifting();
poll();
setInterval(poll, REFRESH_MS);
setInterval(updateAge, 1000);
// A wall gets resized once, when somebody rotates the panel. Re-laying out on
// resize costs nothing and saves a site visit.
window.addEventListener('resize', () => { if (lastOkAt !== 0) poll(); });
