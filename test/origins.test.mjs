// Authentication is never optional: the origin check and the pairing code can't be turned off or widened by accident
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ORIGIN, WS, connectBridge, makeProject, openTab, sleep, startAgent, trustProject, until } from "./_helpers.mjs";

const BASE = 42800 + Math.floor(Math.random() * 60);
let next = 0;
const port = () => BASE + next++;
const DEFAULTS = ["http://localhost:3000", "http://localhost:5173"];

const connectionOf = async (agent) => (await agent.use("status")).data.connection;

/** Tries a raw WebSocket upgrade with the given Origin (or none) and says how it ended. */
function rawUpgrade(connection, origin) {
    const [, tcp] = connection.split(".");
    return new Promise((resolve) => {
        const socket = new WS(`ws://127.0.0.1:${tcp}/bridge`, origin === undefined ? {} : { origin });
        let opened = false;
        socket.on("open", () => { opened = true; resolve({ opened }); socket.close(); });
        socket.on("unexpected-response", (_request, response) => resolve({ opened, status: response.statusCode }));
        socket.on("error", () => resolve({ opened }));
    });
}

describe("origin check", () => {
    it("rejects a client with no Origin header even with the right code", async () => {
        const agent = await startAgent({ port: port() });
        const connection = await connectionOf(agent);
        assert.deepEqual(await rawUpgrade(connection, undefined), { opened: false, status: 401 });
        // the real tab module with the right code, but a socket that sends no Origin
        const states = [];
        const host = connectBridge({ connection, onState: (s) => states.push(s), createSocket: (url) => {
            const socket = new WS(url);
            socket.on("error", () => {});
            return socket;
        } });
        await until(() => states.includes("unreachable") || states.includes("blocked"));
        assert.ok(!states.includes("connected"));
        assert.equal((await agent.use("status")).data.tab, null);
        host.close();
        await agent.client.close();
    });

    it("rejects the null origin (sandboxed iframe, file:// page) and other pages", async () => {
        const agent = await startAgent({ port: port() });
        const connection = await connectionOf(agent);
        for (const origin of ["null", "https://evil.example", "http://localhost:3333.evil.example", "http://localhost:33330"]) {
            assert.equal((await rawUpgrade(connection, origin)).opened, false, origin);
        }
        assert.equal((await rawUpgrade(connection, ORIGIN)).opened, true, "the allowed origin should get through");
        await agent.client.close();
    });
});

describe("origins in the config file", () => {
    const invalid = ["*", "null", "data:text/html,x", "ftp://a.example", "https://a.example/path", "http://*.example.com", "https://user:pass@a.example", "not a url", "https://a.example?x=1"];
    for (const value of invalid) {
        it(`${JSON.stringify(value)} makes the config invalid and the relay falls back to the defaults`, async () => {
            const project = await makeProject(`export default { origins: [${JSON.stringify("http://localhost:4000")}, ${JSON.stringify(value)}] };\n`);
            trustProject(project);
            const agent = await startAgent({ project, origin: null, port: port() });
            const status = (await agent.use("status")).data;
            assert.match(status.notice, /invalid/);
            assert.equal(status.config, null);
            assert.deepEqual(status.origins, DEFAULTS);
            // the valid entry next to the bad one must not have been applied either
            assert.equal((await rawUpgrade(status.connection, "http://localhost:4000")).opened, false);
            await agent.client.close();
        });
    }

    it("an empty list is invalid too, so it can't mean allow-none-by-accident or allow-all", async () => {
        const project = await makeProject("export default { origins: [] };\n");
        trustProject(project);
        const agent = await startAgent({ project, origin: null, port: port() });
        const status = (await agent.use("status")).data;
        assert.match(status.notice, /invalid/);
        assert.deepEqual(status.origins, DEFAULTS);
        await agent.client.close();
    });

    it("a trailing slash is normalized away", async () => {
        const project = await makeProject('export default { origins: ["http://localhost:4000/", "https://dev.example.com"] };\n');
        trustProject(project);
        const agent = await startAgent({ project, origin: null, port: port() });
        const status = (await agent.use("status")).data;
        assert.equal(status.notice, null);
        assert.deepEqual(status.origins, ["http://localhost:4000", "https://dev.example.com"]);
        await agent.client.close();
    });
});

describe("WEBMCP_GATE_ORIGINS", () => {
    for (const value of ["*", "null", "data:text/html,x", "https://a.example/path", "*,null"]) {
        it(`${JSON.stringify(value)} allows no page: invalid entries are dropped with a notice, the defaults stay`, async () => {
            const agent = await startAgent({ origin: value, port: port() });
            const status = (await agent.use("status")).data;
            assert.deepEqual(status.origins, DEFAULTS);
            assert.match(status.notice, /WEBMCP_GATE_ORIGINS has invalid entries/);
            for (const origin of ["https://evil.example", "null", ORIGIN]) {
                assert.equal((await rawUpgrade(status.connection, origin)).opened, false, origin);
            }
            // the defaults still work, so a bad value never leaves the relay unusable
            assert.equal((await rawUpgrade(status.connection, DEFAULTS[0])).opened, true);
            await agent.client.close();
        });
    }

    it("keeps the valid entries next to invalid ones", async () => {
        const agent = await startAgent({ origin: "http://localhost:4000, *, null ,https://dev.example.com", port: port() });
        const status = (await agent.use("status")).data;
        assert.deepEqual(status.origins, ["http://localhost:4000", "https://dev.example.com"]);
        assert.match(status.notice, /ignored: \*, null/);
        const tab = openTab(status.connection, "http://localhost:4000");
        await until(() => tab.states.includes("connected"));
        tab.controller.abort();
        await sleep(50);
        const evil = openTab(status.connection, "https://evil.example");
        await sleep(300);
        assert.ok(!evil.states.includes("connected"));
        evil.controller.abort();
        await agent.client.close();
    });
});

describe("the pairing code", () => {
    it("is required even from an allowed origin: a wrong code never connects", async () => {
        const agent = await startAgent({ port: port() });
        const connection = await connectionOf(agent);
        const wrong = openTab(connection.slice(0, -4) + (connection.endsWith("0000") ? "1111" : "0000"));
        await until(() => wrong.states.includes("bad-code"));
        assert.equal((await agent.use("status")).data.tab, null);
        await agent.client.close();
    });

    it("has no config field or env var that switches it off", async () => {
        // an unknown key is an error, so an attempt to disable auth shows up as an invalid config
        for (const key of ["auth: false", "pairing: false", "requireCode: false", "skipOriginCheck: true", "allowAnyOrigin: true"]) {
            const project = await makeProject(`export default { ${key} };\n`);
            trustProject(project);
            const agent = await startAgent({ project, origin: null, port: port() });
            const status = (await agent.use("status")).data;
            assert.match(status.notice, /invalid/, key);
            assert.equal(status.config, null, key);
            await agent.client.close();
        }
        for (const env of [{ WEBMCP_GATE_NO_AUTH: "1" }, { WEBMCP_GATE_AUTH: "off" }, { WEBMCP_GATE_ALLOW_ANY_ORIGIN: "1" }]) {
            const agent = await startAgent({ port: port(), env });
            const connection = await connectionOf(agent);
            assert.equal((await rawUpgrade(connection, "https://evil.example")).opened, false, JSON.stringify(env));
            assert.equal((await rawUpgrade(connection, undefined)).opened, false, JSON.stringify(env));
            await agent.client.close();
        }
    });
});
