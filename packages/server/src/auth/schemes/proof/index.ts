/**
 * `proof`: the page side. The caller proves it knows the session's pairing code without sending it
 * (`HMAC-SHA256(code, text)`), and the relay proves it first. A wrong proof counts toward a lockout.
 */
import type { AuthFactory, AuthResult, Credential, Principal, Renewer, Revoker, Verifier } from "../../types.ts";
import { PROVIDE_SCOPE } from "../../types.ts";
import { Pairing } from "./pairing.ts";

export interface ProofConfig {
    /** Fixed code, for tests and protocol test vectors only. The relay never sets it. */
    code?: string;
    /** Called when a principal is revoked, so the transport can drop the connection. */
    onRevoke?: (principal: Principal) => void;
}

/** The proof verifier also holds the relay's side of the handshake, which only this scheme has. */
export interface ProofVerifier extends Verifier {
    /** The code the user pastes into the page, as `wgate1.<port>.<code>`. */
    readonly code: string;
    rotate(): void;
    /** The relay's own proof, sent first so the page can tell a real relay from a program that grabbed the port. */
    prove(text: string): string;
    /** Too many wrong proofs lately? */
    isLocked(): boolean;
    /**
     * Asks to send the relay's proof. `false` while locked or when too many went out in the last minute. A `true`
     * counts the challenge, so call it only when one is really about to be sent.
     */
    beginChallenge(now?: number): boolean;
}

const fail = (code: "bad_credential" | "locked", reason: string): AuthResult => ({ ok: false, failure: { code, reason } });

export const proofFactory: AuthFactory<ProofConfig, ProofVerifier> = {
    scheme: "proof",

    createVerifier(config) {
        const pairing = new Pairing(config.code);
        return {
            get code() { return pairing.code; },
            rotate() { pairing.code = pairing.newCode(); },
            prove: (text) => pairing.prove(text),
            isLocked: () => pairing.isLocked(),
            beginChallenge: (now) => pairing.beginChallenge(now),
            async verify(credential: Credential): Promise<AuthResult> {
                if (credential.scheme !== "proof") return fail("bad_credential", `not a proof credential: ${credential.scheme}`);
                if (pairing.isLocked()) return fail("locked", "Too many wrong proofs, try again in a minute.");
                if (!pairing.verify(credential.value, credential.context.text ?? "")) return fail("bad_credential", "The proof is wrong.");
                return {
                    ok: true,
                    principal: {
                        scheme: "proof",
                        role: "provider",
                        subject: credential.context.origin ?? "",
                        scopes: [PROVIDE_SCOPE],
                        // no token expiry yet, the pairing lasts as long as the connection
                        expiresAt: Number.POSITIVE_INFINITY,
                    },
                };
            },
        };
    },

    // nothing to renew until pairing codes become single-use tokens
    createRenewer(): Renewer | null {
        return null;
    },

    createRevoker(config): Revoker {
        return { revoke: async (principal) => config.onRevoke?.(principal) };
    },
};
