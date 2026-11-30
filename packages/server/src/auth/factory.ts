/**
 * The registry of auth schemes. There is deliberately no "none": authentication can't be turned off, only
 * swapped for another scheme that checks something.
 */
import type { AuthFactory, AuthSuite, TransportKind, Verifier } from "./types.ts";
import { processFactory, type ProcessConfig } from "./schemes/process/index.ts";
import { proofFactory, type ProofConfig, type ProofVerifier } from "./schemes/proof/index.ts";

const FACTORIES = new Map<string, AuthFactory<never, Verifier>>([
    [proofFactory.scheme, proofFactory as unknown as AuthFactory<never, Verifier>],
    [processFactory.scheme, processFactory as unknown as AuthFactory<never, Verifier>],
]);

/**
 * Where each scheme may be attached. `process` trusts whoever launched the process, so on a network transport it
 * would let anyone in, which is why an HTTP adapter has to be refused it at startup.
 */
const TRANSPORTS: Readonly<Record<string, readonly TransportKind[]>> = {
    proof: ["websocket"],
    process: ["stdio"],
};

/**
 * Builds the verifier, renewer and revoker of one scheme for one transport.
 *
 * @throws on an unknown scheme (including "none") or a scheme the transport may not use
 */
export function createAuth(scheme: "proof", transport: TransportKind, config?: ProofConfig): AuthSuite<ProofVerifier>;
export function createAuth(scheme: "process", transport: TransportKind, config?: ProcessConfig): AuthSuite;
export function createAuth(scheme: string, transport: TransportKind, config?: unknown): AuthSuite;
export function createAuth(scheme: string, transport: TransportKind, config: unknown = {}): AuthSuite {
    const factory = FACTORIES.get(scheme);
    if (!factory) throw new Error(`Unknown auth scheme "${scheme}". Available: ${[...FACTORIES.keys()].join(", ")}.`);
    if (!TRANSPORTS[scheme]?.includes(transport)) {
        throw new Error(`The "${scheme}" auth scheme can't be used on the ${transport} transport (allowed: ${TRANSPORTS[scheme]?.join(", ") ?? "none"}).`);
    }
    const settings = config as never;
    return {
        scheme: factory.scheme,
        verifier: factory.createVerifier(settings),
        renewer: factory.createRenewer(settings),
        revoker: factory.createRevoker(settings),
    };
}

/** The scheme names that exist. */
export const authSchemes = (): string[] => [...FACTORIES.keys()];
