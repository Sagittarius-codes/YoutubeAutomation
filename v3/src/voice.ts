import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR, config } from "./config.ts";
import { assetRow, saveAsset } from "./db.ts";
import { ffmpeg, readWav } from "./audio.ts";
import { log } from "./log.ts";

const VOICE_DIR = path.join(CACHE_DIR, "voice");

/**
 * v3 has no mock voice generator. If Kokoro cannot run, the pipeline fails loudly.
 *
 * v2 shipped a `mockSpeech()` sine-buzz generator that silently replaced real speech,
 * which is why every "finished" video had unintelligible audio. It is deleted here on
 * purpose and must not be reintroduced.
 */
const POLISH_CHAIN = [
  "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.04",
  "areverse",
  "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.04",
  "areverse",
  "highpass=f=80",
  "deesser=i=0.4",
  "equalizer=f=3200:t=q:w=1.4:g=2.5",
  "acompressor=threshold=-18dB:ratio=3:attack=5:release=120",
  "aresample=44100",
].join(",");

type Kokoro = {
  generate: (text: string, options: { voice: string; speed: number }) => Promise<{ audio: Float32Array; sampling_rate: number }>;
};

let instance: Kokoro | null = null;
let loading: Promise<Kokoro> | null = null;

export async function loadKokoro(): Promise<Kokoro> {
  if (instance) return instance;
  if (loading) return loading;
  const cfg = config().voice;
  loading = (async () => {
    const module = await import("kokoro-js");
    log.info("voice: loading Kokoro 82M (first run downloads ~90 MB)");
    const tts = await module.KokoroTTS.from_pretrained(cfg.model, {
      dtype: cfg.dtype as "q8",
      device: cfg.device as "cpu",
    });
    instance = tts as unknown as Kokoro;
    log.ok("voice: Kokoro ready");
    return instance!;
  })();
  return loading;
}

export type VoiceLine = { file: string; seconds: number; rate: number; voice: string };

function hashOf(...parts: (string | number)[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

/**
 * Synthesises one line of speech and applies the polish chain.
 *
 * Output is 44.1 kHz mono PCM. The 24 kHz intermediate is Kokoro's native rate; the
 * polish chain resamples, so anything still at 24 kHz downstream is by definition a mock.
 */
export async function speak(text: string, voice?: string, code: string | null = null): Promise<VoiceLine> {
  const cfg = config().voice;
  const chosen = voice ?? cfg.default_voice;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("voice: refusing to synthesise empty text");

  const hash = hashOf("kokoro", clean, chosen, cfg.speed);
  mkdirSync(VOICE_DIR, { recursive: true });
  const polished = path.join(VOICE_DIR, `${hash}.wav`);

  const known = assetRow(hash);
  if (known && existsSync(known.path)) {
    const wav = readWav(known.path);
    return { file: known.path, seconds: wav.samples.length / wav.rate, rate: wav.rate, voice: chosen };
  }

  const tts = await loadKokoro();
  const generated = await tts.generate(clean, { voice: chosen, speed: cfg.speed });
  if (!generated.audio || generated.audio.length === 0) throw new Error("voice: Kokoro returned no audio");

  const raw = path.join(VOICE_DIR, `${hash}-raw.wav`);
  writeRawWav(raw, generated.audio, generated.sampling_rate || 24000);

  ffmpeg(["-y", "-i", raw, "-af", POLISH_CHAIN, "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", polished]);

  const wav = readWav(polished);
  if (wav.rate !== 44100) throw new Error(`voice: polish chain produced ${wav.rate} Hz, expected 44100`);
  const seconds = wav.samples.length / wav.rate;
  if (seconds < 0.05) throw new Error(`voice: generated audio is ${seconds.toFixed(3)}s — Kokoro produced silence`);

  saveAsset({ code, kind: "voice", hash, path: polished, meta: { text: clean, voice: chosen, seconds } });
  return { file: polished, seconds, rate: wav.rate, voice: chosen };
}

function writeRawWav(file: string, samples: Float32Array, rate: number): void {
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
}

/** Words per line, used to estimate timing before audio exists. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Distributes a measured line duration across words.
 * Weighting by length and punctuation keeps captions in step with the voice.
 */
export type WordTiming = { word: string; start: number; end: number };

export function wordTimings(text: string, startSeconds: number, speechSeconds: number): WordTiming[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const weights = tokens.map((token) => {
    const letters = token.replace(/[^\p{L}\p{N}]/gu, "").length;
    let weight = Math.max(1, letters) + 1.2;
    if (/[,;:]$/.test(token)) weight += 1.4;
    if (/[.!?]$/.test(token)) weight += 2.6;
    return weight;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let accumulated = 0;
  return tokens.map((token, index) => {
    const from = accumulated / total;
    accumulated += weights[index]!;
    return {
      word: token,
      start: startSeconds + from * speechSeconds,
      end: startSeconds + (accumulated / total) * speechSeconds,
    };
  });
}
