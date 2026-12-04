# Architecture

## Packages

```
@webmcp-gate/protocol   message types, constants, the connection string          (no dependencies)
        ▲        ▲
        │        └──────────────┐
@webmcp-gate/client       @webmcp-gate/server
runs in the page          the relay and the CLI (ws, MCP SDK, zod)
(connectBridge)
```

- **protocol** is the contract. The client and the server both depend on it, and neither depends on the other, so a page that installs the client does not pull in `ws`, the MCP SDK or zod.
- **client** ships two builds: `dist/index.mjs` (imports the protocol, for bundlers) and `dist/client.browser.mjs` (protocol bundled in, for a plain `<script type="module">`).
- **server** ships a library entry (`defineConfig`, the config types, the auth building blocks) and the `webmcp-gate` CLI as one self-contained bundle. That same bundle is copied into `plugins/claude/dist` and `plugins/codex/dist`, see [plugins.md](plugins.md).

The protocol can be implemented without the client package, see "Implementing a client" in [protocol.md](protocol.md).

## Auth

The relay has two legs, and each checks a caller in its own way. They are built to look alike, so a new way to check (a token, an identity provider) slots in without changing the rest.

```
agent ──(stdio)──▶ relay ◀──(WebSocket)── page
        process scheme            proof scheme
```

Every scheme answers the same questions:

| Concept | Name | `proof` (the page) | `process` (the agent over stdio) |
|---|---|---|---|
| What the caller presents | `Credential` | An HMAC proof of the pairing code | Nothing, whoever started the process |
| Checking it | `verify()` → `AuthResult` | Recompute the HMAC, compare, lock out after 5 failures a minute | Always succeeds |
| Who they are | `Principal` | `{ scheme: "proof", role: "provider", subject: <origin>, scopes: ["provide"] }` | `{ scheme: "process", role: "consumer", subject: <os user>, scopes: [read, call, upload] }` |
| Getting a new credential | `renew()` | none yet (`null`) | none (`null`) |
| Ending access | `revoke()` | Closes the page's connection | Nothing, access ends with the process |
| A refusal | `AuthFailure { code, reason }` | `bad_credential` or `locked`, shown as close code 4001 | n/a |

`Principal.expiresAt` is `Infinity` while a credential has no expiry of its own. A scheme that has nothing to renew returns `null` from `createRenewer()` instead of pretending, because for an identity-provider token the provider renews it, not us.

### The abstract factory

A scheme is an `AuthFactory`: it makes the related objects of one scheme together (`createVerifier`, `createRenewer`, `createRevoker`). `createAuth(scheme, transport, config)` is the single entry:

```ts
const proof = createAuth("proof", "websocket");     // AuthSuite { verifier, renewer, revoker }
const agent = createAuth("process", "stdio");
```

Rules the registry enforces:

- **There is no `none` scheme.** An unknown name throws, including `none`. Authentication can be swapped for another way of checking, never switched off.
- **A scheme is tied to the transports it is safe on.** `process` trusts whoever launched the process, so it is allowed on `stdio` only, and `createAuth("process", "http")` throws. A future HTTP adapter will be refused it at startup. `proof` is allowed on `websocket` only.

### Where the translation lives

The wire protocol is unchanged. `packages/server/src/auth/transports/ws.ts` holds the two small translations of the page leg: how a credential is read out of the `auth` message, and how a refusal becomes a close code. Verifying is async, so the relay handles one socket's messages strictly in order.

## Signatures are separate

Verifying a **signed tool list** (planned, see the [roadmap](roadmap.md)) asks a different question: not "who is calling" but "is this data what its owner published". So it will be its own interface, an `Attestor`, **not** a member of the auth factory. It will return the same `Result` and `Failure` shapes (`{ ok: true, ... } | { ok: false, failure: { code, reason } }`) so the two look alike without being forced into one factory.

## Calls and ordering

`call` and `attach_file` are **ordered**: a call waits for the earlier ordered calls in its lane and runs when they have ended. `read` is not, it is sent at once. A lane is one tab (`ordering: tab`, the default), one origin, or the whole relay.

- The time limit starts when the call is sent to the page, not when it was queued, so waiting does not use it up. (The approval check works the same way: `expiresAt` is set when the call is sent.)
- A call that ends with its result **known** (an answer, or an error the tool reported) lets the next one run.
- A call that **may have run** (timeout, cancel, the tab left) stops the calls behind it in the lane. They are refused with "this call was not sent". Running on could repeat or reorder an action that has already happened.
- A call cancelled while it waits is never sent, and its caller is told it did not run. A tab that leaves takes the calls that were waiting for it.
- At most 20 calls wait in a lane. The next one is refused.
- A lane exists only while it has a call running or waiting, so idle relays hold none.

Nothing orders calls across lanes, and nothing undoes a call when a later one fails.

