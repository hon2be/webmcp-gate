// A2UI through the real relay: the agent shows an interface in a tab and reads what the person did, over MCP and the tab socket
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as a2 from "../packages/a2ui/dist/agent.mjs";
import { registerA2ui } from "../packages/a2ui/dist/client.mjs";
import { makeProject, openTab, startAgent, tabTool, trustProject, until } from "./_helpers.mjs";

const PORT = 43900 + Math.floor(Math.random() * 40) * 5;
const { ui, path, format } = a2;

const form = (surfaceId = "form") => a2.createSurface(surfaceId, [
    ui.Column("root", { children: ["name", "send"] }),
    ui.TextField("name", { label: "Name", value: path("/form/name") }),
    ui.Text("send-label", { text: "Send" }),
    ui.Button("send", { child: "send-label", action: a2.event("submit", { name: path("/form/name") }, format("Sent by ${/form/name}")) }),
], { dataModel: { form: { name: "Ann" } }, sendDataModel: true });

const names = async (relay) => (await relay.client.listTools()).tools.map((tool) => tool.name);

describe("a2ui tools are opt-in", () => {
    it("are not offered unless the config turns them on", async () => {
        const relay = await startAgent({ port: PORT });
        try {
            const tools = await names(relay);
            assert.equal(tools.includes("a2ui_render"), false);
            assert.equal(tools.includes("a2ui_events"), false);
        } finally { await relay.client.close(); }
    });

    it("are offered, with the guide the agent needs, when extras.a2ui is on", async () => {
        const project = await makeProject("export default { extras: { a2ui: true } };");
        trustProject(project);
        const relay = await startAgent({ project, port: PORT + 5 });
        try {
            const tools = (await relay.client.listTools()).tools;
            const render = tools.find((tool) => tool.name === "a2ui_render");
            assert.ok(render);
            assert.match(render.description, /createSurface/);
            assert.match(render.description, /formatString/);
            assert.equal(render.annotations.readOnlyHint, false);
            assert.equal(tools.find((tool) => tool.name === "a2ui_events").annotations.readOnlyHint, true);
        } finally { await relay.client.close(); }
    });

    it("refuses a config that gives extras.a2ui something that is not a switch", async () => {
        const project = await makeProject("export default { extras: { a2ui: 'yes' } };");
        trustProject(project);
        const relay = await startAgent({ project, port: PORT + 10 });
        try {
            const status = (await relay.use("status")).data;
            assert.match(status.notice ?? "", /extras\.a2ui/);
            assert.equal((await names(relay)).includes("a2ui_render"), false);
        } finally { await relay.client.close(); }
    });
});

