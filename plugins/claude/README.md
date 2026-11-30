# WebMCP Gate (Claude Code plugin)

Connects the tools of a logged-in browser tab to the agent over a local WebSocket relay. This folder is the plugin; the project lives at https://github.com/hon2be/webmcp-gate.

## Use

1. Ask the agent for the connection status. It returns a connection string like `wgate1.<port>.<code>`.
2. Paste it into your web app's connect box (the page uses `@webmcp-gate/client`).
3. Ask the agent to search, read or call the tools the page registered. Risky actions are approved in the page.

## Security expectations

- The relay listens on `127.0.0.1` only and accepts only the origins you list in your config. The pairing code is never sent over the connection.
- It makes no outbound network requests and has no telemetry. See [docs/privacy.md](https://github.com/hon2be/webmcp-gate/blob/main/docs/privacy.md).
- A config file runs as code, so it is loaded only after you approve it with `webmcp-gate trust`.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

This plugin is experimental. See the project README for what has and has not been verified.
