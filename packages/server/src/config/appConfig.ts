/**
 * The config `install` writes: the template below filled with `--origin` and `--attach`, put in the home folder
 * (found from every folder under it, and from the plugin folder Codex runs the relay in) and trusted.
 * Typing the command is the approval, the same as `init`.
 */
import { readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isInside } from "../extras/fileGuard.ts";
import { CONFIG_NAMES } from "./load.ts";
import { parseOrigin } from "./origins.ts";
import { trust } from "./trust.ts";

const MARKER = "// Written by `webmcp-gate install`. Run it again to change it.";
const FILE_NAME = "webmcp-gate.config.mjs";

export interface AppOptions {
    origins: string[];
    attachDir?: string;
}

export interface AppConfig {
    path: string;
    source: string;
}

/**
 * Checks the options and renders the file. Writes nothing.
 *
 * @throws on an invalid origin, a too broad folder, or a config in the home folder that someone else wrote
 */
export async function planAppConfig({ origins, attachDir }: AppOptions, home: string = homedir()): Promise<AppConfig> {
    const parsed = origins.map((value) => {
        const origin = parseOrigin(value);
        if (origin === null) throw new Error(`Not an origin: ${value} (use http(s)://host[:port], no wildcards or paths).`);
        return origin;
    });
    // a leading ~ is expanded here too, not every shell does it
    const dir = attachDir === undefined ? null : resolve(attachDir.replace(/^~(?=$|[\\/])/, () => home));
    const realHome = await realpath(home).catch(() => home);
    if (dir !== null && [home, realHome].some((base) => dir === base || isInside(dir, base))) {
        throw new Error(`${dir} is your home folder or contains it. Use a dedicated folder.`);
    }
    for (const name of CONFIG_NAMES) {
        const content = await readFile(join(home, name), "utf8").catch(() => null);
        if (content !== null && !(name === FILE_NAME && content.startsWith(MARKER))) {
            throw new Error(`A config you made is already at ${join(home, name)}. Move it away, or edit it and run \`webmcp-gate trust\`.`);
        }
    }
    // JSON is valid JavaScript, so a value can't turn into code
    const body = {
        ...(parsed.length ? { origins: [...new Set(parsed)] } : {}),
        ...(dir === null ? {} : { extras: { attachFile: { dir } } }),
    };
    return { path: join(home, FILE_NAME), source: `${MARKER}\n/** @type {import("@webmcp-gate/server").Config} */\nexport default ${JSON.stringify(body, null, 4)};\n` };
}

/** Writes the planned file and approves it. */
export async function writeAppConfig({ path, source }: AppConfig): Promise<void> {
    await writeFile(path, source);
    await trust(path);
}
