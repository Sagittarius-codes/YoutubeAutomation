import { bundle } from "@remotion/bundler";
import { openBrowser, renderMedia, selectComposition } from "@remotion/renderer";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PUBLIC_DIR, ROOT, config } from "./config.ts";
import type { Manifest } from "./manifest.ts";
import { log } from "./log.ts";

let cachedBundle: string | null = null;
let cachedForCode: string | null = null;

/**
 * Bundles the Remotion project, reusing the result for the same video.
 *
 * The bundle *copies* the public dir at bundle time, so a bundle built for e001 does not
 * contain the shot files staged for e002 — reusing it makes every video after the first
 * fail with "Error loading image ... shot-00.jpg". The old one-video-per-process flow
 * hid this. Bundling costs ~2-3 s, which is nothing next to a render, so it is keyed on
 * the video code and rebuilt whenever that changes.
 */
async function getBundle(code: string): Promise<string> {
  if (cachedBundle && cachedForCode === code && existsSync(cachedBundle)) return cachedBundle;
  log.info("render: bundling Remotion project");
  const started = Date.now();
  cachedBundle = await bundle({
    entryPoint: path.join(ROOT, "remotion", "index.ts"),
    publicDir: PUBLIC_DIR,
    onProgress: () => {},
  });
  cachedForCode = code;
  log.ok(`render: bundled in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return cachedBundle;
}

export type RenderInput = {
  manifest: Manifest;
  /** Absolute paths of shot assets, keyed by shot idx. */
  assets: Map<number, string>;
  outFile: string;
};

/**
 * Copies each shot's still into the Remotion public dir under a safe name, then
 * rewrites the manifest to point at those names. Remotion can only load staticFile().
 */
function stageAssets(manifest: Manifest, assets: Map<number, string>): Manifest {
  const folder = path.join(PUBLIC_DIR, manifest.code);
  mkdirSync(folder, { recursive: true });
  const shots = manifest.shots.map((shot) => {
    const source = assets.get(shot.idx);
    if (!source || !existsSync(source)) return shot;
    const name = `shot-${String(shot.idx).padStart(2, "0")}.jpg`;
    copyFileSync(source, path.join(folder, name));
    return { ...shot, asset: `${manifest.code}/${name}` };
  });
  return { ...manifest, shots };
}

export async function renderVideo(input: RenderInput): Promise<{ file: string; seconds: number }> {
  const cfg = config();
  const manifest = stageAssets(input.manifest, input.assets);
  const serveUrl = await getBundle(manifest.code);

  // One browser instance is shared by selectComposition and renderMedia.
  //
  // Headless Chromium here takes far longer than Remotion's 30 s default to attach to
  // the local bundler server, which surfaced as "ERR_CONNECTION_RESET". Reusing a
  // single instance also avoids paying that startup cost twice.
  mkdirSync(path.dirname(input.outFile), { recursive: true });
  const browser = await openBrowser("chrome", { chromiumOptions: { gl: "swangle" } });

  try {
    const composition = await selectComposition({
      serveUrl,
      id: "Short",
      inputProps: manifest,
      puppeteerInstance: browser,
      timeoutInMilliseconds: 600_000,
    });

    log.info(`render: ${manifest.durationInFrames} frames at ${manifest.fps}fps`);
    const started = Date.now();
    // Log on quarter marks, not on "pct % 25 === 0": every frame below 1% rounds to
    // zero and would print "0%" a few hundred times.
    let lastQuarter = -1;
    await renderMedia({
      composition,
      serveUrl,
      codec: "h264",
      outputLocation: input.outFile,
      inputProps: manifest,
      puppeteerInstance: browser,
      crf: cfg.video.crf,
      pixelFormat: "yuv420p",
      // Capped at 3. This machine has 16 cores, so cpus/2 spawned 8 Chromium
      // workers, which saturated the CPU and left orphaned browsers behind when the
      // render was interrupted. A small worker pool is slower in theory but actually
      // finishes, which is what matters.
      concurrency: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))),
      timeoutInMilliseconds: 1_800_000,
      onProgress: ({ progress }) => {
        const quarter = Math.floor(progress * 4);
        if (quarter <= lastQuarter) return;
        lastQuarter = quarter;
        log.info(`render: ${quarter * 25}%`);
      },
    });
    log.ok(`render: encoded in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    await browser.close({ silent: true });
  }

  if (!existsSync(input.outFile)) throw new Error("render: Remotion produced no file");
  if (statSync(input.outFile).size < 10_000) throw new Error("render: output file is suspiciously small");
  return { file: input.outFile, seconds: manifest.durationInFrames / manifest.fps };
}
