import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import type { CliIdentity } from "@webmcp-gate/protocol";

export interface CliIdentityVerifier {
    verify(): Promise<CliIdentity>;
}

export class MacStdioVerifier implements CliIdentityVerifier {
    constructor(private readonly executable: string) {}

    async verify(): Promise<CliIdentity> {
        if (process.platform !== "darwin" || !isAbsolute(this.executable)) return { status: "unverified" };
        try {
            const { stdout } = await promisify(execFile)(this.executable, [], { timeout: 5000, maxBuffer: 128 });
            const product = stdout.trim();
            if (product === "codex" || product === "claude-code") {
                return { status: "verified", publisher: product === "codex" ? "https://openai.com" : "https://anthropic.com", method: "macos-signed-stdio-peer", product };
            }
        } catch { return { status: "unverified" }; }
        return { status: "unverified" };
    }
}
