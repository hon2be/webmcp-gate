/**
 * A2UI v1.0 wire shapes, written from the JSON Schemas of the spec
 * (`specification/v1_0/json/agent_to_renderer.json`, `renderer_to_agent.json`, `common_types.json`).
 *
 * Direction is named from the page's point of view: **agent → renderer** are the messages an agent sends to draw
 * and update a surface, **renderer → agent** are the events the page sends back.
 */

/** The only protocol version this package speaks. */
export const A2UI_VERSION = "1.0";

/** `{ "@path": "/user/name" }` — a JSON Pointer into the surface's data model. A path without a leading `/` is relative to the current list item. */
export interface DataBinding {
    "@path": string;
}

/** `{ "@call": "formatString", "args": { … } }` — a catalog function call. */
export interface FunctionCall {
    "@call": string;
    args?: Record<string, unknown>;
    catalogId?: string;
}

/** A literal, a binding or a function call. The spec has typed variants (string, number …), the shape is the same. */
export type Dynamic<T = unknown> = T | DataBinding | FunctionCall;

/** Children of a layout component: ids, or a template that repeats one component for each item of a list in the data model. */
export type ChildList = string[] | { componentId: string; path: string };

/** What a component does when it is pressed. */
export type Action =
    | { event: { name: string; userMessage?: Dynamic<string>; context?: Record<string, Dynamic> } }
    | { functionCall: FunctionCall };

export interface CheckRule {
    condition: DataBinding | FunctionCall;
    message?: string;
}

export interface AccessibilityAttributes {
    label?: Dynamic<string>;
    description?: Dynamic<string>;
    live?: "off" | "polite" | "assertive";
    hidden?: Dynamic<boolean>;
}

/** Properties every component has. The rest depends on the catalog, so it is open. */
export interface Component {
    id: string;
    component: string;
    "@catalogId"?: string;
    "@accessibility"?: AccessibilityAttributes;
    "@metadata"?: { extensions?: Record<string, unknown> };
    "@checks"?: CheckRule[];
    [property: string]: unknown;
}

/** Why a message or a component was refused. Same codes as `renderer_to_agent.json`. */
export type ValidationCode = "VALIDATION_FAILED" | "UNALLOWED_PARENT" | "UNALLOWED_CHILD";

export interface CreateSurfaceMessage {
    version: typeof A2UI_VERSION;
    createSurface: {
        surfaceId: string;
        catalogId?: string;
        /** The renderer attaches this surface's data model to what it sends back to the agent. */
        sendDataModel?: boolean;
        components?: Component[];
        dataModel?: Record<string, unknown>;
        metadata?: { extensions?: Record<string, unknown> };
    };
}

export interface UpdateComponentsMessage {
    version: typeof A2UI_VERSION;
    updateComponents: { surfaceId: string; components: Component[] };
}

export interface UpdateDataModelMessage {
    version: typeof A2UI_VERSION;
    updateDataModel: {
        surfaceId: string;
        /** JSON Pointer. Missing or `/` means the whole model. */
        path?: string;
        /** `null` deletes the key at `path`. */
        value: unknown;
    };
}

export interface DeleteSurfaceMessage {
    version: typeof A2UI_VERSION;
    deleteSurface: { surfaceId: string };
}

export interface CallRendererFunctionMessage {
    version: typeof A2UI_VERSION;
    callRendererFunction: {
        surfaceId?: string;
        functionCallId: string;
        callFunction: FunctionCall & { catalogId: string };
    };
}

export interface FunctionResponse {
    functionCallId: string;
    value?: unknown;
    error?: { code: string; message: string };
}

export interface AgentFunctionResponseMessage {
    version: typeof A2UI_VERSION;
    agentFunctionResponse: FunctionResponse;
}

/** Everything an agent can send to a renderer. */
export type AgentMessage =
    | CreateSurfaceMessage
    | UpdateComponentsMessage
    | UpdateDataModelMessage
    | DeleteSurfaceMessage
    | CallRendererFunctionMessage
    | AgentFunctionResponseMessage;

export interface ActionEvent {
    name: string;
    surfaceId: string;
    sourceComponentId: string;
    /** ISO 8601. */
    timestamp: string;
    context: Record<string, unknown>;
    userMessage?: string;
    metadata?: { extensions?: Record<string, unknown> };
}

export type RendererError =
    | { code: ValidationCode; surfaceId: string; path: string; message: string }
    | { code: string; message: string; surfaceId?: string; functionCallId?: string };

/** Everything a renderer can send back to the agent. Exactly one of the four keys, plus `version`. */
export type RendererMessage =
    | { version: typeof A2UI_VERSION; action: ActionEvent }
    | { version: typeof A2UI_VERSION; callAgentFunction: { surfaceId: string; functionCallId: string; callFunction: FunctionCall } }
    | { version: typeof A2UI_VERSION; rendererFunctionResponse: FunctionResponse }
    | { version: typeof A2UI_VERSION; error: RendererError };

/** `renderer_data_model.json`: the data models of the surfaces that asked for `sendDataModel`. */
export interface RendererDataModel {
    version: typeof A2UI_VERSION;
    surfaces: Record<string, unknown>;
}

/** `renderer_capabilities.json`. */
export interface RendererCapabilities {
    [A2UI_VERSION]: { supportedCatalogIds: string[]; inlineCatalogs?: unknown[] };
}

/** One problem found while checking a message. */
export interface Issue {
    code: ValidationCode;
    /** JSON Pointer from the message list, e.g. `/2/createSurface/components/1/text`. */
    path: string;
    message: string;
}
