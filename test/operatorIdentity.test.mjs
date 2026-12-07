import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

const { outputFiles } = await build({ entryPoints: ["packages/server/src/auth/identity/account.ts"], bundle: true,
    platform: "node", format: "esm", write: false });
const { verifyAccount, OidcAccountProvider } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

test("account proof must name the issuer, relay client and current session nonce", async () => {
    const key = await generateKeyPair("ES256");
    const jwks = createLocalJWKSet({ keys: [await exportJWK(key.publicKey)] });
    const claims = { iss: "https://auth.openai.com", aud: "registered-client", sub: "provider-subject", nonce: "session-challenge" };
    const sign = (changes = {}, privateKey = key.privateKey) => new SignJWT({ ...claims, ...changes })
        .setProtectedHeader({ alg: "ES256" }).setIssuedAt().setExpirationTime("2m").sign(privateKey);
    const check = (token) => verifyAccount(token, jwks, claims.aud, claims.nonce);
    assert.equal((await check(await sign())).subject, claims.sub);
    for (const changes of [{ iss: "https://example.org" }, { aud: "another-client" }, { nonce: "prior-session" }, { azp: "wrong" }, { sub: "" }]) {
        await assert.rejects(check(await sign(changes)));
    }
    const wrong = await generateKeyPair("ES256");
    await assert.rejects(check(await sign({}, wrong.privateKey)));
});

for (const issuer of ["https://auth.openai.com", "https://tenant.example.org/team"]) test(`OIDC session login checks state and PKCE for ${issuer}`, async (t) => {
    const { createServer } = await import("node:net");
    const { once } = await import("node:events");
    const { createHash } = await import("node:crypto");
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const client = "registered-client";
    const provider = new OidcAccountProvider(client, port, issuer);
    t.after(() => provider.close());
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const network = globalThis.fetch;
    let transaction;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/openid-configuration")) return Response.json({ issuer,
            authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", jwks_uri: issuer + "/keys" });
        if (path.endsWith("/keys")) return Response.json({ keys: [await exportJWK(publicKey)] });
        assert.equal(String(url), issuer + "/token");
        assert.equal(options.body.get("redirect_uri"), transaction.get("redirect_uri"));
        assert.equal(createHash("sha256").update(options.body.get("code_verifier")).digest("base64url"), transaction.get("code_challenge"));
        const token = await new SignJWT({ nonce: transaction.get("nonce") }).setProtectedHeader({ alg: "ES256" })
            .setIssuer(issuer).setAudience(client).setSubject("test-account").setIssuedAt().setExpirationTime("2m").sign(privateKey);
        return Response.json({ id_token: token });
    });
    transaction = new URL(await provider.begin()).searchParams;
    assert.equal(transaction.get("scope"), "openid");
    await assert.rejects(provider.begin());
    const callback = new URL(transaction.get("redirect_uri"));
    callback.searchParams.set("code", "one-use-code");
    assert.equal((await network(callback)).status, 400);
    assert.equal(provider.current(), undefined);
    callback.searchParams.set("state", transaction.get("state"));
    assert.equal((await network(callback)).status, 200);
    assert.equal(provider.current().subject, "test-account");
    assert.equal(provider.current().issuer, issuer);
    const expiry = provider.current().expiresAt;
    t.mock.method(Date, "now", () => expiry);
    assert.equal(provider.current(), undefined);
});
