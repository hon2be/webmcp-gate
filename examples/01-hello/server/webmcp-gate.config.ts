import type { Config } from "@webmcp-gate/server";

export default {
    name: "hello",
    // the example page is served on this origin by examples/serve.mjs
    origins: ["http://localhost:3000"],
    instructions: "demo.echo is a tool of the page, not an MCP tool. Pass its name to read, for example read { \"name\": \"demo.echo\", \"input\": { \"text\": \"hi\" } }.",
} satisfies Config;
