# Related projects

Other projects connect browser tabs to agents. Facts below are **as of 2026-12, from their READMEs**. Check each project for what it does today.

- **`@mcp-b/webmcp-local-relay`** ([WebMCP-org/npm-packages](https://github.com/WebMCP-org/npm-packages)): a local MCP relay. An embed script loads a hidden iframe that reads the page's `document.modelContext`. WebSocket on `127.0.0.1` (default port 9333). Its origin allow-list defaults to `*`, and its README says the origin check is not local-process authentication. No pairing code or token is documented. It registers each page tool as its own MCP tool, plus four static tools, and it supports multiple tabs. MIT.
- **`webmcp-bridge`** ([nathan-gage/webmcp-bridge](https://github.com/nathan-gage/webmcp-bridge)): a CLI plus a Chrome extension that intercepts `navigator.modelContext` registrations. WebSocket on `127.0.0.1` in the range 13100-13199, a 256-bit shared secret in `~/.webmcp/token`, origin validation, and a marketplace of bridge scripts.
- **`mcp-page-bridge`** ([rytsh/mcp-page-bridge](https://github.com/rytsh/mcp-page-bridge)): a Go daemon plus an MV3 extension (Chrome, Firefox). It aggregates per-tab MCP servers with `label__tool` names, takes page tools through `document.modelContext` (native or polyfilled), has built-in DOM automation tools, an optional remote mode with token, TLS and profiles, file upload limited to an `--upload-dir` directory, and per-tab enabling in the popup.
- **Chrome DevTools MCP** exposes WebMCP tools through CDP, which needs a debugging port. **Playwright MCP's extension** controls an existing tab through a browser extension.

## How webmcp-gate differs

- No extension needed: the page opts in.
- A per-call approval re-check (`confirmLive`, `expiresAt`, cancel, refusal of a late approval).
- A mutual HMAC proof with a per-session code that is never sent, and default-deny origins.
- `search` / `describe` / `read` / `call` meta tools, for apps with very many tools.
- A config file with trust, and custom MCP tools through `registerTool`.
- A guarded `attach_file` with a directory allowlist.
- Plugin packaging for both Claude Code and Codex.
