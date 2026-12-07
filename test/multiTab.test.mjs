// N agent sessions and N tabs: calls stay in the tab they were sent to
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openTab, sleep, startAgent, tabTool, until } from "./_helpers.mjs";

const PORT = 43030 + Math.floor(Math.random() * 40);

const joined = async (agent, count) => {
    await until(async () => {
        const { tabs } = (await agent.use("status")).data;
        return tabs.length === count && tabs.every((t) => t.toolCount === 1);
    });
    return (await agent.use("status")).data.tabs.map((t) => t.id);
};

describe("several terminals and several windows", () => {
    it("two tabs can each connect to two agent sessions, and every answer comes from the tab that was asked", async () => {
        const agents = [await startAgent({ port: PORT, timeout: 2000 }), await startAgent({ port: PORT, timeout: 2000 })];
        const connections = await Promise.all(agents.map(async (agent) => (await agent.use("status")).data.connection));
        assert.notEqual(connections[0].split(".")[1], connections[1].split(".")[1]);
        assert.notEqual(connections[0].split(".")[2], connections[1].split(".")[2]);
        const tabs = [];
        for (const window of ["a", "b"]) {
            for (const agent of agents) {
                const tab = openTab((await agent.use("status")).data.connection);
                await tab.host.registerTool(tabTool("demo.who", async () => ({ ok: true, result: window }), true));
                tabs.push(tab);
                await until(() => tab.states.includes("connected"));
            }
        }
        for (const agent of agents) {
            const ids = await joined(agent, 2);
            const answers = await Promise.all(ids.map(async (id) => (await agent.use("read", { name: "demo.who", tab: id })).data.result));
            assert.deepEqual(answers.sort(), ["a", "b"]);
        }
        // a code opens only its own session
        const crossed = openTab(`wgate1.${connections[0].split(".")[1]}.${connections[1].split(".")[2]}`);
        await until(() => crossed.states.includes("bad-code"));
        tabs.forEach((tab) => tab.controller.abort());
        await Promise.all(agents.map((agent) => agent.client.close()));
    });

    it("one tab leaving only fails its own calls", async () => {
        const agent = await startAgent({ port: PORT + 45, timeout: 3000 });
        const { connection } = (await agent.use("status")).data;
        const slow = openTab(connection);
        let release;
        await slow.host.registerTool(tabTool("demo.wait", () => new Promise(() => {}), true));
        await joined(agent, 1);
        const fast = openTab((await agent.use("status")).data.connection);
        await fast.host.registerTool(tabTool("demo.wait", () => new Promise((resolve) => { release = () => resolve({ ok: true, result: "done" }); }), true));
        const [first, second] = await joined(agent, 2);
        const stuck = agent.use("read", { name: "demo.wait", tab: first });
        const waiting = agent.use("read", { name: "demo.wait", tab: second });
        await until(() => release);
        slow.controller.abort();
        assert.equal((await stuck).isError, true);
        await sleep(50);
        release();
        assert.deepEqual((await waiting).data, { ok: true, result: "done" });
        fast.controller.abort();
        await agent.client.close();
    });
});
