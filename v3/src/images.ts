import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { CACHE_DIR, config } from "./config.ts";
import { assetRow, saveAsset } from "./db.ts";
import { log } from "./log.ts";

const IMAGE_DIR = path.join(CACHE_DIR, "images");

function hashOf(...parts: (string | number)[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

/** Pollinations free tier is 1 image / 45 s / IP; this is the process-wide pacer. */
let lastRequestAt = 0;

async function pace(): Promise<void> {
  const wait = config().images.min_seconds_between * 1000 - (Date.now() - lastRequestAt);
  if (wait > 0) {
    log.info(`image pacer: waiting ${(wait / 1000).toFixed(1)}s (free tier allows 1 image / 45s)`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  lastRequestAt = Date.now();
}

export type ImageResult = { file: string; hash: string; provider: string; cached: boolean };

/** Retries transient capacity and rate-limit responses with a growing backoff. */
async function fetchWithRetry(url: URL, attempts: number): Promise<Buffer> {
  let lastError = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await pace();
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { "user-agent": "LogicWeird/3.0 (+shorts pipeline)" },
        signal: AbortSignal.timeout(180_000),
      });
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      log.warn(`image attempt ${attempt}/${attempts} network error: ${lastError}`);
      await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
      continue;
    }

    if (res.ok) {
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length >= 4096) return buffer;
      lastError = `response too small (${buffer.length} bytes) — likely an error page`;
    } else {
      const body = await res.text();
      lastError = `${res.status}: ${body.slice(0, 180)}`;
      const transient = res.status === 429 || res.status === 402 || res.status === 503 || res.status >= 500;
      if (!transient) throw new Error(`image request failed ${lastError}`);
      const hinted = /retry after (\d+)/i.exec(body)?.[1];
      const wait = hinted ? Number(hinted) * 1000 + 2000 : Math.min(60_000, 8000 * attempt);
      log.warn(`image attempt ${attempt}/${attempts} got ${res.status}; waiting ${(wait / 1000).toFixed(0)}s`);
      await new Promise((resolve) => setTimeout(resolve, wait));
      continue;
    }
    log.warn(`image attempt ${attempt}/${attempts}: ${lastError}`);
    await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
  }
  throw new Error(`image generation failed after ${attempts} attempts — last error: ${lastError}`);
}

/**
 * Fetches a cinematic still and normalises it to 1080x1920.
 *
 * Pollinations stamps a watermark in the bottom-right corner. We crop the bottom band
 * off before cover-fitting, which is why the source is requested taller than 9:16.
 */
export async function generateImage(prompt: string, seed: number, code: string | null): Promise<ImageResult> {
  const cfg = config();
  const hash = hashOf("pollinations", prompt, seed, cfg.images.width, cfg.images.height);
  mkdirSync(IMAGE_DIR, { recursive: true });
  const file = path.join(IMAGE_DIR, `${hash}.jpg`);

  const known = assetRow(hash);
  if (known && existsSync(known.path)) {
    return { file: known.path, hash, provider: "pollinations", cached: true };
  }

  const url = new URL(`${cfg.images.endpoint}/${encodeURIComponent(prompt)}`);
  url.searchParams.set("width", String(cfg.images.width));
  url.searchParams.set("height", String(cfg.images.height));
  url.searchParams.set("seed", String(seed));
  url.searchParams.set("nologo", "true");
  url.searchParams.set("enhance", "false");

  // The free tier returns 429/402 for rate limits and 503 when the shared model is
  // saturated. Both are transient, so a paid script must not die on them.
  const buffer = await fetchWithRetry(url, 5);
  if (buffer.length < 4096) throw new Error(`image response too small (${buffer.length} bytes) — likely an error page`);

  const meta = await sharp(buffer).metadata();
  if (!meta.width || !meta.height) throw new Error("image has no dimensions");

  // Drop the watermark band, then cover-fit to the vertical frame.
  const keepHeight = Math.max(1, Math.floor(meta.height * (1 - cfg.images.crop_bottom_fraction)));
  await sharp(buffer)
    .extract({ left: 0, top: 0, width: meta.width, height: keepHeight })
    .resize(cfg.video.width, cfg.video.height, { fit: "cover", position: "top", kernel: "lanczos3" })
    .jpeg({ quality: cfg.images.quality })
    .toFile(file);

  saveAsset({ code, kind: "image", hash, path: file, meta: { prompt, seed, provider: "pollinations" } });
  return { file, hash, provider: "pollinations", cached: false };
}

/** Rejects near-black or near-uniform frames so a failed generation can't reach the video. */
export async function imageQuality(file: string): Promise<{ ok: boolean; reason?: string; stdev: number; mean: number }> {
  const stats = await sharp(file).stats();
  const channels = stats.channels;
  const stdev = channels.reduce((sum, c) => sum + c.stdev, 0) / channels.length;
  const mean = channels.reduce((sum, c) => sum + c.mean, 0) / channels.length;
  if (mean < 8) return { ok: false, reason: "frame is essentially black", stdev, mean };
  if (stdev < 12) return { ok: false, reason: "frame is nearly uniform (no detail)", stdev, mean };
  return { ok: true, stdev, mean };
}

export function imageBytes(file: string): Buffer {
  return readFileSync(file);
}

export function writeLocalImage(file: string, data: Buffer): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}
