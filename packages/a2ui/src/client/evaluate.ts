/**
 * Reading values: literals, `{ "@path" }` bindings and `{ "@call" }` function calls, and the functions of the basic catalog.
 *
 * Everything an agent writes is data to read here, never code to run. A function that throws is reported by the
 * caller as an error and its value is `undefined`; one bad expression does not take the surface down.
 */
import { BASIC_FUNCTIONS } from "../catalog.ts";
import { getAt, resolveTokens } from "../pointer.ts";

/** Where a value is read: the surface's data, the list item being drawn, and the settings of the page. */
export interface EvalContext {
    data: unknown;
    /** Tokens of the list item a template is drawn for, `[]` outside a template. Relative paths start here. */
    base: readonly string[];
    /** Position in the list, for `@index`. */
    index?: number;
    locale: string;
    now: () => Date;
    /** Present only while a real user action runs. Functions that need it (`openUrl`) refuse without it. */
    userActivated: boolean;
    openUrl?: (url: string) => void;
    /** Functions the page adds to the basic ones. */
    functions?: Readonly<Record<string, A2uiFunction>>;
}

/** A catalog function. Arguments arrive already evaluated. */
export type A2uiFunction = (args: Record<string, unknown>, context: EvalContext) => unknown;

/** A function failed in a way the agent should hear about. */
export class A2uiFunctionError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
    }
}

const MAX_TEMPLATE = 4_096;
const MAX_DEPTH = 8;
const MAX_REGEX = 256;
const MAX_REGEX_INPUT = 500;
const MAX_REGEX_WIDE = 2;
const MAX_REGEX_VARIABLE = 6;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isBinding = (value: unknown): value is { "@path": string } => isObject(value) && typeof value["@path"] === "string";
const isCall = (value: unknown): value is { "@call": string; args?: Record<string, unknown> } => isObject(value) && typeof value["@call"] === "string";

/** Paths a value reads, so a change elsewhere does not need to redraw it. `null` means "can't tell", read it always. */
export function isDynamic(value: unknown): boolean {
    return isBinding(value) || isCall(value);
}

/** Evaluates a dynamic value. Arrays are evaluated item by item (for `and`, `or`), other objects are literals. */
export function evaluate(value: unknown, context: EvalContext, depth = 0): unknown {
    if (depth > MAX_DEPTH * 4) throw new A2uiFunctionError("EXPRESSION_TOO_DEEP", "The expression is nested too deeply.");
    if (Array.isArray(value)) return value.map((item) => evaluate(item, context, depth + 1));
    if (isBinding(value)) return getAt(context.data, resolveTokens(value["@path"], context.base));
    if (isCall(value)) return callFunction(value["@call"], value.args ?? {}, context, depth);
    return value;
}

function callFunction(name: string, rawArgs: Record<string, unknown>, context: EvalContext, depth: number): unknown {
    if (name === "@index") return (context.index ?? 0) + Number(evaluate(rawArgs.offset, context, depth + 1) ?? 0);
    const custom = context.functions?.[name];
    const impl = custom ?? (BASIC_FUNCTIONS.includes(name) ? BASIC[name] : undefined);
    if (!impl) throw new A2uiFunctionError("UNKNOWN_FUNCTION", `No function named ${name}.`);
    const args: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(rawArgs)) args[key] = evaluate(item, context, depth + 1);
    // formatString reads its own template, it must not be turned into a path first
    return impl(args, { ...context, depth } as EvalContext);
}

const text = (value: unknown): string => (value === undefined || value === null ? "" : typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value));
const num = (value: unknown): number => (typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN);

/** The value an input holds counts as given when it is not nothing, an empty string or an empty list. */
const isGiven = (value: unknown): boolean => !(value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0));

/**
 * Reads a pattern once and says why it could run for a very long time, or `undefined` when it looks safe.
 * The engine backtracks. A "variable" part is one whose length can differ (`?`, `*`, `+`, `{n,m}`, `|`): a repeated
 * group that holds one (`(a+)+`, `(a?){30}`, `((a|a))*`) takes exponential time, and a row of variable parts that can
 * each take many characters takes polynomial time. The pattern comes from the agent and the text from a person, and the
 * page has one thread, so such a pattern is refused instead of run. This is a filter, not a proof: the texts it runs
 * on are capped too.
 */