describe("a2ui over the relay", () => {
    let relay;
    let tab;
    let client;

    before(async () => {
        const project = await makeProject("export default { extras: { a2ui: true } };");
        trustProject(project);
        relay = await startAgent({ project, port: PORT + 15, timeout: 4000 });
        tab = openTab((await relay.use("status")).data.connection, undefined, { label: "editor", kind: "editor" });
        client = await registerA2ui(tab.host, {});
        await until(async () => (await relay.use("status")).data.tab?.toolCount === 3);
    });

    after(async () => {
        tab?.controller.abort();
        await relay?.client.close();
    });

    it("shows a surface and says what was drawn", async () => {
        const { data, isError } = await relay.use("a2ui_render", { messages: [form()] });
        assert.equal(isError, false);
        assert.equal(data.ok, true);
        assert.equal(data.result.applied, 1);
        assert.deepEqual(data.result.surfaces.map((surface) => [surface.surfaceId, surface.hasRoot, surface.components]), [["form", true, 4]]);
        assert.equal(data.result.rendererDataModel, undefined, "what the page holds is not handed back when a surface is drawn");
        assert.ok(client.store.surface("form"), "it is in the tab's store");
    });

    it("refuses bad messages before the page sees them, with the path of each problem", async () => {
        const before = client.store.summaries().length;
        const { data, isError } = await relay.use("a2ui_render", { messages: [
            { version: "1.0", createSurface: { surfaceId: "bad", components: [{ id: "root", component: "Text" }, { id: "x", component: "Column", children: [{ id: "n" }] }] } },
        ] });
        assert.equal(isError, true);
        assert.match(data.error, /Nothing was sent to the page/);
        assert.deepEqual(data.issues.map((issue) => issue.path).sort(), ["/0/createSurface/components/0/text", "/0/createSurface/components/1/children"]);
        assert.equal(client.store.summaries().length, before);
    });

    it("hands back what the page refused, and still applies the rest", async () => {
        const { data, isError } = await relay.use("a2ui_render", { messages: [
            a2.updateDataModel("ghost", 1, "/x"),
            a2.createSurface("extra", [ui.Text("root", { text: "x" })]),
        ] });
        assert.equal(isError, true);
        assert.equal(data.result.applied, 1);
        assert.equal(data.result.errors[0].code, "UNKNOWN_SURFACE");
        assert.ok(client.store.surface("extra"));
        await relay.use("a2ui_render", { messages: [a2.deleteSurface("extra")] });
    });

    it("waits for the person and returns what they pressed", async () => {
        const first = await relay.use("a2ui_events", { waitMs: 0 });
        assert.deepEqual(first.data.result.events, []);
        const waiting = relay.use("a2ui_events", { after: first.data.result.next, waitMs: 3000 });
        setTimeout(() => {
            client.store.setData("form", ["form", "name"], "Cara");
            client.store.dispatchAction("form", "send", client.store.surface("form").components.get("send").action);
        }, 100);
        const { data, isError } = await waiting;
        assert.equal(isError, false);
        const [event] = data.result.events;
        assert.equal(event.action.name, "submit");
        assert.deepEqual(event.action.context, { name: "Cara" });
        assert.equal(event.action.userMessage, "Sent by Cara");
        assert.equal(event.action.surfaceId, "form");
        assert.equal(data.result.next, event.seq);
        assert.equal(data.result.rendererDataModel, undefined, "not on the reply as a whole");
        assert.deepEqual(event.rendererDataModel.surfaces.form.form, { name: "Cara" }, "the form values ride along with the press, for a surface that asked for them");
        const again = await relay.use("a2ui_events", { after: first.data.result.next });
        assert.equal(again.data.result.events.length, 1, "asking again for the same range gives the same event");
        const empty = await relay.use("a2ui_events", { after: data.result.next });
        assert.deepEqual(empty.data.result.events, []);
    });

    it("lets the page describe what it can draw", async () => {
        const { data } = await relay.use("read", { name: "a2ui.describe" });
        assert.equal(data.result.rendererCapabilities["1.0"].supportedCatalogIds[0], "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json");
        assert.ok(data.result.components.Button.required.includes("action"));
        assert.ok(data.result.functions.includes("formatString"));
    });

    it("lets a surface be replaced after deleteSurface, and not before", async () => {
        const twice = await relay.use("a2ui_render", { messages: [form()] });
        assert.equal(twice.isError, true);
        assert.equal(twice.data.result.errors[0].code, "SURFACE_EXISTS");
        const swapped = await relay.use("a2ui_render", { messages: [a2.deleteSurface("form"), form()] });
        assert.equal(swapped.isError, false);
    });
});

describe("a2ui on a page that is not a renderer", () => {
    it("says what the page has to register", async () => {
        const project = await makeProject("export default { extras: { a2ui: true } };");
        trustProject(project);
        const relay = await startAgent({ project, port: PORT + 20 });
        const tab = openTab((await relay.use("status")).data.connection);
        try {
            await tab.host.registerTool(tabTool("other", async () => ({ ok: true, result: 1 }), true));
            await until(async () => (await relay.use("status")).data.tab?.toolCount === 1);
            const { data, isError } = await relay.use("a2ui_render", { messages: [form()] });
            assert.equal(isError, true);
            assert.match(data, /cannot show A2UI/);
            assert.match(data, /registerA2ui/);
            const events = await relay.use("a2ui_events", {});
            assert.equal(events.isError, true);
        } finally {
            tab.controller.abort();
            await relay.client.close();
        }
    });

    it("says to connect a page when none is connected", async () => {
        const project = await makeProject("export default { extras: { a2ui: true } };");
        trustProject(project);
        const relay = await startAgent({ project, port: PORT + 25 });
        try {
            const { data, isError } = await relay.use("a2ui_render", { messages: [form()] });
            assert.equal(isError, true);
            assert.match(data, /No tab is connected/);
        } finally { await relay.client.close(); }
    });
});
