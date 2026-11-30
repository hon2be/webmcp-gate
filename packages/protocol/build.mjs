// Pure types and constants, so one neutral ES module plus declarations is the whole package
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

await build({ entryPoints: ["src/index.ts"], outfile: "dist/index.mjs", bundle: true, format: "esm", platform: "neutral", target: "es2022", logLevel: "warning" });
execFileSync("npx", ["tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
