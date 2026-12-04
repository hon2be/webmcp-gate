/**
 * Optional `attach_file` tool: the agent picks a file and the page's file input receives it.
 *
 * It is a **directory allowlist**: the tool exists only when `dir` is set, and every file has to stay inside that
 * folder after symlinks are resolved. Without a folder rule a tricked agent could leak any file the user can read.
 * Type, name, content, count and size checks run on top as a second layer. The name and content checks match
 * patterns and can miss, so the last check is the page's own approval dialog, which should show the full path (`source`).
 */
import { constants } from "node:fs";
import { mkdir, open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ResolvedConfig } from "../config/types.ts";
import { findTool, pinTab, respond } from "../server/helpers.ts";
import type { TabLink } from "../server/tabLink.ts";
import { assertStillTheFile, isInside } from "./fileGuard.ts";

export interface AttachFileOptions {
    /**
     * The one folder the agent may attach files from. **Required**: without it the tool is off.
     * Relative paths are resolved against the config file's folder. Point it at a dedicated folder,
     * never your home folder or a browser's download folder.
     */
    dir?: string;
    /** Allowed extensions, e.g. `[".png", ".pdf"]`. Default is every known type. */
    allowedTypes?: string[];
    /** Size cap of one `attach_file` call, all files together. Default 50. */
    maxMb?: number;
}

/** Known upload types. */
export const TYPES: Readonly<Record<string, string>> = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
    ".bmp": "image/bmp", ".svg": "image/svg+xml",
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".m4v": "video/x-m4v",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".aac": "audio/aac",
    ".pdf": "application/pdf",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xls": "application/vnd.ms-excel",
    ".csv": "text/csv", ".json": "application/json", ".txt": "text/plain", ".srt": "application/x-subrip", ".vtt": "text/vtt",
    ".zip": "application/zip",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** A file as sent to the tab. */
export interface EncodedFile {
    name: string;
    type: string;
    base64: string;
    /** Real location, for the approval dialog. */
    source: string;
}

/** What `resolveAttachFile` settled on. */
export interface AttachSetup {
    /** Real path of the allowed folder. */
    dir: string;
    /** Extension → MIME type that may be uploaded. */
    types: Readonly<Record<string, string>>;
    maxBytes: number;
}

export type AttachResolution = { ok: true; setup: AttachSetup } | { ok: false; warning: string };

/** The most an approval dialog can list in full. */
const MAX_FILES = 20;

/** Is `part` or anything below `root`-relative `rel` a hidden file or folder (`.ssh`, `.env` …)? */
const isHidden = (rel: string): boolean => rel.split(sep).some((part) => part.startsWith("."));

/** Names and folders that tend to hold secrets. */
const SECRET_PATH = /(session|token|credential|secret|cookie|passw(or)?d|storage_?state|private[_-]?key|access[_-]?key|service[_-]?account|keystore)|[\\/]auth[\\/]/i;

/** Text files get their content checked too. */
const TEXT_TYPES: ReadonlySet<string> = new Set([".json", ".txt", ".csv"]);
const SECRET_CONTENT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.|-----BEGIN [A-Z ]*PRIVATE KEY|"(cookies|private_key|client_secret)"\s*:|(access|refresh|id|auth)[_ -]?token|secret[_ -]?(access[_ -]?)?key|"pass(word|wd)"\s*:|AKIA[0-9A-Z]{16}/i;

/**
 * Settles what `attach_file` may touch. Anything unsafe turns the tool **off** with a warning, never on with a guess.
 *
 * @param options - the config's `extras.attachFile`
 * @param source - the config file, `dir` is resolved against its folder
 * @param create - make a missing `dir` when it would sit below the home folder, so installing needs no extra step
 */
export async function resolveAttachFile(options: AttachFileOptions, source: string | null, create = false): Promise<AttachResolution> {
    const off = (reason: string): AttachResolution => ({ ok: false, warning: `attachFile is off: ${reason}` });
    if (!options.dir) return off("set extras.attachFile.dir to the one folder the agent may attach files from.");

    const wanted = resolve(source ? dirname(source) : process.cwd(), options.dir);
    const home = await realpath(homedir()).catch(() => homedir());
    // only a folder below home is made, and only because the approved config names it
    if (create && wanted !== home && wanted !== homedir() && (isInside(homedir(), wanted) || isInside(home, wanted))) {
        // a failure shows up as "does not exist" or "not a folder" below
        await mkdir(wanted, { recursive: true, mode: 0o700 }).catch(() => {});
    }
    const dir = await realpath(wanted).catch(() => null);
    if (!dir) return off(`the folder ${wanted} does not exist.`);
    if (!(await stat(dir)).isDirectory()) return off(`${wanted} is not a folder.`);

    // home itself, or anything that contains it (/Users, /), is too broad to be an allowlist
    if (dir === home || isInside(dir, home)) return off(`${dir} is your home folder or contains it, which is too broad. Use a dedicated folder.`);

    const extensions = (options.allowedTypes ?? Object.keys(TYPES)).map((item) => item.toLowerCase());
    const unknown = extensions.filter((extension) => !TYPES[extension]);
    if (unknown.length) return off(`allowedTypes has unknown types: ${unknown.join(" ")} (known: ${Object.keys(TYPES).join(" ")}).`);

    return {
        ok: true,
        setup: {
            dir,
            types: Object.fromEntries(extensions.map((extension) => [extension, TYPES[extension]])),
            maxBytes: (options.maxMb ?? 50) * 1024 * 1024,
        },
    };
}

