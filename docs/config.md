# Config reference

File: `webmcp-gate.config.ts`, `.mts`, `.js` or `.mjs`, default export. The relay searches from its working directory upwards and uses the first match. `WEBMCP_GATE_CONFIG=<path>` picks a file instead. The file must be approved with `webmcp-gate trust` first, see [security.md](security.md).

`.ts` files are read with Node's built-in type stripping, so they need **Node 22.18 or newer** (older Node: use `.mjs`) and can only use syntax that strips cleanly (no `enum`, no `namespace`). `satisfies Config` is fine.

A config must be **one self-contained file**. It may use `import type` (erased before anything loads, e.g. `import type { Config } from "@webmcp-gate/server"`) and `node:` modules, nothing else. The relay runs a verified copy of exactly the bytes you approved from its cache folder, so `./helper`, packages (`zod`, or `@webmcp-gate/server` as a value) and absolute or `file:` paths can't be loaded, and the config is refused with a notice that names the import. Put the code in the config or in a `tools()` handler, and use the `z` that `tools()` gets as its third argument. `defineConfig` from `@webmcp-gate/server` is for code that builds a bridge itself, a config file uses `satisfies Config` instead. Why: [security.md](security.md#config-trust).

Unknown keys are an error, so a typo doesn't silently do nothing. A problem in the config never stops the relay: it starts on defaults and `status` (and the agent's instructions) say what was wrong.

