// The mix bus: voice clips placed on a timeline, a ducked music bed, SFX on the cuts,
// then a soft limiter and peak normalisation. Everything stays in float until one
// mastered 16-bit stereo WAV goes to ffmpeg for AAC.
import { readFileSync, writeFileSync } from "node:fs";

const TAU = Math.PI * 2;

export function readWav(file) {
  const b = readFileSync(file);
  if (b.length < 44 || b.toString("ascii", 0, 4) !== "RIFF") throw new Error("not a WAV file: " + file);
  let fmt = null, dataOff = -1, dataSize = 0;
  for (let i = 12; i + 8 <= b.length - 8;) {
    const id = b.toString("ascii", i, i + 4), size = b.readUInt32LE(i + 4);
    if (id === "fmt ") {
      fmt = {
        format: b.readUInt16LE(i + 8),
        channels: b.readUInt16LE(i + 10),
        rate: b.readUInt32LE(i + 12),
        bits: b.readUInt16LE(i + 22),
      };
    } else if (id === "data") { dataOff = i + 8; dataSize = size; break; }
    i += 8 + size + (size % 2);
  }
  if (!fmt || dataOff < 0) throw new Error("WAV header unreadable: " + file);
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`unsupported WAV (${fmt.bits}-bit format ${fmt.format}): ` + file);
  const frames = Math.floor(dataSize / (2 * fmt.channels));
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let v = 0;
    for (let c = 0; c < fmt.channels; c++) v += b.readInt16LE(dataOff + (f * fmt.channels + c) * 2) / 32768;
    out[f] = v / fmt.channels;
  }
  return { samples: out, rate: fmt.rate, channels: fmt.channels };
}

export function writeWavStereo(file, left, right, rate) {
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), 46 + i * 4);
  }
  writeFileSync(file, buf);
  return file;
}

// Naive linear resample; only used when a track has an unexpected rate.
function resample(samples, from, to) {
  if (from === to) return samples;
  const n = Math.max(1, Math.round(samples.length * to / from));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to;
    const i0 = Math.floor(x), i1 = Math.min(samples.length - 1, i0 + 1), f = x - i0;
    out[i] = samples[i0] * (1 - f) + samples[i1] * f;
  }
  return out;
}

function addStereo(L, R, seg, at, gain, pan = 0, rate = 44100) {
  const start = Math.max(0, Math.round(at * rate));
  const gl = gain * (pan > 0 ? 1 - Math.min(0.9, pan) : 1);
  const gr = gain * (pan < 0 ? 1 + Math.max(-0.9, pan) : 1);
  for (let i = 0; i < seg.length && start + i < L.length; i++) {
    L[start + i] += seg[i] * gl;
    R[start + i] += seg[i] * gr;
  }
}

// voice: [{ samples, at }] in timeline seconds, already levelled per line.
// music: { left, right, rate } or null. sfx: [{ kind, samples, at, gain, pan }].
export function buildMix({ seconds, rate = 44100, voice = [], music = null, sfx = [], musicGain = 0.16, duck = 0.7, targetPeak = 0.89 }) {
  const n = Math.max(1, Math.ceil(seconds * rate) + Math.round(rate * 0.15));
  const L = new Float32Array(n), R = new Float32Array(n);
  const mono = new Float32Array(n); // voice envelope source

  for (const v of voice) {
    const seg = v.rate && v.rate !== rate ? resample(v.samples, v.rate, rate) : v.samples;
    const start = Math.max(0, Math.round((v.at || 0) * rate));
    for (let i = 0; i < seg.length && start + i < n; i++) {
      L[start + i] += seg[i];
      R[start + i] += seg[i];
      mono[start + i] += seg[i];
    }
  }

  // one-pole envelope of the voice, used to duck the bed
  const env = new Float32Array(n);
  const att = Math.exp(-1 / (rate * 0.004));
  const rel = Math.exp(-1 / (rate * 0.26));
  let e = 0;
  for (let i = 0; i < n; i++) {
    const target = Math.abs(mono[i]);
    const a = target > e ? att : rel;
    e = target + (e - target) * a;
    env[i] = e;
  }
  // normalise the envelope so quiet consonants do not fully open the bed
  let envPeak = 0;
  for (let i = 0; i < n; i++) if (env[i] > envPeak) envPeak = env[i];
  const inv = envPeak > 0.02 ? 1 / envPeak : 0;

  if (music && musicGain > 0) {
    const ml = music.rate && music.rate !== rate ? resample(music.left, music.rate, rate) : music.left;
    const mr = music.rate && music.rate !== rate ? resample(music.right, music.rate, rate) : music.right;
    const depth = Math.max(0, Math.min(0.95, duck));
    for (let i = 0; i < n && i < ml.length; i++) {
      const d = 1 - depth * Math.min(1, env[i] * inv * 3.2);
      L[i] += ml[i] * musicGain * d;
      R[i] += mr[i] * musicGain * d;
    }
  }

  for (const s of sfx) addStereo(L, R, s.samples, s.at, (s.gain ?? 0.3), s.pan ?? 0, rate);

  // gentle limiter, then peak normalise
  const drive = 1.18;
  const normTanh = Math.tanh(drive);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    L[i] = Math.tanh(L[i] * drive) / normTanh;
    R[i] = Math.tanh(R[i] * drive) / normTanh;
    const a = Math.abs(L[i]), b = Math.abs(R[i]);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  const g = peak > 0 ? Math.min(1.6, targetPeak / peak) : 1;
  for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
  return { left: L, right: R, peak: peak * g, seconds: n / rate };
}

export { TAU };
