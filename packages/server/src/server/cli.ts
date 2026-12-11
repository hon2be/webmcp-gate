/**
 * `webmcp-gate` command. With no command it serves, which is what the plugin runs.
 * stdout belongs to MCP while serving, so every log goes to stderr.
 */
import { MacStdioVerifier } from "../auth/identity/cli.ts";
import { OidcAccountProvider } from "../auth/identity/account.ts";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { planAppConfig, writeAppConfig, type AppOptions } from "../config/appConfig.ts";
import { findConfig, loadConfig } from "../config/load.ts";
import { resolveAttachFile } from "../extras/attachFile.ts";
import { hashFile, isTrusted, trust } from "../config/trust.ts";
import { VERSION, createBridge } from "./createBridge.ts";
import { gateMasker } from "./hooks.ts";
import { TabLink } from "./tabLink.ts";

const HELP = `webmcp-gate ${VERSION}

Usage: webmcp-gate [command]

  serve                   Run the relay (default, what the plugin runs)
  init [--mjs]            Create webmcp-gate.config.ts (or .mjs) here and trust it
  trust [path]            Approve a config file so the relay loads it (people only)
  check                   Show the resolved config and whether a port is free
  install claude|codex|all [--origin <url>]... [--attach <dir>] [--source <src>] [--dry-run]
                          Add the marketplace and install or update the plugin. With --origin or --attach it
                          also writes ~/webmcp-gate.config.mjs with those values and trusts it
  help                    This text
`;

const TS_TEMPLATE = `import type { Config } from "@webmcp-gate/server";

export default {
    name: "my-app",
    // pages allowed to connect, list your dev and staging origins here
    origins: ["http://localhost:3000"],
    // tell the agent what your page's tool names mean
    instructions: "app.* are tab tool names. Pass them as \`name\` to read or call.",

    // your own MCP tools, same as any MCP server (z is zod, no import needed)
    // tools(server, bridge, z) {
    //     server.registerTool(
    //         "list_items",
    //         { description: "Lists items", inputSchema: { keyword: z.string().optional() }, annotations: { readOnlyHint: true } },
    //         async ({ keyword }) => ({ content: [{ type: "text", text: JSON.stringify(await bridge.call("app.items.list", { keyword })) }] }),
    //     );
    // },
} satisfies Config;
`;

const MJS_TEMPLATE = `/** @type {import("@webmcp-gate/server").Config} */
export default {
    name: "my-app",
    // pages allowed to connect, list your dev and staging origins here
    origins: ["http://localhost:3000"],
    // tell the agent what your page's tool names mean
    instructions: "app.* are tab tool names. Pass them as \`name\` to read or call.",

    // tools(server, bridge, z) { server.registerTool(...) },
};
`;

const log = (text: string) => console.error(gateMasker.maskTextSafe(text));
const out = (text: string) => console.log(text);

