# @webmcp-gate/protocol

Message types, constants and the connection string format shared by the [webmcp-gate](https://github.com/hon2be/webmcp-gate) relay and the browser client. No dependencies.

The page and the local relay prove they share a per-session pairing code with a mutual HMAC-SHA256 handshake, and the code itself is never sent.
The wire format and a test vector for writing your own client are in [docs/protocol.md](https://github.com/hon2be/webmcp-gate/blob/main/docs/protocol.md).

Most apps want [`@webmcp-gate/client`](https://www.npmjs.com/package/@webmcp-gate/client) instead.

Part of [webmcp-gate](https://github.com/hon2be/webmcp-gate).
