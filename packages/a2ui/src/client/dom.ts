/**
 * Draws the surfaces of an {@link A2uiStore} with plain DOM, for the basic catalog. No framework.
 *
 * ## What it will not do
 * Everything an agent sends is **data**. Text goes in with `textContent`, never `innerHTML`, so a string can't become
 * markup. URLs are checked (http, https, and `data:image/` for pictures) before they reach `src`. An icon's `svgPath`
 * is accepted only if it is made of path characters. Nothing here evaluates code.
 *
 * ## How it updates
 * A new component list redraws the surface. A data change only re-reads the values (every drawn value registered a small
 * function with its scope), so what the person is typing is not lost, and a list is rebuilt only when its length changes.
 * Changes are batched in a microtask, so a list of messages repaints once.
 */
import { getAt, resolveTokens } from "../pointer.ts";
import type { Action, CheckRule, Component } from "../types.ts";
import { childIds, type A2uiStore, type Surface } from "./store.ts";

export interface MountOptions {
    container: HTMLElement;
    store: A2uiStore;
    /** Names → text for the `Icon` component. Overrides the built-in glyphs. */
    icons?: Record<string, string>;
    /** Decides whether a URL may be loaded. Return the URL to use, or `null` to refuse. Replaces the default rule below. */
    urlPolicy?: (url: string, kind: "image" | "video" | "audio" | "poster") => string | null;
    /**
     * Other origins media may load from, like `["https://cdn.example.com"]`. By default only this page's own origin loads
     * (and `data:image/` for pictures): a URL is a request the agent can aim at any host, with text a person typed in
     * the address, so a page opens the hosts it trusts. Ignored when `urlPolicy` is set.
     */
    allowedOrigins?: readonly string[];
    /** Add the default stylesheet once. Default: true. Turn off to style `.a2ui-*` yourself. */
    injectStyles?: boolean;
}

export interface Mounted {
    /** The element holding a surface, `undefined` when it is not open. */
    element(surfaceId: string): HTMLElement | undefined;
    destroy(): void;
}

const MAX_DEPTH = 48;
const MAX_ITEMS = 500;
const MAX_NODES = 5_000; // components one draw may make, however many lists hold lists
const STYLE_ID = "a2ui-styles";

/** The effects of one drawn subtree. Running re-reads every value in it, disposing drops them. */
class Scope {
    private readonly effects: Array<() => void> = [];
    private readonly children = new Set<Scope>();
    private disposed = false;
    /** Components drawn under this scope itself (not its children), so dropping it can give them back to the surface's count. */
    nodes = 0;

    constructor(private readonly parent?: Scope) {}

    watch(effect: () => void): void {
        effect();
        this.effects.push(effect);
    }

    child(): Scope {
        const scope = new Scope(this);
        this.children.add(scope);
        return scope;
    }

    run(): void {
        if (this.disposed) return;
        for (const effect of [...this.effects]) effect();
        for (const scope of [...this.children]) scope.run();
    }

    /** Drops every effect below, and returns how many components that frees. */
    dispose(): number {
        if (this.disposed) return 0;
        this.disposed = true;
        this.effects.length = 0;
        let freed = this.nodes;
        this.nodes = 0;
        for (const scope of this.children) freed += scope.dispose();
        this.children.clear();
        this.parent?.children.delete(this);
        return freed;
    }
}

interface Ctx {
    store: A2uiStore;
    surface: Surface;
    doc: Document;
    scope: Scope;
    base: readonly string[];
    index?: number;
    parent?: string;
    depth: number;
    trail: ReadonlySet<string>;
    /** The components alive on this surface. Every draw and redraw adds to it and every list that is cleared gives its share back, so nothing resets it. */
    live: { count: number };
    options: MountOptions;
}

type Renderer = (component: Component, ctx: Ctx) => HTMLElement;

// ---- small helpers ------------------------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const str = (value: unknown): string => (value === undefined || value === null ? "" : typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value));

const read = (ctx: Ctx, value: unknown): unknown => ctx.store.read(ctx.surface, value, ctx.base, ctx.index);

function bindingTokens(value: unknown, ctx: Ctx): string[] | null {
    return typeof value === "object" && value !== null && typeof (value as { "@path"?: unknown })["@path"] === "string"
        ? resolveTokens((value as { "@path": string })["@path"], ctx.base)
        : null;
}

