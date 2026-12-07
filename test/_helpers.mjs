// Shared by the test files. Every spawned relay gets its own cwd and WEBMCP_GATE_HOME so the tests never read the real ~/.webmcp-gate.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { after } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import WS from "ws";
import { serverBundlePath } from "../layout.mjs";
import { connectBridge } from "../packages/client/dist/client.browser.mjs";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SERVER = serverBundlePath(ROOT);
export const ORIGIN = "http://localhost:3333";
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, message = "the awaited state never came") {
    for (let i = 0; i < 300; i += 1) {
        if (await check()) return;
        await sleep(10);
    }
    assert.fail(message);
}

/** process.env without anything WEBMCP_GATE_*, so a developer's own setup can't leak in. */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("WEBMCP_GATE_")));

// A failing test must not leave a relay behind, its stdio pipe would keep the test process alive for good
const open = new Set();
after(() => Promise.all([...open].map((client) => client.close().catch(() => {}))));

export const tempDir = (prefix = "webmcp-gate-test-") => mkdtemp(join(tmpdir(), prefix));

/** Runs the CLI like a person would. A project object works too (`dir` is its folder). */
export function cli(args, { cwd, dir, home, env = {} }) {
    return spawnSync(process.execPath, [SERVER, ...args], { cwd: cwd ?? dir, encoding: "utf8", env: { ...cleanEnv(), WEBMCP_GATE_HOME: home, ...env } });
}

/** A project folder with a config file, not trusted yet. */
export async function makeProject(content, name = "webmcp-gate.config.mjs") {
    const dir = await tempDir();
    const home = await tempDir("webmcp-gate-home-");
    const path = join(dir, name);
    await writeFile(path, content);
    return { dir, home, path };
}

/** Approves the project's config through the real CLI. */
export function trustProject(project) {
    const result = cli(["trust", project.path], project);
    assert.equal(result.status, 0, result.stderr);
}

/**
 * Starts the built relay and talks MCP to it over stdio, like an agent.
 * Pass `port: null` or `origin: null` to leave that env var unset (so the config file's value shows).
 */
export async function startAgent({ project, port, timeout = 600, origin = ORIGIN, env = {}, elicitation } = {}) {
    const dir = project?.dir ?? (await tempDir());
    const home = project?.home ?? (await tempDir("webmcp-gate-home-"));
    const stderr = [];
    const client = new Client({ name: "test", version: "0" }, elicitation ? { capabilities: { elicitation: { form: {} } } } : undefined);
    if (elicitation) client.setRequestHandler(ElicitRequestSchema, elicitation);
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [SERVER],
        cwd: dir,
        stderr: "pipe",
        env: {
            ...cleanEnv(),
            WEBMCP_GATE_HOME: home,
            ...(origin === null ? {} : { WEBMCP_GATE_ORIGINS: origin }),
            ...(port === null || port === undefined ? {} : { WEBMCP_GATE_PORT: String(port) }),
            WEBMCP_GATE_TIMEOUT_MS: String(timeout),
            ...env,
        },
    });
    transport.stderr?.on("data", (chunk) => stderr.push(String(chunk)));
    await client.connect(transport);
    open.add(client);
    const use = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        const text = result.content[0].text;
        let data = text;
        try { data = JSON.parse(text); } catch { /* an error sentence */ }
        return { isError: !!result.isError, data };
    };
    return { client, use, dir, home, stderr: () => stderr.join("") };
}

/** A page tab using the built browser module, with a socket that sends the given Origin. `manifest` is `{ kind, label }`. */
export function openTab(connection, origin = ORIGIN, manifest = {}) {
    const states = [];
    const controller = new AbortController();
    const host = connectBridge({
        connection,
        ...manifest,
        signal: controller.signal,
        onState: (state) => states.push(state),
        createSocket: (url) => {
            const socket = new WS(url, { origin });
            socket.on("error", () => {});
            return socket;
        },
    });
    return { host, states, controller };
}

export const tabTool = (name, execute, readOnly = false) => ({
    name,
    description: `${name} description`,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: readOnly },
    execute,
});

export { WS, connectBridge };

let tabLink;
/**
 * The relay's `TabLink` class, bundled from source with esbuild, for tests that look at what the relay holds.
 * Importing the .ts file directly would need Node to strip types, which Node 20 can't.
 */
export function loadTabLink() {
    tabLink ??= (async () => {
        const outfile = join(await tempDir("webmcp-gate-tablink-"), "tabLink.mjs");
        await build({
            entryPoints: [join(ROOT, "packages/server/src/server/tabLink.ts")],
            outfile,
            bundle: true,
            format: "esm",
            platform: "node",
            target: "es2022",
            logLevel: "silent",
            // ws and the SDK are CommonJS in places and need require, same as the real bundle
            banner: { js: 'import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);' },
        });
        return (await import(pathToFileURL(outfile).href)).TabLink;
    })();
    return tabLink;
}

