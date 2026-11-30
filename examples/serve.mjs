// Serves one example's client folder and the built browser client, with no dependencies.
// Port 3000 is the origin the example configs allow. Change PORT only together with the config's origins.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// pages import the client from this fixed path
const BUNDLE_URL = "/webmcp-gate-client.mjs";
const BUNDLE_FILE = resolve(here, "../packages/client/dist/client.browser.mjs");
const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
};

const isFile = (path) => stat(path).then((info) => info.isFile(), () => false);
const isDirectory = (path) => stat(path).then((info) => info.isDirectory(), () => false);

const name = process.argv[2];
const root = name && /^[\w-]+$/.test(name) ? resolve(here, name, "client") : null;
if (!root || !(await isDirectory(root))) {
    console.error("Usage: node examples/serve.mjs <example>   for example: node examples/serve.mjs 01-hello");
    process.exit(1);
}
if (!(await isFile(BUNDLE_FILE))) {
    console.error("The client bundle is missing. Run `npm run build` in the repo root first.");
    process.exit(1);
}

const port = Number(process.env.PORT ?? 3000);

const server = createServer(async (request, response) => {
    const send = (status, body, type = "text/plain; charset=utf-8") => {
        response.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
        response.end(request.method === "HEAD" ? undefined : body);
    };
    if (request.method !== "GET" && request.method !== "HEAD") return send(405, "Method not allowed");
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
        return send(400, "Bad request");
    }
    const file = pathname === BUNDLE_URL ? BUNDLE_FILE : resolve(root, `.${pathname.endsWith("/") ? `${pathname}index.html` : pathname}`);
    // a request must not leave the example's client folder
    if (file !== BUNDLE_FILE && !file.startsWith(root + sep)) return send(403, "Forbidden");
    try {
        send(200, await readFile(file), TYPES[extname(file)] ?? "application/octet-stream");
    } catch {
        send(404, "Not found");
    }
});

server.listen(port, "127.0.0.1", () => console.log(`Serving examples/${name}/client on http://localhost:${port}`));
