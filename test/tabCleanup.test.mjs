// A relay can stay up for days. Whatever a tab held must be gone after it leaves, or tabs coming and going would pile up.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { ORIGIN, loadTabLink, openTab, tabTool, until } from "./_helpers.mjs";

const TabLink = await loadTabLink();
const PORT = 44100 + Math.floor(Math.random() * 40) * 5;
const start = async (port) => {
    const link = new TabLink({ origins: [ORIGIN], port, portRange: 5, kinds: undefined, ordering: "tab", callTimeoutMs: 5_000, source: null, notice: null });
    assert.equal(await link.start(), true);
    return link;
};

describe("a tab leaving", () => {
    it("leaves nothing behind, and frees its label, over many joins and leaves", async () => {
        const link = await start(PORT);
        const { connection } = link.status();
        const ids = new Set();
        for (let round = 0; round < 25; round += 1) {
            const tab = openTab(connection, ORIGIN, { kind: "editor", label: "main" });
            await tab.host.registerTool(tabTool("demo.who", async () => ({ ok: true, result: round }), true));
            await until(() => link.status().tabs.some((item) => item.toolCount === 1));
            const [seen] = link.status().tabs;
            assert.equal(ids.has(seen.id), false, "an id repeated");
            ids.add(seen.id);
            assert.deepEqual(await link.call("demo.who", {}, undefined, "main"), { ok: true, result: round });
            tab.controller.abort();
            await until(() => link.stats().tabs === 0);
            assert.deepEqual(link.stats(), { tabs: 0, pending: 0, queued: 0, lanes: 0 });
        }
        link.close();
    });

    it("fails the call it was running and drops its timer, so nothing keeps the process alive", async () => {
        const link = await start(PORT + 5);
        const tab = openTab(link.status().connection, ORIGIN, { label: "slow" });
        await tab.host.registerTool(tabTool("demo.hang", () => new Promise(() => {}), true));
        await until(() => link.status().tabs.some((item) => item.toolCount === 1));
        const hanging = link.call("demo.hang", {}, undefined, "slow");
        await until(() => link.stats().pending === 1);
        tab.controller.abort();
        await assert.rejects(hanging, /The tab disconnected/);
        assert.deepEqual(link.stats(), { tabs: 0, pending: 0, queued: 0, lanes: 0 });
        link.close();
    });

    it("clears a call that was cancelled by the agent", async () => {
        const link = await start(PORT + 10);
        const tab = openTab(link.status().connection, ORIGIN, {});
        await tab.host.registerTool(tabTool("demo.hang", () => new Promise(() => {}), true));
        await until(() => link.status().tabs.some((item) => item.toolCount === 1));
        const controller = new AbortController();
        const hanging = link.call("demo.hang", {}, controller.signal);
        await until(() => link.stats().pending === 1);
        controller.abort();
        await assert.rejects(hanging, /cancelled/);
        assert.deepEqual(link.stats(), { tabs: 1, pending: 0, queued: 0, lanes: 0 });
        tab.controller.abort();
        link.close();
    });

    it("does not pile up abort listeners on a signal that outlives its calls", async () => {
        const link = await start(PORT + 15);
        const tab = openTab(link.status().connection, ORIGIN, {});
        await tab.host.registerTool(tabTool("demo.who", async () => ({ ok: true, result: 1 }), true));
        await until(() => link.status().tabs.some((item) => item.toolCount === 1));
        // a custom tool may hand every call the same long-lived signal
        const lasting = new AbortController();
        try {
            for (let i = 0; i < 30; i += 1) await link.call("demo.who", {}, lasting.signal);
            assert.equal(getEventListeners(lasting.signal, "abort").length, 0);
        } finally {
            // a failed assertion must not leave a listening relay behind, it would keep the test process alive
            tab.controller.abort();
            link.close();
        }
    });
});
