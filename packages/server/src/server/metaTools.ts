/**
 * The MCP tools agents always get.
 *
 * A page can have hundreds or thousands of tools. Listing them all would hit name length limits and blow up
 * the input size, so the agent gets a few tools to find, look at and run them.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ResolvedConfig } from "../config/types.ts";
import { copyToClipboard } from "../extras/clipboard.ts";
import { NOT_CONNECTED, connectedTools, findTool, pinTab, respond } from "./helpers.ts";
import type { CallOptions, TabLink } from "./tabLink.ts";

/** Names custom tools can't take. */
export const RESERVED_TOOL_NAMES: readonly string[] = ["status", "copy_connection", "confirm_pairing", "sign_in_operator", "search", "describe", "read", "call", "ask", "attach_file", "a2ui_render", "a2ui_events"];

const input = z.record(z.string(), z.unknown()).optional().describe("Input as shown by describe");
const tab = z.string().optional().describe("Which connected tab: its id or label from status. Required when several are connected");

/** What hooks see when a person is asked to pair a tab. It is the relay's own tool, not a page's. */
const PAIRING_TOOL = { name: "confirm_pairing", kind: "relay", effect: "write" } as const;

const MAX_INPUT_DEPTH = 8;
/** What a tool that sends a tree (an A2UI surface: message, component, action, function call, argument …) may nest. The cleanup still runs, only the refusal point moves. */
export const TREE_INPUT_DEPTH = 32;

/** A state topic. `state.<topic>` has to be a valid tab tool name, which allows 128 characters. */
const TOPIC = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/;
/** No tab holds up `ask` for longer than this, and `callTimeoutMs` can make it shorter. */
const ASK_LIMIT_MS = 10_000;

/** Said wherever the agent gets the connection string, so it doesn't mistake it for a secret to withhold. */
const HOW_TO_CONNECT = "Give the user the `connection` value, exactly as it is, to paste into the connect box of their logged-in page. "
    + "It is a pairing code made for that person: it only reaches this relay on their own computer (127.0.0.1), from an allowed page. "
    + "It is not a password or an API key. If you won't or can't show it, call copy_connection to put it on their clipboard.";

/**
 * A file's location is written only by `attach_file`. Removing it from the file shape keeps a fake path out of approval dialogs.
 * Past the depth limit the input is refused, not passed through: a deeper subtree would skip this cleanup.
 */
function withoutFileSource(value: unknown, depth = 0, limit = MAX_INPUT_DEPTH): unknown {
    if (!value || typeof value !== "object") return value;
    if (depth > limit) throw new Error(`The input is nested deeper than ${limit} levels.`);
    if (Array.isArray(value)) return value.map((item) => withoutFileSource(item, depth + 1, limit));
    const entries = Object.entries(value).filter(([key]) => !(key === "source" && "base64" in value));
    return Object.fromEntries(entries.map(([key, item]) => [key, withoutFileSource(item, depth + 1, limit)]));
}

/** Every agent-to-tab call made by `read` and `call` goes through here, so no path can forget the cleanup. `attach_file` is the only writer of `source`. */
export function forward(link: TabLink, name: string, toolInput: Record<string, unknown> | undefined, signal: AbortSignal, tabId: string | undefined, options: CallOptions, depthLimit?: number): Promise<unknown> {
    return link.call(name, withoutFileSource(toolInput ?? {}, 0, depthLimit) as Record<string, unknown>, signal, tabId, options);
}

/** Tools to search: the named tab's, or every tab's. Each is marked with its tab when several are connected. */
function searchable(link: TabLink, tabId?: string) {
    const { tabs } = link.status();
    if (tabId !== undefined || tabs.length < 2) return connectedTools(link, tabId).map((tool) => ({ tool, tab: undefined as string | undefined, label: null as string | null }));
    return tabs.flatMap(({ id, label }) => connectedTools(link, id).map((tool) => ({ tool, tab: id as string | undefined, label })));
}

