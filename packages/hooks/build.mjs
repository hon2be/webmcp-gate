// Neutral ES modules: no DOM, no Node. The mask is also its own entry, so a page that only wants it does not pull the runtime
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

await build({ entryPoints: ["src/index.ts", "src/mask.ts"], outdir: "dist", outExtension: { ".js": ".mjs" }, bundle: true, splitting: false, format: "esm", platform: "neutral", target: "es2022", logLevel: "warning" });
execFileSync("npx", ["tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
