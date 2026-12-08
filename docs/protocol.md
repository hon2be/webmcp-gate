# Tab ↔ relay messages (version 1)

- Address: `ws://127.0.0.1:<port>/bridge` for `wgate1`, or `wss://127.0.0.1:<port>/bridge` for `wgates1`. TLS clients must validate the server certificate and IP SAN.
- A connection string expires after five minutes. Successful registration consumes it. Request the next string from the relay to add another tab.
- Approved tabs receive an `access` frame after welcome or renewal. After `renewAfterMs`, send `renew`, then sign the `renewChallenge` nonce using the pairing key and the protocol’s `renewalText` encoding. Return the hex signature in `renewProof`. A null delay means fresh pairing is required at the hard deadline.
- To connect, the `Origin` must be in the allowed list and the handshake below must finish within 5 seconds.
- **The pairing code is never sent.** A proof is `HMAC-SHA256(code, "<relay|tab>:<first nonce>:<second nonce>")` in hex.

| Direction | Message | Meaning |
|---|---|---|
| tab → relay | `{ type: "hello", protocol: 1, nonce, title, url, kind?, label? }` | First message. `kind` and `label` are optional, see [Tab manifest](#tab-manifest) |
| relay → tab | `{ type: "challenge", nonce, proof }` | The relay proves first (`relay:tab:relay`). If it's wrong, the tab hangs up |
| tab → relay | `{ type: "auth", proof }` | The tab's proof (`tab:relay:tab`) |
| relay → tab | `{ type: "welcome", protocol: 1 }` | Accepted. The tab ignores any `call` before this |
| tab → relay | `{ type: "tools", tools: [{ name, description, inputSchema?, annotations? }] }` | The **full** current tool list (sent again on every change) |
| relay → tab | `{ type: "call", id, name, input, expiresAt }` | Run a tool. The tab must not run it after `expiresAt` (ms) |
| tab → relay | `{ type: "check", id }` | After a person approved: is this call still awaited? |
| relay → tab | `{ type: "checked", id, ok }` | If `ok` is false the tab must not run it |
| relay → tab | `{ type: "cancel", id }` | Cancel |
| tab → relay | `{ type: "result", id, result?, error? }` | Result. `result.ok === false` reaches the agent as an error |

The tab **does not reconnect.** If the connection drops, the user connects again.

| Close code | Meaning |
|---|---|
| 4001 | Wrong proof, or locked: too many wrong proofs, or too many `hello` messages in a minute |
| 4002 | Protocol version mismatch |
| 4003 | Another tab connected |
| 4004 | Malformed message (`kind` or `label` that is not a string is one) |
| 4005 | Manifest refused: `kind` or `label` has the wrong shape, `kind` is not in the relay's `kinds`, or the `label` is taken. Sent only after the proof, so a page without the code learns nothing about the relay's config |

The connection string pasted into the page is `wgate1.<port>.<code>` (the `1` is the protocol version). The code is 20 characters from `0-9 A-Z` without `I L O U`, in four groups of five: `XXXXX-XXXXX-XXXXX-XXXXX` (about 100 bits). Before the first release the code was 12 characters in three groups of four; the format changed while the protocol was still unreleased, so the version stays 1.

**The relay hands out its proof sparingly.** It sends a `challenge` to at most 30 `hello` messages per minute. The 31st gets close code 4001 (`locked`) and no `challenge`. A wrong `auth` proof still counts toward the existing lockout of 5 per minute. A client that connects once is never affected, and one that has to retry should wait.

## Tab manifest

What the agent knows about a tab, and who vouches for it:

| Field | Set by | Rule |
|---|---|---|
| `id` | the relay | A new UUID for every connection, never repeated while the relay runs, and different from the ids of other relays. The page is not told its id |
| `origin` | the relay | The `Origin` header of the socket. A page can't fake it |
| `kind` | the page, in `hello` | Optional. `^[a-z][a-z0-9-]{0,31}$`. If the relay's config lists `kinds`, a tab must declare one of them |
| `label` | the page, in `hello` | Optional. Same pattern. Unique among the tabs of one relay, a second tab with a taken label is refused (4005). The label is free again once its tab has left |
| `title`, `url` | the page, in `hello` | Reported as they are, nothing checks them. Don't treat them as who the page is |

The agent passes `tab` as an id or a label. An id is 36 characters and a label at most 32, so the two can never name different tabs. `kind` and `label` are claims of a page that already proved the code. They tell tabs apart, they don't grant anything.

**A label can move.** Once its tab has left, another page may take the label (a reload does exactly that), and `tab: "editor"` then means the new page. An id never moves: it stays with the one connection and fails with "No tab" once that is gone. The built-in tools settle a label to an id once per call, so a call can't end up on a different page than the one they looked at. `search` names tabs by id and shows the label next to it. Check `origin` in `status` before acting on a label, and use the id in anything that has to stay on one page.

## Tool annotations

`annotations.readOnlyHint === true` is what lets the agent run a tab tool with `read`. Anything else needs `call`. `consequentialHint` and `untrustedContentHint` are passed through for your page's own use.

## Tab approval and signing proof

With tab approval enabled, the relay adds `tabKeyOrigin` to `challenge` using the Origin from the WebSocket request. After verifying the relay proof, the tab generates a fresh ECDSA P-256 key pair and encodes the SPKI public key as standard base64. The private key is non-extractable.

The tab proof covers the UTF-8 encoding of the compact JSON array `["webmcp-gate/tab-pairing", 1, origin, relayNonce, tabNonce, publicKey]`. The tab sends `auth` with the HMAC-SHA256 of that text as `proof`, the base64 `publicKey`, and the ECDSA-SHA256 `signature` as lowercase hex in IEEE P1363 format. The relay checks both proofs before sending `pairingPending` with the six-digit confirmation number. It sends `welcome` only after user approval.

## Implementing a client

You don't have to use `@webmcp-gate/client`. Any page code that speaks this protocol works, and `test/independent-client.mjs` is a client of under 70 lines written only from this document (it uses nothing but `ws` and `node:crypto`) that the end-to-end tests run against the real relay. The relay can't enforce what a client does, so **these are the client's duties**, and they are what the security of the connection rests on.

A client MUST:

1. Send `hello` first, with `protocol: 1` and a fresh random `nonce` (at least 128 bits) per connection.
2. **Verify the relay's proof in `challenge` before sending anything else.** The expected value is `HMAC-SHA256(code, "relay:<your nonce>:<relay nonce>")` in hex. If it differs, close the socket and send nothing (no `auth`, no `tools`): the program on the port does not know the code and may be posing as the relay.
3. Only then send `auth` with `HMAC-SHA256(code, "tab:<relay nonce>:<your nonce>")`.
4. **Ignore every `call` until `welcome` has arrived**, and only trust `welcome` after the relay's proof checked out.
5. Send `tools` with the **full** list after `welcome`, and again after every change.
6. **Not run a call after `expiresAt`** (milliseconds since the epoch). A blocking dialog stops timers, so compare against the clock when you resume, not only against a timer.
7. For anything that needs a person's approval: ask the person, **then send `check { id }` and run the tool only if `checked.ok` is true.** If `checked` doesn't come back in a few seconds, don't run it.
8. Stop a running call on `cancel`.
9. **Never send the code**, and **never reconnect by itself.** After a close, the user connects again with a fresh string.
10. Report a failure as `{ ok: false, error }` in `result.result`, or as `result.error`.

### Test vector

Use this to check your HMAC and your message text. The proofs below were produced by running the relay's implementation, and the test suite checks them against a plain HMAC as well (`test/conformance.test.mjs`).

| Item | Value |
|---|---|
| code | `7K3M9-XQ2A4-BDHP5-WNVY6` |
| tab nonce | `00112233445566778899aabbccddeeff` |
| relay nonce | `ffeeddccbbaa99887766554433221100` |
| relay proof text | `relay:00112233445566778899aabbccddeeff:ffeeddccbbaa99887766554433221100` |
| relay proof | `a890d07e07c2e190a03a7361c60153931d56b5b00358e587e1e8dad4e22fdb99` |
| tab proof text | `tab:ffeeddccbbaa99887766554433221100:00112233445566778899aabbccddeeff` |
| tab proof | `14069d4788a7f47d9cdce8ea7411d2d036c2fce9fe96ab57fd15fbaa26255856` |

The key is the code as UTF-8 text, dashes included. The hex is lower case.

Browsers only offer `crypto.subtle` on https pages and on `localhost`. On a plain `http` page from another host you have to bring your own HMAC-SHA256.

## Session identity v1

A browser implementing this extension sends `identityVersion: 1` in its
`hello`. The relay can include `identity` in `pairingPending`; the same
versioned object is available to the MCP host in `status.identity`. Identity
is optional. A peer MUST use an authenticated transport before displaying
these claims and trust the selected relay to perform the checks below.

```json
{
  "version": 1,
  "cli": {
    "status": "verified",
    "publisher": "https://anthropic.com",
    "product": "claude-code",
    "method": "macos-signed-stdio-peer"
  },
  "account": {
    "issuer": "https://login.example.org",
    "provider": "login.example.org",
    "subject": "user-123",
    "expiresAt": 2000000000000
  }
}
```

The example combines two independent authorities. The publisher signed the CLI;
the account issuer authenticated a user for the relay session.

| Field | Wire contract |
| --- | --- |
| `cli` | Always present. Send exactly `{"status":"unverified"}` when the CLI product and live connection could not both be verified. A deployment requiring CLI verification must refuse the connection. |
| `cli.publisher` | HTTPS identifier of the verified publisher. Derive it from a trusted signing policy mapping after checking the live peer. |
| `cli.product`, `cli.method` | Stable identifiers scoped to the publisher, 1–128 lowercase ASCII letters, digits, dots, underscores or hyphens. Start with a letter or digit. Document the evidence the method checks. A client enforcing a particular method must explicitly recognize the publisher and method. |
| `account` | Omit when no current account proof exists. A relay requiring an account must refuse pairing without proof. |
| `account.issuer`, `account.subject` | The exact trusted issuer identifier and case-sensitive subject together identify the account. An issuer is an HTTPS URL without credentials, query or fragment. Subject is 1–255 visible, non-space ASCII characters. |
| `account.provider`, `account.expiresAt` | Display label (1–253 visible, non-space ASCII characters) and expiry (integer Unix milliseconds). Use the issuer for trust decisions. Discard expired claims. |

An OIDC adapter MUST verify the ID token signature against the configured issuer's
keys, exact issuer, client audience, authorized party when applicable, nonce and
validity for this transaction. A CLI verifier MUST bind publisher evidence to the
process that owns this connection. Never accept a tab-supplied claim or infer an
account from a signed CLI. Credentials, authorization codes and identity tokens
must stay out of the wire claims.

Use the exported `parseSessionIdentity` for the v1 field and type checks. Reject
malformed, expired or unknown-version evidence before displaying it. Omitted
identity allows ordinary pairing unless the application requires identity.
For an unversioned hello, the relay may send the original Codex/Claude Code and
OpenAI-only identity shape when it can represent all claims exactly. Otherwise
omit identity. An unsupported explicitly requested version receives no identity.
A v1 implementation must never relabel a new issuer as a legacy provider.

### Provider support

| Provider | Signed CLI peer | Account sign-in for this relay |
| --- | --- | --- |
| OpenAI | Codex on macOS | Registered public Sign in with ChatGPT client |
| Anthropic | Claude Code on macOS | No supported identity-only integration established. Claude Platform Linked billing authorizes organizational billing. |
| Other providers | Implement and document a connection-bound verification method | Configure a compatible public OIDC client or implement an account provider satisfying the claim contract |

See [Anthropic's Linked billing registration](https://platform.claude.com/docs/en/manage-claude/oauth-apps/linked-billing/set-up-your-app)
and [OpenAI's ID token verification](https://developers.openai.com/siwc/website).

### Job identity and write recovery

A job represents one intended operation. A workflow that needs recovery MUST allocate
and persist a unique opaque `jobId` before its first MCP `call` (a UUID is recommended).
Pass it alongside `name`, `tab` and `input`. Reuse it for an authorized attempt at
the same operation. Allocate a new ID for a separately approved operation, even
when its arguments match. Accepted IDs are 1–128 ASCII letters, digits, underscores
or hyphens, compared case-sensitively. When omitted, the relay assigns a fresh UUID
for this invocation. A second invocation without an ID starts a new job.

For every dispatched call the relay computes `jobHash` as lowercase hexadecimal
SHA-256 of the UTF-8 bytes of the literal prefix `webmcp-gate/job/v1:` followed
immediately by the job ID. The wire call ID and deadline belong to the individual
attempt and do not contribute to the digest. The relay sends the digest as a
top-level call field. A tab tool can forward its execution context's `jobHash` to
its backend independently of the tool input. Older relays may omit this field.

The backend owns the final idempotency policy. For a refund, one possible unique
record key is the tuple (authenticated merchant, refund operation, jobHash).
Bind the record to the original order, amount and currency. Reject conflicting
parameters for the same key. Atomically claim the key before issuing a refund,
return the recorded result for a completed duplicate, and reconcile a pending
refund with the payment provider before another attempt. Propagate a stable
provider key if supported. Retain records throughout the supported recovery
window. A job hash is a reference and carries no authorization.

A dispatched call that loses its reply can already have committed. The relay
reports an MCP error with structured fields `status: "unknown"`, `jobHash`,
and `retryable: false` when it can still reply to the caller. The agent MUST
stop automatic retries and reconcile against authoritative state. Cancellation
cannot roll back an external effect. Ordered calls still waiting behind an
unknown outcome are refused before dispatch.
