/**
 * Runs one call through the stages around its effect, for hosts that have no queue of their own to place the stages in.
 * (The relay places them itself, because its `pre-execute` has to come after the wait in the lane.)
 */
import type { HookRuntime } from "./runtime.ts";
import type { HookContext, HookTool } from "./types.ts";

/** Thrown when a hook refuses the call. The effect did not run. */
export class HookRefusal extends Error {
    constructor(readonly reason: string, readonly stage: string) {
        super(reason);
        this.name = "HookRefusal";
    }
}

export interface HookedCall<T> {
    tool: HookTool;
    input: Record<string, unknown>;
    /** Extra context for hooks: the tab, the brand, anything else. */
    context?: Pick<HookContext, "tab" | "brandId" | "meta">;
    /**
     * Asks a person. It is called once per question a `pre-call` hook asked, after `pre-approval` and before `post-approval`.
     * Without it a call that needs approval is refused, a hook can't be answered by nobody.
     */
    approve?: (message: string) => Promise<boolean>;
    /** Cancels the call. Looked at again after every approval: a person may take a minute, and a call that was cancelled meanwhile must not run. */
    signal?: { readonly aborted: boolean };
    /** `false` when what the call was for is gone (the tab left, the page closed). Asked again after every approval. */
    alive?: () => boolean;
    /**
     * What the call is about right now (a tab's connection, the target's id and version …). It is read before each question and again after the answer;
     * if the two readings differ the call is refused: the person answered about something that is no longer there.
     */
    stamp?: () => unknown;
    /** The effect. It gets the input as the hooks left it. */
    execute: (input: Record<string, unknown>) => Promise<T>;
}

/**
 * pre-call → (pre-approval → ask → post-approval)* → pre-execute → execute → post-execute.
 * A refusal throws `HookRefusal` after `on-refuse`. Anything the effect throws goes to `on-error` and is thrown again.
 */
export async function runHooked<T>(hooks: HookRuntime, call: HookedCall<T>): Promise<T> {
    const base = { tool: call.tool, ...call.context };
    const stop = async (reason: string, stage: string): Promise<never> => {
        await hooks.run("on-refuse", { ...base, input: call.input, reason });
        throw new HookRefusal(reason, stage);
    };
    const pre = await hooks.run("pre-call", { ...base, input: call.input });
    if (pre.refused !== undefined) return stop(pre.refused, "pre-call");
    const input = pre.input ?? call.input;
    // what the person is shown an answer about: the tool, the input as the hooks left it, the context, and whatever the host says it is about
    const fingerprint = (): string => JSON.stringify([call.tool, input, call.context ?? null, call.stamp?.() ?? null]);
    // after an answer: give everything that was waiting a turn, then look again. Not a hook, so no hook can switch it off or weaken it
    const recheck = async (before: string, stage: string): Promise<void> => {
        await new Promise<void>((resolve) => (globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown }).setTimeout(resolve, 0));
        if (call.signal?.aborted) return stop("The call was cancelled while it waited for approval.", stage);
        if (call.alive && !call.alive()) return stop("What the call was for is gone (disconnected) while it waited for approval.", stage);
        let now: string;
        try { now = fingerprint(); } catch { return stop("The call could not be checked again after approval, so it was refused.", stage); }
        if (now !== before) return stop("The call changed while it waited for approval, so the answer no longer applies.", stage);
    };
    for (const question of pre.approvals ?? []) {
        const asked = await hooks.run("pre-approval", { ...base, input, message: question });
        if (asked.refused !== undefined) return stop(asked.refused, "pre-approval");
        const before = fingerprint();
        if (!call.approve || !(await call.approve(asked.message ?? question))) return stop(`Not approved: ${asked.message ?? question}`, "pre-approval");
        await recheck(before, "post-approval");
        const again = await hooks.run("post-approval", { ...base, input });
        if (again.refused !== undefined) return stop(again.refused, "post-approval");
        await recheck(before, "post-approval");
    }
    const ready = await hooks.run("pre-execute", { ...base, input });
    if (ready.refused !== undefined) return stop(ready.refused, "pre-execute");
    let result: T;
    try {
        result = await call.execute(ready.input ?? input);
    } catch (error) {
        await hooks.run("on-error", { ...base, input, reason: error instanceof Error ? error.message : String(error) });
        throw error;
    }
    const after = await hooks.run("post-execute", { ...base, input, result });
    if (after.refused !== undefined) return stop(after.refused, "post-execute");
    return (after.result === undefined ? result : after.result) as T;
}
