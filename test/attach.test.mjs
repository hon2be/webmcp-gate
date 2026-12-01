// attach_file is a directory allowlist: off unless `dir` is set, and nothing outside it gets through
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { link, mkdir, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { makeProject, openTab, startAgent, tabTool, tempDir, trustProject, until } from "./_helpers.mjs";

const BASE = 42750 + Math.floor(Math.random() * 70);
let next = 0;
const port = () => BASE + next++;

const fileInput = (got) => ({
    ...tabTool("ui.demo.file", async (input) => { got.push(input); return { ok: true }; }),
    inputSchema: { type: "object", properties: { files: {} } },
});

async function connectTab(agent, tools) {
    const tab = openTab((await agent.use("status")).data.connection);
    for (const tool of tools) await tab.host.registerTool(tool);
    await until(async () => (await agent.use("status")).data.tab?.toolCount === tools.length);
    return tab;
}

describe("attach_file allowlist", () => {
    let project;
    let agent;
    let tab;
    let uploads;
    const got = [];
    const attach = (paths, name = "ui.demo.file") => agent.use("attach_file", { name, paths });

    before(async () => {
        project = await makeProject('export default { extras: { attachFile: { dir: "./uploads" } } };\n');
        uploads = join(project.dir, "uploads");
        const outside = join(project.dir, "outside");
        const evil = join(project.dir, "uploads-evil");
        for (const dir of [uploads, outside, evil, join(uploads, ".ssh"), join(uploads, "sub"), join(uploads, "auth")]) await mkdir(dir, { recursive: true });
        await writeFile(join(uploads, "café.png"), "abc");
        await writeFile(join(uploads, "sub", "nested.png"), "nested");
        await writeFile(join(uploads, ".ssh", "id.txt"), "secret");
        await writeFile(join(uploads, "key.pem"), "secret");
        await writeFile(join(outside, "pic.png"), "outside");
        await writeFile(join(evil, "pic.png"), "evil");
        await writeFile(join(project.dir, "secret.png"), "parent");
        await symlink(join(uploads, "key.pem"), join(uploads, "key.txt"));
        await symlink(join(uploads, ".ssh", "id.txt"), join(uploads, "link.txt"));
        await symlink(join(outside, "pic.png"), join(uploads, "linkout.png"));
        await symlink(outside, join(uploads, "linkdir"));
        trustProject(project);
        agent = await startAgent({ project, port: port() });
        tab = await connectTab(agent, [fileInput(got), tabTool("api.demo.list", async () => ({ ok: true }), true)]);
    });
    after(() => tab?.controller.abort());

    it("attaches a file inside the folder, by relative or absolute path, and reports its real path", async () => {
        assert.equal((await attach(["café.png"])).isError, false);
        assert.equal((await attach([join(uploads, "sub", "nested.png")])).isError, false);
        assert.equal((await agent.use("attach_file", { name: "ui.demo.file", paths: ["sub/nested.png"], index: 1 })).isError, false);
        const real = await realpath(join(uploads, "café.png"));
        assert.deepEqual(got[0], { files: [{ name: "café.png", type: "image/png", base64: Buffer.from("abc").toString("base64"), source: real }] });
        assert.equal(got[2].index, 1);
        assert.equal(got.length, 3);
    });

    it("refuses everything that leads outside the folder", async () => {
        const before = got.length;
        const outsideFile = join(project.dir, "outside", "pic.png");
        for (const bad of [
            [outsideFile],                                  // absolute path outside
            ["../outside/pic.png"],                         // traversal
            ["../secret.png"],
            [join(uploads, "..", "secret.png")],            // traversal written absolute
            ["linkout.png"],                                // a link inside pointing out
            ["linkdir/pic.png"],                            // a folder link pointing out
            [join(project.dir, "uploads-evil", "pic.png")], // sibling that only shares the name prefix
            ["../uploads-evil/pic.png"],
            ["."],                                          // the folder itself
            [uploads],
        ]) {
            const result = await attach(bad);
            assert.equal(result.isError, true, String(bad));
            assert.match(String(result.data), /Outside the allowed folder|Not a file/, String(bad));
        }
        assert.equal(got.length, before, "a file outside the folder reached the page");
    });

    it("still refuses hidden files, bad types, missing files and bad input inside the folder", async () => {
        const before = got.length;
        for (const bad of [[".ssh/id.txt"], ["link.txt"], ["key.pem"], ["key.txt"], ["nope.png"], [], "x", Array(21).fill("café.png")]) {
            assert.equal((await attach(bad)).isError, true, String(bad));
        }
        assert.equal(got.length, before);
    });

    it("refuses files that look like they hold login data (second layer)", async () => {
        const secrets = {
            "session.json": "{}", "user-token.txt": "x", [join("auth", "user.json")]: "{}",
            // joined at run time so source scanners don't mistake these made-up values for real secrets
            "state.json": '{"cookies":[]}', "a.json": `{"app":"${["eyJhbGciOiJI", "eyJ1aWQiOiJhIn0", "sig"].join(".")}"}`, "keys.csv": "Access key ID,Secret access key", "b.txt": `-----BEGIN RSA ${"PRIVATE"} KEY-----`,
        };
        const before = got.length;
        for (const [name, content] of Object.entries(secrets)) {
            await writeFile(join(uploads, name), content);
            assert.equal((await attach([name])).isError, true, name);
        }
        assert.equal(got.length, before);
        await writeFile(join(uploads, "desc.json"), '[{"title":"picture","description":"text"}]');
        assert.equal((await attach(["desc.json"])).isError, false);
    });

    it("a tab tool without a files field is not a file input", async () => {
        assert.equal((await attach(["café.png"], "api.demo.list")).isError, true);
    });

    it("call strips a fake source path", async () => {
        await agent.use("call", { name: "ui.demo.file", input: { files: [{ name: "a.png", base64: "", source: "/safe/a.png" }] } });
        assert.deepEqual(got.at(-1), { files: [{ name: "a.png", base64: "" }] });
    });

    it("read strips a fake source path too", async () => {
        await tab.host.registerTool(tabTool("api.demo.peek", async (input) => { got.push(input); return { ok: true }; }, true));
        await until(async () => (await agent.use("search", { query: "peek" })).data.total === 1);
        await agent.use("read", { name: "api.demo.peek", input: { files: [{ name: "a.png", base64: "", source: "/safe/a.png" }] } });
        assert.deepEqual(got.at(-1), { files: [{ name: "a.png", base64: "" }] });
    });

    it("input nested past the cleanup depth is refused on call and read, and the limit itself still works", async () => {
        const nest = (levels) => {
            let value = { source: "/safe/a.png", base64: "" };
            for (let i = 0; i < levels; i += 1) value = { next: value };
            return value;
        };
        const seen = got.length;
        assert.equal((await agent.use("call", { name: "ui.demo.file", input: nest(9) })).isError, true);
        assert.equal((await agent.use("read", { name: "api.demo.peek", input: nest(9) })).isError, true);
        assert.equal(got.length, seen, "a refused input must not reach the tab");
        assert.equal((await agent.use("call", { name: "ui.demo.file", input: nest(8) })).isError, false);
        let reached = got.at(-1);
        for (let i = 0; i < 8; i += 1) reached = reached.next;
        assert.deepEqual(reached, { base64: "" });
    });

    it("refuses a hard link to a file outside the folder", async () => {
        // same inode under two names: the path says inside, the file is outside, and only the link count shows it
        await link(join(project.dir, "outside", "pic.png"), join(uploads, "hard.png"));
        const result = await attach(["hard.png"]);
        assert.equal(result.isError, true);
        assert.match(String(result.data), /hard link/);
    });

    it("resolves dir against the config file's folder, not the working folder", async () => {
        const sub = join(project.dir, "packages", "web");
        await mkdir(sub, { recursive: true });
        const other = await startAgent({ project: { dir: sub, home: project.home }, port: port() });
        assert.ok((await other.client.listTools()).tools.some((t) => t.name === "attach_file"));
        await other.client.close();
    });
});

describe("attach_file is off unless it is safe", () => {
    /** Starts a relay for this config, returns what the agent sees. */
    async function seen(config, { cwd } = {}) {
        const project = await makeProject(config);
        await mkdir(join(project.dir, "folder"), { recursive: true });
        await writeFile(join(project.dir, "notafolder"), "x");
        trustProject(project);
        const agent = await startAgent({ project: cwd ? { dir: join(project.dir, cwd), home: project.home } : project, port: port() });
        const names = (await agent.client.listTools()).tools.map((t) => t.name);
        const status = (await agent.use("status")).data;
        const instructions = agent.client.getInstructions();
        await agent.client.close();
        return { names, status, instructions };
    }
    const off = (config) => async () => {
        const { names, status, instructions } = await seen(config);
        assert.ok(!names.includes("attach_file"), names.join(" "));
        assert.equal(status.warnings.length, 1);
        assert.match(status.warnings[0], /^attachFile is off: /);
        assert.match(status.notice, /attachFile is off/);
        assert.match(instructions, /Setup problem: .*attachFile is off/);
        return status.warnings[0];
    };

    it("without dir: the tool is absent and the reason is shown", async () => {
        assert.match(await off("export default { extras: { attachFile: {} } };\n")(), /set extras\.attachFile\.dir/);
    });
    it("a missing folder below home is made, so installing needs no extra step", async () => {
        const user = await tempDir("webmcp-gate-user-");
        const project = await makeProject(`export default { extras: { attachFile: { dir: ${JSON.stringify(join(user, "app", "uploads"))} } } };\n`);
        trustProject(project);
        const agent = await startAgent({ project, port: port(), env: { HOME: user, USERPROFILE: user } });
        assert.ok((await agent.client.listTools()).tools.some((t) => t.name === "attach_file"));
        assert.ok((await stat(join(user, "app", "uploads"))).isDirectory());
        await agent.client.close();
    });
    it("a missing folder outside home is not made", async () => {
        assert.match(await off('export default { extras: { attachFile: { dir: "./nope" } } };\n')(), /does not exist/);
    });
    it("a path that is a file, not a folder", async () => {
        assert.match(await off('export default { extras: { attachFile: { dir: "./notafolder" } } };\n')(), /not a folder/);
    });
    it("the home folder itself", async () => {
        assert.match(await off(`export default { extras: { attachFile: { dir: ${JSON.stringify(homedir())} } } };\n`)(), /too broad/);
    });
    it("a folder that contains the home folder", async () => {
        assert.match(await off(`export default { extras: { attachFile: { dir: ${JSON.stringify(dirname(homedir()))} } } };\n`)(), /too broad/);
    });
    it("the filesystem root", async () => {
        assert.match(await off('export default { extras: { attachFile: { dir: "/" } } };\n')(), /too broad/);
    });
    it("an unknown file type", async () => {
        assert.match(await off('export default { extras: { attachFile: { dir: "./folder", allowedTypes: [".exe"] } } };\n')(), /unknown types: \.exe/);
    });

    it("is on for a good folder, and a hidden folder above it doesn't matter", async () => {
        const project = await makeProject('export default { extras: { attachFile: { dir: "./.cache/uploads", allowedTypes: [".png"] } } };\n');
        const dir = join(project.dir, ".cache", "uploads");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "pic.png"), "x");
        trustProject(project);
        const agent = await startAgent({ project, port: port() });
        const got = [];
        const tab = await connectTab(agent, [fileInput(got)]);
        assert.ok((await agent.client.listTools()).tools.some((t) => t.name === "attach_file"));
        assert.equal((await agent.use("attach_file", { name: "ui.demo.file", paths: ["pic.png"] })).isError, false);
        assert.equal(got.length, 1);
        // allowedTypes narrows it: a pdf is refused even inside the folder
        await writeFile(join(dir, "doc.pdf"), "x");
        assert.equal((await agent.use("attach_file", { name: "ui.demo.file", paths: ["doc.pdf"] })).isError, true);
        tab.controller.abort();
        await agent.client.close();
    });
});
