// docs/protocol.md must be enough to build a client: an independent one talks to the real relay end to end,
// and the test vector in the doc is checked against the real implementation
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createAuth } from "../packages/server/dist/index.mjs";
import { ORIGIN, startAgent, until } from "./_helpers.mjs";
import { joinRelay } from "./independent-client.mjs";

describe("protocol test vector (the same numbers are in docs/protocol.md)", () => {
    const code = "7K3M9-XQ2A4-BDHP5-WNVY6";
    const tabNonce = "00112233445566778899aabbccddeeff";
    const relayNonce = "ffeeddccbbaa99887766554433221100";
    const relayProof = "a890d07e07c2e190a03a7361c60153931d56b5b00358e587e1e8dad4e22fdb99";
    const tabProof = "14069d4788a7f47d9cdce8ea7411d2d036c2fce9fe96ab57fd15fbaa26255856";

    it("the relay's implementation and a plain HMAC both give the documented proofs", () => {
        const verifier = createAuth("proof", "websocket", { code }).verifier;
        assert.equal(verifier.prove(`relay:${tabNonce}:${relayNonce}`), relayProof);
        assert.equal(verifier.prove(`tab:${relayNonce}:${tabNonce}`), tabProof);
        assert.equal(createHmac("sha256", code).update(`relay:${tabNonce}:${relayNonce}`).digest("hex"), relayProof);
        assert.equal(createHmac("sha256", code).update(`tab:${relayNonce}:${tabNonce}`).digest("hex"), tabProof);
    });
});

describe("an independent client", () => {
    it("joins, publishes tools, serves a read and an approved call", async () => {
        const agent = await startAgent({});
        const { data: status } = await agent.use("status");
        const ran = [];
        const { ws, log } = await joinRelay({
            connection: status.connection,
            origin: ORIGIN,
            tools: [
                { name: "ind.echo", description: "echo", annotations: { readOnlyHint: true }, run: async ({ text }) => ({ ok: true, result: text }) },
                { name: "ind.write", description: "write", annotations: { consequentialHint: true }, needsApproval: true, run: async (input) => (ran.push(input), { ok: true }) },
            ],
        });
        await until(async () => (await agent.use("status")).data.tab?.toolCount === 2);
        assert.equal((await agent.use("status")).data.tab.title, "independent");
        assert.deepEqual((await agent.use("read", { name: "ind.echo", input: { text: "hi" } })).data, { ok: true, result: "hi" });
        assert.equal((await agent.use("call", { name: "ind.write", input: { n: 1 } })).isError, false);
        assert.deepEqual(ran, [{ n: 1 }]);
        assert.deepEqual(log.slice(0, 2), ["challenge", "welcome"]);
        assert.ok(log.includes("call") && log.includes("checked"), log.join(" "));
        ws.close();
    });

    it("walks away from a relay whose proof is wrong, without sending its own", async () => {
        const agent = await startAgent({});
        const { data: status } = await agent.use("status");
        await assert.rejects(
            joinRelay({ connection: status.connection, origin: ORIGIN, tools: [], wrongCode: true }),
            (error) => {
                assert.match(error.message, /relay's proof is wrong/);
                // only the greeting went out: no auth, no tools
                assert.deepEqual(error.sent, ["hello"]);
                return true;
            },
        );
        assert.equal((await agent.use("status")).data.tab, null);
    });
});