export function regexRisk(pattern: string): string | undefined {
    type Frame = { variable: boolean };
    const stack: Frame[] = [{ variable: false }];
    let last: { group?: Frame } | undefined; // what a quantifier would apply to
    let variables = 0; // quantifiers whose length can differ
    let wide = 0; // of those, the ones that can take more than a few characters
    let inClass = false;
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === "\\") { i++; last = {}; continue; }
        if (inClass) { if (ch === "]") { inClass = false; last = {}; } continue; }
        if (ch === "[") { inClass = true; continue; }
        if (ch === "(") {
            stack.push({ variable: false });
            if (pattern[i + 1] === "?") i += pattern[i + 2] === ":" || pattern[i + 2] === "=" || pattern[i + 2] === "!" ? 2 : 1;
            last = undefined;
            continue;
        }
        if (ch === ")") {
            const closed = stack.pop();
            if (!closed || stack.length === 0) return undefined; // not a valid pattern, the engine says so
            if (closed.variable) stack[stack.length - 1].variable = true;
            last = { group: closed };
            continue;
        }
        if (ch === "|") { stack[stack.length - 1].variable = true; variables++; last = undefined; continue; } // each choice multiplies the ways to match
        let min: number;
        let max: number;
        if (ch === "*") [min, max] = [0, Infinity];
        else if (ch === "+") [min, max] = [1, Infinity];
        else if (ch === "?") [min, max] = [0, 1];
        else if (ch === "{") {
            const match = /^\{(\d+)(?:(,)(\d*))?\}/.exec(pattern.slice(i));
            if (!match) { last = {}; continue; }
            min = Number(match[1]);
            max = match[2] === undefined ? min : match[3] === "" ? Infinity : Number(match[3]);
            i += match[0].length - 1;
        } else { last = {}; continue; }
        if (pattern[i + 1] === "?") i++; // lazy
        if (max > 1 && last?.group?.variable) return "A repeated group may not hold a repeat, an optional part or a choice (like (a+)+, (a?){9} or (a|b)*), it can take far too long.";
        if (min !== max) {
            stack[stack.length - 1].variable = true;
            variables++;
            if (max > 10) wide++;
        }
        last = {};
    }
    if (wide > MAX_REGEX_WIDE) return `A pattern may have at most ${MAX_REGEX_WIDE} open-ended or wide repeats (*, +, {n,} or {n,m} over 10).`;
    if (variables > MAX_REGEX_VARIABLE) return `A pattern may have at most ${MAX_REGEX_VARIABLE} parts of changing length (?, *, +, {n,m} or |).`;
    return undefined;
}

/**
 * The A2UI regex dialect: a portable subset of ECMAScript in Unicode mode, no flags. Backreferences, lookbehind,
 * named groups and `\p{}` are refused, and so are patterns that `regexRisk` says could run for a very long time.
 */