/**
 * @param paths - absolute, or relative to the allowed folder
 * @param setup - from `resolveAttachFile`
 * @throws on a path, type or size that is not allowed
 */
export async function readUploads(paths: unknown, setup: AttachSetup): Promise<EncodedFile[]> {
    if (!Array.isArray(paths) || !paths.length || paths.length > MAX_FILES) throw new Error(`paths must be an array of 1 to ${MAX_FILES} items.`);
    const files: EncodedFile[] = [];
    let total = 0;
    for (const path of paths) {
        if (typeof path !== "string" || !path) throw new Error(`Not a path: ${String(path)}`);
        const candidate = resolve(setup.dir, path);
        // the real location decides, so a link inside the folder can't point out of it
        const real = await realpath(candidate).catch(() => {
            throw new Error(`No such file: ${path}`);
        });
        if (!isInside(setup.dir, real)) throw new Error(`Outside the allowed folder: ${path}`);
        // hidden-file and name rules look at the part below the folder only, the folder's own location is the user's choice
        const rel = relative(setup.dir, real);
        if (isHidden(rel)) throw new Error(`Hidden files and folders are not attached: ${path}`);
        const extension = extname(real).toLowerCase();
        const type = setup.types[extension];
        if (!type || extname(candidate).toLowerCase() !== extension) throw new Error(`File type not allowed: ${path} (allowed: ${Object.keys(setup.types).join(" ")})`);
        if (SECRET_PATH.test(`${sep}${rel}`) || SECRET_PATH.test(basename(candidate))) throw new Error(`The name looks like it could hold login data or keys, not attached: ${path}`);
        // don't hang on a pipe, and don't follow something that turned into a link after the checks
        const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const info = await handle.stat();
            if (!info.isFile()) throw new Error(`Not a file: ${path}`);
            // a hard link inside the folder to a file outside it has the same inode under both names, so no path or inode check can tell
            if (info.nlink > 1) throw new Error(`The file has more than one hard link, not attached: ${path}`);
            const tooBig = () => new Error(`Too large. ${Math.floor(setup.maxBytes / 1024 / 1024)}MB per call at most.`);
            if (total + info.size > setup.maxBytes) throw tooBig();
            // a folder on the way may have been swapped for a link after the checks above: look again before and after reading
            await assertStillTheFile(handle, real, setup.dir).catch((error: Error) => {
                throw new Error(`${error.message} Not attached: ${path}`);
            });
            const content = await handle.readFile();
            await assertStillTheFile(handle, real, setup.dir).catch((error: Error) => {
                throw new Error(`${error.message} Not attached: ${path}`);
            });
            total += content.length;
            if (total > setup.maxBytes) throw tooBig();
            if (TEXT_TYPES.has(extension) && SECRET_CONTENT.test(content.toString("utf8"))) {
                throw new Error(`The content looks like it holds a token or key, not attached: ${path}`);
            }
            files.push({ name: basename(real), type, base64: content.toString("base64"), source: real });
        } finally {
            await handle.close();
        }
    }
    return files;
}

/** Registers `attach_file` for an allowed folder. */
export function registerAttachFile(server: McpServer, link: TabLink, setup: AttachSetup, config: Pick<ResolvedConfig, "maxResultChars">): void {
    server.registerTool(
        "attach_file",
        {
            description: `Attaches files to a file input of the page. name is a tab tool found with search whose input has a \`files\` field. paths are relative to the allowed folder ${setup.dir} (absolute paths inside it work too, nothing outside it does). The page asks the user to approve.`,
            inputSchema: {
                name: z.string(),
                paths: z.array(z.string()).min(1).max(MAX_FILES),
                index: z.number().int().min(0).optional().describe("Which one, when the page has several file inputs"),
                tab: z.string().optional().describe("Which connected tab: its id or label from status. Required when several are connected"),
            },
            annotations: { readOnlyHint: false, destructiveHint: true },
        },
        ({ name, paths, index, tab: given }, extra) => respond(config.maxResultChars, async () => {
            // the files are read between looking at the tool and calling it, so the tab is settled first
            const tab = pinTab(link, given);
            const tool = findTool(link, name, tab);
            const properties = tool.inputSchema?.properties as Record<string, unknown> | undefined;
            if (!properties?.files) throw new Error(`${tool.name} is not a file input.`);
            const files = await readUploads(paths, setup);
            return link.call(tool.name, { files, ...(index === undefined ? {} : { index }) }, extra.signal, tab, { ordered: true });
        }),
    );
}
