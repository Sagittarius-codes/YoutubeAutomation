// Music and sound effects, synthesised from scratch in Node (no downloads, no licences).
// A 30-second bed is a few loops of drums, sub bass, a pad and an arp, chosen by mood.
// The mix step ducks it under the voice and masters the result, so the bed never fights
// the narration. Drop licensed tracks in assets/music/<mood>/ to override the synth.

const RATE = 44100;
const TAU = Math.PI * 2;

const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- moods ----------
const MOODS = {
  dark: {
    bpm: 88, root: 45,
    prog: [[0, 3, 7, 10], [-2, 3, 5, 10], [5, 8, 12, 15], [3, 7, 10, 14]],
    drums: "trap", pad: 0.1, bass: 0.24, arp: 0.05, bright: 0.55,
  },
  curious: {
    bpm: 100, root: 50,
    prog: [[0, 3, 7, 10], [5, 8, 12, 15], [-2, 3, 7, 10], [3, 7, 10, 14]],
    drums: "light", pad: 0.11, bass: 0.22, arp: 0.075, bright: 0.75,
  },
  uplift: {
    bpm: 104, root: 53,
    prog: [[0, 4, 7, 11], [5, 9, 12, 16], [-3, 4, 7, 12], [7, 11, 14, 17]],
    drums: "pop", pad: 0.1, bass: 0.22, arp: 0.08, bright: 0.9,
  },
  epic: {
    bpm: 80, root: 41,
    prog: [[0, 3, 7, 12], [-4, 3, 5, 10], [5, 8, 12, 17], [3, 7, 12, 15]],
    drums: "boom", pad: 0.13, bass: 0.26, arp: 0.045, bright: 0.45,
  },
};

// ---------- voices (each returns a mono Float32Array segment) ----------
function kick(seconds = 0.5, rnd = Math.random) {
  const n = Math.floor(RATE * seconds), out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const f = 46 + 120 * Math.exp(-t * 30);
    phase += f / RATE;
    const amp = Math.exp(-t * 7.2);
    out[i] = Math.sin(TAU * phase) * amp + (i < 90 ? (rnd() * 2 - 1) * Math.exp(-t * 240) * 0.45 : 0);
  }
  return out;
}

function snare(rnd = Math.random) {
  const n = Math.floor(RATE * 0.24), out = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const noise = rnd() * 2 - 1;
    const hp = noise - prev * 0.72; prev = noise;
    out[i] = hp * Math.exp(-t * 22) * 0.55 + Math.sin(TAU * 186 * t) * Math.exp(-t * 34) * 0.35;
  }
  return out;
}

function hat(open = false, rnd = Math.random) {
  const n = Math.floor(RATE * (open ? 0.22 : 0.055)), out = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const noise = rnd() * 2 - 1;
    const hp = noise - prev; prev = noise;
    out[i] = hp * Math.exp(-t * (open ? 16 : 70)) * 0.32;
  }
  return out;
}

function subBoom() {
  const n = Math.floor(RATE * 1.1), out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const f = 38 + 70 * Math.exp(-t * 12);
    phase += f / RATE;
    out[i] = Math.sin(TAU * phase) * Math.exp(-t * 2.6);
  }
  return out;
}

function bassNote(freq, seconds) {
  const n = Math.floor(RATE * seconds), out = new Float32Array(n);
  let phase = 0, lp = 0;
  const cutoff = clamp(freq * 4.5, 90, 620);
  const a = Math.exp(-TAU * cutoff / RATE);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    phase += freq / RATE;
    const saw = 2 * (phase - Math.floor(phase + 0.5));
    const sub = Math.sin(TAU * phase);
    const raw = saw * 0.55 + sub * 0.6;
    lp = raw * (1 - a) + lp * a;
    const env = Math.min(1, t / 0.012) * Math.exp(-t * 1.6);
    out[i] = lp * env;
  }
  return out;
}

function padChord(freqs, seconds) {
  const n = Math.floor(RATE * seconds), out = new Float32Array(n);
  const phases = freqs.flatMap(() => [0, 0, 0]);
  let lp = 0;
  const a = Math.exp(-TAU * 850 / RATE);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    let v = 0;
    for (let k = 0; k < freqs.length; k++) {
      for (let d = 0; d < 3; d++) {
        const detune = 1 + (d - 1) * 0.006;
        const idx = k * 3 + d;
        phases[idx] += (freqs[k] * detune) / RATE;
        v += 2 * (phases[idx] - Math.floor(phases[idx] + 0.5));
      }
    }
    v /= freqs.length * 3;
    lp = v * (1 - a) + lp * a;
    const env = Math.min(1, t / 0.5) * Math.min(1, Math.max(0, (seconds - t) / 0.55));
    out[i] = lp * env;
  }
  return out;
}

