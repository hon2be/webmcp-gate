// The examples are the first thing a newcomer runs, so they are tested like the product:
// a real relay loads each example's own config, and the example's own tools.js runs through the built client against it
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, cli, openTab, startAgent, tempDir, until } from "./_helpers.mjs";

// .ts configs need Node 22.18 or newer
const TYPESCRIPT = !!process.features.typescript;
// the origin every example config allows
const ORIGIN = "http://localhost:3000";
const TIMEOUT = 600;
const BASE = 44100 + Math.floor(Math.random() * 300);
let next = 0;
const port = () => BASE + next++;

const exampleDir = (name, part) => join(ROOT, "examples", name, part);
const importTools = (name) => import(pathToFileURL(join(exampleDir(name, "client"), "tools.js")).href);

/** Approves the example's own config through the CLI, then starts a real relay in the example's server folder. */
async function startExample(name) {
    const dir = exampleDir(name, "server");
    const configPath = join(dir, "webmcp-gate.config.ts");
    const home = await tempDir("webmcp-gate-home-");
    const trusted = cli(["trust", configPath], { cwd: dir, home });
    assert.equal(trusted.status, 0, trusted.stderr);
    // origin: null leaves the allowed origins to the example's own config
    const agent = await startAgent({ project: { dir, home }, port: port(), origin: null, timeout: TIMEOUT });
    const status = (await agent.use("status")).data;
    return { agent, status, configPath };
}

async function assertCleanLoad({ status, configPath }) {
    assert.equal(status.notice, null);
    assert.deepEqual(status.warnings, []);
    assert.deepEqual(status.origins, [ORIGIN]);
    assert.equal(await realpath(status.config), await realpath(configPath));
}

async function connect(agent, status, tools) {
    const tab = openTab(status.connection, ORIGIN);
    for (const tool of tools) await tab.host.registerTool(tool);
    await until(async () => (await agent.use("status")).data.tab?.toolCount === tools.length);
    return tab;
}

describe("example 01-hello", { skip: !TYPESCRIPT && "needs Node with TypeScript support for the .ts config" }, () => {
    it("its config loads cleanly and its tool runs end to end", async () => {
        const example = await startExample("01-hello");
        await assertCleanLoad(example);
        const { createTools } = await importTools("01-hello");
        const calls = [];
        const tab = await connect(example.agent, example.status, createTools({ onCall: (name, input) => calls.push([name, input]) }));

        const found = (await example.agent.use("search", { query: "echo" })).data;
        assert.deepEqual(found.tools.map((tool) => tool.name), ["demo.echo"]);
        assert.equal(found.tools[0].readOnly, true);
        assert.deepEqual((await example.agent.use("read", { name: "demo.echo", input: { text: "hi" } })).data, { ok: true, result: "hi" });
        assert.deepEqual(calls, [["demo.echo", { text: "hi" }]]);

        tab.controller.abort();
        await example.agent.client.close();
    });
});

