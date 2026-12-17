/**
 * WebSocket link to the browser tabs. Listens on `127.0.0.1` only and checks the origin and the pairing code.
 * Several tabs can be connected at once, each with the code pasted by a person. Every call goes to one named tab.
 */
import { readFile } from "node:fs/promises";
import { createServer, type Server as HttpsServer } from "node:https";
import { startPinnedTransport } from "./pinnedTransport.ts";
import { createPublicKey, randomBytes, randomInt, randomUUID, verify } from "node:crypto";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { HookRefusal, type HookContext, type HookRuntime, type HookTool } from "@webmcp-gate/hooks";
import {
    CLOSE, PROTOCOL_VERSION, RENEW_AFTER_MS, SOCKET_PATH, TAB_NAME, identityForPeer, formatConnection, proofText, renewalText, tabKeyProofText,
    type SessionIdentity, type BridgeMessage, type TabMessage, type TabTool,
} from "@webmcp-gate/protocol";
import type { BridgeApi, BridgeStatus, ResolvedConfig } from "../config/types.ts";
import { createAuth, type Principal } from "../auth/index.ts";
import { closeCodeFor, proofCredential } from "../auth/transports/ws.ts";
import { createCoreRuntime } from "./hooks.ts";

const HELLO_TIMEOUT_MS = 5_000;
const PAIRING_TIMEOUT_MS = 60_000;
const CODE_LIFETIME = 5 * 60_000;
const ACCESS_INTERVAL = 60 * 60_000;
const MAX_ACCESS = 4 * ACCESS_INTERVAL;
const HEARTBEAT_MS = 30_000;
const MAX_TOOLS = 5_000;
/** Tabs of one relay. Each can publish up to 20MB of tools, so there is a ceiling. */
const MAX_TABS = 20;
const MAX_PAYLOAD = 20 * 1024 * 1024;
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** Ordered calls waiting behind the running one, per tab. Past this a call is refused, so a stuck tab can't make the queue grow without end. */
const MAX_QUEUED = 20;

/** Appended whenever we can't tell if the tab ran the call. */
const UNKNOWN_OUTCOME = "The action may have run. Check the result in the page before trying again.";

/** A call that was sent and may or may not have run (timeout, cancel, tab gone). Calls queued behind it are not sent. */
class UnknownOutcomeError extends Error {}

function verifyTabSignature(publicKey: string, signature: unknown, text: string): boolean {
    if (typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature)) return false;
    try {
        const bytes = Buffer.from(publicKey, "base64");
        const key = createPublicKey({ key: bytes, type: "spki", format: "der" });
        if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return false;
        if (key.export({ type: "spki", format: "der" }).toString("base64") !== publicKey) return false;
        return verify("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "hex"));
    } catch {
        return false;
    }
}

interface Tab {
    /** A UUID, so an old id can't reach a new window and ids of different relays never match. */
    id: string;
    socket: WebSocket;
    /** Seen by the relay on the socket, not claimed by the page. */
    origin: string;
    kind: string | null;
    label: string | null;
    title: string;
    url: string;
    tools: Map<string, TabTool>;
    /** Who the page proved to be. */
    principal: Principal;
    publicKey?: string;
}

/** Ordered calls that wait for each other: one lane per tab, per origin, or for the whole relay (`ordering`). */
interface Lane {
    /** An ordered call of this lane was sent and has not ended yet. */
    busy: boolean;
    /** Calls waiting for it, oldest first. Nothing in here has been sent to a tab. */
    queue: Queued[];
}

/** An ordered call that has not been sent yet. */
interface Queued {
    /** The tab it is for. A tab that leaves takes its waiting calls with it. */
    tab: Tab;
    start: () => void;
    /** Rejects the call. The tab never saw it, so the caller is told it did not run. */
    refuse: (reason: string) => void;
}

/** How `call` is run. */
export interface CallOptions {
    /**
     * Wait for the ordered calls before it, one at a time in the order they were made. What it waits for is the
     * config's `ordering`: the calls on the same tab (default), on the same origin, or on the whole relay.
     * Leave it off for calls that only read.
     */
    ordered?: boolean;
}

interface Pending {
    /** The tab that was asked. Only it may confirm or answer. */
    tab: Tab;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
    expiresAt: number;
    /** Takes the abort listener off the caller's signal. A signal can outlive many calls. */
    release: () => void;
}

