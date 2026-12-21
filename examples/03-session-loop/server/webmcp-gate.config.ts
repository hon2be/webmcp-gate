import type { Config } from "@webmcp-gate/server";

export default {
    name: "session-loop",
    // the example page is served on this origin by examples/serve.mjs
    origins: ["http://localhost:3000"],
    instructions: "Read session.status, choose session.genre before recording, or request session.finish. Start the microphone and recording in the page.",
} satisfies Config;
