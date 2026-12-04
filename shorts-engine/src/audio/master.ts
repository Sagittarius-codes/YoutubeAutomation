import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import ffmpegStatic from "ffmpeg-static";

export const FFMPEG = (ffmpegStatic as unknown as string) || "ffmpeg";

export function ffmpeg(args: string[], cwd?: string): string {
  if (!existsSync(FFMPEG) && FFMPEG !== "ffmpeg") throw new Error(`ffmpeg not found at ${FFMPEG}`);
  return execFileSync(FFMPEG, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024 });
}

export function masterToFile(inputWav: string, outWav: string, dir: string): string {
  mkdirSync(path.dirname(outWav), { recursive: true });
  ffmpeg(
    [
      "-y",
      "-i",
      inputWav,
      "-af",
      // loudnorm hits the integrated target; -2 dBFS leaves room for AAC true-peak overshoot.
      "loudnorm=I=-14:TP=-2:LRA=9,alimiter=limit=0.794:attack=5:release=50:level=disabled",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      outWav,
    ],
    dir,
  );
  return outWav;
}

export function muxVideo(videoFile: string, masteredWav: string, outFile: string, dir: string): string {
  mkdirSync(path.dirname(outFile), { recursive: true });
  ffmpeg(
    [
      "-y",
      "-i",
      videoFile,
      "-i",
      masteredWav,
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

export function measureLoudness(file: string): { integrated: number; truePeak: number } {
  const result = spawnSync(
    FFMPEG,
    ["-hide_banner", "-nostats", "-i", file, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024 },
  );
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const matches = text.match(/\{[\s\S]*?\}/g) ?? [];
  const payload = matches.find((block) => block.includes("input_i"));
  if (!payload) throw new Error("loudnorm produced no report");
  const report = JSON.parse(payload) as { input_i: string; input_tp: string };
  return { integrated: Number(report.input_i), truePeak: Number(report.input_tp) };
}

export function extractCover(videoFile: string, atSeconds: number, outFile: string, dir: string): string {
  ffmpeg(["-y", "-ss", atSeconds.toFixed(2), "-i", videoFile, "-frames:v", "1", "-q:v", "2", outFile], dir);
  return outFile;
}

export function ffprobeJson(file: string): Record<string, unknown> {
  const probe = execFileSync(FFMPEG, ["-hide_banner", "-i", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  void probe;
  return {};
}
