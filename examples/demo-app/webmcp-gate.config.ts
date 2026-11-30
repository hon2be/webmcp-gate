import type { Config } from "@webmcp-gate/server";

export default {
    name: "demo",
    // the demo page is served on port 3000, see README.md
    origins: ["http://localhost:3000"],
    instructions: "demo.* are tab tool names. Pass them as `name` to read or call.",

    // wraps one tab tool as an MCP tool of its own. z is the bundled zod, no import needed
    tools(server, bridge, z) {
        server.registerTool(
            "shout",
            { description: "Echoes text in upper case via the page", inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } },
            async ({ text }) => {
                const echoed = (await bridge.call("demo.echo", { text })) as { result?: string };
                return { content: [{ type: "text", text: String(echoed.result ?? "").toUpperCase() }] };
            },
        );
    },
} satisfies Config;