function testRegex(value: unknown, pattern: unknown): boolean {
    if (typeof pattern !== "string") throw new A2uiFunctionError("INVALID_ARGUMENT", "regex needs a pattern string.");
    if ([...pattern].length > MAX_REGEX) throw new A2uiFunctionError("INVALID_ARGUMENT", `A pattern is at most ${MAX_REGEX} characters.`);
    if (/\\[1-9k]|\(\?<|\\[pP]\{/.test(pattern)) throw new A2uiFunctionError("INVALID_ARGUMENT", "Backreferences, lookbehind, named groups and \\p{} are not part of the regex dialect.");
    const risk = regexRisk(pattern);
    if (risk) throw new A2uiFunctionError("INVALID_ARGUMENT", risk);
    const subject = text(value);
    if (subject.length > MAX_REGEX_INPUT) return false;
    try {
        return new RegExp(pattern, "u").test(subject);
    } catch {
        throw new A2uiFunctionError("INVALID_ARGUMENT", "The pattern is not a valid regular expression.");
    }
}

/** Tokens of a TR35 date pattern this renderer knows. */
const DATE_TOKEN = /'[^']*'|y{1,4}|M{1,4}|d{1,2}|E{1,4}|H{1,2}|h{1,2}|m{1,2}|s{1,2}|a/g;

function formatDate(input: unknown, pattern: string, locale: string): string {
    const date = input instanceof Date ? input : new Date(typeof input === "string" || typeof input === "number" ? input : Number.NaN);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n: number, width = 2) => String(n).padStart(width, "0");
    const hours12 = date.getHours() % 12 || 12;
    const intl = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(date);
    return pattern.replace(DATE_TOKEN, (token) => {
        if (token.startsWith("'")) return token.length === 2 ? "'" : token.slice(1, -1);
        switch (token) {
            case "yyyy": return pad(date.getFullYear(), 4);
            case "yyy": return pad(date.getFullYear(), 3);
            case "yy": return pad(date.getFullYear() % 100);
            case "y": return String(date.getFullYear());
            case "MMMM": return intl({ month: "long" });
            case "MMM": return intl({ month: "short" });
            case "MM": return pad(date.getMonth() + 1);
            case "M": return String(date.getMonth() + 1);
            case "dd": return pad(date.getDate());
            case "d": return String(date.getDate());
            case "EEEE": return intl({ weekday: "long" });
            case "EEE": case "EE": case "E": return intl({ weekday: "short" });
            case "HH": return pad(date.getHours());
            case "H": return String(date.getHours());
            case "hh": return pad(hours12);
            case "h": return String(hours12);
            case "mm": return pad(date.getMinutes());
            case "m": return String(date.getMinutes());
            case "ss": return pad(date.getSeconds());
            case "s": return String(date.getSeconds());
            case "a": return date.getHours() < 12 ? "AM" : "PM";
            default: return token;
        }
    });
}

function fraction(decimals: unknown): Intl.NumberFormatOptions {
    const places = num(decimals);
    return Number.isInteger(places) && places >= 0 && places <= 20 ? { minimumFractionDigits: places, maximumFractionDigits: places } : {};
}

/** One `@`, text on both sides, and a domain of non-empty labels with at least one dot. Splits instead of a regex, so the time is linear. */
function isEmail(value: string): boolean {
    if (value.length > 254 || /\s/.test(value)) return false;
    const parts = value.split("@");
    if (parts.length !== 2 || !parts[0]) return false;
    const labels = parts[1].split(".");
    return labels.length >= 2 && labels.every((label) => label.length > 0);
}

