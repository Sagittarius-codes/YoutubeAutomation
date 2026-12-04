import { existsSync } from "node:fs";
import path from "node:path";
import { loadEngineConfig } from "../core/config.ts";
import { log } from "../core/logger.ts";
import { cached, cachePath, contentHash } from "./cache.ts";
import { readWav, writeWavMono } from "../audio/mix.ts";
import { ffmpeg } from "../audio/master.ts";
import { spokenText } from "./align.ts";

const KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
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

let kokoro: unknown;
let loading: Promise<unknown> | null = null;

async function loadKokoro() {
  if (kokoro) return kokoro;
  if (loading) return loading;
  loading = (async () => {
    const module = await import("kokoro-js");
    log.info({}, "tts: loading Kokoro 82M (first run downloads ~90 MB)");
    const instance = await module.KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: "q8", device: "cpu" });
    kokoro = instance;
    return instance;
  })();
  return loading;
}

export type LineAudio = { file: string; seconds: number; voice: string };

function estimateSeconds(text: string): number {
  const words = spokenText(text).split(/\s+/).filter(Boolean).length;
  const wps = loadEngineConfig().video.words_per_second;
  return Math.max(0.9, words / wps);
}

/** Synthetic speech-like audio for offline runs: voiced bursts per word, no model download. */
function mockSpeech(text: string, rate = 24000): Float32Array {
  const seconds = estimateSeconds(text);
  const n = Math.floor(rate * seconds);
  const out = new Float32Array(n);
  const words = Math.max(1, spokenText(text).split(/\s+/).length);
  const perWord = seconds / words;
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const word = Math.min(words - 1, Math.floor(t / perWord));
    const local = t - word * perWord;
    const env = Math.min(1, local / 0.03) * Math.exp(-local * 7);
    const f0 = 105 + ((word * 37) % 40);
    phase += (f0 + 18 * Math.sin(2 * Math.PI * 4 * t)) / rate;
    let value = 0;
    for (let h = 1; h <= 6; h++) value += Math.sin(2 * Math.PI * phase * h) / (h * 1.4);
    out[i] = value * env * 0.22;
  }
  return out;
}

export async function synthLine(text: string, voice: string, mock: boolean, speed = 1.06): Promise<LineAudio> {
  const hash = contentHash("tts", text, voice, speed, mock ? "mock" : "kokoro");
  const existing = cached("tts", hash, "wav");
  if (existing) {
    const wav = readWav(existing);
    return { file: existing, seconds: wav.samples.length / wav.rate, voice };
  }

  if (mock) {
    const samples = mockSpeech(text);
    const file = writeWavMono(cachePath("tts", hash, "wav"), samples, 24000);
    return { file, seconds: samples.length / 24000, voice };
  }

  const instance = (await loadKokoro()) as {
    generate: (text: string, options: { voice: string; speed: number }) => Promise<{ audio: Float32Array; sampling_rate: number }>;
  };
  const generated = await instance.generate(spokenText(text), { voice, speed });
  const raw = cachePath("tts", `${hash}-raw`, "wav");
  writeWavMono(raw, generated.audio, generated.sampling_rate || 24000);

  const polished = cachePath("tts", hash, "wav");
  ffmpeg(["-y", "-i", raw, "-af", POLISH_CHAIN, "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", polished]);
  const wav = readWav(polished);
  return { file: polished, seconds: wav.samples.length / wav.rate, voice };
}

/** Applies the mixer gains and returns per-line audio with its measured duration. */
export function lineSamples(file: string): { samples: Float32Array; rate: number } {
  if (!existsSync(path.resolve(file))) throw new Error(`missing voice line: ${file}`);
  const wav = readWav(file);
  return { samples: wav.samples, rate: wav.rate };
}
