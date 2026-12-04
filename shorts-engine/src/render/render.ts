import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR, ROOT } from "../core/config.ts";
import { log } from "../core/logger.ts";
import { ffmpeg } from "../audio/master.ts";
import type { RenderManifest } from "../core/schemas.ts";

const PUBLIC_DIR = path.join(DATA_DIR, "remotion-public");

/** Remotion can only load assets served from its public dir, never file:// URLs. */
function stageAssetsForBrowser(manifest: RenderManifest): RenderManifest {
  // Prefix so the tracking code never appears as a standalone token in drawn path text.
  const folderName = `v${manifest.internalCode}`;
  const folder = path.join(PUBLIC_DIR, folderName);
  mkdirSync(folder, { recursive: true });
  const next: RenderManifest = { ...manifest, shots: manifest.shots.map((shot) => ({ ...shot })) };
  next.shots.forEach((shot, index) => {
    if (!shot.assetPath || !existsSync(shot.assetPath)) return;
    const extension = path.extname(shot.assetPath) || ".jpg";
    const name = `asset-${String(index).padStart(2, "0")}${extension}`;
    copyFileSync(shot.assetPath, path.join(folder, name));
    shot.assetPath = `${folderName}/${name}`;
  });
  return next;
}

async function getBundle(): Promise<string> {
  log.info({}, "render: bundling Remotion project");
  return bundle({
    entryPoint: path.join(ROOT, "src", "render", "remotion", "index.ts"),
    publicDir: PUBLIC_DIR,
    onProgress: () => {},
  });
}

export type RenderResult = { file: string; contactSheet: string; seconds: number; frames: number };

/** Renders video-only frames; audio is mastered and muxed afterwards. */
export async function renderShort(input: RenderManifest, outFile: string, concurrency?: number): Promise<RenderResult> {
  const manifest = stageAssetsForBrowser(input);
  const serveUrl = await getBundle();
  const composition = await selectComposition({
    serveUrl,
    id: "Short",
    inputProps: manifest,
  });

  mkdirSync(path.dirname(outFile), { recursive: true });
  const silent = outFile;

  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    outputLocation: silent,
    inputProps: manifest,
    crf: 18,
    pixelFormat: "yuv420p",
    concurrency: concurrency ?? Math.max(1, Math.floor(os.cpus().length / 2)),
    chromiumOptions: { gl: "swangle" },
    timeoutInMilliseconds: 120_000,
  });

  if (!existsSync(silent)) throw new Error("Remotion produced no video file");
  return {
    file: silent,
    contactSheet: "",
    seconds: manifest.durationInFrames / manifest.fps,
    frames: manifest.durationInFrames,
  };
}

export function muxAudio(videoFile: string, wavFile: string, outFile: string): string {
  const dir = path.dirname(outFile);
  mkdirSync(dir, { recursive: true });
  ffmpeg(
    [
      "-y",
      "-i",
      videoFile,
      "-i",
      wavFile,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      outFile,
    ],
    dir,
  );
  return outFile;
}

export function contactSheet(videoFile: string, seconds: number, outFile: string): string {
  const dir = path.dirname(outFile);
  mkdirSync(dir, { recursive: true });
  const every = Math.max(1, Math.round(seconds / 24));
  ffmpeg(
    [
      "-y",
      "-i",
      videoFile,
      "-vf",
      `fps=1/${every},scale=270:480,tile=4x6`,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      outFile,
    ],
    dir,
  );
  return outFile;
}
