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
    /** All strings of one `maskValue` together may be this long; what comes after is replaced by a note. Default `Infinity`. */
    maxTotal?: number;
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

export function createMasker(options: MaskOptions = {}): Masker {
    const MASK = options.mask ?? "[masked]";
    const maxText = options.maxText ?? 4_000;
    const maxItems = options.maxItems ?? 200;
    const maxDepth = options.maxDepth ?? 12;
    const hardLimit = options.hardLimit ?? 50_000;
    const maxTotal = options.maxTotal ?? Infinity;
    const extra = (options.extraKeywords ?? []).map(escapeWord);
    const KEYWORD = `(?:${[...BASE_KEYWORDS, ...extra].join("|")})`;
    const SECRET_KEY = new RegExp(extra.length ? `(${[BASE_SECRET_KEY.slice(1, -1), ...extra].join("|")})` : BASE_SECRET_KEY, "i");
    const hasKeyword = new RegExp(KEYWORD, "i");
    const keywordGlobal = new RegExp(KEYWORD, "gi");
    const extraPatterns = options.extraPatterns ?? [];

    /** A secret shape the single pass cares about. Text without any of them (and without a long blob) is returned as it is. */
    const SHAPE = new RegExp(`${KEYWORD}|eyJ|bearer|cookie|authorization|%3[da]|[A-Za-z0-9_-]{32}`, "i");
    /** With a broken `%XX` the two readings of a text can differ. Any sign of a secret, or an encoded delimiter, and all of it is hidden. */
    const SECRET_SHAPE = new RegExp(`${KEYWORD}|bearer|eyJ|cookie|authorization|%(?:3[dfa]|2[67]|23|2c|3b)`, "i");
    const VALUE_END = /[&\s"';,#}\]]/;
    const ENCODED_VALUE_END = /^(%26|%23|%3B|%2C|%22|%27)/i;
    /** A long run of base64url or hex hides even without a key (it may be a secret nobody named). */
    const LONG_BLOB = /[A-Za-z0-9_-]{32,}/g;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    /** A key that names a thing, not a secret: `id`, `set_id`, `articleIdB`, `uuid`, `ids`, `idx` … Its value is shown at any length, so a person can tell what a call is about. */
    const isIdKey = (key: string): boolean => /(?:^|[_.-])(?:id|ids|idx|uuid|guid)$/i.test(key) || /[a-z](?:Id|Ids|Idx|ID|Uuid|UUID|Guid)[A-Z]?$/.test(key);
    /** The value of an id key is shown only when the whole value is one plain identifier: no space, no delimiter, no secret word, at most 64 chars. */
    const plainId = (value: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(value) && !hasKeyword.test(value);
    /** Extensions of a file name a person recognises. Anything else is not a file name. */
    const FILE_EXT = /^(?:pdf|txt|png|jpe?g|gif|webp|svg|json|csv|xlsx?|docx?|pptx?|hwpx?|zip|mp3|mp4|wav|md|html?)$/i;
    /** A piece of a title: letters (up to 20) with a few digits at the end, or a short number (a year, a date). Anything else looks random. */
    const titlePiece = (piece: string): boolean => /^(?:[A-Za-z]{1,20}\d{0,4}|\d{1,8})$/.test(piece);
    /** `quarterly-report-of-the-year.pdf`: a known extension and a stem made only of title pieces. One random piece anywhere (even alone) makes it a blob. A slash next to a word proves nothing. */
    const looksLikeFile = (word: string): boolean => {
        const dot = word.lastIndexOf(".");
        if (dot <= 0 || !FILE_EXT.test(word.slice(dot + 1))) return false;
        return word.slice(0, dot).split(/[._-]+/).every(titlePiece);
    };

    /** Set while `maskValue` masks the value of an id key: the long-blob rule is off for it, every secret rule stays on. */
    let blobsAllowed = false;

    /** The backslashes and the quote at `i` (`\\\"`), or "" when there is none. A quote with backslashes before it is one delimiter, not a quote inside a string. */
    const quoteTokenAt = (text: string, i: number): string => {
        let j = i;
        while (text[j] === "\\") j += 1;
        return text[j] === '"' || text[j] === "'" ? text.slice(i, j + 1) : "";
    };

    /**
     * Where the string that starts after its opening token ends (the index after the closing token), or -1 when it never closes.
     * `slashes` is the number of backslashes in the opening token. A quote closes it only if exactly that many backslashes stand right
     * before it, so a quote of another nesting depth is part of the string. With no backslashes it is plain JSON: `\\` and `\"` are escapes.
     */
    const stringEnd = (text: string, from: number, quote: string, slashes: number): number => {
        for (let i = from; i < text.length; i += 1) {
            const char = text[i];
            if (char === "\\") {
                let j = i;
                while (text[j] === "\\") j += 1;
                if (text[j] === quote && (slashes > 0 ? j - i === slashes : (j - i) % 2 === 0)) return j + 1;
                i = j;
            } else if (char === quote && slashes === 0) return i + 1;
        }
        return -1;
    };

    /** Where the value that starts at `start` ends, and the quote that wraps it. Whatever cannot be told ends at the end of the text (hidden, never shown). */
    const valueEnd = (text: string, start: number): { end: number; wrap: string; open: boolean } => {
        const token = quoteTokenAt(text, start);
        if (token) {
            const close = stringEnd(text, start + token.length, token[token.length - 1], token.length - 1);
            return { end: close < 0 ? text.length : close, wrap: token, open: close < 0 };
        }
        if (text[start] === "[" || text[start] === "{") {
            let depth = 0;
            for (let i = start; i < text.length; i += 1) {
                const char = text[i];
                // any kind of quote opens a string here; one that never closes hides the rest (fail-closed)
                const inner = char === '"' || char === "'" || char === "\\" ? quoteTokenAt(text, i) : "";
                if (inner) {
                    const close = stringEnd(text, i + inner.length, inner[inner.length - 1], inner.length - 1);
                    // a string that never closes, or is followed by something a structure does not allow (`'it's'`), cannot be paired: hide the rest
                    const next = text[skipSpace(text, close)];
                    if (close < 0 || (next !== undefined && !",]}:[{\\".includes(next))) return { end: text.length, wrap: "", open: true };
                    i = close - 1;
                } else if (char === "[" || char === "{") depth += 1;
                else if ((char === "]" || char === "}") && (depth -= 1) === 0) return { end: i + 1, wrap: "", open: false };
            }
            return { end: text.length, wrap: "", open: true };
        }
        let i = start;
        while (i < text.length && !VALUE_END.test(text[i]) && !(text[i] === "%" && ENCODED_VALUE_END.test(text.slice(i, i + 3)))) i += 1;
        return { end: i, wrap: "", open: false };
    };

    const skipSpace = (text: string, from: number): number => {
        let i = from;
        while (i < text.length && /\s/.test(text[i])) i += 1;
        return i;
    };

    /**
     * One pass over the words of the text. A word that holds a secret word is a key: what follows `=`, `:`, `%3D`, or a comma in a pair
     * array is its value, and it is hidden to the end of that value (a number, a string with any depth of escaping, a whole array or object).
     * A JWT and a long blob are hidden wherever they stand. The cost is linear: a hidden value is not read again.
     */
    const maskTokens = (text: string): { text: string; open: boolean } => {
        const out: string[] = [];
        let last = 0;
        let open = false;
        let quote = -1;
        const nextQuote = (from: number): number => {
            if (quote < from) { quote = text.indexOf('"', from); if (quote < 0) quote = Infinity; }
            return quote;
        };
        const words = /[\w.-]+/g;
        let match: RegExpExecArray | null;
        while ((match = words.exec(text)) !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (start < last) continue;
            const word = match[0];
            const jwt = word.indexOf("eyJ");
            if (jwt >= 0) {
                const parts = word.slice(jwt).split(".");
                if (parts.length >= 3 && parts[0].length >= 7 && parts[1].length >= 4) {
                    out.push(text.slice(last, start + jwt), MASK);
                    last = end;
                    continue;
                }
            }
            let valueStart = -1;
            if (hasKeyword.test(word)) {
                if (/^%3[da]/i.test(text.slice(end, end + 3))) valueStart = skipSpace(text, end + 3);
                else {
                    const q = quoteTokenAt(text, end);
                    const k = skipSpace(text, end + q.length);
                    if (text[k] === "=" || text[k] === ":") valueStart = skipSpace(text, k + 1);
                    else if (q && text[k] === ",") valueStart = skipSpace(text, k + 1);
                    else if (!q && nextQuote(end) !== Infinity) {
                        // a key name with the secret word in the middle (`"my token here":`), or a pair array `["token", "value"]`
                        const close = nextQuote(end);
                        const after = skipSpace(text, close + 1);
                        if (close - end <= 400 && (text[after] === ":" || text[after] === ",")) valueStart = skipSpace(text, after + 1);
                    }
                }
            }
            if (valueStart < 0) {
                if (word.length >= 32 && !blobsAllowed && /[A-Za-z0-9_-]{32}/.test(word) && !UUID.test(word) && !looksLikeFile(word)) {
                    out.push(text.slice(last, start), word.replace(LONG_BLOB, MASK));
                    last = end;
                }
                continue;
            }
            const value = valueEnd(text, valueStart);
            out.push(text.slice(last, valueStart), `${value.wrap}${MASK}${value.wrap}`);
            last = value.end;
            open = value.open;
            words.lastIndex = Math.max(value.end, end);
        }
        out.push(text.slice(last));
        return { text: out.join(""), open };
    };

    /** One pass of every rule, in order. `open` says that a quoted value was cut by the end of the text. */
    const maskOnce = (text: string): { text: string; open: boolean } => {
        let next = text;
        if (SHAPE.test(next)) {
            next = next
                .replace(/(Bearer\s+)[^\s"',;]+/gi, `$1${MASK}`)
                .replace(/(authorization\s*:\s*(?:basic|digest|token)?\s*)[^\r\n"',;]+/gi, `$1${MASK}`)
                .replace(/((?:set-)?cookie\s*:\s*)[^\r\n]*/gi, `$1${MASK}`);
        }
        for (const [pattern, replacement] of extraPatterns) next = next.replace(pattern, replacement);
        return SHAPE.test(next) ? maskTokens(next) : { text: next, open: false };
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
        if (decoded.broken && (SECRET_SHAPE.test(text) || SECRET_SHAPE.test(decoded.text) || maskOnce(decoded.text).text !== decoded.text)) return { text: MASK, open: false };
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

    /** Cuts masked text at `n`, but not through the middle of a mask word (a half `[mas` would say what was there). */
    const safeCut = (masked: string, n: number): string => {
        let cut = Math.max(0, Math.min(n, masked.length));
        for (let k = 1; k < MASK.length; k += 1) {
            if (cut - k >= 0 && masked.startsWith(MASK, cut - k)) { cut -= k; break; }
        }
        return masked.slice(0, cut);
    };

    const maskAndClip = (text: string): string => {
        const masked = maskText(text);
        return masked.length > maxText ? `${safeCut(masked, maxText)}…(${masked.length} chars, first ${maxText} kept)` : masked;
    };

    const withBlobs = <T,>(work: () => T): T => {
        blobsAllowed = true;
        try { return work(); } finally { blobsAllowed = false; }
    };

    const maskValue = (value: unknown): unknown => {
        const seen = new WeakSet<object>();
        let budget = maxTotal;
        const walk = (current: unknown, depth: number): unknown => {
            if (typeof current === "string") {
                // mask the whole string first, then fit the masked text to what is left: a cut never decides what the masker gets to see
                const masked = maskAndClip(current);
                const note = `…(size limit ${maxTotal} reached)`;
                if (budget <= note.length) return note;
                if (masked.length <= budget) { budget -= masked.length; return masked; }
                const kept = safeCut(masked, budget - note.length);
                budget = 0;
                return kept + note;
            }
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
                    Object.entries(current).map(([key, item]) => [
                        maskAndClip(key),
                        SECRET_KEY.test(key) ? MASK : isIdKey(key) && typeof item === "string" && plainId(item) ? withBlobs(() => walk(item, depth + 1)) : walk(item, depth + 1),
                    ]),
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