type LinkConfig = Pick<ResolvedConfig, "origins" | "port" | "portRange" | "kinds" | "ordering" | "callTimeoutMs" | "source" | "notice" | "requireTabApproval" | "tls" | "pinnedTransport">;

/** Manages the tab connection. */
export class TabLink {
    private readonly auth = createAuth("proof", "websocket", { onRevoke: (principal) => this.dropPrincipal(principal) });
    /** The pairing code and the relay's side of the handshake. */
    readonly proof = this.auth.verifier;
    /** Registration problems, shown by `status` (stderr is rarely read). */
    readonly warnings: string[] = [];
    private server: WebSocketServer | null = null;
    private pinned?: Awaited<ReturnType<typeof startPinnedTransport>>;
    private https: HttpsServer | undefined;
    private codeExpiresAt = 0;
    private codeGeneration = 0;
    private port: number | null = null;
    private readonly connected = new Map<string, Tab>();
    private readonly pairings = new Map<string, { origin: string; confirmation: string; expiresAt: number; confirming: boolean; registered: Promise<boolean>; finish: (approved: boolean) => void }>();
    private readonly pending = new Map<string, Pending>();
    /** Only lanes that have a call running or waiting. A lane is dropped when it goes idle, so this doesn't grow. */
    private readonly lanes = new Map<string, Lane>();
    private readonly config: LinkConfig;
    /** The lifecycle hooks. Every call to a tab goes through them, whoever makes it (a built-in tool, a custom tool, an extra). */
    readonly hooks: HookRuntime;
    /** Asks a person on behalf of a hook that wants approval. Set by the bridge, which owns the MCP connection. */
    private approver?: (message: string, signal?: AbortSignal) => Promise<boolean>;

    constructor(config: LinkConfig, private readonly getIdentity?: () => SessionIdentity, private readonly requireAccount = false, hooks?: HookRuntime) {
        this.config = config;
        this.hooks = hooks ?? createCoreRuntime();
    }

    /** Who asks a person when a hook wants approval. Without one, such a call is refused. */
    setApprover(approver: (message: string, signal?: AbortSignal) => Promise<boolean>): void {
        this.approver = approver;
    }

