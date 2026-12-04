import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { LIBRARY_DIR, RENDER_DIR } from "../core/config.ts";
import { readWav, writeWavStereo } from "../audio/mix.ts";

export type MusicTrack = {
  id: string;
  file: string;
  mood: string;
  bpm: number;
  key?: string;
  duration: number;
  source: string;
  license: string;
  source_url: string;
  attribution_required: boolean;
  loop_friendly: boolean;
};

export type MusicIndex = { tracks: MusicTrack[] };

export function loadMusicLibrary(): MusicTrack[] {
  const indexFile = path.join(LIBRARY_DIR, "music", "music.json");
  if (!existsSync(indexFile)) return [];
  const parsed = JSON.parse(readFileSync(indexFile, "utf8")) as MusicIndex;
  return parsed.tracks ?? [];
}

/** Picks a licensed track not used recently, or null when the library is empty. */
export function pickMusicTrack(moods: string[], usedRecently: string[]): MusicTrack | null {
  const tracks = loadMusicLibrary().filter((track) => moods.includes(track.mood) && !usedRecently.includes(track.id));
  if (!tracks.length) return null;
  return tracks[Math.floor(Math.random() * tracks.length)]!;
}

export function trackAudio(track: MusicTrack, seconds: number) {
  const file = path.join(LIBRARY_DIR, "music", track.file);
  const wav = readWav(file);
  const need = Math.ceil((seconds + 0.4) * wav.rate);
  const left = new Float32Array(need);
  const right = new Float32Array(need);
  for (let i = 0; i < need && i < wav.samples.length; i++) {
    left[i] = wav.samples[i]!;
    right[i] = wav.samples[i]!;
  }
  const fadeIn = Math.floor(wav.rate * 0.3);
  const fadeOut = Math.floor(wav.rate * 0.8);
  for (let i = 0; i < need; i++) {
    let gain = 1;
    if (i < fadeIn) gain = i / fadeIn;
    if (i > need - fadeOut) gain = Math.min(gain, (need - i) / fadeOut);
    left[i]! *= gain;
    right[i]! *= gain;
  }
  return { left, right, rate: wav.rate };
}

const RATE = 44100;
const TAU = Math.PI * 2;

const MOODS: Record<string, { bpm: number; root: number; prog: number[][] }> = {
  dark: { bpm: 88, root: 45, prog: [[0, 3, 7, 10], [-2, 3, 5, 10], [5, 8, 12, 15], [3, 7, 10, 14]] },
  curious: { bpm: 100, root: 50, prog: [[0, 3, 7, 10], [5, 8, 12, 15], [-2, 3, 7, 10], [3, 7, 10, 14]] },
  uplift: { bpm: 104, root: 53, prog: [[0, 4, 7, 11], [5, 9, 12, 16], [-3, 4, 7, 12], [7, 11, 14, 17]] },
  epic: { bpm: 80, root: 41, prog: [[0, 3, 7, 12], [-4, 3, 5, 10], [5, 8, 12, 17], [3, 7, 12, 15]] },
};

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad(freqs: number[], seconds: number): Float32Array {
  const n = Math.floor(RATE * seconds);
  const out = new Float32Array(n);
  const phases = freqs.flatMap(() => [0, 0, 0]);
  let lp = 0;
  const a = Math.exp((-TAU * 850) / RATE);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    let v = 0;
    for (let k = 0; k < freqs.length; k++) {
      for (let d = 0; d < 3; d++) {
        const idx = k * 3 + d;
        phases[idx]! += (freqs[k]! * (1 + (d - 1) * 0.006)) / RATE;
        v += 2 * (phases[idx]! - Math.floor(phases[idx]! + 0.5));
      }
    }
    v /= freqs.length * 3;
    lp = v * (1 - a) + lp * a;
    const env = Math.min(1, t / 0.5) * Math.min(1, Math.max(0, (seconds - t) / 0.55));
    out[i] = lp * env;
  }
  return out;
}

function bass(freq: number, seconds: number): Float32Array {
  const n = Math.floor(RATE * seconds);
  const out = new Float32Array(n);
  let phase = 0;
  let lp = 0;
  const a = Math.exp((-TAU * Math.min(620, Math.max(90, freq * 4.5))) / RATE);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    phase += freq / RATE;
    const saw = 2 * (phase - Math.floor(phase + 0.5));
    const raw = saw * 0.55 + Math.sin(TAU * phase) * 0.6;
    lp = raw * (1 - a) + lp * a;
    out[i] = lp * Math.min(1, t / 0.012) * Math.exp(-t * 1.6);
  }
  return out;
}

