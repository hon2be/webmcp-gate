# Plugins

webmcp-gate ships as a plugin for Claude Code and one for Codex. Both run the same relay.

```
webmcp-gate/
├─ .claude-plugin/marketplace.json     name "webmcp-gate", plugin source ./plugins/claude
├─ .agents/plugins/marketplace.json    name "webmcp-gate", plugin source { local, ./plugins/codex }
├─ plugins/
│  ├─ claude/
│  │  ├─ .claude-plugin/plugin.json
│  │  ├─ .mcp.json                     node ${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs
│  │  └─ dist/cli.mjs
│  └─ codex/
│     ├─ .codex-plugin/plugin.json     "mcpServers": "./.mcp.json"
│     ├─ .mcp.json                     command node, args ./dist/cli.mjs, cwd .
│     └─ dist/cli.mjs
├─ packages/server/dist/cli.mjs         the build output the plugin copies are made from (not committed)
└─ layout.mjs                          where the bundles go
```

The marketplace files sit at the repository root and point into `plugins/`, so one line installs from the repo: `owner/repo` is the whole address. Both marketplaces are named `webmcp-gate`, and the plugin is `webmcp-gate`, so the install id is `webmcp-gate@webmcp-gate`.

## Why `cli.mjs` is committed twice

A plugin is **copied as a folder** into the agent's cache and has to run on its own. It can't reach `../` or a root `node_modules`, and the agent does not run `npm install` for you. So each plugin folder carries the whole relay, bundled into one self-contained file (`ws`, the MCP SDK and zod included, about 900 KiB, 175 KiB gzipped). `npm run build` builds it once in `@webmcp-gate/server` (`packages/server/dist/cli.mjs`) and copies the same bytes into both plugin folders. Commit them after every source change, or an installed plugin runs stale code.

`layout.mjs` is the one place that lists the output folders. The server build, the tests and the CLI read it. The build folder and the plugin folders must sit at the same depth below the repo root, because the CLI finds the repo root from where its bundle sits (the build refuses a layout that breaks this). `package.json` `bin` and the plugin JSON files can't import it, so update those by hand if you move things.

## Why the two `.mcp.json` files differ

| | Claude | Codex |
|---|---|---|
| How the entry point is found | `${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs` | `./dist/cli.mjs` with `"cwd": "."` |
| Declared in | `plugins/claude/.mcp.json` (picked up by convention) | `plugins/codex/.codex-plugin/plugin.json` → `"mcpServers": "./.mcp.json"` |

Claude expands `${CLAUDE_PLUGIN_ROOT}`. Codex plugins that ship their own stdio server (for example the ones under `~/.codex/.tmp/plugins/plugins/`) use a relative `command` with `"cwd": "."`, so the Codex file follows that shape.

> **Unverified:** that Codex resolves `./dist/cli.mjs` against the plugin folder (and not the folder you started `codex` in) is inferred from those examples. It was **not** tested by installing this plugin into a real Codex. If the relay doesn't start under Codex, this file is the first place to look. The Codex manifest also omits the optional branding fields (`logo`, `brandColor`, screenshots, …).

What was checked: `claude plugin validate` passes for the marketplace and for `plugins/claude`; every JSON file parses; the relay itself is tested end to end through `plugins/claude/dist/cli.mjs`.

## Install

```
# Claude Code
/plugin marketplace add hon2be/webmcp-gate
/plugin install webmcp-gate@webmcp-gate

# Codex
codex plugin marketplace add hon2be/webmcp-gate
codex plugin add webmcp-gate@webmcp-gate
```

`webmcp-gate install claude|codex|all` runs those commands. Its default `--source` is the package root when that folder has a `.git` (a checkout), else `hon2be/webmcp-gate`. Use `--dry-run` to only print.

Plugins are loaded when the agent starts, so restart it (or reconnect MCP servers) after installing or after `webmcp-gate trust`.

## The relay's working directory

The relay looks for `webmcp-gate.config.*` from its working directory upwards. Claude Code and Codex start MCP servers in the project you opened the agent in, so your project's config is found. A config still needs `webmcp-gate trust` before it loads.
