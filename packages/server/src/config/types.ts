/**
 * The shape of `webmcp-gate.config.ts`.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import type { A2uiOptions } from "../extras/a2ui.ts";
import type { AttachFileOptions } from "../extras/attachFile.ts";
import type { TabTool } from "@webmcp-gate/protocol";
import type { HookConfig } from "@webmcp-gate/hooks";
import type { HookHelpers, HookRegistry } from "../server/hooks.ts";

/** One connected tab. */
export interface TabStatus {
    /** A UUID the relay made up, so it never repeats. Pass it as `tab`, or pass `label` instead. */
    id: string;
    /** The origin the relay saw on the socket. The page can't fake it, unlike `title` and `url`. */
    origin: string;
    /** What the page says it is, `null` when it didn't say. A claim by the page, checked for shape only. */
    kind: string | null;
    /** The name the page gave itself, unique among the connected tabs. Also works as `tab`. A claim by the page. */
    label: string | null;
    /** The page's own report. */
    title: string;
    /** The page's own report. */
    url: string;
    toolCount: number;
}

/** Connection state, as `status` reports it. */
export interface BridgeStatus {
    identity?: import("@webmcp-gate/protocol").SessionIdentity;
    listening: boolean;
    connection: string | null;
    /** The only connected tab, `null` when none or several are. */
    tab: TabStatus | null;
    /** Every connected tab. */
    tabs: TabStatus[];
    pendingPairings?: { id: string; origin: string }[];
    origins: string[];
    /** Config file in use, `null` for defaults. */
    config: string | null;
    /** Why the config was not applied, if it wasn't. */
    notice: string | null;
    /** Custom tools or extras that failed to register. The relay still runs with the rest. */
    warnings: string[];
    /** The lifecycle hooks in force (names, stages, whether they are core) and the last few records. Values are masked. */
    hooks?: import("@webmcp-gate/hooks").HookStatus;
}

/** What custom tools get to reach the tab with. */
export interface BridgeApi {
    /** Runs a tab tool. Rejects when no tab is connected, the tool is gone, or the call times out. `tab` is needed when several tabs are connected. With `options.ordered` the call waits for earlier ordered calls on the same tab (one at a time, in order), use it for calls that change things. */
    call(name: string, input?: Record<string, unknown>, signal?: AbortSignal, tab?: string, options?: { ordered?: boolean }): Promise<unknown>;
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
    /** Page kinds allowed to connect. When set, a tab must declare one of these as its `kind` or it is refused. */
    kinds?: string[];
    requireTabApproval?: boolean;
    /**
     * What a `call` waits for before it runs: `tab` (default) the calls on the same tab, `origin` the calls on any tab of
     * the same origin, `relay` every call. Use `origin` or `relay` when tabs share state, such as one backend. `read` never waits.
     */
    ordering?: "tab" | "origin" | "relay";
    /** Time limit of one tool call, approval time included. */
    callTimeoutMs?: number;
    /** Results longer than this are cut. */
    maxResultChars?: number;
    /** Built-in optional tools. A key turns it on. */
    extras?: { attachFile?: AttachFileOptions; a2ui?: A2uiOptions };
    /** Registers your own MCP tools, same as any MCP server (`server.registerTool`). `z` is the bundled zod. */
    tools?: (server: McpServer, bridge: BridgeApi, z: typeof import("zod").z) => void | Promise<void>;
    /**
     * Lifecycle rules, no code needed: refuse a tool, only record it, or hide it. Rules and hooks can only make a call stricter.
     * They are part of this file, so they run only after `webmcp-gate trust`, like everything else in it.
     */
    hooks?: HookConfig;
    /**
     * Adds your own hooks in code, like `tools` does for tools. A config file can't import, so the helpers (`refuse`, `approve`,
     * `replace`, `proceed`, `mask`) come as the second argument. The core hooks (masking of results and approval texts) can't be switched off.
     */
    registerHooks?: (hooks: HookRegistry, helpers: HookHelpers) => void | Promise<void>;
}

/** Config with every default filled in. */
export interface ResolvedConfig {
    name: string;
    origins: string[];
    instructions: string;
    port: number;
    portRange: number;
    kinds: string[] | undefined;
    pinnedTransport?: string;
    tls?: { certPath: string; keyPath: string };
    requireTabApproval: boolean;
    ordering: NonNullable<Config["ordering"]>;
    callTimeoutMs: number;
    maxResultChars: number;
    extras: NonNullable<Config["extras"]>;
    tools: Config["tools"];
    hooks: Config["hooks"];
    registerHooks: Config["registerHooks"];
    /** Config file in use. */
    source: string | null;
    /** Why the config file was ignored, shown by `status`. */
    notice: string | null;
}
