# @webmcp-gate/client

Runs in the page. `connectBridge({ connection })` joins a webmcp-gate relay and `registerTool` publishes the page's tools
(same shape as WebMCP's `registerTool`). The only dependency is `@webmcp-gate/protocol`.

```js
import { connectBridge } from "@webmcp-gate/client";
```

For a plain `<script type="module">` without a bundler use `@webmcp-gate/client/browser` (the protocol is bundled in).
Usage: [docs/integrating.md](https://github.com/hon2be/webmcp-gate/blob/main/docs/integrating.md).

Part of [webmcp-gate](https://github.com/hon2be/webmcp-gate).
