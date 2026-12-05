import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR, config } from "./config.ts";
import { assetRow, saveAsset } from "./db.ts";
import { ffmpeg, readWav } from "./audio.ts";
import { log } from "./log.ts";

const VOICE_DIR = path.join(CACHE_DIR, "voice");
const RATE = 44100;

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

export type WordTiming = { word: string; start: number; end: number; emphasis: boolean };
export type SegmentTiming = { text: string; start: number; end: number; emphasis: boolean; pauseAfter: number };
export type VoiceLine = { file: string; seconds: number; rate: number; voice: string; words: WordTiming[]; segments: SegmentTiming[] };

function hashOf(...parts: (string | number)[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

/**
 * Splits a line into clauses at natural boundaries.
 *
 * Each clause is synthesised separately so it can carry its own pace and be followed
 * by a real silence. Synthesising a whole line in one shot is what made v2's delivery
 * sound flat: Kokoro reads at one constant rate with no room to breathe.
 */
type Piece = { text: string; emphasizedWords: Set<string>; pauseAfter: number };

const EMPHASIS = /\*([^*]+)\*/g;

function stripMarkup(raw: string): { clean: string; emphasized: Set<string> } {
  const emphasized = new Set<string>();
  for (const match of raw.matchAll(EMPHASIS)) {
    for (const word of match[1]!.split(/\s+/)) {
      const normalized = normalizeWord(word);
      if (normalized) emphasized.add(normalized);
    }
  }
  const clean = raw.replace(EMPHASIS, "$1");
  return { clean, emphasized };
}

function normalizeWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']/gu, "")
    .trim();
}

/** Splits cleaned text into clauses, keeping the trailing punctuation. */
function splitClauses(clean: string): string[] {
  const parts = clean.split(/(?<=[.!?…])\s+|(?<=[,;:])\s+|\s+[—–]\s+|(?<=[—–])\s+/u);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Pause length after a clause, driven by the punctuation that ended it. */
function pauseFor(clause: string, isLast: boolean): number {
  if (isLast) return 0.04;
  if (/[.!?…]$/.test(clause)) return 0.3;
  if (/[—–]$/.test(clause)) return 0.24;
  if (/[,;:]$/.test(clause)) return 0.15;
  return 0.09;
}

function pieces(raw: string): Piece[] {
  const { clean, emphasized } = stripMarkup(raw);
  const clauses = splitClauses(clean);
  if (!clauses.length) return [];
  return clauses.map((clause, index) => {
    const words = clause.split(/\s+/).map(normalizeWord).filter(Boolean);
    const hits = new Set(words.filter((word) => emphasized.has(word)));
    return { text: clause, emphasizedWords: hits, pauseAfter: pauseFor(clause, index === clauses.length - 1) };
  });
}

export type SpeakOptions = { voice?: string; code?: string | null; emphasisBoost?: number };

/**
 * Synthesises one line of speech with emphasis and pauses.
 *
 * Emphasised clauses (*like this* in the script) are spoken slightly slower and the
 * clause is lifted a touch in level, so the stress is audible rather than decorative.
 */
export async function speak(raw: string, options: SpeakOptions = {}): Promise<VoiceLine> {
  const cfg = config().voice;
  const voice = options.voice ?? cfg.default_voice;
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("voice: refusing to synthesise empty text");

  const hash = hashOf("kokoro-v2", clean, voice, cfg.speed);
  mkdirSync(VOICE_DIR, { recursive: true });
  const file = path.join(VOICE_DIR, `${hash}.wav`);
  const sidecar = path.join(VOICE_DIR, `${hash}.json`);

  const known = assetRow(hash);
  if (known && existsSync(known.path) && existsSync(sidecar)) {
    const saved = JSON.parse(readFileSync(sidecar, "utf8")) as { words: WordTiming[]; segments: SegmentTiming[] };
    const wav = readWav(known.path);
    return { file: known.path, seconds: wav.samples.length / wav.rate, rate: wav.rate, voice, ...saved };
  }

  const parts = pieces(clean);
  if (!parts.length) throw new Error("voice: line had no speakable words");

  const tts = await loadKokoro();
  const samples: Float32Array[] = [];
  const segments: SegmentTiming[] = [];
  const words: WordTiming[] = [];
  let cursor = 0;

  for (const part of parts) {
    const emphasized = part.emphasizedWords.size > 0;
    // A stressed clause is read ~7% slower; that is enough to be felt, not heard as odd.
    const speed = emphasized ? cfg.speed * 0.93 : cfg.speed;
    const generated = await tts.generate(part.text, { voice, speed });
    if (!generated.audio || generated.audio.length === 0) {
      throw new Error(`voice: Kokoro returned no audio for "${part.text.slice(0, 40)}"`);
    }

    const rawFile = path.join(VOICE_DIR, `${hash}-${segments.length}-raw.wav`);
    writeRawWav(rawFile, generated.audio, generated.sampling_rate || 24000);

    const polished = path.join(VOICE_DIR, `${hash}-${segments.length}-pol.wav`);
    // Emphasis lift is applied here, before the line is assembled, so the louder
    // clause is genuinely louder rather than just louder in the mix.
    const gain = emphasized ? (options.emphasisBoost ?? 1.9) : 0;
    const filter = gain > 0 ? `${POLISH_CHAIN},volume=${gain.toFixed(2)}dB` : POLISH_CHAIN;
    ffmpeg(["-y", "-i", rawFile, "-af", filter, "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", polished]);

    const wav = readWav(polished);
    if (wav.rate !== RATE) throw new Error(`voice: polish produced ${wav.rate} Hz, expected ${RATE}`);
    if (wav.samples.length < 200) throw new Error(`voice: clause "${part.text.slice(0, 30)}" is silent`);

    const duration = wav.samples.length / RATE;
    segments.push({ text: part.text, start: cursor, end: cursor + duration, emphasis: emphasized, pauseAfter: part.pauseAfter });
    words.push(...timingsForClause(part.text, part.emphasizedWords, cursor, duration));

    samples.push(wav.samples);
    // The pause is real silence in the assembled line, so captions and music follow it.
    samples.push(new Float32Array(Math.round(part.pauseAfter * RATE)));
    cursor += duration + part.pauseAfter;
  }

  const total = samples.reduce((sum, chunk) => sum + chunk.length, 0);
  const assembled = new Float32Array(total);
  let offset = 0;
  for (const chunk of samples) {
    assembled.set(chunk, offset);
    offset += chunk.length;
  }

  writeMonoWav(file, assembled, RATE);
  writeFileSync(sidecar, JSON.stringify({ words, segments }), "utf8");

  saveAsset({ code: options.code ?? null, kind: "voice", hash, path: file, meta: { text: clean, voice, segments: segments.length } });
  return { file, seconds: total / RATE, rate: RATE, voice, words, segments };
}

/** Distributes a clause's duration across its words, marking emphasised ones. */
function timingsForClause(text: string, emphasized: Set<string>, start: number, duration: number): WordTiming[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const weights = tokens.map((token) => {
    const letters = token.replace(/[^\p{L}\p{N}]/gu, "").length;
    let weight = Math.max(1, letters) + 1.2;
    if (/[,;:]$/.test(token)) weight += 1.4;
    if (/[.!?…]$/.test(token)) weight += 2.6;
    // A stressed word is held slightly longer, matching the slower clause.
    if (emphasized.has(normalizeWord(token))) weight *= 1.15;
    return weight;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  let accumulated = 0;
  return tokens.map((token, index) => {
    const from = accumulated / totalWeight;
    accumulated += weights[index]!;
    return {
      word: token,
      start: start + from * duration,
      end: start + (accumulated / totalWeight) * duration,
      emphasis: emphasized.has(normalizeWord(token)),
    };
  });
}

/** Words as they should appear in captions, with emphasis markup removed. */
export function captionText(raw: string): string {
  return stripMarkup(raw).clean;
}

export function wordCount(raw: string): number {
  return captionText(raw).split(/\s+/).filter(Boolean).length;
}

function writeRawWav(file: string, samples: Float32Array, rate: number): void {
  writeMonoWav(file, samples, rate);
}

function writeMonoWav(file: string, samples: Float32Array, rate: number): void {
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
