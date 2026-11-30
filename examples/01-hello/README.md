# 01-hello

The smallest pair: a page with one read-only tool (`demo.echo`) and a relay config that only names the page's origin.

```
01-hello/
  client/index.html      the page: connects to the relay and registers the tool
  client/tools.js        the tool itself (the tests import this same file)
  server/webmcp-gate.config.ts   the relay config
```

## Run it

Start from the repo root after `npm install && npm run build`. `webmcp-gate` below is `node plugins/claude/dist/cli.mjs` in a checkout.

1. **Serve the page.**

   ```bash
   node examples/serve.mjs 01-hello
   # Serving examples/01-hello/client on http://localhost:3000
   ```

2. **Approve the relay config once.** A config is code, so it only loads after a person approves it. Do this in a terminal yourself, an agent cannot.

   ```bash
   cd examples/01-hello/server
   node ../../../plugins/claude/dist/cli.mjs trust     # same as: webmcp-gate trust
   ```

3. **Start your agent in that folder and connect.**

   ```bash
   claude --plugin-dir ../../../plugins/claude
   ```

   - Ask: "Show the WebMCP Gate status." It answers with a connection string like `wgate1.41357.XXXXX-XXXXX-XXXXX-XXXXX`.
   - Open http://localhost:3000, paste the string and press Connect. In headless Chrome 158 on macOS no permission prompt appeared for this `localhost` origin. If your Chrome asks whether to allow access to the local network, allow it.
   - Ask: "Search the page's tools, then read `demo.echo` with the text hello." The page lists what the agent did.

## Notes

- The config is a `.ts` file, which Node loads directly from version 22.18. On an older Node, rename it to `webmcp-gate.config.mjs` and delete the type lines.
- A config must be one self-contained file (only `import type` and `node:` imports). See `docs/config.md`.
- The relay accepts only the origins in the config. If you serve the page on another port, change `origins` too.
