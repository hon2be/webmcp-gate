// Three entries, no dependencies: the core, the agent-side builders and the tab-side renderer
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

const common = { bundle: true, format: "esm", platform: "neutral", target: "es2022", logLevel: "warning" };
await build({ ...common, entryPoints: ["src/index.ts"], outfile: "dist/index.mjs" });
await build({ ...common, entryPoints: ["src/agent.ts"], outfile: "dist/agent.mjs", external: [] });
await build({ ...common, entryPoints: ["src/client/index.ts"], outfile: "dist/client.mjs" });
execFileSync("npx", ["tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