/** Writes to the bound path, or does nothing for a literal (the field then only holds what the person typed). */
function commit(ctx: Ctx, value: unknown, tokens: string[] | null, origin: unknown): void {
    if (tokens) ctx.store.setData(ctx.surface.surfaceId, tokens, value, origin);
}

function safeUrl(ctx: Ctx, url: unknown, kind: "image" | "video" | "audio" | "poster"): string | null {
    const raw = str(url);
    if (!raw) return null;
    if (ctx.options.urlPolicy) return ctx.options.urlPolicy(raw, kind);
    try {
        const parsed = new URL(raw, ctx.doc.baseURI);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            const own = new URL(ctx.doc.baseURI).origin;
            return parsed.origin === own || ctx.options.allowedOrigins?.includes(parsed.origin) ? parsed.href : null;
        }
        if (parsed.protocol === "data:" && (kind === "image" || kind === "poster") && /^data:image\//i.test(raw)) return raw;
    } catch {
        return null;
    }
    return null;
}

/** Messages of the checks that fail. A check passes when its condition is true (or a result object with `valid: true`). */
function failing(ctx: Ctx, checks: unknown): string[] {
    if (!Array.isArray(checks)) return [];
    const messages: string[] = [];
    for (const check of checks as CheckRule[]) {
        const outcome = read(ctx, check.condition);
        const ok = typeof outcome === "object" && outcome !== null ? (outcome as { valid?: unknown }).valid === true : Boolean(outcome);
        if (!ok) messages.push(check.message ?? "Not valid");
    }
    return messages;
}

// ---- text ----------------------------------------------------------------------------------------------------

/** The Markdown the Text component allows: headings, bullets, **bold**, *italic*, `code`, ~~strike~~. No links, images or HTML. */
function markdown(doc: Document, source: string): DocumentFragment {
    const out = doc.createDocumentFragment();
    let list: HTMLUListElement | null = null;
    for (const line of source.split("\n")) {
        const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
        const heading = /^(#{1,3})\s+(.*)$/.exec(line);
        if (bullet) {
            list ??= out.appendChild(el(doc, "ul", "a2ui-list-md"));
            inline(doc, list.appendChild(el(doc, "li")), bullet[1]);
            continue;
        }
        list = null;
        if (heading) {
            const node = el(doc, "div", `a2ui-h${heading[1].length}`);
            node.setAttribute("role", "heading");
            node.setAttribute("aria-level", String(heading[1].length));
            inline(doc, node, heading[2]);
            out.appendChild(node);
        } else if (line.trim() === "") {
            out.appendChild(el(doc, "br"));
        } else {
            const paragraph = el(doc, "div", "a2ui-p");
            inline(doc, paragraph, line);
            out.appendChild(paragraph);
        }
    }
    return out;
}

function inline(doc: Document, into: HTMLElement, source: string): void {
    for (const part of source.split(/(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*|_[^_]+_)/)) {
        if (!part) continue;
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) into.appendChild(el(doc, "strong", undefined, part.slice(2, -2)));
        else if (part.startsWith("~~") && part.endsWith("~~") && part.length > 4) into.appendChild(el(doc, "s", undefined, part.slice(2, -2)));
        else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) into.appendChild(el(doc, "code", undefined, part.slice(1, -1)));
        else if ((part.startsWith("*") && part.endsWith("*") && part.length > 2) || (part.startsWith("_") && part.endsWith("_") && part.length > 2)) into.appendChild(el(doc, "em", undefined, part.slice(1, -1)));
        else into.appendChild(doc.createTextNode(part));
    }
}

/** Plain characters standing in for the icons, until the page supplies its own set with the `icons` option. */
const GLYPHS: Record<string, string> = {
    accountCircle: "◉", add: "+", arrowBack: "←", arrowForward: "→", attachFile: "📎", calendarToday: "📅", call: "📞", camera: "📷", check: "✓", close: "✕",
    delete: "🗑", download: "⬇", edit: "✎", event: "📅", error: "⚠", fastForward: "⏩", favorite: "♥", favoriteOff: "♡", folder: "📁", help: "?", home: "⌂",
    info: "ⓘ", locationOn: "📍", lock: "🔒", lockOpen: "🔓", mail: "✉", menu: "☰", moreVert: "⋮", moreHoriz: "⋯", notificationsOff: "🔕", notifications: "🔔",
    pause: "⏸", payment: "💳", person: "👤", phone: "📱", photo: "🖼", play: "▶", print: "🖨", refresh: "↻", rewind: "⏪", search: "🔍", send: "➤", settings: "⚙",
    share: "⤴", shoppingCart: "🛒", skipNext: "⏭", skipPrevious: "⏮", star: "★", starHalf: "⯨", starOff: "☆", stop: "⏹", upload: "⬆", visibility: "👁",
    visibilityOff: "🚫", volumeDown: "🔉", volumeMute: "🔈", volumeOff: "🔇", volumeUp: "🔊", warning: "⚠",
};

