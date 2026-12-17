/**
 * Shared by the built-in tools: tab tool lookup and MCP result shaping.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { TabTool } from "@webmcp-gate/protocol";
import { gateMasker } from "./hooks.ts";
import type { TabLink } from "./tabLink.ts";

export const NOT_CONNECTED = "No tab is connected. Call status and give the user the connection string to paste into the page, or call copy_connection.";

/**
 * Settles which tab a tool call means, once, and returns its id. With no tab connected the argument comes back as it is,
 * so the usual "not connected" message is what the caller reports. A label can move to another page while the call is
 * under way (the page that held it leaves, another claims it), an id can't.
 */
export function pinTab(link: TabLink, tab?: string): string | undefined {
    return link.status().tabs.length ? link.resolve(tab) : tab;
}

export function connectedTools(link: TabLink, tab?: string): TabTool[] {
    const tools = link.tools(tab);
    if (!tools) throw new Error(NOT_CONNECTED);
    return tools;
}

export function findTool(link: TabLink, name: string, tab?: string): TabTool {
    const tool = connectedTools(link, tab).find((item) => item.name === name);
    if (!tool) throw new Error(`The page has no tool named ${name} right now. Use search again.`);
    return tool;
}

/** Errors are text from many places (a tab, a hook, the OS). A secret in one never goes out. */
export function errorResult(message: string): CallToolResult {
    return { isError: true, content: [{ type: "text", text: gateMasker.maskTextSafe(message) }] };
}

/**
 * JSON text result. Tab tools report failure as `{ ok: false }`, which becomes an MCP error.
 * The value is masked first and then turned into text, so the text is still valid JSON. `keep` names top-level fields
 * that are returned as they are (only `status` uses it, for the connection string the user has to paste into their page).
 */
export function textResult(value: unknown, maxChars: number, keep: readonly string[] = []): CallToolResult {
    const kept = keep.length && value && typeof value === "object" ? Object.fromEntries(keep.filter((key) => key in value).map((key) => [key, (value as Record<string, unknown>)[key]])) : {};
    const masked = gateMasker.maskValueSafe(value ?? null);
    const safe = Object.keys(kept).length && masked && typeof masked === "object" ? { ...(masked as Record<string, unknown>), ...kept } : masked;
    const json = JSON.stringify(safe ?? null);
    const text = json.length > maxChars ? `${json.slice(0, maxChars)}…(first ${maxChars} of ${json.length} chars. Narrow the query and retry)` : json;
    return { isError: (safe as { ok?: unknown } | null)?.ok === false, content: [{ type: "text", text }] };
}

/** Runs the work and turns a throw into an error result. `keep` is passed on to `textResult`. */
export async function respond(maxChars: number, work: () => Promise<unknown>, keep: readonly string[] = []): Promise<CallToolResult> {
    try {
        return textResult(await work(), maxChars, keep);
    } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
    }
}
