// A2UI v1.0, the parts that need no browser: checking messages, JSON Pointer, the catalog functions, the store and the agent builders
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BASIC_CATALOG_ID, formatPointer, getAt, parsePointer, resolveTokens, setAt, validateAgentMessage, validateAgentMessages, validateRendererMessage } from "../packages/a2ui/dist/index.mjs";
import * as agent from "../packages/a2ui/dist/agent.mjs";
import { A2uiStore, evaluate } from "../packages/a2ui/dist/client.mjs";

const { ui, path, call, format } = agent;
const at = (issues) => issues.map((issue) => issue.path);

/** A context for reading values, with a fixed clock and locale so dates and numbers are the same everywhere. */
const ctx = (data = {}, extra = {}) => ({ data, base: [], locale: "en-US", now: () => new Date("2026-12-08T09:30:00"), userActivated: false, ...extra });
const run = (value, data, extra) => evaluate(value, ctx(data, extra));

describe("validateAgentMessages", () => {
    const good = [agent.createSurface("s", [ui.Column("root", { children: ["t"] }), ui.Text("t", { text: "Hi" })])];

    it("accepts a surface built with the builders", () => {
        const { messages, issues } = validateAgentMessages(good);
        assert.deepEqual(issues, []);
        assert.equal(messages.length, 1);
    });

    it("says every problem at once, each with the path of its line", () => {
        const { messages, issues } = validateAgentMessages([
            { version: "1.0", createSurface: { surfaceId: "s", components: [
                { id: "root", component: "Column", children: [{ id: "x", component: "Text", text: "nested" }] },
                { id: "a", component: "Gauge" },
                { id: "b", component: "Text" },
                { id: "b", component: "Text", text: "dup", color: "red" },
                { id: "c", component: "Button", child: "b", variant: "huge", action: { event: { name: "go" } } },
                { id: "d", component: "Text", text: { "@call": "eval", args: {} } },
            ] } },
        ]);
        assert.equal(messages, null);
        const paths = at(issues);
        assert.ok(paths.includes("/0/createSurface/components/0/children"), "inline child");
        assert.ok(paths.includes("/0/createSurface/components/1/component"), "unknown component");
        assert.ok(paths.includes("/0/createSurface/components/2/text"), "missing required");
        assert.ok(paths.includes("/0/createSurface/components/3/id"), "duplicate id");
        assert.ok(paths.includes("/0/createSurface/components/3/color"), "unknown property");
        assert.ok(paths.includes("/0/createSurface/components/4/variant"), "bad enum");
        assert.ok(paths.includes("/0/createSurface/components/5/text/@call"), "unknown function");
    });

    it("needs the version and exactly one message kind", () => {
        assert.ok(at(validateAgentMessages([{ createSurface: { surfaceId: "s" } }]).issues).includes("/0/version"));
        const two = validateAgentMessages([{ version: "1.0", deleteSurface: { surfaceId: "s" }, createSurface: { surfaceId: "s" } }]);
        assert.match(two.issues[0].message, /exactly one of/);
        assert.equal(validateAgentMessages({}).messages, null);
        assert.equal(validateAgentMessages([]).messages, null);
    });

    it("needs a value in updateDataModel, null is a value", () => {
        assert.ok(at(validateAgentMessages([{ version: "1.0", updateDataModel: { surfaceId: "s", path: "/a" } }]).issues).includes("/0/updateDataModel/value"));
        assert.deepEqual(validateAgentMessages([agent.updateDataModel("s", null, "/a")]).issues, []);
        assert.ok(at(validateAgentMessages([agent.updateDataModel("s", 1, "a/b")]).issues).includes("/0/updateDataModel/path"));
    });

    it("judges only the envelope of a catalog it does not know", () => {
        const custom = [{ version: "1.0", createSurface: { surfaceId: "s", catalogId: "acme.com:ui", components: [{ id: "root", component: "Gauge", reading: 4 }] } }];
        assert.deepEqual(validateAgentMessages(custom).issues, []);
    });

    it("judges updateComponents by the catalog of the surface when it is known", () => {
        const update = { version: "1.0", updateComponents: { surfaceId: "s", components: [{ id: "g", component: "Gauge" }] } };
        assert.deepEqual(validateAgentMessage(update, 0), [], "no surface known: the name is left to the renderer");
        assert.equal(validateAgentMessage(update, 0, { catalogOf: () => BASIC_CATALOG_ID }).length, 1);
        assert.deepEqual(validateAgentMessage(update, 0, { catalogOf: () => "acme.com:ui" }), []);
    });

    it("checks what comes back from a page", () => {
        assert.deepEqual(validateRendererMessage({ version: "1.0", action: { name: "go", surfaceId: "s", sourceComponentId: "b", timestamp: "2026-12-08T00:00:00Z", context: {} } }), []);
        assert.equal(validateRendererMessage({ version: "1.0", action: { name: "go" } }).length > 0, true);
        assert.equal(validateRendererMessage({ version: "1.0" }).length, 1);
    });
});

