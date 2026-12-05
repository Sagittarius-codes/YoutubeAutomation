import { existsSync, statSync } from "node:fs";
import { config } from "./config.ts";
import { frameActivity, measureLoudness, probe } from "./audio.ts";

export type Check = { name: string; ok: boolean; detail: string };

export type QcReport = { passed: boolean; checks: Check[]; hardFailures: string[] };

/**
 * The mock-asset guard.
 *
 * v2's defining failure was that mock assets were indistinguishable from real ones at
 * the end of the pipeline. Here every asset is recorded with its provider, so a real
 * run can refuse to publish anything that was generated offline.
 */
export function assertNoMockAssets(providers: string[]): void {
  const mocks = providers.filter((provider) => /mock|fallback|placeholder|synth-art/i.test(provider));
  if (mocks.length) {
    throw new Error(`QC: refusing to pass — ${mocks.length} mock asset(s) detected (${mocks.join(", ")})`);
  }
}

export async function runQc(options: {
  videoFile: string;
  expectedSeconds: number;
  imageProviders: string[];
  minCaptionFrameGap?: number;
}): Promise<QcReport> {
  const cfg = config();
  const checks: Check[] = [];
  const hardFailures: string[] = [];

  const add = (name: string, ok: boolean, detail: string, hard = true) => {
    checks.push({ name, ok, detail });
    if (!ok && hard) hardFailures.push(`${name}: ${detail}`);
  };

  if (!existsSync(options.videoFile)) {
    return { passed: false, checks: [{ name: "file", ok: false, detail: "output file missing" }], hardFailures: ["output file missing"] };
  }

  const size = statSync(options.videoFile).size;
  add("file size", size > 500_000, `${(size / 1_048_576).toFixed(1)} MB`);

  const info = probe(options.videoFile);
  add("resolution", info.width === cfg.video.width && info.height === cfg.video.height, `${info.width}x${info.height}`);
  add("fps", Math.abs(info.fps - cfg.video.fps) < 0.5, `${info.fps.toFixed(2)}`);
  add("video codec", info.videoCodec === "h264", info.videoCodec);
  add("audio track", info.hasAudio, info.hasAudio ? info.audioCodec : "missing");

  const drift = Math.abs(info.durationSeconds - options.expectedSeconds);
  add("duration", drift < 1.5, `${info.durationSeconds.toFixed(2)}s (expected ${options.expectedSeconds.toFixed(2)}s)`);

  if (info.hasAudio) {
    const loudness = measureLoudness(options.videoFile);
    add(
      "loudness",
      Math.abs(loudness.integrated - cfg.audio.loudness_lufs) <= 2,
      `${loudness.integrated.toFixed(1)} LUFS (target ${cfg.audio.loudness_lufs})`,
    );
    add("true peak", loudness.truePeak <= -0.5, `${loudness.truePeak.toFixed(1)} dBTP`);
  }

  const activity = frameActivity(options.videoFile, info.durationSeconds, 14);
  add("motion", activity.minDiff > 0.15, `min frame delta ${activity.minDiff.toFixed(3)}`);

  // Soft check: mock assets are a warning unless a real run asserts against them.
  const mockCount = options.imageProviders.filter((provider) => /mock|fallback/i.test(provider)).length;
  add("asset provenance", mockCount === 0, `${mockCount} mock image(s)`, false);

  return { passed: hardFailures.length === 0, checks, hardFailures };
}

export function printQc(report: QcReport): void {
  for (const check of report.checks) {
    process.stdout.write(`  ${check.ok ? "✓" : "✗"} ${check.name.padEnd(18)} ${check.detail}\n`);
  }
}
