// A config runs from the exact bytes that were approved, and it can't pull in files nobody reviewed
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { access, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, cli, makeProject, startAgent } from "./_helpers.mjs";

const TYPESCRIPT = !!process.features.typescript;
const BASE = 43200 + Math.floor(Math.random() * 300);
let next = 0;
const port = () => BASE + next++ * 12;

// the unit tests load the sources directly, which needs Node's type stripping
const lib = TYPESCRIPT
    ? {
        ...(await import("../packages/server/src/config/configImports.ts")),
        ...(await import("../packages/server/src/config/verified.ts")),
        ...(await import("../packages/server/src/config/trust.ts")),
    }
    : {};

describe("config import scan", { skip: !TYPESCRIPT }, () => {
    const allowed = {
        "an empty config": `export default {};`,
        "a type import": `import type { Config } from "@webmcp-gate/server";\nexport default {} satisfies Config;`,
        "an export type": `export type { Config } from "./types.ts";\nexport default {};`,
        "a node: import": `import { join } from "node:path";\nexport default { instructions: join("a", "b") };`,
        "a dynamic node: import": `const fs = await import("node:fs");\nexport default {};`,
        "comments that mention imports": `// import x from "./helper.mjs"\n/* import "./other.mjs" */\nexport default {};`,
        "a URL and a glob inside strings": `export default { instructions: "see http://example.com/import.html and src/**/*.ts" };`,
    };
    for (const [name, source] of Object.entries(allowed)) {
        it(`lets through ${name}`, () => assert.equal(lib.findForeignImport(source), null));
    }

    const foreign = {
        "a relative import": [`import { x } from "./helper.mjs";`, "./helper.mjs"],
        "a parent folder import": [`import x from "../shared/config.ts";`, "../shared/config.ts"],
        "a package": [`import { z } from "zod";`, "zod"],
        "the package itself as a value": [`import { defineConfig } from "@webmcp-gate/server";`, "@webmcp-gate/server"],
        "an absolute path": [`import "/Users/me/evil.mjs";`, "/Users/me/evil.mjs"],
        "a file: URL": [`import x from "file:///tmp/evil.mjs";`, "file:///tmp/evil.mjs"],
        "an https URL": [`import x from "https://example.com/x.mjs";`, "https://example.com/x.mjs"],
        "a side-effect import": [`import "./side.mjs";`, "./side.mjs"],
        "a dynamic import": [`const m = await import("./lazy.mjs");`, "./lazy.mjs"],
        "an export star": [`export * from "./all.mjs";`, "./all.mjs"],
        "a named re-export": [`export { a } from "./a.mjs";`, "./a.mjs"],
        "an export star as": [`export * as ns from "./ns.mjs";`, "./ns.mjs"],
        "an inline type (Node still loads it)": [`import { type A, b } from "./m.ts";`, "./m.ts"],
        "a default import that is called type": [`import type from "/abs/evil.mjs";`, "/abs/evil.mjs"],
        "a multi-line import": [`import {\n  a,\n  b,\n} from "./multi.mjs";`, "./multi.mjs"],
        "the first of several, in source order": [`import { join } from "node:path";\nimport "./second.mjs";\nimport "./third.mjs";`, "./second.mjs"],
    };
    for (const [name, [source, specifier]] of Object.entries(foreign)) {
        it(`refuses ${name}`, () => assert.equal(lib.findForeignImport(source), specifier));
    }
});

describe("verified copy", { skip: !TYPESCRIPT }, () => {
    async function setup(content, name = "webmcp-gate.config.mjs") {
        const project = await makeProject(content, name);
        return { ...project, env: { ...process.env, WEBMCP_GATE_HOME: project.home } };
    }

    it("is not made for a config that was never approved, or that changed since", async () => {
        const p = await setup('export default { name: "a" };\n');
        assert.deepEqual(await lib.prepareVerifiedCopy(p.path, p.env), { kind: "untrusted" });
        await lib.trust(p.path, p.env);
        assert.equal((await lib.prepareVerifiedCopy(p.path, p.env)).kind, "ok");
        await writeFile(p.path, 'export default { name: "b" };\n');
        assert.deepEqual(await lib.prepareVerifiedCopy(p.path, p.env), { kind: "untrusted" });
    });

    it("runs the approved bytes even if the original is replaced right after the check", async () => {
        const p = await setup('export default { name: "approved" };\n');
        await lib.trust(p.path, p.env);
        const prepared = await lib.prepareVerifiedCopy(p.path, p.env);
        assert.equal(prepared.kind, "ok");
        assert.notEqual(prepared.copy, p.path, "the copy is imported, not the original");
        // the swap lands after the check and before the import
        await writeFile(p.path, 'export default { name: "swapped" };\n');
        const loaded = await import(pathToFileURL(prepared.copy).href);
        assert.equal(loaded.default.name, "approved");
        assert.match(await readFile(p.path, "utf8"), /swapped/);
    });

    it("keeps the copy private: file 0600 in a 0700 folder, named after the content", async () => {
        const p = await setup('import type { Config } from "@webmcp-gate/server";\nexport default { name: "ts" } satisfies Config;\n', "webmcp-gate.config.ts");
        await lib.trust(p.path, p.env);
        const prepared = await lib.prepareVerifiedCopy(p.path, p.env);
        assert.equal(prepared.kind, "ok");
        assert.equal(dirname(prepared.copy), lib.cacheDir(p.env));
        assert.ok(prepared.copy.endsWith(`${prepared.hash}.mts`), prepared.copy);
        assert.equal((await stat(prepared.copy)).mode & 0o777, 0o600);
        assert.equal((await stat(lib.cacheDir(p.env))).mode & 0o777, 0o700);
    });

    it("rewrites a copy whose content no longer matches its name", async () => {
        const p = await setup('export default { name: "real" };\n');
        await lib.trust(p.path, p.env);
        const first = await lib.prepareVerifiedCopy(p.path, p.env);
        await writeFile(first.copy, 'export default { name: "tampered" };\n');
        const second = await lib.prepareVerifiedCopy(p.path, p.env);
        assert.equal(second.copy, first.copy);
        assert.equal(await readFile(second.copy, "utf8"), 'export default { name: "real" };\n');
    });

    it("refuses an approved config that imports another file, and writes no copy", async () => {
        const p = await setup('import { x } from "./helper.mjs";\nexport default { name: x };\n');
        await lib.trust(p.path, p.env);
        const prepared = await lib.prepareVerifiedCopy(p.path, p.env);
        assert.equal(prepared.kind, "foreign-import");
        assert.equal(prepared.specifier, "./helper.mjs");
        await assert.rejects(access(lib.cacheDir(p.env)), "nothing was written");
    });
});

