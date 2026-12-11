# Changelog

## 0.3.1 (protocol, hooks, client, server)

**Security.** A person's approval is now re-checked before the call runs. Before, a call that a hook had asked a person to approve (`pre-call` hook returning `approve`) was sent without looking again: if it was cancelled, the tab left, the page re-registered the tool with another description, or the input changed while the person decided, the old "yes" still applied (and a call cancelled meanwhile could still be sent).

Now, after every answer, the relay and `runHooked` wait one turn and refuse the call if it was cancelled, the tab is no longer the same connected tab, or the tool, the input or the host's `stamp` read differently than before the question. The check is code, not a hook, so a hook cannot switch it off. `runHooked` takes the new options `signal`, `alive` and `stamp`.

Affected: 0.3.0 setups where a `pre-call` hook asks for approval (`approve`). Without such a hook nothing changes. Upgrade `@webmcp-gate/server` (the relay) and `@webmcp-gate/hooks`.

## 0.3.0

New package `@webmcp-gate/hooks` (lifecycle hooks and a fail-closed secret masker). The relay runs tool calls through hooks, masks results, errors, logs and approval texts, and reads `hooks` and `registerHooks` from a trusted config. See [docs/hooks.md](docs/hooks.md).
