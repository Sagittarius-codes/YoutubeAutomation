import { all, get, nowIso, run } from "../core/db.ts";
import { loadEngineConfig } from "../core/config.ts";
import type { LlmClient } from "../core/llm.ts";
import { formatList, promptParts } from "../core/prompts.ts";
import { z } from "zod";

const LessonsSchema = z.object({
  lessons: z.array(z.object({ text: z.string(), confidence: z.number(), evidence: z.string() })).max(12),
});

export type AxisStat = { axis: string; value: string; n: number; mean: number };

export function axisStats(): AxisStat[] {
  const rows = all<{
    series_id: string;
    structure_id: string;
    hook_type: string;
    voice: string;
    length_bucket: string;
    music_track_id: string;
    skin: string;
    score: number;
  }>(
    `SELECT series_id, structure_id, hook_type, voice, length_bucket, music_track_id, skin, score
     FROM videos WHERE score IS NOT NULL`,
  );
  const buckets = new Map<string, { total: number; n: number }>();
  const add = (axis: string, value: string, score: number) => {
    const key = `${axis}\u0000${value}`;
    const entry = buckets.get(key) ?? { total: 0, n: 0 };
    entry.total += score;
    entry.n += 1;
    buckets.set(key, entry);
  };
  for (const row of rows) {
    add("series", row.series_id, row.score);
    add("structure", row.structure_id, row.score);
    add("hook_type", row.hook_type, row.score);
    add("voice", row.voice, row.score);
    add("length_bucket", row.length_bucket, row.score);
    add("music", row.music_track_id, row.score);
    add("skin", row.skin, row.score);
  }
  return [...buckets.entries()].map(([key, value]) => {
    const [axis, name] = key.split("\u0000");
    return { axis: axis!, value: name!, n: value.n, mean: value.total / value.n };
  });
}

/** Lessons require min_samples, expire after 60 days and never come from one video. */
export async function refreshLessons(llm: LlmClient, mock: boolean): Promise<number> {
  const cfg = loadEngineConfig();
  const stats = axisStats().filter((stat) => stat.n >= cfg.learn.min_samples_for_lesson);
  if (!stats.length) return 0;

  const statistics = formatList(stats.map((stat) => `${stat.axis}=${stat.value}: mean ${stat.mean.toFixed(3)} over ${stat.n} videos`));
  const parts = promptParts("lessons", {
    max_lessons: cfg.learn.max_active_lessons,
    min_samples: cfg.learn.min_samples_for_lesson,
    statistics,
  });

  const response = await llm.complete({
    stage: "lessons",
    tier: "fast",
    system: parts.system,
    user: parts.user,
    schema: LessonsSchema,
    temperature: 0.2,
    mockKey: "lessons",
    mockOverride: { lessons: [] },
  });

  const expires = new Date(Date.now() + 60 * 86_400_000).toISOString();
  run("UPDATE lessons SET active = 0 WHERE expires_at < ? OR active = 0", nowIso());
  for (const lesson of response.lessons) {
    const existing = get<{ id: number }>("SELECT id FROM lessons WHERE text = ?", lesson.text);
    if (existing) {
      run("UPDATE lessons SET confidence = ?, evidence_json = ?, active = 1, expires_at = ? WHERE id = ?", lesson.confidence, lesson.evidence, expires, existing.id);
    } else {
      run(
        "INSERT INTO lessons (text, evidence_json, confidence, active, expires_at, created_at) VALUES (?, ?, ?, 1, ?, ?)",
        lesson.text,
        lesson.evidence,
        lesson.confidence,
        expires,
        nowIso(),
      );
    }
  }
  const active = get<{ n: number }>("SELECT COUNT(*) AS n FROM lessons WHERE active = 1")?.n ?? 0;
  if (Number(active) > cfg.learn.max_active_lessons) {
    run(
      `UPDATE lessons SET active = 0 WHERE id IN (
         SELECT id FROM lessons WHERE active = 1 ORDER BY confidence ASC LIMIT ?)`,
      Number(active) - cfg.learn.max_active_lessons,
    );
  }
  void mock;
  return response.lessons.length;
}

export function learningReport() {
  const stats = axisStats();
  const scored = all<{ code: string; score: number; series_id: string; structure_id: string }>(
    "SELECT code, score, series_id, structure_id FROM videos WHERE score IS NOT NULL ORDER BY score DESC",
  );
  const best = scored.slice(0, 5);
  const worst = scored.slice(-5).reverse();
  const lessons = all<{ text: string; confidence: number }>("SELECT text, confidence FROM lessons WHERE active = 1 ORDER BY confidence DESC");
  return { stats, best, worst, lessons, total: scored.length };
}
