// Config loading: trust, validation, env override. Each case starts a real relay in its own folder.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cli, makeProject, startAgent, tempDir, trustProject } from "./_helpers.mjs";

const BASE = 42400 + Math.floor(Math.random() * 90);
let next = 0;
const port = () => BASE + next++ * 10;

/** Starts a relay that takes everything from the config file (no env origin or port), reads status, closes. */
async function statusOf(project, options = {}) {
    const agent = await startAgent({ project, origin: null, port: null, ...options });
    const status = (await agent.use("status")).data;
    const instructions = agent.client.getInstructions();
    await agent.client.close();
    return { status, instructions };
}

const config = (extra = "") => `export default { name: "cfg", origins: ["http://localhost:4000"], port: ${port()}, ${extra} };\n`;

describe("config", () => {
    it("ignores an untrusted config and says why, to the agent and in status", async () => {
        const project = await makeProject(config());
        const { status, instructions } = await statusOf(project);
        assert.match(status.notice, /not trusted/);
        assert.equal(status.config, null);
        assert.deepEqual(status.origins, ["http://localhost:3000", "http://localhost:5173"]);
        assert.match(instructions, /Setup problem: .*not trusted/);
    });

    it("loads the config once it is trusted", async () => {
        const project = await makeProject(config());
        trustProject(project);
        const { status, instructions } = await statusOf(project);
        assert.equal(status.notice, null);
        assert.ok(status.config.endsWith("webmcp-gate.config.mjs"));
        assert.deepEqual(status.origins, ["http://localhost:4000"]);
        assert.doesNotMatch(instructions, /Setup problem/);
    });

    it("editing the file takes the trust away", async () => {
        const project = await makeProject(config());
        trustProject(project);
        await appendFile(project.path, "// edited later\n");
        const { status } = await statusOf(project);
        assert.match(status.notice, /not trusted/);
        assert.equal(status.config, null);
    });

    it("trust is per path: a copy of a trusted file is not trusted", async () => {
        const project = await makeProject(config());
        trustProject(project);
        const copy = await tempDir();
        await writeFile(join(copy, "webmcp-gate.config.mjs"), config());
        const { status } = await statusOf({ dir: copy, home: project.home });
        assert.match(status.notice, /not trusted/);
    });

    it("trusting through a symlinked path counts for the real file (macOS /var is a link)", async () => {
        const project = await makeProject(config());
        const link = join(await tempDir(), "linked");
        await symlink(project.dir, link);
        const result = cli(["trust", join(link, "webmcp-gate.config.mjs")], { cwd: link, home: project.home });
        assert.equal(result.status, 0, result.stderr);
        const { status } = await statusOf(project);
        assert.equal(status.notice, null);
    });

    it("an unknown key is an error and falls back to defaults", async () => {
        const project = await makeProject("export default { origins: [\"http://localhost:4000\"], orign: 1 };\n");
        trustProject(project);
        const { status } = await statusOf(project);
        assert.match(status.notice, /invalid/);
        assert.match(status.notice, /orign/);
        assert.deepEqual(status.origins, ["http://localhost:3000", "http://localhost:5173"]);
    });

    it("an out-of-range value is an error", async () => {
        const project = await makeProject("export default { port: 80 };\n");
        trustProject(project);
        assert.match((await statusOf(project)).status.notice, /invalid.*port/);
    });

    it("a config that throws when loaded gives a notice, and the relay still starts", async () => {
        const project = await makeProject("throw new Error('boom at load');\n");
        trustProject(project);
        const { status } = await statusOf(project);
        assert.match(status.notice, /failed to load.*boom at load/);
        assert.equal(status.listening, true);
    });

    it("an env var wins over the file's port", async () => {
        const fromFile = port();
        const project = await makeProject(`export default { port: ${fromFile} };\n`);
        trustProject(project);
        const viaEnv = port();
        const { status } = await statusOf(project, { env: { WEBMCP_GATE_PORT: String(viaEnv) } });
        assert.equal(status.connection.split(".")[1], String(viaEnv));
        const { status: plain } = await statusOf(project);
        assert.equal(plain.connection.split(".")[1], String(fromFile));
    });

    it("finds the config in a parent folder", async () => {
        const project = await makeProject(config());
        trustProject(project);
        const sub = join(project.dir, "packages", "web");
        await mkdir(sub, { recursive: true });
        const { status } = await statusOf({ dir: sub, home: project.home });
        assert.deepEqual(status.origins, ["http://localhost:4000"]);
    });

    it("loads a .ts config with a type-only import and satisfies", { skip: !process.features.typescript }, async () => {
        const project = await makeProject(
            `import type { Config } from "@webmcp-gate/server";\nexport default { name: "ts-cfg", origins: ["http://localhost:4000"], port: ${port()} } satisfies Config;\n`,
            "webmcp-gate.config.ts",
        );
        trustProject(project);
        const { status } = await statusOf(project);
        assert.equal(status.notice, null);
        assert.deepEqual(status.origins, ["http://localhost:4000"]);
    });

    it("check exits non-zero for an untrusted config and zero once it is trusted", async () => {
        const project = await makeProject(config());
        const env = { WEBMCP_GATE_PORT: String(port()) };
        assert.equal(cli(["check"], { ...project, env }).status, 1);
        trustProject(project);
        const ok = cli(["check"], { ...project, env });
        assert.equal(ok.status, 0, ok.stdout + ok.stderr);
        assert.match(ok.stdout, /\[trusted\]/);
    });
});
