// The webmcp-gate command: init, trust, check, install --dry-run, help
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cli, tempDir } from "./_helpers.mjs";

const PORT = String(42900 + Math.floor(Math.random() * 90));

async function folder() {
    return { cwd: await tempDir(), home: await tempDir("webmcp-gate-home-") };
}

describe("cli", () => {
    it("init creates a config and trusts it", async () => {
        const where = await folder();
        const result = cli(["init"], where);
        assert.equal(result.status, 0, result.stderr);
        const name = process.features.typescript ? "webmcp-gate.config.ts" : "webmcp-gate.config.mjs";
        assert.match(await readFile(join(where.cwd, name), "utf8"), /export default/);
        const check = cli(["check"], { ...where, env: { WEBMCP_GATE_PORT: PORT } });
        assert.equal(check.status, 0, check.stdout + check.stderr);
        assert.match(check.stdout, /\[trusted\]/);
    });

    it("init --mjs writes a .mjs with a JSDoc type, and refuses to overwrite", async () => {
        const where = await folder();
        assert.equal(cli(["init", "--mjs"], where).status, 0);
        const path = join(where.cwd, "webmcp-gate.config.mjs");
        assert.match(await readFile(path, "utf8"), /@type \{import\("@webmcp-gate\/server"\)\.Config\}/);
        await writeFile(path, "// mine\nexport default {};\n");
        assert.notEqual(cli(["init", "--mjs"], where).status, 0);
        assert.match(await readFile(path, "utf8"), /^\/\/ mine/);
    });

    it("trust fails for a missing file and when there is no config", async () => {
        const where = await folder();
        assert.notEqual(cli(["trust", join(where.cwd, "nope.mjs")], where).status, 0);
        assert.notEqual(cli(["trust"], where).status, 0);
    });

    it("trust approves an existing config and prints its hash", async () => {
        const where = await folder();
        await writeFile(join(where.cwd, "webmcp-gate.config.mjs"), "export default {};\n");
        const result = cli(["trust"], where);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /sha256 [0-9a-f]{64}/);
    });

    it("install all --dry-run prints the commands and runs none", async () => {
        const where = await folder();
        const result = cli(["install", "all", "--dry-run", "--source", "someone/webmcp-gate"], where);
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.stdout.trim().split("\n"), [
            "$ claude plugin marketplace add someone/webmcp-gate",
            "$ claude plugin marketplace update webmcp-gate",
            "$ claude plugin install webmcp-gate@webmcp-gate",
            "$ claude plugin update webmcp-gate@webmcp-gate",
            "$ codex plugin marketplace add someone/webmcp-gate",
            "$ codex plugin marketplace upgrade webmcp-gate",
            "$ codex plugin add webmcp-gate@webmcp-gate",
        ]);
    });

    it("install takes one target, and rejects an unknown one", async () => {
        const where = await folder();
        const claude = cli(["install", "claude", "--dry-run", "--source", "x/y"], where);
        assert.equal(claude.stdout.trim().split("\n").length, 4);
        assert.notEqual(cli(["install", "vim", "--dry-run"], where).status, 0);
        assert.notEqual(cli(["install"], where).status, 0);
    });

    it("help lists the commands, and an unknown command fails", async () => {
        const where = await folder();
        assert.match(cli(["help"], where).stdout, /install claude\|codex\|all/);
        assert.notEqual(cli(["frobnicate"], where).status, 0);
    });
});
