/**
 * Puts the relay together: the MCP server (stdio to the agent) and the tab link (WebSocket to the page).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createAuth, type Principal } from "../auth/index.ts";
import type { CliIdentity } from "@webmcp-gate/protocol";
import type { AccountProvider } from "../auth/identity/account.ts";
import type { ResolvedConfig } from "../config/types.ts";
import { registerA2ui } from "../extras/a2ui.ts";
import { registerAttachFile, resolveAttachFile } from "../extras/attachFile.ts";
import { HookConfigError, configureRelayHooks, createCoreRuntime } from "./hooks.ts";
import { RESERVED_TOOL_NAMES, registerMetaTools } from "./metaTools.ts";
import { TabLink } from "./tabLink.ts";

declare const __WEBMCP_GATE_VERSION__: string;
/** Set by the build, `0.0.0` when run from source. */
export const VERSION = typeof __WEBMCP_GATE_VERSION__ === "string" ? __WEBMCP_GATE_VERSION__ : "0.0.0";

export interface Bridge {
    server: McpServer;
    link: TabLink;
    /** Who is on the agent side. Over stdio that is whoever started the process. */
    agent: Principal;
    /** Problems that did not stop the relay (a custom tool or extra that failed to register). */
    warnings: string[];
}

/** `server` for the config's `tools` hook. Reserved names fail with a clear message instead of a bare "already registered". */
function guardNames(server: McpServer): McpServer {
    return new Proxy(server, {
        get(target, key) {
            if (key !== "registerTool") return Reflect.get(target, key, target) as unknown;
            return (name: string, ...rest: unknown[]) => {
                if (RESERVED_TOOL_NAMES.includes(name)) throw new Error(`The tool name "${name}" is reserved by webmcp-gate.`);
                return (target.registerTool as (...args: unknown[]) => unknown)(name, ...rest);
            };
        },
    });
}

export async function createBridge(config: ResolvedConfig, identity?: { cli: CliIdentity; account?: AccountProvider }): Promise<Bridge> {
    // the agent leg is stdio, where the process boundary is the check
    const agentAuth = createAuth("process", "stdio");
    const agent = await agentAuth.verifier.verify({ scheme: "process", value: "", context: {} });
    if (!agent.ok) throw new Error(`The agent was refused: ${agent.failure.reason}`);
    // settled before the server exists, so a "tool is off" reason can go into the instructions the agent reads
    const attach = config.extras.attachFile ? await resolveAttachFile(config.extras.attachFile, config.source, true) : null;
    const attachWarning = attach && !attach.ok ? attach.warning : null;
    const notice = [config.notice, attachWarning].filter(Boolean).join(" ") || null;
    const hooks = createCoreRuntime();
    const link = new TabLink({ ...config, notice }, identity && (() => ({ version: 1, cli: identity.cli, account: identity.account?.current() })), Boolean(identity?.account), hooks);
    const warnings = link.warnings;
    try {
        warnings.push(...(await configureRelayHooks(hooks, config)));
    } catch (error) {
        // a rule that could never fire is not applied and says so loudly; the relay itself keeps running (a config problem never stops it)
        if (!(error instanceof HookConfigError)) throw error;
        warnings.push(`ERROR in the hook config, nothing after it was applied: ${error.message}`);
    }
    if (attachWarning) warnings.push(attachWarning);
    const instructions = [
        config.instructions,
        config.requireTabApproval ? "When status lists pendingPairings, use confirm_pairing to open the user confirmation for the intended tab." : null,
        config.extras.a2ui ? "A2UI is on: to show the user a form, a choice or cards, use a2ui_render, and read what they did with a2ui_events. The page has to be an A2UI renderer (it has the tab tool a2ui.apply)." : null,
        notice ? `Setup problem: ${notice}` : null,
    ].filter(Boolean).join("\n\n");
    const server = new McpServer(
        { name: config.name, version: VERSION },
        // the agent may never call status, so a setup problem goes where it will see it
        { instructions },
    );
    // a hook that wants a person's approval asks through the same form the pairing confirmation uses
    link.setApprover(async (message, signal) => {
        const elicitation = server.server.getClientCapabilities()?.elicitation;
        if (!elicitation || (!elicitation.form && elicitation.url)) return false;
        const answer = await server.server.elicitInput({ mode: "form", message, requestedSchema: { type: "object", properties: {} } }, { signal, timeout: 60_000 });
        return answer.action === "accept" && !signal?.aborted;
    });
    registerMetaTools(server, link, config);
    if (config.extras.a2ui) registerA2ui(server, link, config);
    const account = identity?.account;
    if (account) server.registerTool("sign_in_operator", {
        description: "Start account verification with the configured issuer for this relay. Give the URL to the operator to open in their own browser.",
    }, async () => ({ content: [{ type: "text", text: await account.begin() }] }));
    if (attach?.ok) registerAttachFile(server, link, attach.setup, config);
    if (config.tools) {
        try {
            await config.tools(guardNames(server), link.api(), z);
        } catch (error) {
            // tools registered before the error stay
            warnings.push(`Config tools failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return { server, link, agent: agent.principal, warnings };
}
