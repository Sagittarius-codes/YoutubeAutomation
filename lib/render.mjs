// In-repo renderer, v2.
// 1. Every script line is spoken (Kokoro by default, SAPI as a fallback) and levelled.
// 2. Each line becomes one designed shot, split into micro-cuts and drawn frame by frame in
//    Chrome at the output frame rate (no duplicated frames).
// 3. Video segments are encoded and concatenated video-only.
// 4. A single stereo soundtrack is built in-process: voice on the timeline, a synthesised
//    music bed ducked under it, SFX on every cut and payoff, then a limiter.
// 5. The soundtrack is muxed back with loudness normalisation (-14 LUFS, -1 dBTP).
import { mkdirSync, writeFileSync, existsSync, rmSync, statSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { cfg, DATA, ROOT } from "./store.mjs";
import { pageHtml, sceneKind, pickLayout, writtenText } from "./scene.mjs";
import { readWav, writeWavStereo, buildMix } from "./mix.mjs";
import { musicBed, makeSfx, moodFor } from "./music.mjs";

const TTS_PS = join(ROOT, "lib", "tts.ps1");

// ---------- ffmpeg ----------
let ffmpegBin = null;
export async function ffmpegPath() {
  if (ffmpegBin) return ffmpegBin;
  if (process.env.FFMPEG_PATH) { ffmpegBin = process.env.FFMPEG_PATH; return ffmpegBin; }
  try {
    const mod = await import("ffmpeg-static");
    const p = mod.default || mod;
    if (p && existsSync(p)) { ffmpegBin = p; return ffmpegBin; }
  } catch {}
  ffmpegBin = "ffmpeg";
  return ffmpegBin;
}

function ff(args, cwd) {
  try {
    return execFileSync(ffmpegBin, ["-hide_banner", "-loglevel", "error", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const msg = String(e.stderr || e.message || "").trim().split("\n").slice(-3).join(" ");
    throw new Error(`ffmpeg failed (${args.join(" ").slice(0, 120)}): ${msg.slice(0, 400)}`);
  }
}

// ---------- text ----------
const withoutEmoji = (t) => String(t).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu, "");
// "[five|5]" means: say "five", show "5".
const spoken = (line) => withoutEmoji(String(line).replace(/\[([^|\]]+)\|[^\]]+\]/g, "$1")).replace(/#[\w]+/g, "").replace(/\s+/g, " ").trim();

function wavSeconds(file) {
  const b = readFileSync(file);
  if (b.length < 44 || b.toString("ascii", 0, 4) !== "RIFF") throw new Error("not a WAV file: " + file);
  let byteRate = 0, dataSize = 0;
  for (let i = 12; i + 8 <= b.length - 8;) {
    const id = b.toString("ascii", i, i + 4), size = b.readUInt32LE(i + 4);
    if (id === "fmt ") byteRate = b.readUInt32LE(i + 16);
    else if (id === "data") { dataSize = size; break; }
    i += 8 + size + (size % 2);
  }
  if (!byteRate || !dataSize) throw new Error("WAV header unreadable: " + file);
  return +(dataSize / byteRate).toFixed(3);
}

// ---------- speech ----------
function speakLine(text, rawWav, voice, rate) {
  const txt = join(dirname(rawWav), "line.txt");
  writeFileSync(txt, text + "\n", "utf8");
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", TTS_PS,
      "-TextFile", txt, "-Out", rawWav, "-Voice", voice || "", "-Rate", String(rate || 0)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    throw new Error(`text-to-speech failed: ${String(e.stderr || e.message).trim().split("\n").slice(-2).join(" ").slice(0, 300)}`);
  }
  if (!existsSync(rawWav)) throw new Error("text-to-speech produced no file for: " + text.slice(0, 80));
}

// Windows SAPI fallback: pitch/speed disguise plus the configured chain.
function deepen(rawWav, outWav, dir, t) {
  const pitch = Number(t.pitch || 1), speed = Number(t.speed || 1);
  const eq = String(t.eq || "").trim();
  if (pitch === 1 && speed === 1 && !eq) {
    ff(["-y", "-i", rawWav, "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", outWav], dir);
    return;
  }
  const tempo = +(speed / pitch).toFixed(4);
  const af = [`asetrate=${Math.round(44100 * pitch)}`, "aresample=44100", `atempo=${tempo}`, eq].filter(Boolean).join(",");
  ff(["-y", "-i", rawWav, "-af", af, "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", outWav], dir);
}

