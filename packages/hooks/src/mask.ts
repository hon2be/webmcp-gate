/**
 * One masking function for everything that leaves: tool input and results, errors, approval texts, hook records, status, logs.
 *
 * It hides token values (access, refresh, id, auth, jwt, api key, secret, password, session id), JWT shapes (`eyJ…` in three parts),
 * `Authorization` and `Bearer`, cookie values, `?token=` `&token=` `#…token=` (also percent-encoded, also encoded twice),
 * values of JSON keys that look like secrets, and the same inside nested objects, arrays and long strings.
 *
 * ⚠️ It errs on the side of hiding. When it cannot tell, it hides. A masker that throws hides the whole value (see `maskValueSafe`).
 * It is for what goes out, never for what is sent: request headers and request URLs are not touched.
 *
 * No Node and no DOM: it runs in a page, in a worker and in the relay.
 */

export interface MaskOptions {
    /** What a hidden value becomes. Default `[masked]`. */
    mask?: string;
    /** Strings longer than this are cut after masking (the cut piece never holds a secret). Default 4000. `Infinity` keeps them whole. */
    maxText?: number;
    /** Arrays longer than this are cut. Default 200. */
    maxItems?: number;
    /** Objects nested deeper than this are replaced by `[…]`. Default 12. */
    maxDepth?: number;
    /** A string longer than this is masked in windows of this size, so the cost never grows faster than the input. Default 50000. */
    hardLimit?: number;
    /** More key words to treat as secrets, matched inside key names (for example `pairing`). */
    extraKeywords?: readonly string[];
    /** More shapes to hide wherever they appear in text, such as a connection string. Each is `[pattern, replacement]` and the pattern needs the `g` flag. */
    extraPatterns?: ReadonlyArray<readonly [RegExp, string]>;
}

export interface Masker {
    /** What a hidden value becomes. */
    MASK: string;
    /** Object keys whose value is hidden. */
    SECRET_KEY: RegExp;
    /** Masks tokens in a text, also when they are percent-encoded. A very long text is masked in windows. */
    maskText(input: string): string;
    /** `maskText`, then cut to `maxText`. The cut comes after masking so a cut piece holds no token. */
    maskAndClip(text: string): string;
    /** A JSON-safe copy with credentials hidden and sizes limited. It can throw: use `maskValueSafe` when the value is not yours. */
    maskValue(value: unknown): unknown;
    /** `maskValue`, and if it throws the whole value is hidden (fail-closed). */
    maskValueSafe(value: unknown): unknown;
    /** `maskText`, and if it throws the whole text is hidden (fail-closed). */
    maskTextSafe(text: string): string;
}

const BASE_KEYWORDS = ["token", "jwt", "authorization", "secret", "pass(?:word|wd)?", "pwd", "api[_-]?key", "credential", "session[_-]?id", "jsessionid"];
const BASE_SECRET_KEY = "(pass(word|wd)?|pwd|token|secret|jwt|authorization|cookie|api[_-]?key|credential|bearer|session[_-]?id|jsessionid)";

const escapeWord = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isKeyChar = (char: string | undefined): boolean => char !== undefined && /[A-Za-z0-9_-]/.test(char);
const isBlank = (char: string | undefined): boolean => char === " " || char === "\t";

