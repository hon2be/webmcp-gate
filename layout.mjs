// The one place that says where the server bundle goes. The server build, the tests and (via a build define) the CLI read it.
// plugins/*/.mcp.json and the manifests are JSON and can't import this, so update them by hand when this changes.
import { join } from "node:path";

/** Where the server package builds its self-contained bundle, relative to the repo root. */
export const SERVER_DIST_DIR = "packages/server/dist";

/**
 * Plugin folders that each carry a copy of the bundle, relative to the repo root.
 * One plugin is copied as a folder into the agent's cache and must run alone, so each plugin needs its own copy.
 * The first one is what the tests run (the shipped file, not the build output).
 */
export const PLUGIN_DIST_DIRS = ["plugins/claude/dist", "plugins/codex/dist"];

/** File name of the server bundle. */
export const SERVER_BUNDLE_NAME = "cli.mjs";

/** Absolute path of the server bundle the tests run. */
export const serverBundlePath = (root) => join(root, PLUGIN_DIST_DIRS[0], SERVER_BUNDLE_NAME);
