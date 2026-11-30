/**
 * WebSocket link to the browser tab. Listens on `127.0.0.1` only and checks the origin and the pairing code.
 * One tab at a time: a new tab with the right code kicks the previous one.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import {
    CLOSE, PROTOCOL_VERSION, SOCKET_PATH, formatConnection, proofText,
    type BridgeMessage, type TabMessage, type TabTool,
} from "@webmcp-gate/protocol";
import type { BridgeApi, BridgeStatus, ResolvedConfig } from "../config/types.ts";
import { createAuth, type Principal } from "../auth/index.ts";
import { closeCodeFor, proofCredential } from "../auth/transports/ws.ts";

const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 30_000;
const MAX_TOOLS = 5_000;
const MAX_PAYLOAD = 20 * 1024 * 1024;
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** Appended whenever we can't tell if the tab ran the call. */
const UNKNOWN_OUTCOME = "The action may have run. Check the result in the page before trying again.";

interface Tab {
    socket: WebSocket;
    title: string;
    url: string;
    tools: Map<string, TabTool>;
    /** Who the page proved to be. */
    principal: Principal;
}

interface Pending {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
    expiresAt: number;
}

type LinkConfig = Pick<ResolvedConfig, "origins" | "port" | "portRange" | "callTimeoutMs" | "source" | "notice">;

/** Manages the tab connection. */
export class TabLink {
    private readonly auth = createAuth("proof", "websocket", { onRevoke: (principal) => this.dropPrincipal(principal) });
    /** The pairing code and the relay's side of the handshake. */
    readonly proof = this.auth.verifier;
    /** Registration problems, shown by `status` (stderr is rarely read). */
    readonly warnings: string[] = [];
    private server: WebSocketServer | null = null;
    private port: number | null = null;
    private tab: Tab | null = null;
    private readonly pending = new Map<string, Pending>();
    private heartbeat: NodeJS.Timeout | undefined;
    private readonly config: LinkConfig;

    constructor(config: LinkConfig) {
        this.config = config;
    }

    /** Starts listening on the first free port in range. `false` when all are taken. */
    async start(): Promise<boolean> {
        for (let offset = 0; offset < this.config.portRange; offset += 1) {
            const port = this.config.port + offset;
            const server = await this.listen(port);
            if (!server) continue;
            this.server = server;
            this.port = port;
            server.on("connection", (socket, request) => this.accept(socket, request.headers.origin ?? ""));
            return true;
        }
        return false;
    }

    private listen(port: number): Promise<WebSocketServer | null> {
        return new Promise((resolve, reject) => {
            const server = new WebSocketServer({
                host: "127.0.0.1",
                port,
                path: SOCKET_PATH,
                maxPayload: MAX_PAYLOAD,
                // a client with no Origin header (a script, not a browser page) is refused, even with the right code
                verifyClient: (info: { origin?: string }) => typeof info.origin === "string" && this.config.origins.includes(info.origin),
            });
            server.once("listening", () => resolve(server));
            server.once("error", (error: NodeJS.ErrnoException) => {
                if (error.code === "EADDRINUSE") resolve(null);
                else reject(error);
            });
        });
    }

    private accept(socket: WebSocket, origin: string): void {
        let joined = false;
        let alive = true;
        let greeting: { nonce: string; mine: string; title: string; url: string } | null = null;
        const helloTimer = setTimeout(() => socket.close(CLOSE.badMessage, "hello timeout"), HELLO_TIMEOUT_MS);
        socket.on("error", () => socket.terminate());
        socket.on("pong", () => (alive = true));
        // Checking a proof is async, so messages are handled one at a time in order, or a `result` sent right after
        // `auth` could be read before the proof has been judged
        let queue: Promise<void> = Promise.resolve();
        socket.on("message", (raw) => {
            queue = queue.then(() => handle(raw)).catch(() => socket.terminate());
        });
        const handle = async (raw: RawData): Promise<void> => {
            let message: TabMessage;
            try {
                message = JSON.parse(String(raw)) as TabMessage;
            } catch {
                return socket.close(CLOSE.badMessage, "bad json");
            }
            if (!joined) {
                if (!greeting) {
                    if (message?.type !== "hello" || typeof message.nonce !== "string") return socket.close(CLOSE.badMessage, "hello first");
                    if (message.protocol !== PROTOCOL_VERSION) return socket.close(CLOSE.badProtocol, "protocol");
                    // the proof below is a sample to guess the code against, so it is handed out sparingly
                    if (!this.proof.beginChallenge()) return socket.close(CLOSE.badCode, "locked");
                    greeting = { nonce: message.nonce, mine: randomBytes(16).toString("hex"), title: String(message.title).slice(0, 200), url: String(message.url).slice(0, 500) };
                    // the relay proves it knows the code first
                    this.send(socket, { type: "challenge", nonce: greeting.mine, proof: this.proof.prove(proofText("relay", greeting.nonce, greeting.mine)) });
                    return;
                }
                if (message?.type !== "auth") return socket.close(CLOSE.badMessage, "auth expected");
                const result = await this.proof.verify(proofCredential(message.proof, proofText("tab", greeting.mine, greeting.nonce), origin));
                if (!result.ok) return socket.close(closeCodeFor(result.failure), "bad code");
                // the page may have gone away while its proof was being checked
                if (socket.readyState !== socket.OPEN) return;
                joined = true;
                clearTimeout(helloTimer);
                this.replaceTab({ socket, title: greeting.title, url: greeting.url, tools: new Map(), principal: result.principal });
                this.heartbeat = setInterval(() => {
                    if (!alive) return socket.terminate();
                    alive = false;
                    socket.ping();
                }, HEARTBEAT_MS);
                this.send(socket, { type: "welcome", protocol: PROTOCOL_VERSION });
                return;
            }
            if (this.tab?.socket !== socket) return;
            if (message.type === "tools" && Array.isArray(message.tools)) {
                const valid = message.tools.slice(0, MAX_TOOLS).filter((tool) => TOOL_NAME.test(tool?.name) && typeof tool.description === "string");
                this.tab.tools = new Map(valid.map((tool) => [tool.name, tool]));
            } else if (message.type === "check") {
                // the tab asks after a person approved: only a call still being waited for may run
                const waiting = this.pending.get(message.id);
                this.send(socket, { type: "checked", id: message.id, ok: !!waiting && Date.now() < waiting.expiresAt });
            } else if (message.type === "result") {
                const waiting = this.pending.get(message.id);
                if (!waiting) return;
                this.settle(message.id);
                if (message.error !== undefined) waiting.reject(new Error(String(message.error)));
                else waiting.resolve(message.result);
            }
        };
        socket.on("close", () => {
            clearTimeout(helloTimer);
            if (this.tab?.socket === socket) this.dropTab("The tab disconnected.");
        });
    }

