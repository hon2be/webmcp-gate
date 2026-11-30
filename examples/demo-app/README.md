# Demo app

A page with two tools: `demo.echo` (read-only) and `demo.addNote` (asks for approval).

```bash
# from the repo root
npm install && npm run build

# serve the repo root so ../../packages/client/dist/client.browser.mjs resolves, on the port the default config allows
python3 -m http.server 3000
# open http://localhost:3000/examples/demo-app/
```

In another terminal, in this folder:

```bash
node ../../plugins/claude/dist/cli.mjs trust   # approve webmcp-gate.config.ts (people only)
claude --plugin-dir ../../plugins/claude       # or add the plugin as README.md at the root describes
```

Ask the agent for `status`, paste the connection string into the page, press Connect, then ask it to call
`demo.addNote`. The page shows an approval dialog before the note is added.
