# @webmcp-gate/server

Let an agent use the tools of a web app you are logged in to, safely.

The relay is an MCP server over stdio for Claude Code, Codex or any MCP agent, and a WebSocket server on `127.0.0.1` for your page.
A person approves risky actions in the page, not the agent. No browser extension.

![webmcp-gate demo: an agent reads a page's notes, asks to delete one, a person approves it in the page, and a second delete the person refuses](https://raw.githubusercontent.com/hon2be/webmcp-gate/main/docs/assets/demo.gif)

> **Version `0.1.0`**. [What was checked](https://github.com/hon2be/webmcp-gate/blob/main/docs/status.md)

## Use

```bash
npx -y @webmcp-gate/server install claude   # or codex, all: adds the plugin to your agent
npx -y @webmcp-gate/server init             # create webmcp-gate.config.ts here and trust it
npx -y @webmcp-gate/server check            # show the resolved config
```

Ask your agent for the webmcp-gate status and paste the `wgate1.…` string into your page.
The page side is [`@webmcp-gate/client`](https://www.npmjs.com/package/@webmcp-gate/client).
In a config file: `import type { Config } from "@webmcp-gate/server";`.

## Why this one

- A five-minute, single-use pairing code per tab connection, never sent: both sides only prove they know it.
- Allowed origins are listed one by one. No wildcard, nothing to switch off.
- A person approves risky actions in the page, and the relay re-checks the call afterwards.
- Thousands of tools? The agent gets `search`, `describe`, `read` and `call`.

Docs and a runnable example: [README](https://github.com/hon2be/webmcp-gate#readme).

Part of [webmcp-gate](https://github.com/hon2be/webmcp-gate).
