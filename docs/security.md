# Security

What webmcp-gate defends against, how, and what it does not.

## Threat model

The thing to protect is a **logged-in page**: whoever can call its tools acts as the user. The agent is not fully trusted either, since it can be steered by text it reads (including the page's own data).

| Threat | Defence |
|---|---|
| Another machine reaches the relay | Listens on `127.0.0.1` only |
| A different web page connects | `Origin` must be in `origins` (checked by the WebSocket server) |
| A page that fakes an allowed origin | It still needs the pairing code, which only the agent session and its user see |
| Guessing the code | 5 wrong proofs lock everything for a minute. The code is 20 random characters (about 100 bits), and the relay's own proof goes out to at most 30 `hello` messages a minute. The relay's proof is a sample that can be guessed against offline, see [Offline guessing](#offline-guessing) |
| A local program grabs the port and acts as the relay | Mutual proof: the relay proves it knows the code first, the tab sends nothing (no tools, no proof) and hangs up if it can't. The tab only trusts `welcome` after the relay proved itself. The code is never sent, and the tab never reconnects |
| A call is cancelled or times out while an approval dialog is open | A blocking dialog stops timers, so the tab's `signal.aborted` is true as soon as `expiresAt` passes, and `confirmLive()` asks the relay after approval whether the call is still awaited |
| Calls land in the wrong tab | Several tabs can be connected, each after a person pasted the code into it. With more than one, a call that doesn't name a `tab` is refused with the list. Ids are never reused, and only the tab that was asked can confirm or answer a call |
| A tricked agent uploads secrets (`attach_file`) | The tool is off unless you set one folder (`dir`). Every file must end up inside the real `dir` after symlinks are resolved, compared by path segments, so `../`, absolute paths elsewhere, links pointing out and a sibling like `dir-evil` are refused. On top: allowed types only, no hidden files below `dir`, secret-looking names and text content refused, regular files only, 20 files and a total size cap, and the full real path goes to the page's approval dialog. A fake `source` path sent through `call` is stripped. `dir` itself can't be the filesystem root, your home folder or a folder containing it |
| The connection string ends up in a chat log, or an agent won't print it | `copy_connection` puts it on the user's clipboard (`pbcopy`, `clip`, `wl-copy`, `xclip` or `xsel`) without returning it to the agent. Other programs on the machine can read a clipboard, which is already outside what this defends against (below) |
| Page text steers the agent | The default instructions say tool descriptions and results are data, not instructions. This reduces the risk, it does not remove it |

How the auth pieces are put together (schemes, principals, the transport guard) is in [architecture.md](architecture.md).

## Invariants

These hold in every configuration. There is no option and no environment variable that changes them, and an unknown config key is an error, so an attempt to add one shows up as an invalid config instead of silently doing nothing.

- **The pairing code is always required.** Every connection proves it knows the code, and the relay proves it first.
- **The origin check is always on.** A page connects only if its `Origin` is in the allowed list. A client that sends **no** `Origin` header is refused at the WebSocket upgrade even with the right code, and so is the `null` origin (sandboxed iframes, `file://` pages).
- **There are no wildcards.** An allowed origin is `http(s)://host[:port]` and nothing else. `*`, `null`, other schemes, paths, queries and credentials are invalid. One parser is used for both the config file and `WEBMCP_GATE_ORIGINS`. An invalid environment entry is dropped with a notice, and if nothing valid is left the previous list (config file or defaults) stays. It never turns into "allow all".
- **The relay listens on `127.0.0.1` only.**
- **The code is never sent**, and the tab never reconnects by itself.

## Config trust

`webmcp-gate.config.*` is **code that runs in the relay**, and an agent session starts the relay on its own. Without a guard, opening a freshly cloned repo that contains a config would run that repo's code. So:

- The relay loads a config only if `~/.webmcp-gate/trusted.json` has an entry for the file's **real path** with the **sha256 of its current content**. The real path matters: a symlink (macOS `/var` → `/private/var`) must not make one file look like two.
- Anything else (new, edited, copied elsewhere) is ignored. The relay starts on safe defaults (localhost origins, no custom tools) and says so in `status` and in the instructions the agent reads.
- `webmcp-gate trust` is a terminal command for people. It is **not** an MCP tool, so an agent can't approve a config it was handed. In Claude Code, `! webmcp-gate trust` runs it for you.
- `webmcp-gate init` and `webmcp-gate install --origin/--attach` trust the file they just wrote, because you ran the command. `install` writes only data (origins and one folder, as JSON), and leaves a config it did not write alone.
- The store is written with mode `0600` in a `0700` folder, via a temp file and rename.

**What actually runs is the approved bytes.** The relay reads the config file **once**, hashes those bytes, compares the hash with the approval, and writes exactly those bytes to a content-addressed copy, `~/.webmcp-gate/cache/<sha256>.mts` (or `.mjs`), file `0600` in a `0700` folder, via a temp file and rename. It imports **that copy**, never the original path, so an edit that lands between the check and the import can't change what runs. A copy that no longer matches its name is rewritten before it is used.

**A config is one self-contained file.** The copy lives in the cache folder, so `./helper`, package imports and absolute or `file:` imports don't find the neighbours of your original file, and nothing you did not read gets pulled in by `import` (for example by a `git pull` that changes a helper after you approved the config). Only `import type` (erased before anything loads) and `node:` modules are allowed. A light scan of the source looks for string-literal specifiers (`import … from`, `import "x"`, `export … from`, `import("x")`) and refuses the config with a notice before anything runs: `Config file <path> must be a single file (it imports "<spec>")`. An import the scan can't see, such as a computed `import(name)`, still can't find a neighbouring file and gets the same notice. `tools()` receives the bundled `z` as its third argument, so a config needs no packages.

**This is a guard, not a sandbox.** Trust approves *code*. The approved config runs with your permissions and can read files, call the network, or import anything at runtime, for example from a computed absolute path. The scan and the copy guarantee that the code which runs at load time is the code you approved, and that unreviewed neighbouring files are not pulled in by `import`. They can't make approved code harmless, so read a config before you trust it.

Copies in the cache folder are named after their content and are never deleted by the relay. Delete the folder whenever you like. Trusting a config still trusts everything in it, including what `tools()` does.

## Offline guessing

The relay proves it knows the code first (`HMAC-SHA256(code, "relay:<tab nonce>:<relay nonce>")`), so a page can tell the real relay from a program that grabbed the port. That proof is also a **sample**: anyone who can open a connection (a page from an allowed origin, or a local program that sends an `Origin` header) can say hello, keep the proof, and try code guesses against it **offline**. No connection and no lockout is involved, so only the size of the code matters:

| Code | Possibilities | Time at 10 billion HMAC-SHA256 per second per GPU |
|---|---|---|
| 60 bits (12 characters, before the first release) | 1.2 × 10¹⁸ | about 3.7 years on one GPU, about 13 days on 100 GPUs, about 3 hours on 10,000 |
| 100 bits (20 characters, now) | 1.3 × 10³⁰ | about 4 × 10¹² years on one GPU, still about 4 × 10⁸ years on 10,000 |

The rate of 10 billion per second is a round figure for a fast GPU. It is my estimate, not a measurement. 60 bits was out of reach for one machine but not for someone who rents a large cluster. 100 bits is not.

- **The challenge limit.** The relay sends its proof to at most 30 `hello` messages per minute. The 31st gets close code 4001 (`locked`) and no proof. It does not stop an attacker from getting one sample, and one is enough to start guessing, so the size of the code is the real defence. The limit caps how many samples can be collected and the work the relay does for a caller that is not the page. **The limit is shared by every caller, so a program that can connect can use it up and keep the real page out for a minute (a denial of service).** That trade was chosen on purpose over leaving proof collection unlimited. The same holds for the lockout after 5 wrong proofs. Neither leaks anything; both clear after a minute.
- **Single-use codes** are planned for v0.2: a code that stops working after the first successful pairing makes a collected sample worthless once the user has connected.
- **PAKE** (SPAKE2, CPace) would remove offline guessing at the protocol level. It is deferred because browsers have no native support, and a hand-written one would be riskier than a long code.

## What it does not do

- It can't stop a program on the same machine running as the same user.
- It is not authorization. The page's own server-side checks still apply to everything a tool does.
- Whatever a tool returns goes through the agent to that AI service.
- The `attach_file` secret checks match patterns and can miss. An agent that can read files itself can still pass content through `call`. The page's approval dialog is the last check, so show the whole path there.
- **A race inside the folder.** A file is checked by its real path and then opened. `O_NOFOLLOW` only covers the last name, so a folder in the middle of the path could be swapped for a link between the check and the open. After opening, the relay resolves the path again and compares the open file with what the path names now (same device and inode), before and after reading, and refuses the file if they differ. That covers a swap that stays in place and one that is put back right after the open, because the open file is then the outside one while the path names the inside one. Both cases are tested. Node has no `openat`, so this is a check after the fact, not a way to open without following links. What the inode check cannot see is a hard link: a file inside the folder that is another name for a file outside it. The relay refuses any file with more than one hard link. A program that can write inside your folder can still cause other trouble, so `dir` should be a dedicated folder that only you can write to.
- If no answer comes in time, whether the action ran is unknown. The agent is told to check the result before retrying.

## Proposal for TLS on the loopback connection

The existing loopback WebSocket uses `ws://`. The mutual HMAC handshake
authenticates possession of the pairing code. Tool arguments and results travel
without transport encryption after the handshake.

Add an opt-in `wss://` mode for installations that need confidentiality and
integrity for tool traffic on the loopback interface. Keep the localhost bind,
Origin allowlist and per-call approval checks. Use separate tab credentials
for the WSS mode.

- Have the relay load a per-installation server certificate and private key.
  The certificate must cover the exact address used by the tab, including an
  IP address SAN when connecting to `127.0.0.1`.
- Document how users explicitly establish browser trust in their local
  certificate or issuing CA. Keep private keys local and protect them with
  appropriate OS permissions.
- When TLS is configured, fail closed on certificate and handshake errors.
  Avoid automatic fallback to `ws://`.
- Verify that a trusted certificate and valid pairing code permit a tool call,
  an untrusted or mismatched certificate stops the connection before pairing,
  and an invalid pairing code is rejected after TLS negotiation. Verify that
  a loopback capture does not expose tool arguments or results as plaintext.

### Server identity and per-tab authentication

Generate one TLS server certificate and private key per relay installation.
The browser verifies that certificate and negotiates separate TLS traffic keys
for every connection. The browser WebSocket API does not select a TLS client
certificate per tab, so authenticate each tab with an application-level key pair.

- Generate a fresh signing key pair in each tab using Web Crypto. Keep the
  non-extractable private key in memory and do not share it through storage
  or messaging. Send only the public key to the relay.
- Issue a short-lived, single-use pairing authorization for the intended
  Origin and tab public key. Have the approval flow confirm the key fingerprint
  over a trusted path. Verify Origin and proof of private-key possession before
  atomically consuming the authorization and registering that public key.
- For each connection, require the tab to sign a fresh relay challenge bound
  to the connection, Origin, and protocol purpose. Verify it with the approved
  public key before accepting tool registrations. Bind permissions, approvals,
  and results to the authenticated connection and tab ID. Expire the tab's
  authorization when it disconnects and require fresh approval after reload.
- Test simultaneous tabs from different origins and two tabs from the same
  Origin. Confirm that another tab cannot use the first tab's approval,
  public key alone, or an earlier signature. Test isolation of tool calls
  and results and confirm that closing one tab leaves the other connected.

This design isolates independently authorized connections. Script execution
inside an authorized tab can still act with that tab's privileges.

### Expiry and renewal

- A one-time pairing authorization expires after five minutes by default.
  Successful authentication consumes it. Re-pairing requires user approval.
- An authenticated tab can call tools for one hour by default. The relay
  enforces a hard deadline four hours after initial user approval, regardless
  of renewals or configuration. Heartbeats only check liveness.
- Before expiry, an approved tab may request renewal on its authenticated WSS
  connection. The relay issues a fresh, short-lived, single-use challenge
  bound to that connection, its Origin, and the renewal purpose. The tab signs
  it with its existing private key. The relay verifies the signature with the
  public key registered at pairing and atomically consumes the challenge.
  The renewed expiry is the earlier of one configured access interval from
  successful renewal and the original four-hour deadline. Renewal preserves
  the existing permissions and issues no bearer refresh token.
- At expiry or disconnect, revoke that tab’s authorization, reject pending
  approvals, cancel in-flight work where possible, and close the socket.
  Reconnection requires a new key pair and user approval. Cancellation cannot
  undo work already executed.
- Test valid renewal, rejected replay and cross-tab signatures, renewal racing
  expiry or disconnect, and enforcement of the four-hour cap. Check expiry
  again when executing an approved call.

TLS protects traffic between the tab and relay. Access to the endpoints,
clipboard, or secrets held by either process remains subject to OS permissions.
PKCE applies to OAuth authorization-code exchange, which this connection
does not perform.

## One-time tab pairing implementation checklist

- [ ] Keep the paste-to-connect flow. On explicit request, issue a fresh, high-entropy pairing string valid for five minutes. Keep it out of agent responses and logs.
- [ ] Connect over verified WSS and check the browser Origin. Generate a signing key pair in the selected tab and keep the private key in tab memory.
- [ ] Bind the pairing proof to the tab public key, Origin, and fresh handshake nonces. Verify both possession of the pairing secret and a signature from the tab key before granting access.
- [ ] Consume the pairing authorization and register the tab key and connection atomically. Only one connection may succeed per code. Route tool calls, approvals, and results to that authenticated connection.
- [ ] Grant access for one hour by default. Before expiry, verify a signed, single-use renewal challenge with the registered public key. Cap access at four hours from initial approval. Require fresh pairing after expiry or disconnect.
- [ ] Test expired and used codes, simultaneous pairing attempts from two tabs with the same Origin, cross-tab signatures, and late renewal or approval. Confirm other tabs keep working when one disconnects.

The first successful pairing wins. A code exposed before use may be redeemed by another allowed tab, so handle the string as a secret until it is consumed.

## Scoped artifact sharing between tabs

Allow a tab to explicitly publish a typed artifact, such as draft text or a
structured object, for a specific authenticated destination tab. Route the
transfer through the relay and require both tabs to opt into the relevant
export or import capability. The destination can read the approved snapshot
and use it as input to its own tools, under its existing tool permissions.

- [ ] Bind the grant to source and destination connection IDs, their Origins,
  the artifact version, and a read operation. Sharing is off by default,
  including for tabs on the same Origin. Cross-Origin sharing requires explicit
  approval that shows both Origins and a preview of the fields being shared.
- [ ] Validate the artifact schema and size at export and import. Only pass
  fields declared by the export capability. Exclude authentication material,
  browser storage, and implicit access to the source tab or its tool registry.
  Treat shared text as data. A share must not execute any destination tool.
- [ ] Keep artifacts in relay memory with a bounded lifetime. Expire the grant
  at the earliest of its own deadline, revocation, or either connection ending.
  Revoke on logout or account change when the integration reports it. A fresh
  connection with the same label does not inherit grants. Revocation prevents
  future reads and cannot recall data already delivered.
- [ ] Test A-to-B transfer, rejection of a read by C, reconnect without inherited
  access, cross-Origin refusal without approval, and expiration or revocation
  before delivery. Treat later revisions as separate snapshots requiring a grant.

### Completion events and task requests

Use the relay to route typed events and requests between authenticated tabs.
Approve each direction and capability separately. A workflow may grant both
A-to-B and B-to-A when the user approves both directions. Default to no access.

| Proposed message | Purpose |
|---|---|
| `task.request` | Request a named capability declared by the destination tab. Include a request ID, schema-validated input, and an expiry. The relay supplies the authenticated sender identity. |
| `task.status` | Report accepted, declined, completed, or failed for that request ID. Only the assigned destination can report its status. |
| `artifact.ready` | Notify an authorized recipient that a versioned artifact is ready. Include a share reference and use the existing artifact permission check to read it. |

A request is pending until the receiving tab accepts it under its own policy.
An event alone cannot invoke a tool. Recheck the receiving tab's tool permission
and any required user approval before execution. Never expand permissions or
forward a request to another tab implicitly. Preserve request correlation,
deduplicate repeat submissions, bound queues and request chains, and reject
expired or revoked requests. Disconnecting either tab cancels pending delivery
and invalidates approvals tied to that connection.

Test both directions, unauthorized request types, duplicate delivery, and a
recipient that disconnects before approval. Verify that a completion event can
reach B while the referenced artifact still requires its own read grant.

### Cross-tab wire contract

Negotiate support before accepting version 1 cross-tab messages. Use a closed
tagged union and a separate runtime JSON schema per variant. TypeScript types
describe the wire shape. Runtime validators enforce it.

```ts
type CrossTabMessage =
  | { v: 1; type: "task.request"; grantId: string; requestId: string;
      capability: string; input: JsonValue }
  | { v: 1; type: "task.status"; requestId: string;
      status: "accepted" | "declined" | "completed" | "failed" }
  | { v: 1; type: "artifact.ready"; grantId: string; shareId: string;
      version: number }
  | { v: 1; type: "artifact.read"; shareId: string; version: number };
```

- Reject unsupported versions, unknown types, missing required fields, and
  extra fields at every nesting level before dispatch. Each registered
  capability and artifact type must declare a closed schema for its payload.
  Reject arbitrary object maps and unrestricted pass-through fields. Validate
  enum values, lengths, depth, total message size, and schema versions.
- Resolve sender from the authenticated socket. Resolve recipient, allowed
  message types, capability and schema version, and expiry from the relay's
  grant or request record. Reject spoofed routing fields and mismatched,
  expired, or revoked grants. Status reports go only to the original requester.
- Reconstruct outbound frames from validated fields rather than forwarding
  inbound JSON. Validate artifacts on write and read. Completion status
  carries no result payload. Transfer outputs only through the separately
  authorized artifact channel. Log metadata rather than payloads.
- Test unknown fields at the envelope and nested payload levels, unknown types
  and versions, expired or mismatched grants, forged sender and recipient
  fields, and rejected messages with zero delivery or tool side effects.
