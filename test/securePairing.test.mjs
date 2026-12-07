import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { connectBridge, loadTabLink, openTab, ORIGIN, startAgent, tabTool, tempDir, until, WS } from "./_helpers.mjs";

test("trusted WSS pairs once, runs a tool and renews with a fresh tab signature", async (t) => {
    const dir = await tempDir();
    t.after(() => rm(dir, { recursive: true, force: true }));
    const cert = join(dir, "cert.pem");
    const key = join(dir, "key.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
        "-keyout", key, "-out", cert], { stdio: "ignore" });
    const ca = await readFile(cert);
    const { use } = await startAgent({
        env: { WEBMCP_GATE_TLS_CERT: cert, WEBMCP_GATE_TLS_KEY: key },
        elicitation: async () => ({ action: "accept", content: {} }),
    });
    const status = async () => (await use("status")).data;
    const { connection } = await status();
    assert.ok(connection.startsWith("wgates1."));
    const address = `wss://127.0.0.1:${connection.split(".")[1]}/bridge`;
    const untrusted = new WS(address, { origin: ORIGIN, ca: [] });
    const [error] = await once(untrusted, "error");
    assert.match(error.message, /certificate/i);
    const mismatch = new WS(address, { origin: ORIGIN, ca, servername: "wrong.invalid" });
    const [identityError] = await once(mismatch, "error");
    assert.equal(identityError.code, "ERR_TLS_CERT_ALTNAME_INVALID");
    let socket;
    let access = 0;
    let signed;
    const host = connectBridge({
        connection, onPairingPending() {},
        createSocket(url) {
            assert.equal(url, address);
            socket = new class extends WS {
                send(raw) {
                    if (JSON.parse(raw).type === "renewProof") signed = raw;
                    super.send(raw);
                }
            }(url, { ca, origin: ORIGIN });
            socket.on("message", (raw) => {
                if (JSON.parse(raw).type === "access") access++;
            });
            return socket;
        },
    });
    t.after(() => host.close());
    await host.registerTool(tabTool("demo.read", async () => "ok", true));
    await until(async () => (await status()).pendingPairings.length === 1);
    const [pending] = (await status()).pendingPairings;
    assert.equal((await use("confirm_pairing", { id: pending.id })).data.approved, true);
    await until(async () => (await status()).tab?.toolCount === 1);
    assert.equal((await use("read", { name: "demo.read" })).data, "ok");
    assert.ok((await status()).connection !== connection);
    const states = [];
    const stale = connectBridge({ connection, onState: (state) => states.push(state), onPairingPending() {},
        createSocket: (url) => new WS(url, { ca, origin: ORIGIN }) });
    t.after(() => stale.close());
    await until(() => states.includes("bad-code"));
    socket.send(JSON.stringify({ type: "renew" }));
    await until(() => access === 2);
    assert.equal((await use("read", { name: "demo.read" })).data, "ok");
    socket.send(signed);
    await until(async () => (await status()).tabs.length === 0);
});

test("code expiry, concurrent approvals and the four-hour limit", async (t) => {
    const TabLink = await loadTabLink();
    const link = new TabLink({ origins: [ORIGIN], port: 46370, portRange: 20, requireTabApproval: true, callTimeoutMs: 1000 });
    assert.equal(await link.start(), true);
    t.after(() => link.close());
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const open = (code) => {
        const tab = openTab(code, ORIGIN, { onPairingPending() {} });
        t.after(() => tab.host.close());
        return tab;
    };
    const expired = link.status().connection;
    now += 5 * 60_000;
    const stale = open(expired);
    await until(() => stale.states.includes("bad-code"));
    const current = link.status().connection;
    const first = open(current);
    await until(() => link.status().pendingPairings.length === 1);
    const second = open(current);
    await until(() => link.status().pendingPairings.length === 2);
    const [a, b] = link.status().pendingPairings;
    let release;
    const late = link.confirmPairing(b.id, () => new Promise((resolve) => { release = resolve; }));
    await link.confirmPairing(a.id, async () => true);
    await until(() => first.states.includes("connected") && second.states.includes("bad-code"));
    release(true);
    await assert.rejects(late, /expired or disconnected/);
    first.host.close();
    await until(() => link.status().tabs.length === 0);

    const hour = 3600_000;
    let socket;
    const delays = [];
    const tab = connectBridge({ connection: link.status().connection, onPairingPending() {},
        createSocket(url) {
            socket = new WS(url, { origin: ORIGIN });
            socket.on("message", (raw) => {
                const frame = JSON.parse(raw);
                if (frame.type === "access") delays.push(frame.renewAfterMs);
            });
            return socket;
        } });
    t.after(() => tab.close());
    await until(() => link.status().pendingPairings.length === 1);
    await link.confirmPairing(link.status().pendingPairings[0].id, async () => true);
    await until(() => delays.length === 1);
    for (let i = 1; i <= 4; ++i) {
        now += delays[i - 1];
        socket.send(JSON.stringify({ type: "renew" }));
        await until(() => delays.length === i + 1);
    }
    assert.equal(delays.at(-1), null);
    now += 4 * hour - delays.slice(0, -1).reduce((a, b) => a + b, 0);
    socket.send(JSON.stringify({ type: "renew" }));
    await until(() => link.status().tabs.length === 0);
});
