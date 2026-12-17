/**
 * The relay's hooks: the runtime, the masker and the core hooks that can't be switched off.
 *
 * What a hook can do here is only to make a call stricter. The stages sit around the code that was already there
 * (the origin check, the pairing, the ordering, the time limit), they do not replace any of it.
 */
import {
    approve, createHookRuntime, createInjectionGuard, createMasker, proceed, refuse, replace,
    type Hook, type HookConfig, type HookMatch, type HookRuntime,
} from "@webmcp-gate/hooks";
import type { ResolvedConfig } from "../config/types.ts";

/** What a hidden value becomes in everything the relay prints or returns. */
const MASKED = "[masked]";

/**
 * A pairing string: `wgate1.<port>.<code>`, `wgates1.…` over TLS, `wgatep1.<port>.<code>.<pin>` pinned.
 * The user needs it once, in `status` and `copy_connection`, to paste it into their page. Every other place that could show it hides it.
 */
export const CONNECTION_SHAPE = /wgate[sp]?1\.\d{2,5}\.[0-9A-Za-z-]{10,}(?:\.[a-f0-9]{16,})?/g;

/**
 * The one masker of the relay. Only absurd sizes are cut here (the relay has its own `maxResultChars`),
 * and it is the same function for tool results, errors, approval texts, hook records, the hook status and the log.
 */
export const gateMasker = createMasker({
    mask: MASKED,
    // finite, so one huge value cannot make the relay work without end; the relay's own maxResultChars cuts far below these
    maxText: 1_000_000,
    maxItems: 10_000,
    maxTotal: 4_000_000,
    maxDepth: 64,
    extraPatterns: [[CONNECTION_SHAPE, MASKED]],
});

/** What the hooks of the relay get to call. A config file can't import this package, so the helpers come as arguments. */
export interface HookHelpers {
    refuse: typeof refuse;
    approve: typeof approve;
    replace: typeof replace;
    proceed: typeof proceed;
    /** The masker the relay uses. Use it for anything your own hook prints. */
    mask: { text(value: string): string; value(value: unknown): unknown };
}

/** What `registerHooks` in the config gets. It can add user hooks and read the status, nothing more. */
export type HookRegistry = Pick<HookRuntime, "register" | "status">;

const helpers: HookHelpers = {
    refuse, approve, replace, proceed,
    mask: { text: (value) => gateMasker.maskTextSafe(value), value: (value) => gateMasker.maskValueSafe(value) },
};

/** Core hooks. They have no switch, and a hook of the user stands before them in the stage, never behind. */
const CORE_HOOKS: readonly Hook[] = [
    // text in a result that talks to the agent is marked as data, before the masker runs (rules only here; a judge is added by the relay when one is set up)
    createInjectionGuard(),
    {
        // a tab's answer, and what a custom tool gets back from `bridge.call`, never carries a secret out
        name: "gate.mask-result",
        stage: "post-execute",
        last: true,
        run: ({ result }) => (result === undefined ? undefined : replace({ result: gateMasker.maskValueSafe(result) })),
        failure: () => refuse("The result was withheld because it could not be checked for secrets."),
    },
    {
        // the words a person reads before they say yes
        name: "gate.mask-approval",
        stage: "pre-approval",
        last: true,
        run: ({ message }) => (message === undefined ? undefined : replace({ message: gateMasker.maskTextSafe(message) })),
        failure: () => refuse("The approval text could not be checked for secrets, so nobody was asked."),
    },
];

/** A runtime with the core hooks and nothing else. */
export function createCoreRuntime(): HookRuntime {
    const hooks = createHookRuntime({ mask: (value) => gateMasker.maskValueSafe(value), maskedValue: MASKED });
    for (const hook of CORE_HOOKS) hooks.registerCore(hook);
    return hooks;
}

/** What the relay really puts in the fields a hook can match on. A rule that asks for anything else could never fire, and a refusal that never fires is a hole. */
export const RELAY_MATCHABLE = { effect: ["read", "write"], kind: ["tab", "relay"] } as const;

/** Why a match can never be met by the relay, or null. `effect` is `read` when the tab says `readOnlyHint: true` and `write` otherwise (so `write` covers every tool that is not known to be read-only). */
export function unsatisfiable(match: HookMatch | undefined): string | null {
    if (!match) return null;
    const bad = (values: readonly string[] | undefined, allowed: readonly string[]) => values?.filter((value) => !allowed.includes(value));
    const effect = bad(match.effect, RELAY_MATCHABLE.effect);
    if (effect?.length) return `the relay only knows the effects ${RELAY_MATCHABLE.effect.join(" and ")}, not ${effect.join(", ")} (use "write" for everything that is not read-only)`;
    const kind = bad(match.kind, RELAY_MATCHABLE.kind);
    if (kind?.length) return `the relay only sets kind ${RELAY_MATCHABLE.kind.join(" or ")}, not ${kind.join(", ")} (the tab's own kind is in \`tab.kind\`, for \`when\`)`;
    if (match.brand !== undefined) return "the relay has no brand, so a rule on brand could never match";
    return null;
}

/** A config that cannot be put in force as written. Unlike a warning it stops the setup. */
export class HookConfigError extends Error {}

/**
 * Adds the config's rules, then the config's code, to a runtime. A problem in the config never stops the relay,
 * it comes back as a warning. What was registered before an error stays, like it does for `tools`.
 */
export async function configureRelayHooks(hooks: HookRuntime, config: Pick<ResolvedConfig, "hooks" | "registerHooks">): Promise<string[]> {
    const warnings: string[] = [];
    for (const rule of config.hooks?.rules ?? []) {
        const why = unsatisfiable(rule.match as HookMatch | undefined);
        if (why) throw new HookConfigError(`Config hook rule ${rule.name} could never match: ${why}`);
    }
    if (config.hooks) {
        const report = hooks.applyConfig(config.hooks as HookConfig);
        for (const { name, why } of report.denied) warnings.push(`Config hook rule ${name} was not applied: ${why}`);
    }
    if (config.registerHooks) {
        try {
            const register: HookRegistry["register"] = (hook) => {
                const why = unsatisfiable(hook.match);
                if (why) throw new HookConfigError(`Hook ${hook.name} could never match: ${why}`);
                return hooks.register(hook);
            };
            await config.registerHooks({ register, status: hooks.status }, helpers);
        } catch (error) {
            if (error instanceof HookConfigError) throw error;
            warnings.push(`Config registerHooks failed: ${gateMasker.maskTextSafe(error instanceof Error ? error.message : String(error))}`);
        }
    }
    return warnings;
}
