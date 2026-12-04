# Integrating a web app

You add one module to your page (`npm i @webmcp-gate/client`, which depends only on `@webmcp-gate/protocol`). It connects to the relay and publishes the tools you register. You can also skip our module and speak the protocol yourself, see "Implementing a client" in [protocol.md](protocol.md).

```ts
import { connectBridge } from "@webmcp-gate/client";   // or load @webmcp-gate/client/browser from a plain <script type="module">

const controller = new AbortController();           // abort on logout to disconnect
const host = connectBridge({
    connection,                                      // what the agent's `status` tool shows
    signal: controller.signal,
    onState: (state) => console.log(state),
    kind: "editor",                                  // optional: what this page is
    label: "main",                                   // optional: a name the agent can pass as `tab`
});

await host.registerTool({
    name: "app.items.list",
    description: "Lists items",
    inputSchema: { type: "object", properties: { keyword: { type: "string" } } },
    annotations: { readOnlyHint: true },
    execute: async ({ keyword }, { signal, confirmLive }) => ({ ok: true, result: await listItems(keyword) }),
});
```

`registerTool` has the same shape as WebMCP's `document.modelContext.registerTool`, so if your app already registers tools there, point the registration at this host instead and keep your declarations and executors.

## State

`onState` gets one of: `connecting`, `connected`, `blocked` (Chrome refused local network access), `unreachable` (nothing listening on that port), `bad-code`, `bad-protocol`, `bad-manifest` (the relay refused `kind` or `label`: not in its `kinds`, or the label is taken), `replaced` (another tab took over, only from relays before 0.1.0-alpha.4), `closed`. The host **never reconnects**, show the user a connect box and call `connectBridge` again.

One page can hold several connections (one `connectBridge` per connection string, each with its own tools registered), and one relay accepts several pages. The agent picks a page by the `tab` id (a UUID) or `label` that `status` lists, so give every page a `label`, and a `kind` if your relay config limits `kinds`. `kind` and `label` are lowercase letters, digits and `-`, starting with a letter, 32 at most, and `connectBridge` throws on anything else. `status` also shows the `origin` the relay saw, which is the one thing about a tab that the page can't claim.

## Tool conventions

- **`readOnlyHint: true`** makes a tool runnable with `read`. Leave it off for anything that changes state, so it goes through `call`.
- **Return `{ ok: false, error }`** for failures and refusals. The agent receives it as an error.
- **Ask a person before anything consequential**, in the page. Then call **`await confirmLive()`** and only continue on `true`:

  ```ts
  execute: async (input, { confirmLive }) => {
      if (!confirm("Delete this item?")) return { ok: false, error: "The user did not approve." };
      if (!(await confirmLive())) return { ok: false, error: "The call expired while waiting for approval." };
      await remove(input.id);
      return { ok: true };
  }
  ```

  A blocking dialog stops timers, so a call can be cancelled or time out while it is open. `confirmLive()` asks the relay once and `signal.aborted` flips to true the instant the deadline passes. Don't delete the checks.
- **Names**: keep a stable prefix scheme (`api.*`, `ui.*`) and describe it in `instructions`. Tool names must match `[A-Za-z0-9_.-]{1,128}`.
- **Replace the list** by registering and aborting tools (`registerTool(tool, { signal })`). The host sends the full list again on every change.
- **Treat inputs as untrusted.** They come from an agent that may have been steered by text it read.

## File inputs (`attach_file`)

With `extras.attachFile.dir` set in the config, the agent can send files **from that one folder** to a tab tool **whose `inputSchema.properties` has a `files` field**. (Without `dir` the tool does not exist.) The tool receives:

```ts
{ files: [{ name: string, type: string, base64: string, source: string }], index?: number }
```

`source` is the real path of the file on the user's machine. **Show it in your approval dialog** and ask before doing anything with the files. `index` selects one when the page has several file inputs. Don't trust `source` from any other path: `call` strips it from inputs. See [config.md](config.md) for what is allowed and why `dir` should be a dedicated folder.

## Local network access

When an https page connects to `ws://127.0.0.1`, recent Chrome may ask the user for "local network access" (`blocked` state if refused). Plain `http://localhost` dev pages connect without a prompt. Add your page's origin to `origins` in the config.

## No `crypto.subtle`?

The module computes the proof with WebCrypto, which browsers only offer on https pages and on `localhost`. On a plain `http` page served from another host it can't connect. Use https, or implement the HMAC yourself following [protocol.md](protocol.md).

## Sharing state between tabs

The relay keeps no state of your pages, so it can't go stale. To let the agent compare what several tabs hold, register a **read-only** tool named `state.<topic>` that returns what the tab believes now, and the agent's `ask` tool reads it on every tab in one go:

```ts
await host.registerTool({
    name: "state.cart",
    description: "What this tab shows in the cart",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
    execute: async () => ({ ok: true, result: { items: cart.items.length } }),
});
```

`ask({ topic: "cart" })` returns one answer per tab (`answered`, `failed`, `no-tool` or `not-read-only`, with the tab's id, label, kind and origin), so the agent can see where tabs disagree. A tab that doesn't answer in time (10 seconds at most, or `callTimeoutMs` if that is shorter) is marked `failed` and the others are still returned.

It shows what each tab says **now**. It doesn't say which one is right, and it doesn't tell the agent that a tab has changed since. A write in one tab may not be on screen in another yet, so read again after a write. Change notifications are on the [roadmap](roadmap.md).

