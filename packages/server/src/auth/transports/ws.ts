/**
 * How the page leg carries a credential and shows a failure. The protocol itself (messages, close codes) is unchanged,
 * this only keeps the translation out of TabLink.
 */
import { CLOSE } from "@webmcp-gate/protocol";
import type { AuthFailure, Credential } from "../types.ts";

/** The credential in a tab's `auth` message. `text` is what the proof must be a proof of. */
export function proofCredential(proof: unknown, text: string, origin: string): Credential {
    return { scheme: "proof", value: typeof proof === "string" ? proof : "", context: { text, origin } };
}

/** Every refusal on this leg closes with the same code, so a refused page can't tell a wrong proof from a lockout. */
export const closeCodeFor = (_failure: AuthFailure): number => CLOSE.badCode;
