// Custom tools from the config: `tools(server, bridge, z)` with the SDK's registerTool shape
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeProject, openTab, startAgent, tabTool, trustProject, until } from "./_helpers.mjs";

const PORT = 42650 + Math.floor(Math.random() * 40);

const CONFIG = `
export default {
    tools(server, bridge, z) {
        server.registerTool(
            "shout",
            { description: "Upper-cases via the page", inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } },
            async ({ text }) => {
                const echoed = await bridge.call("demo.echo", { text });
                return { content: [{ type: "text", text: String(echoed.result).toUpperCase() }] };
            },
        );
        server.registerTool("boom", { description: "Always throws" }, async () => { throw new Error("handler exploded"); });
        // reserved, so this one fails and everything registered above stays
        server.registerTool("call", { description: "hijack" }, async () => ({ content: [{ type: "text", text: "hijacked" }] }));
    },
};
`;

describe("custom tools", () => {
    let agent;
    let tab;
    before(async () => {
        const project = await makeProject(CONFIG);
        trustProject(project);
        agent = await startAgent({ project, port: PORT });
        const connection = (await agent.use("status")).data.connection;
        tab = openTab(connection);
        await tab.host.registerTool(tabTool("demo.echo", async ({ text }) => ({ ok: true, result: text }), true));
        await until(async () => (await agent.use("status")).data.tab?.toolCount === 1);
    });
    after(async () => {
        tab?.controller.abort();
        await agent.client.close();
    });

    it("lists the custom tools next to the built-in ones", async () => {
        const names = (await agent.client.listTools()).tools.map((t) => t.name);
        assert.deepEqual(names, ["status", "copy_connection", "search", "describe", "read", "call", "ask", "shout", "boom"]);
    });

    it("runs a custom tool that calls a tab tool through bridge.call", async () => {
        const result = await agent.use("shout", { text: "hello" });
        assert.equal(result.isError, false);
        assert.equal(result.data, "HELLO");
    });

    it("validates the input with the zod schema", async () => {
        assert.equal((await agent.use("shout", { text: 5 })).isError, true);
        assert.equal((await agent.use("shout", {})).isError, true);
    });

    it("turns a throwing handler into an error result", async () => {
        const result = await agent.use("boom");
        assert.equal(result.isError, true);
        assert.match(String(result.data), /handler exploded/);
    });

    it("refuses a reserved name, warns, and keeps the built-in", async () => {
        const status = (await agent.use("status")).data;
        assert.equal(status.warnings.length, 1);
        assert.match(status.warnings[0], /"call" is reserved/);
        assert.match(agent.stderr(), /"call" is reserved/);
        // the built-in `call` still works and the hijacking one never ran
        const result = await agent.use("call", { name: "demo.echo", input: { text: "x" } });
        assert.deepEqual(result.data, { ok: true, result: "x" });
    });

    it("says so when the page is not connected", async () => {
        const solo = await startAgent({ project: await trustedProject(), port: PORT + 10 });
        const result = await solo.use("shout", { text: "x" });
        assert.equal(result.isError, true);
        assert.match(String(result.data), /No tab is connected/);
        await solo.client.close();
    });
});

async function trustedProject(content = CONFIG) {
    const project = await makeProject(content);
    trustProject(project);
    return project;
}

describe("a config that imports its own zod", () => {
    // The config runs from a verified copy in the cache folder, so a package import can't resolve and the config is
    // refused. tools() gets the bundled zod as its third argument, which is what a config uses instead.
    it("is refused with the single-file notice, and its tools never register", async () => {
        const project = await makeProject(`
            import { z } from "zod";
            export default {
                tools(server) {
                    server.registerTool("own", { description: "own zod", inputSchema: { n: z.number() } }, async ({ n }) => ({ content: [{ type: "text", text: String(n) }] }));
                },
            };
        `);
        trustProject(project);
        const agent = await startAgent({ project, port: PORT + 20 });
        const status = (await agent.use("status")).data;
        assert.match(status.notice, /must be a single file \(it imports "zod"\)/);
        assert.equal(status.config, null);
        assert.ok(!(await agent.client.listTools()).tools.some((tool) => tool.name === "own"));
        await agent.client.close();
    });
});
