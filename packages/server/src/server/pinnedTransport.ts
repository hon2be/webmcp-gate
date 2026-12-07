import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { WebSocketServer, type WebSocket } from "ws";
import type { ResolvedConfig } from "../config/types.ts";

export async function startPinnedTransport(
    config: Pick<ResolvedConfig, "origins" | "port" | "portRange" | "tls" | "pinnedTransport">,
    accept: (socket: WebSocket, origin: string) => void,
    stopped: () => void,
) {
    const directory = await mkdtemp(join(tmpdir(), "wgate-"));
    const pipe = process.platform === "win32" ? `\\\\.\\pipe\\wgate-${randomUUID()}` : join(directory, "s");
    const secret = randomBytes(32).toString("hex");
    const ipc = createServer();
    const server = new WebSocketServer({ server: ipc, path: "/bridge", maxPayload: 20 * 1024 * 1024,
        verifyClient: ({ req, origin }: { req: IncomingMessage; origin: string }) => req.headers["x-bridge-secret"] === secret && config.origins.includes(origin) });
    server.on("connection", (socket, request) => accept(socket, request.headers.origin ?? ""));
    let terminate = () => {};
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        terminate();
        for (const socket of server.clients) socket.terminate();
        server.close();
        ipc.close(() => { void rm(directory, { recursive: true, force: true }).catch(() => {}); });
        stopped();
    };
    try {
        const listening = once(ipc, "listening");
        ipc.listen(pipe);
        await listening;
        const child = spawn(config.pinnedTransport!, [], { stdio: ["pipe", "pipe", "inherit"] });
        terminate = () => { child.stdin.end(); child.kill(); };
        const lines = createInterface({ input: child.stdout });
        const ready = new Promise<{ port: number; pin: string }>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("WebTransport helper startup timed out.")), 10_000);
            const fail = () => {
                clearTimeout(timer);
                reject(new Error("WebTransport helper failed. Check the helper path and certificate settings."));
                close();
            };
            child.stdin.on("error", fail);
            child.once("error", fail);
            child.once("exit", fail);
            lines.once("line", (line) => {
                clearTimeout(timer);
                try {
                    const info = JSON.parse(line);
                    if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535 || !/^[a-f0-9]{64}$/.test(info.pin)) throw new Error("Invalid helper address.");
                    resolve(info);
                } catch (error) { reject(error); }
            });
        });
        child.stdin.write(JSON.stringify({ pipe, secret, origins: config.origins, port: config.port, portRange: config.portRange, ...config.tls }) + "\n");
        const info = await ready;
        return { ...info, close };
    } catch (error) { close(); throw error; }
}
