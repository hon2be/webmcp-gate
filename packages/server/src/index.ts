/**
 * What `import ... from "@webmcp-gate/server"` gives: config helpers, types and the auth building blocks.
 * A config file only needs `import type`, which is erased, so it works without the package installed.
 */
import type { Config } from "./config/types.ts";

export type { CliIdentityVerifier } from "./auth/identity/cli.ts";
export type { AccountProvider } from "./auth/identity/account.ts";
export type { CliIdentity, AccountIdentity, SessionIdentity } from "@webmcp-gate/protocol";
export { z } from "zod";
export { PROVIDE_SCOPE, SCOPE, authSchemes, createAuth } from "./auth/index.ts";
export type {
    AuthFactory, AuthFailure, AuthResult, AuthSuite, Credential, Principal, ProcessConfig, ProofConfig, ProofVerifier,
    Renewer, Revoker, TransportKind, Verifier,
} from "./auth/index.ts";
export type { BridgeApi, BridgeStatus, Config } from "./config/types.ts";
export type { AttachFileOptions } from "./extras/attachFile.ts";

/** Identity function, only there so editors type-check the config. */
export const defineConfig = (config: Config): Config => config;
