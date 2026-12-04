import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import { SkinSchema, type Skin } from "./schemas.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "../..");
export const CONFIG_DIR = path.join(ROOT, "config");
export const DATA_DIR = path.join(ROOT, "data");
export const CACHE_DIR = path.join(DATA_DIR, "cache");
export const RENDER_DIR = path.join(DATA_DIR, "renders");
export const QUEUE_DIR = path.join(DATA_DIR, "queue");
export const LOG_DIR = path.join(DATA_DIR, "logs");
export const FIXTURE_DIR = path.join(ROOT, "fixtures");
export const LIBRARY_DIR = path.join(ROOT, "assets-library");

const EngineConfigSchema = z.object({
  channel: z.object({
    name: z.string(),
    handle: z.string(),
    audience_tz: z.string(),
  }),
  throughput: z.object({
    videos_per_day: z.number().int().positive(),
    max_videos_per_day: z.number().int().positive(),
  }),
  models: z.object({
    strong: z.string(),
    fast: z.string(),
    image_hero: z.string(),
    image_fill: z.string(),
    whisper: z.string().default(""),
  }),
  prices: z.object({
    strong_in_per_mtok: z.number(),
    strong_out_per_mtok: z.number(),
    fast_in_per_mtok: z.number(),
    fast_out_per_mtok: z.number(),
    image_hero_usd: z.number(),
    image_fill_usd: z.number(),
  }),
  budget: z.object({
    credits_usd: z.number(),
    daily_cap_usd: z.number(),
    throttle_below_usd: z.number(),
    hard_stop_below_usd: z.number(),
  }),
  video: z.object({
    width: z.number().int(),
    height: z.number().int(),
    fps: z.number().int(),
    crf: z.number(),
    length_buckets: z.object({
      short: z.tuple([z.number(), z.number()]),
      mid: z.tuple([z.number(), z.number()]),
      long: z.tuple([z.number(), z.number()]),
    }),
    words_per_second: z.number(),
  }),
  publish: z.object({
    mode: z.enum(["studio_queue", "api"]),
    slots: z.array(z.string()).min(1),
    jitter_minutes: z.number(),
    require_approval: z.boolean(),
  }),
  variation: z.object({
    min_axes_different: z.number().int(),
    script_similarity_max: z.number(),
    lookback_videos: z.number().int(),
  }),
  learn: z.object({
    snapshots_hours: z.array(z.number()),
    min_samples_for_lesson: z.number().int(),
    max_active_lessons: z.number().int(),
  }),
  ids: z.object({ start: z.number().int().positive() }),
  search: z
    .object({
      provider: z.enum(["tavily", "brave", "exa"]).default("tavily"),
      monthly_credit_limit: z.number().int().positive().default(1000),
      low_credit_threshold: z.number().int().nonnegative().default(50),
      depth: z.enum(["basic", "advanced"]).default("basic"),
    })
    .default({ provider: "tavily", monthly_credit_limit: 1000, low_credit_threshold: 50, depth: "basic" }),
});

export type EngineConfig = z.infer<typeof EngineConfigSchema>;

const SeriesSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  skin: z.string(),
  structure_pool: z.array(z.enum(["S1", "S2", "S3", "S4", "S5"])).min(1),
  voice_pool: z.array(z.string()).min(1),
  music_moods: z.array(z.string()).min(1),
});
export type Series = z.infer<typeof SeriesSchema>;

const NicheSchema = z.object({
  niche: z.object({ id: z.string(), description: z.string() }),
  series: z.array(SeriesSchema).min(1),
  seed_channels: z.array(z.string()).min(1),
  blocked_topics: z.array(z.string()).default([]),
  banned_phrases: z.array(z.string()).default([]),
});

const StructureBeatSchema = z.object({
  name: z.string(),
  share: z.number().positive(),
  layout: z.string(),
});
const StructureSchema = z.object({
  id: z.enum(["S1", "S2", "S3", "S4", "S5"]),
  name: z.string(),
  promise: z.string(),
  beats: z.array(StructureBeatSchema).min(2),
});
export type Structure = z.infer<typeof StructureSchema>;