// Neural voice: tight trim, then the configured EQ/compressor/level chain.
function polish(rawWav, outWav, dir, eq) {
  const trim = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse";
  const chain = [trim, "aresample=44100", String(eq || "").trim()].filter(Boolean).join(",");
  ff(["-y", "-i", rawWav, "-af", chain, "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", outWav], dir);
}

// ---------- timing ----------
const GAPS = { hook: 0.09, stakes: 0.13, escalate: 0.1, interrupt: 0.22, mechanism: 0.1, payoff: 0.26, twist: 0.24, loop: 0.12 };

// Word timings from the real spoken duration: longer words and punctuation take longer.
function wordTimings(text, speech) {
  const toks = String(text).split(/\s+/).filter(Boolean);
  if (!toks.length) return [];
  const weights = toks.map((t) => {
    const letters = t.replace(/[^\p{L}\p{N}]/gu, "").length;
    let w = Math.max(1, letters) + 1.2;
    if (/[,;:]$/.test(t)) w += 1.4;
    if (/[.!?]$/.test(t)) w += 2.6;
    return w;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return toks.map((t, i) => {
    const s = acc / total;
    acc += weights[i];
    return { w: t, s: +s.toFixed(4), e: +(acc / total).toFixed(4) };
  });
}

function inferBeats(lines) {
  const n = lines.length;
  return lines.map((_, i) => {
    if (i === 0) return "hook";
    if (i === 1) return "stakes";
    if (i === n - 1) return "loop";
    if (i === n - 2) return "twist";
    if (i === n - 3) return "payoff";
    if (i === Math.max(3, Math.round(n * 0.45))) return "interrupt";
    return i > n - 6 ? "mechanism" : "escalate";
  });
}

// Cut points land on word boundaries, so a cut feels like an edit, not a glitch.
function cutPoints(words, seconds) {
  const targets = seconds >= 3.8 ? [0.36, 0.7] : seconds >= 2.4 ? [0.55] : [];
  return targets.map((t) => {
    let best = words[0] ? words[0].e : t, bestD = 9;
    for (const w of words) {
      const d = Math.abs(w.e - t);
      if (d < bestD && w.e > 0.18 && w.e < 0.9) { bestD = d; best = w.e; }
    }
    return best;
  });
}

// ---------- frames ----------
async function shoot(html, scenes, outDirs, { width, height, sampleFps, log }) {
  const { chromium } = await import("playwright");
  let browser;
  try { browser = await chromium.launch({ channel: "chrome", headless: true }); }
  catch { browser = await chromium.launch({ headless: true }); }
  const total = scenes.reduce((a, s) => a + s.seconds, 0) || 1;
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(() => {});
    if (!(await page.evaluate(() => typeof window.__seek === "function"))) throw new Error("scene: __seek missing");
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      const dur = s.seconds;
      const n = Math.max(2, Math.round(dur * sampleFps));
      mkdirSync(outDirs[i], { recursive: true });
      for (let f = 0; f < n; f++) {
        const t = f / sampleFps;
        await page.evaluate(([idx, time, d, gt, tt]) => window.__seek(idx, time, d, gt, tt), [i, t, dur, s.start + t, total]);
        await page.screenshot({ path: join(outDirs[i], `f-${String(f).padStart(4, "0")}.png`), clip: { x: 0, y: 0, width, height } });
      }
      log(`render: shot ${i + 1}/${scenes.length} drawn (${dur.toFixed(2)}s, ${n} frames, ${s.layout})`);
    }
  } finally { await browser.close().catch(() => {}); }
}