const SVG_PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-., \n\t]{1,4096}$/;
const SVG_NS = "http://www.w3.org/2000/svg";

// ---- layout --------------------------------------------------------------------------------------------------

const JUSTIFY: Record<string, string> = { start: "flex-start", end: "flex-end", center: "center", spaceBetween: "space-between", spaceAround: "space-around", spaceEvenly: "space-evenly", stretch: "stretch" };
const ALIGN: Record<string, string> = { start: "flex-start", end: "flex-end", center: "center", stretch: "stretch" };

function child(id: string, ctx: Ctx, parent: string | undefined, base = ctx.base, index = ctx.index, scope = ctx.scope): HTMLElement {
    if (ctx.depth >= MAX_DEPTH || ctx.trail.has(id)) return placeholder(ctx, id, ctx.trail.has(id) ? "loop" : "too deep");
    if (ctx.live.count >= MAX_NODES) return placeholder(ctx, id, "too many components");
    ctx.live.count += 1;
    scope.nodes += 1;
    const component = ctx.surface.components.get(id);
    if (!component) return placeholder(ctx, id, "not defined");
    const render = RENDERERS[component.component];
    const next: Ctx = { ...ctx, scope, base, index, parent, depth: ctx.depth + 1, trail: new Set([...ctx.trail, id]) };
    const node = render ? render(component, next) : placeholder(ctx, id, `no renderer for ${component.component}`);
    node.dataset.a2uiId = id;
    node.classList.add("a2ui-c", `a2ui-${component.component}`);
    const weight = component.weight;
    if (typeof weight === "number" && (parent === "Row" || parent === "Column" || parent === "List")) node.style.flexGrow = String(weight);
    const accessibility = component["@accessibility"];
    if (accessibility) {
        next.scope.watch(() => {
            const label = str(read(next, accessibility.label));
            const description = str(read(next, accessibility.description));
            if (label) node.setAttribute("aria-label", label); else node.removeAttribute("aria-label");
            if (description) node.setAttribute("aria-description", description); else node.removeAttribute("aria-description");
            if (accessibility.live) node.setAttribute("aria-live", accessibility.live);
            if (read(next, accessibility.hidden) === true) node.setAttribute("aria-hidden", "true"); else node.removeAttribute("aria-hidden");
        });
    }
    return node;
}

/** A visible stand-in, so a surface that refers to something missing still shows what it has. */
function placeholder(ctx: Ctx, id: string, why: string): HTMLElement {
    const node = el(ctx.doc, "span", "a2ui-missing");
    node.title = `${id}: ${why}`;
    node.setAttribute("aria-hidden", "true");
    return node;
}

/** Draws the children of a layout component: a fixed list, or a template repeated for each item of a list in the data. */
function children(list: unknown, ctx: Ctx, into: HTMLElement, parent: string): void {
    if (Array.isArray(list)) {
        for (const id of list) if (typeof id === "string") into.appendChild(child(id, ctx, parent));
        return;
    }
    if (typeof list !== "object" || list === null) return;
    const { componentId, path } = list as { componentId?: unknown; path?: unknown };
    if (typeof componentId !== "string" || typeof path !== "string") return;
    const tokens = resolveTokens(path, ctx.base);
    let drawn: Scope | null = null;
    let length = -1;
    ctx.scope.watch(() => {
        const items = getAt(ctx.surface.dataModel, tokens);
        const count = Array.isArray(items) ? Math.min(items.length, MAX_ITEMS) : 0;
        if (count === length) return;
        length = count;
        if (drawn) ctx.live.count -= drawn.dispose();
        into.replaceChildren();
        drawn = ctx.scope.child();
        for (let i = 0; i < count; i += 1) {
            const item = child(componentId, ctx, parent, [...tokens, String(i)], i, drawn);
            into.appendChild(item);
            if (ctx.live.count >= MAX_NODES) { // what is left would only be placeholders, so one stands for all of it
                if (i < count - 1) into.appendChild(placeholder(ctx, componentId, "too many components"));
                break;
            }
        }
    });
}

// ---- components ----------------------------------------------------------------------------------------------

