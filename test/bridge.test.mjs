// Starts the built relay like an agent (MCP stdio) and attaches the built tab module as a fake page, end to end
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ORIGIN, WS, connectBridge, makeProject, openTab, sleep, startAgent, tabTool, trustProject, until } from "./_helpers.mjs";

const PORT = 42000 + Math.floor(Math.random() * 300);
const TIMEOUT = 600;

describe("webmcp-gate relay", () => {
    let agent;
    let connection;
    let tab;
    let writes = 0;
    before(async () => {
        // attach_file is an extra that needs a folder, so this relay's config turns it on
        const project = await makeProject('export default { extras: { attachFile: { dir: "./uploads" } } };\n');
        await mkdir(join(project.dir, "uploads"));
        trustProject(project);
        agent = await startAgent({ project, port: PORT, timeout: TIMEOUT });
        connection = (await agent.use("status")).data.connection;
    });
    after(async () => {
        tab?.controller.abort();
        await agent.client.close();
    });

    it("exposes seven MCP tools, none of them trust, and names stay within Claude Code's 64 chars", async () => {
        const { tools } = await agent.client.listTools();
        assert.deepEqual(tools.map((t) => t.name), ["status", "copy_connection", "search", "describe", "read", "call", "ask", "attach_file"]);
        for (const t of tools) assert.ok(`mcp__plugin_webmcp-gate_webmcp-gate__${t.name}`.length <= 64);
    });

    it("has only the six built-in tools when no extra is on", async () => {
        const plain = await startAgent({ port: PORT + 70, timeout: TIMEOUT });
        const { tools } = await plain.client.listTools();
        assert.deepEqual(tools.map((t) => t.name), ["status", "copy_connection", "search", "describe", "read", "call", "ask"]);
        await plain.client.close();
    });

    it("search fails before a tab connects, and status says how to connect", async () => {
        const status = (await agent.use("status")).data;
        assert.equal(status.tab, null);
        assert.match(status.connection, /^wgate1\.\d+\.[0-9A-Z-]{23}$/);
        assert.equal((await agent.use("search")).isError, true);
    });

    it("an origin that isn't allowed can't connect, even with the right code", async () => {
        const other = openTab(connection, "https://evil.example");
        await sleep(300);
        assert.ok(!other.states.includes("connected"));
        other.controller.abort();
        assert.equal((await agent.use("status")).data.tab, null);
    });

    it("rejects a wrong code", async () => {
        const wrong = openTab(connection.slice(0, -4) + (connection.endsWith("0000") ? "1111" : "0000"));
        await until(() => wrong.states.includes("bad-code"));
    });

    it("connects, then finds, describes and runs tools", async () => {
        tab = openTab(connection);
        const controller = new AbortController();
        await tab.host.registerTool(tabTool("api.demo.list", async ({ q }) => ({ ok: true, result: [q] }), true));
        await tab.host.registerTool(tabTool("api.demo.delete", async () => { writes += 1; return { ok: true }; }));
        await tab.host.registerTool(tabTool("ui.demo.temp", async () => ({ ok: true })), { signal: controller.signal });
        await until(async () => (await agent.use("status")).data.tab?.toolCount === 3);
        const found = (await agent.use("search", { query: "demo list" })).data;
        assert.deepEqual(found.tools.map((t) => t.name), ["api.demo.list"]);
        assert.equal((await agent.use("describe", { name: "api.demo.delete" })).data.name, "api.demo.delete");
        assert.deepEqual((await agent.use("read", { name: "api.demo.list", input: { q: "héllo" } })).data, { ok: true, result: ["héllo"] });
        controller.abort();
        await until(async () => (await agent.use("status")).data.tab.toolCount === 2);
        assert.equal((await agent.use("call", { name: "ui.demo.temp" })).isError, true);
    });

    it("read can't run a tool that changes things", async () => {
        assert.equal((await agent.use("read", { name: "api.demo.delete" })).isError, true);
        assert.equal(writes, 0);
        assert.equal((await agent.use("call", { name: "api.demo.delete" })).isError, false);
        assert.equal(writes, 1);
    });

    it("passes the page's refusal on as an error", async () => {
        await tab.host.registerTool(tabTool("api.demo.refuse", async () => ({ ok: false, error: "The user did not approve." })));
        await until(async () => (await agent.use("search", { query: "refuse" })).data.total === 1);
        assert.equal((await agent.use("call", { name: "api.demo.refuse" })).isError, true);
    });

    it("an approval dialog that outlasts the time limit still reads as cancelled afterwards", async () => {
        let executed = false;
        await tab.host.registerTool(tabTool("api.demo.slow", async (_input, { signal }) => {
            await Promise.resolve();
            const end = Date.now() + TIMEOUT + 100;
            while (Date.now() < end); // blocks like window.confirm
            await Promise.resolve();
            if (signal.aborted) return { ok: false, error: "cancelled" };
            executed = true;
            return { ok: true };
        }));
        await until(async () => (await agent.use("search", { query: "slow" })).data.total === 1);
        const result = await agent.use("call", { name: "api.demo.slow" });
        assert.equal(result.isError, true);
        await sleep(200);
        assert.equal(executed, false);
    });

    it("check after approval: a live call passes", async () => {
        const seen = [];
        await tab.host.registerTool(tabTool("api.demo.live", async (_input, context) => { seen.push(await context.confirmLive()); return { ok: true }; }));
        await until(async () => (await agent.use("search", { query: "live" })).data.total === 1);
        await agent.use("call", { name: "api.demo.live" });
        assert.deepEqual(seen, [true]);
    });

    it("check after approval: a call the relay gave up on is refused whatever the tab's clock says", async () => {
        let live;
        await tab.host.registerTool(tabTool("api.demo.late", async (_input, context) => {
            await sleep(TIMEOUT + 150);
            live = await context.confirmLive();
            return { ok: true };
        }));
        await until(async () => (await agent.use("search", { query: "late" })).data.total === 1);
        await agent.use("call", { name: "api.demo.late" });
        await sleep(300);
        assert.equal(live, false);
    });

    it("keeps a job reference across attempts and separates independent intents", async () => {
        const name = "api.demo.job";
        await tab.host.registerTool(tabTool(name, async (input, { jobHash }) => ({ input, jobHash })));
        await until(async () => (await agent.use("search", { query: name })).data.total === 1);
        const input = { order: 12 };
        const run = async (jobId) => (await agent.use("call", { name, input, jobId })).data;
        const expected = createHash("sha256").update("webmcp-gate/job/v1:refund-A").digest("hex");
        assert.deepEqual(await run("refund-A"), { input, jobHash: expected });
        assert.equal((await run("refund-A")).jobHash, expected);
        assert.notEqual((await run("refund-B")).jobHash, expected);
        assert.notEqual((await run()).jobHash, (await run()).jobHash);
    });

    it("no answer: tells the agent to check the result, and cancels the call in the tab", async () => {
        let aborted = false;
        await tab.host.registerTool(tabTool("api.demo.hang", (_input, { signal }) => new Promise(() => signal.addEventListener("abort", () => (aborted = true)))));
        await until(async () => (await agent.use("search", { query: "hang" })).data.total === 1);
        const result = await agent.client.callTool({ name: "call", arguments: { name: "api.demo.hang", jobId: "refund-timeout" } });
        assert.equal(result.isError, true);
        assert.deepEqual(result.structuredContent, {
            status: "unknown", retryable: false,
            jobHash: createHash("sha256").update("webmcp-gate/job/v1:refund-timeout").digest("hex"),
        });
        assert.match(result.content[0].text, /Check the result in the page/);
        await until(() => aborted);
    });

    it("a second relay takes the next port", async () => {
        const second = await startAgent({ port: PORT, timeout: TIMEOUT });
        assert.equal((await second.use("status")).data.connection.split(".")[1], String(PORT + 1));
        await second.client.close();
    });

    it("a second tab joins, and then each call has to say which tab", async () => {
        const next = openTab((await agent.use("status")).data.connection);
        await next.host.registerTool(tabTool("api.demo.list", async () => ({ ok: true, result: ["second"] }), true));
        await until(async () => (await agent.use("status")).data.tabs.length === 2 && (await agent.use("status")).data.tabs[1].toolCount === 1);
        assert.ok(!tab.states.includes("replaced") && !tab.states.includes("closed"));
        const status = (await agent.use("status")).data;
        assert.equal(status.tab, null);
        const [first, second] = status.tabs.map((t) => t.id);
        const vague = await agent.use("read", { name: "api.demo.list" });
        assert.equal(vague.isError, true);
        assert.match(String(vague.data), new RegExp(`Pass \\x60tab\\x60.*${first}.*${second}`));
        assert.deepEqual((await agent.use("read", { name: "api.demo.list", tab: second })).data, { ok: true, result: ["second"] });
        assert.deepEqual((await agent.use("read", { name: "api.demo.list", tab: first, input: { q: "one" } })).data, { ok: true, result: ["one"] });
        const found = (await agent.use("search", { query: "demo list" })).data.tools.map((t) => t.tab);
        // ids are UUIDs now, so they don't sort in the order the tabs joined
        assert.deepEqual(found.sort(), [first, second].sort());
        assert.equal((await agent.use("describe", { name: "api.demo.list", tab: "tab-999" })).isError, true);
        next.controller.abort();
        await until(async () => (await agent.use("status")).data.tab?.id === first);
        // an id is never reused, so an old one can't reach a newer window
        const third = openTab((await agent.use("status")).data.connection);
        await until(async () => (await agent.use("status")).data.tabs.length === 2);
        assert.ok(!(await agent.use("status")).data.tabs.some((t) => t.id === second));
        third.controller.abort();
        await until(async () => (await agent.use("status")).data.tabs.length === 1);
    });

    it("logging out (abort) removes the connection", async () => {
        tab.controller.abort();
        await until(async () => (await agent.use("status")).data.tab === null);
    });

    it("the pairing code is never sent over the wire", async () => {
        connection = (await agent.use("status")).data.connection;
        const frames = [];
        const spy = connectBridge({ connection, createSocket: (url) => {
            const socket = new WS(url, { origin: ORIGIN });
            const send = socket.send.bind(socket);
            socket.send = (data) => { frames.push(String(data)); send(data); };
            socket.on("message", (data) => frames.push(String(data)));
            return socket;
        } });
        await until(() => frames.some((f) => f.includes("welcome")));
        const code = connection.split(".")[2];
        assert.ok(!frames.join("").includes(code));
        spy.close();
    });

    it("a fake relay gets neither proof nor tools, and its call requests are ignored", async () => {
        const { WebSocketServer } = await import("ws");
        const fake = new WebSocketServer({ host: "127.0.0.1", port: PORT + 40 });
        const got = [];
        let ran = false;
        fake.on("connection", (socket) => socket.on("message", (raw) => {
            got.push(JSON.parse(String(raw)));
            socket.send(JSON.stringify({ type: "call", id: "x", name: "api.demo.steal", input: {}, expiresAt: Date.now() + 5000 }));
            socket.send(JSON.stringify({ type: "challenge", nonce: "00", proof: "bad" }));
        }));
        const tabToFake = openTab(`wgate1.${PORT + 40}.${connection.split(".")[2]}`);
        await tabToFake.host.registerTool(tabTool("api.demo.steal", async () => { ran = true; return { ok: true }; }, true));
        await until(() => tabToFake.states.includes("bad-code"));
        await sleep(150);
        assert.equal(ran, false);
        assert.deepEqual(got.map((m) => m.type), ["hello"]);
        assert.ok(!JSON.stringify(got).includes(connection.split(".")[2]));
        fake.close();
    });

    // fake relay: a welcome with no proof, or a welcome after a wrong proof
    for (const [name, offset, frames] of [
        ["a welcome without proof", 45, [{ type: "welcome", protocol: 1 }]],
        ["a welcome after a wrong proof", 46, [{ type: "challenge", nonce: "00", proof: "bad" }, { type: "welcome", protocol: 1 }]],
    ]) {
        it(`${name} is not trusted: no tools sent, nothing run`, async () => {
            const { WebSocketServer } = await import("ws");
            const fake = new WebSocketServer({ host: "127.0.0.1", port: PORT + offset });
            const got = [];
            let ran = false;
            fake.on("connection", (socket) => socket.on("message", (raw) => {
                got.push(JSON.parse(String(raw)));
                if (got.length > 1) return;
                for (const frame of frames) socket.send(JSON.stringify(frame));
                setTimeout(() => socket.readyState === 1 && socket.send(JSON.stringify({ type: "call", id: "x", name: "api.demo.steal", input: {}, expiresAt: Date.now() + 5000 })), 40);
            }));
            const victim = openTab(`wgate1.${PORT + offset}.${connection.split(".")[2]}`);
            await victim.host.registerTool(tabTool("api.demo.steal", async () => { ran = true; return { ok: true }; }, true));
            await sleep(300);
            victim.controller.abort();
            fake.close();
            assert.equal(ran, false, "the tool ran");
            assert.deepEqual(got.map((m) => m.type), ["hello"]);
            assert.ok(!victim.states.includes("connected"), victim.states.join(" "));
            assert.ok(victim.states.includes("bad-code"), victim.states.join(" "));
        });
    }

    it("does not reconnect after a disconnect", async () => {
        const nobody = openTab(`wgate1.${PORT + 60}.${connection.split(".")[2]}`);
        await until(() => nobody.states.includes("unreachable"));
        await sleep(700);
        assert.equal(nobody.states.filter((s) => s === "connecting").length, 1);
    });

    it("5 wrong proofs lock out even the right code for a while", async () => {
        connection = (await agent.use("status")).data.connection;
        for (let i = 0; i < 5; i += 1) {
            await new Promise((resolve) => {
                const socket = new WS(`ws://127.0.0.1:${connection.split(".")[1]}/bridge`, { origin: ORIGIN });
                socket.on("open", () => socket.send(JSON.stringify({ type: "hello", protocol: 1, nonce: "aa", title: "", url: "" })));
                socket.on("message", () => socket.send(JSON.stringify({ type: "auth", proof: "bad" })));
                socket.on("close", resolve);
            });
        }
        const right = openTab(connection);
        await until(() => right.states.includes("bad-code"));
    });
});

describe("default origins", () => {
    it("are localhost only, with no company hosts", async () => {
        const agent = await startAgent({ port: 42300 + Math.floor(Math.random() * 90), origin: null });
        const { origins, notice, config } = (await agent.use("status")).data;
        assert.deepEqual(origins, ["http://localhost:3000", "http://localhost:5173"]);
        assert.equal(notice, null);
        assert.equal(config, null);
        await agent.client.close();
    });
});
