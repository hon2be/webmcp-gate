import assert from "node:assert/strict";
import { test } from "node:test";
import { openTab, ORIGIN, startAgent, tabTool, until } from "./_helpers.mjs";

test("only the tab selected in the user confirmation can register tools", async (t) => {
    const prompts = [];
    const actions = ["decline", "accept"];
    const { use } = await startAgent({
        env: { WEBMCP_GATE_REQUIRE_TAB_APPROVAL: "1" },
        elicitation: async ({ params }) => {
            prompts.push(params.message);
            const action = actions.shift();
            return action === "accept" ? { action, content: {} } : { action };
        },
    });
    const status = async () => (await use("status")).data;
    const { connection } = await status();
    const open = async (label) => {
        let confirmation;
        const tab = openTab(connection, ORIGIN, { label, onPairingPending: (value) => { confirmation = value; } });
        t.after(() => tab.host.close());
        await until(() => confirmation);
        return { ...tab, confirmation };
    };
    const first = await open("first");
    const second = await open("second");
    await second.host.registerTool(tabTool("app.read", async () => "visible", true));
    const pending = (await status()).pendingPairings;
    assert.equal(pending.length, 2);
    assert.deepEqual(Object.keys(pending[0]).sort(), ["id", "origin"]);
    assert.deepEqual((await status()).tabs, []);
    assert.equal((await use("read", { name: "app.read" })).isError, true);
    assert.deepEqual((await use("confirm_pairing", { id: pending[0].id })).data, { approved: false });
    await until(() => first.states.includes("bad-code"));
    assert.ok(prompts[0].includes(first.confirmation));
    assert.deepEqual((await use("confirm_pairing", { id: pending[1].id })).data, { approved: true });
    await until(() => second.states.includes("connected"));
    assert.ok(prompts[1].includes(second.confirmation));
    await until(async () => (await status()).tabs[0]?.toolCount === 1);
    assert.equal((await status()).tabs[0].label, "second");
    assert.equal((await use("read", { name: "app.read" })).data, "visible");
    assert.equal((await use("confirm_pairing", { id: pending[1].id })).isError, true);
});
