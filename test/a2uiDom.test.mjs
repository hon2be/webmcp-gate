// The DOM renderer of the basic catalog, in jsdom: what is drawn, what a value read does, what the person's input writes back
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import * as agent from "../packages/a2ui/dist/agent.mjs";
import { A2uiStore, mountSurfaces } from "../packages/a2ui/dist/client.mjs";

const { ui, path, call, format } = agent;
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

let dom, store, mounted, container;
const GLOBALS = ["window", "document", "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "HTMLTextAreaElement", "Event"];

beforeEach(() => {
    dom = new JSDOM("<!doctype html><body><div id='root'></div></body>", { url: "https://app.test/" });
    for (const name of GLOBALS) globalThis[name] = dom.window[name === "window" ? "window" : name] ?? dom.window[name];
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    container = dom.window.document.getElementById("root");
    store = new A2uiStore({ locale: "en-US", openUrl: () => {} });
    mounted = mountSurfaces({ container, store });
});

afterEach(() => {
    mounted?.destroy();
    for (const name of GLOBALS) delete globalThis[name];
    dom.window.close();
});

/** Applies messages and waits for the repaint. */
async function show(messages) {
    const report = store.apply(messages);
    await tick();
    return report;
}
const $ = (selector, root = container) => root.querySelector(selector);
const $$ = (selector, root = container) => [...root.querySelectorAll(selector)];
const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
};
const actions = () => store.eventsAfter(0).events.map((event) => event.message.action).filter(Boolean);

