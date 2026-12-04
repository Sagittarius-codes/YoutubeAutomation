import { all, get, run } from "../core/db.ts";

export type ScoreInputs = {
  avgViewPct: number;
  views: number;
  subsPer1000: number;
  sharesPer1000: number;
};

function percentile(values: number[], value: number): number {
  if (!values.length) return 0.5;
  const below = values.filter((item) => item <= value).length;
  return below / values.length;
}

export function compositeScore(inputs: ScoreInputs, trailing: ScoreInputs[]): number {
  const pct = (pick: (row: ScoreInputs) => number) =>
    percentile(trailing.map(pick), pick(inputs));
  return (
    0.45 * pct((row) => row.avgViewPct) +
    0.3 * pct((row) => row.views) +
    0.15 * pct((row) => row.subsPer1000) +
    0.1 * pct((row) => row.sharesPer1000)
  );
}

export function snapshotsFor(videoId: number) {
  return all<{ hours_since_publish: number; views: number; avg_view_pct: number; shares: number; subs_gained: number }>(
    "SELECT hours_since_publish, views, avg_view_pct, shares, subs_gained FROM analytics_snapshots WHERE video_id = ? ORDER BY hours_since_publish DESC",
    videoId,
  );
}

export function inputsAt(videoId: number, hours: number): ScoreInputs | null {
  const row = get<{ views: number; avg_view_pct: number; shares: number; subs_gained: number }>(
    "SELECT views, avg_view_pct, shares, subs_gained FROM analytics_snapshots WHERE video_id = ? AND hours_since_publish = ? ORDER BY id DESC LIMIT 1",
    videoId,
    hours,
  );
  if (!row) return null;
  const views = Math.max(1, row.views);
  return {
    avgViewPct: row.avg_view_pct,
    views: row.views,
    subsPer1000: (row.subs_gained / views) * 1000,
    sharesPer1000: (row.shares / views) * 1000,
  };
}

/** Scores every published video that has a 7-day (168h) snapshot. */
export function scoreVideos(): { scored: number; median: number } {
  const candidates = all<{ id: number }>(
    `SELECT DISTINCT v.id FROM videos v JOIN analytics_snapshots s ON s.video_id = v.id
     WHERE s.hours_since_publish >= 168 AND v.score IS NULL`,
  );

  const trailingRows = all<{ views: number; avg_view_pct: number; shares: number; subs_gained: number }>(
    `SELECT s.views, s.avg_view_pct, s.shares, s.subs_gained FROM analytics_snapshots s
     JOIN videos v ON v.id = s.video_id WHERE s.hours_since_publish >= 168 AND v.score IS NOT NULL
     ORDER BY v.id DESC LIMIT 30`,
  );
  const trailing: ScoreInputs[] = trailingRows.map((row) => ({
    avgViewPct: row.avg_view_pct,
    views: row.views,
    subsPer1000: (row.subs_gained / Math.max(1, row.views)) * 1000,
    sharesPer1000: (row.shares / Math.max(1, row.views)) * 1000,
  }));

  let scored = 0;
  for (const candidate of candidates) {
    const inputs = inputsAt(candidate.id, 168) ?? inputsAt(candidate.id, 72);
    if (!inputs) continue;
    const score = compositeScore(inputs, trailing);
    run("UPDATE videos SET score = ?, state = 'MEASURED', updated_at = ? WHERE id = ?", score, new Date().toISOString(), candidate.id);
    trailing.push(inputs);
    scored++;
  }

  const medians = all<{ views: number }>("SELECT views FROM analytics_snapshots WHERE hours_since_publish = 168 ORDER BY taken_at DESC LIMIT 20").map((row) => row.views);
  const median = medians.length ? [...medians].sort((a, b) => a - b)[Math.floor(medians.length / 2)]! : 0;
  return { scored, median };
}

export function channelMedianViews(): number {
  const rows = all<{ views: number }>(
    "SELECT views FROM analytics_snapshots WHERE hours_since_publish BETWEEN 160 AND 200 ORDER BY taken_at DESC LIMIT 20",
  ).map((row) => row.views);
  if (!rows.length) return 0;
  const sorted = [...rows].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}
