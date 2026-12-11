/**
 * The hook registry and the runner.
 *
 * Five rules:
 * 1. Hooks only make a call stricter. A hook that says `continue` does not skip a guard or an approval, those sit outside this layer.
 * 2. A stage only takes the changes it allows: the input in `pre-call`, the words in `pre-approval` and `tool-register`, the result in `post-execute`.
 * 3. A user hook that throws or runs out of time is skipped and recorded, it never breaks the call. A core hook that does is fail-closed.
 * 4. A core hook can't be switched off or removed. Trying is refused and recorded.
 * 5. Every value that leaves through the record or the status goes through `mask` first.
 */
import {
    HOOK_STAGES, OBSERVE_STAGES,
    type Hook, type HookConfig, type HookConfigReport, type HookContext, type HookLogEntry, type HookMatch, type HookMessages, type HookOutcome,
    type HookRule, type HookRunResult, type HookStage, type HookTool,
} from "./types.ts";

export interface HookRuntimeOptions {
    /** Masks what leaves through the record and the status. Required: without it nothing would be hidden. */
    mask: (value: unknown) => unknown;
    /** How long one hook may take, in ms. Default 2000. */
    timeoutMs?: number;
    /** How many recent records to keep. Default 200. */
    logSize?: number;
    /** What stands in for a value that could not be masked. Default `[masked]`. */
    maskedValue?: string;
    /** Replaces the sentences the runtime writes. */
    messages?: Partial<HookMessages>;
    now?: () => number;
}

interface Entry {
    hook: Hook;
    core: boolean;
    /** Made by a config rule. */
    fromConfig: boolean;
    order: number;
    enabled: boolean;
    calls: number;
    errors: number;
}

/** One line of the status. */
export interface HookStatusItem {
    name: string;
    stages: HookStage[];
    core: boolean;
    source: "core" | "code" | "config";
    enabled: boolean;
    priority: number;
    calls: number;
    errors: number;
}

export interface HookStatus {
    stages: readonly HookStage[];
    hooks: HookStatusItem[];
    recent: HookLogEntry[];
}

const DEFAULT_PRIORITY = 100;
export const MASK_ALL = "[masked]";

export const DEFAULT_MESSAGES: HookMessages = {
    nameRequired: "A hook needs a name.",
    duplicate: (name) => `A hook named ${name} already exists.`,
    unknownStage: (name) => `Unknown stage in hook ${name}.`,
    coreOnly: (name) => `last and failure are for core hooks only: ${name}`,
    coreCannotSwitch: "A core hook can't be switched off.",
    coreCannotDisable: "A core hook can't be switched off.",
    coreDisableAttempt: "Refused an attempt to switch it off by config.",
    noSuchHook: "No such hook.",
    duplicateRule: "A rule with the same name exists.",
    approveOnlyPreCall: "Asking for approval works in pre-call only.",
    cannotChangeHere: "This stage can't change that value.",
    timedOut: (ms) => `Timed out (${ms}ms).`,
    coreFailed: (name) => `Refused because the policy hook ${name} failed.`,
    ruleRefused: (rule) => `Refused by the config rule ${rule}.`,
    ruleNoName: "The rule has no name.",
    ruleBadStage: "Unknown stage.",
    ruleHideStage: "hide works in tool-register only.",
    ruleRefuseStage: "refuse works in the stages before the effect only.",
    approvalAsked: "Asked a person for approval.",
};

/** The two timer functions, found on whatever global this runs in (a page, Node, a worker). */
const timers = globalThis as unknown as { setTimeout(run: () => void, ms: number): unknown; clearTimeout(id: unknown): void };

function globMatch(pattern: string, name: string): boolean {
    if (!pattern.includes("*")) return pattern === name;
    const source = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    return new RegExp(`^${source}$`).test(name);
}

