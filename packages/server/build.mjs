// A plugin does not run npm install, so the CLI ships as one self-contained file and each plugin folder gets a copy
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PLUGIN_DIST_DIRS, SERVER_BUNDLE_NAME, SERVER_DIST_DIR } from "../../layout.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const { version } = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const common = {
    bundle: true,
    format: "esm",
    target: "es2022",
    legalComments: "linked",
    logLevel: "warning",
    define: { __WEBMCP_GATE_VERSION__: JSON.stringify(version) },
};

// one bundle (and one repo-root path baked into it) must serve the build dir and every plugin dir, so they share a depth
const rootRel = relative(SERVER_DIST_DIR, ".") || ".";
for (const dir of PLUGIN_DIST_DIRS) {
    if ((relative(dir, ".") || ".") !== rootRel) throw new Error(`${dir} is at a different depth than ${SERVER_DIST_DIR}`);
}

const outfile = join(here, "dist", SERVER_BUNDLE_NAME);
await build({
    ...common,
    entryPoints: [join(here, "src/server/cli.ts")],
    outfile,
    platform: "node",
    // the CLI finds the repo root from where its bundle sits
    define: { ...common.define, __WEBMCP_GATE_ROOT_REL__: JSON.stringify(rootRel) },
    // ws and the SDK are CommonJS in places and need require
    banner: { js: '#!/usr/bin/env node\nimport { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);' },
});
chmodSync(outfile, 0o755);
// installers and the catalog scanner read these from inside the plugin folder, so each plugin carries its own copy
const SHARED_FILES = ["LICENSE", "SECURITY.md"];
for (const dir of PLUGIN_DIST_DIRS) {
    const target = join(repo, dir);
    mkdirSync(target, { recursive: true });
    copyFileSync(outfile, join(target, SERVER_BUNDLE_NAME));
    chmodSync(join(target, SERVER_BUNDLE_NAME), 0o755);
    for (const file of SHARED_FILES) copyFileSync(join(repo, file), join(repo, dirname(dir), file));
}

// the npm library keeps its dependencies external
await build({ ...common, entryPoints: [join(here, "src/index.ts")], outfile: join(here, "dist/index.mjs"), platform: "node", packages: "external" });
execFileSync("npx", ["tsc", "-p", "tsconfig.build.json"], { cwd: here, stdio: "inherit" });
