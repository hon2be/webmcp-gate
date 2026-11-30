# @webmcp-gate/server

The relay (an MCP server over stdio for the agent, a WebSocket server on 127.0.0.1 for the page) and the `webmcp-gate` CLI.

```bash
npx -y @webmcp-gate/server init      # create webmcp-gate.config.ts here and trust it
npx -y @webmcp-gate/server check     # show the resolved config
```

In a config file: `import type { Config } from "@webmcp-gate/server";`.
Docs: [README](https://github.com/hon2be/webmcp-gate#readme).

Part of [webmcp-gate](https://github.com/hon2be/webmcp-gate).