/** Does this hook apply to this tool and situation. */
export function matches(match: HookMatch | undefined, context: HookContext): boolean {
    if (!match) return true;
    const tool = context.tool;
    if (match.tool !== undefined) {
        const patterns = ([] as string[]).concat(match.tool as string | string[]);
        if (!tool || !patterns.some((pattern) => globMatch(pattern, tool.name))) return false;
    }
    if (match.effect && (!tool?.effect || !match.effect.includes(tool.effect))) return false;
    if (match.kind && (!tool || !match.kind.includes(tool.kind))) return false;
    if (match.brand && (context.brandId === undefined || !match.brand.includes(context.brandId))) return false;
    return true;
}

/** The value if it comes in time, otherwise why not. */
async function withTimeout<T>(work: Promise<T> | T, ms: number): Promise<{ ok: true; value: T } | { ok: false; timeout: boolean; error?: unknown }> {
    let timer: unknown;
    const limit = new Promise<"timeout">((resolve) => { timer = timers.setTimeout(() => resolve("timeout"), ms); });
    try {
        const settled = await Promise.race([Promise.resolve(work), limit]);
        if (settled === "timeout") return { ok: false, timeout: true };
        return { ok: true, value: settled as T };
    } catch (error) {
        return { ok: false, timeout: false, error };
    } finally {
        if (timer !== undefined) timers.clearTimeout(timer);
    }
}

