/**
 * Tab-side module. It has the **same shape** as `document.modelContext` (`registerTool`), so a page
 * only has to point its tool registration at this instead.
 */
import { openPinnedTransport } from "./pinnedTransport.ts";
import {
    CLOSE, PROTOCOL_VERSION, RENEW_AFTER_MS, SOCKET_PATH, TAB_NAME, parseSessionIdentity, parseConnection, proofText, renewalText, tabKeyProofText,
    type SessionIdentity, type BridgeMessage, type TabMessage, type TabTool,
} from "@webmcp-gate/protocol";

/** A tool the page registers. */
export interface HostTool extends TabTool {
    execute: (input: Record<string, unknown>, context: RunContext) => Promise<unknown>;
}

/** What a tool gets while it runs. */
export interface RunContext {
    /** Stable job reference when supported by the relay. */
    jobHash?: string;
    /** Cancel or time-out. */
    signal: AbortSignal;
    /**
     * Call this **after** a person approved. While a blocking dialog is open, cancel and disconnect
     * messages aren't processed, so this asks the relay once whether the call is still awaited.
     * `false` means don't run.
     */
    confirmLive: () => Promise<boolean>;
}

/** Connection state. */
export type BridgeState = "connecting" | "connected" | "blocked" | "unreachable" | "bad-code" | "bad-protocol" | "bad-manifest" | "replaced" | "closed";

/** Options for `connectBridge`. */
export interface ConnectOptions {
    /** The connection string that `status` gave the user. */
    connection: string;
    allowPinnedCertificate?: boolean;
    /** What this page is (`editor`, `preview` …). A relay whose config lists `kinds` refuses any other. */
    kind?: string;
    /** A name the agent can pass as `tab`, unique per relay. A second page with the same label is refused. */
    label?: string;
    /** Abort to disconnect (e.g. on logout). */
    signal?: AbortSignal;
    /** Called when the state changes. */
    onState?: (state: BridgeState) => void;
    onPairingPending?: (confirmation: string, identity?: SessionIdentity) => void;
    /** Socket factory, for tests. */
    createSocket?: (url: string) => WebSocket;
}

/** Handle to the connection. */
export interface BridgeHost {
    registerTool: (tool: HostTool, options?: { signal?: AbortSignal }) => Promise<void>;
    close: () => void;
}

const FINAL: Partial<Record<number, BridgeState>> = {
    [CLOSE.badCode]: "bad-code",
    [CLOSE.badProtocol]: "bad-protocol",
    [CLOSE.replaced]: "replaced",
    [CLOSE.badManifest]: "bad-manifest",
};
const CHECK_TIMEOUT_MS = 3_000;
const OPEN = 1;

