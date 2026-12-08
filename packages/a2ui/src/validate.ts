/**
 * Structural checks of A2UI v1.0 messages, with no schema engine: the spec's JSON Schemas say the same things,
 * but running them needs a validator library, and the page and the relay should stay free of one.
 *
 * The checks are the ones that decide whether a surface can be drawn: envelopes, ids, required properties,
 * child references, bindings and function names. A catalog the checker does not know (a custom one) only gets
 * the envelope checks, the renderer that has that catalog is the one that knows the rest.
 *
 * `path` of an {@link Issue} is a JSON Pointer from the list, so an agent that gets it back can find the line.
 */
import { BASIC_CATALOG_ID, BASIC_COMPONENTS, BASIC_FUNCTIONS } from "./catalog.ts";
import { A2UI_VERSION, type AgentMessage, type Issue, type RendererMessage } from "./types.ts";

const MESSAGE_KEYS = ["createSurface", "updateComponents", "updateDataModel", "deleteSurface", "callRendererFunction", "agentFunctionResponse"] as const;
const MAX_MESSAGES = 200;
const MAX_COMPONENTS = 5_000;
const MAX_ID = 256;
const MAX_DEPTH = 24;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_ID;

const fail = (path: string, message: string): Issue => ({ code: "VALIDATION_FAILED", path, message });

/** Is it the basic catalog (or none named, which means the default)? Anything else is a catalog this package can't judge. */
export const isBasicCatalog = (catalogId: unknown): boolean => catalogId === undefined || catalogId === BASIC_CATALOG_ID;

/** Dynamic values: every `@path` must be a string and every `@call` a function the catalog has. */
function checkDynamic(value: unknown, path: string, issues: Issue[], depth = 0): void {
    if (depth > MAX_DEPTH) {
        issues.push(fail(path, `Nested deeper than ${MAX_DEPTH} levels.`));
        return;
    }
    if (Array.isArray(value)) {
        value.forEach((item, index) => checkDynamic(item, `${path}/${index}`, issues, depth + 1));
        return;
    }
    if (!isObject(value)) return;
    if ("@path" in value && typeof value["@path"] !== "string") issues.push(fail(`${path}/@path`, "@path must be a JSON Pointer string."));
    if ("@call" in value) {
        const name = value["@call"];
        if (typeof name !== "string") issues.push(fail(`${path}/@call`, "@call must be a function name."));
        else if (value.catalogId === undefined && !BASIC_FUNCTIONS.includes(name) && name !== "@index") {
            issues.push(fail(`${path}/@call`, `Unknown function "${name}". The basic catalog has: ${BASIC_FUNCTIONS.join(", ")}.`));
        }
    }
    for (const [key, item] of Object.entries(value)) checkDynamic(item, `${path}/${key}`, issues, depth + 1);
}

/** One component, against the basic catalog (use it only for a surface whose catalog is basic). */
export function validateBasicComponent(component: unknown, path: string): Issue[] {
    const issues: Issue[] = [];
    if (!isObject(component)) return [fail(path, "A component is an object.")];
    if (!isId(component.id)) issues.push(fail(`${path}/id`, "A component needs a string id."));
    if (typeof component.component !== "string") return [...issues, fail(`${path}/component`, "A component needs a component name.")];
    if (component.component === "Surface") return [...issues, fail(`${path}/component`, "Surface is reserved, createSurface makes it.")];
    const spec = BASIC_COMPONENTS[component.component];
    if (!spec) return [...issues, fail(`${path}/component`, `Unknown component "${component.component}". The basic catalog has: ${Object.keys(BASIC_COMPONENTS).join(", ")}.`)];

    for (const key of spec.required) if (!(key in component)) issues.push(fail(`${path}/${key}`, `${component.component} needs "${key}".`));
    for (const key of Object.keys(component)) {
        if (key === "id" || key === "component" || key.startsWith("@")) continue;
        if (!spec.props.includes(key)) issues.push(fail(`${path}/${key}`, `${component.component} has no property "${key}". It has: ${spec.props.filter((prop) => !prop.startsWith("@")).join(", ")}.`));
    }
    for (const key of spec.single ?? []) {
        if (key in component && !isId(component[key])) issues.push(fail(`${path}/${key}`, `"${key}" is the id of one component, not a nested component.`));
    }
    for (const key of spec.list ?? []) {
        const list = component[key];
        if (list === undefined) continue;
        const template = isObject(list) && isId(list.componentId) && typeof list.path === "string";
        if (!template && !(Array.isArray(list) && list.every(isId))) {
            issues.push(fail(`${path}/${key}`, `"${key}" is a list of component ids, or {componentId, path}. Components cannot be nested inline.`));
        }
    }
    if (component.component === "Tabs" && "tabs" in component) {
        const tabs = component.tabs;
        if (!Array.isArray(tabs) || tabs.length === 0) issues.push(fail(`${path}/tabs`, "tabs is a non-empty list of {title, child}."));
        else tabs.forEach((tab, index) => {
            if (!isObject(tab) || !("title" in tab) || !isId(tab.child)) issues.push(fail(`${path}/tabs/${index}`, "A tab is {title, child} where child is a component id."));
        });
    }
    for (const [key, allowed] of Object.entries(spec.enums ?? {})) {
        const given = component[key];
        if (typeof given === "string" && !allowed.includes(given)) issues.push(fail(`${path}/${key}`, `"${key}" is one of: ${allowed.join(", ")}.`));
    }
    if (component["@checks"] !== undefined && !Array.isArray(component["@checks"])) issues.push(fail(`${path}/@checks`, "@checks is a list of {condition, message}."));
    checkDynamic(component, path, issues);
    return issues;
}

