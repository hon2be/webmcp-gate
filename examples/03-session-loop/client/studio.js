import { score, pitchClass, genres, grooves, wav } from "./music.js";
const el = (id) => document.getElementById(id);
const names = [
  "C",
  "C♯",
  "D",
  "D♯",
  "E",
  "F",
  "F♯",
  "G",
  "G♯",
  "A",
  "A♯",
  "B",
  "C",
];
const bindings = "awsedftgyhujk";
let ctx,
  bus,
  capture,
  mic,
  analyser,
  stream,
  clockTimer,
  state = "idle";
let start,
  bar,
  end,
  nextBar,
  genre,
  chunks,
  votes,
  roots,
  mix,
  takeURL,
  hourURL;
const voices = new Map(),
  buttons = [];
const ready = () => state === "ready" || state === "idle";
function lights() {
  el("record").disabled = !ready();
  el("stop").disabled = !["arming", "playing"].includes(state);
  for (const id of ["source", "bpm", "genre"]) el(id).disabled = !ready();
  el("lamp").textContent =
    "● " +
    {
      idle: "STANDBY",
      setup: "LOADING",
      arming: "LISTEN",
      playing: "LIVE",
      ending: "OUTRO",
      render: "MIXDOWN",
      ready: "REPLAY",
    }[state];
}
function msg(text) {
  el("status").textContent = text;
}
function begin(time) {
  if (state !== "arming") return;
  start = time;
  nextBar = 2;
  state = "playing";
  lights();
  msg("첫 두 마디를 듣고 있어요.");
}
function vote(note, time) {
  const i = Math.max(0, Math.floor((time - start) / bar));
  votes[i] ??= Array(12).fill(0);
  votes[i][note % 12]++;
}
function rootAt(i, fallback = 0) {
  const v = votes[i];
  return v ? v.indexOf(Math.max(...v)) : fallback;
}
let lastLead = -10;
function piano(i, down) {
  const running = ctx && ["arming", "playing", "ending"].includes(state);
  if (!down) {
    const v = voices.get(i);
    if (!v) return;
    voices.delete(i);
    buttons[i].classList.remove("down");
    const t = ctx.currentTime;
    v.g.gain.cancelAndHoldAtTime(t);
    v.g.gain.setTargetAtTime(0.0001, t, 0.025);
    v.o.stop(t + 0.15);
    return;
  }
  if (!running || voices.has(i) || el("source").value !== "keys") return;
  const t = ctx.currentTime;
  begin(t);
  vote(i, t);
  lastLead = t;
  const o = ctx.createOscillator(),
    g = ctx.createGain();
  o.type = "triangle";
  o.frequency.value = 261.6256 * 2 ** (i / 12);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.26, t + 0.009);
  g.gain.setTargetAtTime(0.09, t + 0.015, 0.4);
  o.connect(g).connect(bus);
  o.start();
  voices.set(i, { o, g });
  buttons[i].classList.add("down");
}
names.forEach((name, i) => {
  const b = document.createElement("button");
  b.textContent = name;
  b.title = bindings[i].toUpperCase();
  if (name.includes("♯")) {
    b.className = "black";
    b.style.left =
      names.slice(0, i).filter((n) => !n.includes("♯")).length * 12.5 -
      3.5 +
      "%";
  }
  b.onpointerdown = (e) => {
    e.preventDefault();
    b.setPointerCapture(e.pointerId);
    piano(i, true);
  };
  b.onlostpointercapture = () => piano(i, false);
  buttons.push(b);
  el("keys").append(b);
});
window.addEventListener("keydown", (e) => {
  const i = bindings.indexOf(e.key.toLowerCase());
  if (
    i >= 0 &&
    !e.repeat &&
    !e.ctrlKey &&
    !e.metaKey &&
    !["INPUT", "SELECT"].includes(e.target.tagName)
  )
    piano(i, true);
});
window.addEventListener("keyup", (e) => {
  const i = bindings.indexOf(e.key.toLowerCase());
  if (i >= 0) piano(i, false);
});
window.addEventListener("blur", () => {
  for (const i of voices.keys()) piano(i, false);
});
async function release() {
  clearInterval(clockTimer);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  for (const i of voices.keys()) piano(i, false);
  if (ctx && ctx.state !== "closed") await ctx.close();
  ctx = null;
  analyser = null;
  mic = null;
}
async function arm() {
  if (!ready()) return;
  state = "setup";
  lights();
  try {
    ctx = new AudioContext();
    await ctx.resume();
    await ctx.audioWorklet.addModule("./capture.js");
    if (el("source").value === "mic")
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    bus = ctx.createGain();
    bus.connect(ctx.destination);
    capture = new AudioWorkletNode(ctx, "take-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
    });
    bus.connect(capture);
    capture.connect(ctx.destination); // processor outputs silence
    if (stream) {
      mic = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      mic.connect(analyser);
      mic.connect(capture);
    }
    bar = 240 / Math.max(60, Math.min(160, Number(el("bpm").value) || 100));
    genre = el("genre").value;
    chunks = [];
    votes = [];
    roots = [];
    start = Infinity;
    end = Infinity;
    capture.port.onmessage = ({ data }) => {
      if (state === "arming" && analyser) {
        let peak = 0;
        for (const x of data.pcm) peak = Math.max(peak, Math.abs(x));
        if (peak > 0.025) begin(data.frame / ctx.sampleRate);
      }
      if (!["playing", "ending"].includes(state)) return;
      chunks.push(data);
      if ((data.frame + data.pcm.length) / ctx.sampleRate >= end) void finish();
    };
    state = "arming";
    lights();
    msg("첫 음을 기다립니다. 첫 음부터 두 마디를 셉니다.");
    clockTimer = setInterval(tick, 25);
  } catch (e) {
    await release();
    state = mix ? "ready" : "idle";
    lights();
    msg("입력을 시작할 수 없어요. " + e.message);
  }
}
const windowSamples = new Float32Array(2048);
function tick() {
  if (!ctx || !Number.isFinite(start)) return;
  const t = ctx.currentTime,
    elapsed = Math.max(0, t - start);
  if (analyser) {
    analyser.getFloatTimeDomainData(windowSamples);
    const n = pitchClass(windowSamples, ctx.sampleRate);
    if (n !== null) {
      vote(n, t);
      lastLead = t;
    }
  }
  while (
    start + nextBar * bar < t + 0.14 &&
    start + nextBar * bar < end - 0.001
  ) {
    const root = rootAt(nextBar - 1, roots.at(-1) ?? rootAt(0));
    roots.push(root);
    score(ctx, bus, start + nextBar * bar, bar, genre, root, nextBar);
    nextBar++;
    if (state === "playing")
      msg("세션 합류 · 종료를 누르면 현재 마디 끝까지 녹음합니다.");
  }
  if (elapsed >= 175 && state === "playing") stop();
  el("clock").textContent =
    String(Math.floor(elapsed / bar) + 1).padStart(2, "0") +
    " : 0" +
    ((Math.floor((elapsed / bar) * 4) % 4) + 1);
  el("meter").textContent = Array.from({ length: 4 }, (_, i) =>
    i === Math.floor((elapsed / bar) * 4) % 4 ? "●" : "○",
  ).join(" ");
}
async function stop() {
  if (state === "arming") {
    state = "setup";
    await release();
    state = mix ? "ready" : "idle";
    lights();
    msg("입력 대기를 취소했어요.");
    return;
  }
  if (state !== "playing") return;
  end =
    start +
    Math.max(2, Math.ceil((ctx.currentTime - start + 0.025) / bar)) * bar;
  state = "ending";
  lights();
  msg("현재 프레이즈를 마무리하고 도입부 반주를 채웁니다.");
}
async function finish() {
  if (state !== "ending") return;
  state = "render";
  lights();
  const rate = ctx.sampleRate;
  try {
    await release();
    const frames = Math.round((end - start) * rate),
      first = Math.round(start * rate);
    const offline = new OfflineAudioContext(
      1,
      Math.round((frames / rate) * 24000),
      24000,
    );
    const buf = offline.createBuffer(1, frames, rate),
      dest = buf.getChannelData(0);
    for (const { frame, pcm } of chunks) {
      const offset = frame - first,
        lo = Math.max(0, -offset),
        hi = Math.min(pcm.length, frames - offset);
      if (hi > lo) dest.set(pcm.subarray(lo, hi), offset + lo);
    }
    chunks = [];
    const src = offline.createBufferSource();
    src.buffer = buf;
    src.connect(offline.destination);
    src.start();
    for (let i = 0; i < 2; i++)
      score(
        offline,
        offline.destination,
        i * bar,
        bar,
        genre,
        rootAt(i, rootAt(0)),
        i,
      );
    const data = (await offline.startRendering()).getChannelData(0);
    // Equal-power blend the outgoing tail into the pickup without shortening the beat grid.
    const seam = Math.min(480, Math.floor(data.length / 2));
    const tail = data.slice(-seam);
    for (let i = 0; i < seam; i++) {
      const angle = ((i / (seam - 1)) * Math.PI) / 2;
      data[i] =
        tail[seam - 1 - i] * Math.cos(angle) + data[i] * Math.sin(angle);
    }
    mix = data;
    const blob = wav(mix, 24000);
    if (takeURL) URL.revokeObjectURL(takeURL);
    if (hourURL) URL.revokeObjectURL(hourURL);
    hourURL = null;
    takeURL = URL.createObjectURL(blob);
    el("player").src = takeURL;
    el("take").href = takeURL;
    el("take").download = "session-loop.wav";
    el("result").hidden = false;
    state = "ready";
    msg("첫 두 마디 반주와 루프 연결을 완성했어요.");
  } catch (e) {
    state = mix ? "ready" : "idle";
    msg("믹스 실패 · " + e.message);
  }
  lights();
}
el("record").onclick = arm;
el("stop").onclick = stop;
el("hour").onclick = () => {
  if (!mix) return;
  hourURL ??= URL.createObjectURL(wav(mix, 24000, true));
  const a = document.createElement("a");
  a.href = hourURL;
  a.download = "session-loop-1h.wav";
  a.click();
};
let gate;
el("connect").onclick = async () => {
  gate?.abort();
  gate = new AbortController();
  try {
    const { connectBridge } = await import("/webmcp-gate-client.mjs");
    const host = connectBridge({
      connection: el("code").value.trim(),
      signal: gate.signal,
      onState: (s) => (el("linkState").textContent = s),
      onPairingPending: (n) =>
        (el("linkState").textContent = "페어링 번호 " + n),
    });
    await host.registerTool({
      name: "session.status",
      description: "Read recording phase, genre, and bar/beat.",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({
        ok: true,
        result: {
          state,
          genre: el("genre").value,
          position: el("clock").textContent,
        },
      }),
    });
    await host.registerTool({
      name: "session.genre",
      description: "Select the genre before recording.",
      inputSchema: {
        type: "object",
        properties: { genre: { type: "string", enum: genres } },
        required: ["genre"],
      },
      execute: async ({ genre: g }) => {
        if (!ready() || !genres.includes(g))
          return {
            ok: false,
            error: "Choose a supported genre while stopped.",
          };
        el("genre").value = g;
        return { ok: true, result: g };
      },
    });
    await host.registerTool({
      name: "session.finish",
      description: "Request finishing the current take at a bar boundary.",
      inputSchema: { type: "object", properties: {} },
      execute: async (_, c) => {
        if (
          state !== "playing" ||
          !confirm("이 마디에서 녹음을 마칠까요?") ||
          !(await c.confirmLive()) ||
          c.signal.aborted ||
          state !== "playing"
        )
          return { ok: false, error: "Not approved or expired." };
        await stop();
        return { ok: true, result: "ending" };
      },
    });
  } catch (e) {
    el("linkState").textContent = e.message;
  }
};
const canvas = el("track"),
  pen = canvas.getContext("2d");