export function createHookRuntime(options: HookRuntimeOptions) {
    const now = options.now ?? Date.now;
    const text: HookMessages = { ...DEFAULT_MESSAGES, ...options.messages };
    const maskedValue = options.maskedValue ?? MASK_ALL;
    // if masking itself throws, nothing is let through: the whole value is hidden
    const mask = (value: unknown): unknown => {
        try {
            return options.mask(value);
        } catch {
            return maskedValue;
        }
    };
    const timeoutMs = options.timeoutMs ?? 2_000;
    const logSize = options.logSize ?? 200;
    const entries = new Map<string, Entry>();
    const log: HookLogEntry[] = [];
    let seq = 0;
    let order = 0;
    let configNames = new Set<string>();

    const record = (entry: Omit<HookLogEntry, "seq" | "at">) => {
        const reason = entry.reason === undefined ? undefined : String(mask(entry.reason));
        log.push({ seq: ++seq, at: now(), ...entry, ...(reason === undefined ? {} : { reason }) });
        if (log.length > logSize) log.splice(0, log.length - logSize);
    };

    const stagesOf = (hook: Hook): HookStage[] => ([] as HookStage[]).concat(hook.stage as HookStage | HookStage[]);

    const add = (hook: Hook, core: boolean, fromConfig: boolean): void => {
        if (!hook.name) throw new Error(text.nameRequired);
        if (entries.has(hook.name)) throw new Error(text.duplicate(hook.name));
        const stages = stagesOf(hook);
        if (!stages.length || stages.some((stage) => !HOOK_STAGES.includes(stage))) throw new Error(text.unknownStage(hook.name));
        // a user hook can't use `last` to stand behind the core hooks
        if (!core && (hook.last || hook.failure)) throw new Error(text.coreOnly(hook.name));
        entries.set(hook.name, { hook, core, fromConfig, order: ++order, enabled: true, calls: 0, errors: 0 });
    };

    /** The hooks that run in a stage: normal ones by priority then by order, then the `last` core ones. */
    const pick = (stage: HookStage, context: HookContext): Entry[] => {
        const live = [...entries.values()].filter((entry) => entry.enabled && stagesOf(entry.hook).includes(stage) && matches(entry.hook.match, context));
        const byOrder = (a: Entry, b: Entry) => (a.hook.priority ?? DEFAULT_PRIORITY) - (b.hook.priority ?? DEFAULT_PRIORITY) || a.order - b.order;
        return [...live.filter((entry) => !entry.hook.last).sort(byOrder), ...live.filter((entry) => entry.hook.last).sort(byOrder)];
    };

    const runner = {
        /** Adds a user hook. The function it returns takes it off again. */
        register(hook: Hook): () => void {
            add(hook, false, false);
            return () => {
                const entry = entries.get(hook.name);
                if (entry && !entry.core && !entry.fromConfig) entries.delete(hook.name);
            };
        },

        /** Adds a core policy hook. There is no way to switch it off or take it away, and nothing is returned to try. */
        registerCore(hook: Hook): void {
            add(hook, true, false);
        },

        /** Switches a user hook off or on. A core hook refuses. */
        setEnabled(name: string, enabled: boolean): boolean {
            const entry = entries.get(name);
            if (!entry) return false;
            if (entry.core) {
                record({ stage: stagesOf(entry.hook)[0], hook: name, core: true, outcome: "ignored", reason: text.coreCannotSwitch });
                return false;
            }
            entry.enabled = enabled;
            return true;
        },

        /** Applies a declarative config. Hooks made by the earlier config are removed first, then built again. */
        applyConfig(config: HookConfig): HookConfigReport {
            const report: HookConfigReport = { applied: [], denied: [] };
            for (const name of configNames) entries.delete(name);
            configNames = new Set();
            for (const entry of entries.values()) if (!entry.core) entry.enabled = true;
            for (const rule of config.rules ?? []) {
                const problem = ruleProblem(rule, text);
                if (problem) { report.denied.push({ name: rule.name, why: problem }); continue; }
                if (rule.enabled === false) continue;
                const name = `config:${rule.name}`;
                if (entries.has(name)) { report.denied.push({ name: rule.name, why: text.duplicateRule }); continue; }
                add(compileRule(rule, name, text), false, true);
                configNames.add(name);
                report.applied.push(rule.name);
            }
            for (const name of config.disable ?? []) {
                const entry = entries.get(name);
                if (!entry) { report.denied.push({ name, why: text.noSuchHook }); continue; }
                if (entry.core) {
                    report.denied.push({ name, why: text.coreCannotDisable });
                    record({ stage: stagesOf(entry.hook)[0], hook: name, core: true, outcome: "ignored", reason: text.coreDisableAttempt });
                    continue;
                }
                entry.enabled = false;
                report.applied.push(`disable:${name}`);
            }
            return report;
        },

        /** Is any hook switched on for this stage? A host can skip building a context nobody will read. */
        active(stage: HookStage): boolean {
            for (const entry of entries.values()) if (entry.enabled && stagesOf(entry.hook).includes(stage)) return true;
            return false;
        },

        /** Runs one stage. A refusal stops it there. */
        async run(stage: HookStage, base: Omit<HookContext, "stage" | "at"> = {}): Promise<HookRunResult> {
            const observe = OBSERVE_STAGES.includes(stage);
            let context: HookContext = { ...base, stage, at: now() };
            const out: HookRunResult = {};
            for (const entry of pick(stage, context)) {
                const { hook, core } = entry;
                entry.calls += 1;
                const done = await withTimeout(Promise.resolve().then(() => (hook.when && !hook.when(context) ? undefined : hook.run(context))), timeoutMs);
                if (!done.ok) {
                    entry.errors += 1;
                    const reason = done.timeout ? text.timedOut(timeoutMs) : done.error instanceof Error ? done.error.message : String(done.error);
                    record({ stage, tool: context.tool?.name, hook: hook.name, core, outcome: done.timeout ? "timeout" : "error", reason });
                    // a user hook is skipped, a core hook stops the call (or answers with its own `failure`)
                    if (core && !observe) {
                        const fallback: HookOutcome = hook.failure ? hook.failure(context) : { action: "refuse", reason: text.coreFailed(hook.name) };
                        context = applyOutcome(stage, fallback, context, out, hook.name, core, record, text).context;
                        if (out.refused !== undefined) return out;
                    }
                    if (!observe) void runner.run("on-error", { tool: context.tool, tab: context.tab, reason: `${hook.name}: ${reason}` }).catch(() => undefined);
                    continue;
                }
                if (observe) {
                    record({ stage, tool: context.tool?.name, hook: hook.name, core, outcome: "continue" });
                    continue;
                }
                const outcome = done.value ?? { action: "continue" as const };
                context = applyOutcome(stage, outcome, context, out, hook.name, core, record, text).context;
                if (out.refused !== undefined) return out;
            }
            return out;
        },

        /** The read-only status, values masked. */
        status(): HookStatus {
            const hooks = [...entries.values()].sort((a, b) => a.order - b.order).map((entry): HookStatusItem => ({
                name: entry.hook.name,
                stages: stagesOf(entry.hook),
                core: entry.core,
                source: entry.core ? "core" : entry.fromConfig ? "config" : "code",
                enabled: entry.enabled,
                priority: entry.hook.priority ?? DEFAULT_PRIORITY,
                calls: entry.calls,
                errors: entry.errors,
            }));
            const masked = mask({ stages: HOOK_STAGES, hooks, recent: [...log] });
            // hidden as a whole: keep only the shape
            return (typeof masked === "object" && masked !== null ? masked : { stages: HOOK_STAGES, hooks: [], recent: [] }) as HookStatus;
        },

        /** The mask this runtime uses, so a host masks its own outputs the same way. */
        mask,
    };

    return runner;
}