/** The `components` list of a message. `catalog` is `null` when the surface's catalog is not the basic one. */
function checkComponents(components: unknown, path: string, basic: boolean, issues: Issue[], strictNames: boolean): void {
    if (!Array.isArray(components) || components.length === 0) {
        issues.push(fail(path, "components is a non-empty list."));
        return;
    }
    if (components.length > MAX_COMPONENTS) {
        issues.push(fail(path, `At most ${MAX_COMPONENTS} components in one message.`));
        return;
    }
    const seen = new Set<string>();
    components.forEach((component, index) => {
        const at = `${path}/${index}`;
        if (basic) {
            const found = validateBasicComponent(component, at);
            // in updateComponents the catalog of the surface is not known here, an unknown name is left to the renderer
            issues.push(...(strictNames ? found : found.filter((issue) => !/\/component$/.test(issue.path) || !issue.message.startsWith("Unknown component"))));
        } else if (!isObject(component) || !isId(component.id) || typeof component.component !== "string") {
            issues.push(fail(at, "A component needs a string id and a component name."));
        }
        if (isObject(component) && isId(component.id)) {
            if (seen.has(component.id)) issues.push(fail(`${at}/id`, `The id "${component.id}" is used twice in this list.`));
            seen.add(component.id);
        }
    });
}

/** What a stateful caller knows that the stateless check does not. */
export interface MessageContext {
    /** The catalog of an open surface, `undefined` when there is none. Lets `updateComponents` be judged against the right catalog. */
    catalogOf?: (surfaceId: string) => string | undefined;
}

