import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR } from "../core/config.ts";
import { fetchWithRetry } from "../core/retry.ts";
import { loadEngineConfig } from "../core/config.ts";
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

type PexelsVideo = {
  id: number;
  url: string;
  user?: { name?: string; url?: string };
  video_files?: { link: string; width: number; height: number; file_type: string; quality?: string }[];
};

/** Searches portrait clips 5 to 15 seconds and downloads the best one. */
export async function findStockClip(query: string, seconds: number, mock: boolean): Promise<StockClip | null> {
  const dir = path.join(CACHE_DIR, "stock");
  mkdirSync(dir, { recursive: true });
  const hash = contentHash("stock", query, Math.ceil(seconds));

  if (mock) {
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

  const key = process.env.PEXELS_API_KEY;
  if (!key) throw new Error("PEXELS_API_KEY is not set (or run with --mock)");

  const res = await fetchWithRetry(
    `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=portrait&per_page=8&size=medium`,
    { headers: { authorization: key } },
  );
  if (!res.ok) throw new Error(`Pexels ${res.status}`);
  const json = (await res.json()) as { videos?: PexelsVideo[] };

  const candidates: { video: PexelsVideo; file: NonNullable<PexelsVideo["video_files"]>[number] }[] = [];
  for (const video of json.videos ?? []) {
    const files = (video.video_files ?? [])
      .filter((file) => file.file_type === "video/mp4" && file.height >= 1080 && file.height > file.width)
      .sort((a, b) => Math.abs(a.height - 1920) - Math.abs(b.height - 1920));
    const best = files[0];
    if (best) candidates.push({ video, file: best });
  }
  const choice = candidates[0];
  if (!choice) return null;

  const file = path.join(dir, `${hash}.mp4`);
  const download = await fetchWithRetry(choice.file.link);
  if (!download.ok) throw new Error(`Pexels download ${download.status}`);
  writeFileSync(file, Buffer.from(await download.arrayBuffer()));

  return {
    id: String(choice.video.id),
    file,
    source: "Pexels",
    license: "Pexels License (free for commercial use, no attribution required)",
    sourceUrl: choice.video.url,
    attribution: choice.video.user?.name ? `Footage: ${choice.video.user.name} / Pexels` : "",
    isVideo: true,
  };
}

export function stockPlaceholder(query: string, seconds: number) {
  const cfg = loadEngineConfig();
  return { query, seconds, width: cfg.video.width, height: cfg.video.height };
}