describe("JSON Pointer", () => {
    it("splits, escapes and joins", () => {
        assert.deepEqual(parsePointer("/a~1b/c~0d/0"), ["a/b", "c~d", "0"]);
        assert.deepEqual(parsePointer("/"), []);
        assert.equal(formatPointer(["a/b", "c~d"]), "/a~1b/c~0d");
        assert.throws(() => parsePointer("a/b"));
    });

    it("reads a path from a list item when it is relative", () => {
        assert.deepEqual(resolveTokens("url", ["breeds", "2"]), ["breeds", "2", "url"]);
        assert.deepEqual(resolveTokens("/user/name", ["breeds", "2"]), ["user", "name"]);
    });

    it("sets, creates, replaces the root and deletes with null", () => {
        let model = setAt({}, ["user", "name"], "Ann");
        assert.deepEqual(model, { user: { name: "Ann" } });
        model = setAt(model, ["list"], [1, 2]);
        model = setAt(model, ["list", "-"], 3);
        model = setAt(model, ["list", "0"], 9);
        assert.deepEqual(model.list, [9, 2, 3]);
        model = setAt(model, ["list", "1"], null);
        assert.deepEqual(model.list, [9, 3]);
        model = setAt(model, ["user", "name"], null);
        assert.deepEqual(model.user, {});
        assert.deepEqual(setAt(model, [], { fresh: true }), { fresh: true });
    });

    it("refuses a way into the prototype", () => {
        for (const key of ["__proto__", "constructor", "prototype"]) assert.throws(() => setAt({}, [key, "x"], 1), /Refused/);
        assert.equal(getAt({}, ["__proto__"]), undefined);
        assert.equal(getAt({ a: 1 }, ["constructor"]), undefined);
        assert.equal({}.polluted, undefined);
    });

    it("will not go through a value that is not an object, or past the end of a list", () => {
        assert.throws(() => setAt({ a: 1 }, ["a", "b"], 2), /holds a number/);
        assert.throws(() => setAt({ a: [1] }, ["a", "5"], 2), /out of range/);
    });
});

