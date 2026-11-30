// The open file must still be what the checked path names. Runs the TypeScript source directly, so it needs Node's type stripping.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, open, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "./_helpers.mjs";

const canRun = !!process.features.typescript;
const guard = canRun ? await import("../packages/server/src/extras/fileGuard.ts") : null;

describe("fileGuard", { skip: !canRun && "needs Node 22.18+ to read the TypeScript source" }, () => {
    let base;
    let dir;
    let outside;
    before(async () => {
        // macOS keeps temp folders behind a link, the allowed folder is always the resolved one
        base = await realpath(await tempDir("webmcp-gate-guard-"));
        dir = join(base, "uploads");
        outside = join(base, "outside");
        await mkdir(join(dir, "sub"), { recursive: true });
        await mkdir(outside);
        await writeFile(join(dir, "sub", "a.txt"), "inside");
        await writeFile(join(outside, "a.txt"), "secret");
    });
    after(() => rm(base, { recursive: true, force: true }));

    it("isInside compares path parts, not text prefixes, and never counts the folder itself", () => {
        assert.equal(guard.isInside("/a/b", "/a/b/c.txt"), true);
        assert.equal(guard.isInside("/a/b", "/a/bc/c.txt"), false);
        assert.equal(guard.isInside("/a/b", "/a/b"), false);
        assert.equal(guard.isInside("/a/b", "/a/b/../x"), false);
    });

    it("accepts a file that is still where it was checked", async () => {
        const real = join(dir, "sub", "a.txt");
        const handle = await open(real, "r");
        try {
            await guard.assertStillTheFile(handle, real, dir);
        } finally {
            await handle.close();
        }
    });

    it("refuses when a folder on the way was swapped for a link that points out", async () => {
        const real = join(dir, "sub", "a.txt");
        const handle = await open(real, "r");
        try {
            await rename(join(dir, "sub"), join(dir, "sub-moved"));
            await symlink(outside, join(dir, "sub"));
            await assert.rejects(guard.assertStillTheFile(handle, real, dir), /changed while it was being read/);
        } finally {
            await handle.close();
            await unlink(join(dir, "sub"));
            await rename(join(dir, "sub-moved"), join(dir, "sub"));
        }
    });

    it("refuses when a folder was swapped for a link only while the file was being opened, then put back", async () => {
        const real = join(dir, "sub", "a.txt");
        // swap in the link, open (this opens the OUTSIDE file), put the folder back before the check runs
        await rename(join(dir, "sub"), join(dir, "sub-moved"));
        await symlink(outside, join(dir, "sub"));
        const handle = await open(real, "r");
        await unlink(join(dir, "sub"));
        await rename(join(dir, "sub-moved"), join(dir, "sub"));
        try {
            // the path looks normal again, but the open file is not the one the path names now
            assert.equal(await realpath(real), real);
            await assert.rejects(guard.assertStillTheFile(handle, real, dir), /changed while it was being read/);
        } finally {
            await handle.close();
        }
    });

    it("refuses when the file was replaced by another one with the same name", async () => {
        const real = join(dir, "sub", "a.txt");
        const handle = await open(real, "r");
        try {
            await unlink(real);
            await writeFile(real, "something else");
            await assert.rejects(guard.assertStillTheFile(handle, real, dir), /changed while it was being read/);
        } finally {
            await handle.close();
        }
    });

    it("refuses when the checked path is gone", async () => {
        const real = join(dir, "sub", "gone.txt");
        await writeFile(real, "x");
        const handle = await open(real, "r");
        try {
            await unlink(real);
            await assert.rejects(guard.assertStillTheFile(handle, real, dir), /changed while it was being read/);
        } finally {
            await handle.close();
        }
    });
});
