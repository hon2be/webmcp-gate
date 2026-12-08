/**
 * Shared by the built-in tools: tab tool lookup and MCP result shaping.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { TabTool } from "@webmcp-gate/protocol";
import { UnknownOutcomeError, type TabLink } from "./tabLink.ts";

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

export function errorResult(message: string): CallToolResult {
    return { isError: true, content: [{ type: "text", text: message }] };
}

/** JSON text result. Tab tools report failure as `{ ok: false }`, which becomes an MCP error. */
export function textResult(value: unknown, maxChars: number): CallToolResult {
    const json = JSON.stringify(value ?? null);
    const text = json.length > maxChars ? `${json.slice(0, maxChars)}…(first ${maxChars} of ${json.length} chars. Narrow the query and retry)` : json;
    return { isError: (value as { ok?: unknown } | null)?.ok === false, content: [{ type: "text", text }] };
}

/** Runs the work and turns a throw into an error result. */
export async function respond(maxChars: number, work: () => Promise<unknown>): Promise<CallToolResult> {
    try {
        return textResult(await work(), maxChars);
    } catch (error) {
        if (error instanceof UnknownOutcomeError) {
            return { ...errorResult(error.message), structuredContent: { status: "unknown", jobHash: error.jobHash, retryable: false } };
        }
        return errorResult(error instanceof Error ? error.message : String(error));
    }
}
