/**
 * Loads a config from the exact bytes the user approved.
 * The file is read once, hashed, checked against the approval, and then written to a content-addressed copy that is
 * imported instead of the original. Two things follow: an edit between the check and the import can't change what runs,
 * and because the copy lives in the cache folder, `./helper` and package imports can't find the neighbours of the
 * original, so unreviewed files are not pulled in. The approved file itself is still code with the user's permissions.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { findForeignImport } from "./configImports.ts";
import { hashBytes, readApproved, stateHome } from "./trust.ts";

type Env = NodeJS.ProcessEnv;

/** The copy keeps a module kind that Node always reads as ESM, whatever the nearest package.json says. */
const COPY_EXTENSION: Readonly<Record<string, string>> = { ".ts": ".mts", ".mts": ".mts", ".js": ".mjs", ".mjs": ".mjs" };

/** `<state home>/cache`, where the verified copies live. */
export const cacheDir = (env: Env = process.env): string => join(stateHome(env), "cache");

export type Prepared =
    | { kind: "ok"; copy: string; hash: string; real: string }
    | { kind: "untrusted" }
    | { kind: "unsupported"; real: string }
    | { kind: "foreign-import"; real: string; specifier: string };

/** Writes `<hash>.<ext>` (0600) in the cache folder (0700) unless a copy with the right content is already there. */
async function writeCopy(bytes: Buffer, hash: string, extension: string, env: Env): Promise<string> {
    const dir = cacheDir(env);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // an existing folder keeps whatever mode it had
    await chmod(dir, 0o700);
    const copy = join(dir, `${hash}${extension}`);
    // the name says what the content is, so check that the file there really is that
    const existing = await readFile(copy).catch(() => null);
    if (existing && hashBytes(existing) === hash) return copy;
    // temp file + rename so a half-written copy is never imported
    const temp = `${copy}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
        await rename(temp, copy);
    } catch (error) {
        await rm(temp, { force: true });
        throw error;
    }
    return copy;
}

/**
 * Checks the approval, the module kind and the imports of a config file, then makes the copy to import.
 * Nothing in the file runs here.
 */
export async function prepareVerifiedCopy(path: string, env: Env = process.env): Promise<Prepared> {
    const approved = await readApproved(path, env);
    if (!approved) return { kind: "untrusted" };
    const extension = COPY_EXTENSION[extname(approved.real).toLowerCase()];
    if (!extension) return { kind: "unsupported", real: approved.real };
    const specifier = findForeignImport(approved.bytes.toString("utf8"));
    if (specifier !== null) return { kind: "foreign-import", real: approved.real, specifier };
    return { kind: "ok", copy: await writeCopy(approved.bytes, approved.hash, extension, env), hash: approved.hash, real: approved.real };
}
