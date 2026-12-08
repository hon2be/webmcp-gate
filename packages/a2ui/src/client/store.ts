/**
 * The renderer's model: open surfaces, their components and data, and the queue of what goes back to the agent.
 * No DOM here, so it runs (and is tested) anywhere. `dom.ts` draws it.
 *
 * Messages are applied one at a time, in order. A message that is wrong is refused and reported, and the next one
 * still runs: that is what the spec asks, and it lets an agent fix one line of a long list.
 */
import { BASIC_CATALOG_ID } from "../catalog.ts";
import { formatPointer, getAt, parsePointer, setAt } from "../pointer.ts";
import {
    A2UI_VERSION, type Action, type AgentMessage, type Component, type FunctionCall, type FunctionResponse, type Issue, type RendererDataModel, type RendererError,
    type RendererMessage,
} from "../types.ts";
import { isBasicCatalog, validateAgentMessage, validateBasicComponent } from "../validate.ts";
import { A2uiFunctionError, evaluate, type A2uiFunction, type EvalContext } from "./evaluate.ts";

export interface StoreOptions {
    /** Catalog ids this renderer can draw. Default: the basic catalog. A `createSurface` for any other is refused. */
    supportedCatalogIds?: string[];
    /** Language for numbers, dates and plurals. Default: the page's. */
    locale?: string;
    now?: () => Date;
    /** Functions added to the basic ones, for a custom catalog. */
    functions?: Record<string, A2uiFunction>;
    /** Called for `openUrl`, which only runs from something the user pressed. Default: `window.open` without access to the opener. */
    openUrl?: (url: string) => void;
    /** Surfaces open at once. */
    maxSurfaces?: number;
    /** Events kept for the agent to read. The oldest are dropped. */
    eventLimit?: number;
    /** How long `callAgent` waits for the answer. */
    agentCallTimeoutMs?: number;
}

export interface Surface {
    surfaceId: string;
    catalogId: string;
    sendDataModel: boolean;
    components: Map<string, Component>;
    dataModel: unknown;
    metadata?: { extensions?: Record<string, unknown> };
}

export interface SurfaceSummary {
    surfaceId: string;
    catalogId: string;
    components: number;
    /** The surface has a component with id `root`, so it can be drawn. */
    hasRoot: boolean;
    sendDataModel: boolean;
}

export type StoreEvent =
    | { type: "surface"; surfaceId: string; change: "created" | "components" | "deleted" }
    | { type: "data"; surfaceId: string; tokens: readonly string[]; origin?: unknown };

export interface ApplyReport {
    /** Messages that took effect. */
    applied: number;
    /** Messages refused, as the agent should read them (the shape of the spec's `error`). */
    errors: RendererError[];
    /** Things that are not wrong yet, like a child that is not defined (it may come in the next message). */
    warnings: string[];
    surfaces: SurfaceSummary[];
}

/** One thing queued for the agent. `seq` only grows, so the agent can ask for what is newer than what it saw. */
export interface QueuedEvent {
    seq: number;
    message: RendererMessage;
    /** For an `action` on a surface that asked for `sendDataModel`: its data as it was when the button was pressed. */
    dataModel?: RendererDataModel;
}

