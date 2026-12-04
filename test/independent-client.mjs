// A client of protocol v1 written only from docs/protocol.md, with nothing but `ws` and node:crypto.
// It must not import the client package: the conformance test shows the document is enough to build a client.
import { createHmac, randomBytes } from "node:crypto";
import WS from "ws";

const proof = (code, side, first, second) => createHmac("sha256", code).update(`${side}:${first}:${second}`).digest("hex");

/**
 * Joins a relay and serves `tools` (each `{ name, description, annotations, run(input), needsApproval }`).
 * Resolves with `{ ws, log }` after `welcome`, rejects when the relay proves wrong or the socket closes first.
 * A rejection carries `sent`, the types of the messages this client sent, so a test can see what never went out.
 */
export function joinRelay({ connection, origin, tools, wrongCode = false, manifest = {} }) {
    const [, port, shown] = connection.split(".");
    // a client that is given the wrong code, to see that the relay's proof is what fails first
    const code = wrongCode ? "00000-00000-00000-00000" : shown;
    const ws = new WS(`ws://127.0.0.1:${port}/bridge`, { origin });
    const nonce = randomBytes(16).toString("hex");
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const waiting = new Map();
    const log = [];
    let ready = false;
    const sent = [];
    const send = (message) => {
        sent.push(message.type);
        ws.send(JSON.stringify(message));
    };
    return new Promise((resolveJoin, rejectJoin) => {
        const resolve = resolveJoin;
        const reject = (error) => rejectJoin(Object.assign(error, { sent }));
        ws.on("open", () => send({ type: "hello", protocol: 1, nonce, title: "independent", url: origin, ...manifest }));
        ws.on("close", (closeCode) => ready || reject(new Error(`closed before welcome (${closeCode})`)));
        ws.on("error", reject);
        ws.on("message", async (raw) => {
            const message = JSON.parse(String(raw));
            log.push(message.type);
            if (!ready) {
                if (message.type === "challenge") {
                    // MUST verify the relay's proof before sending anything that proves we know the code
                    if (message.proof !== proof(code, "relay", nonce, message.nonce)) {
                        ws.close();
                        return reject(new Error("the relay's proof is wrong"));
                    }
                    return send({ type: "auth", proof: proof(code, "tab", message.nonce, nonce) });
                }
                if (message.type !== "welcome") return reject(new Error(`unexpected ${message.type} before welcome`));
                ready = true;
                send({ type: "tools", tools: tools.map(({ name, description, annotations }) => ({ name, description, annotations })) });
                return resolve({ ws, log });
            }
            if (message.type === "call") {
                const tool = byName.get(message.name);
                if (!tool || Date.now() >= message.expiresAt) return send({ type: "result", id: message.id, error: "not run" });
                if (!tool.needsApproval) return send({ type: "result", id: message.id, result: await tool.run(message.input) });
                // after a person approves, ask the relay whether the call is still wanted
                waiting.set(message.id, { tool, input: message.input });
                return send({ type: "check", id: message.id });
            }
            if (message.type === "checked") {
                const job = waiting.get(message.id);
                waiting.delete(message.id);
                if (!job) return;
                return send(message.ok
                    ? { type: "result", id: message.id, result: await job.tool.run(job.input) }
                    : { type: "result", id: message.id, error: "no longer wanted" });
            }
        });
    });
}