describe("catalog functions", () => {
    const data = { user: { name: "Ann", n: 1234.5 }, items: [{ t: "x" }], empty: "", list: [], date: "2026-03-09T14:05:07" };

    it("reads paths and literals", () => {
        assert.equal(run({ "@path": "/user/name" }, data), "Ann");
        assert.equal(run({ "@path": "/nope" }, data), undefined);
        assert.equal(run("plain", data), "plain");
        assert.deepEqual(run({ plain: 1 }, data), { plain: 1 });
        assert.equal(run({ "@path": "t" }, data, { base: ["items", "0"] }), "x");
    });

    it("formatString joins text and data, with nested calls and escapes", () => {
        assert.equal(run(format("Hello ${/user/name}!"), data), "Hello Ann!");
        assert.equal(run(format("${/nope}|"), data), "|");
        assert.equal(run(format("\\${/user/name}"), data), "${/user/name}");
        assert.equal(run(format("n=${formatNumber(value:${/user/n}, decimals:1)}"), data), "n=1,234.5");
        assert.equal(run(format("${pluralize(value:2, one:'item', other:'items')}"), data), "items");
        assert.equal(run(format("${/items/0/t} and ${t}"), data, { base: ["items", "0"] }), "x and x");
        assert.throws(() => run(format("${/user/name"), data), /never closed/);
        assert.throws(() => run(format("${eval()}"), data), /No function named eval/);
    });

    it("formats numbers, currency, dates and plurals", () => {
        assert.equal(run(call("formatNumber", { value: 1234567.891, decimals: 2 }), data), "1,234,567.89");
        assert.equal(run(call("formatNumber", { value: 1234, grouping: false }), data), "1234");
        assert.equal(run(call("formatCurrency", { value: 12.5, currency: "USD" }), data), "$12.50");
        assert.equal(run(call("formatDate", { value: { "@path": "/date" }, format: "yyyy-MM-dd HH:mm:ss" }), data), "2026-03-09 14:05:07");
        assert.equal(run(call("formatDate", { value: { "@path": "/date" }, format: "EEEE, MMMM d 'at' h:mm a" }), data), "Monday, March 9 at 2:05 PM");
        assert.equal(run(call("pluralize", { value: 1, one: "1 file", other: "files" }), data), "1 file");
        assert.equal(run(call("formatDate", { value: "nonsense" }), data), "");
    });

    it("checks values", () => {
        assert.equal(run(call("required", { value: { "@path": "/empty" } }), data), false);
        assert.equal(run(call("required", { value: { "@path": "/list" } }), data), false);
        assert.equal(run(call("required", { value: { "@path": "/user/name" } }), data), true);
        assert.equal(run(call("required", { value: 0 }), data), true, "0 is a value");
        assert.equal(run(call("length", { value: "abcd", min: 2, max: 4 }), data), true);
        assert.equal(run(call("length", { value: "a", min: 2 }), data), false);
        assert.equal(run(call("numeric", { value: "5", min: 1, max: 4 }), data), false);
        assert.equal(run(call("numeric", { value: "x" , min: 1 }), data), false);
        assert.equal(run(call("email", { value: "a@b.co" }), data), true);
        assert.equal(run(call("email", { value: "a@b" }), data), false);
        for (const bad of ["a@b..c", "@b.co", "a@@b.co", "a b@c.co", "a@b.", "a@.b", "!@" + "!.".repeat(120)]) {
            assert.equal(run(call("email", { value: bad }), data), false, bad);
        }
        assert.equal(run(call("email", { value: "a.b@c.d.example" }), data), true);
        assert.equal(run(call("email", { value: `a@${"b".repeat(260)}.co` }), data), false, "longer than 254");
        assert.equal(run(call("regex", { value: "ab12", pattern: "^[a-z]+\\d+$" }), data), true);
    });

    it("keeps the regex dialect small", () => {
        for (const pattern of ["(a)\\1", "(?<=a)b", "(?<n>a)", "\\p{L}", "a".repeat(300)]) {
            assert.throws(() => run(call("regex", { value: "a", pattern }), data), /Backreferences|at most/, pattern);
        }
        assert.throws(() => run(call("regex", { value: "a", pattern: "(" }), data), /not a valid/);
    });

    it("refuses patterns that can run for a very long time, and still runs ordinary ones", () => {
        const hang = "a".repeat(30) + "!";
        for (const pattern of ["^(a+)+$", "^(a*)*$", "^(a|a)*$", "^(a|aa)+$", "^((a+)b)*$", "^(?:a+){2,}$", "^(a+){2,5}$", "^a*a*a*a*$", "^((a|a))*$", "^((a+))+$", "^(a?){30}a{30}$", "^(a|b?)+$", "^a{1,1000}a{1,1000}a{1,1000}a{1,1000}$", "^a?a?a?a?a?a?a?a{7}$", "^" + "(a|a)".repeat(30) + "$", "^\\w+\\s+\\w+\\s+\\w+$"]) {
            const started = Date.now();
            assert.throws(() => run(call("regex", { value: hang, pattern }), data), /repeat|choice|changing length|open-ended/, pattern);
            assert.ok(Date.now() - started < 500, `${pattern} must be refused, not run`);
        }
        for (const [pattern, value, expected] of [
            ["^[a-z]+@site\\.[a-z]{2,}$", "ann@site.kr", true],
            ["^(?:010|011)-\\d{3,4}-\\d{4}$", "010-1234-5678", true],
            ["^(ab)?c+$", "abccc", true],
            ["^\\d{2,3}-\\d{3,4}-\\d{4}$", "02-123-4567", true],
            ["^\\(a+\\)$", "(aaa)", true],
            ["^[(a+]+$", "(a+", true],
            ["^(a|b)$", "b", true],
            ["^(010|011|016|017|018|019)-\\d{4}$", "016-1234", true],
        ]) assert.equal(run(call("regex", { value, pattern }), data), expected, pattern);
        assert.equal(run(call("regex", { value: "a".repeat(501), pattern: "^a+$" }), data), false, "a very long text does not match, it is not scanned");
    });

    it("combines booleans and counts from the list item", () => {
        assert.equal(run(call("and", { values: [true, { "@path": "/user/name" }] }), data), true);
        assert.equal(run(call("or", { values: [false, ""] }), data), false);
        assert.equal(run(call("not", { value: false }), data), true);
        assert.equal(run(call("@index", { offset: 1 }), data, { index: 2 }), 3);
    });

    it("opens a URL only from something the user pressed, and only http(s)", () => {
        const opened = [];
        const open = (url) => opened.push(url);
        assert.throws(() => run(call("openUrl", { url: "https://a.test/x" }), data, { openUrl: open }), /only runs from something the user pressed/);
        run(call("openUrl", { url: "https://a.test/x" }), data, { openUrl: open, userActivated: true });
        assert.deepEqual(opened, ["https://a.test/x"]);
        for (const url of ["javascript:alert(1)", "file:///etc/passwd", "relative/path"]) {
            assert.throws(() => run(call("openUrl", { url }), data, { openUrl: open, userActivated: true }), /absolute URL|http and https/, url);
        }
        assert.equal(opened.length, 1);
    });

    it("runs functions the page adds, and refuses unknown ones", () => {
        const functions = { shout: ({ value }) => String(value).toUpperCase() };
        assert.equal(run(call("shout", { value: "hi" }), data, { functions }), "HI");
        assert.throws(() => run(call("shout", { value: "hi" }), data), /No function named shout/);
    });
});

