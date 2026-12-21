# Session Loop

A playable rhythm-arcade example for webmcp-gate. Pick Funk, Bossa, or House and a tempo, arm the transport, and play the on-screen piano (or A/W/S/E/D/F/T/G/Y/H/U/J/K). In microphone mode use headphones and sing a single melody. The first detected input sets beat one. The two-bar pickup is silent except for the performer; use the visual beat display to keep time.

The synth band enters on bar three. Drum patterns follow the selected genre and bass responds to the strongest observed pitch class from the preceding bar. The tab keeps the actual live mix. Finishing waits for a bar boundary (at least two bars), adds accompaniment to the opening, and blends the loop seam. Download the take or an exactly one-hour mono 24 kHz PCM WAV (~173 MB) with a final fade. Takes automatically finish after roughly three minutes. Audio is processed in the browser.

## Run

From the repository root:

```sh
npm ci
npm run build
node examples/serve.mjs 03-session-loop
```

Open http://localhost:3000. For agent control, follow the pairing steps in [01-hello](../01-hello/README.md) using this example's server directory. Paste the connection string under the keyboard. Ask the agent to read `session.status`, set `session.genre` before recording, or call `session.finish` during a take. Starting recording and granting microphone access are local user actions.
