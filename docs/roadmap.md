# Roadmap

Plans, not features. None of this exists yet.

## v0.2

- An audit log: JSONL, metadata only, mode `0600`, `webmcp-gate logs`, and an optional `audit_tail` tool that is off by default.
- Token v2 for the `proof` scheme: a single-use pairing code, an access token that lives N minutes, and a rotating refresh token with reuse detection. The token is the key of the proof and is never sent as a bearer token on the WebSocket.

## v0.3

- An HTTP mode with OAuth 2.1 and Bearer tokens, per the MCP authorization spec: the relay is a resource server that validates tokens from an external identity provider (the SDK's `requireBearerAuth` and protected resource metadata). No authorization server of our own.
- A signed tool list: a manifest signed with Ed25519 or ES256, a `kid`, a short expiry, public keys pinned in the config, an optional `requireSigned`, and an `unverified` tier for tools that change at run time. We would provide `keygen`, `sign` and verification only, no signing server, with recipes for build-time and CI signing and KMS signing as a concept.
- A `document.modelContext` adapter with a console snippet.
- Multiple tabs, with an explicit tab id on every call.

## Not planned

Built-in CDP. Use `chrome-devtools-mcp` alongside.