function pluck(freq, seconds = 0.42) {
  const n = Math.floor(RATE * seconds), out = new Float32Array(n);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    p1 += freq / RATE; p2 += (freq * 2.01) / RATE;
    const env = Math.exp(-t * 9);
    out[i] = (Math.sin(TAU * p1) * 0.7 + Math.sin(TAU * p2) * 0.3) * env * (1 - Math.exp(-t * 300));
  }
  return out;
}

// ---------- sfx ----------
function svf(input, fromHz, toHz, q = 1.2) {
  const out = new Float32Array(input.length);
  let low = 0, band = 0;
  for (let i = 0; i < input.length; i++) {
    if (i % 32 === 0) {
      const p = i / input.length;
      const f = fromHz * Math.pow(toHz / fromHz, p);
      const fc = 2 * Math.sin(Math.PI * clamp(f, 20, RATE / 3) / RATE);
      const damp = 1 / q;
      band = fc * input[i] + (1 - fc * damp) * band - fc * low;
      low += fc * band;
    }
    out[i] = band;
  }
  return out;
}

function noise(n, rnd) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = rnd() * 2 - 1;
  return out;
}

function makeSfxRaw(kind, { seed = 5 } = {}) {
  const rnd = mulberry32(seed);
  switch (kind) {
    case "whoosh": {
      const n = Math.floor(RATE * 0.5);
      const src = noise(n, rnd);
      const swept = svf(src, 420, 3600, 1.6);
      const back = svf(src, 3600, 700, 1.1);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        const mix = i < n / 2 ? swept[i] : back[i];
        const env = Math.min(1, t / 0.09) * Math.exp(-t * 3.6);
        out[i] = mix * env * 0.9;
      }
      return out;
    }
    case "impact": {
      const n = Math.floor(RATE * 0.8);
      const out = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        const f = 36 + 105 * Math.exp(-t * 22);
        phase += f / RATE;
        const body = Math.sin(TAU * phase) * Math.exp(-t * 5.2);
        const crack = i < 260 ? (rnd() * 2 - 1) * Math.exp(-t * 190) * 0.6 : 0;
        out[i] = body + crack;
      }
      return out;
    }
    case "riser": {
      const n = Math.floor(RATE * 2.2);
      const src = noise(n, rnd);
      const swept = svf(src, 220, 5200, 2.2);
      const out = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / RATE, p = i / n;
        phase += (160 + 900 * p * p) / RATE;
        const sweepSine = Math.sin(TAU * phase) * 0.18;
        const env = Math.pow(p, 2.1);
        out[i] = (swept[i] * 0.8 + sweepSine) * env;
      }
      return out;
    }
    case "drop": {
      const n = Math.floor(RATE * 1.2);
      const out = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        const f = 34 + 150 * Math.exp(-t * 7);
        phase += f / RATE;
        const v = Math.tanh(Math.sin(TAU * phase) * 2.2) * Math.exp(-t * 2.2);
        out[i] = v;
      }
      return out;
    }
    case "shimmer": {
      const n = Math.floor(RATE * 1.1);
      const out = new Float32Array(n);
      const freqs = [1568, 2093, 2637, 3136];
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        let v = 0;
        for (let k = 0; k < freqs.length; k++) v += Math.sin(TAU * freqs[k] * t + k) / (k + 2);
        out[i] = v * Math.exp(-t * 4.2) * 0.3;
      }
      return out;
    }
    case "tick": {
      const n = Math.floor(RATE * 0.07);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / RATE;
        out[i] = (rnd() * 2 - 1) * Math.exp(-t * 420) * 0.7 + Math.sin(TAU * 1400 * t) * Math.exp(-t * 120) * 0.3;
      }
      return out;
    }
    default: {
      return new Float32Array(Math.floor(RATE * 0.1));
    }
  }
}

// Every effect is normalised to the same peak, so the per-kind gains in config.json are
// the only thing deciding how loud a whoosh is next to an impact.
export function makeSfx(kind, opts = {}) {
  const raw = makeSfxRaw(kind, opts);
  let peak = 0;
  for (let i = 0; i < raw.length; i++) peak = Math.max(peak, Math.abs(raw[i]));
  if (!peak) return raw;
  const g = 0.9 / peak, out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw[i] * g;
  return out;
}

