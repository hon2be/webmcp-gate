/**
 * The shape of `webmcp-gate.config.ts`.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import type { AttachFileOptions } from "../extras/attachFile.ts";
import type { TabTool } from "@webmcp-gate/protocol";

/** One connected tab. */
export interface TabStatus {
    /** Pass it as `tab` to say which window a call is for. */
    id: string;
    title: string;
    url: string;
    toolCount: number;
}

/** Connection state, as `status` reports it. */
export interface BridgeStatus {
    listening: boolean;
    connection: string | null;
    /** The only connected tab, `null` when none or several are. */
    tab: TabStatus | null;
    /** Every connected tab. */
    tabs: TabStatus[];
    origins: string[];
    /** Config file in use, `null` for defaults. */
    config: string | null;
    /** Why the config was not applied, if it wasn't. */
    notice: string | null;
    /** Custom tools or extras that failed to register. The relay still runs with the rest. */
    warnings: string[];
}

/** What custom tools get to reach the tab with. */
export interface BridgeApi {
    /** Runs a tab tool. Rejects when no tab is connected, the tool is gone, or the call times out. `tab` is needed when several tabs are connected. */
    call(name: string, input?: Record<string, unknown>, signal?: AbortSignal, tab?: string): Promise<unknown>;
    /** A tab's tools, `null` when no tab is connected. `tab` is needed when several are. */
    tools(tab?: string): TabTool[] | null;
    status(): BridgeStatus;
}

export interface Config {
    /** Server name agents see. Keep it short, Claude Code prefixes tool names with it (64 char limit). */
    name?: string;
    /** Page origins allowed to connect. Replaces the defaults. */
    origins?: string[];
    /** Extra guidance for the agent (what the tab's tool names mean, how to use them). */
    instructions?: string;
    /** First port to try. The next one is used when it is taken (one relay per agent session). */
    port?: number;
    /** How many ports to try. */
    portRange?: number;
    /** Time limit of one tool call, approval time included. */
    callTimeoutMs?: number;
    /** Results longer than this are cut. */
    maxResultChars?: number;
    /** Built-in optional tools. A key turns it on. */
    extras?: { attachFile?: AttachFileOptions };
    /** Registers your own MCP tools, same as any MCP server (`server.registerTool`). `z` is the bundled zod. */
    tools?: (server: McpServer, bridge: BridgeApi, z: typeof import("zod").z) => void | Promise<void>;
}

/** Config with every default filled in. */
export interface ResolvedConfig {
    name: string;
    origins: string[];
    instructions: string;
    port: number;
    portRange: number;
    callTimeoutMs: number;
    maxResultChars: number;
    extras: NonNullable<Config["extras"]>;
    tools: Config["tools"];
    /** Config file in use. */
    source: string | null;
    /** Why the config file was ignored, shown by `status`. */
    notice: string | null;
}
