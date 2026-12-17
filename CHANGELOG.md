# Changelog

## 0.4.0 (protocol, hooks, client, server)

**Injection guard (on by default).** A tool result often carries text somebody else wrote (a cell, a title, a comment). When that text tries to instruct the agent ("ignore your previous instructions and …"), the agent can take it for an order. A new core hook, `gate.injection-guard` (`post-execute`, before the masker), finds such text with rules in English and Korean and wraps the result as `{ warning, suspicious, data }`. The data stays whole and nothing is refused, so a person's approval of a write is still the real guard. A result with nothing suspicious comes back untouched, so the shape that tools return does not change.

- A text too large or a value too deep to scan fully marks the result `partial: true`, so padding cannot hide a tail. Characters nobody sees (zero-width, soft hyphen, bidi marks) are dropped before matching.
- `@webmcp-gate/hooks` exports `createInjectionGuard`, `scanInjection`, `INJECTION_RULES` and the `InjectionJudge` interface. A judge (for example a small local model) scores a text and can only add a finding; if it fails, the answer of the rules stands. The relay ships rules only; a model is not bundled.
- The guard is a core hook: it cannot be disabled by `hooks.disable`.

Affected: every setup. Results that hold instruction-like text now come back wrapped, so a tool or an agent that read the raw result of such a text must read `data`. Nothing changes for other results.

## 0.3.1 (protocol, hooks, client, server)

**Security.** A person's approval is now re-checked before the call runs. Before, a call that a hook had asked a person to approve (`pre-call` hook returning `approve`) was sent without looking again: if it was cancelled, the tab left, the page re-registered the tool with another description, or the input changed while the person decided, the old "yes" still applied (and a call cancelled meanwhile could still be sent).

Now, after every answer, the relay and `runHooked` wait one turn and refuse the call if it was cancelled, the tab is no longer the same connected tab, or the tool, the input or the host's `stamp` read differently than before the question. The check is code, not a hook, so a hook cannot switch it off. `runHooked` takes the new options `signal`, `alive` and `stamp`.

Affected: 0.3.0 setups where a `pre-call` hook asks for approval (`approve`). Without such a hook nothing changes. Upgrade `@webmcp-gate/server` (the relay) and `@webmcp-gate/hooks`.

## 0.3.0

New package `@webmcp-gate/hooks` (lifecycle hooks and a fail-closed secret masker). The relay runs tool calls through hooks, masks results, errors, logs and approval texts, and reads `hooks` and `registerHooks` from a trusted config. See [docs/hooks.md](docs/hooks.md).