export type HookRuntime = ReturnType<typeof createHookRuntime>;

/** Takes only the changes a stage allows and puts them into the context. */
function applyOutcome(
    stage: HookStage,
    outcome: HookOutcome,
    context: HookContext,
    out: HookRunResult,
    hook: string,
    core: boolean,
    record: (entry: Omit<HookLogEntry, "seq" | "at">) => void,
    text: HookMessages,
): { context: HookContext } {
    const tool = context.tool?.name;
    if (outcome.action === "refuse") {
        out.refused = outcome.reason;
        record({ stage, tool, hook, core, outcome: "refuse", reason: outcome.reason });
        return { context };
    }
    if (outcome.action === "approve") {
        if (stage !== "pre-call") {
            record({ stage, tool, hook, core, outcome: "ignored", reason: text.approveOnlyPreCall });
            return { context };
        }
        out.approvals = [...(out.approvals ?? []), outcome.message];
        record({ stage, tool, hook, core, outcome: "continue", reason: text.approvalAsked });
        return { context };
    }
    if (outcome.action === "continue") {
        record({ stage, tool, hook, core, outcome: "continue" });
        return { context };
    }
    const next = { ...context };
    let used = false;
    if (outcome.input !== undefined && stage === "pre-call") { out.input = outcome.input; next.input = outcome.input; used = true; }
    if (outcome.result !== undefined && stage === "post-execute") { out.result = outcome.result; next.result = outcome.result; used = true; }
    if (outcome.message !== undefined && stage === "pre-approval") { out.message = outcome.message; next.message = outcome.message; used = true; }
    if (outcome.description !== undefined && stage === "tool-register") {
        out.description = outcome.description;
        next.tool = { ...(context.tool as HookTool), description: outcome.description };
        used = true;
    }
    record({ stage, tool, hook, core, outcome: used ? "replace" : "ignored", ...(used ? {} : { reason: text.cannotChangeHere }) });
    return { context: next };
}

/** Does the rule make sense. */
function ruleProblem(rule: HookRule, text: HookMessages): string | null {
    const stages = ([] as HookStage[]).concat(rule.stage as HookStage | HookStage[]);
    if (!rule.name) return text.ruleNoName;
    if (!stages.length || stages.some((stage) => !HOOK_STAGES.includes(stage))) return text.ruleBadStage;
    if (rule.action === "hide" && stages.some((stage) => stage !== "tool-register")) return text.ruleHideStage;
    if (rule.action === "refuse" && stages.some((stage) => OBSERVE_STAGES.includes(stage) || stage === "post-execute")) return text.ruleRefuseStage;
    return null;
}

function compileRule(rule: HookRule, name: string, text: HookMessages): Hook {
    const reason = rule.reason ?? text.ruleRefused(rule.name);
    return {
        name,
        stage: rule.stage,
        ...(rule.match ? { match: rule.match } : {}),
        priority: rule.priority ?? DEFAULT_PRIORITY,
        // `hide` refuses the listing in tool-register: a refusal there hides the tool
        run: () => (rule.action === "audit" ? undefined : { action: "refuse", reason }),
    };
}
