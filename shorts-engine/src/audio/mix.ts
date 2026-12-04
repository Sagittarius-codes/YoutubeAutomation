import { readFileSync, writeFileSync } from "node:fs";

export type Wav = { samples: Float32Array; rate: number; channels: number };

export function readWav(file: string): Wav {
  const buffer = readFileSync(file);
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF") throw new Error(`not a WAV file: ${file}`);
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let dataOffset = -1;
  let dataSize = 0;
  for (let i = 12; i + 8 <= buffer.length - 8; ) {
    const id = buffer.toString("ascii", i, i + 4);
    const size = buffer.readUInt32LE(i + 4);
    if (id === "fmt ") {
      fmt = {
        format: buffer.readUInt16LE(i + 8),
        channels: buffer.readUInt16LE(i + 10),
        rate: buffer.readUInt32LE(i + 12),
        bits: buffer.readUInt16LE(i + 22),
      };
    } else if (id === "data") {
      dataOffset = i + 8;
      dataSize = size;
      break;
    }
    i += 8 + size + (size % 2);
  }
  if (!fmt || dataOffset < 0) throw new Error(`WAV header unreadable: ${file}`);
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`unsupported WAV (${fmt.bits}-bit format ${fmt.format}): ${file}`);
  const frames = Math.floor(dataSize / (2 * fmt.channels));
  const samples = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    let value = 0;
    for (let channel = 0; channel < fmt.channels; channel++) {
      value += buffer.readInt16LE(dataOffset + (frame * fmt.channels + channel) * 2) / 32768;
    }
    samples[frame] = value / fmt.channels;
  }
  return { samples, rate: fmt.rate, channels: fmt.channels };
}

export function writeWavStereo(file: string, left: Float32Array, right: Float32Array, rate: number): string {
  const n = left.length;
  const buffer = Buffer.alloc(44 + n * 4);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + n * 4, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i]!)) * 32767), 44 + i * 4);
    buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i]!)) * 32767), 46 + i * 4);
  }
  writeFileSync(file, buffer);
  return file;
}

export function writeWavMono(file: string, samples: Float32Array, rate: number): string {
  const n = samples.length;
  const buffer = Buffer.alloc(44 + n * 2);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + n * 2, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), 44 + i * 2);
  writeFileSync(file, buffer);
  return file;
}

function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const n = Math.max(1, Math.round((samples.length * to) / from));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to;
    const i0 = Math.floor(x);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const f = x - i0;
    out[i] = samples[i0]! * (1 - f) + samples[i1]! * f;
  }
  return out;
}

export type MixInput = {
  seconds: number;
  rate?: number;
  voice?: { samples: Float32Array; at: number; rate?: number; gain?: number }[];
  music?: { left: Float32Array; right: Float32Array; rate: number } | null;
  sfx?: { samples: Float32Array; at: number; gain?: number; pan?: number }[];
  musicGain?: number;
  duck?: number;
  targetPeak?: number;
};

export function buildMix({
  seconds,
  rate = 44100,
  voice = [],
  music = null,
  sfx = [],
  musicGain = 0.16,
  duck = 0.7,
  targetPeak = 0.89,
}: MixInput) {
  const n = Math.max(1, Math.ceil(seconds * rate) + Math.round(rate * 0.15));
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const mono = new Float32Array(n);

  for (const clip of voice) {
    const samples = clip.rate && clip.rate !== rate ? resample(clip.samples, clip.rate, rate) : clip.samples;
    const start = Math.max(0, Math.round(clip.at * rate));
    const gain = clip.gain ?? 1;
    for (let i = 0; i < samples.length && start + i < n; i++) {
      const value = samples[i]! * gain;
      left[start + i]! += value;
      right[start + i]! += value;
      mono[start + i]! += value;
    }
  }

  const envelope = new Float32Array(n);
  const attack = Math.exp(-1 / (rate * 0.015));
  const release = Math.exp(-1 / (rate * 0.25));
  let level = 0;
  for (let i = 0; i < n; i++) {
    const target = Math.abs(mono[i]!);
    const coefficient = target > level ? attack : release;
    level = target + (level - target) * coefficient;
    envelope[i] = level;
  }
  let envPeak = 0;
  for (let i = 0; i < n; i++) if (envelope[i]! > envPeak) envPeak = envelope[i]!;
  const inverse = envPeak > 0.02 ? 1 / envPeak : 0;

  if (music && musicGain > 0) {
    const ml = music.rate !== rate ? resample(music.left, music.rate, rate) : music.left;
    const mr = music.rate !== rate ? resample(music.right, music.rate, rate) : music.right;
    const depth = Math.max(0, Math.min(0.95, duck));
    for (let i = 0; i < n && i < ml.length; i++) {
      const reduction = 1 - depth * Math.min(1, envelope[i]! * inverse * 3.2);
      left[i]! += ml[i]! * musicGain * reduction;
      right[i]! += mr[i]! * musicGain * reduction;
    }
  }

  for (const cue of sfx) {
    const start = Math.max(0, Math.round(cue.at * rate));
    const gain = cue.gain ?? 0.3;
    const pan = cue.pan ?? 0;
    const gl = gain * (pan > 0 ? 1 - Math.min(0.9, pan) : 1);
    const gr = gain * (pan < 0 ? 1 + Math.max(-0.9, pan) : 1);
    for (let i = 0; i < cue.samples.length && start + i < n; i++) {
      left[start + i]! += cue.samples[i]! * gl;
      right[start + i]! += cue.samples[i]! * gr;
    }
  }

  const drive = 1.18;
  const normTanh = Math.tanh(drive);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    left[i] = Math.tanh(left[i]! * drive) / normTanh;
    right[i] = Math.tanh(right[i]! * drive) / normTanh;
    peak = Math.max(peak, Math.abs(left[i]!), Math.abs(right[i]!));
  }
  const gain = peak > 0 ? Math.min(1.6, targetPeak / peak) : 1;
  for (let i = 0; i < n; i++) {
    left[i]! *= gain;
    right[i]! *= gain;
  }
  return { left, right, peak: peak * gain, seconds: n / rate };
}

export { resample as resampleMono };