    /** Closes the connection of a revoked principal. */
    private dropPrincipal(principal: Principal): void {
        if (this.tab?.principal === principal) this.tab.socket.close(CLOSE.badCode, "revoked");
    }

    private replaceTab(tab: Tab): void {
        const previous = this.tab;
        if (previous) {
            this.dropTab("Another tab connected.");
            previous.socket.close(CLOSE.replaced, "replaced");
        }
        this.tab = tab;
    }

    private dropTab(reason: string): void {
        clearInterval(this.heartbeat);
        this.tab = null;
        for (const [id, waiting] of this.pending) {
            this.settle(id);
            waiting.reject(new Error(`${reason} ${UNKNOWN_OUTCOME}`));
        }
    }

    private settle(id: string): void {
        clearTimeout(this.pending.get(id)?.timer);
        this.pending.delete(id);
    }

    private send(socket: WebSocket, message: BridgeMessage): void {
        socket.send(JSON.stringify(message));
    }

    /** Connection state. */
    status(): BridgeStatus {
        return {
            listening: this.port !== null,
            connection: this.port === null ? null : formatConnection(this.port, this.proof.code),
            tab: this.tab && { title: this.tab.title, url: this.tab.url, toolCount: this.tab.tools.size },
            origins: this.config.origins,
            config: this.config.source,
            notice: this.config.notice,
            warnings: [...this.warnings],
        };
    }

    /** The tab's tools, `null` when no tab is connected. */
    tools(): TabTool[] | null {
        return this.tab ? [...this.tab.tools.values()] : null;
    }

    /**
     * Runs a tab tool.
     *
     * @param name - tool name
     * @param input - tool input
     * @param signal - aborts the call
     */
    call(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
        const tab = this.tab;
        if (!tab) return Promise.reject(new Error("No tab is connected."));
        if (!tab.tools.has(name)) return Promise.reject(new Error(`The page has no tool named ${name} right now.`));
        if (signal?.aborted) return Promise.reject(new Error("The call was cancelled."));
        const id = randomUUID();
        return new Promise((resolve, reject) => {
            const cancel = (reason: string) => {
                if (!this.pending.has(id)) return;
                this.settle(id);
                this.send(tab.socket, { type: "cancel", id });
                reject(new Error(`${reason} ${UNKNOWN_OUTCOME}`));
            };
            const timeout = this.config.callTimeoutMs;
            const expiresAt = Date.now() + timeout;
            this.pending.set(id, { resolve, reject, expiresAt, timer: setTimeout(() => cancel(`No answer within ${timeout}ms.`), timeout) });
            signal?.addEventListener("abort", () => cancel("The call was cancelled."), { once: true });
            this.send(tab.socket, { type: "call", id, name, input, expiresAt });
        });
    }

    /** What custom tools in the config get. */
    api(): BridgeApi {
        return {
            call: (name, input = {}, signal) => this.call(name, input, signal),
            tools: () => this.tools(),
            status: () => this.status(),
        };
    }

    /** Shuts down. */
    close(): void {
        this.dropTab("The relay is shutting down.");
        this.server?.clients.forEach((client) => client.terminate());
        this.server?.close();
    }
}
