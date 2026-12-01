// `install --origin --attach` writes the home config from the template and trusts it. The agent CLIs are faked on PATH.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { access, chmod, readFile, stat, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { cli, startAgent, tempDir } from "./_helpers.mjs";

const PORT = 43130 + Math.floor(Math.random() * 40);
const APP = "https://app.example.com";
const skip = process.platform === "win32" && "the fake commands are shell scripts";

/** A fresh user: home folder, and fake `claude` / `codex` that log their arguments. */
async function user() {
    const home = await tempDir("webmcp-gate-user-");
    const bin = await tempDir("webmcp-gate-bin-");
    const log = join(bin, "calls.log");
    for (const name of ["claude", "codex"]) {
        const path = join(bin, name);
        await writeFile(path, `#!/bin/sh\necho "${name} $*" >> "${log}"\n`);
        await chmod(path, 0o755);
    }
    const env = { HOME: home, USERPROFILE: home, PATH: `${bin}${delimiter}${process.env.PATH}` };
    const run = (args) => cli(args, { cwd: home, home: join(home, ".webmcp-gate"), env });
    return { home, log, env, run, config: join(home, "webmcp-gate.config.mjs") };
}

describe("install with options", { skip }, () => {
    it("installs, writes the config with the options and trusts it, so the relay works from any folder", async () => {
        const me = await user();
        const result = me.run(["install", "codex", "--source", "x/y", "--origin", `${APP}/`, "--attach", "~/uploads"]);
        assert.equal(result.status, 0, result.stderr);
        assert.match(await readFile(me.log, "utf8"), /codex plugin add webmcp-gate@webmcp-gate/);
        const written = await readFile(me.config, "utf8");
        assert.ok(written.includes(APP) && written.includes(join(me.home, "uploads")));
        const agent = await startAgent({ project: { dir: me.home, home: join(me.home, ".webmcp-gate") }, port: PORT, origin: null, env: me.env });
        const status = (await agent.use("status")).data;
        assert.deepEqual(status.origins, [APP]);
        assert.equal(status.config?.endsWith("webmcp-gate.config.mjs"), true);
        assert.equal(status.notice, null);
        assert.ok((await agent.client.listTools()).tools.some((t) => t.name === "attach_file"));
        assert.ok((await stat(join(me.home, "uploads"))).isDirectory());
        await agent.client.close();
    });

    it("running it again replaces what it wrote", async () => {
        const me = await user();
        assert.equal(me.run(["install", "claude", "--source", "x/y", "--origin", APP]).status, 0);
        assert.equal(me.run(["install", "claude", "--source", "x/y", "--origin", "http://localhost:8080,http://localhost:9090"]).status, 0);
        const written = await readFile(me.config, "utf8");
        assert.ok(!written.includes(APP) && written.includes("http://localhost:9090"));
    });

    it("leaves a config someone else wrote alone, and installs nothing", async () => {
        const me = await user();
        await writeFile(me.config, "export default {};\n");
        const result = me.run(["install", "codex", "--source", "x/y", "--origin", APP]);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /already at/);
        assert.equal(await readFile(me.config, "utf8"), "export default {};\n");
        await assert.rejects(access(me.log));
    });

    it("a bad origin or the home folder changes nothing", async () => {
        const me = await user();
        for (const [args, message] of [[["--origin", "*"], /Not an origin/], [["--origin", `${APP}/path`], /Not an origin/], [["--attach", "~"], /dedicated folder/], [["--origin"], /needs a value/]]) {
            const result = me.run(["install", "codex", "--source", "x/y", ...args]);
            assert.equal(result.status, 1, args.join(" "));
            assert.match(result.stderr, message);
        }
        await assert.rejects(access(me.config));
        await assert.rejects(access(me.log));
    });

    it("a value can't turn into code", async () => {
        const me = await user();
        assert.equal(me.run(["install", "codex", "--source", "x/y", "--attach", '~/a"}; process.exit(7); //']).status, 0);
        const agent = await startAgent({ project: { dir: me.home, home: join(me.home, ".webmcp-gate") }, port: PORT + 1, env: me.env });
        assert.equal((await agent.use("status")).data.notice, null);
        await agent.client.close();
    });

    it("--dry-run shows the file and writes nothing", async () => {
        const me = await user();
        const result = me.run(["install", "codex", "--source", "x/y", "--origin", APP, "--dry-run"]);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /Would write/);
        await assert.rejects(access(me.config));
        await assert.rejects(access(me.log));
    });
});
