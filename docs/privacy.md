# Privacy

What webmcp-gate does with data, as of this version.

- **It runs on your computer.** The relay listens on `127.0.0.1` only.
- **It makes no outbound network requests and has no telemetry or analytics.** The `install` command runs your own `claude` or `codex` command line, and those make their own network requests.
- **It writes only a few local files:** `~/.webmcp-gate/trusted.json` (paths and hashes of the config files you approved), `~/.webmcp-gate/cache/` (copies of those approved config files), and a config file when you run `init`. These are readable by your user only (mode 0600, folders 0700). It also creates the `attach_file` folder your config names, if that folder is missing below your home folder.
- **Clipboard.** Only when the agent calls `copy_connection`, the relay writes the connection string to your clipboard. It never reads the clipboard.
- **Data from your page goes to your AI service.** When an agent calls a page tool, the result passes through the relay to the agent, and from there to the AI service that agent uses. That transfer is governed by the policies of your agent and your AI service, not by this project. Do not expose tools whose results you do not want to share with that service.

The maintainer collects nothing. If a later version stores more data locally (for example the planned audit log), this page will say so first.
