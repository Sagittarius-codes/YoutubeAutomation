import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
export const DATA_DIR = path.join(ROOT, "data");
export const CACHE_DIR = path.join(DATA_DIR, "cache");
export const RENDER_DIR = path.join(DATA_DIR, "renders");
export const PUBLIC_DIR = path.join(DATA_DIR, "public");

const ConfigSchema = z.object({
  channel: z.object({ name: z.string(), handle: z.string() }),
  models: z.object({ strong: z.string(), fast: z.string() }),
  prices: z.object({
    strong_in_per_mtok: z.number(),
    strong_out_per_mtok: z.number(),
    fast_in_per_mtok: z.number(),
    fast_out_per_mtok: z.number(),
  }),
  budget: z.object({
    credits_usd: z.number(),
    daily_cap_usd: z.number(),
    max_llm_calls_per_video: z.number().int().positive(),
    max_usd_per_video: z.number(),
    max_images_per_video: z.number().int().positive(),
  }),
  video: z.object({
    width: z.number().int(),
    height: z.number().int(),
    fps: z.number().int(),
    crf: z.number(),
    target_seconds: z.number(),
    min_seconds: z.number(),
    max_seconds: z.number(),
    words_per_second: z.number(),
  }),
  voice: z.object({
    model: z.string(),
    dtype: z.string(),
    device: z.string(),
    speed: z.number(),
    default_voice: z.string(),
    gap_seconds: z.number(),
  }),
  images: z.object({
    provider: z.string(),
    endpoint: z.string(),
    min_seconds_between: z.number(),
    width: z.number().int(),
    height: z.number().int(),
    crop_bottom_fraction: z.number(),
    quality: z.number().int(),
  }),
  audio: z.object({
    sample_rate: z.number().int(),
    music_gain: z.number(),
    duck: z.number(),
    loudness_lufs: z.number(),
    true_peak_db: z.number(),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | undefined;

export function config(): Config {
  if (cached) return cached;
  const raw = parse(readFileSync(path.join(ROOT, "config.yaml"), "utf8")) as unknown;
  cached = ConfigSchema.parse(raw);
  return cached;
}

/** Reads the repo-root .env once; v3 has no .env of its own. */
export function loadEnv(): void {
  for (const candidate of [path.join(ROOT, ".env"), path.join(ROOT, "..", ".env")]) {
    if (!existsSync(candidate)) continue;
    for (const line of readFileSync(candidate, "utf8").split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      const key = match[1]!;
      if (process.env[key] !== undefined) continue;
      let value = match[2]!.trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
    return;
  }
}

export function apiKey(): string {
  loadEnv();
  const key = process.env.FIREWORKS_API_KEY ?? process.env.LLM_API_KEY;
  if (!key) throw new Error("No Fireworks key. Set FIREWORKS_API_KEY or LLM_API_KEY in .env");
  return key;
}

export function ensureDirs(): void {
  for (const dir of [DATA_DIR, CACHE_DIR, RENDER_DIR, PUBLIC_DIR]) mkdirSync(dir, { recursive: true });
}

export function videoDir(code: string): string {
  const dir = path.join(DATA_DIR, code);
  mkdirSync(dir, { recursive: true });
  return dir;
}
