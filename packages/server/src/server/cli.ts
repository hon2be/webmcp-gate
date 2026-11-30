/**
 * `webmcp-gate` command. With no command it serves, which is what the plugin runs.
 * stdout belongs to MCP while serving, so every log goes to stderr.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { findConfig, loadConfig } from "../config/load.ts";
import { resolveAttachFile } from "../extras/attachFile.ts";
import { hashFile, isTrusted, trust } from "../config/trust.ts";
import { VERSION, createBridge } from "./createBridge.ts";
import { TabLink } from "./tabLink.ts";

const HELP = `webmcp-gate ${VERSION}

Usage: webmcp-gate [command]

  serve                   Run the relay (default, what the plugin runs)
  init [--mjs]            Create webmcp-gate.config.ts (or .mjs) here and trust it
  trust [path]            Approve a config file so the relay loads it (people only)
  check                   Show the resolved config and whether a port is free
  install claude|codex|all [--source <src>] [--dry-run]
                          Add the marketplace and install the plugin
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

const log = (text: string) => console.error(text);
const out = (text: string) => console.log(text);

async function serve(): Promise<void> {
    const bridge = await createBridge(await loadConfig());
    for (const warning of bridge.warnings) log(`[webmcp-gate] ${warning}`);
    const listening = await bridge.link.start();
    log(listening ? "[webmcp-gate] waiting for a tab" : "[webmcp-gate] no free port");
    const shutdown = () => {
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

async function install(args: string[]): Promise<number> {
    const target = args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--source");
    if (target !== "claude" && target !== "codex" && target !== "all") {
        log("Usage: webmcp-gate install claude|codex|all [--source <src>] [--dry-run]");
        return 1;
    }
    const sourceAt = args.indexOf("--source");
    const source = sourceAt >= 0 ? args[sourceAt + 1] : defaultSource();
    if (!source) {
        log("--source needs a value.");
        return 1;
    }
    const dryRun = args.includes("--dry-run");
    const steps: Record<"claude" | "codex", [string, string[]][]> = {
        claude: [["claude", ["plugin", "marketplace", "add", source]], ["claude", ["plugin", "install", "webmcp-gate@webmcp-gate"]]],
        codex: [["codex", ["plugin", "marketplace", "add", source]], ["codex", ["plugin", "add", "webmcp-gate@webmcp-gate"]]],
    };
    let failed = false;
    const names: ("claude" | "codex")[] = target === "all" ? ["claude", "codex"] : [target];
    for (const name of names) {
        for (const [command, commandArgs] of steps[name]) {
            if (!runCommand(command, commandArgs, dryRun)) {
                failed = true;
                break;
            }
        }
    }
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
