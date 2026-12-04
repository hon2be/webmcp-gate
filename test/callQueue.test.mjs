// Calls that change things wait for each other, one at a time, in the order they were made. Reads never wait.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { ORIGIN, openTab, sleep, startAgent, tabTool, until } from "./_helpers.mjs";
import { TabLink } from "../packages/server/src/server/tabLink.ts";

const PORT = 44400 + Math.floor(Math.random() * 40) * 5;
const OTHER = "http://localhost:4444";
const IDLE = { tabs: 0, pending: 0, queued: 0, lanes: 0 };

/** A relay, plus a way to join pages and to clean up even when an assertion fails (an open relay keeps the test process alive). */
async function rig(port, config = {}) {
    const link = new TabLink({ origins: [ORIGIN, OTHER], port, portRange: 5, kinds: undefined, ordering: "tab", callTimeoutMs: 5_000, source: null, notice: null, ...config });
    assert.equal(await link.start(), true);
    const tabs = [];
    const events = [];
    return {
        link,
        events,
        /** `work` logs start and end around a pause, `hang` never answers, `boom` throws. */
        async join(label, { origin = ORIGIN, pause = 40 } = {}) {
            const tab = openTab(link.status().connection, origin, { label });
            await tab.host.registerTool(tabTool("work", async ({ n }) => {
                events.push(`${label}:start${n}`);
                await sleep(pause);
                events.push(`${label}:end${n}`);
                return { ok: true, result: n };
            }));
            await tab.host.registerTool(tabTool("hang", () => new Promise(() => {})));
            await tab.host.registerTool(tabTool("boom", async () => { throw new Error("boom"); }));
            tabs.push(tab);
            await until(() => link.status().tabs.some((item) => item.label === label && item.toolCount === 3));
            return tab;
        },
        done() {
            tabs.forEach((tab) => tab.controller.abort());
            link.close();
        },
    };
}
const ordered = { ordered: true };
const quiet = (promise) => promise.catch((error) => error);

