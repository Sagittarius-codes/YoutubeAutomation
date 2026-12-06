import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ffmpegStatic from "ffmpeg-static";
import ffprobeStatic from "ffprobe-static";

export const FFMPEG = (ffmpegStatic as unknown as string) || "ffmpeg";
export const FFPROBE = ((ffprobeStatic as unknown as { path?: string }).path) || "ffprobe";

export function ffmpeg(args: string[]): string {
  return execFileSync(FFMPEG, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

export function ffmpegQuiet(args: string[]): void {
  execFileSync(FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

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

export function writeWavMono(file: string, samples: Float32Array, rate: number): string {
  mkdirSync(path.dirname(file), { recursive: true });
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

export function writeWavStereo(file: string, left: Float32Array, right: Float32Array, rate: number): string {
  mkdirSync(path.dirname(file), { recursive: true });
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

export function resample(samples: Float32Array, from: number, to: number): Float32Array {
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

/** Mixes voice, ducked music bed and SFX into one stereo buffer. */
export function buildMix({
  seconds,
  rate = 48000,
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

  // Envelope follower drives ducking so the bed never fights the voice.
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

/** Masters to -14 LUFS integrated with a -2 dBFS ceiling, per platform loudness norms. */
export function masterToFile(inputWav: string, outWav: string, lufs = -14, truePeak = -2): string {
  mkdirSync(path.dirname(outWav), { recursive: true });
  ffmpeg([
    "-y",
    "-i",
    inputWav,
    "-af",
    `loudnorm=I=${lufs}:TP=${truePeak}:LRA=9,alimiter=limit=0.794:attack=5:release=50:level=disabled`,
    "-ar",
    "48000",
    "-ac",
    "2",
    "-c:a",
    "pcm_s16le",
    outWav,
  ]);
  return outWav;
}

export function measureLoudness(file: string): { integrated: number; truePeak: number } {
  // loudnorm writes its JSON report to stderr, not stdout — capturing only stdout
  // silently yields no report and would have made this check always throw.
  const result = spawnSync(
    FFMPEG,
    ["-hide_banner", "-nostats", "-i", file, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 },
  );
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const blocks = text.match(/\{[\s\S]*?\}/g) ?? [];
  const payload = blocks.find((block) => block.includes("input_i"));
  if (!payload) throw new Error("loudnorm produced no report");
  const report = JSON.parse(payload) as { input_i: string; input_tp: string };
  return { integrated: Number(report.input_i), truePeak: Number(report.input_tp) };
}

export function muxAudio(videoFile: string, wavFile: string, outFile: string): string {
  mkdirSync(path.dirname(outFile), { recursive: true });
  ffmpeg([
    "-y",
    "-i", videoFile,
    "-i", wavFile,
    "-map", "0:v:0",
    "-map", "1:a:0",
    "-c:v", "copy",
    "-c:a", "aac",
    "-b:a", "192k",
    "-ar", "48000",
    "-ac", "2",
    "-shortest",
    "-movflags", "+faststart",
    outFile,
  ]);
  return outFile;
}

/** Crops a still into a 1080x1920 cover frame. */
export function extractCover(source: string, outFile: string): string {
  mkdirSync(path.dirname(outFile), { recursive: true });
  ffmpeg(["-y", "-i", source, "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920", "-q:v", "2", outFile]);
  return outFile;
}

export type Probe = {
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string;
  bitrate: number;
};

export function probe(file: string): Probe {
  const raw = execFileSync(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  const json = JSON.parse(raw) as {
    format?: { duration?: string; bit_rate?: string };
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string }[];
  };
  const streams = json.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  const rate = video?.avg_frame_rate ?? video?.r_frame_rate ?? "30/1";
  const [num, den] = rate.split("/").map(Number);
  return {
    durationSeconds: Number(json.format?.duration ?? 0),
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    fps: den ? (num ?? 30) / den : 30,
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name ?? "",
    audioCodec: audio?.codec_name ?? "",
    bitrate: Number(json.format?.bit_rate ?? 0),
  };
}

/**
 * Mean absolute pixel difference between consecutive sampled frames.
 *
 * Frames are decoded to raw grayscale before comparison: comparing compressed PNG
 * bytes (as v2's equivalent did) measures the encoder, not the picture, and a truly
 * frozen video can still produce differing byte streams.
 */
export function frameActivity(file: string, seconds: number, samples = 12): { minDiff: number; meanDiff: number } {
  const dir = path.join(path.dirname(file), `.frames-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const W = 96;
  const H = 170;
  const rawFile = path.join(dir, "frame.raw");
  const diffs: number[] = [];
  let previous: Buffer | null = null;
  const step = seconds / samples;

  for (let i = 0; i < samples; i++) {
    const at = Math.min(seconds - 0.05, i * step + 0.2);
    ffmpegQuiet([
      "-y", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1",
      "-vf", `scale=${W}:${H},format=gray`,
      "-f", "rawvideo", "-pix_fmt", "gray", rawFile,
    ]);
    if (!existsSync(rawFile)) continue;
    const data = readFileSync(rawFile);
    if (previous && previous.length === data.length && data.length > 0) {
      let sum = 0;
      for (let k = 0; k < data.length; k++) sum += Math.abs(previous[k]! - data[k]!);
      diffs.push(sum / data.length);
    }
    previous = Buffer.from(data);
  }

  const minDiff = diffs.length ? Math.min(...diffs) : 0;
  const meanDiff = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;
  return { minDiff, meanDiff };
}
