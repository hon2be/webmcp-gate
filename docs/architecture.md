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

### The agent and relay trust boundary

In the local setup, the MCP host starts the relay and connects to it through the child process's stdin and stdout. Access follows control of those pipes and the permissions of the OS user running the relay. The process scheme does not establish a cryptographic identity for the agent. Giving the agent a key pair would require a separate trust mechanism to verify that key.

The two key pairs discussed in the WSS and per-tab pairing proposals serve the browser-facing connection. The relay presents its TLS server certificate to the browser. Each tab proves possession of its own signing key. The MCP host presents the pairing prompt to the user over the existing local MCP session.

A remote MCP transport would need TLS, independent consumer authentication, and authorization for reads, calls, and uploads. The stdio process scheme is unavailable on network transports. A remote design could use client key pairs with mTLS or use a different authentication scheme, depending on how the deployment establishes identity and revokes access.

## Signatures are separate

Verifying a **signed tool list** (planned, see the [roadmap](roadmap.md)) asks a different question: not "who is calling" but "is this data what its owner published". So it will be its own interface, an `Attestor`, **not** a member of the auth factory. It will return the same `Result` and `Failure` shapes (`{ ok: true, ... } | { ok: false, failure: { code, reason } }`) so the two look alike without being forced into one factory.

## Inside the relay

One relay process per agent session. It holds the connections of that session's tabs and nothing else:

```
agent window ──stdio (MCP)──▶ ┌─ relay process
                              │ McpServer   status · search · describe · read · call · …
                              │ TabLink
                              │   proof      the pairing code (one per process), lockout counters
                              │   ws server  127.0.0.1:<port>
                              │   connected  Map<UUID, Tab>        grows with the tabs (20 at most)
                              │     Tab { id         UUID made by the relay, the page never learns it
                              │           socket     this tab's own WebSocket
                              │           origin     what the relay saw on the socket
                              │           kind label title url   claims of the page
                              │           tools      Map<name, TabTool>   the largest part
                              │           principal  who the page proved to be }
                              │   pending    Map<call id, Pending>   calls sent and not answered yet
                              │   lanes      Map<key, Lane>          only while a call runs or waits
                              └────────────────────────────────────────────────────
                                        ▲               ▲               ▲
                                      tab A           tab B           tab C        one socket each
```

- **The process count follows the agent sessions, not the tabs.** A tab adds a socket and a `Tab` to this process.
- **Shared by all tabs of a relay:** the pairing code and its rate limits (a tab that keeps sending `hello` can slow down the others' new connections, on purpose), the config, the `connected` map, `pending`, and `lanes`.
- **Per tab:** everything inside `Tab`. Frames of one socket are handled one at a time in order, so a `result` sent right behind `auth` is never read before the proof is judged. Sockets don't share that chain.
- **State of the pages is not here.** Cookies, storage and the backend are shared by the browser and the app, the relay can't see them.

What a leaving tab frees, and when:

| Held by the tab | Freed |
|---|---|
| its `connected` entry and its label | when its socket closes (`dropTab`). The label is free again at that moment |
| the heartbeat timer | at close |
| the hello timer | when the proof passes, or at close |
| its calls in `pending` | at close: the timer is cleared, the caller's abort listener is taken off, the caller is told the outcome is unknown |
| its calls waiting in a lane | at close, refused as not sent |

`test/tabCleanup.test.mjs` joins and leaves 25 times with the same label and checks that `stats()` is back to zero. Worst-case memory is 20 tabs, each with up to 5,000 tools sent in messages of up to 20 MB. That bound is on paper, it has not been measured.

## A tab's messages

```
tab                                              relay
 │── hello {nonce, title, url, kind?, label?} ──▶│ checks the shape, starts a 5 s hello timer
 │◀──────────────── challenge {nonce, relay proof}│ the relay proves it knows the code first
 │── auth {tab proof} ──────────────────────────▶│ proof wrong → close 4001
 │                                               │ over 20 tabs, kind or label refused → close 4005
 │                                               │ ★ the Tab is created here, with its UUID
 │◀───────────────────────────────────── welcome │ heartbeat every 30 s
 │── tools [the full list] ─────────────────────▶│ replaces the tab's tool map as a whole
 │◀── call {id, name, input, expiresAt} ─────────│ pending[id] is made, the time limit starts
 │── check {id} ────────────────────────────────▶│ is pending[id] this tab's, and not expired?
 │◀── checked {id, ok} ──────────────────────────│
 │── result {id, result | error} ───────────────▶│ taken only if pending[id] is this tab's
 │◀── cancel {id} ───────────────────────────────│ on timeout or cancel
```

## Calls and ordering

`call` and `attach_file` are **ordered**: a call waits for the earlier ordered calls in its lane and runs when they have ended. `read` is not, it is sent at once. A lane is one tab (`ordering: tab`, the default), one origin, or the whole relay.

- The time limit starts when the call is sent to the page, not when it was queued, so waiting does not use it up. (The approval check works the same way: `expiresAt` is set when the call is sent.)
- A call that ends with its result **known** (an answer, or an error the tool reported) lets the next one run.
- A call that **may have run** (timeout, cancel, the tab left) stops the calls behind it in the lane. They are refused with "this call was not sent". Running on could repeat or reorder an action that has already happened.
- A call cancelled while it waits is never sent, and its caller is told it did not run. A tab that leaves takes the calls that were waiting for it.
- At most 20 calls wait in a lane. The next one is refused.
- A lane exists only while it has a call running or waiting, so idle relays hold none.

```
call (ordered) ─▶ is its lane busy?
                    │ no                          │ yes
                    ▼                             ▼
                 send to the tab            lane.queue  (20 at most, nothing sent yet)
                 pending[id], limit starts           │ the call ahead has ended
                    ▲                                │
                    └────────────────────────────────┘
call that may have run (timeout, cancel, tab left)  →  the calls behind it are refused as not sent
call that ended with a known result or tool error   →  the next one is sent
read                                                →  never queued, sent at once
```

Nothing orders calls across lanes, and nothing undoes a call when a later one fails.

