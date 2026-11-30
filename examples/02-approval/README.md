# 02-approval

A tool that changes things. The page lists three notes and lets the agent delete one, but only after a person approves it in the page. The relay config adds one MCP tool of its own, `delete_note`, built from two page tools.

```
02-approval/
  client/index.html      the page: shows the notes and the approval dialog
  client/tools.js        demo.listNotes (read-only) and demo.deleteNote (asks first)
  server/webmcp-gate.config.ts   adds the MCP tool delete_note with registerTool
```

## Run it

Start from the repo root after `npm install && npm run build`. `webmcp-gate` below is `node plugins/claude/dist/cli.mjs` in a checkout.

1. **Serve the page.**

   ```bash
   node examples/serve.mjs 02-approval
   # Serving examples/02-approval/client on http://localhost:3000
   ```

2. **Approve the relay config once.** A config is code, so it only loads after a person approves it. Do this in a terminal yourself, an agent cannot.

   ```bash
   cd examples/02-approval/server
   node ../../../plugins/claude/dist/cli.mjs trust     # same as: webmcp-gate trust
   ```

3. **Start your agent in that folder and connect.**

   ```bash
   claude --plugin-dir ../../../plugins/claude
   ```

   - Ask: "Show the WebMCP Gate status." It answers with a connection string like `wgate1.41357.XXXXX-XXXXX-XXXXX-XXXXX`.
   - Open http://localhost:3000, paste the string and press Connect. In headless Chrome 158 on macOS no permission prompt appeared for this `localhost` origin. If your Chrome asks whether to allow access to the local network, allow it.
   - Ask: "Delete note 2." The agent uses `delete_note`, and the page shows a dialog with the note's text. Press OK and the note disappears. Press Cancel and the agent is told you did not approve.

## What to look at

- `delete_note` is an MCP tool of its own. It first calls the page tool `demo.listNotes` to check the number exists, then asks the page to run `demo.deleteNote`. It shows how `tools(server, bridge, z)` in the config wraps page tools. `z` is the zod the relay bundles, so the config imports nothing.
- `demo.deleteNote` asks first, and only after the person answers does it check again that the call is still wanted (`confirmLive`, and `signal.aborted`). A dialog blocks the page, so the relay may have given up by then. See `docs/integrating.md`.
- The agent can also call the page tool directly with `call` and `demo.deleteNote`. The approval dialog appears the same way.

## Notes

- The config is a `.ts` file, which Node loads directly from version 22.18. On an older Node, rename it to `webmcp-gate.config.mjs` and delete the type lines.
- A config must be one self-contained file (only `import type` and `node:` imports). See `docs/config.md`.
- The relay accepts only the origins in the config. If you serve the page on another port, change `origins` too.
