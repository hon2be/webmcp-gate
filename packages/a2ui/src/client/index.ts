/**
 * Tab side of A2UI: the model (`A2uiStore`), the DOM drawing (`mountSurfaces`) and the tab tools the relay calls.
 *
 * ```ts
 * import { connectBridge } from "@webmcp-gate/client";
 * import { registerA2ui } from "@webmcp-gate/a2ui/client";
 *
 * const host = connectBridge({ connection });
 * const a2ui = await registerA2ui(host, { container: document.querySelector("#agent-panel")! });
 * // ... later: a2ui.destroy()
 * ```
 */
import { A2uiStore, type StoreOptions } from "./store.ts";
import { mountSurfaces, type Mounted, type MountOptions } from "./dom.ts";
import { createA2uiTabTools, type A2uiTabTool, type TabToolOptions } from "./tabTools.ts";

export { A2uiStore, childIds } from "./store.ts";
export type { ApplyReport, QueuedEvent, StoreEvent, StoreOptions, Surface, SurfaceSummary } from "./store.ts";
export { evaluate, A2uiFunctionError } from "./evaluate.ts";
export type { A2uiFunction, EvalContext } from "./evaluate.ts";
export { DEFAULT_STYLES, mountSurfaces } from "./dom.ts";
export type { Mounted, MountOptions } from "./dom.ts";
export { createA2uiTabTools } from "./tabTools.ts";
export type { A2uiTabTool, TabToolOptions } from "./tabTools.ts";

/** What `registerTool` of a bridge (`connectBridge`) looks like, as far as this needs. */
export interface ToolHost {
    registerTool: (tool: A2uiTabTool, options?: { signal?: AbortSignal }) => Promise<void>;
}

export interface RegisterOptions extends StoreOptions, TabToolOptions {
    /** Where to draw. Without it nothing is drawn, the store still works (for a page that draws with its own components). */
    container?: HTMLElement;
    icons?: MountOptions["icons"];
    urlPolicy?: MountOptions["urlPolicy"];
    allowedOrigins?: MountOptions["allowedOrigins"];
    injectStyles?: boolean;
    /** Unregisters the tools and stops drawing when it aborts. */
    signal?: AbortSignal;
}

export interface A2uiClient {
    store: A2uiStore;
    /** Stops drawing and forgets every surface. The tools stay registered unless `signal` was used. */
    destroy(): void;
}

/**
 * Makes this page an A2UI renderer: creates the store, draws into `container`, and registers `a2ui.apply`,
 * `a2ui.events` and `a2ui.describe` with the bridge so the relay's `a2ui_render` and `a2ui_events` work on this tab.
 */
export async function registerA2ui(host: ToolHost, options: RegisterOptions = {}): Promise<A2uiClient> {
    const store = new A2uiStore(options);
    let mounted: Mounted | undefined;
    if (options.container) {
        mounted = mountSurfaces({ container: options.container, store, icons: options.icons, urlPolicy: options.urlPolicy, allowedOrigins: options.allowedOrigins, injectStyles: options.injectStyles });
    }
    for (const tool of createA2uiTabTools(store, options)) await host.registerTool(tool, { signal: options.signal });
    const destroy = () => {
        mounted?.destroy();
        store.reset();
    };
    options.signal?.addEventListener("abort", destroy, { once: true });
    return { store, destroy };
}