export function createMasker(options: MaskOptions = {}): Masker {
    const MASK = options.mask ?? "[masked]";
    const maxText = options.maxText ?? 4_000;
    const maxItems = options.maxItems ?? 200;
    const maxDepth = options.maxDepth ?? 12;
    const hardLimit = options.hardLimit ?? 50_000;
    const extra = (options.extraKeywords ?? []).map(escapeWord);
    const KEYWORD = `(?:${[...BASE_KEYWORDS, ...extra].join("|")})`;
    const SECRET_KEY = new RegExp(extra.length ? `(${[BASE_SECRET_KEY.slice(1, -1), ...extra].join("|")})` : BASE_SECRET_KEY, "i");
    const hasKeyword = new RegExp(KEYWORD, "i");
    const keywordGlobal = new RegExp(KEYWORD, "gi");
    const extraPatterns = options.extraPatterns ?? [];

    /** Masks a quoted JSON value or a bare one, starting at `from`. Returns where the value ends, and whether a quote was left open. */
    const jsonValueEnd = (text: string, from: number): { end: number; open: boolean } => {
        if (text[from] === '"') {
            let i = from + 1;
            while (i < text.length) {
                if (text[i] === "\\") i += 2;
                else if (text[i] === '"') return { end: i + 1, open: false };
                else i += 1;
            }
            return { end: text.length, open: true };
        }
        let i = from;
        while (i < text.length && !/[,}\]\s]/.test(text[i])) i += 1;
        return { end: i, open: false };
    };

    /**
     * `"...secret key...": value` and `["...secret key...", "value"]`.
     * It walks the quoted strings once, so a key name of any length is seen and the cost stays linear.
     */
    const maskJson = (text: string): { text: string; open: boolean } => {
        const strings = /"(?:[^"\\]|\\.)*"/g;
        let out = "";
        let last = 0;
        let open = false;
        let match: RegExpExecArray | null;
        while ((match = strings.exec(text))) {
            const end = match.index + match[0].length;
            if (!hasKeyword.test(match[0])) continue;
            let i = end;
            while (i < text.length && /\s/.test(text[i])) i += 1;
            let isKey = text[i] === ":";
            if (!isKey && text[i] === ",") {
                // a pair written as an array: ["accessToken", "value"]
                let before = match.index - 1;
                while (before >= 0 && /\s/.test(text[before])) before -= 1;
                isKey = text[before] === "[";
            }
            if (!isKey) continue;
            i += 1;
            while (i < text.length && /\s/.test(text[i])) i += 1;
            const value = jsonValueEnd(text, i);
            out += `${text.slice(last, i)}"${MASK}"`;
            last = value.end;
            open = value.open;
            strings.lastIndex = value.end;
        }
        return { text: out + text.slice(last), open };
    };

    /**
     * `key=value`, `key: value` and `key%3Dvalue` where the key holds a secret word.
     * It finds each secret word and reads on from there, so a key of any length is handled, and it never backs up.
     */
    const maskPairs = (text: string): { text: string; open: boolean } => {
        let open = false;
        const word = new RegExp(KEYWORD, "gi");
        let out = "";
        let last = 0;
        let match: RegExpExecArray | null;
        while ((match = word.exec(text))) {
            let i = match.index + match[0].length;
            while (isKeyChar(text[i])) i += 1;
            let j = i;
            while (isBlank(text[j])) j += 1;
            const here = text[j];
            const encoded = /^%3[DA]/i.test(text.slice(i, i + 3));
            let start: number;
            let stop: RegExp;
            if (here === "=") {
                start = j + 1;
                while (isBlank(text[start])) start += 1;
                stop = /[&\s"';,#]/;
            } else if (here === ":" && isBlank(text[j + 1])) {
                start = j + 1;
                while (isBlank(text[start])) start += 1;
                stop = /[\s"',;]/;
            } else if (encoded) {
                start = i + 3;
                stop = /[&\s"';,#]/;
            } else {
                word.lastIndex = i;
                continue;
            }
            let end = start;
            const quote = !encoded && (text[start] === '"' || text[start] === "'") ? text[start] : "";
            if (quote) {
                // `token="a b c"`: the value is everything up to the closing quote, and if there is none the quote is left open
                start += 1;
                end = start;
                while (end < text.length && !(text[end] === quote && text[end - 1] !== "\\")) end += 1;
                if (end >= text.length) open = true;
            } else {
                const limit = encoded ? Math.min(text.length, start + 2_000) : text.length;
                while (end < limit && !stop.test(text[end])) {
                    if (encoded && /^%(26|23|3B|2C)/i.test(text.slice(end, end + 3))) break;
                    end += 1;
                }
            }
            out += `${text.slice(last, start)}${MASK}`;
            last = end;
            word.lastIndex = end;
        }
        return { text: out + text.slice(last), open };
    };

    /** One pass of every rule, in order. `open` says that a quoted value was cut by the end of the text. */
    const maskOnce = (text: string): { text: string; open: boolean } => {
        let next = text
            .replace(/eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g, MASK)
            .replace(/(Bearer\s+)[^\s"',;]+/gi, `$1${MASK}`)
            .replace(/(authorization\s*:\s*(?:basic|digest|token)?\s*)[^\r\n"',;]+/gi, `$1${MASK}`)
            .replace(/((?:set-)?cookie\s*:\s*)[^\r\n]*/gi, `$1${MASK}`);
        for (const [pattern, replacement] of extraPatterns) next = next.replace(pattern, replacement);
        const json = maskJson(next);
        const pairs = maskPairs(json.text);
        return { text: pairs.text, open: json.open || pairs.open };
    };

    /** Percent-decodes run by run: a broken run is skipped and the rest goes on. `broken` says one was seen. */
    const decodeRuns = (text: string): { text: string; broken: boolean } => {
        let broken = false;
        const next = text.replace(/(?:%[0-9a-f]{2}){1,500}/gi, (run) => {
            try {
                return decodeURIComponent(run);
            } catch {
                broken = true;
                // not decoded at all: a half-decoded copy is a second reading of the text that the first pass never saw
                return run;
            }
        });
        return { text: next, broken };
    };

    /** Decodes up to four times (encoded twice, three times…). Stops when nothing changes. */
    const decodeAll = (text: string): { text: string; broken: boolean } => {
        let current = text;
        let broken = false;
        for (let pass = 0; pass < 4; pass += 1) {
            if (!/%[0-9a-f]{2}/i.test(current)) break;
            const step = decodeRuns(current);
            broken ||= step.broken;
            if (step.text === current) break;
            current = step.text;
        }
        return { text: current, broken };
    };

    /** One text of at most `hardLimit`. */
    const maskWhole = (text: string): { text: string; open: boolean } => {
        const direct = maskOnce(text);
        if (!/%[0-9a-f]{2}/i.test(text)) return direct;
        const decoded = decodeAll(text);
        // a broken escape plus a secret word anywhere: the two readings can disagree, so nothing is trusted and all of it is hidden
        if (decoded.broken && (hasKeyword.test(text) || hasKeyword.test(decoded.text))) return { text: MASK, open: false };
        const masked = maskOnce(decoded.text);
        // a token was hidden only after decoding: give back the decoded, masked form (safer than re-encoding it)
        return masked.text !== decoded.text ? masked : direct;
    };

    /** Walks `text[from, to)` and says whether a double-quoted string is still open at `to`. A backslash hides the next character. */
    const stringOpenAt = (text: string, from: number, to: number, open: boolean): boolean => {
        let inside = open;
        for (let i = from; i < to; i += 1) {
            const ch = text[i];
            if (inside && ch === "\\") i += 1;
            else if (ch === '"') inside = !inside;
        }
        return inside;
    };

    /**
     * The end of the window that starts at `from`. It cuts after a blank or a closing quote that lies outside a string, so the quotes of the
     * next window still pair up; if there is no such place near the limit it cuts at the limit (the caller then knows a string is open).
     */
    const windowEnd = (text: string, from: number, open: boolean): number => {
        const hard = from + hardLimit;
        if (hard >= text.length) return text.length;
        const low = Math.max(from + 1, hard - 2_000);
        let inside = stringOpenAt(text, from, low - 1, open);
        let end = hard;
        let found = false;
        for (let i = low - 1; i < hard; i += 1) {
            const ch = text[i];
            if (inside && ch === "\\") { i += 1; continue; }
            if (ch === '"') inside = !inside;
            if (!inside && /[\s",]/.test(ch)) { end = i + 1; found = true; }
        }
        if (!found) end = hard;
        // a secret word right before the cut may have its value on the other side: step back to before the last one, so key and value stay in one window
        const start = Math.max(from, end - 2_000);
        let last = -1;
        for (const hit of text.slice(start, end).matchAll(keywordGlobal)) last = hit.index ?? last;
        return last >= 0 && start + last > from ? start + last : end;
    };

    const maskText = (input: string): string => {
        if (input.length <= hardLimit) return maskWhole(input).text;
        const pieces: string[] = [];
        let from = 0;
        let carry = false;
        let forced = false;
        let inString = false;
        while (from < input.length) {
            const to = windowEnd(input, from, inString);
            let piece = input.slice(from, to);
            if (carry) {
                // a quoted secret was still open at the end of the last window: hide up to its closing quote
                const close = /(?<!\\)"/.exec(piece);
                piece = close ? MASK + piece.slice(close.index) : MASK;
            }
            if (forced) {
                // cut with no blank to cut at: the join may hold a key in one window and its value in the next, so hide both sides of it
                const previous = pieces[pieces.length - 1] ?? "";
                const join = previous.slice(-512) + piece.slice(0, 512);
                if (hasKeyword.test(join)) {
                    pieces[pieces.length - 1] = previous.slice(0, -512) + MASK;
                    piece = MASK + piece.slice(512);
                }
            }
            // the window begins inside a string: put its opening quote back so the quotes pair as they did in the whole text, then take it off again
            const resumed = inString && !carry;
            const done = maskWhole(resumed ? `"${piece}` : piece);
            pieces.push(resumed && done.text.startsWith('"') ? done.text.slice(1) : done.text);
            carry = done.open;
            forced = to - from >= hardLimit && !/[\s"']/.test(input[to - 1] ?? "");
            inString = stringOpenAt(input, from, to, inString);
            from = to;
        }
        return pieces.join("");
    };

    const maskAndClip = (text: string): string => {
        const masked = maskText(text);
        return masked.length > maxText ? `${masked.slice(0, maxText)}…(${masked.length} chars, first ${maxText} kept)` : masked;
    };

    const maskValue = (value: unknown): unknown => {
        const seen = new WeakSet<object>();
        const walk = (current: unknown, depth: number): unknown => {
            if (typeof current === "string") return maskAndClip(current);
            if (typeof current === "bigint") return current.toString();
            if (typeof current === "function" || typeof current === "symbol") return undefined;
            if (current === null || typeof current !== "object") return current;
            const blob = (globalThis as unknown as { Blob?: new (...args: never[]) => { type: string; size: number } }).Blob;
            if (blob && current instanceof blob) return { blob: true, type: (current as { type: string }).type, size: (current as { size: number }).size };
            if (current instanceof Date) return Number.isNaN(current.getTime()) ? null : current.toISOString();
            if (current instanceof Error) return { error: maskAndClip(current.message) };
            if (seen.has(current) || depth > maxDepth) return "[…]";
            seen.add(current);
            let result: unknown;
            if (current instanceof Map) {
                result = walk(Object.fromEntries(current), depth);
            } else if (current instanceof Set) {
                result = walk([...current], depth);
            } else if (Array.isArray(current)) {
                const head = current.slice(0, maxItems).map((item) => walk(item, depth + 1));
                result = current.length > maxItems ? [...head, `…(${current.length} items, first ${maxItems} kept)`] : head;
            } else {
                result = Object.fromEntries(
                    Object.entries(current).map(([key, item]) => [maskAndClip(key), SECRET_KEY.test(key) ? MASK : walk(item, depth + 1)]),
                );
            }
            seen.delete(current);
            return result;
        };
        return walk(value, 0);
    };

    return {
        MASK,
        SECRET_KEY,
        maskText,
        maskAndClip,
        maskValue,
        maskValueSafe(value) {
            try {
                return maskValue(value);
            } catch {
                return MASK;
            }
        },
        maskTextSafe(text) {
            try {
                return maskText(text);
            } catch {
                return MASK;
            }
        },
    };
}

/** The default masker. Its hidden value is `[masked]`. */
export const defaultMasker: Masker = createMasker();
export const { MASK, SECRET_KEY, maskText, maskAndClip, maskValue, maskValueSafe, maskTextSafe } = defaultMasker;