const DEFAULTS = { maxSurfaces: 16, eventLimit: 500, agentCallTimeoutMs: 60_000 } as const;
const MAX_VALUE_CHARS = 1_000_000;
const MAX_RUNTIME_ERRORS = 50;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export class A2uiStore {
    readonly supportedCatalogIds: string[];
    private readonly surfacesById = new Map<string, Surface>();
    private readonly listeners = new Set<(event: StoreEvent) => void>();
    private readonly queue: QueuedEvent[] = [];
    private readonly waiters = new Set<() => void>();
    private readonly pendingAgentCalls = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    private readonly reported = new Set<string>();
    private seq = 0;
    private callCounter = 0;
    private runtimeErrors = 0;

    constructor(private readonly options: StoreOptions = {}) {
        this.supportedCatalogIds = options.supportedCatalogIds ?? [BASIC_CATALOG_ID];
    }

    // ---- reading ----------------------------------------------------------------------------------------------

    surface(surfaceId: string): Surface | undefined {
        return this.surfacesById.get(surfaceId);
    }

    summaries(): SurfaceSummary[] {
        return [...this.surfacesById.values()].map(summarize);
    }

    subscribe(listener: (event: StoreEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** `renderer_capabilities.json` */
    capabilities(): { "1.0": { supportedCatalogIds: string[] } } {
        return { [A2UI_VERSION]: { supportedCatalogIds: [...this.supportedCatalogIds] } };
    }

    /** The data of the surfaces that asked for `sendDataModel`, or `undefined` when none did. */
    rendererDataModel(): RendererDataModel | undefined {
        const surfaces: Record<string, unknown> = {};
        for (const surface of this.surfacesById.values()) if (surface.sendDataModel) surfaces[surface.surfaceId] = structuredClone(surface.dataModel);
        return Object.keys(surfaces).length ? { version: A2UI_VERSION, surfaces } : undefined;
    }

    /** Context for reading values in a surface. `base` is the list item being drawn. */
    context(surface: Surface, base: readonly string[] = [], index?: number, userActivated = false): EvalContext {
        return {
            data: surface.dataModel,
            base,
            index,
            locale: this.options.locale ?? (typeof navigator !== "undefined" ? navigator.language : "en-US"),
            now: this.options.now ?? (() => new Date()),
            userActivated,
            openUrl: this.options.openUrl ?? defaultOpenUrl,
            functions: this.options.functions,
        };
    }

    /**
     * Reads a value for drawing. A function that fails gives `undefined` and one error to the agent (the same one is not repeated),
     * so a bad expression shows as an empty field, not a broken surface.
     */
    read(surface: Surface, value: unknown, base: readonly string[] = [], index?: number): unknown {
        try {
            return evaluate(value, this.context(surface, base, index));
        } catch (error) {
            this.reportRuntime(error, surface.surfaceId);
            return undefined;
        }
    }

    // ---- messages from the agent -------------------------------------------------------------------------------

    /** Applies a list. Never throws: what went wrong is in the report. */
    apply(input: unknown): ApplyReport {
        const errors: RendererError[] = [];
        const warnings: string[] = [];
        const touched = new Set<string>();
        let applied = 0;
        const list = Array.isArray(input) ? input : [input];
        if (list.length > 200) {
            return { applied, errors: [{ code: "VALIDATION_FAILED", surfaceId: "", path: "", message: "At most 200 messages at once." }], warnings, surfaces: this.summaries() };
        }
        list.forEach((message, index) => {
            const issues = validateAgentMessage(message, index, { catalogOf: (id) => this.surfacesById.get(id)?.catalogId });
            if (issues.length) {
                errors.push(...issues.map((issue) => toError(issue, surfaceIdOf(message))));
                return;
            }
            try {
                const surfaceId = this.applyOne(message as AgentMessage, index, errors);
                if (surfaceId === undefined) return;
                applied += 1;
                if (surfaceId) touched.add(surfaceId);
            } catch (error) {
                errors.push({ code: "VALIDATION_FAILED", surfaceId: surfaceIdOf(message), path: `/${index}`, message: error instanceof Error ? error.message : String(error) });
            }
        });
        for (const id of touched) {
            const surface = this.surfacesById.get(id);
            if (surface) warnings.push(...problemsOf(surface, errors));
        }
        return { applied, errors, warnings, surfaces: this.summaries() };
    }

    /** Returns the surface id it changed, `""` when none, `undefined` when it was refused (and said so in `errors`). */
    private applyOne(message: AgentMessage, index: number, errors: RendererError[]): string | undefined {
        const at = `/${index}`;
        if ("createSurface" in message) {
            const body = message.createSurface;
            const refuse = (code: string, text: string): undefined => {
                errors.push({ code, surfaceId: body.surfaceId, message: text });
                return undefined;
            };
            if (this.surfacesById.has(body.surfaceId)) return refuse("SURFACE_EXISTS", `Surface ${body.surfaceId} is already open. Send deleteSurface first, a surfaceId is not reused.`);
            if (this.surfacesById.size >= (this.options.maxSurfaces ?? DEFAULTS.maxSurfaces)) return refuse("TOO_MANY_SURFACES", `At most ${this.options.maxSurfaces ?? DEFAULTS.maxSurfaces} surfaces are open. Delete one first.`);
            const catalogId = body.catalogId ?? BASIC_CATALOG_ID;
            if (!this.supportedCatalogIds.includes(catalogId)) return refuse("UNSUPPORTED_CATALOG", `This renderer has no catalog ${catalogId}. It has: ${this.supportedCatalogIds.join(", ")}.`);
            if (body.dataModel !== undefined && JSON.stringify(body.dataModel).length > MAX_VALUE_CHARS) return refuse("TOO_LARGE", "The data model is too large.");
            const surface: Surface = {
                surfaceId: body.surfaceId, catalogId, sendDataModel: body.sendDataModel === true, components: new Map(),
                dataModel: body.dataModel ? structuredClone(body.dataModel) : {}, metadata: body.metadata,
            };
            this.surfacesById.set(surface.surfaceId, surface);
            for (const component of body.components ?? []) surface.components.set(component.id, component);
            this.emit({ type: "surface", surfaceId: surface.surfaceId, change: "created" });
            return surface.surfaceId;
        }
        if ("updateComponents" in message) {
            const body = message.updateComponents;
            const surface = this.surfacesById.get(body.surfaceId);
            if (!surface) {
                errors.push({ code: "UNKNOWN_SURFACE", surfaceId: body.surfaceId, message: `No surface ${body.surfaceId} is open. Send createSurface first.` });
                return undefined;
            }
            for (const component of body.components) surface.components.set(component.id, component);
            this.emit({ type: "surface", surfaceId: surface.surfaceId, change: "components" });
            return surface.surfaceId;
        }
        if ("updateDataModel" in message) {
            const body = message.updateDataModel;
            const surface = this.surfacesById.get(body.surfaceId);
            if (!surface) {
                errors.push({ code: "UNKNOWN_SURFACE", surfaceId: body.surfaceId, message: `No surface ${body.surfaceId} is open. Send createSurface first.` });
                return undefined;
            }
            if (body.value !== null && JSON.stringify(body.value ?? null).length > MAX_VALUE_CHARS) {
                errors.push({ code: "TOO_LARGE", surfaceId: body.surfaceId, message: "The value is too large." });
                return undefined;
            }
            const tokens = parsePointer(body.path ?? "/");
            if (tokens.length === 0 && body.value !== null && !isObject(body.value)) {
                errors.push({ code: "VALIDATION_FAILED", surfaceId: body.surfaceId, path: `${at}/updateDataModel/value`, message: "The whole data model is an object." });
                return undefined;
            }
            this.write(surface, tokens, body.value === null ? null : structuredClone(body.value));
            return surface.surfaceId;
        }
        if ("deleteSurface" in message) {
            const { surfaceId } = message.deleteSurface;
            if (!this.surfacesById.delete(surfaceId)) {
                errors.push({ code: "UNKNOWN_SURFACE", surfaceId, message: `No surface ${surfaceId} is open.` });
                return undefined;
            }
            this.emit({ type: "surface", surfaceId, change: "deleted" });
            return "";
        }
        if ("callRendererFunction" in message) {
            this.runRendererFunction(message.callRendererFunction);
            return "";
        }
        const response = message.agentFunctionResponse;
        const pending = this.pendingAgentCalls.get(response.functionCallId);
        if (!pending) {
            errors.push({ code: "UNKNOWN_FUNCTION_CALL", functionCallId: response.functionCallId, message: "No call with this functionCallId is waiting for an answer." });
            return undefined;
        }
        clearTimeout(pending.timer);
        this.pendingAgentCalls.delete(response.functionCallId);
        if (response.error) pending.reject(new A2uiFunctionError(response.error.code, response.error.message));
        else pending.resolve(response.value);
        return "";
    }

    private runRendererFunction(body: { surfaceId?: string; functionCallId: string; callFunction: FunctionCall & { catalogId: string } }): void {
        const respond = (response: Omit<FunctionResponse, "functionCallId">) =>
            this.enqueue({ version: A2UI_VERSION, rendererFunctionResponse: { functionCallId: body.functionCallId, ...response } });
        if (!this.supportedCatalogIds.includes(body.callFunction.catalogId)) {
            respond({ error: { code: "UNSUPPORTED_CATALOG", message: `No catalog ${body.callFunction.catalogId}.` } });
            return;
        }
        const surface = body.surfaceId ? this.surfacesById.get(body.surfaceId) : undefined;
        if (body.surfaceId && !surface) {
            respond({ error: { code: "UNKNOWN_SURFACE", message: `No surface ${body.surfaceId} is open.` } });
            return;
        }
        try {
            // an agent may not run what needs a person: userActivated stays false
            const context = this.context(surface ?? { surfaceId: "", catalogId: body.callFunction.catalogId, sendDataModel: false, components: new Map(), dataModel: {} });
            respond({ value: evaluate(body.callFunction, context) ?? null });
        } catch (error) {
            respond({ error: { code: error instanceof A2uiFunctionError ? error.code : "EXECUTION_ERROR", message: error instanceof Error ? error.message : String(error) } });
        }
    }

    // ---- data written by the user -------------------------------------------------------------------------------

    /** The user changed a bound field. `origin` is the element, so it can skip redrawing itself. */
    setData(surfaceId: string, tokens: readonly string[], value: unknown, origin?: unknown): void {
        const surface = this.surfacesById.get(surfaceId);
        if (surface) this.write(surface, tokens, value, origin);
    }

    private write(surface: Surface, tokens: readonly string[], value: unknown, origin?: unknown): void {
        surface.dataModel = setAt(surface.dataModel, tokens, value);
        this.emit({ type: "data", surfaceId: surface.surfaceId, tokens, origin });
    }

    // ---- what goes back to the agent -------------------------------------------------------------------------------

    /**
     * A person pressed something. `base` and `index` are the list item the component sits in, so its bindings read the right row.
     * Returns the problems that kept it from running (none when it ran).
     */
    dispatchAction(surfaceId: string, sourceComponentId: string, action: Action, base: readonly string[] = [], index?: number): void {
        const surface = this.surfacesById.get(surfaceId);
        if (!surface) return;
        try {
            const context = this.context(surface, base, index, true);
            if ("event" in action) {
                const context_: Record<string, unknown> = {};
                for (const [key, value] of Object.entries(action.event.context ?? {})) context_[key] = evaluate(value, context) ?? null;
                const userMessage = action.event.userMessage === undefined ? undefined : evaluate(action.event.userMessage, context);
                // the data goes with the press and nothing else, so what a person types and never sends stays on the page
                this.enqueue({
                    version: A2UI_VERSION,
                    action: {
                        name: action.event.name, surfaceId, sourceComponentId, timestamp: (this.options.now?.() ?? new Date()).toISOString(), context: context_,
                        ...(typeof userMessage === "string" && userMessage ? { userMessage } : {}),
                    },
                }, surface.sendDataModel ? { version: A2UI_VERSION, surfaces: { [surfaceId]: structuredClone(surface.dataModel) } } : undefined);
            } else {
                evaluate(action.functionCall, context);
            }
        } catch (error) {
            this.reportRuntime(error, surfaceId);
        }
    }

    /** Asks the agent to run a function and waits for `agentFunctionResponse`. Rejects on timeout or when the agent answers with an error. */
    callAgent(surfaceId: string, callFunction: FunctionCall): Promise<unknown> {
        this.callCounter += 1;
        const functionCallId = `call-${Date.now().toString(36)}-${this.callCounter}`;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingAgentCalls.delete(functionCallId);
                reject(new A2uiFunctionError("TIMEOUT", "The agent did not answer in time."));
            }, this.options.agentCallTimeoutMs ?? DEFAULTS.agentCallTimeoutMs);
            this.pendingAgentCalls.set(functionCallId, { resolve, reject, timer });
            this.enqueue({ version: A2UI_VERSION, callAgentFunction: { surfaceId, functionCallId, callFunction } });
        });
    }

    /** Reports a problem found while drawing or running an action. Each distinct problem once, and a ceiling overall. */
    reportRuntime(error: unknown, surfaceId: string): void {
        const code = error instanceof A2uiFunctionError ? error.code : "EXECUTION_ERROR";
        const message = error instanceof Error ? error.message : String(error);
        const key = `${surfaceId}|${code}|${message}`;
        if (this.reported.has(key) || this.runtimeErrors >= MAX_RUNTIME_ERRORS) return;
        this.reported.add(key);
        this.runtimeErrors += 1;
        this.enqueue({ version: A2UI_VERSION, error: { code, message, surfaceId } });
    }

    private enqueue(message: RendererMessage, dataModel?: RendererDataModel): void {
        this.seq += 1;
        this.queue.push({ seq: this.seq, message, ...(dataModel ? { dataModel } : {}) });
        const limit = this.options.eventLimit ?? DEFAULTS.eventLimit;
        if (this.queue.length > limit) this.queue.splice(0, this.queue.length - limit);
        for (const wake of [...this.waiters]) wake();
    }

    /** Events newer than `after`, oldest first. Reading does not remove them, so a retry gets the same answer. */
    eventsAfter(after = 0, limit = 100): { events: QueuedEvent[]; next: number } {
        const events = this.queue.filter((event) => event.seq > after).slice(0, limit);
        return { events, next: events.length ? events[events.length - 1].seq : Math.max(after, this.seq) };
    }

    /** Like `eventsAfter`, but when there is nothing yet it waits up to `waitMs` for something to arrive. */
    async waitForEvents(after: number, waitMs: number, signal?: AbortSignal, limit = 100): Promise<{ events: QueuedEvent[]; next: number }> {
        const ready = () => this.queue.some((event) => event.seq > after);
        if (ready() || waitMs <= 0 || signal?.aborted) return this.eventsAfter(after, limit);
        await new Promise<void>((resolve) => {
            const done = () => {
                clearTimeout(timer);
                this.waiters.delete(wake);
                signal?.removeEventListener("abort", done);
                resolve();
            };
            const wake = () => {
                if (ready()) done();
            };
            const timer = setTimeout(done, waitMs);
            this.waiters.add(wake);
            signal?.addEventListener("abort", done, { once: true });
        });
        return this.eventsAfter(after, limit);
    }

    private emit(event: StoreEvent): void {
        for (const listener of [...this.listeners]) listener(event);
    }

    /** Drops everything: surfaces, queue and waiting calls. */
    reset(): void {
        for (const surfaceId of [...this.surfacesById.keys()]) {
            this.surfacesById.delete(surfaceId);
            this.emit({ type: "surface", surfaceId, change: "deleted" });
        }
        for (const [, pending] of this.pendingAgentCalls) {
            clearTimeout(pending.timer);
            pending.reject(new A2uiFunctionError("CLOSED", "The renderer was reset."));
        }
        this.pendingAgentCalls.clear();
        this.queue.length = 0;
        this.reported.clear();
        this.runtimeErrors = 0;
    }
}

