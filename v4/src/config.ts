/**
 * Config + path resolution for v4.
 *
 * Sources, in order of precedence:
 *   1. process.env (so `V4_DATA_DIR=... npm run v4 -- doctor` works in a scratch dir)
 *   2. v4/.env, then the repo-root .env, then one directory above the repo
 *   3. v4/config.yaml for non-secret settings
 *
 * v4 never writes outside its own folder: data lives in `v4/data/`, and the YouTube
 * token lives there too (v3 kept OAuth in the repo root, which coupled two pipelines).
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));

/** `v4/` — the pipeline's own folder. */
export const ROOT = path.resolve(here, "..");
/** The git checkout that contains v4/ (where the shared .env lives). */
export const REPO_ROOT = path.resolve(ROOT, "..");

export const ConfigSchema = z.object({
  channel: z.object({ name: z.string(), handle: z.string() }),
  models: z.object({ strong: z.string(), fast: z.string() }),
  prices: z.object({
    strong_in_per_mtok: z.number().nonnegative(),
    strong_out_per_mtok: z.number().nonnegative(),
    fast_in_per_mtok: z.number().nonnegative(),
    fast_out_per_mtok: z.number().nonnegative(),
  }),
  budget: z.object({
    credits_usd: z.number().positive(),
    max_usd_per_video: z.number().positive(),
    daily_cap_usd: z.number().positive(),
    max_llm_calls_per_video: z.number().int().positive(),
  }),
  video: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().int().positive(),
    crf: z.number(),
    target_seconds: z.number().positive(),
    min_seconds: z.number().positive(),
    max_seconds: z.number().positive(),
    words_per_second: z.number().positive(),
  }),
  audio: z.object({
    sample_rate: z.number().int().positive(),
    channels: z.number().int().positive(),
    loudness_lufs: z.number(),
    true_peak_db: z.number(),
    music_gain: z.number(),
    duck: z.number(),
  }),
  render: z.object({
    concurrency: z.literal(1),
    viewport_width: z.number().int().positive(),
    viewport_height: z.number().int().positive(),
    device_scale_factor: z.number().positive(),
  }),
  qa: z.object({
    checkpoints: z.array(z.number().min(0).max(1)).min(1),
    min_body_font_px: z.number().positive(),
    min_label_font_px: z.number().positive(),
    safe_width_px: z.number().positive(),
    safe_height_px: z.number().positive(),
    vlm_qa: z.boolean(),
  }),
  research: z.object({
    search_enabled: z.boolean(),
    max_searches_per_video: z.number().int().positive(),
    results_per_search: z.number().int().positive(),
    timeout_ms: z.number().int().positive(),
  }),
  script: z.object({
    reengage_at_seconds: z.array(z.number().positive()).min(1),
    reengage_tolerance_seconds: z.number().positive(),
    duration_tolerance_seconds: z.number().positive(),
  }),
  thumbnails: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    mobile_width: z.number().int().positive(),
    mobile_gap: z.number().int().nonnegative(),
  }),
  paths: z.object({ data: z.string(), templates: z.string(), fixtures: z.string() }),
  llm: z.object({
    base_url: z.string(),
    timeout_ms: z.number().int().positive(),
    transient_statuses: z.array(z.number().int()),
    transient_attempts: z.number().int().min(1),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | undefined;

export function configFile(): string {
  return process.env.V4_CONFIG ?? path.join(ROOT, "config.yaml");
}

export function config(): Config {
  if (cached) return cached;
  const file = configFile();
  if (!existsSync(file)) throw new Error(`v4: config.yaml not found at ${file}`);
  const parsed = ConfigSchema.safeParse(parse(readFileSync(file, "utf8")) as unknown);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new Error(`v4: config.yaml is invalid — ${issues.join("; ")}`);
  }
  cached = parsed.data;
  return cached;
}

/** Test-only: drop the memoised config after pointing V4_CONFIG somewhere else. */
export function resetConfig(): void {
  cached = undefined;
}

export function dataDir(): string {
  return process.env.V4_DATA_DIR ?? path.join(ROOT, config().paths.data);
}

export function templatesDir(): string {
  return path.join(ROOT, config().paths.templates);
}

export function fixturesDir(): string {
  return path.join(ROOT, config().paths.fixtures);
}

/** Per-episode output folder, created on demand. */
export function episodeDir(code: string): string {
  const dir = path.join(dataDir(), code);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function episodeFile(code: string, name: string): string {
  return path.join(episodeDir(code), name);
}

export function ensureDirs(): void {
  for (const dir of [dataDir(), templatesDir(), fixturesDir()]) mkdirSync(dir, { recursive: true });
}

/**
 * Reads a .env file into process.env without overwriting anything already set.
 *
 * Only the repo-root .env is required. v4/.env is read first so a local override wins
 * without editing the shared file, and one directory above the repo is checked last so
 * a machine-wide .env in the parent folder still works.
 */
export function loadEnv(): void {
  for (const candidate of [
    path.join(ROOT, ".env"),
    path.join(REPO_ROOT, ".env"),
    path.join(REPO_ROOT, "..", ".env"),
  ]) {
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
  }
}

function env(name: string): string | undefined {
  loadEnv();
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

/** Fireworks key, or any OpenAI-compatible provider's key under LLM_API_KEY. */
export function apiKey(): string | undefined {
  return env("FIREWORKS_API_KEY") ?? env("LLM_API_KEY");
}

export function llmBaseUrl(): string {
  return env("LLM_BASE_URL") ?? config().llm.base_url;
}

export type Telegram = { botToken: string; chatId: string };

export function telegram(): Telegram | undefined {
  const botToken = env("TELEGRAM_BOT_TOKEN");
  const chatId = env("TELEGRAM_CHAT_ID");
  return botToken && chatId ? { botToken, chatId } : undefined;
}

/**
 * Tavily key, if the machine has one.
 *
 * Optional by design: research without web access still produces a usable facts file,
 * with claims marked `uncertain`. v3 read `SEARCH_API_KEY` (the repo's existing name)
 * and so does v4, so one .env serves both pipelines.
 */
export function tavilyKey(): string | undefined {
  return env("TAVILY_API_KEY") ?? env("SEARCH_API_KEY");
}