describe("ordered calls", () => {
    it("run one at a time in the order they were made, and reads in the same moment overlap", async () => {
        const r = await rig(PORT);
        try {
            await r.join("a");
            await Promise.all([1, 2, 3].map((n) => r.link.call("work", { n }, undefined, "a", ordered)));
            assert.deepEqual(r.events, ["a:start1", "a:end1", "a:start2", "a:end2", "a:start3", "a:end3"]);
            r.events.length = 0;
            await Promise.all([1, 2, 3].map((n) => r.link.call("work", { n }, undefined, "a")));
            assert.deepEqual(r.events.slice(0, 3), ["a:start1", "a:start2", "a:start3"]);
            await until(() => r.link.stats().lanes === 0);
            assert.deepEqual(r.link.stats(), { ...IDLE, tabs: 1 });
        } finally { r.done(); }
    });

    it("tabs don't wait for each other by default", async () => {
        const r = await rig(PORT + 5);
        try {
            await r.join("a");
            await r.join("b");
            await Promise.all([r.link.call("work", { n: 1 }, undefined, "a", ordered), r.link.call("work", { n: 1 }, undefined, "b", ordered)]);
            assert.deepEqual(r.events.slice(0, 2).sort(), ["a:start1", "b:start1"]);
        } finally { r.done(); }
    });

    it("`ordering: origin` makes tabs of one origin wait for each other and leaves other origins alone", async () => {
        const r = await rig(PORT + 10, { ordering: "origin" });
        try {
            await r.join("a");
            await r.join("b");
            await r.join("c", { origin: OTHER });
            await Promise.all(["a", "b", "c"].map((label) => r.link.call("work", { n: 1 }, undefined, label, ordered)));
            const at = (event) => r.events.indexOf(event);
            // a and b share an origin, so one ends before the other starts. c is on another origin and starts at once
            assert.ok(at("a:end1") < at("b:start1") || at("b:end1") < at("a:start1"));
            assert.ok(at("c:start1") < at("a:end1") && at("c:start1") < at("b:end1"));
        } finally { r.done(); }
    });

    it("`ordering: relay` makes every call wait", async () => {
        const r = await rig(PORT + 15, { ordering: "relay" });
        try {
            await r.join("a");
            await r.join("c", { origin: OTHER });
            await Promise.all(["a", "c", "a"].map((label, n) => r.link.call("work", { n }, undefined, label, ordered)));
            assert.deepEqual(r.events, ["a:start0", "a:end0", "c:start1", "c:end1", "a:start2", "a:end2"]);
        } finally { r.done(); }
    });

    it("starts the time limit when a call is sent, not when it was queued", async () => {
        const r = await rig(PORT + 20, { callTimeoutMs: 300 });
        try {
            await r.join("a", { pause: 200 });
            // 400ms in total, over the limit, but no call waits longer than 200ms once it is sent
            const results = await Promise.all([1, 2].map((n) => r.link.call("work", { n }, undefined, "a", ordered)));
            assert.deepEqual(results, [{ ok: true, result: 1 }, { ok: true, result: 2 }]);
        } finally { r.done(); }
    });

    it("a call that may have run stops the ones behind it, and the lane is free again afterwards", async () => {
        const r = await rig(PORT + 25, { callTimeoutMs: 150 });
        try {
            await r.join("a");
            const first = quiet(r.link.call("hang", {}, undefined, "a", ordered));
            const second = quiet(r.link.call("work", { n: 2 }, undefined, "a", ordered));
            assert.match((await first).message, /No answer within 150ms.*may have run/);
            assert.match((await second).message, /ended without a known result, so this call was not sent/);
            assert.deepEqual(r.events, [], "the queued call must never reach the page");
            assert.deepEqual(r.link.stats(), { ...IDLE, tabs: 1 });
            assert.deepEqual(await r.link.call("work", { n: 3 }, undefined, "a", ordered), { ok: true, result: 3 });
        } finally { r.done(); }
    });

    it("a tool that fails with a known error does not stop the ones behind it", async () => {
        const r = await rig(PORT + 30);
        try {
            await r.join("a");
            const failed = quiet(r.link.call("boom", {}, undefined, "a", ordered));
            const next = r.link.call("work", { n: 2 }, undefined, "a", ordered);
            assert.match((await failed).message, /boom/);
            assert.deepEqual(await next, { ok: true, result: 2 });
        } finally { r.done(); }
    });

    it("a call cancelled while it waits is never sent and leaves nothing behind", async () => {
        const r = await rig(PORT + 35);
        try {
            await r.join("a", { pause: 100 });
            const running = r.link.call("work", { n: 1 }, undefined, "a", ordered);
            const controller = new AbortController();
            const waiting = quiet(r.link.call("work", { n: 2 }, controller.signal, "a", ordered));
            const last = r.link.call("work", { n: 3 }, undefined, "a", ordered);
            await until(() => r.link.stats().queued === 2);
            controller.abort();
            assert.match((await waiting).message, /cancelled before it was sent, so it did not run/);
            assert.equal(getEventListeners(controller.signal, "abort").length, 0);
            await Promise.all([running, last]);
            assert.deepEqual(r.events, ["a:start1", "a:end1", "a:start3", "a:end3"]);
            // the lane is dropped a moment after its last call has answered
            await until(() => r.link.stats().lanes === 0);
            assert.deepEqual(r.link.stats(), { ...IDLE, tabs: 1 });
        } finally { r.done(); }
    });

    it("a tab that leaves fails its running call and its waiting calls, which were never sent", async () => {
        const r = await rig(PORT + 40);
        try {
            const tab = await r.join("a");
            const running = quiet(r.link.call("hang", {}, undefined, "a", ordered));
            const waiting = [quiet(r.link.call("work", { n: 2 }, undefined, "a", ordered)), quiet(r.link.call("work", { n: 3 }, undefined, "a", ordered))];
            await until(() => r.link.stats().queued === 2);
            tab.controller.abort();
            assert.match((await running).message, /disconnected.*may have run/);
            for (const error of await Promise.all(waiting)) assert.match(error.message, /did not run|not sent/);
            assert.deepEqual(r.events, []);
            await until(() => r.link.stats().tabs === 0);
            assert.deepEqual(r.link.stats(), IDLE);
        } finally { r.done(); }
    });

    it("with `ordering: relay` a tab leaving takes only its own waiting calls, and a lost call stops the rest", async () => {
        const r = await rig(PORT + 45, { ordering: "relay" });
        try {
            const a = await r.join("a");
            await r.join("b");
            const running = quiet(r.link.call("hang", {}, undefined, "a", ordered));
            const ofB = quiet(r.link.call("work", { n: 1 }, undefined, "b", ordered));
            const ofA = quiet(r.link.call("work", { n: 2 }, undefined, "a", ordered));
            await until(() => r.link.stats().queued === 2);
            a.controller.abort();
            assert.match((await ofA).message, /did not run|not sent/);
            await running;
            // the call that was on a ended without a known result, and the lane is shared, so b's call is not sent either
            assert.match((await ofB).message, /ended without a known result/);
            assert.deepEqual(r.events, []);
        } finally { r.done(); }
    });

    it("refuses a call when too many are already waiting", async () => {
        const r = await rig(PORT + 50);
        try {
            const tab = await r.join("a");
            const all = [quiet(r.link.call("hang", {}, undefined, "a", ordered))];
            for (let i = 0; i < 20; i += 1) all.push(quiet(r.link.call("work", { n: i }, undefined, "a", ordered)));
            await until(() => r.link.stats().queued === 20);
            const refused = await quiet(r.link.call("work", { n: 99 }, undefined, "a", ordered));
            assert.match(refused.message, /20 calls are already waiting/);
            tab.controller.abort();
            await Promise.all(all);
            await until(() => r.link.stats().tabs === 0);
            assert.deepEqual(r.link.stats(), IDLE);
        } finally { r.done(); }
    });
});

describe("through the MCP tools", () => {
    it("`call` waits for earlier calls on its tab and `read` does not", async () => {
        const agent = await startAgent({ port: PORT + 55, timeout: 3000 });
        const { connection } = (await agent.use("status")).data;
        const log = [];
        const tab = openTab(connection, ORIGIN, { label: "a" });
        const slow = (name, readOnly) => tabTool(name, async ({ n }) => { log.push(`${name}${n}:start`); await sleep(80); log.push(`${name}${n}:end`); return { ok: true, result: n }; }, readOnly);
        await tab.host.registerTool(slow("save", false));
        await tab.host.registerTool(slow("peek", true));
        try {
            await until(async () => (await agent.use("status")).data.tabs[0]?.toolCount === 2);
            await Promise.all([1, 2].map((n) => agent.use("call", { name: "save", input: { n } })));
            assert.deepEqual(log, ["save1:start", "save1:end", "save2:start", "save2:end"]);
            log.length = 0;
            await Promise.all([agent.use("call", { name: "save", input: { n: 3 } }), agent.use("read", { name: "peek", input: { n: 4 } })]);
            // the read started while the call was running, it did not wait behind it
            assert.ok(log.indexOf("peek4:start") < log.indexOf("save3:end"));
        } finally {
            tab.controller.abort();
            await agent.client.close();
        }
    });
});
