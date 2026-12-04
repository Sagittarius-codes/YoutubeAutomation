import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import sharp from "sharp";
import ffprobeStatic from "ffprobe-static";
import { FFMPEG, ffmpeg, measureLoudness } from "../audio/master.ts";
import type { RenderManifest } from "../core/schemas.ts";
import type { Skin } from "../core/schemas.ts";
import { scanInternalCode } from "./policy.ts";
import { firstSixWords, jaccard5Gram } from "./similarity.ts";
import { all } from "../core/db.ts";
import { loadEngineConfig } from "../core/config.ts";

export type QcCheck = { name: string; passed: boolean; detail: string; owner: string };
export type QcReport = { passed: boolean; checks: QcCheck[]; loudness?: { integrated: number; truePeak: number } };

const FFPROBE = (ffprobeStatic as unknown as { path: string }).path ?? "ffprobe";

function probe(file: string) {
  const raw = execFileSync(
    FFPROBE,
    ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  return JSON.parse(raw) as {
    streams: { codec_type: string; codec_name: string; width?: number; height?: number; r_frame_rate?: string; channels?: number }[];
    format: { duration?: string };
  };
}

function stderr(args: string[]): string {
  const result = spawnSync(FFMPEG, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024 });
  return result.stderr ?? "";
}

export type QcContext = {
  file: string;
  seconds: number;
  manifest: RenderManifest;
  skin: Skin;
  lines: string[];
  hook: string;
  bucket: "short" | "mid" | "long";
  contractOk: boolean;
  variationOk: boolean;
  metadata?: { title: string; description: string; tags: string[]; pinned_comment: string };
  videoCode: string;
};

