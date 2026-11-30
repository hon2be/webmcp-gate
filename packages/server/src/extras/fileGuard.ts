/**
 * Path checks for `attach_file`, apart from the tool so they can be tested on their own.
 */
import { realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

/**
 * Is `path` inside `root` (never `root` itself)? Compares path segments, not string prefixes,
 * so `/a/b` does not make `/a/bc` look inside.
 */
export function isInside(root: string, path: string): boolean {
    const rel = relative(root, path);
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The file that was opened must still be the file `real` names, and `real` must still be inside `dir`.
 *
 * `O_NOFOLLOW` only covers the last name. A folder in the middle of the path can be swapped for a link between the
 * check and the `open`, and `open` would follow it out of the folder. So after opening, the path is resolved again
 * and the open file is compared with what the path names now (same device and inode). A swap that is still in place
 * fails the resolved-path comparison. A swap that was put back after the open leaves the open file being the outside
 * one while the path names the inside one, so the inodes differ. Call it before and after reading.
 * What this cannot see is one file with two names: a hard link inside the folder to a file outside it has the same
 * inode under both names, so `attach_file` refuses files that have more than one link.
 *
 * @param handle - the file as opened
 * @param real - the resolved path that passed the folder check
 * @param dir - the allowed folder, already resolved
 * @throws if the path now leads somewhere else
 */
export async function assertStillTheFile(handle: FileHandle, real: string, dir: string): Promise<void> {
    const [opened, again] = await Promise.all([handle.stat(), realpath(real).catch(() => null)]);
    const named = again ? await stat(again).catch(() => null) : null;
    const same = !!named && named.dev === opened.dev && named.ino === opened.ino;
    if (again !== real || !isInside(dir, again) || !same) throw new Error("The file changed while it was being read.");
}
