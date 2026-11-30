// The page's tools. The page and the tests both import this file, so the browser parts are passed in instead of used directly.

/**
 * @param {{
 *   notes: string[],
 *   ask: (message: string) => boolean,
 *   onChange?: () => void,
 * }} options
 *   notes is the page's list, ask shows the approval dialog (window.confirm in the page), onChange re-draws the list
 */
export function createTools({ notes, ask, onChange = () => {} }) {
    return [
        {
            name: "demo.listNotes",
            description: "Lists the notes on the page with their numbers",
            inputSchema: { type: "object", properties: {} },
            // read-only, so no approval is needed
            annotations: { readOnlyHint: true },
            execute: async () => ({ ok: true, result: notes.map((text, index) => ({ number: index + 1, text })) }),
        },
        {
            name: "demo.deleteNote",
            description: "Deletes a note by its number. A person has to approve it in the page.",
            inputSchema: { type: "object", properties: { number: { type: "integer", minimum: 1 } }, required: ["number"] },
            annotations: { consequentialHint: true },
            execute: async ({ number }, { signal, confirmLive }) => {
                const index = Number(number) - 1;
                if (!Number.isInteger(index) || index < 0 || index >= notes.length) return { ok: false, error: `There is no note number ${number}.` };
                const text = notes[index];
                // the dialog blocks the page, so the relay may have given up before the person answers
                if (!ask(`The agent wants to delete note ${number}:\n\n${text}`)) return { ok: false, error: "The person did not approve." };
                if (signal.aborted || !(await confirmLive())) return { ok: false, error: "The call expired or was cancelled while waiting for approval." };
                // the list may have changed while the dialog was open
                if (notes[index] !== text) return { ok: false, error: "The note changed while waiting for approval." };
                notes.splice(index, 1);
                onChange();
                return { ok: true, result: { deleted: text, remaining: notes.length } };
            },
        },
    ];
}
