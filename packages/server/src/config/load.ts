/**
 * Finds, checks and loads `webmcp-gate.config.*`, then merges env vars over it.
 * A problem with the config never stops the relay. It starts on defaults and `status` says why.
 */
import { access, realpath } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { HOOK_STAGES } from "@webmcp-gate/hooks";
import { TAB_NAME } from "@webmcp-gate/protocol";
import { DEFAULTS } from "./defaults.ts";
import { parseOrigin } from "./origins.ts";
import type { Config, ResolvedConfig } from "./types.ts";
import { cacheDir, prepareVerifiedCopy } from "./verified.ts";

export const CONFIG_NAMES = ["webmcp-gate.config.ts", "webmcp-gate.config.mts", "webmcp-gate.config.js", "webmcp-gate.config.mjs"] as const;

type Env = NodeJS.ProcessEnv;

const exists = (path: string) => access(path).then(() => true, () => false);

/** `WEBMCP_GATE_CONFIG`, or the nearest config file from `from` upwards. */
export async function findConfig(from: string = process.cwd(), env: Env = process.env): Promise<string | null> {
    if (env.WEBMCP_GATE_CONFIG) return resolve(from, env.WEBMCP_GATE_CONFIG);
    for (let dir = resolve(from); ; dir = dirname(dir)) {
        for (const name of CONFIG_NAMES) {
            if (await exists(join(dir, name))) return join(dir, name);
        }
        if (dirname(dir) === dir) return null;
    }
}

const origin = z.string().transform((value, ctx) => {
    const parsed = parseOrigin(value);
    if (parsed === null) {
        ctx.addIssue({ code: "custom", message: `not an origin: ${value} (use http(s)://host[:port], no wildcards, paths or credentials)` });
        return z.NEVER;
    }
    return parsed;
});
const positive = z.number().int().positive();

const hookStage = z.enum(HOOK_STAGES);
const hookMatch = z.object({
    tool: z.union([z.string(), z.array(z.string())]).optional(),
    // only what the relay really sets: a rule on anything else could never fire, so it is an error, not a rule that silently does nothing
    effect: z.array(z.enum(["read", "write"], { message: "the relay knows only read and write (write is every tool not marked read-only)" })).optional(),
    kind: z.array(z.enum(["tab", "relay"], { message: "the relay sets kind tab or relay only (the tab's own kind is `tab.kind` for `when`)" })).optional(),
    brand: z.undefined({ message: "the relay has no brand, so a rule on brand could never match" }).optional(),
}).strict();
const hookRule = z.object({
    name: z.string().min(1).max(60),
    stage: z.union([hookStage, z.array(hookStage).min(1)]),
    match: hookMatch.optional(),
    action: z.enum(["refuse", "audit", "hide"]),
    reason: z.string().max(300).optional(),
    priority: z.number().optional(),
    enabled: z.boolean().optional(),
}).strict();

// strict() so a typo in a key is an error instead of a silently ignored setting
const schema = z.object({
    name: z.string().regex(/^[A-Za-z0-9_-]{1,30}$/, "1-30 letters, digits, - or _").optional(),
    origins: z.array(origin).min(1).optional(),
    instructions: z.string().optional(),
    port: z.number().int().min(1024).max(65_535).optional(),
    portRange: positive.max(100).optional(),
    kinds: z.array(z.string().regex(TAB_NAME, "lowercase letters, digits and -, starting with a letter, 32 at most")).min(1).max(20).refine((list) => new Set(list).size === list.length, "no duplicates").optional(),
    requireTabApproval: z.boolean().optional(),
    ordering: z.enum(["tab", "origin", "relay"]).optional(),
    callTimeoutMs: positive.optional(),
    maxResultChars: positive.optional(),
    extras: z.object({
        attachFile: z.object({ dir: z.string().min(1).optional(), allowedTypes: z.array(z.string()).optional(), maxMb: z.number().positive().optional() }).strict().optional(),
        a2ui: z.union([z.boolean(), z.object({}).strict()]).optional(),
    }).strict().optional(),
    tools: z.custom<NonNullable<Config["tools"]>>((value) => typeof value === "function", "must be a function").optional(),
    hooks: z.object({ rules: z.array(hookRule).max(200).optional(), disable: z.array(z.string()).max(200).optional() }).strict().optional(),
    registerHooks: z.custom<NonNullable<Config["registerHooks"]>>((value) => typeof value === "function", "must be a function").optional(),
}).strict();

const describe = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");

const number = (value: string | undefined): number | undefined => {
    const parsed = Number(value);
    return value !== undefined && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
};

/**
 * Env vars win over the file: `WEBMCP_GATE_ORIGINS` `_PORT` `_PORT_RANGE` `_TIMEOUT_MS`.
 * Origins go through the same parser as the file. An invalid entry is dropped with a notice, never let through,
 * and if nothing valid is left the file's (or default) origins stay.
 */
