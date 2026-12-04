import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR, loadEngineConfig } from "../core/config.ts";
import { fetchWithRetry } from "../core/retry.ts";
import { contentHash } from "./cache.ts";
import { generateFallbackImage } from "./images.ts";

export type StockClip = {
  id: string;
  file: string;
  source: string;
  license: string;
  sourceUrl: string;
  attribution: string;
  isVideo: boolean;
};

export type StockSearchOpts = { orientation?: "portrait" | "landscape"; perPage?: number };

export interface StockProvider {
  readonly name: string;
  search(query: string, opts?: StockSearchOpts): Promise<StockCandidate[]>;
  download(candidate: StockCandidate): Promise<StockClip>;
}

export type StockCandidate = {
  id: string;
  url: string;          // page/source url
  downloadUrl: string;  // direct media url
  width: number;
  height: number;
  duration: number;
  user?: string;
};

/** Returns true when stock footage is enabled in config. */
export function stockEnabled(): boolean {
  const cfg = loadEngineConfig() as { stock?: { enabled?: boolean } };
  return cfg.stock?.enabled === true;
}

/** Max share of stock shots allowed in a video (0 when disabled). */
export function stockMaxShare(): number {
  if (!stockEnabled()) return 0;
  const cfg = loadEngineConfig() as { stock?: { max_share?: number } };
  return cfg.stock?.max_share ?? 0.25;
}

// ---------- Pixabay provider ----------

const PIXABAY_BASE = "https://pixabay.com/api/videos/";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

type PixabayHit = {
  id: number;
  pageURL: string;
  user: string;
  duration: number;
  videos?: {
    large?: { url: string; width: number; height: number };
    medium?: { url: string; width: number; height: number };
    small?: { url: string; width: number; height: number };
    tiny?: { url: string; width: number; height: number };
  };
};

type PixabayResponse = { total: number; hits: PixabayHit[] };

function cachePath(key: string): string {
  const dir = path.join(CACHE_DIR, "stock", "pixabay-cache");
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${key}.json`);
}

function readCache(key: string): PixabayResponse | null {
  const file = cachePath(key);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { savedAt: number; data: PixabayResponse };
    if (Date.now() - raw.savedAt > CACHE_TTL_MS) return null;
    return raw.data;
  } catch {
    return null;
  }
}

function writeCache(key: string, data: PixabayResponse): void {
  const file = cachePath(key);
  writeFileSync(file, JSON.stringify({ savedAt: Date.now(), data }));
}

export class PixabayProvider implements StockProvider {
  readonly name = "pixabay";

  async search(query: string, opts?: StockSearchOpts): Promise<StockCandidate[]> {
    const key = process.env.PIXABAY_API_KEY;
    if (!key) throw new Error("PIXABAY_API_KEY is not set (or run with --mock / stock.enabled=false)");

    const cacheKey = contentHash("pixabay-search", query, opts?.perPage ?? 12);
    let json = readCache(cacheKey);
    if (!json) {
      const url = `${PIXABAY_BASE}?key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&video_type=film&per_page=${opts?.perPage ?? 12}&safesearch=true`;
      const res = await fetchWithRetry(url);
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after") ?? "5");
        await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
        const retry = await fetchWithRetry(url);
        if (!retry.ok) throw new Error(`Pixabay ${retry.status}`);
        json = (await retry.json()) as PixabayResponse;
      } else if (!res.ok) {
        throw new Error(`Pixabay ${res.status}`);
      } else {
        json = (await res.json()) as PixabayResponse;
      }
      writeCache(cacheKey, json);
    }

    const candidates: StockCandidate[] = [];
    for (const hit of json.hits ?? []) {
      const files = hit.videos ?? {};
      // prefer 1080p or better, landscape clips get cropped to 9:16 later
      const choice = files.large ?? files.medium ?? files.small ?? files.tiny;
      if (!choice) continue;
      candidates.push({
        id: String(hit.id),
        url: hit.pageURL,
        downloadUrl: choice.url,
        width: choice.width,
        height: choice.height,
        duration: hit.duration,
        user: hit.user,
      });
    }
    // prefer higher resolution
    candidates.sort((a, b) => b.width * b.height - a.width * a.height);
    return candidates;
  }

  async download(candidate: StockCandidate): Promise<StockClip> {
    const dir = path.join(CACHE_DIR, "stock");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${candidate.id}.mp4`);
    if (!existsSync(file)) {
      const res = await fetchWithRetry(candidate.downloadUrl);
      if (!res.ok) throw new Error(`Pixabay download ${res.status}`);
      writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    }
    return {
      id: candidate.id,
      file,
      source: "Pixabay",
      license: "Pixabay License (free for commercial use, no attribution required)",
      sourceUrl: candidate.url,
      attribution: candidate.user ? `Footage: ${candidate.user} / Pixabay` : "",
      isVideo: true,
    };
  }
}

/** Searches portrait clips 5 to 15 seconds and downloads the best one. */
export async function findStockClip(query: string, seconds: number, mock: boolean): Promise<StockClip | null> {
  const dir = path.join(CACHE_DIR, "stock");
  mkdirSync(dir, { recursive: true });
  const hash = contentHash("stock", query, Math.ceil(seconds));

  if (mock || !stockEnabled()) {
    const file = path.join(dir, `${hash}.jpg`);
    await generateFallbackImage(file, query, 1080, 1920, 4242);
    return {
      id: `mock-${hash.slice(0, 8)}`,
      file,
      source: "generated in-house",
      license: "CC0",
      sourceUrl: "",
      attribution: "",
      isVideo: false,
    };
  }

  const provider: StockProvider = new PixabayProvider();
  const candidates = await provider.search(query, { perPage: 12 });
  // prefer clips of 1080p or better and 5-15s
  const suitable = candidates.filter((c) => c.height >= 1080 && c.duration >= 4 && c.duration <= 20);
  const choice = (suitable.length ? suitable : candidates)[0];
  if (!choice) return null;
  return provider.download(choice);
}

export function stockPlaceholder(query: string, seconds: number) {
  const cfg = loadEngineConfig();
  return { query, seconds, width: cfg.video.width, height: cfg.video.height };
}
