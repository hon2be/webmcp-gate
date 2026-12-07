/**
 * Messages exchanged between the browser tab and the relay. See `docs/protocol.md`.
 */

/** Bump when the message shapes change. */
export const PROTOCOL_VERSION = 1;
export const RENEW_AFTER_MS = 48 * 60_000;

/** WebSocket path on the relay. */
export const SOCKET_PATH = "/bridge";

/** Reasons the relay or the tab closes the socket. */
export const CLOSE = {
    badCode: 4001,
    badProtocol: 4002,
    replaced: 4003,
    badMessage: 4004,
    /** The tab's `kind` or `label` is malformed, not allowed by the relay, or the label is taken. */
    badManifest: 4005,
} as const;

/**
 * A tab `kind` or `label`: lowercase, starts with a letter, 32 characters at most. A tab id is a UUID (36 characters),
 * so a name can never equal an id and `tab` can take either one.
 */
export const TAB_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A tool the tab publishes (WebMCP shape, same as `document.modelContext.registerTool`). */
export interface TabTool {
    name: string;
    description: string;
    inputSchema?: Record<string, unknown>;
    annotations?: { readOnlyHint?: boolean; consequentialHint?: boolean; untrustedContentHint?: boolean };
}

/**
 * Tab → relay.
 * The pairing code is never sent, each side only proves it knows it. A program that grabbed the port
 * can neither collect the code nor pose as the relay.
 */
export type TabMessage =
    // `kind` and `label` are the page's own claims, the relay checks their shape (and `kind` against its config) after the proof
    | { type: "hello"; protocol: number; nonce: string; title: string; url: string; kind?: string; label?: string }
    | { type: "auth"; proof: string; publicKey?: string; signature?: string }
    | { type: "renew" }
    | { type: "renewProof"; signature: string }
    | { type: "tools"; tools: TabTool[] }
    | { type: "check"; id: string }
    | { type: "result"; id: string; result?: unknown; error?: string };

/** Relay → tab. The tab must not run a call after `expiresAt`. */
export type CliIdentity = { status: "unverified" } | {
    status: "verified"; product: "codex" | "claude-code"; method: "macos-signed-stdio-peer";
};
export interface AccountIdentity { provider: "OpenAI"; subject: string; expiresAt: number }
export interface SessionIdentity { cli: CliIdentity; account?: AccountIdentity }

export type BridgeMessage =
    | { type: "challenge"; nonce: string; proof: string; tabKeyOrigin?: string }
    | { type: "pairingPending"; confirmation: string; identity?: SessionIdentity }
    | { type: "welcome"; protocol: number }
    | { type: "renewChallenge"; nonce: string }
    | { type: "access"; renewAfterMs: number | null }
    | { type: "call"; id: string; name: string; input: Record<string, unknown>; expiresAt: number }
    | { type: "checked"; id: string; ok: boolean }
    | { type: "cancel"; id: string };

/** Text fed to the HMAC. The side is mixed in so one proof can't be replayed in the other direction. */
export const proofText = (side: "relay" | "tab", first: string, second: string): string => `${side}:${first}:${second}`;

export const tabKeyProofText = (origin: string, relayNonce: string, tabNonce: string, publicKey: string): string =>
    JSON.stringify(["webmcp-gate/tab-pairing", PROTOCOL_VERSION, origin, relayNonce, tabNonce, publicKey]);

export const renewalText = (origin: string, nonce: string): string =>
    JSON.stringify(["webmcp-gate/renew", PROTOCOL_VERSION, origin, nonce]);

/** The string pasted into the page: `wgate1.<port>.<code>`. */
export const formatConnection = (port: number, code: string, tls = false, pin?: string): string => pin ? `wgatep${PROTOCOL_VERSION}.${port}.${code}.${pin}` : `wgate${tls ? "s" : ""}${PROTOCOL_VERSION}.${port}.${code}`;

const CONNECTION = new RegExp(`^wgate(s?)${PROTOCOL_VERSION}\\.(\\d{2,5})\\.([0-9A-Z]{5}(?:-[0-9A-Z]{5}){3})$`);

/** Parses a connection string, `null` if the shape is wrong. */
export function parseConnection(text: string): { port: number; code: string; tls?: true; pin?: string } | null {
    const pinned = /^wgatep1\.(\d{2,5})\.([0-9A-Z]{5}(?:-[0-9A-Z]{5}){3})\.([a-f0-9]{64})$/.exec(text.trim());
    if (pinned) {
        const port = Number(pinned[1]);
        return port > 0 && port < 65536 ? { port, code: pinned[2], pin: pinned[3] } : null;
    }
    const match = CONNECTION.exec(text.trim());
    if (!match) return null;
    const port = Number(match[2]);
    return port > 0 && port < 65_536 ? { port, code: match[3], ...(match[1] && { tls: true as const }) } : null;
}