export async function runQc(ctx: QcContext): Promise<QcReport> {
  const cfg = loadEngineConfig();
  const checks: QcCheck[] = [];
  const push = (name: string, passed: boolean, detail: string, owner: string) => checks.push({ name, passed, detail, owner });

  const [bucketMin, bucketMax] = cfg.video.length_buckets[ctx.bucket];
  push(
    "duration",
    ctx.seconds >= bucketMin - 3 && ctx.seconds <= bucketMax + 3 && ctx.seconds >= 20 && ctx.seconds <= 50,
    `${ctx.seconds.toFixed(1)}s vs bucket ${bucketMin}-${bucketMax}s`,
    "writer",
  );

  const info = probe(ctx.file);
  const videoStream = info.streams.find((stream) => stream.codec_type === "video");
  const audioStream = info.streams.find((stream) => stream.codec_type === "audio");
  const fps = videoStream?.r_frame_rate ? Number(videoStream.r_frame_rate.split("/")[0]) / Number(videoStream.r_frame_rate.split("/")[1]) : 0;
  push(
    "streams",
    videoStream?.codec_name === "h264" && audioStream?.codec_name === "aac" && audioStream?.channels === 2 && videoStream?.width === cfg.video.width && videoStream?.height === cfg.video.height && Math.abs(fps - cfg.video.fps) < 0.5,
    `${videoStream?.codec_name} ${videoStream?.width}x${videoStream?.height} @${fps.toFixed(1)}, ${audioStream?.codec_name} ${audioStream?.channels}ch`,
    "composer",
  );

  let loudness: { integrated: number; truePeak: number } | undefined;
  try {
    loudness = measureLoudness(ctx.file);
    push(
      "loudness",
      Math.abs(loudness.integrated + 14) <= 1 && loudness.truePeak <= -1,
      `${loudness.integrated.toFixed(1)} LUFS, ${loudness.truePeak.toFixed(1)} dBTP`,
      "audio",
    );
  } catch (error) {
    push("loudness", false, error instanceof Error ? error.message : "measurement failed", "audio");
  }

  const silence = stderr(["-hide_banner", "-i", ctx.file, "-af", "silencedetect=n=-40dB:d=0.6", "-f", "null", "-"]);
  const silentGaps = [...silence.matchAll(/silence_duration: ([\d.]+)/g)].map((match) => Number(match[1]));
  push("silence", silentGaps.every((gap) => gap < 0.6), silentGaps.length ? `gaps: ${silentGaps.join(", ")}s` : "no gap over 0.6s", "audio");

  const black = stderr(["-hide_banner", "-i", ctx.file, "-vf", "blackdetect=d=0.1:pix_th=0.10,freezedetect=n=0.001:d=0.4", "-an", "-f", "null", "-"]);
  const blackHits = [...black.matchAll(/black_duration: ([\d.]+)/g)].map((match) => Number(match[1])).filter((d) => d > 0.4);
  const freezeHits = [...black.matchAll(/freeze_duration: ([\d.]+)/g)].map((match) => Number(match[1])).filter((d) => d > 0.4);
  push("black_or_frozen", blackHits.length === 0 && freezeHits.length === 0, `black ${blackHits.length}, frozen ${freezeHits.length}`, "composer");

  const frameFile = `${ctx.file}.firstframe.jpg`;
  ffmpeg(["-y", "-ss", "0.1", "-i", ctx.file, "-frames:v", "1", "-q:v", "3", frameFile]);
  if (existsSync(frameFile)) {
    const stats = await sharp(frameFile).stats();
    const stdev = stats.channels[0]?.stdev ?? 0;
    push("first_frame", stdev > 4, `first frame stdev ${stdev.toFixed(1)}`, "composer");
  } else {
    push("first_frame", false, "could not extract first frame", "composer");
  }

  push(
    "captions",
    ctx.manifest.skin.caption.words_visible >= 3 && ctx.manifest.skin.caption.words_visible <= 5 && ctx.manifest.skin.caption.max_lines <= 3 && ctx.manifest.captions.length > 0,
    `${ctx.manifest.captions.length} words, ${ctx.manifest.skin.caption.words_visible} visible, ${ctx.manifest.skin.caption.max_lines} max lines`,
    "composer",
  );

  const hookWords = ctx.hook.split(/\s+/).filter(Boolean).length;
  const recentHooks = all<{ hook_text: string | null }>("SELECT hook_text FROM videos WHERE hook_text IS NOT NULL AND code != ? ORDER BY id DESC LIMIT 60", ctx.videoCode);
  const repeatedHook = recentHooks.some((row) => row.hook_text && firstSixWords(row.hook_text) === firstSixWords(ctx.hook));
  push("hook", hookWords <= 9 && !repeatedHook, `${hookWords} words${repeatedHook ? ", repeats a recent opening" : ""}`, "writer");

  const recentScripts = all<{ lines_json: string }>(
    "SELECT lines_json FROM script_versions WHERE video_id != (SELECT id FROM videos WHERE code = ?) ORDER BY id DESC LIMIT 30",
    ctx.videoCode,
  );
  const worst = recentScripts.reduce((max, row) => Math.max(max, jaccard5Gram(ctx.lines.join(" "), (JSON.parse(row.lines_json) as string[]).join(" "))), 0);
  push("script_similarity", worst <= cfg.variation.script_similarity_max, `max 5-gram Jaccard ${worst.toFixed(2)}`, "writer");

  push("variation", ctx.variationOk, ctx.variationOk ? "all variation rules satisfied" : "variation rule failed", "orchestrator");
  push("factcheck", ctx.contractOk, ctx.contractOk ? "all claims supported" : "unresolved claim", "factcheck");

  // internalCode and asset paths are tracking/loading data; only on-screen text is drawn.
  const drawnText = [
    ctx.manifest.hookText,
    ...ctx.manifest.captions.map((caption) => caption.word),
    ...ctx.manifest.shots.map((shot) => shot.overlayText ?? ""),
  ].join(" ");
  push("internal_code", !scanInternalCode(drawnText, ctx.videoCode), "code absent from drawn text", "composer");

  if (ctx.metadata) {
    const metaText = [ctx.metadata.title, ctx.metadata.description, ...ctx.metadata.tags, ctx.metadata.pinned_comment].join("\n");
    push("metadata", !scanInternalCode(metaText, ctx.videoCode) && ctx.metadata.title.length <= 55, `title ${ctx.metadata.title.length} chars`, "publish");
  }

  const band = ctx.skin.safe_area.caption_band;
  push("safe_area", band[0] > ctx.skin.safe_area.top && band[1] < cfg.video.height - ctx.skin.safe_area.bottom, `caption band ${band[0]}-${band[1]}`, "composer");

  return { passed: checks.every((check) => check.passed), checks, loudness };
}
