import { all } from "../core/db.ts";
import { loadEngineConfig, loadNiche, seriesById } from "../core/config.ts";
import { jaccard5Gram, normalizeText } from "../qc/similarity.ts";

export type Axes = {
  series: string;
  structure: string;
  hook_type: string;
  voice: string;
  skin_variant: "a" | "b";
  length_bucket: "short" | "mid" | "long";
  music_track_id: string;
};

export type RecentVideo = {
  code: string;
  series_id: string;
  structure_id: string;
  hook_type: string;
  voice: string;
  length_bucket: string;
  music_track_id: string;
  skin: string;
  axes_json: string | null;
  hook_text: string | null;
  state: string;
  created_at: string;
};

export function recentVideos(n = 30): RecentVideo[] {
  return all<RecentVideo>(
    `SELECT code, series_id, structure_id, hook_type, voice, length_bucket, music_track_id, skin,
            axes_json, hook_text, state, created_at
     FROM videos ORDER BY id DESC LIMIT ?`,
    n,
  );
}

export function parseAxes(row: RecentVideo): Axes | null {
  if (!row.axes_json) return null;
  try {
    return JSON.parse(row.axes_json) as Axes;
  } catch {
    return null;
  }
}

export function pickStructure(seriesId: string, preferred?: string): string {
  const series = seriesById(seriesId);
  if (preferred && series.structure_pool.includes(preferred as never)) return preferred;
  return series.structure_pool[Math.floor(Math.random() * series.structure_pool.length)]!;
}

export function pickLengthBucket(): Axes["length_bucket"] {
  const buckets: Axes["length_bucket"][] = ["short", "mid", "long"];
  return buckets[Math.floor(Math.random() * buckets.length)]!;
}

export function ruleViolations(axes: Axes, hook: string, excludeCode?: string): string[] {
  const cfg = loadEngineConfig();
  const recent = recentVideos(30).filter((video) => video.code !== excludeCode);
  const problems: string[] = [];

  const recentThree = recent.slice(0, 3).map(parseAxes).filter((a): a is Axes => !!a);
  for (const past of recentThree) {
    const different = (Object.keys(axes) as (keyof Axes)[]).filter((key) => axes[key] !== past[key]).length;
    if (different < cfg.variation.min_axes_different) {
      problems.push(`only ${different} axes differ from a recent video (need ${cfg.variation.min_axes_different})`);
    }
  }

  const lastSix = recent.slice(0, 6);
  if (lastSix.some((v) => v.series_id === axes.series && v.structure_id === axes.structure && v.hook_type === axes.hook_type)) {
    problems.push("series/structure/hook_type triple repeated within the last 6 videos");
  }

  const lastTwo = recent.slice(0, 2);
  if (lastTwo.length === 2 && lastTwo.every((v) => v.voice === axes.voice)) {
    problems.push("same voice used more than twice in a row");
  }

  if (recent.slice(0, 15).some((v) => v.music_track_id === axes.music_track_id)) {
    problems.push("music track repeated within the last 15 videos");
  }

  const lastThreeBuckets = recent.slice(0, 3).map((v) => v.length_bucket);
  if (lastThreeBuckets.length === 3 && lastThreeBuckets.every((b) => b === axes.length_bucket)) {
    problems.push("same length bucket 3 times in a row");
  }

  const firstSix = normalizeText(hook).split(" ").slice(0, 6).join(" ");
  if (firstSix && recent.slice(0, 60).some((v) => v.hook_text && normalizeText(v.hook_text).startsWith(firstSix))) {
    problems.push("hook opens with the same 6 words as a recent video");
  }

  return problems;
}

export function scriptTooSimilar(script: string, lookback = 30): { similar: boolean; score: number; withCode?: string } {
  const cfg = loadEngineConfig();
  let worst = 0;
  let worstCode: string | undefined;
  for (const row of recentVideos(lookback)) {
    const past = all<{ lines_json: string }>(
      "SELECT lines_json FROM script_versions WHERE video_id = (SELECT id FROM videos WHERE code = ?) ORDER BY id DESC LIMIT 1",
      row.code,
    )[0];
    if (!past) continue;
    const lines = JSON.parse(past.lines_json) as string[];
    const score = jaccard5Gram(script, lines.join(" "));
    if (score > worst) {
      worst = score;
      worstCode = row.code;
    }
  }
  return { similar: worst > cfg.variation.script_similarity_max, score: worst, withCode: worstCode };
}

/** Re-samples free axes (voice, bucket, skin variant) before asking the model to rewrite. */
export function resampleFreeAxes(axes: Axes): Axes {
  const series = seriesById(axes.series);
  const next = { ...axes };
  const violations = ruleViolations(next, "");
  if (violations.some((v) => v.includes("voice"))) {
    next.voice = series.voice_pool.find((voice) => voice !== axes.voice) ?? axes.voice;
  }
  if (violations.some((v) => v.includes("length bucket"))) {
    next.length_bucket = axes.length_bucket === "short" ? "mid" : "short";
  }
  next.skin_variant = axes.skin_variant === "a" ? "b" : "a";
  return next;
}

export function nicheSeries() {
  return loadNiche().series;
}