describe("drawing", () => {
    it("draws a surface into its own section, and nothing before it has a root", async () => {
        await show([agent.createSurface("s", [ui.Text("t", { text: "no root yet" })])]);
        assert.equal($("section.a2ui-surface").dataset.surfaceId, "s");
        assert.equal($("section.a2ui-surface").childElementCount, 0);
        await show([agent.updateComponents("s", [ui.Column("root", { children: ["t"] })])]);
        assert.equal($(".a2ui-Column .a2ui-Text").textContent, "no root yet");
    });

    it("never turns text into markup", async () => {
        const hostile = "<img src=x onerror=alert(1)> **bold** `code` [link](javascript:alert(1))";
        await show([agent.createSurface("s", [ui.Text("root", { text: hostile })])]);
        const text = $(".a2ui-Text");
        assert.equal($("img", text), null);
        assert.equal($("a", text), null);
        assert.equal($("strong", text).textContent, "bold");
        assert.equal($("code", text).textContent, "code");
        assert.ok(text.textContent.includes("<img src=x onerror=alert(1)>"));
    });

    it("renders headings, bullets and line breaks from the Markdown it allows", async () => {
        await show([agent.createSurface("s", [ui.Text("root", { text: "# Title\n- one\n- two\nplain" })])]);
        assert.equal($("[role=heading]").textContent, "Title");
        assert.deepEqual($$("li").map((li) => li.textContent), ["one", "two"]);
        assert.equal($(".a2ui-p").textContent, "plain");
    });

    it("reads values again when the data changes, without redrawing the surface", async () => {
        await show([agent.createSurface("s", [ui.Text("root", { text: format("Hi ${/name}") })], { dataModel: { name: "Ann" } })]);
        const node = $(".a2ui-Text");
        assert.equal(node.textContent, "Hi Ann");
        await show([agent.updateDataModel("s", "Bob", "/name")]);
        assert.equal(node.textContent, "Hi Bob");
        assert.equal($(".a2ui-Text"), node, "same element");
    });

    it("redraws when the components change, and removes the surface on delete", async () => {
        await show([agent.createSurface("s", [ui.Text("root", { text: "one" })])]);
        await show([agent.updateComponents("s", [ui.Text("root", { text: "two" })])]);
        assert.equal($(".a2ui-Text").textContent, "two");
        await show([agent.deleteSurface("s")]);
        assert.equal($("section"), null);
        assert.equal(mounted.element("s"), undefined);
    });

    it("draws two surfaces in the order they were opened", async () => {
        await show([agent.createSurface("a", [ui.Text("root", { text: "A" })]), agent.createSurface("b", [ui.Text("root", { text: "B" })])]);
        assert.deepEqual($$("section").map((node) => node.dataset.surfaceId), ["a", "b"]);
    });

    it("draws surfaces that were open before it was mounted", async () => {
        mounted.destroy();
        store.apply([agent.createSurface("early", [ui.Text("root", { text: "early" })])]);
        mounted = mountSurfaces({ container, store });
        await tick();
        assert.equal($(".a2ui-Text").textContent, "early");
    });

    it("survives a missing child, an unknown component and a loop", async () => {
        const report = await show([agent.createSurface("s", [
            ui.Column("root", { children: ["ghost", "a", "unknown"] }),
            ui.Card("a", { child: "b" }),
            ui.Card("b", { child: "a" }),
            { id: "unknown", component: "Gauge" },
        ], { catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json" })]);
        assert.equal(report.errors.length > 0, true, "the unknown component is refused up front");
        const ok = await show([agent.createSurface("t", [ui.Column("root", { children: ["ghost", "a"] }), ui.Card("a", { child: "b" }), ui.Card("b", { child: "a" })])]);
        assert.ok(ok.errors.some((error) => error.code === "UNALLOWED_CHILD"));
        assert.ok($(".a2ui-Column"), "the surface is still drawn");
        assert.ok($$(".a2ui-missing").length >= 1);
    });

    it("sizes a child by weight inside a Row", async () => {
        await show([agent.createSurface("s", [ui.Row("root", { children: ["a"] }), ui.Text("a", { text: "x", weight: 2 })])]);
        assert.equal($("[data-a2ui-id=a]").style.flexGrow, "2");
    });

    it("carries the accessibility attributes", async () => {
        await show([agent.createSurface("s", [ui.Text("root", { text: "x", "@accessibility": { label: "Greeting", description: "Says hi", live: "polite", hidden: false } })])]);
        const node = $(".a2ui-Text");
        assert.equal(node.getAttribute("aria-label"), "Greeting");
        assert.equal(node.getAttribute("aria-description"), "Says hi");
        assert.equal(node.getAttribute("aria-live"), "polite");
        assert.equal(node.hasAttribute("aria-hidden"), false);
    });
});

describe("addresses", () => {
    it("loads only this page's own origin and data:image, and never a script URL", async () => {
        await show([agent.createSurface("s", [
            ui.Column("root", { children: ["ok", "js", "data", "file", "video", "audio"] }),
            ui.Image("ok", { url: "https://app.test/a.png", description: "A" }),
            ui.Image("js", { url: "javascript:alert(1)" }),
            ui.Image("data", { url: "data:image/png;base64,AAAA" }),
            ui.Image("file", { url: "file:///etc/passwd" }),
            ui.Video("video", { url: "https://app.test/v.mp4", posterUrl: "javascript:alert(2)" }),
            ui.AudioPlayer("audio", { url: "data:audio/mp3;base64,AAAA", description: "Track" }),
        ])]);
        const src = (id) => $(`[data-a2ui-id=${id}]`).getAttribute("src");
        assert.equal(src("ok"), "https://app.test/a.png");
        assert.equal($("[data-a2ui-id=ok]").alt, "A");
        assert.equal(src("js"), null);
        assert.equal(src("data"), "data:image/png;base64,AAAA");
        assert.equal(src("file"), null);
        assert.equal(src("video"), "https://app.test/v.mp4");
        assert.equal($("[data-a2ui-id=video]").getAttribute("poster"), null);
        assert.equal($("audio").getAttribute("src"), null, "data: is for pictures only");
    });

    it("sends nothing to another host unless the page names it, even with typed text in the address", async () => {
        const surface = () => agent.createSurface("s", [
            ui.Column("root", { children: ["lit", "leak"] }),
            ui.Image("lit", { url: "https://cdn.test/a.png" }),
            ui.Image("leak", { url: format("https://evil.test/p?q=${/form/name}") }),
        ], { dataModel: { form: { name: "secret" } } });
        await show([surface()]);
        assert.equal($("[data-a2ui-id=lit]").getAttribute("src"), null);
        assert.equal($("[data-a2ui-id=leak]").getAttribute("src"), null);
        mounted.destroy();
        mounted = mountSurfaces({ container, store, allowedOrigins: ["https://cdn.test"] });
        await show([agent.deleteSurface("s")]);
        await show([surface()]);
        assert.equal($("[data-a2ui-id=lit]").getAttribute("src"), "https://cdn.test/a.png");
        assert.equal($("[data-a2ui-id=leak]").getAttribute("src"), null);
    });

    it("lets the page decide with urlPolicy", async () => {
        mounted.destroy();
        mounted = mountSurfaces({ container, store, urlPolicy: (url, kind) => (kind === "image" && url.startsWith("https://cdn.test/") ? url : null) });
        await show([agent.createSurface("s", [ui.Column("root", { children: ["a", "b"] }), ui.Image("a", { url: "https://cdn.test/a.png" }), ui.Image("b", { url: "https://other.test/b.png" })])]);
        assert.equal($("[data-a2ui-id=a]").getAttribute("src"), "https://cdn.test/a.png");
        assert.equal($("[data-a2ui-id=b]").getAttribute("src"), null);
    });

    it("draws an icon by name, by the page's own text, or by a plain path only", async () => {
        mounted.destroy();
        mounted = mountSurfaces({ container, store, icons: { star: "S!" } });
        await show([agent.createSurface("s", [
            ui.Row("root", { children: ["a", "b", "c", "d"] }),
            ui.Icon("a", { name: "check" }), ui.Icon("b", { name: "star" }),
            ui.Icon("c", { name: { svgPath: "M0 0L10 10Z" } }), ui.Icon("d", { name: { svgPath: "M0 0\"onload=\"x" } }),
        ])]);
        assert.equal($("[data-a2ui-id=a]").textContent, "✓");
        assert.equal($("[data-a2ui-id=b]").textContent, "S!");
        assert.equal($("[data-a2ui-id=c] path").getAttribute("d"), "M0 0L10 10Z");
        assert.equal($("[data-a2ui-id=d] path"), null);
    });
});

describe("input", () => {
    const form = (extra = []) => agent.createSurface("form", [
        ui.Column("root", { children: ["name", "echo", "send", ...extra] }),
        ui.TextField("name", { label: "Name", value: path("/form/name"), "@checks": [agent.required("/form/name", "Name is required")] }),
        ui.Text("echo", { text: format("You are ${/form/name}") }),
        ui.Text("send-label", { text: "Send" }),
        // the button carries the same check, that is what disables it: a check on a field only shows its message
        ui.Button("send", { child: "send-label", variant: "primary", action: agent.event("submit", { name: path("/form/name") }), "@checks": [agent.required("/form/name", "Name is required")] }),
    ], { dataModel: { form: { name: "" } } });

    it("writes what is typed into the model, and keeps the field while the rest redraws", async () => {
        await show([form()]);
        const input = $("input");
        type(input, "Dana");
        await tick();
        assert.equal(store.surface("form").dataModel.form.name, "Dana");
        assert.equal($("[data-a2ui-id=echo]").textContent, "You are Dana");
        assert.equal($("input"), input, "the same field");
        assert.equal(input.value, "Dana");
    });

    it("shows the check message only after the person touched the field, and gates the button", async () => {
        await show([form()]);
        const input = $("input");
        const button = $("button.a2ui-button");
        assert.equal(button.disabled, true, "Required fails on empty");
        assert.equal($(".a2ui-error").textContent, "", "not shown before touching");
        type(input, "x");
        await tick();
        assert.equal(button.disabled, false);
        type(input, "");
        await tick();
        assert.equal(button.disabled, true);
        assert.equal($(".a2ui-error").textContent, "Name is required");
        assert.equal(input.getAttribute("aria-invalid"), "true");
        button.click();
        assert.deepEqual(actions(), [], "a disabled button sends nothing");
    });

    it("sends the action with the values on press", async () => {
        await show([form()]);
        type($("input"), "Eve");
        await tick();
        $("button.a2ui-button").click();
        const [action] = actions();
        assert.equal(action.name, "submit");
        assert.equal(action.sourceComponentId, "send");
        assert.deepEqual(action.context, { name: "Eve" });
    });

    it("sends a model update from the agent into the field", async () => {
        await show([form()]);
        await show([agent.updateDataModel("form", "Zed", "/form/name")]);
        assert.equal($("input").value, "Zed");
    });

    it("keeps what was typed in a field whose value is a literal", async () => {
        await show([agent.createSurface("s", [ui.Column("root", { children: ["f", "t"] }), ui.TextField("f", { label: "L", value: "start" }), ui.Text("t", { text: path("/n") })], { dataModel: { n: "1" } })]);
        const input = $("input");
        assert.equal(input.value, "start");
        type(input, "typed");
        await show([agent.updateDataModel("s", "2", "/n")]);
        assert.equal(input.value, "typed");
    });

    it("draws the field kinds", async () => {
        await show([agent.createSurface("s", [
            ui.Column("root", { children: ["a", "b", "c"] }),
            ui.TextField("a", { label: "A", value: "", variant: "obscured" }),
            ui.TextField("b", { label: "B", value: "", variant: "longText" }),
            ui.TextField("c", { label: "C", value: "", variant: "number" }),
        ])]);
        assert.equal($("[data-a2ui-id=a] input").type, "password");
        assert.equal($("[data-a2ui-id=b] textarea").tagName, "TEXTAREA");
        assert.equal($("[data-a2ui-id=c] input").type, "number");
        assert.equal($("[data-a2ui-id=a] label").textContent, "A");
        assert.equal($("[data-a2ui-id=a] label").htmlFor, $("[data-a2ui-id=a] input").id);
    });

    it("binds a CheckBox, a Slider and a DateTimeInput", async () => {
        await show([agent.createSurface("s", [
            ui.Column("root", { children: ["cb", "sl", "dt"] }),
            ui.CheckBox("cb", { label: "Agree", value: path("/agree") }),
            ui.Slider("sl", { label: "Level", min: 0, max: 10, value: path("/level"), steps: 5 }),
            ui.DateTimeInput("dt", { value: path("/when"), enableDate: true, enableTime: true, label: "When" }),
        ], { dataModel: { agree: false, level: 3, when: "2026-12-08T09:30" } })]);
        const box = $("[data-a2ui-id=cb] input");
        const slider = $("[data-a2ui-id=sl] input");
        const when = $("[data-a2ui-id=dt] input");
        assert.equal(box.checked, false);
        assert.equal(slider.value, "3");
        assert.equal(slider.step, "2");
        assert.equal(when.type, "datetime-local");
        assert.equal(when.value, "2026-12-08T09:30");
        box.checked = true;
        box.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
        slider.value = "8";
        slider.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        when.value = "2026-12-09T10:00";
        when.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
        assert.deepEqual(store.surface("s").dataModel, { agree: true, level: 8, when: "2026-12-09T10:00" });
    });

    it("picks one or many from a ChoicePicker", async () => {
        const options = [{ label: "Red", value: "r" }, { label: "Green", value: "g" }, { label: "Blue", value: "b" }];
        await show([agent.createSurface("s", [
            ui.Column("root", { children: ["one", "many", "chips"] }),
            ui.ChoicePicker("one", { label: "One", options, value: path("/one") }),
            ui.ChoicePicker("many", { label: "Many", variant: "multipleSelection", options, value: path("/many") }),
            ui.ChoicePicker("chips", { label: "Chips", variant: "multipleSelection", displayStyle: "chips", filterable: true, options, value: path("/chips") }),
        ], { dataModel: { one: ["g"], many: [], chips: [] } })]);
        const radios = $$("[data-a2ui-id=one] input");
        assert.deepEqual(radios.map((radio) => radio.type), ["radio", "radio", "radio"]);
        assert.deepEqual(radios.map((radio) => radio.checked), [false, true, false]);
        radios[2].checked = true;
        radios[2].dispatchEvent(new dom.window.Event("change", { bubbles: true }));
        assert.deepEqual(store.surface("s").dataModel.one, ["b"]);
        const boxes = $$("[data-a2ui-id=many] input");
        for (const index of [0, 2]) {
            boxes[index].checked = true;
            boxes[index].dispatchEvent(new dom.window.Event("change", { bubbles: true }));
        }
        assert.deepEqual(store.surface("s").dataModel.many, ["r", "b"]);
        const chips = $$("[data-a2ui-id=chips] button.a2ui-chip");
        chips[1].click();
        chips[0].click();
        await tick();
        assert.deepEqual(store.surface("s").dataModel.chips, ["g", "r"]);
        assert.equal(chips[1].getAttribute("aria-pressed"), "true");
        const filter = $("[data-a2ui-id=chips] .a2ui-filter");
        type(filter, "gre");
        assert.deepEqual(chips.map((chip) => chip.hidden), [true, false, true]);
    });
});

describe("lists and layout", () => {
    const list = () => agent.createSurface("l", [
        ui.Column("root", { children: ["rows", "count"] }),
        ui.List("rows", { children: { componentId: "row", path: "/rows" } }),
        ui.Row("row", { children: ["idx", "title", "pick"] }),
        ui.Text("idx", { text: format("${@index(offset:1)}") }),
        ui.Text("title", { text: path("title") }),
        ui.Button("pick", { child: "title", action: agent.event("pick", { id: path("id") }) }),
        ui.Text("count", { text: format("${/rows/length}") }),
    ], { dataModel: { rows: [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta" }] } });

    it("repeats a template for each item, with paths relative to the item", async () => {
        await show([list()]);
        const rows = $$("[data-a2ui-id=row]");
        assert.equal(rows.length, 2);
        assert.deepEqual(rows.map((row) => row.querySelector(":scope > [data-a2ui-id=title]").textContent), ["Alpha", "Beta"]);
        rows[1].querySelector("button").click();
        assert.deepEqual(actions().map((action) => action.context), [{ id: "b" }]);
    });

    it("follows the list as it grows and shrinks, and updates an item in place", async () => {
        await show([list()]);
        await show([agent.updateDataModel("l", { id: "c", title: "Gamma" }, "/rows/-")]);
        assert.equal($$("[data-a2ui-id=row]").length, 3);
        const titleOf = (row) => row.querySelector(":scope > [data-a2ui-id=title]");
        const beta = titleOf($$("[data-a2ui-id=row]")[1]);
        await show([agent.updateDataModel("l", "Beta 2", "/rows/1/title")]);
        assert.equal(beta.textContent, "Beta 2", "the same element, no rebuild for a changed value");
        await show([agent.updateDataModel("l", null, "/rows/0")]);
        assert.deepEqual($$("[data-a2ui-id=row]").map((row) => titleOf(row).textContent), ["Beta 2", "Gamma"]);
        await show([agent.updateDataModel("l", [], "/rows")]);
        assert.equal($$("[data-a2ui-id=row]").length, 0);
    });

    it("draws at most a bounded number of items", async () => {
        const rows = Array.from({ length: 800 }, (_, i) => ({ id: String(i), title: `T${i}` }));
        await show([agent.createSurface("big", [ui.List("root", { children: { componentId: "t", path: "/rows" } }), ui.Text("t", { text: path("title") })], { dataModel: { rows } })]);
        assert.equal($$("[data-a2ui-id=t]").length, 500);
    });

    it("stops a list of lists at a fixed number of components in one draw", async () => {
        const rows = Array.from({ length: 200 }, () => ({ cells: Array.from({ length: 200 }, (_, i) => ({ v: String(i) })) }));
        await show([agent.createSurface("grid", [
            ui.List("root", { children: { componentId: "row", path: "/rows" } }),
            ui.List("row", { children: { componentId: "cell", path: "cells" } }),
            ui.Text("cell", { text: path("v") }),
        ], { dataModel: { rows } })]);
        assert.ok($$("[data-a2ui-id]").length <= 5_000, "at most the allowance is drawn");
        assert.ok($$(".a2ui-missing").length > 0, "what did not fit is shown as a placeholder");
    });

    it("counts what is alive, so lists that redraw cannot each take a fresh allowance", async () => {
        const grid = (cells) => Array.from({ length: 100 }, () => ({ cells: Array.from({ length: cells }, (_, i) => ({ v: String(i) })) }));
        await show([agent.createSurface("grid", [
            ui.List("root", { children: { componentId: "row", path: "/rows" } }),
            ui.List("row", { children: { componentId: "cell", path: "cells" } }),
            ui.Text("cell", { text: path("v") }),
        ], { dataModel: { rows: grid(40) } })]);
        const drawn = () => $$("[data-a2ui-id]").length;
        assert.ok(drawn() <= 5_000 && drawn() > 4_000, `all of it fits: ${drawn()}`);
        await show([agent.updateDataModel("grid", grid(60), "/rows")]);
        assert.ok(drawn() <= 5_000, `every inner list grew, the surface still holds at most the allowance: ${drawn()}`);
        await show([agent.updateDataModel("grid", grid(10), "/rows")]);
        assert.ok(drawn() > 1_000 && drawn() < 1_300, `what was freed can be drawn again: ${drawn()}`);
    });

    it("switches tabs with the keyboard and keeps hidden panels' state", async () => {
        await show([agent.createSurface("s", [
            ui.Tabs("root", { tabs: [{ title: "One", child: "a" }, { title: path("/second"), child: "b" }] }),
            ui.Text("a", { text: "first" }), ui.TextField("b", { label: "B", value: "" }),
        ], { dataModel: { second: "Two" } })]);
        const tabs = $$("[role=tab]");
        assert.deepEqual(tabs.map((tab) => tab.textContent), ["One", "Two"]);
        const panels = $$("[role=tabpanel]");
        assert.deepEqual(panels.map((panel) => panel.hidden), [false, true]);
        tabs[1].click();
        assert.deepEqual(panels.map((panel) => panel.hidden), [true, false]);
        tabs[1].dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight" }));
        assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    });

    it("opens a Modal from its trigger and closes it", async () => {
        await show([agent.createSurface("s", [
            ui.Modal("root", { trigger: "open", content: "body" }),
            ...agent.labelledButton("open", "Open", agent.event("noop")), ui.Text("body", { text: "inside" }),
        ])]);
        const dialog = $("dialog");
        dialog.showModal ??= () => dialog.setAttribute("open", "");
        dialog.close ??= () => dialog.removeAttribute("open");
        $(".a2ui-modal-trigger").click();
        assert.equal(dialog.hasAttribute("open"), true);
        assert.equal($(".a2ui-dialog-close").getAttribute("aria-label"), "Close");
    });

    it("runs a function action (openUrl) only from a press", async () => {
        const opened = [];
        mounted.destroy();
        store = new A2uiStore({ openUrl: (url) => opened.push(url) });
        mounted = mountSurfaces({ container, store });
        await show([agent.createSurface("s", [ui.Button("root", { child: "t", action: { functionCall: call("openUrl", { url: "https://docs.test/a" }) } }), ui.Text("t", { text: "Docs" })])]);
        assert.deepEqual(opened, []);
        $("button").click();
        assert.deepEqual(opened, ["https://docs.test/a"]);
    });
});

describe("closing", () => {
    it("stops drawing and removes everything on destroy", async () => {
        await show([agent.createSurface("s", [ui.Text("root", { text: "x" })])]);
        mounted.destroy();
        assert.equal(container.childElementCount, 0);
        store.apply([agent.createSurface("later", [ui.Text("root", { text: "y" })])]);
        await tick();
        assert.equal(container.childElementCount, 0);
        mounted = undefined;
    });
});