async function serve(): Promise<void> {
    const config = await loadConfig();
    const helper = process.env.WEBMCP_GATE_CLI_VERIFIER;
    const issuer = process.env.WEBMCP_GATE_OIDC_ISSUER;
    const oidcClient = process.env.WEBMCP_GATE_OIDC_CLIENT_ID;
    const openAIClient = process.env.WEBMCP_GATE_OPENAI_CLIENT_ID;
    if ((issuer !== undefined || oidcClient !== undefined) && (!issuer || !oidcClient || openAIClient !== undefined)) {
        throw new Error("Configure one OIDC issuer and client ID, or the OpenAI client ID.");
    }
    const clientId = oidcClient ?? openAIClient;
    const callbackPort = Number((issuer ? process.env.WEBMCP_GATE_OIDC_CALLBACK_PORT : process.env.WEBMCP_GATE_OPENAI_CALLBACK_PORT) ?? 8765);
    if (clientId && (!Number.isInteger(callbackPort) || callbackPort < 1024 || callbackPort > 65535)) throw new Error("Invalid account callback port.");
    const cli = helper ? await new MacStdioVerifier(helper).verify() : { status: "unverified" as const };
    if (helper !== undefined && cli.status !== "verified") throw new Error("Cannot verify the signed CLI and both stdio endpoints.");
    const account = clientId ? new OidcAccountProvider(clientId, callbackPort, issuer) : undefined;
    if (helper || account) {
        if (!config.tls && !config.pinnedTransport) throw new Error("Session identity requires WSS or pinned WebTransport for the browser connection.");
        config.requireTabApproval = true;
    }
    const bridge = await createBridge(config, (helper || account) ? { cli, account } : undefined);
    for (const warning of bridge.warnings) log(`[webmcp-gate] ${warning}`);
    const listening = await bridge.link.start();
    log(listening ? "[webmcp-gate] waiting for a tab" : "[webmcp-gate] no free port");
    const shutdown = () => {
        account?.close();
        bridge.link.close();
        process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    // when the agent goes away, free the port and exit with it
    process.stdin.on("close", shutdown);
    await bridge.server.connect(new StdioServerTransport());
}

async function init(args: string[]): Promise<number> {
    const mjs = args.includes("--mjs") || !process.features.typescript;
    const path = resolve(process.cwd(), mjs ? "webmcp-gate.config.mjs" : "webmcp-gate.config.ts");
    const existing = await findConfig(process.cwd(), {});
    if (existing && dirname(existing) === dirname(path)) {
        log(`A config already exists: ${existing}`);
        return 1;
    }
    await writeFile(path, mjs ? MJS_TEMPLATE : TS_TEMPLATE, { flag: "wx" });
    // the file was just written by the person running this, so it is trusted right away
    await trust(path);
    out(`Created and trusted ${path}`);
    return 0;
}

async function trustCommand(args: string[]): Promise<number> {
    const path = args[0] ? resolve(args[0]) : await findConfig();
    if (!path || !(await stat(path).then((info) => info.isFile(), () => false))) {
        log(path ? `No such file: ${path}` : "No webmcp-gate.config.* found here or above. Pass a path.");
        return 1;
    }
    out(`Trusted ${path}\nsha256 ${await trust(path)}`);
    return 0;
}

async function check(): Promise<number> {
    const config = await loadConfig();
    const found = await findConfig();
    const link = new TabLink(config);
    const listening = await link.start();
    link.close();
    const attach = config.extras.attachFile ? await resolveAttachFile(config.extras.attachFile, config.source) : null;
    out([
        `name:     ${config.name}`,
        `config:   ${config.source ?? "(none, defaults)"}`,
        `found:    ${found ?? "(no config file)"}${found ? ((await isTrusted(found)) ? " [trusted]" : " [NOT trusted]") : ""}${found ? ` sha256 ${(await hashFile(found).catch(() => "?")).slice(0, 12)}` : ""}`,
        `origins:  ${config.origins.join(", ")}`,
        `ports:    ${config.port}-${config.port + config.portRange - 1} (${listening ? "a free port exists" : "all taken"})`,
        `timeout:  ${config.callTimeoutMs}ms`,
        `attach:   ${attach ? (attach.ok ? `on, folder ${attach.setup.dir}` : attach.warning) : "(not configured)"}`,
        `tools():  ${config.tools ? "yes" : "no"}`,
        `hooks:    ${config.hooks?.rules?.length ?? 0} rule(s), ${config.hooks?.disable?.length ?? 0} disabled, registerHooks ${config.registerHooks ? "yes" : "no"} (core masking is always on)`,
        config.notice ? `notice:   ${config.notice}` : "notice:   (none)",
    ].join("\n"));
    return config.notice || (attach && !attach.ok) || !listening ? 1 : 0;
}

declare const __WEBMCP_GATE_ROOT_REL__: string;

/** Package root when run from a checkout, so the marketplace can be added by path. */
function defaultSource(): string {
    // the build sets the bundle-to-root path from layout.mjs, from source the root is two levels up
    const root = join(dirname(fileURLToPath(import.meta.url)), typeof __WEBMCP_GATE_ROOT_REL__ === "string" ? __WEBMCP_GATE_ROOT_REL__ : "../..");
    return existsSync(join(root, ".git")) ? root : "hon2be/webmcp-gate";
}

function runCommand(command: string, args: string[], dryRun: boolean): boolean {
    out(`$ ${[command, ...args].join(" ")}`);
    if (dryRun) return true;
    const result = spawnSync(command, args, { stdio: "inherit" });
    if (result.error) {
        log(`Skipped: ${command} is not available (${result.error.message}).`);
        return false;
    }
    return result.status === 0;
}

const INSTALL_USAGE = "Usage: webmcp-gate install claude|codex|all [--origin <url>]... [--attach <dir>] [--source <src>] [--dry-run]";

interface InstallArgs extends AppOptions {
    target: "claude" | "codex" | "all";
    source?: string;
    dryRun: boolean;
}

/** @throws with what was wrong */
function parseInstall(args: string[]): InstallArgs {
    const parsed: { origins: string[]; targets: string[]; attachDir?: string; source?: string; dryRun: boolean } = { origins: [], targets: [], dryRun: false };
    for (let i = 0; i < args.length; i += 1) {
        const name = args[i]!;
        if (name === "--dry-run") parsed.dryRun = true;
        else if (name === "--origin" || name === "--attach" || name === "--source") {
            const value = args[(i += 1)];
            if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
            if (name === "--origin") parsed.origins.push(...value.split(",").map((item) => item.trim()).filter(Boolean));
            else if (name === "--attach") parsed.attachDir = value;
            else parsed.source = value;
        } else if (name.startsWith("--")) throw new Error(`Unknown option: ${name}`);
        else parsed.targets.push(name);
    }
    const [target, extra] = parsed.targets;
    if (extra !== undefined || (target !== "claude" && target !== "codex" && target !== "all")) throw new Error(INSTALL_USAGE);
    return { ...parsed, target };
}

/** `optional` steps may fail (already added, or a local source that can't be refreshed) without stopping the install. */
type Step = { command: string; args: string[]; optional?: boolean };

const STEPS: Record<"claude" | "codex", (source: string) => Step[]> = {
    claude: (source) => [
        { command: "claude", args: ["plugin", "marketplace", "add", source], optional: true },
        { command: "claude", args: ["plugin", "marketplace", "update", "webmcp-gate"], optional: true },
        { command: "claude", args: ["plugin", "install", "webmcp-gate@webmcp-gate"] },
        { command: "claude", args: ["plugin", "update", "webmcp-gate@webmcp-gate"], optional: true },
    ],
    codex: (source) => [
        { command: "codex", args: ["plugin", "marketplace", "add", source], optional: true },
        { command: "codex", args: ["plugin", "marketplace", "upgrade", "webmcp-gate"], optional: true },
        { command: "codex", args: ["plugin", "add", "webmcp-gate@webmcp-gate"] },
    ],
};

async function install(args: string[]): Promise<number> {
    let options: InstallArgs;
    let config: Awaited<ReturnType<typeof planAppConfig>> | null = null;
    try {
        options = parseInstall(args);
        // checked before anything is installed, so a typo changes nothing
        if (options.origins.length || options.attachDir !== undefined) config = await planAppConfig(options);
    } catch (error) {
        log(error instanceof Error ? error.message : String(error));
        return 1;
    }
    const { target, dryRun } = options;
    const source = options.source ?? defaultSource();
    let failed = false;
    const names: ("claude" | "codex")[] = target === "all" ? ["claude", "codex"] : [target];
    for (const name of names) {
        for (const step of STEPS[name](source)) {
            if (!runCommand(step.command, step.args, dryRun) && !step.optional) {
                failed = true;
                break;
            }
        }
    }
    if (config && !dryRun) await writeAppConfig(config);
    if (config) out(`${dryRun ? "Would write" : "Wrote and trusted"} ${config.path}\n${config.source}`);
    if (!failed && !dryRun) out("Done. Restart the agent (quit and open it again) to use it.");
    return failed ? 1 : 0;
}

const [command = "serve", ...args] = process.argv.slice(2);
switch (command) {
    case "serve":
        await serve();
        break;
    case "init":
        process.exitCode = await init(args);
        break;
    case "trust":
        process.exitCode = await trustCommand(args);
        break;
    case "check":
        process.exitCode = await check();
        break;
    case "install":
        process.exitCode = await install(args);
        break;
    case "help":
    case "--help":
    case "-h":
        out(HELP);
        break;
    default:
        log(`Unknown command: ${command}\n\n${HELP}`);
        process.exitCode = 1;
}
