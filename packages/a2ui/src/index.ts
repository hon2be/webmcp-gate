/**
 * `@webmcp-gate/a2ui` — A2UI (Agent-to-User Interface) v1.0.
 *
 * - this entry: the wire types, the basic catalog as data, JSON Pointer, and the message checks
 * - `@webmcp-gate/a2ui/agent`: builders for the agent side
 * - `@webmcp-gate/a2ui/client`: the renderer that runs in the page
 */

/** Identifiers the A2UI MCP extension reserves. */
export const A2UI_EXTENSION_ID = "org.a2ui/ui";
export const A2UI_MIME = "application/a2ui+json";

/** Names of the tab tools a page registers when it can show A2UI surfaces. The relay calls them. */
export const TAB_TOOLS = {
    /** Applies a message list. Not read-only. */
    apply: "a2ui.apply",
    /** The user's actions and renderer errors since a sequence number, waiting for new ones if asked. Read-only. */
    events: "a2ui.events",
    /** What the renderer supports and which surfaces are open. Read-only. */
    describe: "a2ui.describe",
} as const;

export * from "./types.ts";
export * from "./catalog.ts";
export * from "./pointer.ts";
export * from "./validate.ts";
