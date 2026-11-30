export { createAuth, authSchemes } from "./factory.ts";
export { PROVIDE_SCOPE, SCOPE } from "./types.ts";
export type {
    AuthFactory, AuthFailure, AuthResult, AuthSuite, Credential, Principal, Renewer, Revoker, TransportKind, Verifier,
} from "./types.ts";
export type { ProofConfig, ProofVerifier } from "./schemes/proof/index.ts";
export type { ProcessConfig } from "./schemes/process/index.ts";