function pulse(freq: number, seconds: number, decay: number): Float32Array {
  const n = Math.floor(RATE * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const f = 40 + 110 * Math.exp(-t * 26);
    out[i] = Math.sin(TAU * f * t) * Math.exp(-t * decay) + (i < 90 ? (Math.random() * 2 - 1) * Math.exp(-t * 220) * 0.4 : 0);
  }
  return out;
}

function pluck(freq: number, seconds = 0.4): Float32Array {
  const n = Math.floor(RATE * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    out[i] = (Math.sin(TAU * freq * t) * 0.7 + Math.sin(TAU * freq * 2.01 * t) * 0.3) * Math.exp(-t * 9) * (1 - Math.exp(-t * 300));
  }
  return out;
}

function add(target: Float32Array, segment: Float32Array, at: number, gain: number, pan = 0) {
  const start = Math.max(0, Math.round(at * RATE));
  const gl = gain * (pan > 0 ? 1 - pan * 0.6 : 1);
  const gr = gain * (pan < 0 ? 1 + pan * 0.6 : 1);
  for (let i = 0; i < segment.length && start + i < target.length; i++) target[start + i]! += segment[i]! * gl;
  void gr;
}

/** Synthesised CC0 bed used when the licensed library has no track for the mood. */
export function synthBed(seconds: number, mood: string, seed = 11) {
  const m = MOODS[mood] ?? MOODS.dark!;
  const beat = 60 / m.bpm;
  const bar = beat * 4;
  const step = beat / 4;
  const total = Math.floor((seconds + 0.6) * RATE);
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bars = Math.ceil(seconds / bar) + 1;
  const rnd = mulberry32(seed);
  const liftAt = Math.floor(bars * 0.66);

  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    const chord = m.prog[b % m.prog.length]!;
    const lift = b >= liftAt;
    add(left, pad(chord.map((x) => hz(m.root + x)), bar * 0.99), t0, 0.11);

    for (const s of lift ? [0, 4, 8, 12, 14] : [0, 6, 10]) {
      add(left, pulse(0.5, 0.5, 7.2), t0 + s * step, lift ? 0.85 : 0.7);
      add(left, bass(hz(m.root + chord[0]! - 12), step * 2.1), t0 + s * step, 0.2);
    }
    if (b % 2 === 1 || lift) {
      const arp = [chord[1]! + 12, chord[2]! + 12, chord[3]! + 12, chord[2]! + 24];
      for (let s = 0; s < 8; s++) {
        add(left, pluck(hz(m.root + arp[s % arp.length]!)), t0 + s * (beat / 2), 0.06, s % 2 ? 0.28 : -0.28);
      }
    }
    if (rnd() < 0.4) add(left, pulse(0.22, 0.22, 8), t0 + 2 * step, 0.25);
  }

  for (let i = 0; i < total; i++) {
    const delay = Math.floor(RATE * 0.012);
    right[i] = left[i]! * 0.96 + (i > delay ? left[i - delay]! * 0.04 : 0);
  }

  const fadeIn = Math.floor(RATE * 0.4);
  const fadeOut = Math.floor(RATE * 0.9);
  for (let i = 0; i < total; i++) {
    let g = 1;
    if (i < fadeIn) g = i / fadeIn;
    if (i > total - fadeOut) g = Math.min(g, (total - i) / fadeOut);
    left[i]! *= g;
    right[i]! *= g;
  }
  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(left[i]!), Math.abs(right[i]!));
  const norm = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < total; i++) {
    left[i]! *= norm;
    right[i]! *= norm;
  }
  return { left, right, rate: RATE };
}

/** Resolves music for a video: licensed track if available, otherwise a synth bed. */
export function resolveMusic(moods: string[], seconds: number, usedRecently: string[], outFile: string, preferredId?: string) {
  const track = pickMusicTrack(moods, usedRecently);
  if (track) {
    const audio = trackAudio(track, seconds);
    return { audio, trackId: track.id, attribution: track.attribution_required ? `${track.source} - ${track.license}` : "", license: track.license };
  }
  const audio = synthBed(seconds, moods[0] ?? "curious", 7);
  void outFile;
  // Keep the per-video synthetic id so the variation rule sees distinct tracks.
  const trackId = preferredId?.startsWith("synth:") ? preferredId : `synth:${moods[0] ?? "curious"}`;
  return { audio, trackId, attribution: "", license: "CC0 (generated in-house)" };
}

export function writeMusicBed(file: string, seconds: number, mood: string) {
  const bed = synthBed(seconds, mood);
  return writeWavStereo(file, bed.left, bed.right, bed.rate);
}

export { RENDER_DIR };
