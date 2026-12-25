/**
 * Test helpers: a throwaway config + SQLite file per suite, so no test can touch
 * `v4/data/v4.db` and a failing run never leaves cap state behind for a real episode.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetConfig, ROOT } from "../src/config.ts";

export type Sandbox = { dir: string; configFile: string; dbFile: string; dispose: () => void };

/**
 * Points the pipeline at a temp directory.
 *
 * V4_CONFIG / V4_DATA_DIR / V4_DB are read fresh on every access (config.ts memoises only
 * per file, and resetConfig() clears that), so this is enough to isolate a suite.
 */
export function sandbox(overrides: { budget?: Record<string, number> } = {}): Sandbox {
  const dir = mkdtempSync(path.join(tmpdir(), "v4-test-"));
  const configFile = path.join(dir, "config.yaml");
  const dbFile = path.join(dir, "v4.db");

  // Minimal valid config that still exercises every schema field the code reads.
  writeFileSync(
    configFile,
    [
      "channel:",
      "  name: Test",
      '  handle: "@test"',
      "models:",
      "  strong: accounts/fireworks/models/test-strong",
      "  fast: accounts/fireworks/models/test-fast",
      "prices:",
      "  strong_in_per_mtok: 1.40",
      "  strong_out_per_mtok: 4.40",
      "  fast_in_per_mtok: 0.15",
      "  fast_out_per_mtok: 0.50",
      "budget:",
      `  credits_usd: ${overrides.budget?.credits_usd ?? 20}`,
      `  max_usd_per_video: ${overrides.budget?.max_usd_per_video ?? 0.25}`,
      `  daily_cap_usd: ${overrides.budget?.daily_cap_usd ?? 1.0}`,
      `  max_llm_calls_per_video: ${overrides.budget?.max_llm_calls_per_video ?? 16}`,
      "video:",
      "  width: 1920",
      "  height: 1080",
      "  fps: 30",
      "  crf: 18",
      "  target_seconds: 600",
      "  min_seconds: 480",
      "  max_seconds: 720",
      "  words_per_second: 2.6",
      "audio:",
      "  sample_rate: 48000",
      "  channels: 2",
      "  loudness_lufs: -14",
      "  true_peak_db: -1.5",
      "  music_gain: 0.16",
      "  duck: 0.7",
      "render:",
      "  concurrency: 1",
      "  viewport_width: 1920",
      "  viewport_height: 1080",
      "  device_scale_factor: 1",
      "qa:",
      "  checkpoints: [0.25, 0.5, 0.75]",
      "  min_body_font_px: 24",
      "  min_label_font_px: 18",
      "  safe_width_px: 1800",
      "  safe_height_px: 1000",
      "  vlm_qa: false",
      "paths:",
      `  data: ${JSON.stringify(path.join(dir, "data"))}`,
      `  templates: ${JSON.stringify(path.join(dir, "templates"))}`,
      `  fixtures: ${JSON.stringify(path.join(dir, "fixtures"))}`,
      "llm:",
      "  base_url: https://example.invalid/v1/chat/completions",
      "  timeout_ms: 5000",
      "  transient_statuses: [429, 503]",
      "  transient_attempts: 3",
      "",
    ].join("\n"),
    "utf8",
  );

  const previous = { config: process.env.V4_CONFIG, data: process.env.V4_DATA_DIR, db: process.env.V4_DB };
  process.env.V4_CONFIG = configFile;
  process.env.V4_DATA_DIR = path.join(dir, "data");
  process.env.V4_DB = dbFile;
  resetConfig();

  return {
    dir,
    configFile,
    dbFile,
    dispose() {
      for (const [key, value] of Object.entries(previous)) {
        const envKey = key === "config" ? "V4_CONFIG" : key === "data" ? "V4_DATA_DIR" : "V4_DB";
        if (value === undefined) delete process.env[envKey];
        else process.env[envKey] = value;
      }
      resetConfig();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The repo's real config.yaml, for tests that assert on shipped budget values. */
export const REAL_CONFIG = path.join(ROOT, "config.yaml");

export const VALID_FACTS = {
  topic: "Why the ocean is blue",
  sources: [{ id: "src_1", title: "NOAA — Ocean colour", url: "https://oceanexplorer.noaa.gov/facts/why-blue.html" }],
  claims: [
    {
      id: "f01",
      statement: "Water absorbs red wavelengths more strongly than blue ones.",
      verdict: "verified" as const,
      sourceIds: ["src_1"],
    },
  ],
};

export function validScript() {
  return {
    title: "Why the ocean is blue",
    hook: "The ocean is not reflecting the sky. It is doing something stranger.",
    estimatedSeconds: 600,
    scenes: [
      { id: "s01", section: "hook" as const, narration: "The ocean is not a mirror for the sky, whatever you were told.", factIds: [], visualType: "title_hook" as const, pauseAfterSec: 0.25 },
      { id: "s02", section: "setup" as const, narration: "Light enters water and is absorbed unevenly across the spectrum.", factIds: ["f01"], visualType: "stat_hero" as const, pauseAfterSec: 0.25 },
      { id: "s03", section: "mechanism" as const, narration: "Red light is gone within the first few metres of depth.", factIds: ["f01"], visualType: "bar_chart" as const, pauseAfterSec: 0.25 },
      { id: "s04", section: "mechanism" as const, narration: "What survives is the short-wavelength blue end of the visible band.", factIds: ["f01"], visualType: "node_flow" as const, pauseAfterSec: 0.25 },
      { id: "s05", section: "escalation" as const, narration: "Scattered back out, that blue is what reaches your eye from every direction.", factIds: ["f01"], visualType: "timeline" as const, pauseAfterSec: 0.25 },
      { id: "s06", section: "payoff" as const, narration: "So the colour you see is the colour the water refused to keep.", factIds: ["f01"], visualType: "quote_callout" as const, pauseAfterSec: 0.25 },
    ],
  };
}