describe("example 02-approval", () => {
    const fresh = () => ["one", "two", "three"];

    describe("through a real relay", { skip: !TYPESCRIPT && "needs Node with TypeScript support for the .ts config" }, () => {
        it("adds delete_note, which calls through to the page and asks a person first", async () => {
            const example = await startExample("02-approval");
            await assertCleanLoad(example);
            const { createTools } = await importTools("02-approval");
            const notes = fresh();
            const asked = [];
            let answer = true;
            const tab = await connect(example.agent, example.status, createTools({ notes, ask: (message) => (asked.push(message), answer) }));

            const mcpTools = (await example.agent.client.listTools()).tools.map((tool) => tool.name);
            assert.ok(mcpTools.includes("delete_note"), mcpTools.join(" "));

            // a number the page does not have is refused before anyone is asked
            assert.equal((await example.agent.use("delete_note", { number: 9 })).isError, true);
            assert.equal(asked.length, 0);

            // the person says no
            answer = false;
            assert.equal((await example.agent.use("delete_note", { number: 2 })).isError, true);
            assert.deepEqual(notes, fresh());
            assert.match(asked[0], /note 2/);
            assert.match(asked[0], /two/);

            // the person says yes
            answer = true;
            const done = await example.agent.use("delete_note", { number: 2 });
            assert.equal(done.isError, false);
            assert.deepEqual(done.data, { ok: true, result: { deleted: "two", remaining: 2 } });
            assert.deepEqual(notes, ["one", "three"]);

            tab.controller.abort();
            await example.agent.client.close();
        });

        it("an approval that comes after the relay gave up does not delete anything", async () => {
            const example = await startExample("02-approval");
            const { createTools } = await importTools("02-approval");
            const notes = fresh();
            // a blocking dialog freezes the page, like window.confirm
            const ask = () => {
                const end = Date.now() + TIMEOUT + 150;
                while (Date.now() < end);
                return true;
            };
            const tab = await connect(example.agent, example.status, createTools({ notes, ask }));

            assert.equal((await example.agent.use("delete_note", { number: 1 })).isError, true);
            assert.deepEqual(notes, fresh());

            tab.controller.abort();
            await example.agent.client.close();
        });
    });

    describe("demo.deleteNote on its own", () => {
        const deleteTool = async (options) => (await importTools("02-approval")).createTools(options).find((tool) => tool.name === "demo.deleteNote");
        const context = (overrides = {}) => ({ signal: new AbortController().signal, confirmLive: async () => true, ...overrides });

        it("refuses when the relay no longer waits for the call", async () => {
            const notes = fresh();
            const tool = await deleteTool({ notes, ask: () => true });
            const result = await tool.execute({ number: 1 }, context({ confirmLive: async () => false }));
            assert.equal(result.ok, false);
            assert.deepEqual(notes, fresh());
        });

        it("refuses when the call was cancelled while the dialog was open", async () => {
            const notes = fresh();
            const cancelled = new AbortController();
            const tool = await deleteTool({ notes, ask: () => (cancelled.abort(), true) });
            const result = await tool.execute({ number: 1 }, context({ signal: cancelled.signal }));
            assert.equal(result.ok, false);
            assert.deepEqual(notes, fresh());
        });

        it("refuses when the note changed while the dialog was open", async () => {
            const notes = fresh();
            const tool = await deleteTool({ notes, ask: () => (notes.splice(0, 1), true) });
            const result = await tool.execute({ number: 1 }, context());
            assert.equal(result.ok, false);
            assert.deepEqual(notes, ["two", "three"]);
        });

        it("deletes only after the person said yes and the call is still wanted, and tells the page to redraw", async () => {
            const notes = fresh();
            let redraws = 0;
            const tool = await deleteTool({ notes, ask: () => true, onChange: () => (redraws += 1) });
            assert.deepEqual(await tool.execute({ number: 3 }, context()), { ok: true, result: { deleted: "three", remaining: 2 } });
            assert.deepEqual(notes, ["one", "two"]);
            assert.equal(redraws, 1);
        });

        it("does not ask about a number the page does not have", async () => {
            let asked = 0;
            const tool = await deleteTool({ notes: fresh(), ask: () => (asked += 1, true) });
            for (const number of [0, 4, -1, 1.5, "x"]) assert.equal((await tool.execute({ number }, context())).ok, false, String(number));
            assert.equal(asked, 0);
        });
    });
});

describe("example pages and serve.mjs", () => {
    for (const name of ["01-hello", "02-approval"]) {
        it(`${name}: the page imports the client path serve.mjs serves and its own tools.js`, async () => {
            const html = await readFile(join(exampleDir(name, "client"), "index.html"), "utf8");
            assert.ok(html.includes('"/webmcp-gate-client.mjs"'), "client import path");
            assert.ok(html.includes('"./tools.js"'), "tools import path");
        });
    }

    const raw = (servePort, path, method = "GET") => new Promise((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: servePort, path, method }, (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => resolve({ status: res.statusCode, type: String(res.headers["content-type"]), body: Buffer.concat(chunks) }));
        });
        req.on("error", reject);
        req.end();
    });

    it("serve.mjs serves the page, tools.js and the client bundle, and stays inside the client folder", async () => {
        const servePort = port();
        const child = spawn(process.execPath, [join(ROOT, "examples", "serve.mjs"), "01-hello"], { env: { ...process.env, PORT: String(servePort) }, stdio: ["ignore", "pipe", "pipe"] });
        const exited = new Promise((resolve) => child.once("exit", resolve));
        try {
            await new Promise((resolve, reject) => {
                child.stdout.on("data", (chunk) => String(chunk).includes("Serving") && resolve());
                child.once("exit", (code) => reject(new Error(`serve.mjs exited with ${code}`)));
                setTimeout(() => reject(new Error("serve.mjs did not start")), 5000);
            });
            const page = await raw(servePort, "/");
            assert.equal(page.status, 200);
            assert.match(page.type, /text\/html/);
            assert.match(String(page.body), /webmcp-gate-client\.mjs/);

            const tools = await raw(servePort, "/tools.js");
            assert.equal(tools.status, 200);
            assert.match(tools.type, /text\/javascript/);

            const bundle = await raw(servePort, "/webmcp-gate-client.mjs");
            assert.equal(bundle.status, 200);
            assert.deepEqual(bundle.body, await readFile(join(ROOT, "packages", "client", "dist", "client.browser.mjs")));

            // the first one is collapsed to /package.json by the URL parser and is simply not found, the second one tries to climb out
            assert.equal((await raw(servePort, "/../../package.json")).status, 404);
            assert.equal((await raw(servePort, "/..%2f..%2fpackage.json")).status, 403);
            assert.equal((await raw(servePort, "/nope")).status, 404);
            assert.equal((await raw(servePort, "/tools.js", "POST")).status, 405);
        } finally {
            child.kill();
            await exited;
        }
    });

    it("serve.mjs refuses an unknown example name", async () => {
        const child = spawn(process.execPath, [join(ROOT, "examples", "serve.mjs"), "../packages"], { stdio: ["ignore", "pipe", "pipe"] });
        const code = await new Promise((resolve) => child.once("exit", resolve));
        assert.equal(code, 1);
    });
});