// A licensed track from assets/music/<mood>/ wins over the synth bed.
function customTrack(mood, seconds, dir) {
  const base = join(ROOT, "assets", "music", mood);
  if (!existsSync(base)) return null;
  const file = readdirSync(base).find((f) => /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f));
  if (!file) return null;
  const wav = join(dir, "music-custom.wav");
  ff(["-y", "-stream_loop", "-1", "-i", join(base, file), "-t", String(seconds), "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", wav], dir);
  const decoded = readWav(wav);
  const left = new Float32Array(decoded.samples.length);
  // readWav folds stereo to mono; decode once more properly for stereo width
  const raw = readFileSync(wav);
  let off = -1;
  for (let i = 12; i + 8 <= raw.length - 8;) {
    const id = raw.toString("ascii", i, i + 4), size = raw.readUInt32LE(i + 4);
    if (id === "data") { off = i + 8; break; }
    i += 8 + size + (size % 2);
  }
  const frames = off > 0 ? Math.floor((raw.length - off) / 4) : 0;
  const right = new Float32Array(frames || left.length);
  for (let i = 0; i < left.length; i++) left[i] = decoded.samples[i];
  for (let i = 0; i < frames; i++) {
    right[i] = raw.readInt16LE(off + i * 4 + 2) / 32768;
    left[i] = raw.readInt16LE(off + i * 4) / 32768;
  }
  return { left, right, rate: decoded.rate };
}

// ---------- public ----------
export const isInRepo = (s) => s.renderer !== "tech-shorts";

