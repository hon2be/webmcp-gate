# @webmcp-gate/client

The page side of [webmcp-gate](https://github.com/hon2be/webmcp-gate). It runs in your web app and publishes the app's tools to a local relay, so Claude Code, Codex or any MCP agent can use them while you are logged in.

```bash
npm i @webmcp-gate/client
```

```ts
import { connectBridge } from "@webmcp-gate/client";

const host = connectBridge({ connection });   // the string the agent's `status` tool shows
await host.registerTool({
    name: "app.items.list",
    description: "Lists items",
    annotations: { readOnlyHint: true },       // read-only tools run with `read`
    execute: async () => ({ ok: true, result: [] }),
});
```

`registerTool` has the same shape as WebMCP's. The only dependency is `@webmcp-gate/protocol`.
For a plain `<script type="module">` without a bundler use `@webmcp-gate/client/browser` (the protocol is bundled in).

Risky tools should ask a person first. See [docs/integrating.md](https://github.com/hon2be/webmcp-gate/blob/main/docs/integrating.md) and the runnable [examples](https://github.com/hon2be/webmcp-gate/tree/main/examples).

Part of [webmcp-gate](https://github.com/hon2be/webmcp-gate).
