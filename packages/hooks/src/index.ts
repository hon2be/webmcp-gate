/**
 * @webmcp-gate/hooks: lifecycle hooks and a fail-closed masker for tool calls. No dependencies, no DOM, no Node.
 */
export { createHookRuntime, matches, MASK_ALL, DEFAULT_MESSAGES, type HookRuntime, type HookRuntimeOptions, type HookStatus, type HookStatusItem } from "./runtime.ts";
export { HookRefusal, runHooked, type HookedCall } from "./run.ts";
export {
    HOOK_STAGES, OBSERVE_STAGES, approve, proceed, refuse, replace,
    type Hook, type HookConfig, type HookConfigReport, type HookContext, type HookEffect, type HookLogEntry, type HookMatch, type HookMessages,
    type HookOutcome, type HookRule, type HookRunResult, type HookStage, type HookTool,
} from "./types.ts";
export { createMasker, defaultMasker, MASK, SECRET_KEY, maskText, maskAndClip, maskValue, maskValueSafe, maskTextSafe, type MaskOptions, type Masker } from "./mask.ts";
export { createInjectionGuard, scanInjection, INJECTION_RULES, type InjectionJudge, type InjectionGuardOptions, type InjectionFinding, type InjectionScan, type InjectionLimits } from "./injection.ts";