const colors = ["#ffe86e", "#49ddff", "#ff51b6", "#baff62", "#9b83ff"];
function draw() {
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = Math.min(devicePixelRatio, 2);
  if (
    canvas.width !== Math.round(w * dpr) ||
    canvas.height !== Math.round(h * dpr)
  ) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  pen.setTransform(dpr, 0, 0, dpr, 0, 0);
  pen.clearRect(0, 0, w, h);
  const live =
    ctx && Number.isFinite(start) && ["playing", "ending"].includes(state);
  const measure = live ? bar : 240 / (Number(el("bpm").value) || 100);
  const phase = live
    ? (ctx.currentTime - start) / measure
    : performance.now() / 1000 / measure;
  const hit = h - 22,
    lane = w / 5;
  for (let i = 0; i < 5; i++) {
    pen.fillStyle = i % 2 ? "#151627" : "#0e1020";
    pen.fillRect(lane * i, 0, lane - 1, h);
    pen.fillStyle = colors[i];
    pen.fillRect(lane * i + 2, hit, lane - 4, 3);
  }
  for (let step = Math.floor(phase * 16); step < phase * 16 + 32; step++) {
    const y = hit - ((step - phase * 16) / 32) * hit,
      pos = ((step % 16) + 16) % 16;
    if (pos % 4 === 0) {
      pen.fillStyle = pos ? "#313349" : "#545575";
      pen.fillRect(0, y, w, 1);
    }
    if (live && (step < 32 || start + (step * bar) / 16 >= end)) continue;
    ["kick", "snare", "hat", "bass"].forEach((part, i) => {
      if (!grooves[live ? genre : el("genre").value][part].includes(pos))
        return;
      pen.fillStyle = colors[i + 1];
      pen.fillRect((i + 1) * lane + 5, y - 5, lane - 10, 7);
      pen.fillStyle = "#ffffffac";
      pen.fillRect((i + 1) * lane + 5, y - 5, lane - 10, 2);
    });
  }
  if (live && ctx.currentTime - lastLead < 0.15) {
    pen.fillStyle = colors[0];
    pen.fillRect(5, hit - 9, lane - 10, 10);
  }
  el("stage").textContent = live
    ? phase < 2
      ? "LISTEN · 2 BARS"
      : "SESSION LIVE"
    : state === "ready"
      ? "REPLAY"
      : "FREE PLAY";
  requestAnimationFrame(draw);
}
draw();