| Field | Type | Default | Meaning |
|---|---|---|---|
| `name` | string, 1-30 of `A-Za-z0-9_-` | `webmcp-gate` | Server name the agent sees. Claude Code names tools `mcp__plugin_<plugin>_<server>__<tool>` with a 64 char limit, so keep names short (tool names up to about 35 chars fit under the default names) |
| `origins` | string[] (at least one) | `http://localhost:3000`, `http://localhost:5173` | Allowed page origins, `http(s)://host[:port]` and nothing else. A wildcard, `null`, a non-http(s) scheme, a path, query or credentials makes the whole config invalid (the relay then runs on the defaults). Replaces the defaults. Add production origins on purpose. A trailing `/` is dropped |
| `instructions` | string | generic text | Shown to the agent. Say what your tool name prefixes mean |
| `port` | integer 1024-65535 | `41357` | First port to try |
| `portRange` | integer 1-100 | `50` | Ports to try. Each agent session needs its own relay |
| `kinds` | string[] (1-20, each `^[a-z][a-z0-9-]{0,31}$`) | none | Page kinds allowed to connect. When set, a tab must declare one as its `kind` (`connectBridge({ kind })`) or it is refused. Not set: any kind, or none |
| `requireTabApproval` | boolean | `false` | Wait for the user to confirm each tab in the MCP host. Also enabled by `WEBMCP_GATE_REQUIRE_TAB_APPROVAL=1`. |
| `ordering` | `tab` \| `origin` \| `relay` | `tab` | What a `call` waits for before it runs. `tab`: the earlier `call`s on the same tab. `origin`: those on any tab of the same origin. `relay`: every `call`. Use `origin` or `relay` when tabs share state, such as one backend. One at a time, in the order they were made. `read` never waits. See [Calls and ordering](architecture.md#calls-and-ordering) |
| `callTimeoutMs` | positive integer | `120000` | Limit of one call, approval time included |
| `maxResultChars` | positive integer | `100000` | Longer results are cut with a note |
| `extras.attachFile` | `{ dir, allowedTypes?, maxMb? }` | off | Turns on `attach_file`, see below. Without `dir` the tool is **not registered** |
| `extras.a2ui` | boolean | off | Turns on `a2ui_render` and `a2ui_events`, see [A2UI](a2ui.md) |
| `tools` | `(server, bridge, z) => void` | none | Registers your own MCP tools |
| `hooks` | `{ rules?, disable? }` | none | Declarative hook rules (`refuse`, `audit`, `hide`) and names of user hooks to switch off. At most 200 rules. Core hooks (masking) can't be switched off. See [hooks.md](hooks.md) |
| `registerHooks` | `(hooks, helpers) => void` | none | Registers your own hooks in code. Like `tools`, it exists only in a trusted config. See [hooks.md](hooks.md) |

## `tools(server, bridge, z)`

- `server` is the SDK's `McpServer`. Use `server.registerTool(name, { description, inputSchema, annotations }, handler)` like in any MCP server. `inputSchema` is a zod shape (`{ field: z.string() }`).
- `bridge.call(name, input?, signal?, tab?, { ordered? })` runs a tab tool (pass `{ ordered: true }` for one that changes things, so it waits like the built-in `call`) (rejects with no tab, a missing tool or a timeout), `bridge.tools(tab?)` lists them (`null` with no tab). `tab` is an id or a label from `status` and is required when several tabs are connected, `bridge.status()` is what `status` returns. A label can move to another page once its owner has left, so a tool that looks at a tab and then calls it should take the `id` from `bridge.status()` and pass that.
- `z` is the zod bundled with the relay (zod 4, 4.6.6 or later), so no import or install is needed. A tool written for zod 3 may need small changes, for example `z.record(z.string(), value)` takes both arguments now. A config can't import its own zod: it is a package import, so the config would be refused (see the single-file rule above).
- Handlers run in the relay (Node), not in the page. A throw becomes an error result.
- The names `status`, `copy_connection`, `search`, `describe`, `read`, `call`, `ask`, `attach_file`, `a2ui_render` and `a2ui_events` are reserved. Registering one throws, registration stops there (tools before it stay), the relay still starts, and `status.warnings` says why.

## `extras.attachFile`

`attach_file` lets the agent hand a file to a tab tool whose `inputSchema.properties` has a `files` field. It is a **directory allowlist** and it is off unless you give it a folder.

| Field | Meaning |
|---|---|
| `dir` | **Required.** The one folder the agent may attach from. Relative paths resolve against the folder of the config file, then symlinks are resolved |
| `allowedTypes` | Extensions such as `[".png", ".pdf"]`. Default: every known type. An unknown extension turns the tool off |
| `maxMb` | Total size per call, default 50 |

- A missing `dir` **below your home folder** is made when the relay starts (mode `0700`), so no one has to create it by hand. A missing folder anywhere else is not made.
- The tool is registered only when `dir` is set and usable. Otherwise it is **off** and a warning is added to `status.warnings`, to `status.notice` and to the instructions the agent reads (for example `attachFile is off: set extras.attachFile.dir ...`). The same happens when the folder is still missing (outside your home folder, or it could not be made), is not a folder, or is the filesystem root, your home folder, or any folder that contains your home folder (too broad to be an allowlist).
- **Point `dir` at a dedicated folder** (for example `./uploads`), never your home folder, a browser's download folder, or a project root. Whatever is in `dir` can be sent to the page.
- `paths` are relative to `dir`, or absolute but still inside it. Each path is resolved with symlinks followed and must end up inside the real `dir`, compared by path segments (so `/a/uploads-evil` is not inside `/a/uploads`). `../`, absolute paths elsewhere, and links that point out are refused.
- Also refused, as a second layer: hidden files and folders below `dir` (the location of `dir` itself may be hidden), types outside `allowedTypes`, secret-looking names, text files whose content looks like a token or key, non-regular files, more than 20 files, and more than `maxMb`.
- The tab receives each file with its real path as `source`, for your approval dialog.

## Environment variables

They win over the file.

| Name | Meaning |
|---|---|
| `WEBMCP_GATE_ORIGINS` | Comma separated, replaces `origins`. Parsed by the same strict rules as the file: an invalid entry (wildcard, `null`, path …) is **dropped** and a notice says so. If nothing valid is left the file's origins (or the defaults) stay, it never means "allow all" |
| `WEBMCP_GATE_PORT` / `WEBMCP_GATE_PORT_RANGE` | Port settings |
| `WEBMCP_GATE_TIMEOUT_MS` | `callTimeoutMs` |
| `WEBMCP_GATE_CONFIG` | Config file path |
| `WEBMCP_GATE_HOME` | Folder of `trusted.json` and of the verified config copies in `cache/`, default `~/.webmcp-gate` |

## Commands

| Command | Does |
|---|---|
| `webmcp-gate` / `webmcp-gate serve` | Runs the relay (what the plugin runs) |
| `webmcp-gate init [--mjs]` | Writes a starter config here and trusts it. Refuses to overwrite |
| `webmcp-gate trust [path]` | Approves a config file as it is now |
| `webmcp-gate check` | Prints the resolved config, trust state, and whether a port is free. Exit 1 on a notice or no free port |
| `webmcp-gate install claude\|codex\|all [--origin <url>]... [--attach <dir>] [--source <src>] [--dry-run]` | Adds the marketplace and installs or updates the plugin. With `--origin` (repeatable, or comma separated) or `--attach` it also writes `~/webmcp-gate.config.mjs` with those values and trusts it. It refuses to touch a config in your home folder that it did not write |

## Confirming a tab in the MCP host

Enable `requireTabApproval` and pass `onPairingPending` to `connectBridge` to display the six-digit number in the browser. After pasting the usual connection string, ask the agent to check `status` and run `confirm_pairing` for the pending request. Compare the number in the MCP confirmation prompt with the one in the intended browser tab before accepting. Pending requests expire after 60 seconds. The MCP host must support form elicitation to approve a request.

See [Tab connection approval](tab-approval.ko.md) (Korean) for the message flow and verification details.

## Loopback TLS

Set both `WEBMCP_GATE_TLS_CERT` (certificate chain path) and `WEBMCP_GATE_TLS_KEY` (private key path) in the relay environment. The certificate must include the IP SAN `127.0.0.1` and chain to an issuer trusted by the browser. Restrict filesystem access to the private key. Restart the relay and use the updated browser client. TLS enables tab approval and emits a `wgates1` connection string. An incomplete TLS configuration or unreadable certificate prevents startup.

### Temporary or supplied certificate with a per-connection pin

Build the optional HTTP/3 helper from this checkout using Go in
`cmd/webmcp-gate-webtransport` (`go build -o webmcp-gate-webtransport .`).
Set `WEBMCP_GATE_PINNED_TRANSPORT` to the executable's absolute path and
restart the relay. This selects WebTransport on loopback UDP for that relay.
On Windows, build and select the corresponding .exe.

With this mode selected, the helper generates a seven-day ECDSA P-256 certificate
in memory at startup. To supply your own, set both `WEBMCP_GATE_TLS_CERT` and
`WEBMCP_GATE_TLS_KEY` to local PEM file paths. Use a currently valid P-256
certificate with a total validity of at most 14 days. Protect the private key
with the relay account's filesystem permissions.

The user copies the `wgatep1` connection string from the selected agent session.
It includes the leaf certificate's SHA-256 fingerprint. On the page, explicitly
enable `allowPinnedCertificate: true` in `connectBridge` (the examples have a
checkbox). This requires a secure context and a browser with WebTransport
certificate hash support. A missing opt-in or mismatched fingerprint prevents
pairing. Certificate contents and private keys stay on the relay machine.
The same Origin check, tab-key proof and user confirmation apply after the TLS
handshake. The helper forwards frames to the relay over a local OS pipe.

### Identity shown during tab approval

The relay can supply two independent claims in the second argument of
`onPairingPending(number, identity)` and in MCP `status.identity`. Enable WSS or
pinned WebTransport first. The browser trusts the relay it selected to perform
these checks. Keep the relay, verifier and configuration under trusted local control.

**Official CLI on macOS.** Build the local verifier:

```sh
cc -Wall -Wextra -Werror cmd/webmcp-gate-cli-identity/main.c \
  -framework Security -framework CoreFoundation -o webmcp-gate-cli-identity
```

Set `WEBMCP_GATE_CLI_VERIFIER` to the trusted binary's absolute path. With this
policy enabled the stdio relay fails startup unless its direct parent holds
the matching peer endpoints for both standard streams and the live process
passes Apple's Developer ID signature check for a supported team and signing
identifier. Supported pairs are OpenAI (`2DC432GLL2`, `codex`) and Anthropic
(`Q6L2SF6YDW`, `com.anthropic.claude-code`). Unrecognized wrappers, unsupported
operating systems and inaccessible process information fail verification.
This is a local observation at startup. It assumes an intact OS and trusted
relay. It cannot establish exclusive ownership of duplicated file descriptors,
the identity of the person typing, or the integrity of every subsequent action.

**OpenAI account sign-in for this relay session.** Supply
`WEBMCP_GATE_OPENAI_CLIENT_ID` for a public Sign in with ChatGPT client authorized
for identity and registered for the exact callback
`http://127.0.0.1:8765/callback`. Set `WEBMCP_GATE_OPENAI_CALLBACK_PORT`
if the registration uses a different port. This provider requires public-client
PKCE and an allowed loopback redirect. Check provisioning with OpenAI before
enabling it. Call `sign_in_operator` and open the authorization URL yourself.
One user can sign in per relay. The MCP host and paired tab receive the
issuer's subject identifier and expiration; the token stays inside the relay.
Account verification is required for tab approval when this option is enabled,
and access ends by the verified account's expiration. Restart to switch account.

The account claim identifies the OpenAI account that completed this relay's
login. The CLI's existing subscription account, a legal identity, and
Anthropic accounts are outside that claim. CLI and account identities can be
enabled independently. Add a platform verifier via `CliIdentityVerifier`, or
an issuer-backed account flow via `AccountProvider`; publish each verified
claim with its actual provider and method.

For a different OpenID Connect issuer, configure
`WEBMCP_GATE_OIDC_ISSUER` (the exact HTTPS issuer identifier),
`WEBMCP_GATE_OIDC_CLIENT_ID` and optionally `WEBMCP_GATE_OIDC_CALLBACK_PORT`
(default 8765). Register the exact loopback callback described above.
Select one issuer per relay. The OpenAI-specific settings remain supported.
The generic adapter requires OIDC discovery, public-client authorization code
with S256 PKCE, the openid scope, and RS256 or ES256 signed ID tokens.
The configured issuer supplies account identity independently of the CLI publisher.
See the [session identity wire contract](protocol.md#session-identity-v1).
