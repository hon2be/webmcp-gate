# A2UI — the agent shows an interface in your page

[A2UI](https://github.com/a2ui-project/a2ui) (Agent-to-User Interface, v1.0) is an open format for an agent to describe a small interface as JSON, and for a page to draw it with its own widgets. `@webmcp-gate/a2ui` brings it to webmcp-gate: the agent sends A2UI messages through the relay, your page draws them, and what the person presses comes back to the agent.

It is a sub-library. **The wire protocol between relay and tab does not change.** A2UI is three ordinary tab tools plus two optional relay tools.

```
agent ── a2ui_render ──▶ relay ── a2ui.apply ──▶ tab   (draws the surface)
agent ◀─ a2ui_events ─── relay ◀─ a2ui.events ── tab   (what the person did)
```

## Turn it on

Relay (`webmcp-gate.config.mjs`):

```js
export default { extras: { a2ui: true } };
```

Page:

```ts
import { connectBridge } from "@webmcp-gate/client";
import { registerA2ui } from "@webmcp-gate/a2ui/client";

const host = connectBridge({ connection });
const a2ui = await registerA2ui(host, { container: document.querySelector("#agent-panel")! });
```

Without `extras.a2ui` the two relay tools do not exist. A page that did not call `registerA2ui` gets an error that says so.

## What the agent gets

| Tool | What it does |
|---|---|
| `a2ui_render` | Sends a list of A2UI messages (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction`). The relay checks them first and refuses a bad list with the path of each problem. Returns what the page applied, what it refused, and the surfaces now on screen |
| `a2ui_events` | Returns what the person did since `after` (a sequence number), waiting up to `waitMs` when there is nothing yet. Reading does not remove events: asking again for the same range gives the same events |

The description of `a2ui_render` carries a short guide to the format (flat component list, `root`, bindings, `formatString`), so the agent needs nothing else.

Events are `action` (button press with its `context`, resolved from bindings), `callAgentFunction` and `error`. For a surface created with `sendDataModel: true` an `action` event carries `rendererDataModel`: the surface's data as it was when the button was pressed. Values a person typed and did not send with a press are never handed to the agent, and `a2ui_render` does not return the data either.

## Agent-side builders

`@webmcp-gate/a2ui/agent` builds messages without hand-written JSON. It returns plain objects and talks to nothing, so it also works in your own agent code.

```ts
import { createSurface, ui, path, format, event } from "@webmcp-gate/a2ui/agent";

createSurface("form", [
    ui.Column("root", { children: ["name", "send"] }),
    ui.TextField("name", { label: "Name", value: path("/form/name") }),
    ui.Text("send-label", { text: "Send" }),
    ui.Button("send", { child: "send-label", action: event("submit", { name: path("/form/name") }, format("Sent by ${/form/name}")) }),
], { dataModel: { form: { name: "" } }, sendDataModel: true });
```

`toToolResult` / `messagesFromToolResult` pack and unpack messages the way the A2UI MCP extension says (`org.a2ui/ui`, `application/a2ui+json`).

## Page-side renderer

`registerA2ui(host, options)` creates the store, draws the basic catalog (18 components, 14 functions) into `container`, and registers `a2ui.apply`, `a2ui.events` and `a2ui.describe`. Options: `container`, `icons`, `urlPolicy`, `allowedOrigins`, `injectStyles`, `signal`, plus store limits (`maxSurfaces` 16, `eventLimit` 500).

Without `container` nothing is drawn but the store works, so a page that draws with its own components can read `a2ui.store` (`A2uiStore`) and render itself.

## What the renderer refuses

The agent is not trusted, so the renderer is strict.

- Text goes in with `textContent` only. No HTML from the agent is ever parsed.
- Media loads only from the page's own origin (and `data:image/*` for pictures), plus the origins in `allowedOrigins`, or whatever `urlPolicy` allows. A URL is a request the agent can aim at any host, carrying text a person typed, so the page names the hosts it trusts.
- A surface keeps at most 5,000 components alive, lists inside lists included, and a list that is redrawn gives its share back first. What does not fit shows as an empty placeholder.
- A `regex` pattern may have at most 2 open-ended or wide repeats and 6 parts of changing length, the text it checks at most 500 characters. `openUrl` runs only from a real user activation.
- `svgPath` icons are checked against a whitelist of characters.
- JSON Pointers cannot reach `__proto__`, `constructor` or `prototype`.
- One bad message does not stop the others: each is applied alone and failures are reported back.
- `a2ui_render` allows messages nested up to 32 levels (other tools: 8). The file-shape cleanup that stops an agent writing `source` still runs.

## Limits

Only the basic catalog is drawn (a message for another `catalogId` is refused). Regex functions use the safe subset the spec allows. The spec is v1.0.
