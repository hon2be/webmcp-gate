/**
 * Puts text on the user's clipboard. Some agents won't print the connection string in chat because it looks like a
 * credential, so the relay can hand it to the person without the model ever repeating it.
 */
import { spawn } from "node:child_process";

const TIMEOUT_MS = 5_000;

/** Clipboard writers of each OS, tried in order. All read the text from stdin. */
const COMMANDS: Partial<Record<NodeJS.Platform, [string, string[]][]>> = {
    darwin: [["pbcopy", []]],
    win32: [["clip", []]],
};
const UNIX: [string, string[]][] = [["wl-copy", []], ["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];

function write(command: string, args: string[], text: string): Promise<boolean> {
    return new Promise((resolve) => {
        // output is ignored: xclip stays alive to serve the clipboard and would hold a pipe open
        const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] });
        const timer = setTimeout(() => {
            child.kill();
            resolve(false);
        }, TIMEOUT_MS);
        const done = (ok: boolean) => {
            clearTimeout(timer);
            resolve(ok);
        };
        child.on("error", () => done(false));
        child.on("exit", (code) => done(code === 0));
        child.stdin.on("error", () => done(false));
        child.stdin.end(text);
    });
}

/** @returns `false` when no clipboard command worked */
export async function copyToClipboard(text: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
    for (const [command, args] of COMMANDS[platform] ?? UNIX) {
        if (await write(command, args, text)) return true;
    }
    return false;
}