function summarize(surface: Surface): SurfaceSummary {
    return { surfaceId: surface.surfaceId, catalogId: surface.catalogId, components: surface.components.size, hasRoot: surface.components.has("root"), sendDataModel: surface.sendDataModel };
}

function surfaceIdOf(message: unknown): string {
    if (!isObject(message)) return "";
    for (const key of ["createSurface", "updateComponents", "updateDataModel", "deleteSurface", "callRendererFunction"]) {
        const body = message[key];
        if (isObject(body) && typeof body.surfaceId === "string") return body.surfaceId;
    }
    return "";
}

const toError = (issue: Issue, surfaceId: string): RendererError => ({ code: issue.code, surfaceId, path: issue.path, message: issue.message });

/**
 * Looks at a surface after a list was applied. A child that is not defined is a warning (it may be in the next message),
 * a loop is an error because the surface could never be drawn.
 */
function problemsOf(surface: Surface, errors: RendererError[]): string[] {
    const warnings: string[] = [];
    if (!surface.components.has("root")) {
        warnings.push(`Surface ${surface.surfaceId} has no component with id "root" yet, so nothing is shown.`);
        return warnings;
    }
    const state = new Map<string, "visiting" | "done">();
    const visit = (id: string, trail: string[]): void => {
        const component = surface.components.get(id);
        if (!component) {
            warnings.push(`Surface ${surface.surfaceId}: "${trail[trail.length - 1] ?? "root"}" refers to ${id}, which is not defined.`);
            return;
        }
        if (state.get(id) === "done") return;
        if (state.get(id) === "visiting") {
            errors.push({ code: "UNALLOWED_CHILD", surfaceId: surface.surfaceId, path: `/components/${id}`, message: `Components loop back: ${[...trail, id].join(" → ")}.` });
            return;
        }
        state.set(id, "visiting");
        for (const child of childIds(component)) visit(child, [...trail, id]);
        state.set(id, "done");
    };
    visit("root", []);
    return [...new Set(warnings)].slice(0, 20);
}

/** Ids a component refers to, with the template component of a list included. */
export function childIds(component: Component): string[] {
    const ids: string[] = [];
    for (const key of ["child", "trigger", "content"]) if (typeof component[key] === "string") ids.push(component[key] as string);
    const children = component.children;
    if (Array.isArray(children)) ids.push(...children.filter((id): id is string => typeof id === "string"));
    else if (isObject(children) && typeof children.componentId === "string") ids.push(children.componentId);
    if (Array.isArray(component.tabs)) for (const tab of component.tabs) if (isObject(tab) && typeof tab.child === "string") ids.push(tab.child);
    return ids;
}

function defaultOpenUrl(url: string): void {
    if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
}

export { formatPointer, getAt, isBasicCatalog, validateBasicComponent };
