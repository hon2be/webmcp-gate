import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { isIdentityIssuer, type AccountIdentity } from "@webmcp-gate/protocol";

const ISSUER = "https://auth.openai.com";
const random = () => randomBytes(32).toString("base64url");
const timeout = () => AbortSignal.timeout(10_000);

export interface AccountProvider {
    begin(): Promise<string>;
    current(): AccountIdentity | undefined;
    close(): void;
}

export async function verifyAccount(token: string, keys: JWTVerifyGetKey, clientId: string, nonce: string, issuer = ISSUER): Promise<AccountIdentity> {
    const { payload } = await jwtVerify(token, keys, { issuer, audience: clientId,
        algorithms: ["RS256", "ES256"], requiredClaims: ["sub", "exp", "iat", "nonce"], maxTokenAge: "10 minutes" });
    if (payload.nonce !== nonce || typeof payload.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(payload.sub) ||
        (payload.azp !== undefined && payload.azp !== clientId) ||
        (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId)) throw new Error("Account proof rejected.");
    return { issuer, provider: issuer === ISSUER ? "OpenAI" : new URL(issuer).hostname, subject: payload.sub, expiresAt: payload.exp! * 1000 };
}

function endpoint(value: unknown): URL {
    if (typeof value !== "string") throw new Error("Invalid OpenID metadata.");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("Invalid OpenID endpoint.");
    return url;
}

export class OidcAccountProvider implements AccountProvider {
    private identity?: AccountIdentity;
    private listener?: Server;
    private active = false;
    private closed = false;
    constructor(private readonly clientId: string, private readonly port: number, private readonly issuer = ISSUER) {
        if (!isIdentityIssuer(issuer)) throw new Error("Expected a trusted HTTPS issuer URL.");
    }

    current() {
        if (this.identity && Date.now() < this.identity.expiresAt) return this.identity;
        return undefined;
    }

    async begin() {
        if (this.closed || this.active || this.current()) throw new Error("This session already has an active or completed sign-in.");
        this.active = true;
        try {
            const response = await fetch(this.issuer.replace(/\/$/, "") + "/.well-known/openid-configuration", { signal: timeout(), redirect: "error" });
            if (!response.ok) throw new Error("OpenID discovery failed.");
            const metadata = await response.json();
            if (metadata.issuer !== this.issuer || this.closed) throw new Error("OpenID issuer unavailable.");
            const authorize = endpoint(metadata.authorization_endpoint);
            const exchange = endpoint(metadata.token_endpoint);
            const keys = createRemoteJWKSet(endpoint(metadata.jwks_uri));
            const state = random();
            const nonce = random();
            const verifier = random();
            const redirect = `http://127.0.0.1:${this.port}/callback`;
            const expires = Date.now() + 5 * 60_000;
            let used = false;
            const listener = createServer(async (req, res) => {
                res.setHeader("Cache-Control", "no-store");
                res.setHeader("Referrer-Policy", "no-referrer");
                let url: URL;
                try { url = new URL(req.url || "/", redirect); }
                catch { res.writeHead(400).end("Invalid callback."); return; }
                if (req.method !== "GET" || req.headers.host !== new URL(redirect).host || url.pathname !== "/callback" ||
                    url.searchParams.get("state") !== state || used || Date.now() >= expires) {
                    res.writeHead(400).end("Invalid sign-in callback."); return;
                }
                used = true;
                try {
                    const code = url.searchParams.get("code");
                    if (!code || (url.searchParams.has("iss") && url.searchParams.get("iss") !== this.issuer)) throw new Error();
                    const result = await fetch(exchange, { method: "POST", signal: timeout(), redirect: "error",
                        body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier,
                            client_id: this.clientId, redirect_uri: redirect }) });
                    if (!result.ok) throw new Error();
                    const identity = await verifyAccount((await result.json()).id_token, keys, this.clientId, nonce, this.issuer);
                    if (this.closed || Date.now() >= expires || this.listener !== listener) throw new Error();
                    this.identity = identity;
                    res.end("Account verified for this relay session. You can close this window.");
                } catch { res.writeHead(400).end("Account verification failed."); }
                finally { listener.close(); }
            });
            this.listener = listener;
            const timer = setTimeout(() => listener.close(), expires - Date.now());
            listener.once("close", () => { clearTimeout(timer); this.listener = undefined; this.active = false; });
            const listening = once(listener, "listening");
            listener.listen(this.port, "127.0.0.1");
            await listening;
            authorize.search = new URLSearchParams({ response_type: "code", scope: "openid", client_id: this.clientId,
                redirect_uri: redirect, state, nonce, code_challenge_method: "S256",
                code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString();
            return authorize.href;
        } catch {
            this.listener?.close();
            this.active = false;
            throw new Error("Account sign-in could not start. Check the registered client and callback port.");
        }
    }

    close() { this.closed = true; this.identity = undefined; this.listener?.close(); }
}
