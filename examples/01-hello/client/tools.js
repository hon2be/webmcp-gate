// The page's tools. The page and the tests both import this file, so nothing here may touch the DOM.

/**
 * @param {{ onCall?: (name: string, input: Record<string, unknown>) => void }} [options]
 *   onCall lets the page show what the agent did
 */
export function createTools({ onCall = () => {} } = {}) {
    return [
        {
            name: "demo.echo",
            description: "Returns the text it is given",
            inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
            // read-only, so the agent can run it with `read` and nobody has to approve it
            annotations: { readOnlyHint: true },
            execute: async (input) => {
                onCall("demo.echo", input);
                return { ok: true, result: String(input.text ?? "") };
            },
        },
    ];
}
