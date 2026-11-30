import type { Config } from "@webmcp-gate/server";

export default {
    name: "approval",
    // the example page is served on this origin by examples/serve.mjs
    origins: ["http://localhost:3000"],
    instructions: "demo.* are tools of the page, not MCP tools. Pass them as `name` to read or call. delete_note is an MCP tool of its own.",

    // z is the zod the relay bundles, so the config needs no import for it
    tools(server, bridge, z) {
        // One MCP tool built from two page tools: look first, then ask the page to delete
        server.registerTool(
            "delete_note",
            {
                description: "Deletes a note on the page by its number. The person approves it in the page.",
                inputSchema: { number: z.number().int().min(1) },
                annotations: { readOnlyHint: false, destructiveHint: true },
            },
            async ({ number }) => {
                const listed = (await bridge.call("demo.listNotes", {})) as { result?: Array<{ number: number }> };
                if (!listed.result?.some((note) => note.number === number)) {
                    return { isError: true, content: [{ type: "text", text: `The page has no note number ${number}.` }] };
                }
                const deleted = (await bridge.call("demo.deleteNote", { number })) as { ok?: boolean };
                // a tab tool reports a refusal as { ok: false }
                return { isError: deleted.ok === false, content: [{ type: "text", text: JSON.stringify(deleted) }] };
            },
        );
    },
} satisfies Config;
