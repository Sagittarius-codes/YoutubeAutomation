import { config } from "./config.ts";
import type { Wav } from "./audio.ts";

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

function kick(seconds = 0.5, decay = 7.2): Float32Array {
  const n = Math.floor(RATE * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const f = 40 + 110 * Math.exp(-t * 26);
    out[i] = Math.sin(TAU * f * t) * Math.exp(-t * decay);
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

function add(target: Float32Array, segment: Float32Array, at: number, gain: number): void {
  const start = Math.max(0, Math.round(at * RATE));
  for (let i = 0; i < segment.length && start + i < target.length; i++) target[start + i]! += segment[i]! * gain;
}

export type Bed = { left: Float32Array; right: Float32Array; rate: number; bpm: number };

/**
 * Synthesised music bed — no licensing, no downloads, deterministic per seed.
 *
 * A steady kick gives the edit a pulse to cut against; the pad and arpeggio carry mood.
 */
export function synthBed(seconds: number, mood: string, seed = 11): Bed {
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
    add(left, pad(chord.map((x) => hz(m.root + x)), bar * 0.99), t0, 0.1);

    // Kick on every beat keeps the visual cuts locked to the music.
    for (let q = 0; q < 4; q++) add(left, kick(0.42, 8.2), t0 + q * beat, 0.5);
    for (const s of lift ? [0, 4, 8, 12, 14] : [0, 6, 10]) {
      add(left, bass(hz(m.root + chord[0]! - 12), step * 2.1), t0 + s * step, 0.18);
    }
    if (b % 2 === 1 || lift) {
      const arp = [chord[1]! + 12, chord[2]! + 12, chord[3]! + 12, chord[2]! + 24];
      for (let s = 0; s < 8; s++) {
        add(left, pluck(hz(m.root + arp[s % arp.length]!)), t0 + s * (beat / 2), 0.05);
      }
    }
    if (rnd() < 0.4) add(left, kick(0.22, 9), t0 + 2 * step, 0.18);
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
  return { left, right, rate: RATE, bpm: m.bpm };
}

function noise(n: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.random() * 2 - 1;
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

export type Cue = "whoosh" | "hit" | "riser" | "drop" | "shimmer" | "tick";

/** Short SFX synthesised in-process so no external library is needed. */
export function cueAudio(cue: Cue): Float32Array {
  switch (cue) {
    case "whoosh": {
      const n = Math.floor(RATE * 0.5);
      const out = new Float32Array(n);
      let low = 0;
      let band = 0;
      for (let i = 0; i < n; i++) {
        const p = i / n;
        const f = 420 * Math.pow(3600 / 420, p);
        const fc = 2 * Math.sin((Math.PI * Math.min(Math.max(f, 20), RATE / 3)) / RATE);
        band = fc * (Math.random() * 2 - 1) + (1 - fc * 0.6) * band - fc * low;
        low += fc * band;
        const t = i / RATE;
        out[i] = band * Math.min(1, t / 0.09) * Math.exp(-t * 3.6);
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
      const out = new Float32Array(n);
      let low = 0;
      let band = 0;
      for (let i = 0; i < n; i++) {
        const p = i / n;
        const f = 220 * Math.pow(5200 / 220, p);
        const fc = 2 * Math.sin((Math.PI * Math.min(Math.max(f, 20), RATE / 3)) / RATE);
        band = fc * (Math.random() * 2 - 1) + (1 - fc * 0.45) * band - fc * low;
        low += fc * band;
        out[i] = band * Math.pow(p, 2.1);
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
  }
}

/** Mood inferred from the script's emotional arc, used to pick the bed. */
export function moodFor(kind: string): string {
  if (kind === "uplift" || kind === "epic") return kind;
  if (kind === "dark") return "dark";
  return "curious";
}

export function musicGain(): number {
  return config().audio.music_gain;
}

export type { Wav };
