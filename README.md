# webmcp-gate

webmcp-gate connects the tools of a page you are logged in to (a web app's tab) to Claude Code, Codex or any MCP agent. A small local relay sits between them: the agent talks MCP over stdio, the tab talks WebSocket on `127.0.0.1`, and risky actions are approved in the page, not by the agent.

> **Status: experimental, not published yet.** The relay, the tab module and the plugin packaging are done and tested end to end with a fake tab and an independent protocol client. They have **not been verified against a production app or in a real browser**, and the Codex plugin install has not been tried on a real Codex yet (see [docs/plugins.md](docs/plugins.md)). [한국어](README.ko.md)

```
agent ──(MCP · stdio)──▶ relay ◀──(WebSocket · 127.0.0.1)── logged-in tab
                                                            runs the tools, asks the user to approve
```

No browser extension, no server of yours, no debugging port. Your app registers its tools with `registerTool` (the same shape as WebMCP's `document.modelContext`) and the agent finds and calls them. The wire protocol is documented ([docs/protocol.md](docs/protocol.md)), so the page side does not have to use our client.

## Packages

| Package | For | Install |
|---|---|---|
| [`@webmcp-gate/client`](packages/client) | Your web page. No dependency except the protocol | `npm i @webmcp-gate/client` |
| [`@webmcp-gate/server`](packages/server) | The relay and the `webmcp-gate` CLI | `npx -y @webmcp-gate/server <command>` |
| [`@webmcp-gate/protocol`](packages/protocol) | Message types and constants shared by both (installed for you; use it directly to write your own client) | `npm i @webmcp-gate/protocol` |

Nothing is on npm yet, so for now work from a checkout. `webmcp-gate` below stands for `npx -y @webmcp-gate/server` (or `node plugins/claude/dist/cli.mjs` from a checkout).

## Quick start (demo)

```bash
npm install && npm run build
python3 -m http.server 3000        # serves the repo, so the demo can load packages/client/dist/client.browser.mjs
# open http://localhost:3000/examples/demo-app/
```

In another terminal:

```bash
cd examples/demo-app
node ../../plugins/claude/dist/cli.mjs trust   # approve the example config (see "Config" below)
claude --plugin-dir ../../plugins/claude        # start Claude Code with the plugin for this run
```

Ask the agent "show the WebMCP Gate status", paste the `wgate1.<port>.<code>` string into the page, press Connect, then ask it to call `demo.addNote`. The page shows an approval dialog first.

## Install the plugin

The marketplace is this repository. Until it is published, replace `hon2be/webmcp-gate` with the path of your checkout.

```
# Claude Code
/plugin marketplace add hon2be/webmcp-gate
/plugin install webmcp-gate@webmcp-gate

# Codex
codex plugin marketplace add hon2be/webmcp-gate
codex plugin add webmcp-gate@webmcp-gate
```

Or let the CLI run those for you (it prints each command first; `--dry-run` only prints):

```bash
webmcp-gate install claude      # or: codex | all   (add --source <path|owner/repo>)
```

From a checkout use `node plugins/claude/dist/cli.mjs install all`. The plugin needs only Node 20+ and does not run `npm install`.

## Use it in your app

```ts
import { connectBridge } from "@webmcp-gate/client";   // or load @webmcp-gate/client/browser from a plain <script type="module">

const host = connectBridge({ connection, signal });     // `connection` is what the agent's status tool shows
await host.registerTool({
    name: "app.items.list",
    description: "Lists items",
    annotations: { readOnlyHint: true },                 // read-only tools can be run with `read`
    execute: async (input, { confirmLive }) => ({ ok: true, result: [] }),
});
```

Details in [docs/integrating.md](docs/integrating.md).

## Config

Put `webmcp-gate.config.ts` (or `.mts` `.js` `.mjs`) in your project, like `vite.config.ts`. The relay looks from the folder the agent was started in, upwards. Create one with `webmcp-gate init`.

```ts
import type { Config } from "@webmcp-gate/server";          // type only, so no install is needed

export default {
    name: "my-admin",
    origins: ["http://localhost:3000", "https://dev.example.com"],
    instructions: "app.* are tab tool names. Pass them as `name` to read or call.",
    // off unless dir is set: the one folder the agent may attach files from (relative to this file)
    extras: { attachFile: { dir: "./uploads", allowedTypes: [".png", ".pdf"], maxMb: 50 } },
    // your own MCP tools, same as any MCP server. z is the bundled zod, no import needed
    tools(server, bridge, z) {
        server.registerTool("list_menus", { description: "Lists menus", inputSchema: { keyword: z.string().optional() } },
            async ({ keyword }) => ({ content: [{ type: "text", text: JSON.stringify(await bridge.call("app.menu.list", { keyword })) }] }));
    },
} satisfies Config;
```

A config file is code, and an agent session starts the relay by itself, so **a config does nothing until you approve it** with `webmcp-gate trust` (it stores the file's real path and sha256 in `~/.webmcp-gate/trusted.json`). Editing the file needs a new approval. Agents cannot approve: `trust` is a terminal command, not an MCP tool. Inside Claude Code run `! webmcp-gate trust`, then reconnect the server. The relay runs a copy of exactly the bytes you approved, so a config must be **one self-contained file**: only `import type` and `node:` imports, because nothing you did not read may be pulled in by `import`. Details in [docs/security.md](docs/security.md#config-trust).

| Field | Default | Meaning |
|---|---|---|
| `name` | `webmcp-gate` | Server name. Keep it short: Claude Code prefixes tool names with it (64 char limit) |
| `origins` | `http://localhost:3000`, `http://localhost:5173` | Page origins allowed to connect, `http(s)://host[:port]` only. Wildcards, `null` and paths make the config invalid. Replaces the defaults |
| `instructions` | generic text | Guidance for the agent on what your tool names mean |
| `port` / `portRange` | `41357` / `10` | First port, and how many to try (one relay per agent session) |
| `callTimeoutMs` | `120000` | Time limit of one call, approval time included |
| `maxResultChars` | `100000` | Longer results are cut |
| `extras.attachFile` | off | Turns on `attach_file`. **`dir` is required**, without it the tool stays off and `status` says why. Also `allowedTypes`, `maxMb` (default 50). Point `dir` at a dedicated folder, never your home folder or a browser's download folder |
| `tools(server, bridge, z)` | none | Registers your own MCP tools |

Environment variables win over the file: `WEBMCP_GATE_ORIGINS` `WEBMCP_GATE_PORT` `WEBMCP_GATE_PORT_RANGE` `WEBMCP_GATE_TIMEOUT_MS`. `WEBMCP_GATE_CONFIG` picks the file, `WEBMCP_GATE_HOME` moves `~/.webmcp-gate`. Every field: [docs/config.md](docs/config.md).

## What the agent sees

A page can have thousands of tools, which would break name length limits and input size, so the agent gets a few:

| Tool | Does |
|---|---|
| `status` | Connection state and the connection string |
| `search` | Finds tab tools (words, or the start of a name) |
| `describe` | One tab tool's input shape |
| `read` | Runs a **read-only** tab tool |
| `call` | Runs any other tab tool |
| `attach_file` | Only with `extras.attachFile.dir`. Puts a file from that one folder into a file input (approved in the page) |

`read` and `call` are split so read-only calls can be auto-allowed in the agent. Your own tools from `tools()` come on top.

## Safety

| Measure | Stops |
|---|---|
| Listens on `127.0.0.1` only | Other machines |
| Allowed-origin check | Other web pages |
| New pairing code per session (20 characters, about 100 bits), 5 wrong proofs lock it for a minute, the relay's proof goes out to at most 10 hellos a minute | Origin spoofing, guessing the code (offline guessing is covered in [docs/security.md](docs/security.md#offline-guessing)) |
| Both sides prove they know the code, the code is never sent, no automatic reconnect | A program that grabbed the port posing as the relay |
| Re-check with the relay after the person approves | Running a call that was cancelled or timed out while the dialog was open |
| One connected tab | Calls mixing across tabs |
| The tab refuses to run after `expiresAt` | Late approval, double execution |
| `attach_file`: only files inside the one folder you set (symlinks resolved, `../` and sibling folders refused), allowed types only, no hidden files, secret-looking names and text content refused, 20 files max, full path shown in the page's dialog | A tricked agent uploading your secrets |
| No switch for any of the two checks above: the origin check and the pairing code have no option or env var that turns them off, and no origin wildcard exists | A config or env var weakening authentication by accident |
| Config needs `webmcp-gate trust`, and runs as a verified single-file copy | A cloned repo's config, or a helper file it imports, running code you did not read |

More in [docs/security.md](docs/security.md). How the auth pieces fit together: [docs/architecture.md](docs/architecture.md).

## Related work

Other projects connect browser tabs to agents. Facts below are **as of 2026-12, from their READMEs**; check each project for what it does today.

- **`@mcp-b/webmcp-local-relay`** ([WebMCP-org/npm-packages](https://github.com/WebMCP-org/npm-packages)): a local MCP relay. An embed script loads a hidden iframe that reads the page's `document.modelContext`. WebSocket on `127.0.0.1` (default port 9333). Its origin allow-list defaults to `*`, and its README says the origin check is not local-process authentication. No pairing code or token is documented. It registers each page tool as its own MCP tool, plus four static tools, and it supports multiple tabs. MIT.
- **`webmcp-bridge`** ([nathan-gage/webmcp-bridge](https://github.com/nathan-gage/webmcp-bridge)): a CLI plus a Chrome extension that intercepts `navigator.modelContext` registrations. WebSocket on `127.0.0.1` in the range 13100-13199, a 256-bit shared secret in `~/.webmcp/token`, origin validation, and a marketplace of bridge scripts.
- **`mcp-page-bridge`** ([rytsh/mcp-page-bridge](https://github.com/rytsh/mcp-page-bridge)): a Go daemon plus an MV3 extension (Chrome, Firefox). It aggregates per-tab MCP servers with `label__tool` names, takes page tools through `document.modelContext` (native or polyfilled), has built-in DOM automation tools, an optional remote mode with token, TLS and profiles, file upload limited to an `--upload-dir` directory, and per-tab enabling in the popup.
- **Chrome DevTools MCP** exposes WebMCP tools through CDP, which needs a debugging port. **Playwright MCP's extension** controls an existing tab through a browser extension.

How webmcp-gate differs:

- No extension needed: the page opts in.
- A per-call approval re-check (`confirmLive`, `expiresAt`, cancel, refusal of a late approval).
- A mutual HMAC proof with a per-session code that is never sent, and default-deny origins.
- `search` / `describe` / `read` / `call` meta tools, for apps with very many tools.
- A config file with trust, and custom MCP tools through `registerTool`.
- A guarded `attach_file` with a directory allowlist.
- Plugin packaging for both Claude Code and Codex.

## Roadmap

Plans, not features. None of this exists yet.

- **v0.2**
  - An audit log: JSONL, metadata only, mode `0600`, `webmcp-gate logs`, and an optional `audit_tail` tool that is off by default.
  - Token v2 for the `proof` scheme: a single-use pairing code, an access token that lives N minutes, and a rotating refresh token with reuse detection. The token is the key of the proof and is never sent as a bearer token on the WebSocket.
- **v0.3**
  - An HTTP mode with OAuth 2.1 and Bearer tokens, per the MCP authorization spec: the relay is a resource server that validates tokens from an external identity provider (the SDK's `requireBearerAuth` and protected resource metadata). No authorization server of our own.
  - A signed tool list: a manifest signed with Ed25519 or ES256, a `kid`, a short expiry, public keys pinned in the config, an optional `requireSigned`, and an `unverified` tier for tools that change at run time. We would provide `keygen`, `sign` and verification only, no signing server, with recipes for build-time and CI signing and KMS signing as a concept.
  - A `document.modelContext` adapter with a console snippet.
  - Multiple tabs, with an explicit tab id on every call.
- **Not planned:** built-in CDP. Use `chrome-devtools-mcp` alongside.

## Limitations

- A program on the same machine under the same user is hard to stop. The pairing code is visible in the agent conversation.
- Data the tab returns goes through the agent to that AI service.
- It does not replace server-side authorization.
- The secret check is a pattern match and can miss. Read the path in the approval dialog.
- An agent that can read files itself can still send content through `call`. Only its file-read permission and your page's dialog stop that.
- The page must stay open. If no answer comes, whether the action ran is unknown, and the agent is told to check.
- The proof uses WebCrypto, which browsers only offer on https pages and on `localhost`. A page served over plain `http` from another host cannot compute it with our client.
- Chrome may ask for "local network access" when an https page connects to `127.0.0.1`.
- Firefox and Safari are untested, including whether they allow a loopback `ws://` from an https page.
- No test ran in a real browser. The tests use a Node WebSocket as the tab, and the demo page and Chrome's permission prompt were not exercised.
- The Codex plugin has not been installed into a real Codex. Whether its relative `cwd` resolves against the plugin folder is unverified.
- Only one tab is controlled, and tabs on other origins are out of reach.

## Develop

```bash
npm install
npm test        # typecheck, build, end-to-end tests
```

`plugins/*/dist/cli.mjs` is **committed**, twice, because a plugin is copied as a folder and has to run alone. After changing source run `npm run build` and commit the result. The layout lives in [`layout.mjs`](layout.mjs) and is explained in [docs/plugins.md](docs/plugins.md).

| Path | Content |
|---|---|
| `packages/protocol/` | Message shapes and constants ([docs/protocol.md](docs/protocol.md)) |
| `packages/client/` | The module a tab uses |
| `packages/server/src/server/` | The relay and the CLI |
| `packages/server/src/auth/` | Auth schemes (`proof`, `process`), the registry, the transport guard |
| `packages/server/src/config/` | Config types, loading, trust |
| `packages/server/src/extras/` | Optional tools (`attach_file`) |
| `plugins/claude` `plugins/codex` | The two plugins |
| `.claude-plugin/` `.agents/plugins/` | Marketplace files for each agent |
| `examples/demo-app/` | A page and a config to try it |
| `test/` | End-to-end tests against the built bundle, including an independent protocol client |

MIT licensed.

If this project is useful to you, starring the repository helps other people find it.