// ---------- the bed ----------
// Returns { left, right, rate } for `seconds` of music in the given mood.
export function musicBed({ seconds, mood = "dark", bpm, seed = 11 }) {
  const m = MOODS[mood] || MOODS.dark;
  const beat = 60 / Math.max(60, bpm || m.bpm);
  const bar = beat * 4;
  const step = beat / 4;
  const total = Math.floor((seconds + 0.6) * RATE);
  const L = new Float32Array(total), R = new Float32Array(total);
  const rnd = mulberry32(seed);
  const bars = Math.ceil(seconds / bar) + 1;
  const liftAt = Math.floor(bars * 0.66);

  const add = (seg, at, gain, pan = 0) => {
    const start = Math.max(0, Math.round(at * RATE));
    const gl = gain * (pan > 0 ? 1 - pan * 0.6 : 1);
    const gr = gain * (pan < 0 ? 1 + pan * 0.6 : 1);
    for (let i = 0; i < seg.length && start + i < total; i++) {
      const v = seg[i];
      L[start + i] += v * gl;
      R[start + i] += v * gr;
    }
  };

  const drums = m.drums;
  const kickSteps = drums === "pop" ? [0, 4, 8, 12] : drums === "boom" ? [0, 7] : drums === "trap" ? [0, 6, 10] : [0, 10];
  const snareSteps = drums === "pop" ? [4, 12] : [8];
  const hatEvery = drums === "boom" ? 4 : 2;

  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    const chord = m.prog[b % m.prog.length];
    const lift = b >= liftAt;

    add(padChord(chord.map((x) => hz(m.root + x)), bar * 0.99), t0, m.pad);
    if (drums === "boom" || b % 4 === 0) add(subBoom(), t0, drums === "boom" ? 0.5 : 0.28);

    for (const s of kickSteps) {
      add(kick(0.5, rnd), t0 + s * step, lift ? 0.95 : 0.8);
      // bass locks to the kick
      const note = chord[0] - 12 + (s % 8 === 6 ? 12 : 0);
      add(bassNote(hz(m.root + note), step * 2.1), t0 + s * step, m.bass);
    }
    if (lift) {
      for (const s of [14]) add(kick(0.35, rnd), t0 + s * step, 0.55);
      add(bassNote(hz(m.root + chord[0]), step * 2), t0 + 14 * step, m.bass * 0.8);
    }
    for (const s of snareSteps) add(snare(rnd), t0 + s * step, drums === "pop" ? 0.34 : 0.4);

    for (let s = 0; s < 16; s += hatEvery) {
      if (rnd() < 0.12 && !lift) continue;
      const open = s === 14 && lift;
      add(hat(open, rnd), t0 + s * step, (open ? 0.2 : 0.17) * (1 + (s % 4 === 0 ? 0.25 : 0)));
    }
    if (lift && rnd() < 0.65) {
      for (const s of [7, 11, 15]) add(hat(false, rnd), t0 + s * step, 0.1);
    }

    if (lift || b % 2 === 1) {
      const arpNotes = [chord[1] + 12, chord[2] + 12, chord[3] + 12, chord[2] + 24];
      for (let s = 0; s < 8; s++) {
        const note = arpNotes[s % arpNotes.length];
        add(pluck(hz(m.root + note), 0.4), t0 + s * (beat / 2), m.arp * (s % 2 ? 0.75 : 1), s % 2 ? 0.28 : -0.28);
      }
    }
  }

  // fade in / out so the loop never clicks or ends abruptly
  const fadeIn = Math.floor(RATE * 0.5), fadeOut = Math.floor(RATE * 1.0);
  for (let i = 0; i < total; i++) {
    let g = 1;
    if (i < fadeIn) g = i / fadeIn;
    if (i > total - fadeOut) g = Math.min(g, (total - i) / fadeOut);
    L[i] *= g; R[i] *= g;
  }

  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const norm = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < total; i++) { L[i] *= norm; R[i] *= norm; }
  return { left: L, right: R, rate: RATE };
}

export function moodFor(genreMood, fallback = "curious") {
  const m = String(genreMood || "").toLowerCase();
  if (MOODS[m]) return m;
  if (/dark|serial|crime|psych/.test(m)) return "dark";
  if (/epic|space|history|surviv/.test(m)) return "epic";
  if (/uplift|food|animal|happy/.test(m)) return "uplift";
  return fallback;
}

export { MOODS, RATE as MUSIC_RATE };