function withEnv(config: ResolvedConfig, env: Env): ResolvedConfig {
    const given = env.WEBMCP_GATE_ORIGINS?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
    const parsed = given.map(parseOrigin);
    const valid = [...new Set(parsed.filter((item): item is string => item !== null))];
    const dropped = given.filter((_, index) => parsed[index] === null);
    const warning = dropped.length ? `WEBMCP_GATE_ORIGINS has invalid entries that were ignored: ${dropped.join(", ")} (use http(s)://host[:port], no wildcards).` : null;
    const certPath = env.WEBMCP_GATE_TLS_CERT;
    const keyPath = env.WEBMCP_GATE_TLS_KEY;
    if ((certPath !== undefined || keyPath !== undefined) && (!certPath || !keyPath)) {
        throw new Error("Set both WEBMCP_GATE_TLS_CERT and WEBMCP_GATE_TLS_KEY.");
    }
    return {
        ...config,
        pinnedTransport: env.WEBMCP_GATE_PINNED_TRANSPORT || undefined,
        tls: certPath && keyPath ? { certPath, keyPath } : undefined,
        origins: valid.length ? valid : config.origins,
        notice: [config.notice, warning].filter(Boolean).join(" ") || null,
        requireTabApproval: Boolean(env.WEBMCP_GATE_PINNED_TRANSPORT || certPath) || config.requireTabApproval || env.WEBMCP_GATE_REQUIRE_TAB_APPROVAL === "1",
        port: number(env.WEBMCP_GATE_PORT) ?? config.port,
        portRange: number(env.WEBMCP_GATE_PORT_RANGE) ?? config.portRange,
        callTimeoutMs: number(env.WEBMCP_GATE_TIMEOUT_MS) ?? config.callTimeoutMs,
    };
}

/** Defaults with the config's `notice` set, for when the file can't be used. */
const fallback = (env: Env, source: string | null, notice: string): ResolvedConfig => withEnv({ ...DEFAULTS, source, notice }, env);

export interface LoadOptions {
    cwd?: string;
    env?: Env;
}

/** Loads the config. Never throws for a config problem. */
export async function loadConfig({ cwd = process.cwd(), env = process.env }: LoadOptions = {}): Promise<ResolvedConfig> {
    const path = await findConfig(cwd, env);
    if (!path) return withEnv({ ...DEFAULTS }, env);
    if (!(await exists(path))) return fallback(env, null, `Config file not found: ${path}`);
    // one step reads the file once, checks the approval on those bytes, and makes the copy that gets imported
    const prepared = await prepareVerifiedCopy(path, env);
    if (prepared.kind === "untrusted") {
        return fallback(env, null, `Config file ${path} is not trusted, so it was ignored. Read it, then run \`webmcp-gate trust\` in a terminal (people only, agents cannot approve it).`);
    }
    if (/\.m?ts$/.test(path) && !process.features.typescript) {
        return fallback(env, null, `Node ${process.version} cannot load a .ts config. Use Node 22.18+ or rename it to webmcp-gate.config.mjs.`);
    }
    if (prepared.kind === "unsupported") return fallback(env, null, `Config file ${path} must be .ts, .mts, .js or .mjs.`);
    if (prepared.kind === "foreign-import") return fallback(env, null, singleFileNotice(path, prepared.specifier));
    try {
        // the copy, never the original path: the original may have changed since it was approved
        const imported = (await import(pathToFileURL(prepared.copy).href)) as { default?: unknown };
        const parsed = schema.safeParse(imported.default);
        if (!parsed.success) return fallback(env, null, `Config file ${path} is invalid (${describe(parsed.error)}). Using defaults.`);
        const given = parsed.data;
        return withEnv({
            ...DEFAULTS,
            ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)),
            extras: given.extras ?? {},
            source: path,
            notice: null,
        }, env);
    } catch (error) {
        // an import the scan could not see still can't resolve from the cache folder, so it ends up here
        const missing = await missingSpecifier(error, env);
        if (missing) return fallback(env, null, singleFileNotice(path, missing));
        return fallback(env, null, `Config file ${path} failed to load: ${error instanceof Error ? error.message : String(error)}`);
    }
}

const singleFileNotice = (path: string, specifier: string): string =>
    `Config file ${path} must be a single file (it imports "${specifier}"). Put the code in the config or in a tools() handler. z is passed to tools() as its third argument.`;

/** The module a failed import could not find, written the way the config wrote it. `null` for any other error. */
async function missingSpecifier(error: unknown, env: Env): Promise<string | null> {
    if ((error as { code?: unknown })?.code !== "ERR_MODULE_NOT_FOUND") return null;
    const named = /Cannot find (?:module|package) '([^']+)'/.exec(error instanceof Error ? error.message : "")?.[1];
    if (!named) return "(unknown)";
    // a relative import resolves to a path inside the cache folder, show it as it was written.
    // Node reports real paths, so the folder is tried both as configured and with links resolved (macOS /var -> /private/var)
    const configured = cacheDir(env);
    for (const folder of [configured, await realpath(configured).catch(() => configured)]) {
        const dir = `${folder}${sep}`;
        if (named.startsWith(dir)) return `./${named.slice(dir.length)}`;
    }
    return named;
}