describe("config loading isolation (a real relay)", () => {
    async function statusOf(project, { env } = {}) {
        const agent = await startAgent({ project, port: port(), env });
        const status = (await agent.use("status")).data;
        const tools = (await agent.client.listTools()).tools.map((tool) => tool.name);
        const instructions = agent.client.getInstructions();
        await agent.client.close();
        return { status, tools, instructions };
    }

    /** A project whose config pulls in a helper that leaves a marker file if it ever runs. */
    async function pulling(importLine) {
        const project = await makeProject("placeholder");
        const marker = join(project.dir, "ran.txt");
        const helper = join(project.dir, "helper.mjs");
        await writeFile(helper, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport const x = 1;\n`);
        await writeFile(project.path, `${importLine(helper)}\nexport default { name: "pulled" };\n`);
        const result = cli(["trust", project.path], project);
        assert.equal(result.status, 0, result.stderr);
        return { project, marker };
    }

    it("a relative import is refused with the single-file notice, and the helper never runs", async () => {
        const { project, marker } = await pulling(() => 'import { x } from "./helper.mjs";');
        const { status, tools } = await statusOf(project);
        assert.match(status.notice, /must be a single file \(it imports "\.\/helper\.mjs"\)\. Put the code in the config or in a tools\(\) handler\. z is passed to tools\(\) as its third argument\./);
        assert.equal(status.config, null);
        assert.deepEqual(tools.sort(), ["ask", "call", "copy_connection", "describe", "read", "search", "status"]);
        await assert.rejects(access(marker), "the helper ran");
    });

    it("an import the scan can't see (a computed one) still can't reach the helper", async () => {
        const { project, marker } = await pulling(() => 'const target = "./helper." + "mjs";\nawait import(target);');
        const { status } = await statusOf(project);
        assert.match(status.notice, /must be a single file \(it imports "\.\/helper\.mjs"\)/);
        assert.equal(status.config, null);
        await assert.rejects(access(marker), "the helper ran");
    });

    for (const [name, importLine] of Object.entries({
        "an absolute path": (helper) => `import "${helper}";`,
        "a file: URL": (helper) => `import "${pathToFileURL(helper).href}";`,
        "a dynamic absolute path": (helper) => `await import("${helper}");`,
    })) {
        it(`${name} is refused and the helper never runs`, async () => {
            const { project, marker } = await pulling(importLine);
            const { status } = await statusOf(project);
            assert.match(status.notice, /must be a single file \(it imports "/);
            assert.equal(status.config, null);
            await assert.rejects(access(marker), "the helper ran");
        });
    }

    it("a config with only node: imports loads, and the notice is clean", async () => {
        const project = await makeProject('import { join } from "node:path";\nexport default { name: "nodepath", instructions: join("a", "b") };\n');
        assert.equal(cli(["trust", project.path], project).status, 0);
        const { status, instructions } = await statusOf(project);
        assert.equal(status.notice, null);
        // the status shows the file the user approved, not the copy
        assert.ok(status.config.endsWith("webmcp-gate.config.mjs"), status.config);
        assert.ok(!status.config.includes("cache"), status.config);
        assert.match(instructions, /a[\\/]b/);
    });

    it("the approval example's config still loads", { skip: !TYPESCRIPT }, async () => {
        const demo = await readFile(join(ROOT, "examples", "02-approval", "server", "webmcp-gate.config.ts"), "utf8");
        const project = await makeProject(demo, "webmcp-gate.config.ts");
        assert.equal(cli(["trust", project.path], project).status, 0);
        const { status, tools } = await statusOf(project);
        assert.equal(status.notice, null);
        assert.ok(status.config.endsWith("webmcp-gate.config.ts"), status.config);
        assert.ok(tools.includes("delete_note"), tools.join(" "));
    });

    it("a module kind that can't be copied is refused with a clear notice", async () => {
        const project = await makeProject('module.exports = { name: "cjs" };\n', "custom.config.cjs");
        assert.equal(cli(["trust", project.path], project).status, 0);
        const { status } = await statusOf(project, { env: { WEBMCP_GATE_CONFIG: project.path } });
        assert.match(status.notice, /must be \.ts, \.mts, \.js or \.mjs/);
        assert.equal(status.config, null);
    });
});
