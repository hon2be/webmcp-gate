# @webmcp-gate/a2ui

[A2UI](https://github.com/a2ui-project/a2ui) v1.0 for webmcp-gate: an agent describes an interface as JSON, the page draws it, and the person's actions come back.

- `@webmcp-gate/a2ui/agent`: builders and validation for A2UI messages (no I/O)
- `@webmcp-gate/a2ui/client`: `registerA2ui(host, { container })` — store, DOM renderer for the basic catalog, and the tab tools `a2ui.apply`, `a2ui.events`, `a2ui.describe`
- `@webmcp-gate/a2ui`: types, catalog, JSON Pointer helpers, validators

The relay turns on `a2ui_render` and `a2ui_events` with `extras: { a2ui: true }`. See [docs/a2ui.md](../../docs/a2ui.md).
