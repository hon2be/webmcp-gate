// What a tab is: a relay-made UUID, the origin the relay saw, and the kind and label the page claims
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ORIGIN, makeProject, openTab, startAgent, tabTool, trustProject, until } from "./_helpers.mjs";
import { joinRelay } from "./independent-client.mjs";
import { TabLink } from "../packages/server/src/server/tabLink.ts";

const PORT = 43500 + Math.floor(Math.random() * 40) * 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OTHER_ORIGIN = "http://localhost:4444";

const tabsOf = async (agent) => (await agent.use("status")).data.tabs;
const join = async (agent, connection, origin, manifest, name = "demo.who") => {
    const tab = openTab(connection, origin, manifest);
    await tab.host.registerTool(tabTool(name, async () => ({ ok: true, result: manifest.label ?? "none" }), true));
    return tab;
};
const settled = async (agent, count) => until(async () => {
    const tabs = await tabsOf(agent);
    return tabs.length === count && tabs.every((tab) => tab.toolCount === 1);
});

describe("tab manifest", () => {
    it("gives every connection a new UUID and shows the origin the relay saw next to the page's claims", async () => {
        const agent = await startAgent({ port: PORT, origin: `${ORIGIN},${OTHER_ORIGIN}` });
        const { connection } = (await agent.use("status")).data;
        const first = await join(agent, connection, OTHER_ORIGIN, { kind: "editor", label: "main" });
        await settled(agent, 1);
        const [seen] = await tabsOf(agent);
        assert.match(seen.id, UUID);
        // the page said no url, so the origin can only have come from the socket
        assert.equal(seen.origin, OTHER_ORIGIN);
        assert.equal(seen.url, "");
        assert.equal(seen.kind, "editor");
        assert.equal(seen.label, "main");
        first.controller.abort();
        await until(async () => (await tabsOf(agent)).length === 0);
        const second = await join(agent, connection, ORIGIN, { kind: "editor", label: "main" });
        await settled(agent, 1);
        const [again] = await tabsOf(agent);
        assert.match(again.id, UUID);
        assert.notEqual(again.id, seen.id);
        second.controller.abort();
        await agent.client.close();
    });

    it("a tab that names nothing has no kind and no label, and still works", async () => {
        const agent = await startAgent({ port: PORT + 5 });
        const { connection } = (await agent.use("status")).data;
        const tab = await join(agent, connection, ORIGIN, {});
        await settled(agent, 1);
        const [seen] = await tabsOf(agent);
        assert.equal(seen.kind, null);
        assert.equal(seen.label, null);
        assert.deepEqual((await agent.use("read", { name: "demo.who" })).data, { ok: true, result: "none" });
        tab.controller.abort();
        await agent.client.close();
    });

    it("`tab` takes a label as well as an id, and search names a tab by its label", async () => {
        const agent = await startAgent({ port: PORT + 10 });
        const { connection } = (await agent.use("status")).data;
        const tabs = [await join(agent, connection, ORIGIN, { label: "editor" }), await join(agent, connection, ORIGIN, { label: "preview" })];
        await settled(agent, 2);
        assert.equal((await agent.use("read", { name: "demo.who", tab: "preview" })).data.result, "preview");
        const [editor] = (await tabsOf(agent)).filter((tab) => tab.label === "editor");
        assert.equal((await agent.use("read", { name: "demo.who", tab: editor.id })).data.result, "editor");
        const found = (await agent.use("search", { query: "who" })).data.tools;
        // a result names a tab by its id, and shows the label next to it
        assert.deepEqual(found.map((tool) => tool.label).sort(), ["editor", "preview"]);
        assert.ok(found.every((tool) => UUID.test(tool.tab)));
        // without `tab` it has to say which ones there are
        const missing = await agent.use("read", { name: "demo.who" });
        assert.equal(missing.isError, true);
        assert.match(missing.data, /Pass `tab` \(id or label\)/);
        assert.match(missing.data, /"editor"/);
        // an id from another relay (or a label nobody has) reaches nothing
        const stray = await agent.use("read", { name: "demo.who", tab: "00000000-0000-4000-8000-000000000000" });
        assert.equal(stray.isError, true);
        assert.match(stray.data, /No tab/);
        tabs.forEach((tab) => tab.controller.abort());
        await agent.client.close();
    });

    it("refuses a second tab with a label that is taken, and frees the label when its owner leaves", async () => {
        const agent = await startAgent({ port: PORT + 15 });
        const { connection } = (await agent.use("status")).data;
        const owner = await join(agent, connection, ORIGIN, { label: "editor" });
        await settled(agent, 1);
        const twin = openTab(connection, ORIGIN, { label: "editor" });
        await until(() => twin.states.includes("bad-manifest"));
        assert.equal((await tabsOf(agent)).length, 1);
        // the refused page did not disturb the owner
        assert.equal((await agent.use("read", { name: "demo.who" })).data.result, "editor");
        owner.controller.abort();
        await until(async () => (await tabsOf(agent)).length === 0);
        const next = await join(agent, connection, ORIGIN, { label: "editor" });
        await until(() => next.states.includes("connected"));
        next.controller.abort();
        await agent.client.close();
    });

    it("limits kinds to the config's list when there is one", async () => {
        const project = await makeProject('export default { kinds: ["editor", "preview"] };');
        trustProject(project);
        const agent = await startAgent({ project, port: PORT + 20 });
        const { connection, notice } = (await agent.use("status")).data;
        assert.equal(notice, null);
        const allowed = openTab(connection, ORIGIN, { kind: "preview" });
        await until(() => allowed.states.includes("connected"));
        const unknown = openTab(connection, ORIGIN, { kind: "admin" });
        const silent = openTab(connection, ORIGIN, {});
        await until(() => unknown.states.includes("bad-manifest") && silent.states.includes("bad-manifest"));
        assert.equal((await tabsOf(agent)).length, 1);
        [allowed, unknown, silent].forEach((tab) => tab.controller.abort());
        await agent.client.close();
    });

    it("a malformed kinds list makes the config invalid, with a notice", async () => {
        const project = await makeProject('export default { kinds: ["Editor"] };');
        trustProject(project);
        const agent = await startAgent({ project, port: PORT + 25 });
        const { notice } = (await agent.use("status")).data;
        assert.match(notice, /kinds/);
        await agent.client.close();
    });

    it("the client refuses a malformed kind or label before it connects", () => {
        for (const manifest of [{ label: "Editor" }, { label: "has space" }, { kind: "1st" }, { kind: "x".repeat(33) }, { label: "" }]) {
            assert.throws(() => openTab("wgate1.41357.00000-00000-00000-00000", ORIGIN, manifest), /must match/);
        }
    });

    it("the relay refuses a malformed manifest from a client that skipped that check", async () => {
        const agent = await startAgent({ port: PORT + 30 });
        const { connection } = (await agent.use("status")).data;
        // a wrong shape is caught at hello, a wrong value only after the proof (so a page without the code learns nothing)
        await assert.rejects(joinRelay({ connection, origin: ORIGIN, tools: [], manifest: { kind: 7 } }), /\(4004\)/);
        await assert.rejects(joinRelay({ connection, origin: ORIGIN, tools: [], manifest: { label: "Not Allowed" } }), /\(4005\)/);
        await assert.rejects(joinRelay({ connection, origin: ORIGIN, tools: [], manifest: { label: "a".repeat(36) } }), /\(4005\)/);
        assert.equal((await tabsOf(agent)).length, 0);
        await agent.client.close();
    });

    it("an id settled from a label keeps meaning the same page, even after another page takes the label", async () => {
        const link = new TabLink({ origins: [ORIGIN], port: PORT + 35, portRange: 5, kinds: undefined, callTimeoutMs: 2_000, source: null, notice: null });
        assert.equal(await link.start(), true);
        const { connection } = link.status();
        try {
            const first = openTab(connection, ORIGIN, { label: "editor" });
            await first.host.registerTool(tabTool("demo.who", async () => ({ ok: true, result: "first" }), true));
            await until(() => link.status().tabs.some((tab) => tab.toolCount === 1));
            const pinned = link.resolve("editor");
            first.controller.abort();
            await until(() => link.stats().tabs === 0);
            const taker = openTab(connection, ORIGIN, { label: "editor" });
            await taker.host.registerTool(tabTool("demo.who", async () => ({ ok: true, result: "taker" }), true));
            await until(() => link.status().tabs.some((tab) => tab.toolCount === 1));
            // the label now means the taker, the id still means only the page that is gone
            assert.deepEqual(await link.call("demo.who", {}, undefined, "editor"), { ok: true, result: "taker" });
            await assert.rejects(link.call("demo.who", {}, undefined, pinned), /No tab/);
            taker.controller.abort();
        } finally {
            link.close();
        }
    });
});
