// Two repeats that can share a run of characters (2026-11-28). Pure, so
// tools/test-rule-guard.ts decides it offline.
//
// WHAT THE GUARD IN events.ts ALREADY REFUSED: a repeat of a group that
// repeats (`(a+)+`, exponential), and more than one `.*` in an alternative
// (cubic). What an outside review measured getting past it, through the real
// compileRule, on lines of one to four thousand characters:
//
//   (a+){3}$                               still running at 25 s
//   \S+y\S+y\S+z                           still running at 25 s
//   [\s\S]*error[\s\S]*timeout[\s\S]*x     2.3 s
//   [^x]*error[^x]*timeout[^x]*x           2.2 s
//   .{0,}error.{0,}timeout.{0,}x           2.2 s
//
// One shape, each time: TWO REPEATS, AND A LINE THAT EITHER COULD HAVE EATEN.
// When `\S+y\S+` meets a line of nothing but y, the first repeat can stop
// before any y, and the second can then take any amount of what is left - and
// when the rest of the pattern does not follow, the engine tries every such
// split, from every starting place: the cube of the line's length. A rule is
// tested per message on the ingest thread, a regex cannot be interrupted, and
// the line is whatever a sender cares to send. So the shape is refused where
// the rule is written.
//
// THE TEST. Two repeats with no bound (or a bound of 64 and up), and between
// them only single characters or classes. They can share a run when there is
// a character both repeats accept and, for each thing REQUIRED between them,
// a character all three accept: `\S+` `y` `\S+` share y; `\S+` ` ` `\S+`
// share nothing, because a space is the one thing \S does not take; `\d+`
// `\.` `\d+` likewise. And it only costs when something that can fail comes
// after the second - with nothing after it, the first way of matching
// succeeds. A group repeated an exact number of times is read as that many
// copies, so `(a+){3}$` is `a+a+a+$` and `(\d+\.){3}\d+` is what it looks
// like: four runs of digits with a full stop between each, and nothing shared.
//
// WHAT IT REFUSES THAT LOOKS HONEST: `\S+@\S+ failed`. It is not: on a line
// of at-signs it is the same cube. `[^@\s]+@\S+ failed` says the same thing
// and cannot do it.
//
// A FLOOR, LIKE THE REST. A pattern this cannot read is not judged (null),
// and repeats separated by a group or an alternation are not compared. The
// runtime budget in events.ts stays behind it.

/** One piece of a sequence, with how many times it may repeat. */
interface El {
    kind: 'char' | 'group' | 'other';
    /** As written, quantifier included: for the refusal's wording. */
    src: string;
    /** A single-character matcher, as a RegExp fragment. */
    cls?: string;
    alts?: El[][];
    /** A lookahead or lookbehind: consumes nothing. */
    look?: boolean;
    min: number;
    max: number;
}

/** A repeat with this bound or more is treated as having none. */
const UNBOUNDED_FROM = 64;
/** The characters a line is imagined to be made of. */
const ALPHABET: string[] = (() => {
    const out = ['\t'];
    for (let c = 0x20; c <= 0x7e; c++) out.push(String.fromCharCode(c));
    return out;
})();

class Unreadable extends Error {}