const BASIC: Record<string, A2uiFunction> = {
    required: ({ value }) => isGiven(value),
    regex: ({ value, pattern }) => testRegex(value, pattern),
    length: ({ value, min, max }) => {
        const size = [...text(value)].length;
        return (min === undefined || size >= num(min)) && (max === undefined || size <= num(max));
    },
    numeric: ({ value, min, max }) => {
        const n = num(value);
        return Number.isFinite(n) && (min === undefined || n >= num(min)) && (max === undefined || n <= num(max));
    },
    email: ({ value }) => isEmail(text(value)),
    and: ({ values }) => Array.isArray(values) && values.every(Boolean),
    or: ({ values }) => Array.isArray(values) && values.some(Boolean),
    not: ({ value }) => !value,
    formatString: ({ value }, context) => interpolate(text(value), context as EvalContext & { depth?: number }),
    formatNumber: ({ value, decimals, grouping }, context) => {
        const n = num(value);
        return Number.isFinite(n) ? new Intl.NumberFormat(context.locale, { ...fraction(decimals), useGrouping: grouping !== false }).format(n) : "";
    },
    formatCurrency: ({ value, currency, decimals, grouping }, context) => {
        const n = num(value);
        if (!Number.isFinite(n)) return "";
        try {
            return new Intl.NumberFormat(context.locale, { style: "currency", currency: text(currency) || "USD", ...fraction(decimals), useGrouping: grouping !== false }).format(n);
        } catch {
            throw new A2uiFunctionError("INVALID_ARGUMENT", `${text(currency)} is not a currency code.`);
        }
    },
    formatDate: ({ value, format }, context) => formatDate(value, text(format) || "yyyy-MM-dd", context.locale),
    pluralize: ({ value, ...forms }, context) => {
        const n = num(value);
        if (!Number.isFinite(n)) return text(forms.other);
        const category = new Intl.PluralRules(context.locale).select(n);
        return text(forms[category] ?? forms.other);
    },
    openUrl: ({ url }, context) => {
        if (!context.userActivated) throw new A2uiFunctionError("USER_ACTIVATION_REQUIRED", "openUrl only runs from something the user pressed.");
        const target = text(url);
        let parsed: URL;
        try {
            parsed = new URL(target);
        } catch {
            throw new A2uiFunctionError("INVALID_ARGUMENT", "openUrl needs an absolute URL.");
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new A2uiFunctionError("INVALID_ARGUMENT", "openUrl opens http and https only.");
        context.openUrl?.(parsed.href);
        return undefined;
    },
};

/**
 * `formatString`: `${/path}` · `${relative/path}` · `${name(arg:value, other:${/path})}`, `\${` for a literal `${`.
 * The expression is parsed here, so nothing in a template can reach beyond the catalog's functions and the data model.
 */
function interpolate(template: string, context: EvalContext & { depth?: number }): string {
    if (template.length > MAX_TEMPLATE) throw new A2uiFunctionError("INVALID_ARGUMENT", `A template is at most ${MAX_TEMPLATE} characters.`);
    if ((context.depth ?? 0) > MAX_DEPTH) throw new A2uiFunctionError("EXPRESSION_TOO_DEEP", "Templates are nested too deeply.");
    let out = "";
    for (let i = 0; i < template.length; i += 1) {
        if (template[i] === "\\" && template.startsWith("${", i + 1)) {
            out += "${";
            i += 2;
        } else if (template.startsWith("${", i)) {
            const end = matchingBrace(template, i + 2);
            if (end < 0) throw new A2uiFunctionError("INVALID_ARGUMENT", "A ${ in the template is never closed.");
            out += text(evalExpression(template.slice(i + 2, end).trim(), context));
            i = end;
        } else {
            out += template[i];
        }
    }
    return out;
}

/** Index of the `}` that closes the `${` opened just before `from`, skipping nested braces and quoted strings. */
function matchingBrace(source: string, from: number): number {
    let depth = 1;
    let quote = "";
    for (let i = from; i < source.length; i += 1) {
        const char = source[i];
        if (quote) {
            if (char === quote) quote = "";
        } else if (char === "'" || char === "\"") {
            quote = char;
        } else if (char === "{") {
            depth += 1;
        } else if (char === "}" && (depth -= 1) === 0) {
            return i;
        }
    }
    return -1;
}

function evalExpression(expression: string, context: EvalContext & { depth?: number }): unknown {
    const call = /^([A-Za-z_@][\w@]*)\(([\s\S]*)\)$/.exec(expression);
    const next = { ...context, depth: (context.depth ?? 0) + 1 };
    if (!call) return getAt(context.data, resolveTokens(expression, context.base));
    const rawArgs: Record<string, unknown> = {};
    for (const part of splitArgs(call[2])) {
        const colon = part.indexOf(":");
        if (colon <= 0) throw new A2uiFunctionError("INVALID_ARGUMENT", `Arguments are written name:value, got "${part}".`);
        rawArgs[part.slice(0, colon).trim()] = parseArg(part.slice(colon + 1).trim(), next);
    }
    return callFunction(call[1], rawArgs, next, next.depth);
}

/** Splits `a:1, b:${/x}, c:'x, y'` at the commas that are not inside a string or a `${}`. */
function splitArgs(source: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let quote = "";
    let start = 0;
    for (let i = 0; i < source.length; i += 1) {
        const char = source[i];
        if (quote) {
            if (char === quote) quote = "";
        } else if (char === "'" || char === "\"") {
            quote = char;
        } else if (char === "{" || char === "(") {
            depth += 1;
        } else if (char === "}" || char === ")") {
            depth -= 1;
        } else if (char === "," && depth === 0) {
            parts.push(source.slice(start, i));
            start = i + 1;
        }
    }
    if (source.slice(start).trim()) parts.push(source.slice(start));
    return parts.map((part) => part.trim()).filter(Boolean);
}

function parseArg(raw: string, context: EvalContext & { depth?: number }): unknown {
    const nested = /^\$\{([\s\S]*)\}$/.exec(raw);
    if (nested) return evalExpression(nested[1].trim(), context);
    if ((raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) || (raw.startsWith("\"") && raw.endsWith("\"") && raw.length >= 2)) return raw.slice(1, -1);
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (raw === "null") return null;
    const n = Number(raw);
    if (raw !== "" && Number.isFinite(n)) return n;
    return raw;
}
