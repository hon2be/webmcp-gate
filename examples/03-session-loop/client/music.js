// The same score drives the live band and the missing opening bars.
export const genres = ["Funk", "Bossa", "House"];
export const grooves = {
  Funk: {
    kick: [0, 7, 10],
    snare: [4, 12],
    hat: [0, 2, 4, 6, 8, 10, 12, 14],
    bass: [0, 3, 6, 10, 14],
  },
  Bossa: {
    kick: [0, 6, 8, 14],
    snare: [3, 6, 10, 13],
    hat: [2, 6, 10, 14],
    bass: [0, 6, 8, 14],
  },
  House: {
    kick: [0, 4, 8, 12],
    snare: [4, 12],
    hat: [2, 6, 10, 14],
    bass: [2, 6, 10, 14],
  },
};
export function pitchClass(samples, rate) {
  // Normalized autocorrelation on a short monophonic input window.
  let energy = 0;
  for (const x of samples) energy += x * x;
  if (energy / samples.length < 0.00012) return null;
  let best = 0,
    period = 0;
  for (let lag = Math.floor(rate / 850); lag <= Math.ceil(rate / 75); lag++) {
    let xy = 0,
      xx = 0,
      yy = 0;
    for (let i = lag; i < samples.length; i += 4) {
      const x = samples[i],
        y = samples[i - lag];
      xy += x * y;
      xx += x * x;
      yy += y * y;
    }
    const score = xy / (Math.sqrt(xx * yy) || 1);
    if (score > best + 0.006) {
      best = score;
      period = lag;
    }
  }
  return best > 0.8
    ? (Math.round(69 + 12 * Math.log2(rate / period / 440)) + 120) % 12
    : null;
}
export function score(ctx, out, start, bar, genre, root, index) {
  const hits = grooves[genre];
  for (const [voice, steps] of Object.entries(hits)) {
    steps.forEach((step, i) => {
      const bassNote =
        36 + root + (i === steps.length - 1 && index % 2 ? 7 : 0);
      const freq = {
        kick: 125,
        snare: 157,
        hat: 5100,
        bass: 440 * 2 ** ((bassNote - 69) / 12),
      }[voice];
      const length = Math.min(
        (bar * (16 - step)) / 16,
        { kick: 0.16, snare: 0.095, hat: 0.035, bass: bar * 0.095 }[voice],
      );
      const t = start + (step * bar) / 16;
      const osc = ctx.createOscillator(),
        gain = ctx.createGain();
      osc.type = {
        bass: "triangle",
        kick: "sine",
        hat: "square",
        snare: "triangle",
      }[voice];
      osc.frequency.setValueAtTime(freq, t);
      if (voice === "kick")
        osc.frequency.exponentialRampToValueAtTime(44, t + length);
      if (voice === "snare")
        osc.frequency.exponentialRampToValueAtTime(78, t + length);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(
        { kick: 0.26, snare: 0.14, hat: 0.023, bass: 0.18 }[voice],
        t + 0.003,
      );
      gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + length);
    });
  }
}
export function wav(samples, rate, hour = false) {
  const frames = hour ? rate * 3600 : samples.length;
  const header = new ArrayBuffer(44),
    view = new DataView(header);
  const tag = (at, s) =>
    [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  view.setUint32(4, 36 + frames * 2, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, frames * 2, true);
  const pcm = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++)
    pcm.setInt16(i * 2, Math.round(32767 * Math.tanh(samples[i])), true);
  const loop = new Blob([pcm]),
    parts = [header];
  const fade = hour ? Math.min(rate, frames) : 0;
  let left = frames - fade;
  while (left >= samples.length) {
    parts.push(loop);
    left -= samples.length;
  }
  if (left) parts.push(loop.slice(0, left * 2));
  if (fade) {
    const tail = new DataView(new ArrayBuffer(fade * 2));
    for (let i = 0; i < fade; i++)
      tail.setInt16(
        i * 2,
        pcm.getInt16(((left + i) % samples.length) * 2, true) *
          (1 - i / (fade - 1)),
        true,
      );
    parts.push(tail);
  }
  return new Blob(parts, { type: "audio/wav" });
}
