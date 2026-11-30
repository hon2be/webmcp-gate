/**
 * The common shape of "who is calling, and may they". Every leg of the relay (page to relay, agent to relay) does the
 * same few things: take a credential, verify it, name the principal, maybe renew, maybe revoke. Each scheme fills in
 * how, so the legs look alike even though they check different things.
 */

/** Scopes a consumer (an agent) can hold. `provide` is what a page holds: it offers tools, it doesn't use them. */
export const SCOPE = {
    read: "gate:read",
    call: "gate:call",
    upload: "gate:upload",
} as const;
export const PROVIDE_SCOPE = "provide";

/** What a caller presents. `value` is the proof or the token, `context` is what the verifier needs to check it against. */
export interface Credential {
    scheme: string;
    value: string;
    context: Readonly<Record<string, string>>;
}

/** The verified caller. */
export interface Principal {
    scheme: string;
    /** A page provides tools, an agent consumes them. */
    role: "provider" | "consumer";
    /** The page's origin, or the user's name. */
    subject: string;
    scopes: string[];
    /** `Infinity` while the credential has no expiry of its own (it lasts as long as the connection). */
    expiresAt: number;
}

/** Why a credential was refused. The transport decides how to show it (a close code, a 401 …). */
export interface AuthFailure {
    code: "bad_credential" | "locked" | "expired";
    reason: string;
}

export type AuthResult = { ok: true; principal: Principal } | { ok: false; failure: AuthFailure };

export interface Verifier {
    verify(credential: Credential): Promise<AuthResult>;
}

export interface Renewer {
    /** A fresh credential for the same principal. */
    renew(principal: Principal): Promise<Credential>;
}

export interface Revoker {
    /** Ends the principal's access. */
    revoke(principal: Principal): Promise<void>;
}

/** Which transport a scheme is attached to. */
export type TransportKind = "stdio" | "websocket" | "http";

/** The objects one scheme needs, made together (abstract factory). */
export interface AuthFactory<Config, V extends Verifier = Verifier> {
    readonly scheme: string;
    createVerifier(config: Config): V;
    /** `null` when the scheme has nothing to renew (or someone else renews, like an identity provider). */
    createRenewer(config: Config): Renewer | null;
    createRevoker(config: Config): Revoker;
}

/** What `createAuth` hands back. */
export interface AuthSuite<V extends Verifier = Verifier> {
    scheme: string;
    verifier: V;
    renewer: Renewer | null;
    revoker: Revoker;
}
