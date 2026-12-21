import test from "node:test";
import assert from "node:assert/strict";
import { pitchClass, wav } from "../examples/03-session-loop/client/music.js";

test("detects a sung A and ignores silence", () => {
  const tone = Float32Array.from(
    { length: 2048 },
    (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 48000),
  );
  assert.equal(pitchClass(tone, 48000), 9);
  assert.equal(pitchClass(new Float32Array(2048), 48000), null);
});
test("hour export repeats the take to exactly 3600 seconds and fades out", async () => {
  const rate = 32,
    take = Float32Array.of(0.1, 0.2, 0.3);
  const view = new DataView(await wav(take, rate, true).arrayBuffer());
  assert.equal(view.getUint32(40, true), rate * 3600 * 2);
  assert.equal(view.byteLength, 44 + rate * 3600 * 2);
  assert.equal(view.getInt16(44, true), view.getInt16(50, true));
  assert.equal(view.getInt16(view.byteLength - 2, true), 0);
});
