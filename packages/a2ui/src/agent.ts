/**
 * Agent side: build A2UI messages without writing the JSON by hand, and pack them the way the A2UI MCP extension
 * says (`org.a2ui/ui`, `application/a2ui+json`) so a host that has a renderer can show them too.
 *
 * Nothing here talks to anything. It returns plain objects.
 */
import { A2UI_EXTENSION_ID, A2UI_MIME } from "./index.ts";
import { BASIC_CATALOG_ID } from "./catalog.ts";
import {
    A2UI_VERSION, type Action, type AgentMessage, type CallRendererFunctionMessage, type CheckRule, type Component, type CreateSurfaceMessage,
    type DataBinding, type Dynamic, type FunctionCall, type FunctionResponse,
} from "./types.ts";

export { A2UI_EXTENSION_ID, A2UI_MIME, A2UI_VERSION, BASIC_CATALOG_ID };

/** `{ "@path": "/a/b" }` */
export const path = (pointer: string): DataBinding => ({ "@path": pointer });

/** `{ "@call": name, args }` */
export const call = (name: string, args?: Record<string, unknown>): FunctionCall => (args ? { "@call": name, args } : { "@call": name });

/** `formatString("Hello ${/user/name}")` — the only way to join text and data, the spec has no `+`. */
export const format = (template: string): FunctionCall => call("formatString", { value: template });

/** `required` check on a path, with the message shown under the field. */
export const required = (pointer: string, message = "Required"): CheckRule => ({ condition: call("required", { value: path(pointer) }), message });

/** An action that tells the agent the user did something. Values in `context` may be bindings. */
export const event = (name: string, context?: Record<string, Dynamic>, userMessage?: Dynamic<string>): Action => ({
    event: { name, ...(context ? { context } : {}), ...(userMessage !== undefined ? { userMessage } : {}) },
});

type Props<T extends string> = Omit<Component, "id" | "component"> & { [K in T]?: unknown };
const make = <T extends string>(component: string) => (id: string, props: Props<T> = {}): Component => ({ id, component, ...props });

/** One builder per basic-catalog component: `ui.Text("title", { text: "Hello" })`. */
export const ui = {
    Text: make("Text"), Image: make("Image"), Icon: make("Icon"), Video: make("Video"), AudioPlayer: make("AudioPlayer"),
    Row: make("Row"), Column: make("Column"), List: make("List"), Card: make("Card"), Tabs: make("Tabs"), Modal: make("Modal"), Divider: make("Divider"),
    Button: make("Button"), TextField: make("TextField"), CheckBox: make("CheckBox"), ChoicePicker: make("ChoicePicker"), Slider: make("Slider"), DateTimeInput: make("DateTimeInput"),
};

/** A labelled button: the Text child is made for you. Returns both components, spread them into `components`. */
export function labelledButton(id: string, label: string, action: Action, variant?: "default" | "primary" | "borderless"): Component[] {
    return [ui.Text(`${id}-label`, { text: label }), ui.Button(id, { child: `${id}-label`, action, ...(variant ? { variant } : {}) })];
}

export interface SurfaceOptions {
    catalogId?: string;
    sendDataModel?: boolean;
    dataModel?: Record<string, unknown>;
}

export const createSurface = (surfaceId: string, components: Component[], options: SurfaceOptions = {}): CreateSurfaceMessage => ({
    version: A2UI_VERSION,
    createSurface: { surfaceId, catalogId: options.catalogId ?? BASIC_CATALOG_ID, ...(options.sendDataModel ? { sendDataModel: true } : {}), components, ...(options.dataModel ? { dataModel: options.dataModel } : {}) },
});

export const updateComponents = (surfaceId: string, components: Component[]): AgentMessage => ({ version: A2UI_VERSION, updateComponents: { surfaceId, components } });

/** `value: null` removes the key at `pointer`. */
export const updateDataModel = (surfaceId: string, value: unknown, pointer = "/"): AgentMessage => ({ version: A2UI_VERSION, updateDataModel: { surfaceId, path: pointer, value } });

export const deleteSurface = (surfaceId: string): AgentMessage => ({ version: A2UI_VERSION, deleteSurface: { surfaceId } });

export const callRendererFunction = (functionCallId: string, fn: FunctionCall, surfaceId?: string, catalogId = BASIC_CATALOG_ID): CallRendererFunctionMessage => ({
    version: A2UI_VERSION,
    callRendererFunction: { ...(surfaceId ? { surfaceId } : {}), functionCallId, callFunction: { ...fn, catalogId } },
});

export const agentFunctionResponse = (response: FunctionResponse): AgentMessage => ({ version: A2UI_VERSION, agentFunctionResponse: response });

/** What an MCP `CallToolResult` carries. Written out here so this package does not need the MCP SDK. */
export interface McpToolResult {
    content: Array<
        | { type: "text"; text: string }
        | { type: "resource"; resource: { uri: string; mimeType: string; text: string }; annotations?: { audience?: Array<"user" | "assistant"> } }
    >;
    _meta?: Record<string, unknown>;
    isError?: boolean;
}

/**
 * Packs messages the way the MCP extension says: a text summary for hosts without a renderer, the list as an
 * `application/a2ui+json` resource addressed to the user. With `uiOnly` the list goes in `_meta` instead, so it
 * stays out of the model's context.
 */
export function toToolResult(messages: AgentMessage[], summary: string, options: { uri?: string; uiOnly?: boolean; resourceUri?: string } = {}): McpToolResult {
    const result: McpToolResult = { content: [{ type: "text", text: summary }] };
    if (options.uiOnly) {
        result._meta = { [A2UI_EXTENSION_ID]: { messages, ...(options.resourceUri ? { resourceUri: options.resourceUri, mimeType: A2UI_MIME } : {}) } };
    } else {
        result.content.push({ type: "resource", resource: { uri: options.uri ?? "a2ui://messages", mimeType: A2UI_MIME, text: JSON.stringify(messages) }, annotations: { audience: ["user"] } });
        if (options.resourceUri) result._meta = { [A2UI_EXTENSION_ID]: { resourceUri: options.resourceUri, mimeType: A2UI_MIME } };
    }
    return result;
}

/**
 * Reads the messages out of a tool result, in the order the spec says (`_meta` list first, then the resources in
 * array order), skipping resources not meant for the user. Malformed JSON in a resource is refused, not half-read.
 */
export function messagesFromToolResult(result: Pick<McpToolResult, "content" | "_meta">): unknown[] {
    const out: unknown[] = [];
    const meta = result._meta?.[A2UI_EXTENSION_ID] as { messages?: unknown } | undefined;
    if (Array.isArray(meta?.messages)) out.push(...meta.messages);
    for (const item of result.content) {
        if (item.type !== "resource" || item.resource.mimeType.split(";")[0].trim().toLowerCase() !== A2UI_MIME) continue;
        const audience = item.annotations?.audience;
        if (audience && !audience.includes("user")) continue;
        const parsed: unknown = JSON.parse(item.resource.text);
        out.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    }
    return out;
}
