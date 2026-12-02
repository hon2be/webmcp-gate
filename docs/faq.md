# FAQ

Short answers about webmcp-gate. It is version 0.1.0. What was and was not checked is in [status.md](status.md).

## What is webmcp-gate?

A local relay that lets a user's own agent (Claude Code, Codex or any MCP client) use the tools of a web app tab they are logged in to. The web app registers its tools with a small client, the relay connects the page to the agent over MCP, and a person approves risky actions in the page. It is version 0.1.0.

## How do I let my agent use a web app I am logged in to?

Install the plugin for Claude Code or Codex (or run `npx -y @webmcp-gate/server install claude`). Ask the agent for the webmcp-gate status to get a connection string, paste it into the web app's connect box, then ask the agent to search, read or call the app's tools. The web app has to include the client for this to work. Steps: [README](https://github.com/hon2be/webmcp-gate#readme).

## Do I need a browser extension?

No. Nothing is installed in the user's browser. The web app adds the small client (`@webmcp-gate/client`) and registers its tools.

## What does a web app developer have to do?

Run `npm i @webmcp-gate/client`, call `connectBridge({ connection })`, and register each tool with `registerTool`. Tools that change things should ask a person first. See [integrating a web app](integrating.md).

## How is it different from other WebMCP bridges?

Some bridges use a browser extension (`webmcp-bridge`, `mcp-page-bridge`) and one uses an embed script that reads `document.modelContext` (`@mcp-b/webmcp-local-relay`). webmcp-gate needs no extension, but the page must opt in with its client. It uses a per-session pairing code that is never sent (a mutual HMAC proof), default-deny origins, and a per-call approval re-check. It does not read `document.modelContext` yet. Facts about other projects are from their READMEs as of 2026-12, see [related projects](related-work.md).

## Is it safe?

The relay listens on 127.0.0.1 only, the pairing code is never sent, origins are listed one by one with no wildcard, and risky actions are approved by a person in the page and re-checked afterwards. It cannot stop another program run by the same user, the pairing code is visible in the agent conversation, and data a tab returns goes to the AI service. It does not replace server-side authorization. Details: [security](security.md).

## Which agents does it work with?

It was tested with Claude Code and Codex. Any MCP client that can start a stdio server should be able to use it, but only those two were tested.

## Which systems and browsers were tested?

macOS and headless Chrome only. Production apps, headed Chrome, Firefox, Safari, Windows and Linux were not tested. The full list is in [what was checked](status.md).

## Does it send my data anywhere?

The maintainer collects nothing and the relay makes no outbound network requests. What a page tool returns goes through the agent to the AI service that agent uses. See [privacy](privacy.md).

## Is it ready for production?

Not yet checked on a production app. It is version 0.1.0, so the API may still change.

## How do I install it?

For Claude Code: `/plugin marketplace add hon2be/webmcp-gate` then `/plugin install webmcp-gate@webmcp-gate`. For Codex: `codex plugin marketplace add hon2be/webmcp-gate` then `codex plugin add webmcp-gate@webmcp-gate`. Or run `npx -y @webmcp-gate/server install claude` (`codex`, `all`). Node 20 or newer.

## What is the license?

MIT.
