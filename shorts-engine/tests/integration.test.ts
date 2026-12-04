import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { all, get, run } from "../src/core/db.ts";
import { RENDER_DIR, loadEngineConfig, loadSkin } from "../src/core/config.ts";
import { makeLlm } from "../src/core/llm.ts";
import { planWeek } from "../src/planner/calendar.ts";
import { advance, createVideoFromBrief, videoById } from "../src/orchestrator/machine.ts";
import { buildManifest, type LineTiming } from "../src/render/manifest.ts";
import { RenderManifestSchema, type Shot } from "../src/core/schemas.ts";
import { recordSnapshot } from "../src/learn/analytics.ts";
import { scoreVideos } from "../src/learn/score.ts";

const ctx = { mock: true, llm: makeLlm(true) };

beforeAll(async () => {
  for (const table of [
    "claims",
    "shots",
    "qc_results",
    "script_versions",
    "jobs",
    "analytics_snapshots",
    "cost_ledger",
    "videos",
    "briefs",
    "lessons",
    "outliers",
    "hook_bank",
    "experiments",
    "assets",
  ]) {
    run(`DELETE FROM ${table}`);
  }
  await planWeek(ctx.llm, true, "2026-12-04");
});

describe("mock production line", () => {
  it("plans 35 briefs and produces a video to ASSETS_READY", { timeout: 180_000 }, async () => {
    const briefs = all<{ id: number }>("SELECT id FROM briefs WHERE status = 'open' ORDER BY slot_date, slot_index");
    expect(briefs.length).toBe(35);

    const videoId = createVideoFromBrief(briefs[0]!.id, ctx);
    for (let i = 0; i < 4; i++) await advance(videoId, ctx);
    const video = videoById(videoId);
    expect(video.state).toBe("ASSETS_READY");
    expect(video.hook_text).toBeTruthy();
    expect(video.audio_path && existsSync(video.audio_path)).toBe(true);

    const claims = all<{ verdict: string }>("SELECT verdict FROM claims WHERE video_id = ?", videoId);
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.every((claim) => claim.verdict === "supported")).toBe(true);

    type ShotRow = {
      idx: number;
      line_index: number;
      start_s: number;
      end_s: number;
      kind: Shot["kind"];
      prompt: string | null;
      stock_query: string | null;
      motion: Shot["motion"];
      overlay_text: string | null;
      emphasis_json: string | null;
      sfx_cue: Shot["sfxCue"];
      transition: Shot["transitionIn"];
      hero_image: number;
    };
    const shots = all<ShotRow>("SELECT * FROM shots WHERE video_id = ? ORDER BY idx", videoId);
    expect(shots.length).toBeGreaterThan(0);
    expect(shots[0]!.hero_image).toBe(1);
    expect(shots.filter((shot) => shot.hero_image === 1).length).toBe(2);
    expect(shots.filter((shot) => shot.kind === "stock").length / shots.length).toBeLessThanOrEqual(0.35);

    const script = get<{ lines_json: string; beats_json: string }>(
      "SELECT lines_json, beats_json FROM script_versions WHERE video_id = ? ORDER BY version DESC LIMIT 1",
      videoId,
    )!;
    const lines = JSON.parse(script.lines_json) as string[];
    const beats = JSON.parse(script.beats_json) as string[];
    expect(lines.length).toBe(beats.length);
    expect(lines[0]!.split(/\s+/).length).toBeLessThanOrEqual(9);

    const payload = JSON.parse(readFileSync(path.join(RENDER_DIR, video.code, "timings.json"), "utf8")) as {
      timings: LineTiming[];
      assets: [number, string][];
    };
    const manifest = buildManifest({
      internalCode: video.code,
      skin: loadSkin(video.skin),
      fps: loadEngineConfig().video.fps,
      width: loadEngineConfig().video.width,
      height: loadEngineConfig().video.height,
      shots: shots.map((shot) => ({
        idx: shot.idx,
        lineIndex: shot.line_index,
        startWord: shot.start_s,
        endWord: shot.end_s,
        kind: shot.kind,
        prompt: shot.prompt ?? undefined,
        stockQuery: shot.stock_query ?? undefined,
        motion: shot.motion,
        overlayText: shot.overlay_text ?? undefined,
        emphasisWords: shot.emphasis_json ? (JSON.parse(shot.emphasis_json) as string[]) : [],
        sfxCue: shot.sfx_cue,
        transitionIn: shot.transition,
        heroImage: shot.hero_image === 1,
      })),
      timings: payload.timings,
      shotAssets: new Map(payload.assets),
      audioPath: video.audio_path!,
      hookText: video.hook_text!,
      skinVariant: "a",
    });
    expect(RenderManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.durationInFrames).toBeGreaterThan(600);
    expect(manifest.captions.length).toBeGreaterThan(40);
    expect(manifest.shots.every((shot) => shot.endFrame > shot.startFrame)).toBe(true);
  });
});

describe("learning loop", () => {
  it("scores a published video from a 7-day snapshot", () => {
    run(
      `INSERT INTO videos (code, state, series_id, structure_id, hook_type, voice, skin, music_track_id, length_bucket, publish_at, created_at, updated_at)
       VALUES ('e800', 'PUBLISHED', 'the_number', 'S3', 'Shock-number', 'am_onyx', 'the_number', 'synth:epic', 'mid', ?, '2026-01-01', '2026-01-01')`,
      new Date(Date.now() - 9 * 86_400_000).toISOString(),
    );
    const id = Number(get<{ id: number }>("SELECT id FROM videos WHERE code = 'e800'")!.id);
    recordSnapshot(id, 168, { views: 5200, avgViewPct: 61, avgViewSec: 22, likes: 240, comments: 18, shares: 40, subsGained: 12 }, "test");
    const result = scoreVideos();
    expect(result.scored).toBeGreaterThan(0);
    const video = get<{ score: number | null }>("SELECT score FROM videos WHERE id = ?", id)!;
    expect(video.score).toBeGreaterThan(0);
    expect(video.score).toBeLessThanOrEqual(1);
  });
});