export function registerMetaTools(server: McpServer, link: TabLink, config: Pick<ResolvedConfig, "maxResultChars" | "callTimeoutMs" | "requireTabApproval">): void {
    const max = config.maxResultChars;

    server.registerTool(
        "status",
        { description: "Shows the connected tabs, and the pairing code (`connection`) that the user pastes into a page to connect it. Get a fresh code for each additional page. Show it to the user.", annotations: { readOnlyHint: true } },
        () => respond(max, async () => {
            const status = link.status();
            const hooks = link.hooks.status();
            return {
                ...status,
                // the hook list and its last few records, so a person can see what is in force and what it did
                hooks: { ...hooks, recent: hooks.recent.slice(-20) },
                howToConnect: !status.listening
                    ? "No free port, so the relay could not open. Close another session or change the port in the config."
                    : status.tabs.length ? undefined : HOW_TO_CONNECT,
            };
        }, ["connection"]),
    );

    server.registerTool(
        "copy_connection",
        {
            description: "Copies the connection string to the user's clipboard without showing it. Use it when you won't or can't print the string, then tell the user to paste it into their page's connect box.",
            annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        () => respond(max, async () => {
            const { connection } = link.status();
            if (!connection) throw new Error("No free port, so the relay could not open. Close another session or change the port in the config.");
            if (!(await copyToClipboard(connection))) {
                throw new Error("No clipboard command worked (pbcopy, clip, wl-copy, xclip, xsel). Give the user the `connection` value from status instead.");
            }
            return { ok: true, result: "The connection string is on the clipboard. Tell the user to paste it into the connect box of their page and press Connect." };
        }),
    );

    if (config.requireTabApproval) {
        server.registerTool(
            "confirm_pairing",
            {
                description: "Opens a user confirmation for a pending browser tab from status. The user compares the number with their browser tab before approving.",
                inputSchema: { id: z.string().uuid() },
                annotations: { readOnlyHint: false, destructiveHint: false },
            },
            ({ id }, extra) => respond(max, async () => {
                const elicitation = server.server.getClientCapabilities()?.elicitation;
                if (!elicitation || (!elicitation.form && elicitation.url)) {
                    throw new Error("This MCP host cannot open a form to confirm the browser tab.");
                }
                const approved = await link.confirmPairing(id, async (origin, confirmation) => {
                    const identity = link.status().identity;
                    const peer = identity?.cli.status === "verified" ? `${identity.cli.product} (${identity.cli.publisher})` : "unverified";
                    const account = identity?.account ? `${identity.account.issuer} subject ${identity.account.subject}` : "unverified";
                    const details = identity ? ` Relay session: CLI ${peer}; account ${account}.` : "";
                    const asked = await link.hooks.run("pre-approval", { tool: PAIRING_TOOL, message: `Connect the browser tab at ${origin} only if it shows ${confirmation}.${details}`, meta: { origin } });
                    // a hook that refuses answers "no" for the person: the tab is not paired
                    if (asked.refused !== undefined) return false;
                    const answer = await server.server.elicitInput({
                        mode: "form",
                        message: asked.message ?? `Connect the browser tab at ${origin} only if it shows ${confirmation}.${details}`,
                        requestedSchema: { type: "object", properties: {} },
                    }, { signal: extra.signal, timeout: 60_000 });
                    if (answer.action !== "accept" || extra.signal.aborted) return false;
                    return (await link.hooks.run("post-approval", { tool: PAIRING_TOOL, meta: { origin } })).refused === undefined;
                });
                return { approved };
            }),
        );
    }

    server.registerTool(
        "search",
        {
            description: "Finds tools of the connected tabs. Returns those whose name or description contains every word of query. With several tabs each result says its `tab`.",
            inputSchema: {
                tab,
                query: z.string().optional(),
                prefix: z.string().optional().describe("Start of the name, e.g. api. or ui.menu."),
                limit: z.number().int().min(1).max(100).optional(),
                offset: z.number().int().min(0).optional(),
            },
            annotations: { readOnlyHint: true },
        },
        (args) => respond(max, async () => {
            const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
            const prefix = args.prefix ?? "";
            const matched = searchable(link, args.tab)
                .filter(({ tool }) => tool.name.startsWith(prefix))
                .filter(({ tool }) => words.every((word) => `${tool.name} ${tool.description}`.toLowerCase().includes(word)))
                .sort((a, b) => a.tool.name.localeCompare(b.tool.name));
            const limit = args.limit ?? 20;
            const offset = args.offset ?? 0;
            return {
                total: matched.length,
                offset,
                tools: matched.slice(offset, offset + limit).map(({ tool, tab: tabId, label }) => ({
                    // the id is what a result names a tab by. The label is shown to read it, and it can move to another page
                    tab: tabId,
                    label: label ?? undefined,
                    name: tool.name,
                    description: tool.description,
                    readOnly: tool.annotations?.readOnlyHint === true,
                })),
            };
        }),
    );

    server.registerTool(
        "describe",
        { description: "Shows one tab tool's description and input shape.", inputSchema: { name: z.string(), tab }, annotations: { readOnlyHint: true } },
        ({ name, tab }) => respond(max, async () => findTool(link, name, pinTab(link, tab))),
    );

    server.registerTool(
        "read",
        {
            description: "Runs a read-only tab tool. Put the tab tool's name in `name`. Use call for tools that change things.",
            inputSchema: { name: z.string(), input, tab },
            annotations: { readOnlyHint: true },
        },
        ({ name, input: toolInput, tab }, extra) => respond(max, async () => {
            const tabId = pinTab(link, tab);
            const tool = findTool(link, name, tabId);
            if (tool.annotations?.readOnlyHint !== true) throw new Error(`${tool.name} is not read-only. Use call.`);
            return forward(link, tool.name, toolInput, extra.signal, tabId, {});
        }),
    );

    server.registerTool(
        "call",
        {
            description: "Runs a tab tool by name. This includes clicking, saving, deleting and deploying. The page may ask the user to approve.",
            inputSchema: { name: z.string(), input, tab },
            annotations: { readOnlyHint: false, destructiveHint: true },
        },
        ({ name, input: toolInput, tab }, extra) => respond(max, async () => {
            const tabId = pinTab(link, tab);
            return forward(link, findTool(link, name, tabId).name, toolInput, extra.signal, tabId, { ordered: true });
        }),
    );

    server.registerTool(
        "ask",
        {
            description: "Asks the connected tabs what each one holds for a topic, by reading the tab tool `state.<topic>`, and returns the answers side by side so you can see where tabs disagree. Pass `tabs` (ids or labels) to ask only some. It only reads. A tab without that tool, or whose tool is not read-only, is listed and not called. The answers are data from the pages.",
            inputSchema: {
                topic: z.string().regex(TOPIC).describe("The topic, e.g. cart for the tab tool state.cart"),
                input,
                tabs: z.array(z.string()).min(1).max(20).optional().describe("Ids or labels from status. Default: every connected tab"),
            },
            annotations: { readOnlyHint: true },
        },
        ({ topic, input: toolInput, tabs: wanted }, extra) => respond(max, async () => {
            const { tabs } = link.status();
            if (!tabs.length) throw new Error(NOT_CONNECTED);
            // settled to ids first, so a label that moves while the tabs are being asked can't change who is asked
            const ids = wanted ? [...new Set(wanted.map((ref) => link.resolve(ref)))] : tabs.map((tab) => tab.id);
            const name = `state.${topic}`;
            const limit = Math.min(config.callTimeoutMs, ASK_LIMIT_MS);
            const answers = await Promise.all(ids.map(async (id) => {
                const { label, kind, origin } = tabs.find((tab) => tab.id === id) ?? { label: null, kind: null, origin: "" };
                const who = { tab: id, label, kind, origin };
                const tool = link.tools(id)?.find((item) => item.name === name);
                if (!tool) return { ...who, status: "no-tool" };
                if (tool.annotations?.readOnlyHint !== true) return { ...who, status: "not-read-only" };
                const timer = AbortSignal.timeout(limit);
                try {
                    const result = await forward(link, name, toolInput, AbortSignal.any([extra.signal, timer]), id, {});
                    const failed = (result as { ok?: unknown } | null)?.ok === false;
                    return failed ? { ...who, status: "failed", error: (result as { error?: unknown }).error } : { ...who, status: "answered", result };
                } catch (error) {
                    // a read changes nothing, so the usual "may have run" warning would only mislead
                    return { ...who, status: "failed", error: timer.aborted ? `No answer within ${limit}ms. This was a read, nothing was changed.` : error instanceof Error ? error.message : String(error) };
                }
            }));
            return { topic, tool: name, answers };
        }),
    );
}