    /** Starts listening on the first free port in range. `false` when all are taken. */
    async start(): Promise<boolean> {
        if (this.config.pinnedTransport) {
            this.pinned = await startPinnedTransport(this.config, (socket, origin) => this.accept(socket, origin), () => { this.port = null; });
            this.port = this.pinned.port;
            return true;
        }
        if (this.config.tls) {
            const { certPath, keyPath } = this.config.tls;
            this.https = createServer({ cert: await readFile(certPath), key: await readFile(keyPath), minVersion: "TLSv1.2" });
        }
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
                ...(this.https ? { server: this.https } : { host: "127.0.0.1", port }),
                path: SOCKET_PATH,
                maxPayload: MAX_PAYLOAD,
                // a client with no Origin header (a script, not a browser page) is refused, even with the right code
                verifyClient: (info: { origin?: string }) => typeof info.origin === "string" && this.config.origins.includes(info.origin),
            });
            server.once("listening", () => resolve(server));
            server.once("error", (error: NodeJS.ErrnoException) => {
                if (error.code === "EADDRINUSE") { server.close(); resolve(null); }
                else reject(error);
            });
            this.https?.listen(port, "127.0.0.1");
        });
    }

    private accept(socket: WebSocket, origin: string): void {
        let joined: Tab | null = null;
        let generation: number;
        let hardDeadline = 0;
        let expiryTimer: NodeJS.Timeout | undefined;
        let challenge: { nonce: string; expiresAt: number } | undefined;
        const grantAccess = (tab: Tab, now: number) => {
            const expiresAt = Math.min(now + ACCESS_INTERVAL, hardDeadline);
            tab.principal.expiresAt = expiresAt;
            clearTimeout(expiryTimer);
            expiryTimer = setTimeout(() => {
                this.dropTab(tab, "Tab authorization expired.");
                socket.close(CLOSE.badCode, "authorization expired");
            }, expiresAt - now);
            this.send(socket, { type: "access", renewAfterMs: expiresAt === hardDeadline ? null : RENEW_AFTER_MS });
        };
        let completeRegistration: ((registered: boolean) => void) | undefined;
        let pairingId: string | undefined;
        let heartbeat: NodeJS.Timeout | undefined;
        let alive = true;
        let greeting: { identityVersion?: number; nonce: string; mine: string; title: string; url: string; kind: unknown; label: unknown } | null = null;
        const helloTimer = setTimeout(() => socket.close(CLOSE.badMessage, "hello timeout"), HELLO_TIMEOUT_MS);
        socket.on("error", () => socket.terminate());
        socket.on("pong", () => (alive = true));
        // Checking a proof is async, so messages are handled one at a time in order, or a `result` sent right after
        // `auth` could be read before the proof has been judged
        let queue: Promise<void> = Promise.resolve();
        socket.on("message", (raw) => {
            if (pairingId && !joined) return socket.close(CLOSE.badMessage, "waiting for approval");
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
                if (pairingId) return socket.close(CLOSE.badMessage, "waiting for approval");
                if (!greeting) {
                    if (message?.type !== "hello" || typeof message.nonce !== "string") return socket.close(CLOSE.badMessage, "hello first");
                    if (message.protocol !== PROTOCOL_VERSION) return socket.close(CLOSE.badProtocol, "protocol");
                    if (![message.kind, message.label].every((value) => value === undefined || typeof value === "string")) return socket.close(CLOSE.badMessage, "bad manifest");
                    // the proof below is a sample to guess the code against, so it is handed out sparingly
                    if (Date.now() >= this.codeExpiresAt) return socket.close(CLOSE.badCode, "request a fresh code");
                    if (!this.proof.beginChallenge()) return socket.close(CLOSE.badCode, "locked");
                    generation = this.codeGeneration;
                    greeting = { identityVersion: message.identityVersion, nonce: message.nonce, mine: randomBytes(16).toString("hex"), title: String(message.title).slice(0, 200), url: String(message.url).slice(0, 500), kind: message.kind, label: message.label };
                    // the relay proves it knows the code first
                    this.send(socket, { type: "challenge", nonce: greeting.mine, proof: this.proof.prove(proofText("relay", greeting.nonce, greeting.mine)), tabKeyOrigin: this.config.requireTabApproval ? origin : undefined });
                    return;
                }
                if (message?.type !== "auth") return socket.close(CLOSE.badMessage, "auth expected");
                const publicKey = this.config.requireTabApproval ? message.publicKey : undefined;
                if (this.config.requireTabApproval && (typeof publicKey !== "string" || publicKey.length > 256 || publicKey.length === 0)) {
                    return socket.close(CLOSE.badCode, "tab key required");
                }
                const text = publicKey ? tabKeyProofText(origin, greeting.mine, greeting.nonce, publicKey) : proofText("tab", greeting.mine, greeting.nonce);
                const result = await this.proof.verify(proofCredential(message.proof, text, origin));
                if (!result.ok) return socket.close(closeCodeFor(result.failure), "bad code");
                if (publicKey && !verifyTabSignature(publicKey, message.signature, text)) return socket.close(CLOSE.badCode, "bad tab signature");
                // the page may have gone away while its proof was being checked
                if (socket.readyState !== socket.OPEN) return;
                if (this.config.requireTabApproval) {
                    if (generation !== this.codeGeneration || Date.now() >= this.codeExpiresAt) return socket.close(CLOSE.badCode, "pairing code expired or used");
                    if (this.pairings.size >= MAX_TABS) return socket.close(1013, "too many pairing requests");
                    const id = randomUUID();
                    const used = new Set([...this.pairings.values()].map(({ confirmation }) => confirmation));
                    let confirmation: string;
                    do {
                        confirmation = String(randomInt(1_000_000)).padStart(6, "0");
                    } while (used.has(confirmation));
                    const identity = this.getIdentity?.();
                    if (this.requireAccount && !identity?.account) return socket.close(CLOSE.badCode, "operator sign-in required");
                    pairingId = id;
                    const registered = new Promise<boolean>((resolve) => { completeRegistration = resolve; });
                    clearTimeout(helloTimer);
                    const wireIdentity = identityForPeer(identity, greeting.identityVersion);
                    const approved = await new Promise<boolean>((resolve) => {
                        const finish = (approved: boolean) => {
                            clearTimeout(timer);
                            this.pairings.delete(id);
                            resolve(approved && Date.now() < expiresAt);
                        };
                        const expiresAt = Math.min(this.codeExpiresAt, Date.now() + PAIRING_TIMEOUT_MS, identity?.account?.expiresAt ?? Infinity);
                        const timer = setTimeout(() => finish(false), expiresAt - Date.now());
                        this.pairings.set(id, { origin, confirmation, expiresAt, confirming: false, registered, finish });
                        this.send(socket, { type: "pairingPending", confirmation, identity: wireIdentity });
                    });
                    if (socket.readyState !== socket.OPEN) return;
                    if (this.requireAccount && !this.getIdentity?.().account) return socket.close(CLOSE.badCode, "operator sign-in expired");
                    if (!approved) return socket.close(CLOSE.badCode, "pairing not approved");
                }
                if (this.connected.size >= MAX_TABS) return socket.close(1013, "too many tabs");
                // only a page that knows the code learns why its manifest was refused
                const manifest = this.checkManifest(greeting.kind, greeting.label);
                if (!manifest.ok) return socket.close(CLOSE.badManifest, manifest.reason);
                if (generation !== this.codeGeneration || Date.now() >= this.codeExpiresAt) return socket.close(CLOSE.badCode, "pairing code expired or used");
                this.codeExpiresAt = 0;
                this.codeGeneration++;
                for (const pending of this.pairings.values()) pending.finish(false);
                joined = { id: this.newId(), socket, origin, kind: manifest.kind, label: manifest.label, title: greeting.title, url: greeting.url, tools: new Map(), principal: result.principal, publicKey };
                clearTimeout(helloTimer);
                this.connected.set(joined.id, joined);
                completeRegistration?.(true);
                heartbeat = setInterval(() => {
                    if (!alive) return socket.terminate();
                    alive = false;
                    socket.ping();
                }, HEARTBEAT_MS);
                // watchers only: a hook can see that a tab came, it can't hold the tab back (a refusal is the origin check's and the pairing's job)
                await this.hooks.run("session-start", { tab: this.tabInfo(joined) });
                this.send(socket, { type: "welcome", protocol: PROTOCOL_VERSION });
                if (publicKey) {
                    const now = Date.now();
                    hardDeadline = Math.min(now + MAX_ACCESS, this.requireAccount ? this.getIdentity?.().account?.expiresAt ?? now : Infinity);
                    grantAccess(joined, now);
                }
                return;
            }
            if (!this.connected.has(joined.id)) return;
            const now = Date.now();
            if (now >= joined.principal.expiresAt) return socket.close(CLOSE.badCode, "authorization expired");
            if (message.type === "renew" && joined.publicKey) {
                if (now + ACCESS_INTERVAL <= joined.principal.expiresAt || joined.principal.expiresAt === hardDeadline) return;
                challenge = { nonce: randomBytes(32).toString("hex"), expiresAt: Math.min(now + 30_000, joined.principal.expiresAt) };
                this.send(socket, { type: "renewChallenge", nonce: challenge.nonce });
                return;
            }
            if (message.type === "renewProof" && joined.publicKey) {
                const pending = challenge;
                challenge = undefined;
                if (!pending || now >= pending.expiresAt || !verifyTabSignature(joined.publicKey, message.signature, renewalText(origin, pending.nonce))) {
                    return socket.close(CLOSE.badCode, "invalid renewal");
                }
                grantAccess(joined, now);
                return;
            }
            if (message.type === "tools" && Array.isArray(message.tools)) {
                const valid = message.tools.slice(0, MAX_TOOLS).filter((tool) => TOOL_NAME.test(tool?.name) && typeof tool.description === "string");
                const listed = await this.registerTools(joined, valid);
                // the tab can have left while the hooks were running
                if (!this.connected.has(joined.id)) return;
                joined.tools = new Map(listed.map((tool) => [tool.name, tool]));
            } else if (message.type === "check") {
                // the tab asks after a person approved: only a call still being waited for may run
                const waiting = this.pending.get(message.id);
                this.send(socket, { type: "checked", id: message.id, ok: waiting?.tab === joined && Date.now() < waiting.expiresAt });
            } else if (message.type === "result") {
                const waiting = this.pending.get(message.id);
                if (waiting?.tab !== joined) return;
                this.settle(message.id);
                if (message.error !== undefined) waiting.reject(new Error(String(message.error)));
                else waiting.resolve(message.result);
            }
        };
        socket.on("close", () => {
            clearTimeout(helloTimer);
            clearInterval(heartbeat);
            clearTimeout(expiryTimer);
            if (pairingId) this.pairings.get(pairingId)?.finish(false);
            completeRegistration?.(false);
            if (joined) this.dropTab(joined, "The tab disconnected.");
        });
    }

    /** A UUID no connected tab has. A repeat is astronomically unlikely, the loop makes it impossible. */
    private newId(): string {
        let id = randomUUID();
        while (this.connected.has(id)) id = randomUUID();
        return id;
    }

    /** Shape of `kind` and `label`, `kind` against the config's list, and the label against the tabs already connected. */
    private checkManifest(kind: unknown, label: unknown): { ok: true; kind: string | null; label: string | null } | { ok: false; reason: string } {
        const name = (value: unknown): string | null | undefined => (value === undefined ? null : typeof value === "string" && TAB_NAME.test(value) ? value : undefined);
        const checkedKind = name(kind);
        const checkedLabel = name(label);
        if (checkedKind === undefined) return { ok: false, reason: "bad kind" };
        if (checkedLabel === undefined) return { ok: false, reason: "bad label" };
        if (this.config.kinds && (checkedKind === null || !this.config.kinds.includes(checkedKind))) return { ok: false, reason: "kind not allowed" };
        if (checkedLabel !== null && [...this.connected.values()].some((tab) => tab.label === checkedLabel)) return { ok: false, reason: "label in use" };
        return { ok: true, kind: checkedKind, label: checkedLabel };
    }

    /** Closes the connection of a revoked principal. */
    private dropPrincipal(principal: Principal): void {
        for (const tab of this.connected.values()) {
            if (tab.principal === principal) tab.socket.close(CLOSE.badCode, "revoked");
        }
    }

    private dropTab(tab: Tab, reason: string): void {
        if (this.connected.delete(tab.id)) void this.hooks.run("session-end", { tab: this.tabInfo(tab), reason }).catch(() => undefined);
        // first, so the waiting calls hear "not sent" and not the "may have run" of the call that was on the tab
        for (const lane of this.lanes.values()) {
            lane.queue = lane.queue.filter((queued) => {
                if (queued.tab !== tab) return true;
                queued.refuse(`${reason} The call was not sent, so it did not run.`);
                return false;
            });
        }
        for (const [id, waiting] of this.pending) {
            if (waiting.tab !== tab) continue;
            this.settle(id);
            waiting.reject(new UnknownOutcomeError(`${reason} ${UNKNOWN_OUTCOME}`));
        }
    }

    private refuseQueued(lane: Lane, reason: string): void {
        for (const queued of lane.queue.splice(0)) queued.refuse(reason);
    }

    /** Which calls wait for each other. */
    private laneKey(tab: Tab): string {
        if (this.config.ordering === "relay") return "relay";
        return this.config.ordering === "origin" ? `origin:${tab.origin}` : `tab:${tab.id}`;
    }

    private settle(id: string): void {
        const waiting = this.pending.get(id);
        if (!waiting) return;
        clearTimeout(waiting.timer);
        waiting.release();
        this.pending.delete(id);
    }

    private send(socket: WebSocket, message: BridgeMessage): void {
        socket.send(JSON.stringify(message));
    }

    async confirmPairing(id: string, confirm: (origin: string, confirmation: string) => Promise<boolean>): Promise<boolean> {
        const pending = this.pairings.get(id);
        if (!pending || Date.now() >= pending.expiresAt) throw new Error("The pairing request expired or disconnected.");
        if (pending.confirming) throw new Error("A confirmation for this tab is already open.");
        pending.confirming = true;
        try {
            const approved = await confirm(pending.origin, pending.confirmation);
            if (this.pairings.get(id) !== pending || Date.now() >= pending.expiresAt) {
                throw new Error("The pairing request expired or disconnected.");
            }
            pending.finish(approved);
            return approved && await pending.registered;
        } finally {
            pending.confirming = false;
        }
    }

    /** Connection state. */
    status(): BridgeStatus {
        if (this.port !== null && Date.now() >= this.codeExpiresAt) {
            this.proof.rotate();
            this.codeGeneration++;
            this.codeExpiresAt = Date.now() + CODE_LIFETIME;
        }
        const tabs = [...this.connected.values()].map(({ id, origin, kind, label, title, url, tools }) => ({ id, origin, kind, label, title, url, toolCount: tools.size }));
        return {
            ...(this.getIdentity ? { identity: this.getIdentity() } : {}),
            listening: this.port !== null,
            connection: this.port === null ? null : formatConnection(this.port, this.proof.code, Boolean(this.https), this.pinned?.pin),
            tab: tabs.length === 1 ? tabs[0] : null,
            tabs,
            pendingPairings: this.config.requireTabApproval ? [...this.pairings].map(([id, { origin }]) => ({ id, origin })) : undefined,
            origins: this.config.origins,
            config: this.config.source,
            notice: this.config.notice,
            warnings: [...this.warnings],
        };
    }

    /**
     * The tab to work with, by id or by label. With several connected one has to be given, so a call can't land in the wrong window.
     * An id is a UUID and a label can't be 36 characters long, so the two can't mean different tabs.
     *
     * @throws with the list of tabs when it can't tell which one is meant
     */
    private select(ref?: string): Tab {
        const tabs = [...this.connected.values()];
        if (!tabs.length) throw new Error("No tab is connected.");
        const list = () => tabs.map((tab) => `${tab.id}${tab.label ? ` "${tab.label}"` : ""} (${tab.kind ?? "no kind"}, ${tab.origin}, ${tab.title || "untitled"})`).join("; ");
        if (ref === undefined) {
            if (tabs.length > 1) throw new Error(`Several tabs are connected. Pass \`tab\` (id or label): ${list()}`);
            return tabs[0];
        }
        const tab = this.connected.get(ref) ?? tabs.find((item) => item.label === ref);
        if (!tab) throw new Error(`No tab ${ref}. Connected: ${list()}`);
        return tab;
    }

    /**
     * The id of the tab that `ref` means right now. A label moves to another page when its owner leaves, so a tool that
     * looks at a tab and then calls it settles the tab once with this and uses the id from then on.
     *
     * @throws like `call` when no tab is connected or the tab can't be told
     */
    resolve(ref?: string): string {
        return this.select(ref).id;
    }

    /** What the relay is holding, for tests that check nothing is left behind after tabs leave. */
    stats(): { tabs: number; pending: number; queued: number; lanes: number } {
        return {
            tabs: this.connected.size,
            pending: this.pending.size,
            queued: [...this.lanes.values()].reduce((sum, lane) => sum + lane.queue.length, 0),
            lanes: this.lanes.size,
        };
    }

    /** A tab's tools, `null` when no tab is connected. `tab` is needed when several are. */
    tools(tab?: string): TabTool[] | null {
        return this.connected.size ? [...this.select(tab).tools.values()] : null;
    }

    /**
     * Runs a tab tool.
     *
     * @param name - tool name
     * @param input - tool input
     * @param signal - aborts the call
     * @param tabRef - which tab (id or label), needed when several are connected
     * @param options - `ordered` to queue behind earlier ordered calls on the same tab
     */
    async call(name: string, input: Record<string, unknown>, signal?: AbortSignal, tabRef?: string, options: CallOptions = {}): Promise<unknown> {
        const tab = this.select(tabRef);
        if (!tab.tools.has(name)) throw new Error(`The page has no tool named ${name} right now.`);
        if (signal?.aborted) throw new Error("The call was cancelled.");
        const base = { tool: this.hookTool(name, tab.tools.get(name)), tab: this.tabInfo(tab) };
        // a refusal is told to the watchers (on-refuse) and then stops the call. Nothing has been sent to the tab yet
        const stop = async (reason: string, input: Record<string, unknown>): Promise<never> => {
            await this.hooks.run("on-refuse", { ...base, input, reason });
            throw new HookRefusal(reason, "pre-call");
        };
        const pre = await this.hooks.run("pre-call", { ...base, input });
        if (pre.refused !== undefined) return stop(`The call was refused: ${pre.refused}`, input);
        const checked = pre.input ?? input;
        // what a person's "yes" is about: this tab (this connection of it), this tool as the page described it, this input.
        // The relay looks again after the answer and refuses if any of it moved. It is code here, not a hook, so a hook cannot switch it off.
        const fingerprint = (): string => JSON.stringify([name, this.connected.get(tab.id) === tab, tab.id, tab.origin, tab.kind, tab.label, tab.tools.get(name) ?? null, checked]);
        const recheck = async (before: string): Promise<void> => {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            if (signal?.aborted) return stop("The call was cancelled while it waited for approval, so it was not sent.", checked);
            if (this.connected.get(tab.id) !== tab) return stop("The tab disconnected while the call waited for approval, so it was not sent.", checked);
            let now: string;
            try { now = fingerprint(); } catch { return stop("The call could not be checked again after approval, so it was not sent.", checked); }
            if (now !== before) return stop("The tool, the tab or the input changed while the call waited for approval, so the answer no longer applies and it was not sent.", checked);
        };
        let approvals = 0;
        for (const question of pre.approvals ?? []) {
            const asked = await this.hooks.run("pre-approval", { ...base, input: checked, message: question });
            if (asked.refused !== undefined) return stop(`The call was refused: ${asked.refused}`, checked);
            const before = fingerprint();
            const said = this.approver ? await this.approver(asked.message ?? question, signal).catch(() => false) : false;
            if (!said) return stop("A person did not approve this call, so it was not sent.", checked);
            await recheck(before);
            const again = await this.hooks.run("post-approval", { ...base, input: checked });
            if (again.refused !== undefined) return stop(`The call was refused: ${again.refused}`, checked);
            await recheck(before);
            approvals += 1;
        }
        const approvedAs = approvals ? fingerprint() : "";
        // the effect, as late as it can be: after the wait in the lane, right before the tab is told
        const send = async (): Promise<unknown> => {
            const ready = await this.hooks.run("pre-execute", { ...base, input: checked });
            if (ready.refused !== undefined) {
                await this.hooks.run("on-refuse", { ...base, input: checked, reason: ready.refused });
                throw new HookRefusal(`The call was refused: ${ready.refused}. It was not sent, so it did not run.`, "pre-execute");
            }
            // an approved call may have waited in the lane for a long time: look once more right before the tab is told
            if (approvals) await recheck(approvedAs);
            return this.dispatch(tab, name, checked, signal);
        };
        let result: unknown;
        try {
            result = await (options.ordered ? this.enqueue(tab, name, send, signal) : send());
        } catch (error) {
            if (!(error instanceof HookRefusal)) await this.hooks.run("on-error", { ...base, input: checked, reason: error instanceof Error ? error.message : String(error) });
            throw error;
        }
        const after = await this.hooks.run("post-execute", { ...base, input: checked, result });
        // the effect has run by now, so only the answer can be held back
        if (after.refused !== undefined) {
            await this.hooks.run("on-refuse", { ...base, input: checked, reason: after.refused });
            throw new HookRefusal(`The result was withheld: ${after.refused}. The call itself ran.`, "post-execute");
        }
        return after.result === undefined ? result : after.result;
    }

    /** The tab as hooks see it. */
    private tabInfo(tab: Tab): NonNullable<HookContext["tab"]> {
        return { id: tab.id, origin: tab.origin, label: tab.label, kind: tab.kind };
    }

    /** A tab tool as hooks see it: `read` when the page said it only reads, otherwise `write`, because the relay can't tell what it changes. Unknown is `write`, so a rule on `write` also covers tools that delete or deploy. */
    private hookTool(name: string, tool?: TabTool): HookTool {
        return { name, kind: "tab", effect: tool?.annotations?.readOnlyHint === true ? "read" : "write", ...(tool ? { description: tool.description } : {}) };
    }

    /** The tools a tab sent, after `tool-register`: a refusal hides a tool, a replacement changes its description. */
    private async registerTools(tab: Tab, tools: TabTool[]): Promise<TabTool[]> {
        if (!this.hooks.active("tool-register")) return tools;
        const listed: TabTool[] = [];
        for (const tool of tools) {
            const done = await this.hooks.run("tool-register", { tool: this.hookTool(tool.name, tool), tab: this.tabInfo(tab) });
            if (done.refused !== undefined) continue;
            listed.push(done.description === undefined ? tool : { ...tool, description: done.description });
        }
        return listed;
    }

    /** Runs the call now when nothing is ahead of it in its lane, otherwise after the calls ahead have ended. */
    private enqueue(tab: Tab, name: string, send: () => Promise<unknown>, signal?: AbortSignal): Promise<unknown> {
        const key = this.laneKey(tab);
        const lane = this.lanes.get(key) ?? { busy: false, queue: [] };
        return new Promise((resolve, reject) => {
            const run = () => {
                lane.busy = true;
                this.lanes.set(key, lane);
                // the tool can have left the page while the call waited
                const sent = tab.tools.has(name) ? send() : Promise.reject(new Error(`The page has no tool named ${name} right now.`));
                void sent.then(resolve, reject).finally(() => this.advance(key, lane, sent));
            };
            if (!lane.busy) return run();
            if (lane.queue.length >= MAX_QUEUED) return reject(new Error(`${MAX_QUEUED} calls are already waiting. Let them finish first.`));
            const onAbort = () => {
                lane.queue.splice(lane.queue.indexOf(queued), 1);
                reject(new Error("The call was cancelled before it was sent, so it did not run."));
            };
            const queued: Queued = {
                tab,
                start: () => {
                    signal?.removeEventListener("abort", onAbort);
                    run();
                },
                refuse: (reason) => {
                    signal?.removeEventListener("abort", onAbort);
                    reject(new Error(reason));
                },
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            lane.queue.push(queued);
        });
    }

    /**
     * The call that held the lane has ended. Start the next one, unless it left its outcome unknown.
     * The lane stays busy until the next call is chosen, or a new call could jump the queue.
     */
    private async advance(key: string, lane: Lane, ended: Promise<unknown>): Promise<void> {
        const unknown = await ended.then(() => false, (error: unknown) => error instanceof UnknownOutcomeError);
        // running on could repeat or reorder an action that may already have happened
        if (unknown) this.refuseQueued(lane, "An earlier call ended without a known result, so this call was not sent. Check the page, then try again.");
        const next = lane.queue.shift();
        if (next) return next.start();
        lane.busy = false;
        if (this.lanes.get(key) === lane) this.lanes.delete(key);
    }

    /** Sends one call to the tab and waits for its answer. The time limit starts here, not when the call was queued. */
    private dispatch(tab: Tab, name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
        if (Date.now() >= tab.principal.expiresAt) return Promise.reject(new Error("Tab authorization expired."));
        // an abort that already happened fires no event later: without this a cancelled call would still be sent
        if (signal?.aborted) return Promise.reject(new Error("The call was cancelled."));
        const id = randomUUID();
        return new Promise((resolve, reject) => {
            const cancel = (reason: string) => {
                if (!this.pending.has(id)) return;
                this.settle(id);
                this.send(tab.socket, { type: "cancel", id });
                reject(new UnknownOutcomeError(`${reason} ${UNKNOWN_OUTCOME}`));
            };
            const expiresAt = Math.min(Date.now() + this.config.callTimeoutMs, tab.principal.expiresAt);
            const timeout = Math.max(0, expiresAt - Date.now());
            const onAbort = () => cancel("The call was cancelled.");
            signal?.addEventListener("abort", onAbort, { once: true });
            this.pending.set(id, {
                tab, resolve, reject, expiresAt,
                timer: setTimeout(() => cancel(`No answer within ${timeout}ms.`), timeout),
                release: () => signal?.removeEventListener("abort", onAbort),
            });
            this.send(tab.socket, { type: "call", id, name, input, expiresAt });
        });
    }

    /** What custom tools in the config get. */
    api(): BridgeApi {
        return {
            call: (name, input = {}, signal, tab, options) => this.call(name, input, signal, tab, options),
            tools: (tab) => this.tools(tab),
            status: () => this.status(),
        };
    }

    /** Shuts down. */
    close(): void {
        for (const pending of this.pairings.values()) pending.finish(false);
        for (const tab of [...this.connected.values()]) this.dropTab(tab, "The relay is shutting down.");
        this.server?.clients.forEach((client) => client.terminate());
        this.server?.close();
        this.https?.close();
        this.pinned?.close();
    }
}
