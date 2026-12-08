/**
 * JSON Pointer (RFC 6901) on plain data, for a surface's data model.
 *
 * The model comes from an agent, so a path can be hostile: `__proto__`, `constructor` and `prototype` are refused as
 * keys everywhere, and nothing here ever touches the prototype chain.
 */

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

/** Splits a pointer. `""` and `"/"` are the whole document (no tokens). */
export function parsePointer(pointer: string): string[] {
    if (pointer === "" || pointer === "/") return [];
    if (!pointer.startsWith("/")) throw new Error(`Not an absolute JSON Pointer: ${pointer}`);
    return pointer.slice(1).split("/").map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** Builds a pointer from tokens, escaping `~` and `/`. */
export function formatPointer(tokens: readonly string[]): string {
    return tokens.length ? `/${tokens.map((token) => token.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}` : "/";
}

/**
 * Tokens of a path inside a scope. A path starting with `/` is absolute; any other is relative to `base`
 * (the list item a template is being drawn for). `..` is not supported on purpose, a template must not reach out of its item.
 */
export function resolveTokens(path: string, base: readonly string[] = []): string[] {
    if (path.startsWith("/") || path === "") return parsePointer(path);
    return [...base, ...path.split("/").filter((token) => token !== "" && token !== ".").map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"))];
}

const isContainer = (value: unknown): value is Record<string, unknown> | unknown[] => typeof value === "object" && value !== null;

function child(container: unknown, token: string): unknown {
    if (!isContainer(container) || FORBIDDEN.has(token)) return undefined;
    if (Array.isArray(container)) return /^(0|[1-9]\d*)$/.test(token) ? container[Number(token)] : undefined;
    return Object.prototype.hasOwnProperty.call(container, token) ? container[token] : undefined;
}

/** The value at the tokens, `undefined` when there is none. */
export function getAt(root: unknown, tokens: readonly string[]): unknown {
    let node = root;
    for (const token of tokens) {
        node = child(node, token);
        if (node === undefined) return undefined;
    }
    return node;
}

/**
 * Sets the value at the tokens and returns the new root. Objects on the way are created, an existing one is
 * changed in place (the model is owned by the store, nobody else holds it). `undefined` or `null` deletes the key,
 * which is how the spec says to remove one.
 *
 * @throws on a forbidden key, or when a path goes through something that is not an object or array
 */
export function setAt(root: unknown, tokens: readonly string[], value: unknown): unknown {
    if (tokens.length === 0) return value ?? {};
    for (const token of tokens) if (FORBIDDEN.has(token)) throw new Error(`Refused path key: ${token}`);
    const top: Record<string, unknown> | unknown[] = isContainer(root) ? root : {};
    let node: Record<string, unknown> | unknown[] = top;
    for (let i = 0; i < tokens.length - 1; i += 1) {
        const token = tokens[i];
        let next = child(node, token);
        if (!isContainer(next)) {
            if (next !== undefined && next !== null) throw new Error(`Cannot go through ${formatPointer(tokens.slice(0, i + 1))}: it holds a ${typeof next}.`);
            next = {};
            assign(node, token, next);
        }
        node = next as Record<string, unknown> | unknown[];
    }
    const last = tokens[tokens.length - 1];
    if (value === null || value === undefined) remove(node, last);
    else assign(node, last, value);
    return top;
}

function assign(node: Record<string, unknown> | unknown[], token: string, value: unknown): void {
    // checked here too, not only in setAt, so no caller can write a key that reaches the prototype
    if (token === "__proto__" || token === "constructor" || token === "prototype") throw new Error(`Refused path key: ${token}`);
    if (Array.isArray(node)) {
        if (token === "-") node.push(value);
        else if (/^(0|[1-9]\d*)$/.test(token) && Number(token) <= node.length) node[Number(token)] = value;
        else throw new Error(`Array index out of range: ${token}`);
    } else {
        node[token] = value;
    }
}

function remove(node: Record<string, unknown> | unknown[], token: string): void {
    if (token === "__proto__" || token === "constructor" || token === "prototype") return;
    if (Array.isArray(node)) {
        if (/^(0|[1-9]\d*)$/.test(token) && Number(token) < node.length) node.splice(Number(token), 1);
    } else {
        delete node[token];
    }
}

/** `true` when one pointer is the other or lies under it, so a change at one can touch a reader of the other. */
export function overlaps(a: readonly string[], b: readonly string[]): boolean {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return false;
    return true;
}
