import assert from "node:assert/strict";
import { test } from "node:test";
import { identityForPeer, parseSessionIdentity } from "@webmcp-gate/protocol";

const cli = { status: "verified", publisher: "https://vendor.example", product: "another-cli", method: "native-peer-v2" };
const account = { issuer: "https://id.example/team", provider: "id.example", subject: "A-123", expiresAt: 1000 };
const identity = { version: 1, cli, account };

test("third-party claims retain both authorities and require version negotiation", () => {
    assert.deepEqual(parseSessionIdentity(identityForPeer(identity, 1), 999), identity);
    assert.equal(identityForPeer(identity, undefined), undefined);
    assert.equal(identityForPeer(identity, 2), undefined);
    const legacy = { cli: { status: "verified", product: "claude-code", method: "macos-signed-stdio-peer" },
        account: { provider: "OpenAI", subject: "original", expiresAt: 1000 } };
    const normalized = parseSessionIdentity(legacy, 999);
    assert.equal(normalized.cli.publisher, "https://anthropic.com");
    assert.equal(normalized.account.issuer, "https://auth.openai.com");
    assert.deepEqual(identityForPeer(normalized, undefined), legacy);
});

test("invalid and expired claims cannot be displayed as verified", () => {
    for (const value of [null, { ...identity, version: 2 }, { ...identity, cli: { status: "unverified", product: "fake" } },
        { ...identity, account: { ...account, issuer: "http://id.example" } },
        { ...identity, account: { ...account, expiresAt: 999 } },
        { ...identity, account: { ...account, unexpected: true } },
        { cli: { status: "unverified" }, account: { provider: "unknown", subject: "x", expiresAt: 1000 } }]) {
        assert.equal(parseSessionIdentity(value, 999), undefined);
    }
});
