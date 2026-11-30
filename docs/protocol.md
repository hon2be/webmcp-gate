# Tab ↔ relay messages (version 1)

- Address: `ws://127.0.0.1:<port>/bridge`
- To connect, the `Origin` must be in the allowed list and the handshake below must finish within 5 seconds.
- **The pairing code is never sent.** A proof is `HMAC-SHA256(code, "<relay|tab>:<first nonce>:<second nonce>")` in hex.

| Direction | Message | Meaning |
|---|---|---|
| tab → relay | `{ type: "hello", protocol: 1, nonce, title, url }` | First message |
| relay → tab | `{ type: "challenge", nonce, proof }` | The relay proves first (`relay:tab:relay`). If it's wrong, the tab hangs up |
| tab → relay | `{ type: "auth", proof }` | The tab's proof (`tab:relay:tab`) |
| relay → tab | `{ type: "welcome", protocol: 1 }` | Accepted. The tab ignores any `call` before this |
| tab → relay | `{ type: "tools", tools: [{ name, description, inputSchema?, annotations? }] }` | The **full** current tool list (sent again on every change) |
| relay → tab | `{ type: "call", id, name, input, expiresAt }` | Run a tool. The tab must not run it after `expiresAt` (ms) |
| tab → relay | `{ type: "check", id }` | After a person approved: is this call still awaited? |
| relay → tab | `{ type: "checked", id, ok }` | If `ok` is false the tab must not run it |
| relay → tab | `{ type: "cancel", id }` | Cancel |
| tab → relay | `{ type: "result", id, result?, error? }` | Result. `result.ok === false` reaches the agent as an error |

The tab **does not reconnect.** If the connection drops, the user connects again.

| Close code | Meaning |
|---|---|
| 4001 | Wrong proof, or locked: too many wrong proofs, or too many `hello` messages in a minute |
| 4002 | Protocol version mismatch |
| 4003 | Another tab connected |
| 4004 | Malformed message |

The connection string pasted into the page is `wgate1.<port>.<code>` (the `1` is the protocol version). The code is 20 characters from `0-9 A-Z` without `I L O U`, in four groups of five: `XXXXX-XXXXX-XXXXX-XXXXX` (about 100 bits). Before the first release the code was 12 characters in three groups of four; the format changed while the protocol was still unreleased, so the version stays 1.

**The relay hands out its proof sparingly.** It sends a `challenge` to at most 10 `hello` messages per minute. The 11th gets close code 4001 (`locked`) and no `challenge`. A wrong `auth` proof still counts toward the existing lockout of 5 per minute. A client that connects once is never affected, and one that has to retry should wait.

## Tool annotations

`annotations.readOnlyHint === true` is what lets the agent run a tab tool with `read`. Anything else needs `call`. `consequentialHint` and `untrustedContentHint` are passed through for your page's own use.

## Implementing a client

You don't have to use `@webmcp-gate/client`. Any page code that speaks this protocol works, and `test/independent-client.mjs` is a client of under 70 lines written only from this document (it uses nothing but `ws` and `node:crypto`) that the end-to-end tests run against the real relay. The relay can't enforce what a client does, so **these are the client's duties**, and they are what the security of the connection rests on.

A client MUST:

1. Send `hello` first, with `protocol: 1` and a fresh random `nonce` (at least 128 bits) per connection.
2. **Verify the relay's proof in `challenge` before sending anything else.** The expected value is `HMAC-SHA256(code, "relay:<your nonce>:<relay nonce>")` in hex. If it differs, close the socket and send nothing (no `auth`, no `tools`): the program on the port does not know the code and may be posing as the relay.
3. Only then send `auth` with `HMAC-SHA256(code, "tab:<relay nonce>:<your nonce>")`.
4. **Ignore every `call` until `welcome` has arrived**, and only trust `welcome` after the relay's proof checked out.
5. Send `tools` with the **full** list after `welcome`, and again after every change.
6. **Not run a call after `expiresAt`** (milliseconds since the epoch). A blocking dialog stops timers, so compare against the clock when you resume, not only against a timer.
7. For anything that needs a person's approval: ask the person, **then send `check { id }` and run the tool only if `checked.ok` is true.** If `checked` doesn't come back in a few seconds, don't run it.
8. Stop a running call on `cancel`.
9. **Never send the code**, and **never reconnect by itself.** After a close, the user connects again with a fresh string.
10. Report a failure as `{ ok: false, error }` in `result.result`, or as `result.error`.

### Test vector

Use this to check your HMAC and your message text. The proofs below were produced by running the relay's implementation, and the test suite checks them against a plain HMAC as well (`test/conformance.test.mjs`).

| Item | Value |
|---|---|
| code | `7K3M9-XQ2A4-BDHP5-WNVY6` |
| tab nonce | `00112233445566778899aabbccddeeff` |
| relay nonce | `ffeeddccbbaa99887766554433221100` |
| relay proof text | `relay:00112233445566778899aabbccddeeff:ffeeddccbbaa99887766554433221100` |
| relay proof | `a890d07e07c2e190a03a7361c60153931d56b5b00358e587e1e8dad4e22fdb99` |
| tab proof text | `tab:ffeeddccbbaa99887766554433221100:00112233445566778899aabbccddeeff` |
| tab proof | `14069d4788a7f47d9cdce8ea7411d2d036c2fce9fe96ab57fd15fbaa26255856` |

The key is the code as UTF-8 text, dashes included. The hex is lower case.

Browsers only offer `crypto.subtle` on https pages and on `localhost`. On a plain `http` page from another host you have to bring your own HMAC-SHA256.
