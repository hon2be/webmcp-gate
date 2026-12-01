// copy_connection puts the string on the clipboard without ever returning it. Clipboard commands are faked on PATH.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { startAgent, tempDir } from "./_helpers.mjs";

const BASE = 42930 + Math.floor(Math.random() * 40);
let next = 0;
const port = () => BASE + next++;

/** A folder of fake clipboard commands. `exit` is what each of them returns. */
async function fakeClipboard(exit = 0) {
    const bin = await tempDir("webmcp-gate-bin-");
    const out = join(bin, "clipboard.txt");
    for (const name of ["pbcopy", "wl-copy", "xclip", "xsel"]) {
        const path = join(bin, name);
        await writeFile(path, `#!/bin/sh\n/bin/cat > "${out}"\nexit ${exit}\n`);
        await chmod(path, 0o755);
    }
    return { bin, out };
}

const skip = process.platform === "win32" && "the fake commands are shell scripts";

describe("copy_connection", { skip }, () => {
    it("copies the connection string and does not return it", async () => {
        const { bin, out } = await fakeClipboard();
        const agent = await startAgent({ port: port(), env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });
        const { connection, howToConnect } = (await agent.use("status")).data;
        assert.match(howToConnect, /copy_connection/);
        const result = await agent.use("copy_connection");
        assert.equal(result.isError, false);
        assert.equal(await readFile(out, "utf8"), connection);
        assert.ok(!JSON.stringify(result.data).includes(connection.split(".")[2]));
        await agent.client.close();
    });

    it("says what to do when no clipboard command works", async () => {
        const { bin } = await fakeClipboard(1);
        // only the fakes are reachable, so the real clipboard is never touched
        const agent = await startAgent({ port: port(), env: { PATH: bin } });
        const result = await agent.use("copy_connection");
        assert.equal(result.isError, true);
        assert.match(String(result.data), /connection/);
        await agent.client.close();
    });

    it("is not read-only, so a client may ask before running it", async () => {
        const agent = await startAgent({ port: port() });
        const tool = (await agent.client.listTools()).tools.find((t) => t.name === "copy_connection");
        assert.equal(tool.annotations.readOnlyHint, false);
        await agent.client.close();
    });
});