/** Parse a pattern (no flags) into alternatives of pieces. Throws Unreadable. */
function parse(src: string): El[][] {
    let i = 0;

    function quantifier(): { min: number; max: number; text: string } {
        const at = i;
        const ch = src[i];
        let min = 1, max = 1;
        if (ch === '*') { min = 0; max = Infinity; i++; }
        else if (ch === '+') { min = 1; max = Infinity; i++; }
        else if (ch === '?') { min = 0; max = 1; i++; }
        else if (ch === '{') {
            const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(src.slice(i));
            if (m === null) return { min: 1, max: 1, text: '' };      // a literal brace, read by the caller
            min = Number(m[1]);
            max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
            i += m[0].length;
        } else {
            return { min: 1, max: 1, text: '' };
        }
        if (src[i] === '?') i++;                                      // lazy: the same shape
        return { min, max, text: src.slice(at, i) };
    }

    function atom(): El {
        const at = i;
        const ch = src[i] as string;
        if (ch === '\\') {
            const n = src[i + 1];
            if (n === undefined) throw new Unreadable();
            i += 2;
            if ('dDwWsS'.includes(n)) return { kind: 'char', src: '', cls: `\\${n}`, min: 1, max: 1 };
            if (n === 'b' || n === 'B') return { kind: 'other', src: '', min: 1, max: 1 };
            if (n >= '1' && n <= '9') { while (/\d/.test(src[i] ?? '')) i++; return { kind: 'other', src: '', min: 1, max: 1 }; }
            if (n === 'k' && src[i] === '<') {
                const close = src.indexOf('>', i);
                if (close === -1) throw new Unreadable();
                i = close + 1;
                return { kind: 'other', src: '', min: 1, max: 1 };
            }
            if (n === 'x' && /^[0-9a-fA-F]{2}/.test(src.slice(i))) i += 2;
            else if (n === 'u' && /^[0-9a-fA-F]{4}/.test(src.slice(i))) i += 4;
            else if (n === 'c' && /^[A-Za-z]/.test(src.slice(i))) i += 1;
            return { kind: 'char', src: '', cls: src.slice(at, i), min: 1, max: 1 };
        }
        if (ch === '[') {
            i++;
            if (src[i] === '^') i++;
            while (i < src.length && src[i] !== ']') i += src[i] === '\\' ? 2 : 1;
            if (i >= src.length) throw new Unreadable();
            i++;
            return { kind: 'char', src: '', cls: src.slice(at, i), min: 1, max: 1 };
        }
        if (ch === '(') {
            i++;
            let look = false;
            if (src[i] === '?') {
                const head = /^\?(?::|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(src.slice(i));
                if (head === null) throw new Unreadable();
                look = head[0] !== '?:' && !/^\?<[A-Za-z_$]/.test(head[0]);
                i += head[0].length;
            }
            const alts = alternatives();
            if (src[i] !== ')') throw new Unreadable();
            i++;
            return { kind: 'group', src: '', alts, look, min: 1, max: 1 };
        }
        if (ch === '^' || ch === '$') { i++; return { kind: 'other', src: '', min: 1, max: 1 }; }
        if (ch === '.') { i++; return { kind: 'char', src: '', cls: '.', min: 1, max: 1 }; }
        if (ch === '*' || ch === '+' || ch === '?') throw new Unreadable();   // nothing to repeat
        i++;
        return { kind: 'char', src: '', cls: /[\\^$.*+?()[\]{}|/]/.test(ch) ? `\\${ch}` : ch, min: 1, max: 1 };
    }

    function alternatives(): El[][] {
        const alts: El[][] = [[]];
        while (i < src.length && src[i] !== ')') {
            if (src[i] === '|') { i++; alts.push([]); continue; }
            const at = i;
            const el = atom();
            const q = quantifier();
            el.min = q.min; el.max = q.max;
            el.src = src.slice(at, i);
            (alts[alts.length - 1] as El[]).push(el);
        }
        return alts;
    }

    const alts = alternatives();
    if (i !== src.length) throw new Unreadable();                     // an unmatched ")"
    return alts;
}

/** What each single-character matcher of one pattern accepts, worked out
 *  once a matcher. One per call of sharedRun: no state outlives it. */
type Accepted = Map<string, Set<string>>;
/** Which characters of the alphabet a single-character matcher accepts. */
function acceptedBy(accepted: Accepted, cls: string): Set<string> {
    let set = accepted.get(cls);
    if (set === undefined) {
        set = new Set();
        try {
            const re = new RegExp(`^(?:${cls})$`);
            for (const c of ALPHABET) if (re.test(c)) set.add(c);
        } catch { /* a class this cannot compile accepts nothing here */ }
        accepted.set(cls, set);
    }
    return set;
}

/** A group repeated an exact number of times is that many copies (three at
 *  most: two are enough to put its last piece beside its first). */
function flatten(seq: El[]): El[] {
    const out: El[] = [];
    for (const el of seq) {
        if (el.kind === 'group' && el.look !== true && el.alts?.length === 1 && el.min === el.max && el.max >= 1) {
            const inner = flatten(el.alts[0] as El[]);
            for (let k = 0; k < Math.min(el.max, 3); k++) out.push(...inner);
        } else {
            out.push(el);
        }
    }
    return out;
}

const isRun = (el: El): boolean => el.kind === 'char' && el.max >= UNBOUNDED_FROM;
/** Whether anything after position j of this sequence can fail to match. */
const canFailAfter = (seq: El[], j: number): boolean => seq.slice(j + 1).some((el) => el.kind !== 'char' || el.min >= 1);

export interface SharedRun {
    /** The two repeats, as written. */
    first: string;
    second: string;
    /** What lies between them, as written; '' when they are adjacent. */
    between: string;
    /** A character both accept, for the wording. */
    example: string;
}

function inSequence(seq: El[], followed: boolean, accepted: Accepted): SharedRun | null {
    const flat = flatten(seq);
    for (let a = 0; a < flat.length; a++) {
        const first = flat[a] as El;
        if (!isRun(first)) continue;
        const firstSet = acceptedBy(accepted, first.cls as string);
        for (let b = a + 1; b < flat.length; b++) {
            const second = flat[b] as El;
            if (!isRun(second)) continue;
            if (!followed && !canFailAfter(flat, b)) continue;
            const both = [...firstSet].filter((c) => acceptedBy(accepted, second.cls as string).has(c));
            if (both.length === 0) continue;
            // What MUST be matched between the two. A piece that may be
            // absent - `x?`, `\s*`, `( )?` - is no obstacle: absent, the two
            // are adjacent. A required piece that is not a single character
            // (a group, an anchor) is one this cannot weigh, and the two are
            // then not compared: a floor.
            const required = flat.slice(a + 1, b).filter((el) => el.min >= 1);
            if (required.some((el) => el.kind !== 'char')) continue;
            if (!required.every((el) => both.some((c) => acceptedBy(accepted, el.cls as string).has(c)))) continue;
            const between = flat.slice(a + 1, b).map((el) => el.src).join('');
            // The character to name: one the first required separator takes
            // too, if there is a separator - it is the line an attacker
            // sends - and a letter if there is one: "y" reads better than a tab.
            const firstRequired = required[0];
            const pool = firstRequired === undefined ? both : both.filter((c) => acceptedBy(accepted, firstRequired.cls as string).has(c));
            const example = pool.find((c) => /[a-z]/.test(c)) ?? pool.find((c) => c !== ' ' && c !== '\t') ?? pool[0] as string;
            return { first: first.src, second: second.src, between, example };
        }
    }
    // Inside the groups that were not read as copies: each alternative on its
    // own. What follows the group follows them too. (A group that itself
    // repeats is the first refusal's, in events.ts.)
    for (let k = 0; k < flat.length; k++) {
        const el = flat[k] as El;
        if (el.kind !== 'group' || el.alts === undefined) continue;
        const after = followed || canFailAfter(flat, k);
        for (const alt of el.alts) {
            const found = inSequence(alt, el.look === true ? false : after, accepted);
            if (found !== null) return found;
        }
    }
    return null;
}

/**
 * Two repeats in `pattern` that can share a run of characters with more of
 * the pattern after them, or null: none found, or a pattern this cannot read.
 */
export function sharedRun(pattern: string): SharedRun | null {
    let alts: El[][];
    try {
        alts = parse(pattern);
    } catch (err) {
        if (err instanceof Unreadable) return null;
        throw err;
    }
    const accepted: Accepted = new Map();
    for (const alt of alts) {
        const found = inSequence(alt, false, accepted);
        if (found !== null) return found;
    }
    return null;
}

/** The refusal, in the words the rule's author reads. */
export function sharedRunDetail(s: SharedRun): string {
    const shown = s.example === ' ' ? 'a space' : `"${s.example}"`;
    return `"${s.first}" and "${s.second}" can both take the same characters - ${shown}, for one`
        + `${s.between !== '' ? `, and so can "${s.between}" between them` : ''} - and more of the pattern follows. `
        + 'On a long line of those characters the engine tries every way of dividing it between the two, '
        + 'the cube of the line\'s length, and this pattern runs per message on the ingest thread, so it is '
        + 'refused rather than armed. Make the first one stop where the second begins - a class that leaves '
        + 'the separator out, as [^@\\s]+ does for "@" - or match the fixed text of the line instead.';
}
