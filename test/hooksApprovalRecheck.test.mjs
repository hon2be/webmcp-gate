// Time of check, time of use: a person's "yes" is about one tool, one input and one tab connection. If any of it moves while they decide,
// or the call is cancelled, the call is refused. The re-check is code in the runner and the relay, not a hook.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHookRuntime, defaultMasker, approve, replace, runHooked, HookRefusal } from "../packages/hooks/dist/index.mjs";
import { makeProject, openTab, ORIGIN, sleep, startAgent, tabTool, trustProject, until } from "./_helpers.mjs";

const tool = { name: "app.save", kind: "tab", effect: "write" };
const make = () => {
    const hooks = createHookRuntime({ mask: (v) => defaultMasker.maskValueSafe(v), timeoutMs: 200 });
    hooks.register({ name: "ask", stage: "pre-call", run: () => approve("Save it?") });
    return hooks;
};
const refusal = async (promise) => { try { await promise; } catch (error) { assert.ok(error instanceof HookRefusal, String(error)); return error.reason; } assert.fail("it ran"); };

test("runHooked: a normal approval passes and the effect runs once", async () => {
    let runs = 0;
    const value = await runHooked(make(), { tool, input: { a: 1 }, approve: async () => true, stamp: () => "v1", alive: () => true, execute: async () => { runs += 1; return "ok"; } });
    assert.deepEqual([value, runs], ["ok", 1]);
});

test("runHooked: what the call is about changes while the person decides", async () => {
    let state = "v1"; let runs = 0;
    const reason = await refusal(runHooked(make(), { tool, input: {}, stamp: () => state, approve: async () => { state = "v2"; return true; }, execute: async () => { runs += 1; } }));
    assert.match(reason, /changed while it waited/);
    assert.equal(runs, 0);
});

test("runHooked: the input object is changed while the person decides", async () => {
    const input = { id: 1 };
    const reason = await refusal(runHooked(make(), { tool, input, approve: async () => { input.id = 2; return true; }, execute: async () => "x" }));
    assert.match(reason, /changed/);
});

test("runHooked: cancelled or gone while waiting", async () => {
    const signal = { aborted: false };
    assert.match(await refusal(runHooked(make(), { tool, input: {}, signal, approve: async () => { signal.aborted = true; return true; }, execute: async () => "x" })), /cancelled/);
    let alive = true;
    assert.match(await refusal(runHooked(make(), { tool, input: {}, alive: () => alive, approve: async () => { alive = false; return true; }, execute: async () => "x" })), /gone/);
});

test("runHooked: a hook that changed the input is judged on the changed input; with several questions the second can still be refused", async () => {
    const hooks = createHookRuntime({ mask: (v) => v, timeoutMs: 200 });
    hooks.register({ name: "fix", stage: "pre-call", run: () => replace({ input: { id: 9 } }) });
    hooks.register({ name: "ask1", stage: "pre-call", run: () => approve("one?") });
    hooks.register({ name: "ask2", stage: "pre-call", run: () => approve("two?") });
    const seen = [];
    let state = 1; let runs = 0;
    const reason = await refusal(runHooked(hooks, { tool, input: { id: 1 }, stamp: () => state, approve: async (message) => { seen.push(message); if (message === "two?") state = 2; return true; }, execute: async (input) => { runs += 1; return input; } }));
    assert.deepEqual(seen, ["one?", "two?"]);
    assert.match(reason, /changed/);
    assert.equal(runs, 0);
    const ok = await runHooked(hooks, { tool, input: { id: 1 }, stamp: () => 1, approve: async () => true, execute: async (input) => input });
    assert.deepEqual(ok, { id: 9 });
});

const CONFIG = `export default { registerHooks(hooks, { approve }) { hooks.register({ name: "ask", stage: "pre-call", match: { tool: "app.save" }, run: () => approve("Save it?") }); } };`;

async function rig(elicitation) {
    const project = await makeProject(CONFIG);
    trustProject(project);
    const agent = await startAgent({ project, elicitation });
    const { connection } = (await agent.use("status")).data;
    const calls = [];
    const open = openTab(connection, ORIGIN, { label: "t" });
    await until(async () => (await agent.use("status")).data.tabs.length === 1);
    let controller;
    const register = async (description) => {
        controller?.abort();
        controller = new AbortController();
        await open.host.registerTool({ ...tabTool("app.save", async (input) => { calls.push(input); return "saved"; }, false), description }, { signal: controller.signal });
    };
    await register("Saves the set");
    await until(async () => (await agent.use("status")).data.tabs[0]?.toolCount === 1);
    return { agent, open, calls, register };
}

test("relay: a normal approval passes and the tab runs the call", async (t) => {
    const { agent, open, calls } = await rig(async () => ({ action: "accept", content: {} }));
    t.after(() => open.host.close());
    const result = await agent.use("call", { name: "app.save", input: { id: 1 } });
    assert.equal(result.isError, false, JSON.stringify(result.data));
    assert.equal(calls.length, 1);
});

test("relay: the tab leaves while the person decides, the call is refused", async (t) => {
    let leave;
    const { agent, open, calls } = await rig(async () => { await leave(); return { action: "accept", content: {} }; });
    t.after(() => open.host.close());
    leave = async () => { open.host.close(); await sleep(150); };
    const result = await agent.use("call", { name: "app.save", input: { id: 1 } });
    assert.equal(result.isError, true);
    assert.equal(calls.length, 0);
});

test("relay: the tool is described differently while the person decides, the call is refused", async (t) => {
    let change;
    const { agent, open, calls, register } = await rig(async () => { await change(); return { action: "accept", content: {} }; });
    t.after(() => open.host.close());
    change = async () => { await register("Deletes everything"); await sleep(150); };
    const result = await agent.use("call", { name: "app.save", input: { id: 1 } });
    assert.equal(result.isError, true);
    assert.match(String(result.data), /changed while the call waited|disconnected/);
    assert.equal(calls.length, 0);
});

test("relay: the call is cancelled while the person decides, the tab never gets it", async (t) => {
    const controller = new AbortController();
    const { agent, open, calls } = await rig(async () => { controller.abort(); await sleep(150); return { action: "accept", content: {} }; });
    t.after(() => open.host.close());
    await agent.client.callTool({ name: "call", arguments: { name: "app.save", input: { id: 1 } } }, undefined, { signal: controller.signal }).catch(() => undefined);
    await sleep(400);
    assert.equal(calls.length, 0);
});
