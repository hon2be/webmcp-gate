/**
 * Lifecycle hook types.
 *
 * This package knows nothing about a page, a relay or any app: no imports, no DOM, no Node APIs. A hook is a layer
 * around a tool call, so it can only make the call stricter. It can refuse, ask a person, or clean a value, but it
 * can never skip a guard or an approval that sits outside of it.
 */

/** The stages one call passes through, top to bottom. */
export const HOOK_STAGES = [
    "session-start", // a tab connected, before its tools are listed (observe)
    "tool-register", // a tool is about to be shown: hide it or change its description
    "pre-call", //      the call just arrived: check, refuse, change the input, ask a person
    "pre-approval", //  right before a person is asked: add words, or refuse for them
    "post-approval", // right after a person said yes: check again
    "pre-execute", //   after every guard, right before the effect: the last refusal
    "post-execute", //  right after the effect: clean the result
    "on-refuse", //     a hook refused the call (observe)
    "on-error", //      something threw (observe)
    "on-handover", //   an app handed a delete or deploy to a person (observe, apps only)
    "session-end", //   the tab left (observe)
] as const;

export type HookStage = (typeof HOOK_STAGES)[number];

/** Stages that only watch. Their outcome cannot change anything. */
export const OBSERVE_STAGES: readonly HookStage[] = ["session-start", "on-refuse", "on-error", "on-handover", "session-end"];

export type HookEffect = "read" | "write" | "delete" | "deploy";

/** What a hook sees of a tool. */
export interface HookTool {
    name: string;
    /** What kind of tool it is, in the app's own words. The relay uses `tab` for tools a page registered. */
    kind: string;
    effect?: HookEffect;
    description?: string;
}

/** What a hook gets. Treat it as read-only. */
export interface HookContext {
    stage: HookStage;
    tool?: HookTool;
    input?: Record<string, unknown>;
    /** The result, in `post-execute`. */
    result?: unknown;
    /** The words a person will read, in `pre-approval`. */
    message?: string;
    /** Why a call was refused or failed. */
    reason?: string;
    /** The app's current brand (or tenant) id, for rules that depend on it. */
    brandId?: number;
    /** Who the call is for, when the host knows (the relay fills in the tab). */
    tab?: { id: string; origin: string; label: string | null; kind: string | null };
    /** Anything else the host wants hooks to see. */
    meta?: Readonly<Record<string, unknown>>;
    at: number;
}

/** What a hook returns. Returning nothing means `continue`. */
export type HookOutcome =
    | { action: "continue" }
    | { action: "refuse"; reason: string }
    /** A person has to approve before the call goes on (`pre-call` only). It is a stricter outcome, not a weaker one. */
    | { action: "approve"; message: string }
    | { action: "replace"; input?: Record<string, unknown>; result?: unknown; message?: string; description?: string };

export const proceed = (): HookOutcome => ({ action: "continue" });
export const refuse = (reason: string): HookOutcome => ({ action: "refuse", reason });
export const approve = (message: string): HookOutcome => ({ action: "approve", message });
export const replace = (patch: Omit<Extract<HookOutcome, { action: "replace" }>, "action">): HookOutcome => ({ action: "replace", ...patch });

/** Which tools a hook is for. A field left out matches everything. */
export interface HookMatch {
    /** Tool name. `*` is the only wildcard (for example `api.system.*`). */
    tool?: string | readonly string[];
    effect?: readonly HookEffect[];
    kind?: readonly string[];
    /** Only when the current brand id is one of these. */
    brand?: readonly number[];
}

export interface Hook {
    /** Unique. Status and config refer to it. */
    name: string;
    stage: HookStage | readonly HookStage[];
    match?: HookMatch;
    /** Lower runs first. Default 100. */
    priority?: number;
    /** More conditions in code. The hook is skipped when this is false. */
    when?: (context: HookContext) => boolean;
    run: (context: HookContext) => HookOutcome | void | Promise<HookOutcome | void>;
    /** Core hooks only: runs at the end of its stage, so it sees what other hooks made. */
    last?: boolean;
    /** Core hooks only: what to answer when this hook throws or runs out of time. Without it the call is refused. */
    failure?: (context: HookContext) => HookOutcome;
}

/** One line of the record. */
export interface HookLogEntry {
    seq: number;
    at: number;
    stage: HookStage;
    tool?: string;
    hook: string;
    core: boolean;
    outcome: "continue" | "refuse" | "replace" | "error" | "timeout" | "ignored";
    reason?: string;
}

/** What one stage came to. */
export interface HookRunResult {
    /** A refusal stops the call. */
    refused?: string;
    /** Questions for a person, asked by `pre-call` hooks. */
    approvals?: string[];
    input?: Record<string, unknown>;
    result?: unknown;
    message?: string;
    description?: string;
}

/** One declarative rule. */
export interface HookRule {
    name: string;
    stage: HookStage | readonly HookStage[];
    match?: HookMatch;
    /** `refuse` refuses, `audit` only records, `hide` hides the tool (`tool-register` only). */
    action: "refuse" | "audit" | "hide";
    reason?: string;
    priority?: number;
    enabled?: boolean;
}

export interface HookConfig {
    rules?: readonly HookRule[];
    /** Names of user hooks to switch off. A core hook can't be switched off. */
    disable?: readonly string[];
}

/** What applying a config did. */
export interface HookConfigReport {
    applied: string[];
    denied: Array<{ name: string; why: string }>;
}

/** Every sentence the runtime itself writes. Replace some of them to change the language. */
export interface HookMessages {
    nameRequired: string;
    duplicate: (name: string) => string;
    unknownStage: (name: string) => string;
    coreOnly: (name: string) => string;
    coreCannotSwitch: string;
    coreCannotDisable: string;
    coreDisableAttempt: string;
    noSuchHook: string;
    duplicateRule: string;
    approveOnlyPreCall: string;
    cannotChangeHere: string;
    timedOut: (ms: number) => string;
    coreFailed: (name: string) => string;
    ruleRefused: (rule: string) => string;
    ruleNoName: string;
    ruleBadStage: string;
    ruleHideStage: string;
    ruleRefuseStage: string;
    approvalAsked: string;
}