const toHex = (bytes: ArrayBuffer | Uint8Array): string =>
    [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

async function prove(code: string, text: string): Promise<string> {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(code), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
}

/**
 * A signal whose `aborted` turns true **at the moment it is read** once the deadline passes.
 * A blocking dialog (`window.confirm`) stops timers, so without this a late approval would still run.
 */
function deadlineSignal(controller: AbortController, expiresAt: number): AbortSignal {
    const signal = controller.signal;
    const original = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")!.get!;
    Object.defineProperty(signal, "aborted", { configurable: true, get: () => original.call(signal) || Date.now() >= expiresAt });
    return signal;
}

/** Did Chrome refuse local network access? `false` in browsers without that permission name. */
async function isLocalAccessDenied(): Promise<boolean> {
    try {
        const status = await globalThis.navigator?.permissions?.query({ name: "local-network-access" as PermissionName });
        return status?.state === "denied";
    } catch {
        return false;
    }
}

/**
 * Connects to the relay.
 *
 * @throws if the connection string, `kind` or `label` has the wrong shape
 */
export function connectBridge(options: ConnectOptions): BridgeHost {
    const target = parseConnection(options.connection);
    if (target?.pin && !options.allowPinnedCertificate) throw new Error("Enable pinned certificates for this connection.");
    if (!target) throw new Error("Not a connection string.");
    for (const [field, value] of [["kind", options.kind], ["label", options.label]] as const) {
        if (value !== undefined && !TAB_NAME.test(value)) throw new Error(`${field} must match ${TAB_NAME} (lowercase letters, digits and -, starting with a letter, 32 at most).`);
    }
    const url = `${target.tls ? "wss" : "ws"}://127.0.0.1:${target.port}${SOCKET_PATH}`;
    const tools = new Map<string, HostTool>();
    const running = new Map<string, AbortController>();
    const checks = new Map<string, (ok: boolean) => void>();
    const nonce = toHex(crypto.getRandomValues(new Uint8Array(16)));
    let socket: WebSocket | ReturnType<typeof openPinnedTransport> | null = null;
    let signingKey: CryptoKey | undefined;
    let keyOrigin: string | undefined;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;
    let ready = false;
    let closed = false;
    let publishQueued = false;
    /** The relay failed to prove it knows the code. */
    let rejected = false;
    /** Handshake step. `welcome` is only trusted after `proved`, skipping it would let a fake relay call tools without knowing the code. */
    let handshake: "waiting" | "proving" | "proved" = "waiting";

    // results after the socket closed are dropped
    const send = (message: TabMessage) => {
        if (socket?.readyState === OPEN) socket.send(JSON.stringify(message));
    };
    const publish = () => {
        if (publishQueued) return;
        publishQueued = true;
        // tools tend to be registered in a burst, so send once
        setTimeout(() => {
            publishQueued = false;
            if (!ready) return;
            send({
                type: "tools",
                tools: [...tools.values()].map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })),
            });
        }, 50);
    };

    const confirmLive = (id: string, signal: AbortSignal) => new Promise<boolean>((resolve) => {
        if (!ready || signal.aborted) return resolve(false);
        const finish = (ok: boolean) => {
            clearTimeout(timer);
            checks.delete(id);
            resolve(ok && ready && !signal.aborted);
        };
        const timer = setTimeout(() => finish(false), CHECK_TIMEOUT_MS);
        checks.set(id, finish);
        send({ type: "check", id });
    });

    const run = async (message: Extract<BridgeMessage, { type: "call" }>) => {
        const tool = tools.get(message.name);
        if (!tool) return send({ type: "result", id: message.id, error: "The page has no such tool right now." });
        if (Date.now() >= message.expiresAt) return send({ type: "result", id: message.id, error: "Not run: the time limit had passed." });
        const controller = new AbortController();
        running.set(message.id, controller);
        const timer = setTimeout(() => controller.abort(), message.expiresAt - Date.now());
        const signal = deadlineSignal(controller, message.expiresAt);
        try {
            const result = await tool.execute(message.input, { jobHash: message.jobHash, signal, confirmLive: () => confirmLive(message.id, signal) });
            send({ type: "result", id: message.id, result });
        } catch (error) {
            send({ type: "result", id: message.id, error: error instanceof Error ? error.message : String(error) });
        } finally {
            clearTimeout(timer);
            running.delete(message.id);
        }
    };

    // a peer that breaks the order is not our relay: send nothing more and hang up
    const reject = () => {
        rejected = true;
        socket?.close(1000);
    };

    const authenticate = async (message: Extract<BridgeMessage, { type: "challenge" }>) => {
        handshake = "proving";
        // if the relay can't prove it knows the code, send nothing and hang up
        if (message.proof !== (await prove(target.code, proofText("relay", nonce, message.nonce)))) return reject();
        let auth: Extract<TabMessage, { type: "auth" }>;
        if (message.tabKeyOrigin !== undefined) {
            const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
            signingKey = keys.privateKey;
            keyOrigin = message.tabKeyOrigin;
            const spki = await crypto.subtle.exportKey("spki", keys.publicKey);
            const publicKey = btoa(String.fromCharCode(...new Uint8Array(spki)));
            const text = tabKeyProofText(message.tabKeyOrigin, message.nonce, nonce, publicKey);
            const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(text));
            auth = { type: "auth", proof: await prove(target.code, text), publicKey, signature: toHex(signature) };
        } else {
            auth = { type: "auth", proof: await prove(target.code, proofText("tab", message.nonce, nonce)) };
        }
        if (rejected || closed) return;
        handshake = "proved";
        send(auth);
    };

    const receive = async (message: BridgeMessage) => {
        if (rejected) return;
        if (!ready) {
            if (message.type === "challenge" && handshake === "waiting") return authenticate(message);
            if (message.type === "pairingPending" && handshake === "proved") {
                if (!options.onPairingPending || !/^\d{6}$/.test(message.confirmation)) return reject();
                const identity = parseSessionIdentity(message.identity);
                if (message.identity !== undefined && !identity) return reject();
                options.onPairingPending(message.confirmation, identity);
                return;
            }
            if (message.type !== "welcome" || handshake !== "proved") return reject();
            if (closed) return;
            ready = true;
            options.onState?.("connected");
            publish();
            return;
        }
        if (message.type === "access") {
            clearTimeout(renewTimer);
            if (message.renewAfterMs !== null) {
                if (message.renewAfterMs !== RENEW_AFTER_MS) return reject();
                renewTimer = setTimeout(() => send({ type: "renew" }), RENEW_AFTER_MS);
            }
            return;
        }
        if (message.type === "renewChallenge" && signingKey && keyOrigin) {
            const text = renewalText(keyOrigin, message.nonce);
            const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, new TextEncoder().encode(text));
            send({ type: "renewProof", signature: toHex(signature) });
            return;
        }
        if (message.type === "call") void run(message);
        else if (message.type === "checked") {
            const finish = checks.get(message.id);
            if (typeof finish === "function") finish(message.ok);
        }
        else if (message.type === "cancel") running.get(message.id)?.abort();
    };

    const stop = () => {
        clearTimeout(renewTimer);
        signingKey = undefined;
        ready = false;
        running.forEach((controller) => controller.abort());
        checks.forEach((finish) => finish(false));
    };

    // never reconnects: the code is new for every relay session, and whatever holds the same port next is not our relay
    const open = () => {
        options.onState?.("connecting");
        const current = target.pin ? openPinnedTransport(target.port, target.pin) : (options.createSocket ?? ((address) => new WebSocket(address)))(url);
        socket = current;
        let opened = false;
        current.onopen = () => {
            opened = true;
            send({ type: "hello", identityVersion: 1, protocol: PROTOCOL_VERSION, nonce, title: globalThis.document?.title ?? "", url: globalThis.location?.origin ?? "", kind: options.kind, label: options.label });
        };
        current.onmessage = (event: { data: unknown }) => void receive(JSON.parse(String(event.data)) as BridgeMessage).catch(() => current.close(1000));
        current.onclose = (event: { code: number }) => {
            stop();
            if (closed) return;
            closed = true;
            const reason = rejected ? "bad-code" : FINAL[event.code];
            if (reason || opened) return options.onState?.(reason ?? "closed");
            void isLocalAccessDenied().then((denied) => options.onState?.(denied ? "blocked" : "unreachable"));
        };
    };

    const close = () => {
        if (closed) return;
        closed = true;
        stop();
        socket?.close(1000);
        options.onState?.("closed");
    };

    if (options.signal?.aborted) closed = true;
    else {
        options.signal?.addEventListener("abort", close, { once: true });
        open();
    }

    return {
        registerTool: async (tool, registerOptions) => {
            if (registerOptions?.signal?.aborted) return;
            if (tools.has(tool.name)) throw new Error(`Tool already registered: ${tool.name}`);
            tools.set(tool.name, tool);
            registerOptions?.signal?.addEventListener("abort", () => {
                tools.delete(tool.name);
                publish();
            }, { once: true });
            publish();
        },
        close,
    };
}