export async function renderEpisode({ episode, slug, title, lines, channel, style, look, genre, beats, log = () => {} }) {
  const c = cfg().video || {};
  const audioCfg = c.audio || {};
  const [width, height] = String(c.size || "1080x1920").split("x").map(Number);
  const fps = Number(c.fps || 30);
  const sampleFps = Number(c.sampleFps || fps);
  const crf = Number(c.crf || 18);
  const dir = join(DATA, "render", episode);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  for (const d of ["audio", "frames", "segments"]) mkdirSync(join(dir, d), { recursive: true });

  await ffmpegPath();
  if (!existsSync(ffmpegBin) && ffmpegBin !== "ffmpeg") throw new Error("ffmpeg not found: " + ffmpegBin);

  const t = c.tts || {};
  const engine = String(t.engine || "sapi").toLowerCase();
  const kokoro = t.kokoro || {};
  const sapi = t.sapi || t;
  const voice = (genre && genre.voice) || kokoro.voice || sapi.voice || "";

  // 1. speech per line
  const speechSecs = [];
  const speechFiles = [];
  for (let i = 0; i < lines.length; i++) {
    const say = spoken(lines[i]);
    const raw = join(dir, "audio", `raw-${String(i).padStart(2, "0")}.wav`);
    const wav = join(dir, "audio", `line-${String(i).padStart(2, "0")}.wav`);
    let seconds = 0.7;
    if (say && engine === "kokoro") {
      const { kokoroAudio, writeWavSamples } = await import("./tts-kokoro.mjs");
      const a = await kokoroAudio(say, { voice, speed: kokoro.speed, model: kokoro.model, dtype: kokoro.dtype, device: kokoro.device, log });
      writeWavSamples(raw, a.samples, a.rate);
      polish(raw, wav, dir, kokoro.eq);
      seconds = wavSeconds(wav);
    } else if (say) {
      speakLine(say, raw, sapi.voice || "", sapi.rate || 0);
      deepen(raw, wav, dir, sapi);
      seconds = wavSeconds(wav);
    } else {
      ff(["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "0.7", "-c:a", "pcm_s16le", wav], dir);
      seconds = 0.7;
    }
    speechFiles.push(wav);
    speechSecs.push(seconds);
    log(`render: line ${i + 1}/${lines.length} spoken (${seconds.toFixed(2)}s)`);
  }

  // 2. shot plan (durations snapped to whole frames so audio and video cannot drift)
  const beatList = Array.isArray(beats) && beats.length ? beats : inferBeats(lines);
  const scenes = [];
  let cursor = 0, prevKind = null;
  for (let i = 0; i < lines.length; i++) {
    const text = writtenText(lines[i]);
    const beat = beatList[i] || "escalate";
    const kind = sceneKind(lines[i], prevKind);
    prevKind = kind;
    const lead = i === 0 ? 0.14 : 0.05;
    const tail = GAPS[beat] ?? 0.1;
    const frames = Math.max(2, Math.round((lead + speechSecs[i] + tail) * sampleFps));
    const seconds = frames / sampleFps;
    const words = wordTimings(text, speechSecs[i]).map((w) => ({
      ...w,
      s: Math.min(1, (lead + w.s * speechSecs[i]) / seconds),
      e: Math.min(1, (lead + w.e * speechSecs[i]) / seconds),
    }));
    scenes.push({
      index: i, line: lines[i], text, kind, beat,
      layout: pickLayout(lines[i], beat, kind),
      words, cuts: cutPoints(words, seconds),
      lead, speech: speechSecs[i], seconds, start: +cursor.toFixed(3),
    });
    cursor += seconds;
  }
  const total = +cursor.toFixed(3);

  // 3. draw the frames
  const html = pageHtml({ scenes, channel: channel || cfg().channel, episode, look: look || (style && style.look) || "neon-noir" });
  const frameDirs = scenes.map((s) => join(dir, "frames", `line-${String(s.index).padStart(2, "0")}`));
  await shoot(html, scenes, frameDirs, { width, height, sampleFps, log });

  // 4. video-only segments, then concat
  const segs = [];
  for (const s of scenes) {
    const seg = `segments/seg-${String(s.index).padStart(2, "0")}.mp4`;
    ff(["-y", "-framerate", String(sampleFps), "-i", join("frames", `line-${String(s.index).padStart(2, "0")}`, "f-%04d.png"),
      "-vf", `scale=${width}:${height},format=yuv420p`,
      "-c:v", "libx264", "-preset", "medium", "-crf", String(crf), "-profile:v", "high", "-level", "4.1",
      "-r", String(fps), "-g", String(fps * 2), "-movflags", "+faststart", seg], dir);
    segs.push(seg);
  }
  writeFileSync(join(dir, "segments", "list.txt"), segs.map((s) => `file '${s.replace(/^segments\//, "")}'`).join("\n") + "\n");
  const silent = join(dir, "silent.mp4");
  ff(["-y", "-f", "concat", "-safe", "0", "-i", "segments/list.txt", "-c", "copy", silent], dir);

  // 5. soundtrack
  const mood = moodFor(audioCfg.music && audioCfg.music.mood === "auto" ? (genre && genre.mood) : (audioCfg.music && audioCfg.music.mood), "curious");
  const rate = Number(audioCfg.rate || 44100);
  const voiceClips = scenes.map((s) => ({ samples: readWav(speechFiles[s.index]).samples, at: s.start + s.lead }));
  let music = null;
  const musicOn = !audioCfg.music || audioCfg.music.enabled !== false;
  if (musicOn) {
    log(`render: music bed (${mood})`);
    music = customTrack(mood, total + 0.3, dir) || musicBed({ seconds: total + 0.3, mood, bpm: (audioCfg.music && audioCfg.music.bpm) || 0, seed: 7 + scenes.length });
  }

  const sfx = [];
  const sfxOn = !audioCfg.sfx || audioCfg.sfx.enabled !== false;
  if (sfxOn) {
    const g = audioCfg.sfx || {};
    const whoosh = makeSfx("whoosh"), impact = makeSfx("impact"), riser = makeSfx("riser"), drop = makeSfx("drop"), shimmer = makeSfx("shimmer");
    scenes.forEach((s, i) => {
      if (i > 0) sfx.push({ samples: whoosh, at: Math.max(0, s.start - 0.16), gain: g.whoosh ?? 0.3, pan: i % 2 ? 0.25 : -0.25 });
      for (const cut of s.cuts) sfx.push({ samples: whoosh, at: s.start + cut * s.seconds - 0.12, gain: (g.whoosh ?? 0.3) * 0.6, pan: i % 2 ? -0.2 : 0.2 });
      if (s.beat === "payoff" || s.beat === "twist") {
        const loud = s.words.find((w) => /\d|never|nobody|dead|fake|lie|banned|illegal|secret/i.test(w.w)) || s.words[0];
        const at = s.start + (loud ? loud.s * s.seconds : s.lead);
        sfx.push({ samples: impact, at, gain: g.impact ?? 0.34 });
      }
      if (s.beat === "payoff") {
        sfx.push({ samples: riser, at: Math.max(0, s.start - 2.1), gain: g.riser ?? 0.22 });
        sfx.push({ samples: drop, at: s.start, gain: g.drop ?? 0.3 });
      }
      if (i === scenes.length - 1) sfx.push({ samples: shimmer, at: s.start + 0.1, gain: 0.16 });
    });
  }

  const mixed = buildMix({
    seconds: total, rate, voice: voiceClips, music, sfx,
    musicGain: (audioCfg.music && audioCfg.music.gain) || 0,
    duck: (audioCfg.music && audioCfg.music.duck) || 0.7,
    targetPeak: 0.89,
  });
  const master = join(dir, "master.wav");
  writeWavStereo(master, mixed.left, mixed.right, rate);
  log(`render: soundtrack mixed (voice + ${music ? "music" : "no music"} + ${sfx.length} sfx, peak ${(mixed.peak).toFixed(2)})`);

  // 6. mux + loudness normalise
  const outName = `${episode}-${slug || "short"}.mp4`;
  const outDir = join(DATA, "videos");
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, outName);
  const m = audioCfg.master || {};
  ff(["-y", "-i", silent, "-i", master,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "copy",
    "-af", `loudnorm=I=${m.lufs ?? -14}:TP=${m.peak ?? -1}:LRA=9`,
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-shortest", "-movflags", "+faststart", file], dir);

  const cover = join(outDir, `${episode}-cover.jpg`);
  const coverAt = Math.max(0.2, scenes[0].start + scenes[0].seconds * 0.5).toFixed(2);
  ff(["-y", "-ss", coverAt, "-i", file, "-frames:v", "1", "-q:v", "2", cover], dir);

  rmSync(join(dir, "frames"), { recursive: true, force: true });
  rmSync(join(dir, "audio"), { recursive: true, force: true });
  statSync(file);
  return {
    file, cover, seconds: total, dir, mood,
    timing: scenes.map((s) => ({ line: s.index, text: s.line, start: s.start, end: +(s.start + s.seconds).toFixed(3), seconds: s.seconds, beat: s.beat, layout: s.layout })),
  };
}

// Sanity check for stages after rendering: decodes, has video + stereo audio, right length.
export async function verifyRender(file, expectedSeconds) {
  file = resolve(file);
  await ffmpegPath();
  ff(["-v", "error", "-i", file, "-f", "null", "-"], dirname(file));
  let probe = "";
  try { probe = execFileSync(ffmpegBin, ["-hide_banner", "-i", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { probe = String(e.stdout || "") + String(e.stderr || ""); }
  const secs = (probe.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/) || []);
  const seconds = secs[1] ? (+secs[1]) * 3600 + (+secs[2]) * 60 + (+secs[3]) : null;
  const hasVideo = /Stream #\d+:\d+.*Video: h264/.test(probe);
  const hasAudio = /Stream #\d+:\d+.*Audio: aac/.test(probe);
  const stereo = /Audio: aac.*?stereo/.test(probe);
  const size = statSync(file).size;
  const problems = [];
  if (!hasVideo) problems.push("no H.264 video stream");
  if (!hasAudio) problems.push("no AAC audio stream");
  if (!stereo) problems.push("audio is not stereo");
  if (size < 100 * 1024) problems.push(`file is only ${(size / 1024).toFixed(0)} KB`);
  if (seconds != null && expectedSeconds && Math.abs(seconds - expectedSeconds) > 1.5)
    problems.push(`duration ${seconds.toFixed(1)}s vs planned ${expectedSeconds.toFixed(1)}s`);
  return { ok: !problems.length, problems, seconds, size };
}

export async function stillAt(file, seconds, outJpg) {
  file = resolve(file); outJpg = resolve(outJpg);
  await ffmpegPath();
  ff(["-y", "-ss", Math.max(0, seconds).toFixed(2), "-i", file, "-frames:v", "1", "-q:v", "2", outJpg], dirname(outJpg));
  return outJpg;
}
