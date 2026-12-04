import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { LIBRARY_DIR } from "../core/config.ts";
import { readWav } from "../audio/mix.ts";

const RATE = 44100;
const TAU = Math.PI * 2;

type SfxEntry = { id: string; cue: string; file: string; source: string; license: string; source_url?: string };
type SfxIndex = { effects: SfxEntry[] };

export function loadSfxLibrary(): SfxEntry[] {
  const file = path.join(LIBRARY_DIR, "sfx", "sfx.json");
  if (!existsSync(file)) return [];
  return (JSON.parse(readFileSync(file, "utf8")) as SfxIndex).effects ?? [];
}

function noise(n: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.random() * 2 - 1;
  return out;
}

function sweep(src: Float32Array, fromHz: number, toHz: number, q = 1.2): Float32Array {
  const out = new Float32Array(src.length);
  let low = 0;
  let band = 0;
  for (let i = 0; i < src.length; i++) {
    if (i % 32 === 0) {
      const p = i / src.length;
      const f = fromHz * Math.pow(toHz / fromHz, p);
      const fc = 2 * Math.sin((Math.PI * Math.min(Math.max(f, 20), RATE / 3)) / RATE);
      const damp = 1 / q;
      band = fc * src[i]! + (1 - fc * damp) * band - fc * low;
      low += fc * band;
    }
    out[i] = band;
  }
  return out;
}

function normalise(raw: Float32Array): Float32Array {
  let peak = 0;
  for (let i = 0; i < raw.length; i++) peak = Math.max(peak, Math.abs(raw[i]!));
  if (!peak) return raw;
  const gain = 0.9 / peak;
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw[i]! * gain;
  return out;
}

function synth(cue: string): Float32Array {
  switch (cue) {
    case "whoosh": {
      const src = noise(Math.floor(RATE * 0.5));
      const swept = sweep(src, 420, 3600, 1.6);
      const back = sweep(src, 3600, 700, 1.1);
      const out = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) {
        const t = i / RATE;
        const mix = i < src.length / 2 ? swept[i]! : back[i]!;
        out[i] = mix * Math.min(1, t / 0.09) * Math.exp(-t * 3.6) * 0.9;
      }
      return normalise(out);
    }
    case "hit": {
      const n = Math.floor(RATE * 0.8);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        const f = 36 + 105 * Math.exp(-t * 22);
        out[i] = Math.sin(TAU * f * t) * Math.exp(-t * 5.2) + (i < 260 ? (Math.random() * 2 - 1) * Math.exp(-t * 190) * 0.6 : 0);
      }
      return normalise(out);
    }
    case "riser": {
      const n = Math.floor(RATE * 2.2);
      const swept = sweep(noise(n), 220, 5200, 2.2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = i / n;
        out[i] = swept[i]! * Math.pow(p, 2.1);
      }
      return normalise(out);
    }
    case "drop": {
      const n = Math.floor(RATE * 1.2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        const f = 34 + 150 * Math.exp(-t * 7);
        out[i] = Math.tanh(Math.sin(TAU * f * t) * 2.2) * Math.exp(-t * 2.2);
      }
      return normalise(out);
    }
    case "shimmer": {
      const n = Math.floor(RATE * 1.1);
      const out = new Float32Array(n);
      const freqs = [1568, 2093, 2637, 3136];
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        let v = 0;
        for (let k = 0; k < freqs.length; k++) v += Math.sin(TAU * freqs[k]! * t + k) / (k + 2);
        out[i] = v * Math.exp(-t * 4.2) * 0.3;
      }
      return normalise(out);
    }
    case "tick": {
      const n = Math.floor(RATE * 0.07);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        out[i] = (Math.random() * 2 - 1) * Math.exp(-t * 420) * 0.7 + Math.sin(TAU * 1400 * t) * Math.exp(-t * 120) * 0.3;
      }
      return normalise(out);
    }
    default:
      return new Float32Array(Math.floor(RATE * 0.05));
  }
}

const cache = new Map<string, Float32Array>();

export function cueAudio(cue: string): Float32Array {
  const cached = cache.get(cue);
  if (cached) return cached;
  const entry = loadSfxLibrary().find((item) => item.cue === cue);
  let samples: Float32Array;
  if (entry) {
    const wav = readWav(path.join(LIBRARY_DIR, "sfx", entry.file));
    samples = wav.samples;
  } else {
    samples = synth(cue);
  }
  cache.set(cue, samples);
  return samples;
}

export function sfxLicense(cue: string): { source: string; license: string } {
  const entry = loadSfxLibrary().find((item) => item.cue === cue);
  return entry ? { source: entry.source, license: entry.license } : { source: "generated in-house", license: "CC0" };
}
