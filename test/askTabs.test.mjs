// `ask`: what each tab holds for a topic, read live from the tab tool state.<topic>, side by side
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ORIGIN, openTab, sleep, startAgent, tabTool, until } from "./_helpers.mjs";

const PORT = 44700 + Math.floor(Math.random() * 40) * 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A relay with its agent, and pages that join it. Cleans up even when an assertion fails. */
async function setup(port, timeout = 3000) {
    const agent = await startAgent({ port, timeout });
    const { connection } = (await agent.use("status")).data;
    const tabs = [];
    return {
        agent,
        async join(label, tools) {
            const tab = openTab(connection, ORIGIN, { label, kind: "editor" });
            for (const tool of tools) await tab.host.registerTool(tool);
            tabs.push(tab);
            await until(async () => (await agent.use("status")).data.tabs.some((item) => item.label === label && item.toolCount === tools.length));
            return tab;
        },
        async done() {
            tabs.forEach((tab) => tab.controller.abort());
            await agent.client.close();
        },
    };
}
const state = (topic, execute, readOnly = true) => tabTool(`state.${topic}`, execute, readOnly);
const byLabel = (answers) => Object.fromEntries(answers.map((answer) => [answer.label, answer]));

describe("ask", () => {
    it("returns every tab's answer side by side, with who each tab is", async () => {
        const s = await setup(PORT);
        try {
            await s.join("a", [state("cart", async () => ({ ok: true, result: { items: 3 } }))]);
            await s.join("b", [state("cart", async () => ({ ok: true, result: { items: 2 } }))]);
            await s.join("c", [tabTool("other", async () => ({ ok: true, result: 1 }), true)]);
            const { data, isError } = await s.agent.use("ask", { topic: "cart" });
            assert.equal(isError, false);
            assert.equal(data.tool, "state.cart");
            const answers = byLabel(data.answers);
            assert.equal(answers.a.status, "answered");
            assert.deepEqual(answers.a.result, { ok: true, result: { items: 3 } });
            assert.deepEqual(answers.b.result, { ok: true, result: { items: 2 } });
            assert.equal(answers.c.status, "no-tool");
            for (const answer of data.answers) {
                assert.match(answer.tab, UUID);
                assert.equal(answer.origin, ORIGIN);
                assert.equal(answer.kind, "editor");
            }
        } finally { await s.done(); }
    });

    it("never calls a state tool that is not read-only", async () => {
        const s = await setup(PORT + 5);
        const ran = [];
        try {
            await s.join("a", [state("danger", async () => { ran.push("ran"); return { ok: true, result: 1 }; }, false)]);
            const { data } = await s.agent.use("ask", { topic: "danger" });
            assert.equal(data.answers[0].status, "not-read-only");
            await sleep(50);
            assert.deepEqual(ran, []);
        } finally { await s.done(); }
    });

    it("asks only the tabs named in `tabs`, by label or id, and refuses one nobody has", async () => {
        const s = await setup(PORT + 10);
        try {
            await s.join("a", [state("cart", async () => ({ ok: true, result: "a" }))]);
            await s.join("b", [state("cart", async () => ({ ok: true, result: "b" }))]);
            const byName = (await s.agent.use("ask", { topic: "cart", tabs: ["b"] })).data;
            assert.deepEqual(byName.answers.map((answer) => answer.label), ["b"]);
            const [a] = (await s.agent.use("status")).data.tabs.filter((tab) => tab.label === "a");
            assert.deepEqual((await s.agent.use("ask", { topic: "cart", tabs: [a.id, "a"] })).data.answers.map((answer) => answer.label), ["a"]);
            const unknown = await s.agent.use("ask", { topic: "cart", tabs: ["nobody"] });
            assert.equal(unknown.isError, true);
            assert.match(unknown.data, /No tab nobody/);
        } finally { await s.done(); }
    });

    it("a tab that doesn't answer in time is marked failed and the others are still returned", async () => {
        const s = await setup(PORT + 15, 600);
        try {
            await s.join("a", [state("cart", async () => ({ ok: true, result: "a" }))]);
            await s.join("slow", [state("cart", () => new Promise(() => {}))]);
            const started = Date.now();
            const answers = byLabel((await s.agent.use("ask", { topic: "cart" })).data.answers);
            assert.equal(answers.a.status, "answered");
            assert.equal(answers.slow.status, "failed");
            assert.match(answers.slow.error, /No answer within 600ms.*nothing was changed/);
            assert.ok(Date.now() - started < 3000);
        } finally { await s.done(); }
    });

    it("reports an error the page tool returned, and passes `input` on", async () => {
        const s = await setup(PORT + 20);
        try {
            await s.join("a", [state("echo", async (input) => ({ ok: true, result: input }))]);
            await s.join("b", [state("echo", async () => ({ ok: false, error: "nope" }))]);
            const answers = byLabel((await s.agent.use("ask", { topic: "echo", input: { q: 1 } })).data.answers);
            assert.deepEqual(answers.a.result, { ok: true, result: { q: 1 } });
            assert.equal(answers.b.status, "failed");
            assert.equal(answers.b.error, "nope");
        } finally { await s.done(); }
    });

    it("is not held up by a call that is still running on a tab", async () => {
        const s = await setup(PORT + 25);
        try {
            await s.join("a", [tabTool("save", async () => { await sleep(400); return { ok: true, result: "saved" }; }), state("cart", async () => ({ ok: true, result: "now" }))]);
            const saving = s.agent.use("call", { name: "save" });
            await sleep(50);
            const started = Date.now();
            assert.equal((await s.agent.use("ask", { topic: "cart" })).data.answers[0].status, "answered");
            assert.ok(Date.now() - started < 300, "ask waited for the call");
            await saving;
        } finally { await s.done(); }
    });

    it("refuses a topic that can't be a tool name, and says so when no tab is connected", async () => {
        const s = await setup(PORT + 30);
        try {
            assert.equal((await s.agent.use("ask", { topic: "bad topic" })).isError, true);
            assert.equal((await s.agent.use("ask", { topic: "x".repeat(101) })).isError, true);
            const none = await s.agent.use("ask", { topic: "cart" });
            assert.equal(none.isError, true);
            assert.match(none.data, /No tab is connected/);
        } finally { await s.done(); }
    });
});