function checkMessage(message: unknown, at: string, issues: Issue[], context: MessageContext = {}): void {
    if (!isObject(message)) {
        issues.push(fail(at, "A message is an object."));
        return;
    }
    if (message.version !== A2UI_VERSION) issues.push(fail(`${at}/version`, `version must be "${A2UI_VERSION}".`));
    const keys = Object.keys(message).filter((key) => key !== "version");
    const kind = keys.filter((key): key is (typeof MESSAGE_KEYS)[number] => (MESSAGE_KEYS as readonly string[]).includes(key));
    if (kind.length !== 1 || keys.length !== 1) {
        issues.push(fail(at, `A message has "version" and exactly one of: ${MESSAGE_KEYS.join(", ")}.`));
        return;
    }
    const body = message[kind[0]];
    const here = `${at}/${kind[0]}`;
    if (!isObject(body)) {
        issues.push(fail(here, `${kind[0]} is an object.`));
        return;
    }
    const surfaceId = () => {
        if (!isId(body.surfaceId)) issues.push(fail(`${here}/surfaceId`, "surfaceId is a non-empty string."));
    };
    switch (kind[0]) {
        case "createSurface":
            surfaceId();
            if (body.catalogId !== undefined && typeof body.catalogId !== "string") issues.push(fail(`${here}/catalogId`, "catalogId is a string."));
            if (body.sendDataModel !== undefined && typeof body.sendDataModel !== "boolean") issues.push(fail(`${here}/sendDataModel`, "sendDataModel is a boolean."));
            if (body.dataModel !== undefined && !isObject(body.dataModel)) issues.push(fail(`${here}/dataModel`, "dataModel is an object."));
            if (body.components !== undefined) checkComponents(body.components, `${here}/components`, isBasicCatalog(body.catalogId), issues, true);
            break;
        case "updateComponents":
            surfaceId();
            if (context.catalogOf) {
                const known = typeof body.surfaceId === "string" ? context.catalogOf(body.surfaceId) : undefined;
                checkComponents(body.components, `${here}/components`, known === undefined || isBasicCatalog(known), issues, true);
            } else {
                // the surface's catalog is not known to a stateless check, so only the basic shape is judged and unknown names are left alone
                checkComponents(body.components, `${here}/components`, true, issues, false);
            }
            break;
        case "updateDataModel":
            surfaceId();
            if (!("value" in body)) issues.push(fail(`${here}/value`, "value is required. null deletes the key at path."));
            if (body.path !== undefined && (typeof body.path !== "string" || (body.path !== "" && !body.path.startsWith("/")))) issues.push(fail(`${here}/path`, "path is a JSON Pointer such as /user/name."));
            break;
        case "deleteSurface":
            surfaceId();
            break;
        case "callRendererFunction":
            if (!isId(body.functionCallId)) issues.push(fail(`${here}/functionCallId`, "functionCallId is a non-empty string."));
            if (!isObject(body.callFunction) || typeof body.callFunction["@call"] !== "string" || typeof body.callFunction.catalogId !== "string") {
                issues.push(fail(`${here}/callFunction`, "callFunction is {\"@call\", \"catalogId\", args}."));
            }
            break;
        case "agentFunctionResponse":
            if (!isId(body.functionCallId)) issues.push(fail(`${here}/functionCallId`, "functionCallId is a non-empty string."));
            if (("value" in body) === ("error" in body)) issues.push(fail(here, "Give exactly one of value or error."));
            break;
    }
}

/** Checks one message at position `index` of its list. A renderer uses this to refuse a message and carry on with the next. */
export function validateAgentMessage(message: unknown, index = 0, context: MessageContext = {}): Issue[] {
    const issues: Issue[] = [];
    checkMessage(message, `/${index}`, issues, context);
    return issues;
}

/**
 * Checks a message list from an agent.
 * Returns the typed list when it has no issues, otherwise `null` with every issue found (not only the first), so the agent can fix them in one go.
 */
export function validateAgentMessages(input: unknown): { messages: AgentMessage[] | null; issues: Issue[] } {
    const issues: Issue[] = [];
    if (!Array.isArray(input)) return { messages: null, issues: [fail("", "Send a JSON array of messages.")] };
    if (input.length === 0 || input.length > MAX_MESSAGES) return { messages: null, issues: [fail("", `Send between 1 and ${MAX_MESSAGES} messages.`)] };
    input.forEach((message, index) => checkMessage(message, `/${index}`, issues));
    return issues.length ? { messages: null, issues } : { messages: input as AgentMessage[], issues };
}

/** Checks one message coming from a page (the agent receives these). Used by tests and by agents that want to be strict. */
export function validateRendererMessage(input: unknown): Issue[] {
    if (!isObject(input) || input.version !== A2UI_VERSION) return [fail("", `A renderer message is an object with version "${A2UI_VERSION}".`)];
    const keys = Object.keys(input).filter((key) => key !== "version");
    if (keys.length !== 1 || !["action", "callAgentFunction", "rendererFunctionResponse", "error"].includes(keys[0])) {
        return [fail("", "A renderer message has exactly one of: action, callAgentFunction, rendererFunctionResponse, error.")];
    }
    const body = input[keys[0]];
    if (!isObject(body)) return [fail(`/${keys[0]}`, `${keys[0]} is an object.`)];
    const issues: Issue[] = [];
    if (keys[0] === "action") {
        for (const key of ["name", "surfaceId", "sourceComponentId", "timestamp"]) if (typeof body[key] !== "string") issues.push(fail(`/action/${key}`, `${key} is a string.`));
        if (!isObject(body.context)) issues.push(fail("/action/context", "context is an object."));
    }
    return issues;
}

export type { RendererMessage };
