// Two outputs: one that imports the protocol package (for bundlers), one with it bundled in (for a plain <script type="module">)
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

const common = { entryPoints: ["src/index.ts"], bundle: true, format: "esm", platform: "browser", target: "es2022", logLevel: "warning" };
await build({ ...common, outfile: "dist/index.mjs", external: ["@webmcp-gate/protocol"] });
await build({ ...common, outfile: "dist/client.browser.mjs" });
execFileSync("npx", ["tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