describe("A2uiStore", () => {
    const form = () => [
        agent.createSurface("form", [
            ui.Column("root", { children: ["name", "send"] }),
            ui.TextField("name", { label: "Name", value: path("/form/name") }),
            ...agent.labelledButton("send", "Send", agent.event("submit", { name: path("/form/name"), fixed: "A1" }, format("Sent by ${/form/name}")), "primary"),
        ], { dataModel: { form: { name: "Ann" } }, sendDataModel: true }),
    ];

    it("applies a list in order and tells what it did", () => {
        const store = new A2uiStore();
        const report = store.apply(form());
        assert.equal(report.applied, 1);
        assert.deepEqual(report.errors, []);
        assert.deepEqual(report.surfaces, [{ surfaceId: "form", catalogId: BASIC_CATALOG_ID, components: 4, hasRoot: true, sendDataModel: true }]);
        store.apply([agent.updateDataModel("form", "Bob", "/form/name")]);
        assert.equal(store.surface("form").dataModel.form.name, "Bob");
    });

    it("refuses one bad message and still applies the next", () => {
        const store = new A2uiStore();
        const report = store.apply([
            { version: "1.0", updateDataModel: { surfaceId: "nope", value: 1 } },
            { version: "1.0", bogus: {} },
            ...form(),
        ]);
        assert.equal(report.applied, 1);
        assert.deepEqual(report.errors.map((error) => error.code), ["UNKNOWN_SURFACE", "VALIDATION_FAILED"]);
        assert.ok(store.surface("form"));
    });

    it("does not reuse a surfaceId, caps surfaces, and knows its catalogs", () => {
        const store = new A2uiStore({ maxSurfaces: 1 });
        store.apply(form());
        assert.equal(store.apply(form()).errors[0].code, "SURFACE_EXISTS");
        const second = agent.createSurface("other", [ui.Text("root", { text: "x" })]);
        assert.equal(store.apply([second]).errors[0].code, "TOO_MANY_SURFACES");
        const other = new A2uiStore();
        assert.equal(other.apply([{ version: "1.0", createSurface: { surfaceId: "c", catalogId: "acme.com:ui", components: [{ id: "root", component: "Gauge" }] } }]).errors[0].code, "UNSUPPORTED_CATALOG");
        store.apply([agent.deleteSurface("form")]);
        assert.equal(store.apply([second]).applied, 1, "an id may be used again after deleteSurface");
    });

    it("warns about what is not there yet, and refuses a loop", () => {
        const store = new A2uiStore();
        const noRoot = store.apply([agent.createSurface("s", [ui.Text("a", { text: "x" })])]);
        assert.match(noRoot.warnings[0], /no component with id "root"/);
        store.apply([agent.deleteSurface("s")]);
        const missing = store.apply([agent.createSurface("s", [ui.Column("root", { children: ["later"] })])]);
        assert.match(missing.warnings[0], /later, which is not defined/);
        const loop = store.apply([agent.updateComponents("s", [ui.Card("root", { child: "c" }), ui.Card("c", { child: "root" })])]);
        assert.equal(loop.errors[0].code, "UNALLOWED_CHILD");
    });

    it("replaces the whole model, and removes a key with null", () => {
        const store = new A2uiStore();
        store.apply(form());
        store.apply([agent.updateDataModel("form", { fresh: 1 })]);
        assert.deepEqual(store.surface("form").dataModel, { fresh: 1 });
        store.apply([agent.updateDataModel("form", null, "/fresh")]);
        assert.deepEqual(store.surface("form").dataModel, {});
        const bad = store.apply([agent.updateDataModel("form", "text")]);
        assert.equal(bad.errors[0].code, "VALIDATION_FAILED");
    });

    it("queues an action with the values read at that moment", () => {
        const store = new A2uiStore({ now: () => new Date("2026-12-08T00:00:00Z") });
        store.apply(form());
        store.setData("form", ["form", "name"], "Cara");
        store.dispatchAction("form", "send", store.surface("form").components.get("send").action);
        const { events, next } = store.eventsAfter(0);
        assert.equal(events.length, 1);
        assert.deepEqual(events[0].message, {
            version: "1.0",
            action: { name: "submit", surfaceId: "form", sourceComponentId: "send", timestamp: "2026-12-08T00:00:00.000Z", context: { name: "Cara", fixed: "A1" }, userMessage: "Sent by Cara" },
        });
        assert.deepEqual(validateRendererMessage(events[0].message), []);
        assert.equal(next, events[0].seq);
        assert.deepEqual(store.eventsAfter(0).events, events, "reading does not remove");
        assert.deepEqual(store.eventsAfter(next).events, []);
    });

    it("reads a list item's own values for an action in a template", () => {
        const store = new A2uiStore();
        store.apply([agent.createSurface("l", [
            ui.List("root", { children: { componentId: "row", path: "/rows" } }),
            ui.Button("row", { child: "label", action: agent.event("pick", { id: path("id"), position: call("@index", { offset: 1 }) }) }),
            ui.Text("label", { text: path("title") }),
        ], { dataModel: { rows: [{ id: "a", title: "A" }, { id: "b", title: "B" }] } })]);
        store.dispatchAction("l", "row", store.surface("l").components.get("row").action, ["rows", "1"], 1);
        assert.deepEqual(store.eventsAfter(0).events[0].message.action.context, { id: "b", position: 2 });
    });

    it("attaches the data model of the surfaces that asked for it", () => {
        const store = new A2uiStore();
        assert.equal(store.rendererDataModel(), undefined);
        store.apply(form());
        store.apply([agent.createSurface("quiet", [ui.Text("root", { text: "x" })], { dataModel: { secret: 1 } })]);
        assert.deepEqual(store.rendererDataModel(), { version: "1.0", surfaces: { form: { form: { name: "Ann" } } } });
    });

    it("sends the data model with a press, as it was then, and never for what is only typed", () => {
        const store = new A2uiStore();
        store.apply(form());
        store.setData("form", ["form", "name"], "typed, not sent");
        assert.deepEqual(store.eventsAfter(0).events, [], "typing alone tells the agent nothing");
        store.dispatchAction("form", "send", store.surface("form").components.get("send").action);
        store.setData("form", ["form", "name"], "typed after");
        const [pressed] = store.eventsAfter(0).events;
        assert.deepEqual(pressed.dataModel, { version: "1.0", surfaces: { form: { form: { name: "typed, not sent" } } } });
        store.apply([agent.createSurface("quiet", [ui.Text("root", { text: "x" })], { dataModel: { secret: 1 } })]);
        store.dispatchAction("quiet", "root", { event: { name: "go" } });
        assert.equal(store.eventsAfter(pressed.seq).events[0]?.dataModel, undefined, "a surface that did not ask sends nothing");
    });

    it("waits for an event, wakes on it, and stops when asked", async () => {
        const store = new A2uiStore();
        store.apply(form());
        const action = store.surface("form").components.get("send").action;
        const waiting = store.waitForEvents(0, 5_000);
        setTimeout(() => store.dispatchAction("form", "send", action), 20);
        const woken = await waiting;
        assert.equal(woken.events.length, 1);
        const started = Date.now();
        assert.deepEqual((await store.waitForEvents(woken.next, 40)).events, []);
        assert.ok(Date.now() - started >= 35, "waited out the time");
        const controller = new AbortController();
        const cancelled = store.waitForEvents(woken.next, 5_000, controller.signal);
        controller.abort();
        assert.deepEqual((await cancelled).events, []);
    });

    it("reports a runtime problem once and keeps the surface", () => {
        const store = new A2uiStore();
        store.apply([agent.createSurface("s", [ui.Text("root", { text: format("${nope()}") })])]);
        const surface = store.surface("s");
        for (let i = 0; i < 3; i += 1) assert.equal(store.read(surface, surface.components.get("root").text), undefined);
        const errors = store.eventsAfter(0).events.map((event) => event.message.error);
        assert.equal(errors.length, 1);
        assert.equal(errors[0].code, "UNKNOWN_FUNCTION");
    });

    it("runs a function the agent asked for, but not one that needs the user", () => {
        const store = new A2uiStore({ now: () => new Date("2026-12-08T09:30:00") });
        store.apply([
            agent.callRendererFunction("c1", call("formatDate", { value: "2026-12-08T09:30:00", format: "yyyy" })),
            agent.callRendererFunction("c2", call("openUrl", { url: "https://a.test" })),
            agent.callRendererFunction("c3", call("formatDate"), "ghost"),
        ]);
        const answers = store.eventsAfter(0).events.map((event) => event.message.rendererFunctionResponse);
        assert.deepEqual(answers[0], { functionCallId: "c1", value: "2026" });
        assert.equal(answers[1].error.code, "USER_ACTIVATION_REQUIRED");
        assert.equal(answers[2].error.code, "UNKNOWN_SURFACE");
    });

    it("lets the page ask the agent and gets the answer back", async () => {
        const store = new A2uiStore();
        const pending = store.callAgent("form", call("lookup", { id: 3 }));
        const request = store.eventsAfter(0).events[0].message.callAgentFunction;
        assert.equal(request.callFunction["@call"], "lookup");
        const report = store.apply([agent.agentFunctionResponse({ functionCallId: request.functionCallId, value: { found: true } })]);
        assert.equal(report.applied, 1);
        assert.deepEqual(await pending, { found: true });
        assert.equal(store.apply([agent.agentFunctionResponse({ functionCallId: "ghost", value: 1 })]).errors[0].code, "UNKNOWN_FUNCTION_CALL");
        const failing = store.callAgent("form", call("lookup"));
        store.apply([agent.agentFunctionResponse({ functionCallId: store.eventsAfter(request.functionCallId ? 1 : 0).events.at(-1).message.callAgentFunction.functionCallId, error: { code: "NOPE", message: "no" } })]);
        await assert.rejects(failing, /no/);
    });

    it("keeps only the newest events, and drops everything on reset", () => {
        const store = new A2uiStore({ eventLimit: 3 });
        store.apply(form());
        const action = store.surface("form").components.get("send").action;
        for (let i = 0; i < 5; i += 1) store.dispatchAction("form", "send", action);
        assert.deepEqual(store.eventsAfter(0).events.map((event) => event.seq), [3, 4, 5]);
        store.reset();
        assert.equal(store.summaries().length, 0);
        assert.deepEqual(store.eventsAfter(0).events, []);
    });
});

