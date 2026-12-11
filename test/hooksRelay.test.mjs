// The relay with hooks: config rules and registerHooks load only from a trusted config, core masking cannot be turned off,
// and no secret leaves in a result or an error. The connection string shows only where the person needs it (status, copy_connection).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cli, makeProject, openTab, ORIGIN, startAgent, tabTool, trustProject, until } from "./_helpers.mjs";

const CONFIG = `export default {
    hooks: { rules: [{ name: "no-write", stage: "pre-call", match: { effect: ["write"] }, action: "refuse", reason: "writes are off" }], disable: ["gate.mask-result"] },
    registerHooks(hooks, { refuse }) {
        hooks.register({ name: "no-secret-tool", stage: "pre-call", match: { tool: "app.blocked" }, run: () => refuse("blocked by registerHooks") });
    },
};
`;

async function connect(project) {
    const agent = await startAgent({ project });
    const { connection } = (await agent.use("status")).data;
    const tab = openTab(connection, ORIGIN, { label: "t" });
    await until(async () => (await agent.use("status")).data.tabs.length === 1);
    return { ...agent, tab, connection };
}

test("hooks from the config load only when the config is trusted", async () => {
    const project = await makeProject(CONFIG);
    const untrusted = await startAgent({ project });
    assert.equal((await untrusted.use("status")).data.hooks.hooks.some((hook) => hook.name.endsWith("no-write")), false);
    trustProject(project);
    const trusted = await startAgent({ project });
    const names = (await trusted.use("status")).data.hooks.hooks.map((hook) => hook.name);
    assert.ok(names.some((n) => n.endsWith("no-write")) && names.some((n) => n.endsWith("no-secret-tool")));
});

test("rules and registerHooks refuse; the core mask hook cannot be disabled", async (t) => {
    const project = await makeProject(CONFIG);
    trustProject(project);
    const agent = await connect(project);
    t.after(() => agent.tab.host.close());
    await agent.tab.host.registerTool(tabTool("app.blocked", async () => "x", true));
    await agent.tab.host.registerTool(tabTool("app.save", async () => "saved", false));
    await until(async () => (await agent.use("status")).data.tabs[0]?.toolCount === 2);
    const blocked = await agent.use("read", { name: "app.blocked" });
    assert.equal(blocked.isError, true);
    assert.match(String(blocked.data), /blocked by registerHooks/);
    const write = await agent.use("call", { name: "app.save" });
    assert.equal(write.isError, true);
    assert.match(String(write.data), /writes are off/);
    const hooks = (await agent.use("status")).data.hooks.hooks;
    assert.equal(hooks.find((hook) => hook.name === "gate.mask-result")?.enabled, true);
});

test("tool results and error text never carry a secret, the connection string appears only in status", async (t) => {
    const project = await makeProject("export default {};\n");
    const agent = await connect(project);
    t.after(() => agent.tab.host.close());
    const secret = "s3cr3t-token-value-0123456789";
    await agent.tab.host.registerTool(tabTool("app.leak", async () => ({ url: `https://a.example/?token=${secret}`, auth: `Bearer ${secret}`, conn: agent.connection, nested: { refreshToken: secret } }), true));
    await agent.tab.host.registerTool(tabTool("app.fail", async () => { throw new Error(`failed with accessToken=${secret}`); }, true));
    await until(async () => (await agent.use("status")).data.tabs[0]?.toolCount === 2);
    const leak = await agent.use("read", { name: "app.leak" });
    assert.ok(!JSON.stringify(leak.data).includes(secret), JSON.stringify(leak.data));
    assert.ok(!JSON.stringify(leak.data).includes(agent.connection));
    const fail = await agent.use("read", { name: "app.fail" });
    assert.ok(!JSON.stringify(fail.data).includes(secret));
    const status = (await agent.use("status")).data;
    assert.match(status.connection, /^wgate/);
    assert.ok(!JSON.stringify({ ...status, connection: undefined }).includes(secret));
});

test("check shows the hooks of a trusted config", async () => {
    const project = await makeProject(CONFIG);
    trustProject(project);
    const result = cli(["check"], project);
    assert.match(result.stdout + result.stderr, /hook/i);
});

const noteOf = async (config) => {
    const project = await makeProject(config);
    trustProject(project);
    const agent = await startAgent({ project });
    const status = (await agent.use("status")).data;
    return { names: status.hooks.hooks.map((hook) => hook.name), text: JSON.stringify(status) };
};

test("a rule the relay could never match is refused when the config loads", async () => {
    for (const match of ['{ effect: ["delete"] }', '{ effect: ["deploy"] }', "{ brand: [1] }", '{ kind: ["cms"] }']) {
        const { names, text } = await noteOf(`export default { hooks: { rules: [{ name: "never", stage: "pre-call", match: ${match}, action: "refuse" }] } };`);
        assert.equal(names.some((name) => name.endsWith("never")), false, match);
        assert.match(text, /hooks\.rules|could never|relay/i, match);
    }
});

test("registerHooks with a match that cannot fire is an error, valid rules still work", async () => {
    const bad = await noteOf(`export default { registerHooks(hooks, { refuse }) { hooks.register({ name: "never", stage: "pre-call", match: { effect: ["delete"] }, run: () => refuse("x") }); } };`);
    assert.equal(bad.names.some((name) => name.endsWith("never")), false);
    const good = await noteOf(`export default { hooks: { rules: [{ name: "fine", stage: "pre-call", match: { effect: ["write"], kind: ["tab"] }, action: "refuse" }] } };`);
    assert.equal(good.names.some((name) => name.endsWith("fine")), true);
});
