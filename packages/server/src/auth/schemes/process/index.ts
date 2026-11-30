/**
 * `process`: the agent side over stdio. The agent started this relay as its own child process, so the OS process
 * boundary is the authentication. This scheme only makes sense there, and `createAuth` refuses it on any other transport.
 */
import { userInfo } from "node:os";
import type { AuthFactory, Renewer, Revoker, Verifier } from "../../types.ts";
import { SCOPE } from "../../types.ts";

export type ProcessConfig = Record<string, never>;

export const processFactory: AuthFactory<ProcessConfig> = {
    scheme: "process",

    createVerifier(): Verifier {
        return {
            // whoever started the process is the caller, there is nothing to check
            verify: async () => ({
                ok: true,
                principal: {
                    scheme: "process",
                    role: "consumer",
                    subject: userInfo().username,
                    scopes: [SCOPE.read, SCOPE.call, SCOPE.upload],
                    expiresAt: Number.POSITIVE_INFINITY,
                },
            }),
        };
    },

    createRenewer(): Renewer | null {
        return null;
    },

    // access ends when the process does
    createRevoker(): Revoker {
        return { revoke: async () => {} };
    },
};
