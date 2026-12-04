import { mkdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { CACHE_DIR, loadEngineConfig } from "../core/config.ts";
import { all, get, run } from "../core/db.ts";
import { log } from "../core/logger.ts";
import { assertCanSpend, budgetStatus } from "../orchestrator/budget.ts";
import { recordCost } from "../core/ledger.ts";
import { contentHash } from "./cache.ts";

const FIREWORKS = "https://api.fireworks.ai/inference/v1/workflows/accounts/fireworks/models";

function modelId(modelPath: string): string {
  return modelPath.split("/").filter(Boolean).pop() ?? modelPath;
}

export type GeneratedImage = { file: string; hash: string; model: string; phash: string; source: string; license: string };

/** Deterministic abstract art so offline runs still have real pixels. */
export async function generateFallbackImage(file: string, prompt: string, width: number, height: number, seed: number) {
  mkdirSync(path.dirname(file), { recursive: true });
  let state = seed || 7;
  const random = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  const hue = Math.floor(random() * 360);
  const shapes: string[] = [];
  for (let i = 0; i < 14; i++) {
    const cx = Math.floor(random() * width);
    const cy = Math.floor(random() * height);
    const r = Math.floor((0.08 + random() * 0.35) * width);
    const opacity = (0.08 + random() * 0.3).toFixed(2);
    const fill = `hsl(${(hue + Math.floor(random() * 80)) % 360}, ${40 + Math.floor(random() * 45)}%, ${25 + Math.floor(random() * 45)}%)`;
    shapes.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" opacity="${opacity}"/>`);
  }
  for (let i = 0; i < 5; i++) {
    const x = Math.floor(random() * width * 0.6);
    const y = Math.floor(random() * height * 0.6);
    const w = Math.floor(width * (0.2 + random() * 0.7));
    const h = Math.floor(height * (0.05 + random() * 0.3));
    shapes.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="hsl(${(hue + 40) % 360}, 60%, 60%)" opacity="0.10"/>`);
  }
  const noise = Array.from({ length: 900 }, () => {
    const x = Math.floor(random() * width);
    const y = Math.floor(random() * height);
    return `<circle cx="${x}" cy="${y}" r="${1 + random() * 2}" fill="white" opacity="${(random() * 0.18).toFixed(2)}"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue}, 55%, 12%)"/>
      <stop offset="60%" stop-color="hsl(${(hue + 30) % 360}, 60%, 22%)"/>
      <stop offset="100%" stop-color="hsl(${(hue + 70) % 360}, 45%, 8%)"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    ${shapes.join("")}${noise}
  </svg>`;
  // Fine grain gives the placeholder the texture a real photo has, so motion is measurable.
  const tile = 256;
  const grain = Buffer.alloc(tile * tile * 4);
  for (let i = 0; i < tile * tile; i++) {
    const value = Math.floor(random() * 256);
    grain[i * 4] = value;
    grain[i * 4 + 1] = value;
    grain[i * 4 + 2] = value;
    grain[i * 4 + 3] = 30;
  }
  const grainImage = await sharp(grain, { raw: { width: tile, height: tile, channels: 4 } }).png().toBuffer();
  await sharp(Buffer.from(svg))
    .composite([{ input: grainImage, tile: true, blend: "overlay" }])
    .jpeg({ quality: 90 })
    .toFile(file);
  void prompt;
  return file;
}

export async function perceptualHash(file: string): Promise<string> {
  const { data } = await sharp(file).resize(8, 8, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const average = data.reduce((sum, value) => sum + value, 0) / data.length;
  let bits = "";
  for (const value of data) bits += value >= average ? "1" : "0";
  return bits;
}

export function hashDistance(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let distance = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) distance++;
  return distance;
}

async function isLowQuality(file: string): Promise<boolean> {
  const stats = await sharp(file).stats();
  const channel = stats.channels[0]!;
  return channel.stdev < 6;
}

async function callFireworks(model: string, prompt: string, seed: number, hero: boolean): Promise<Buffer> {
  const apiKey = process.env.FIREWORKS_API_KEY;
  if (!apiKey) throw new Error("FIREWORKS_API_KEY is not set (or run with --mock)");
  const cfg = loadEngineConfig();
  assertCanSpend(hero ? cfg.prices.image_hero_usd : cfg.prices.image_fill_usd, "images");
  const res = await fetch(`${FIREWORKS}/${modelId(model)}/text_to_image`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "image/jpeg", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      prompt: prompt.slice(0, 1800),
      aspect_ratio: "9:16",
      num_inference_steps: hero ? 28 : 4,
      guidance_scale: hero ? 3.5 : 3,
      seed,
    }),
  });
  if (!res.ok) throw new Error(`Fireworks image ${res.status}: ${(await res.text()).slice(0, 200)}`);
  recordCost({
    stage: "images",
    provider: "fireworks",
    model: modelId(model),
    usd: hero ? cfg.prices.image_hero_usd : cfg.prices.image_fill_usd,
  });
  return Buffer.from(await res.arrayBuffer());
}

export async function generateImage(options: {
  prompt: string;
  hero: boolean;
  seed: number;
  videoCode: string;
  mock: boolean;
  index: number;
}): Promise<GeneratedImage> {
  const cfg = loadEngineConfig();
  const throttled = budgetStatus().mode === "throttle";
  const model = options.mock
    ? "mock"
    : throttled || !options.hero
      ? cfg.models.image_fill
      : cfg.models.image_hero;
  const width = Math.round(cfg.video.width * 1.06);
  const height = Math.round(cfg.video.height * 1.06);
  const hash = contentHash(model, options.prompt, width, height, options.seed, options.mock ? "art-v2" : "");
  const dir = path.join(CACHE_DIR, "images");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${hash}.jpg`);

  const existing = get<{ phash: string }>("SELECT phash FROM assets WHERE hash = ?", hash);
  if (existing) {
    return { file, hash, model, phash: existing.phash, source: options.mock ? "generated in-house" : "Fireworks", license: options.mock ? "CC0" : "Fireworks FLUX commercial" };
  }

  if (options.mock) {
    await generateFallbackImage(file, options.prompt, width, height, options.seed + options.index);
  } else {
    const body = await callFireworks(model, options.prompt, options.seed, options.hero);
    await sharp(body).resize(width, height, { fit: "cover", kernel: "lanczos3" }).jpeg({ quality: 90 }).toFile(file);
  }

  if (!options.mock && (await isLowQuality(file))) {
    log.warn({ hash }, "image failed QC, regenerating once");
    const retryBody = await callFireworks(model, options.prompt, options.seed + 1, options.hero);
    await sharp(retryBody).resize(width, height, { fit: "cover", kernel: "lanczos3" }).jpeg({ quality: 90 }).toFile(file);
  }

  const phash = await perceptualHash(file);
  const recent = all<{ phash: string | null }>("SELECT phash FROM assets WHERE phash IS NOT NULL ORDER BY id DESC LIMIT 60");
  const duplicate = recent.find((row) => row.phash && hashDistance(row.phash, phash) < 4);
  if (duplicate && !options.mock) {
    log.warn({ hash }, "image too similar to a recent asset, regenerating once");
    const retryBody = await callFireworks(model, options.prompt, options.seed + 2, options.hero);
    await sharp(retryBody).resize(width, height, { fit: "cover", kernel: "lanczos3" }).jpeg({ quality: 90 }).toFile(file);
  }

  run(
    `INSERT OR REPLACE INTO assets (kind, hash, path, source, license_json, phash, meta_json, created_at)
     VALUES ('image', ?, ?, ?, ?, ?, ?, ?)`,
    hash,
    file,
    options.mock ? "generated" : "fireworks",
    JSON.stringify({ license: options.mock ? "CC0" : "Fireworks FLUX commercial usage", model }),
    phash,
    JSON.stringify({ prompt: options.prompt, seed: options.seed, videoCode: options.videoCode }),
    new Date().toISOString(),
  );

  return { file, hash, model, phash, source: options.mock ? "generated" : "Fireworks", license: "Fireworks FLUX commercial usage" };
}