const RENDERERS: Record<string, Renderer> = {
    Text(c, ctx) {
        const node = el(ctx.doc, "div", c.variant === "caption" ? "a2ui-caption" : "a2ui-body");
        ctx.scope.watch(() => node.replaceChildren(markdown(ctx.doc, str(read(ctx, c.text)))));
        return node;
    },

    Image(c, ctx) {
        const img = el(ctx.doc, "img", `a2ui-img-${str(c.variant) || "mediumFeature"}`);
        img.style.objectFit = str(c.fit) === "scaleDown" ? "scale-down" : str(c.fit) || "fill";
        img.loading = "lazy";
        ctx.scope.watch(() => {
            const url = safeUrl(ctx, read(ctx, c.url), "image");
            if (url) img.src = url; else img.removeAttribute("src");
            img.alt = str(read(ctx, c.description));
        });
        return img;
    },

    Icon(c, ctx) {
        const node = el(ctx.doc, "span", "a2ui-icon");
        node.setAttribute("role", "img");
        ctx.scope.watch(() => {
            const name = read(ctx, c.name);
            node.replaceChildren();
            if (typeof name === "object" && name !== null && "svgPath" in name) {
                const d = str(read(ctx, (name as { svgPath: unknown }).svgPath));
                if (!SVG_PATH.test(d)) return;
                const svg = ctx.doc.createElementNS(SVG_NS, "svg");
                svg.setAttribute("viewBox", "0 0 24 24");
                svg.setAttribute("width", "1em");
                svg.setAttribute("height", "1em");
                svg.setAttribute("fill", "currentColor");
                const path = ctx.doc.createElementNS(SVG_NS, "path");
                path.setAttribute("d", d);
                svg.appendChild(path);
                node.appendChild(svg);
                node.setAttribute("aria-label", "icon");
            } else {
                const label = str(name);
                node.textContent = ctx.options.icons?.[label] ?? GLYPHS[label] ?? "•";
                node.setAttribute("aria-label", label);
            }
        });
        return node;
    },

    Video(c, ctx) {
        const video = el(ctx.doc, "video", "a2ui-video");
        video.controls = true;
        video.preload = "metadata";
        ctx.scope.watch(() => {
            const url = safeUrl(ctx, read(ctx, c.url), "video");
            const poster = safeUrl(ctx, read(ctx, c.posterUrl), "poster");
            if (url) video.src = url; else video.removeAttribute("src");
            if (poster) video.poster = poster; else video.removeAttribute("poster");
        });
        return video;
    },

    AudioPlayer(c, ctx) {
        const wrap = el(ctx.doc, "div", "a2ui-audio");
        const caption = el(ctx.doc, "div", "a2ui-caption");
        const audio = el(ctx.doc, "audio");
        audio.controls = true;
        audio.preload = "metadata";
        wrap.append(caption, audio);
        ctx.scope.watch(() => {
            const url = safeUrl(ctx, read(ctx, c.url), "audio");
            if (url) audio.src = url; else audio.removeAttribute("src");
            caption.textContent = str(read(ctx, c.description));
        });
        return wrap;
    },

    Row(c, ctx) {
        const node = el(ctx.doc, "div", "a2ui-row");
        node.style.justifyContent = JUSTIFY[str(c.justify)] ?? "flex-start";
        node.style.alignItems = ALIGN[str(c.align)] ?? "stretch";
        children(c.children, ctx, node, "Row");
        return node;
    },

    Column(c, ctx) {
        const node = el(ctx.doc, "div", "a2ui-column");
        node.style.justifyContent = JUSTIFY[str(c.justify)] ?? "flex-start";
        node.style.alignItems = ALIGN[str(c.align)] ?? "stretch";
        children(c.children, ctx, node, "Column");
        return node;
    },

    List(c, ctx) {
        const node = el(ctx.doc, "div", c.direction === "horizontal" ? "a2ui-list a2ui-list-h" : "a2ui-list");
        node.style.alignItems = ALIGN[str(c.align)] ?? "stretch";
        node.setAttribute("role", "list");
        children(c.children, ctx, node, "List");
        return node;
    },

    Card(c, ctx) {
        const node = el(ctx.doc, "div");
        node.appendChild(child(str(c.child), ctx, "Card"));
        return node;
    },

    Tabs(c, ctx) {
        const tabs = Array.isArray(c.tabs) ? (c.tabs as Array<{ title: unknown; child: string }>) : [];
        const root = el(ctx.doc, "div");
        const bar = el(ctx.doc, "div", "a2ui-tabbar");
        bar.setAttribute("role", "tablist");
        const panels: HTMLElement[] = [];
        const buttons: HTMLButtonElement[] = [];
        let active = 0;
        const show = () => {
            buttons.forEach((button, i) => {
                button.setAttribute("aria-selected", String(i === active));
                button.tabIndex = i === active ? 0 : -1;
                panels[i].hidden = i !== active;
            });
        };
        tabs.forEach((tab, i) => {
            const button = el(ctx.doc, "button", "a2ui-tab");
            button.type = "button";
            button.setAttribute("role", "tab");
            ctx.scope.watch(() => { button.textContent = str(read(ctx, tab.title)); });
            button.addEventListener("click", () => { active = i; show(); });
            button.addEventListener("keydown", (event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                active = (active + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
                show();
                buttons[active].focus();
            });
            const panel = el(ctx.doc, "div", "a2ui-tabpanel");
            panel.setAttribute("role", "tabpanel");
            panel.appendChild(child(tab.child, ctx, "Tabs"));
            buttons.push(button);
            panels.push(panel);
            bar.appendChild(button);
        });
        root.append(bar, ...panels);
        show();
        return root;
    },

    Modal(c, ctx) {
        const root = el(ctx.doc, "div", "a2ui-modal");
        const trigger = el(ctx.doc, "span", "a2ui-modal-trigger");
        trigger.appendChild(child(str(c.trigger), ctx, "Modal"));
        const dialog = el(ctx.doc, "dialog", "a2ui-dialog");
        const close = el(ctx.doc, "button", "a2ui-dialog-close", "✕");
        close.type = "button";
        close.setAttribute("aria-label", "Close");
        close.addEventListener("click", () => dialog.close());
        dialog.append(close, child(str(c.content), ctx, "Modal"));
        trigger.addEventListener("click", () => { if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", ""); });
        root.append(trigger, dialog);
        return root;
    },

    Divider(c, ctx) {
        const node = el(ctx.doc, "div", c.axis === "vertical" ? "a2ui-divider a2ui-divider-v" : "a2ui-divider");
        node.setAttribute("role", "separator");
        return node;
    },

    Button(c, ctx) {
        const button = el(ctx.doc, "button", `a2ui-button a2ui-button-${str(c.variant) || "default"}`);
        button.type = "button";
        button.appendChild(child(str(c.child), ctx, "Button"));
        ctx.scope.watch(() => { button.disabled = failing(ctx, c["@checks"]).length > 0; });
        button.addEventListener("click", () => {
            if (button.disabled) return;
            ctx.store.dispatchAction(ctx.surface.surfaceId, c.id, c.action as Action, ctx.base, ctx.index);
        });
        return button;
    },

    TextField(c, ctx) {
        const variant = str(c.variant) || "shortText";
        const control = variant === "longText" ? el(ctx.doc, "textarea") : el(ctx.doc, "input");
        if (control instanceof HTMLInputElement) control.type = variant === "number" ? "number" : variant === "obscured" ? "password" : "text";
        const tokens = bindingTokens(c.value, ctx);
        const { field, error, touch } = fieldShell(ctx, c, control);
        let first = true;
        ctx.scope.watch(() => {
            // a field with a literal value only starts from it, later redraws must not undo what the person typed
            const value = str(read(ctx, c.value));
            if ((tokens || first) && control.value !== value) control.value = value;
            first = false;
            control.placeholder = str(read(ctx, c.placeholder));
            error(failing(ctx, c["@checks"]));
        });
        control.addEventListener("input", () => { touch(); commit(ctx, control.value, tokens, control); });
        return field;
    },

    CheckBox(c, ctx) {
        const input = el(ctx.doc, "input");
        input.type = "checkbox";
        const tokens = bindingTokens(c.value, ctx);
        const { field, error, touch } = fieldShell(ctx, c, input, true);
        let first = true;
        ctx.scope.watch(() => {
            if (tokens || first) input.checked = read(ctx, c.value) === true;
            first = false;
            error(failing(ctx, c["@checks"]));
        });
        input.addEventListener("change", () => { touch(); commit(ctx, input.checked, tokens, input); });
        return field;
    },

    Slider(c, ctx) {
        const input = el(ctx.doc, "input");
        input.type = "range";
        const min = typeof c.min === "number" ? c.min : 0;
        const max = typeof c.max === "number" ? c.max : 100;
        input.min = String(min);
        input.max = String(max);
        if (typeof c.steps === "number" && c.steps >= 1) input.step = String((max - min) / c.steps);
        const tokens = bindingTokens(c.value, ctx);
        const { field, error, touch } = fieldShell(ctx, c, input);
        const shown = el(ctx.doc, "span", "a2ui-slider-value");
        field.appendChild(shown);
        let first = true;
        ctx.scope.watch(() => {
            const value = Number(read(ctx, c.value));
            if ((tokens || first) && Number.isFinite(value)) input.value = String(value);
            first = false;
            shown.textContent = input.value;
            error(failing(ctx, c["@checks"]));
        });
        input.addEventListener("input", () => { touch(); shown.textContent = input.value; commit(ctx, Number(input.value), tokens, input); });
        return field;
    },

    DateTimeInput(c, ctx) {
        const input = el(ctx.doc, "input");
        const date = c.enableDate !== false;
        const time = c.enableTime === true;
        input.type = date && time ? "datetime-local" : time ? "time" : "date";
        const tokens = bindingTokens(c.value, ctx);
        const { field, error, touch } = fieldShell(ctx, c, input);
        let first = true;
        ctx.scope.watch(() => {
            const min = str(read(ctx, c.min));
            const max = str(read(ctx, c.max));
            if (min) input.min = min; else input.removeAttribute("min");
            if (max) input.max = max; else input.removeAttribute("max");
            const value = str(read(ctx, c.value));
            if ((tokens || first) && input.value !== value) input.value = value;
            first = false;
            error(failing(ctx, c["@checks"]));
        });
        input.addEventListener("change", () => { touch(); commit(ctx, input.value, tokens, input); });
        return field;
    },

    ChoicePicker(c, ctx) {
        const multiple = c.variant === "multipleSelection";
        const chips = c.displayStyle === "chips";
        const tokens = bindingTokens(c.value, ctx);
        const options = Array.isArray(c.options) ? (c.options as Array<{ label: unknown; value: string }>) : [];
        const field = el(ctx.doc, "fieldset", "a2ui-field a2ui-choice");
        const legend = el(ctx.doc, "legend");
        field.appendChild(legend);
        const filter = c.filterable === true ? el(ctx.doc, "input", "a2ui-filter") : null;
        if (filter) {
            filter.type = "search";
            filter.setAttribute("aria-label", "Filter");
            field.appendChild(filter);
        }
        const group = el(ctx.doc, "div", chips ? "a2ui-chips" : "a2ui-options");
        field.appendChild(group);
        const errorNode = el(ctx.doc, "div", "a2ui-error");
        errorNode.setAttribute("role", "alert");
        field.appendChild(errorNode);
        let touched = false;
        const rows = options.map((option) => {
            const row = el(ctx.doc, chips ? "button" : "label", chips ? "a2ui-chip" : "a2ui-option");
            const text = el(ctx.doc, "span");
            let input: HTMLInputElement | null = null;
            if (row instanceof HTMLButtonElement) {
                row.type = "button";
                row.appendChild(text);
            } else {
                input = el(ctx.doc, "input");
                input.type = multiple ? "checkbox" : "radio";
                input.name = `${ctx.surface.surfaceId}:${c.id}:${ctx.index ?? ""}`;
                row.append(input, text);
            }
            const select = (on: boolean) => {
                const current = selection();
                const next = multiple ? (on ? [...new Set([...current, option.value])] : current.filter((value) => value !== option.value)) : on ? [option.value] : [];
                touched = true;
                commit(ctx, next, tokens, row);
                if (!tokens) paint(next);
            };
            if (input) input.addEventListener("change", () => select(input!.checked));
            else row.addEventListener("click", () => select(!selection().includes(option.value)));
            group.appendChild(row);
            return { row, text, input, option };
        });
        let local: string[] = [];
        const selection = (): string[] => {
            const value = read(ctx, c.value);
            return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : tokens ? [] : local;
        };
        const paint = (value: string[]) => {
            local = value;
            for (const { row, input, option } of rows) {
                const on = value.includes(option.value);
                if (input) input.checked = on; else row.setAttribute("aria-pressed", String(on));
            }
        };
        ctx.scope.watch(() => {
            legend.textContent = str(read(ctx, c.label));
            const query = filter?.value.trim().toLowerCase() ?? "";
            for (const { row, text, option } of rows) {
                text.textContent = str(read(ctx, option.label));
                row.hidden = query !== "" && !text.textContent.toLowerCase().includes(query);
            }
            paint(selection());
            const problems = failing(ctx, c["@checks"]);
            errorNode.textContent = touched ? problems[0] ?? "" : "";
        });
        filter?.addEventListener("input", () => ctx.scope.run());
        return field;
    },
};

/** Label, error line and the wrapper every input shares. The error shows only after the person has touched the field. */
function fieldShell(ctx: Ctx, c: Component, control: HTMLInputElement | HTMLTextAreaElement, inline = false) {
    const field = el(ctx.doc, "div", inline ? "a2ui-field a2ui-field-inline" : "a2ui-field");
    const label = el(ctx.doc, "label", "a2ui-label");
    const id = `a2ui-${ctx.surface.surfaceId}-${c.id}-${ctx.index ?? 0}`.replace(/[^\w-]/g, "_");
    control.id = id;
    label.htmlFor = id;
    ctx.scope.watch(() => { label.textContent = str(read(ctx, c.label)); });
    const errorNode = el(ctx.doc, "div", "a2ui-error");
    errorNode.setAttribute("role", "alert");
    control.setAttribute("aria-describedby", `${id}-error`);
    errorNode.id = `${id}-error`;
    if (inline) field.append(control, label, errorNode); else field.append(label, control, errorNode);
    let touched = false;
    return {
        field,
        touch: () => { touched = true; },
        error: (messages: string[]) => {
            const message = touched ? messages[0] ?? "" : "";
            errorNode.textContent = message;
            control.setAttribute("aria-invalid", String(message !== ""));
        },
    };
}

// ---- mounting -----------------------------------------------------------------------------------------------

export const DEFAULT_STYLES = `
.a2ui-surface{font:inherit;color:inherit;display:block;margin:0 0 12px}
.a2ui-surface *{box-sizing:border-box}
.a2ui-row,.a2ui-column,.a2ui-list{display:flex;gap:8px;min-width:0}
.a2ui-row{flex-direction:row}.a2ui-column,.a2ui-list{flex-direction:column}.a2ui-list-h{flex-direction:row;overflow-x:auto}
.a2ui-Card{border:1px solid var(--a2ui-border,#d4d4d8);border-radius:var(--a2ui-radius,10px);padding:12px;background:var(--a2ui-card,transparent)}
.a2ui-caption{font-size:.85em;opacity:.7}.a2ui-h1{font-size:1.4em;font-weight:700}.a2ui-h2{font-size:1.2em;font-weight:700}.a2ui-h3{font-size:1.05em;font-weight:600}
.a2ui-list-md{margin:.25em 0;padding-left:1.25em}
.a2ui-body code,.a2ui-caption code{font-family:ui-monospace,monospace;background:rgba(127,127,127,.15);border-radius:4px;padding:0 .25em}
.a2ui-img-icon{width:24px;height:24px}.a2ui-img-avatar{width:40px;height:40px;border-radius:50%}.a2ui-img-smallFeature{width:50px;height:50px}
.a2ui-img-mediumFeature{width:150px;height:150px}.a2ui-img-largeFeature{width:100%;max-height:240px}.a2ui-img-header{width:100%;max-height:180px}
.a2ui-icon{display:inline-flex;align-items:center;justify-content:center;min-width:1.2em}
.a2ui-video,.a2ui-audio audio{max-width:100%;width:100%}
.a2ui-divider{height:1px;background:var(--a2ui-border,#d4d4d8);align-self:stretch}.a2ui-divider-v{width:1px;height:auto;min-height:1em}
.a2ui-button{font:inherit;cursor:pointer;border:1px solid var(--a2ui-border,#d4d4d8);border-radius:8px;background:transparent;color:inherit;padding:6px 14px}
.a2ui-button-primary{background:var(--a2ui-primary,#2563eb);border-color:var(--a2ui-primary,#2563eb);color:#fff}
.a2ui-button-borderless{border-color:transparent;color:var(--a2ui-primary,#2563eb);padding:6px 4px}
.a2ui-button:disabled{opacity:.5;cursor:not-allowed}
.a2ui-field{display:flex;flex-direction:column;gap:4px}.a2ui-field-inline{flex-direction:row;align-items:center;flex-wrap:wrap;gap:8px}
.a2ui-field input:not([type=checkbox]):not([type=radio]):not([type=range]),.a2ui-field textarea{font:inherit;border:1px solid var(--a2ui-border,#d4d4d8);border-radius:8px;padding:6px 10px;background:transparent;color:inherit}
.a2ui-field input[aria-invalid=true],.a2ui-field textarea[aria-invalid=true]{border-color:var(--a2ui-danger,#dc2626)}
.a2ui-label{font-size:.9em}.a2ui-error{color:var(--a2ui-danger,#dc2626);font-size:.85em;min-height:0}.a2ui-error:empty{display:none}
.a2ui-choice{border:0;padding:0;margin:0}.a2ui-chips,.a2ui-options{display:flex;flex-wrap:wrap;gap:6px}.a2ui-options{flex-direction:column}
.a2ui-chip{font:inherit;cursor:pointer;border:1px solid var(--a2ui-border,#d4d4d8);border-radius:999px;background:transparent;color:inherit;padding:2px 12px}
.a2ui-chip[aria-pressed=true]{background:var(--a2ui-primary,#2563eb);border-color:var(--a2ui-primary,#2563eb);color:#fff}
.a2ui-tabbar{display:flex;gap:4px;border-bottom:1px solid var(--a2ui-border,#d4d4d8);margin-bottom:8px}
.a2ui-tab{font:inherit;cursor:pointer;border:0;border-bottom:2px solid transparent;background:transparent;color:inherit;padding:6px 12px}
.a2ui-tab[aria-selected=true]{border-bottom-color:var(--a2ui-primary,#2563eb);font-weight:600}
.a2ui-dialog{border:1px solid var(--a2ui-border,#d4d4d8);border-radius:var(--a2ui-radius,10px);padding:16px;max-width:min(90vw,520px)}
.a2ui-dialog-close{position:absolute;top:6px;right:6px;border:0;background:transparent;cursor:pointer;color:inherit}
.a2ui-modal-trigger{display:inline-flex}
.a2ui-missing{display:none}
`;

function injectStyles(doc: Document): void {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = DEFAULT_STYLES;
    doc.head.appendChild(style);
}

/**
 * Starts drawing the store's surfaces into `container`, one `<section class="a2ui-surface">` each, in the order they were opened.
 * Surfaces already open are drawn at once.
 */
export function mountSurfaces(options: MountOptions): Mounted {
    const { container, store } = options;
    const doc = container.ownerDocument;
    if (options.injectStyles !== false) injectStyles(doc);
    const hosts = new Map<string, { node: HTMLElement; scope: Scope }>();
    const redraw = new Set<string>();
    const refresh = new Set<string>();
    let queued = false;

    const draw = (surfaceId: string): void => {
        const host = hosts.get(surfaceId);
        const surface = store.surface(surfaceId);
        if (!host || !surface) return;
        host.scope.dispose();
        host.scope = new Scope();
        host.node.replaceChildren();
        if (!surface.components.has("root")) return;
        const ctx: Ctx = { store, surface, doc, scope: host.scope, base: [], depth: 0, trail: new Set(), live: { count: 0 }, options };
        host.node.appendChild(child("root", ctx, undefined));
    };

    const flush = (): void => {
        queued = false;
        for (const id of redraw) draw(id);
        for (const id of refresh) if (!redraw.has(id)) hosts.get(id)?.scope.run();
        redraw.clear();
        refresh.clear();
    };
    const schedule = (): void => {
        if (queued) return;
        queued = true;
        queueMicrotask(flush);
    };
    const open = (surfaceId: string): void => {
        if (hosts.has(surfaceId)) return;
        const node = el(doc, "section", "a2ui-surface");
        node.dataset.surfaceId = surfaceId;
        container.appendChild(node);
        hosts.set(surfaceId, { node, scope: new Scope() });
        redraw.add(surfaceId);
    };

    for (const summary of store.summaries()) open(summary.surfaceId);
    if (hosts.size) schedule();

    const unsubscribe = store.subscribe((event) => {
        if (event.type === "surface") {
            if (event.change === "deleted") {
                hosts.get(event.surfaceId)?.scope.dispose();
                hosts.get(event.surfaceId)?.node.remove();
                hosts.delete(event.surfaceId);
                return;
            }
            open(event.surfaceId);
            redraw.add(event.surfaceId);
        } else {
            refresh.add(event.surfaceId);
        }
        schedule();
    });

    return {
        element: (surfaceId) => hosts.get(surfaceId)?.node,
        destroy() {
            unsubscribe();
            for (const { node, scope } of hosts.values()) {
                scope.dispose();
                node.remove();
            }
            hosts.clear();
        },
    };
}

export { childIds };
