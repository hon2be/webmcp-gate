# Roadmap

Plans, not features. None of this exists yet.

## v0.2

- An audit log: JSONL, metadata only, mode `0600`, `webmcp-gate logs`, and an optional `audit_tail` tool that is off by default.
- Token v2 for the `proof` scheme: a single-use pairing code, an access token that lives N minutes, and a rotating refresh token with reuse detection. The token is the key of the proof and is never sent as a bearer token on the WebSocket.

## v0.3

- An HTTP mode with OAuth 2.1 and Bearer tokens, per the MCP authorization spec: the relay is a resource server that validates tokens from an external identity provider (the SDK's `requireBearerAuth` and protected resource metadata). No authorization server of our own.
- A signed tool list: a manifest signed with Ed25519 or ES256, a `kid`, a short expiry, public keys pinned in the config, an optional `requireSigned`, and an `unverified` tier for tools that change at run time. We would provide `keygen`, `sign` and verification only, no signing server, with recipes for build-time and CI signing and KMS signing as a concept.
- A `document.modelContext` adapter with a console snippet.

## Follow-ups for several tabs and sessions

What the multi-tab work leaves open. Each item says what happens today.

- **Change notifications between tabs.** `ask` shows what each tab holds *now*. A write in one tab may not be on screen in another yet, and nothing tells the agent that a tab changed. Idea: a page reports a topic and a version number (no content), and the agent can wait until a tab reaches a version. Messages and bounds to design.
- **Which tab is right.** `ask` puts the answers side by side and stops there. Settling a conflict is the app's job. A diff in the result could help.
- **Steps across tabs.** The result of tab A reaches tab B through the agent, so it also goes to the AI service. A sequence run inside the relay (`A then B`, passing a result along) would keep it local, but needs approval per step, the unknown-outcome rule across steps, and a stop on the first failure.
- **A label can move.** Once its owner has left, another page can take the label, and `tab: "editor"` then means the new page. The built-in tools settle a label to an id once per call, so a single call is safe. Idea: pin a label to its origin for a while and refuse a page from another origin, with a bounded, expiring record.
- **A reload loses the tab's identity.** The page connects again with a new id, a call in flight ends with an unknown outcome, and the client never reconnects by itself. Resuming needs a new proof, which belongs with token v2.
- **Choose tabs by `kind`.** `kind` is shown and can be limited by the config, but `tab` takes only an id or a label.
- **Sessions.** A port goes to whichever relay starts first, so a restart changes the port and the code and the page has to be connected again. A page that connects to a relay of another project, with different `origins`, is refused without a reason it can show. Nothing tells the user which window holds which port.
- **Ordering.** `ordering` sets what a `call` waits for (tab, origin or relay) and only in the config file, there is no environment variable. Nothing orders calls across lanes and nothing undoes a call when a later one fails. In `relay` mode the 20 waiting calls are shared by all tabs.
- **Memory.** The bound is 20 tabs with up to 5,000 tools each, sent in messages of up to 20 MB. It has not been measured, and there is no cap on the total.
- **Real browsers.** Several tabs and several agent sessions were tested with the built client in Node, not in real browser windows.
- **`title` and `url`** are what the page reports. Only `origin` is checked by the relay.
- **`ask`** gives each tab at most 10 seconds (less if `callTimeoutMs` is shorter), and the limit is not configurable.

## Not planned

Built-in CDP. Use `chrome-devtools-mcp` alongside.
