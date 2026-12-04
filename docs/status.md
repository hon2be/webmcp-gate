# What was checked

Version `0.1.0`. Everything below was checked on macOS, most of it on the `0.1.0-alpha.2` pre-release.

## Checked

- 164 end-to-end tests against the built bundle, with a fake tab and an independent protocol client.
- The two example pages in headless Chrome 158 against a real relay: connect, `search`, `read`, and an approval dialog accepted and refused. No permission prompt appeared for `http://localhost:3000`.
- The Codex plugin installed into an isolated Codex home (`codex plugin marketplace add`, `codex plugin add`). `codex mcp list` showed its working directory resolved to the plugin folder.
- A live Codex session (Codex CLI 0.172.0, the default model of a ChatGPT login, `codex exec --ephemeral`, read-only sandbox) used the published server. It called `status`, ran `sleep` until a headless Chrome page connected, then `search` and `read` returned the page tool's answer. The server came from a one-run `-c mcp_servers` setting, not from the plugin loader. The real Codex config was unchanged.
- A live Claude Code session (2.1.287, `claude -p --plugin-dir plugins/claude`) loaded the plugin, started its server from `.mcp.json` and made the same calls. Claude's settings, installed plugins and marketplaces were unchanged.
- A clean `npm i` of the published `0.1.0-alpha.2` packages. `init`, `check` and an MCP handshake with the installed bin work (the five tools are listed), and so does `npx -y @webmcp-gate/server --help`.
- plugin-scanner 3.61.0 (HOL): 91/100 for the plugin, 94/100 overall. That run was on the pre-release. The deductions were the prerelease version, which the scanner reported as not semver, and an empty `screenshots` list. It has not been re-run on `0.1.0`.

## Not checked

- A production app.
- Headed Chrome, Firefox, Safari, Windows, Linux, and whether a browser allows a loopback `ws://` from an https page.
- Pages on other origins, which may trigger Chrome's "local network access" prompt.
- Approval of a changing action through a live agent. It was tested with a script acting as the agent.
- A plugin that is installed, not just loaded for one session, in either agent.

## Known limits

- A program on the same machine under the same user is hard to stop. The pairing code is visible in the agent conversation.
- Data the tab returns goes through the agent to that AI service.
- It does not replace server-side authorization.
- The `attach_file` secret check matches patterns and can miss. An agent that can read files itself can still send content through `call`. Read the path in the approval dialog.
- The page must stay open. If no answer comes, whether the action ran is unknown, and the agent is told to check.
- The proof uses WebCrypto, which browsers only offer on https pages and on `localhost`. A page served over plain `http` from another host cannot compute it with our client.
- Chrome may ask for "local network access" when an https page connects to `127.0.0.1`.
- Up to 20 tabs per relay, and tabs on other origins are out of reach. Several tabs were tested with the built client in Node, not in real browser windows.
- A tab's id belongs to one connection. After a reload the page has a new id, and a call that was running ends with an unknown outcome.
- A label can move to another page once its owner has left. Use the id where a call must stay on one page. Only `origin` is checked by the relay, `kind`, `label`, `title` and `url` are the page's own claims.
- `ask` shows what each tab holds now. It doesn't say which one is right and doesn't tell the agent a tab has changed.
- `call`s wait for each other per tab by default (`ordering`). Nothing orders calls across tabs unless `ordering` is `origin` or `relay`, and nothing undoes a call when a later one fails.

Open items for several tabs and sessions are listed in the [roadmap](roadmap.md#follow-ups-for-several-tabs-and-sessions).

More in [security.md](security.md).