describe("agent builders", () => {
    it("build messages the checker accepts", () => {
        const messages = [
            agent.createSurface("s", [ui.Tabs("root", { tabs: [{ title: "A", child: "a" }] }), ui.Text("a", { text: format("Hi ${/n}") }), ...agent.labelledButton("b", "Go", agent.event("go"))], { dataModel: { n: "x" } }),
            agent.updateComponents("s", [ui.Text("a", { text: "again" })]),
            agent.updateDataModel("s", 1, "/n"),
            agent.deleteSurface("s"),
        ];
        assert.deepEqual(validateAgentMessages(messages).issues, []);
        assert.equal(agent.required("/x").condition["@call"], "required");
    });

    it("pack and unpack like the MCP extension says", () => {
        const messages = [agent.createSurface("s", [ui.Text("root", { text: "x" })])];
        const result = agent.toToolResult(messages, "Showed a surface", { resourceUri: "a2ui://card" });
        assert.equal(result.content[0].text, "Showed a surface");
        assert.equal(result.content[1].resource.mimeType, "application/a2ui+json");
        assert.deepEqual(result.content[1].annotations, { audience: ["user"] });
        assert.deepEqual(result._meta["org.a2ui/ui"], { resourceUri: "a2ui://card", mimeType: "application/a2ui+json" });
        assert.deepEqual(agent.messagesFromToolResult(result), messages);

        const quiet = agent.toToolResult(messages, "ok", { uiOnly: true });
        assert.equal(quiet.content.length, 1, "kept out of the model's content");
        assert.deepEqual(agent.messagesFromToolResult(quiet), messages);
    });

    it("skip what is not for the user, and refuse broken JSON", () => {
        const resource = (text, audience) => ({ type: "resource", resource: { uri: "a2ui://x", mimeType: "application/a2ui+json; charset=utf-8", text }, ...(audience ? { annotations: { audience } } : {}) });
        assert.deepEqual(agent.messagesFromToolResult({ content: [resource("[1]", ["assistant"]), resource("[2]")] }), [2]);
        assert.throws(() => agent.messagesFromToolResult({ content: [resource("[1")] }));
    });
});
