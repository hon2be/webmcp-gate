// The hook runtime on its own: stages, priority, isolation of user hooks, core hooks that cannot be switched off, declarative rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHookRuntime, defaultMasker, proceed, refuse, replace, approve, runHooked, HookRefusal } from "../packages/hooks/dist/index.mjs";

const make = (options = {}) => createHookRuntime({ mask: (value) => defaultMasker.maskValueSafe(value), timeoutMs: 80, ...options });
const tool = { name: "app.x", kind: "tab", effect: "read" };

test("hooks run by priority and a refusal stops the stage", async () => {
    const hooks = make();
    const order = [];
    hooks.register({ name: "b", stage: "pre-call", priority: 20, run: () => { order.push("b"); } });
    hooks.register({ name: "a", stage: "pre-call", priority: 10, run: () => { order.push("a"); return refuse("no"); } });
    const out = await hooks.run("pre-call", { tool, input: {} });
    assert.equal(out.refused, "no");
    assert.deepEqual(order, ["a"]);
});

test("a user hook that throws or hangs is skipped, the call goes on", async () => {
    const hooks = make();
    hooks.register({ name: "boom", stage: "pre-call", run: () => { throw new Error("x"); } });
    hooks.register({ name: "slow", stage: "pre-call", run: () => new Promise(() => {}) });
    const out = await hooks.run("pre-call", { tool, input: {} });
    assert.equal(out.refused, undefined);
});

test("a core hook that throws refuses, and cannot be switched off or removed", async () => {
    const hooks = make();
    hooks.registerCore({ name: "core.guard", stage: "pre-call", run: () => { throw new Error("x"); } });
    assert.notEqual((await hooks.run("pre-call", { tool, input: {} })).refused, undefined);
    assert.equal(hooks.setEnabled("core.guard", false), false);
    const report = hooks.applyConfig({ disable: ["core.guard"] });
    assert.equal(report.denied.length, 1);
    assert.notEqual((await hooks.run("pre-call", { tool, input: {} })).refused, undefined);
});

test("a user hook cannot stand behind a core hook with `last`", () => {
    const hooks = make();
    assert.throws(() => hooks.register({ name: "u", stage: "post-execute", last: true, run: () => {} }));
});

test("replace changes the result and the mask is applied to the record", async () => {
    const hooks = make();
    hooks.register({ name: "r", stage: "post-execute", run: () => replace({ result: { ok: 1 } }) });
    const out = await hooks.run("post-execute", { tool, input: {}, result: { token: "abcdefghijk" } });
    assert.deepEqual(out.result, { ok: 1 });
    assert.ok(!JSON.stringify(hooks.status()).includes("abcdefghijk"));
});

test("declarative rules refuse, audit and hide; unknown disable is reported", async () => {
    const hooks = make();
    const report = hooks.applyConfig({ rules: [
        { name: "no-delete", stage: "pre-call", match: { tool: "app.del*" }, action: "refuse", reason: "not here" },
        { name: "see", stage: "pre-call", action: "audit" },
        { name: "hide-x", stage: "tool-register", match: { tool: "app.x" }, action: "hide" },
    ] });
    assert.equal(report.applied.length, 3);
    assert.equal((await hooks.run("pre-call", { tool: { name: "app.delete", kind: "tab", effect: "delete" }, input: {} })).refused, "not here");
    assert.equal((await hooks.run("pre-call", { tool, input: {} })).refused, undefined);
    assert.notEqual((await hooks.run("tool-register", { tool, input: {} })).refused, undefined);
});

test("approve in pre-call asks a person; runHooked refuses when the person says no", async () => {
    const hooks = make();
    hooks.register({ name: "ask", stage: "pre-call", run: () => approve("ok?") });
    let ran = false;
    await assert.rejects(runHooked(hooks, { tool, input: {}, approve: async () => false, execute: async () => { ran = true; } }), HookRefusal);
    assert.equal(ran, false);
    const value = await runHooked(hooks, { tool, input: {}, approve: async () => true, execute: async () => 42 });
    assert.equal(value, 42);
    assert.ok(proceed().action === "continue");
});
