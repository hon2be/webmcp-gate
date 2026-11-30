/**
 * Which config files the user approved. A config file is code, and an agent session starts the relay
 * on its own, so a config in a freshly cloned repo must not run until a person says so (like `direnv allow`).
 * An entry is the file's absolute path plus the sha256 of its content, so an edit needs a new approval.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

type Env = NodeJS.ProcessEnv;

/** `~/.webmcp-gate`, or `WEBMCP_GATE_HOME`. Holds the trust store and the verified config copies. */
export const stateHome = (env: Env = process.env): string => env.WEBMCP_GATE_HOME ?? join(homedir(), ".webmcp-gate");

/** `<state home>/trusted.json`. */
export const trustStorePath = (env: Env = process.env): string => join(stateHome(env), "trusted.json");

export const hashBytes = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export async function hashFile(path: string): Promise<string> {
    return hashBytes(await readFile(path));
}

async function readStore(env: Env): Promise<Record<string, string>> {
    try {
        const data: unknown = JSON.parse(await readFile(trustStorePath(env), "utf8"));
        return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, string>) : {};
    } catch {
        return {};
    }
}

/** A config file whose content is what the user approved. */
export interface Approved {
    real: string;
    /** The bytes that were hashed. Run these, never read the file again, or an edit in between would slip through. */
    bytes: Buffer;
    hash: string;
}

/** Reads the file ONCE and returns those bytes only if their hash is the approved one. */
export async function readApproved(path: string, env: Env = process.env): Promise<Approved | null> {
    // the real path is the key, or a symlink (macOS /var -> /private/var) makes one file look like two
    const real = await realpath(path).catch(() => null);
    if (!real) return null;
    const bytes = await readFile(real).catch(() => null);
    if (!bytes) return null;
    const hash = hashBytes(bytes);
    const approved = (await readStore(env))[real];
    return typeof approved === "string" && approved === hash ? { real, bytes, hash } : null;
}

/** Is this exact content of this path approved? */
export async function isTrusted(path: string, env: Env = process.env): Promise<boolean> {
    return (await readApproved(path, env)) !== null;
}

/** Approves the file as it is now. Returns the hash. */
export async function trust(path: string, env: Env = process.env): Promise<string> {
    const real = await realpath(path);
    const hash = await hashFile(real);
    const file = trustStorePath(env);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    // temp file + rename so a half-written store never gets read
    const next = `${file}.${process.pid}.tmp`;
    await writeFile(next, JSON.stringify({ ...(await readStore(env)), [real]: hash }, null, 4), { mode: 0o600 });
    await rename(next, file);
    return hash;
}
