/**
 * The origin check is the first gate to the relay, so what counts as an origin is strict and shared by the
 * config file and `WEBMCP_GATE_ORIGINS`.
 */

/**
 * Normalizes one allowed origin, or `null` if it isn't a plain `http(s)://host[:port]`.
 * No wildcards, and no `null` origin (`data:` URLs parse to the string "null", which is what sandboxed iframes
 * and `file://` pages send, so it would let them in). A path, query or credentials are refused, not silently dropped.
 */
export function parseOrigin(value: string): string | null {
    if (value.includes("*")) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
    return url.origin;
}
