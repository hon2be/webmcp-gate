// The relay hands out its proof to at most 10 hello messages a minute, so nobody can collect samples to guess the code against
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ORIGIN, WS, openTab, startAgent, until } from "./_helpers.mjs";

const PORT = 43600 + Math.floor(Math.random() * 100);

/** Says hello on a fresh socket, and reports whether a challenge came back and how the socket closed. */
function hello(connection) {
    const port = connection.split(".")[1];
    return new Promise((resolve) => {
        const ws = new WS(`ws://127.0.0.1:${port}/bridge`, { origin: ORIGIN });
        let challenge = false;
        ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: 1, nonce: randomBytes(16).toString("hex"), title: "", url: "" })));
        ws.on("message", (data) => {
            if (JSON.parse(String(data)).type === "challenge") {
                challenge = true;
                ws.close();
            }
        });
        ws.on("close", (code) => resolve({ challenge, code }));
        ws.on("error", () => {});
    });
}

describe("challenge limit on a real relay", () => {
    it("answers 10 hello messages with a challenge and refuses the 11th without sending a proof", async () => {
        const agent = await startAgent({ port: PORT });
        const { connection } = (await agent.use("status")).data;
        for (let i = 1; i <= 10; i += 1) assert.equal((await hello(connection)).challenge, true, `hello ${i}`);
        const eleventh = await hello(connection);
        assert.equal(eleventh.challenge, false, "no proof for the 11th hello");
        assert.equal(eleventh.code, 4001);
        await agent.client.close();
    });

    it("a single honest connect is not affected", async () => {
        const agent = await startAgent({ port: PORT + 12 });
        const { connection } = (await agent.use("status")).data;
        const tab = openTab(connection);
        await until(() => tab.states.includes("connected"));
        tab.controller.abort();
        await agent.client.close();
    });
});