export type Niche = z.infer<typeof NicheSchema>;

function deepOverride(target: Record<string, unknown>, keys: string[], value: unknown) {
  let node = target;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i]!;
    const next = node[key];
    if (typeof next !== "object" || next === null) node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  node[keys[keys.length - 1]!] = value;
}

function coerce(raw: string): unknown {
  if (/^(true|false)$/i.test(raw)) return raw.toLowerCase() === "true";
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

/** Applies ENGINE_<PATH>__<KEY> style env overrides, e.g. ENGINE_BUDGET__DAILY_CAP_USD=2. */
function applyEnvOverrides(cfg: Record<string, unknown>) {
  for (const [key, raw] of Object.entries(process.env)) {
    if (!key.startsWith("ENGINE_") || raw === undefined) continue;
    const parts = key.slice("ENGINE_".length).toLowerCase().split("__");
    if (parts.length < 2) continue;
    deepOverride(cfg, parts, coerce(raw));
  }
}

let engineCache: EngineConfig | undefined;
let nicheCache: Niche | undefined;
const skinCache = new Map<string, Skin>();
const structureCache = new Map<string, Structure>();

export function loadEngineConfig(): EngineConfig {
  if (engineCache) return engineCache;
  const raw = parse(readFileSync(path.join(CONFIG_DIR, "engine.yaml"), "utf8")) as Record<string, unknown>;
  applyEnvOverrides(raw);
  const cfg = EngineConfigSchema.parse(raw);
  if (process.env.CHANNEL_HANDLE) cfg.channel.handle = process.env.CHANNEL_HANDLE;
  if (process.env.CHANNEL_NAME) cfg.channel.name = process.env.CHANNEL_NAME;
  if (process.env.SEARCH_PROVIDER) cfg.search.provider = process.env.SEARCH_PROVIDER as EngineConfig["search"]["provider"];
  engineCache = cfg;
  return cfg;
}

export function loadNiche(): Niche {
  if (nicheCache) return nicheCache;
  nicheCache = NicheSchema.parse(parse(readFileSync(path.join(CONFIG_DIR, "niche.yaml"), "utf8")));
  return nicheCache;
}

export function loadSkin(id: string): Skin {
  const cached = skinCache.get(id);
  if (cached) return cached;
  const file = path.join(CONFIG_DIR, "skins", `${id}.yaml`);
  if (!existsSync(file)) throw new Error(`Unknown skin '${id}' (no ${file})`);
  const skin = SkinSchema.parse(parse(readFileSync(file, "utf8")));
  skinCache.set(id, skin);
  return skin;
}

export function listSkins(): Skin[] {
  return readdirSync(path.join(CONFIG_DIR, "skins"))
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => loadSkin(f.replace(/\.yaml$/, "")));
}

export function loadStructure(id: string): Structure {
  const cached = structureCache.get(id);
  if (cached) return cached;
  const file = path.join(CONFIG_DIR, "structures", `${id}.yaml`);
  if (!existsSync(file)) throw new Error(`Unknown structure '${id}'`);
  const structure = StructureSchema.parse(parse(readFileSync(file, "utf8")));
  structureCache.set(id, structure);
  return structure;
}

export function listStructures(): Structure[] {
  return readdirSync(path.join(CONFIG_DIR, "structures"))
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => loadStructure(f.replace(/\.yaml$/, "")));
}

export function seriesById(id: string): Series {
  const series = loadNiche().series.find((s) => s.id === id);
  if (!series) throw new Error(`Unknown series '${id}'`);
  return series;
}

export function ensureDirs() {
  for (const dir of [DATA_DIR, CACHE_DIR, RENDER_DIR, QUEUE_DIR, LOG_DIR]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function readPrompt(name: string, vars: Record<string, string | number> = {}): string {
  const file = path.join(ROOT, "prompts", `${name}.md`);
  let text = readFileSync(file, "utf8");
  for (const [key, value] of Object.entries(vars)) {
    text = text.replaceAll(`{{${key}}}`, String(value));
  }
  return text;
}
