import { readFileSync } from "node:fs";
import { all, get, nowIso, run } from "../core/db.ts";
import { loadEngineConfig } from "../core/config.ts";
import { log } from "../core/logger.ts";
import { videoAnalytics } from "../publish/youtube.ts";

export type Snapshot = {
  views: number;
  avgViewPct: number;
  avgViewSec: number;
  likes: number;
  comments: number;
  shares: number;
  subsGained: number;
  swipedAwayPct?: number;
};

export function recordSnapshot(videoId: number, hours: number, data: Snapshot, source: string) {
  run(
    `INSERT INTO analytics_snapshots (video_id, hours_since_publish, views, avg_view_pct, avg_view_sec, likes, comments,
       shares, subs_gained, swiped_away_pct, source, taken_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    videoId,
    hours,
    data.views,
    data.avgViewPct,
    data.avgViewSec,
    data.likes,
    data.comments,
    data.shares,
    data.subsGained,
    data.swipedAwayPct ?? null,
    source,
    nowIso(),
  );
}

function hoursSince(publishAt: string): number {
  return (Date.now() - new Date(publishAt).getTime()) / 3_600_000;
}

/** Captures every due snapshot; in mock mode it synthesises plausible numbers. */
export async function captureDueSnapshots(mock: boolean): Promise<number> {
  const cfg = loadEngineConfig();
  const videos = all<{ id: number; code: string; publish_at: string; youtube_id: string | null }>(
    "SELECT id, code, publish_at, youtube_id FROM videos WHERE publish_at IS NOT NULL AND state IN ('PUBLISHED','MEASURED','SCHEDULED')",
  );
  let captured = 0;

  for (const video of videos) {
    const age = hoursSince(video.publish_at);
    for (const due of cfg.learn.snapshots_hours) {
      if (age < due) continue;
      const existing = get<{ id: number }>(
        "SELECT id FROM analytics_snapshots WHERE video_id = ? AND hours_since_publish = ?",
        video.id,
        due,
      );
      if (existing) continue;

      if (mock) {
        const base = 3000 + (video.id % 7) * 900;
        const growth = Math.min(3.5, 0.6 + due / 240);
        recordSnapshot(
          video.id,
          due,
          {
            views: Math.round(base * growth),
            avgViewPct: Math.min(95, 48 + (video.id % 5) * 4),
            avgViewSec: Math.min(40, 16 + (video.id % 4) * 2),
            likes: Math.round(base * growth * 0.05),
            comments: Math.round(base * growth * 0.004),
            shares: Math.round(base * growth * 0.008),
            subsGained: Math.round(base * growth * 0.002),
            swipedAwayPct: 30 + (video.id % 6) * 3,
          },
          "mock",
        );
        captured++;
        continue;
      }

      if (!process.env.YT_CLIENT_ID) {
        log.warn({ code: video.code }, "analytics skipped: no YouTube OAuth configured");
        continue;
      }
      const end = new Date().toISOString().slice(0, 10);
      const start = new Date(Date.now() - due * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
      try {
        const report = await videoAnalytics(video.youtube_id ?? "", start, end);
        const row = report.rows?.[0];
        if (!row) continue;
        recordSnapshot(
          video.id,
          due,
          {
            views: Number(row[0] ?? 0),
            avgViewPct: Number(row[4] ?? 0),
            avgViewSec: Number(row[3] ?? 0),
            likes: Number(row[5] ?? 0),
            comments: Number(row[6] ?? 0),
            shares: Number(row[7] ?? 0),
            subsGained: Number(row[8] ?? 0),
          },
          "youtube",
        );
        captured++;
      } catch (error) {
        log.warn({ code: video.code, err: error instanceof Error ? error.message : String(error) }, "analytics snapshot failed");
      }
    }
  }
  return captured;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (field || row.length) {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      }
      if (char === "\r" && text[i + 1] === "\n") i++;
    } else field += char;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Loads a Studio CSV export, mapping rows to videos by title. */
export function importStudioCsv(file: string): { matched: number; skipped: number } {
  const rows = parseCsv(readFileSync(file, "utf8"));
  if (rows.length < 2) return { matched: 0, skipped: 0 };
  const header = rows[0]!.map((cell) => cell.trim().toLowerCase());
  const index = (...names: string[]) => header.findIndex((cell) => names.some((name) => cell === name));
  const titleIndex = index("video title", "title");
  const viewsIndex = index("views");
  const pctIndex = index("average view percentage", "average view percentage (%)");
  const secIndex = index("average view duration", "average view duration (seconds)");
  const likesIndex = index("likes");
  const commentsIndex = index("comments added", "comments");
  const sharesIndex = index("shares");
  const subsIndex = index("subscribers gained", "subscribers");
  if (titleIndex === -1 || viewsIndex === -1) throw new Error("CSV needs at least Video title and Views columns");

  let matched = 0;
  let skipped = 0;
  for (const row of rows.slice(1)) {
    const title = row[titleIndex]?.trim();
    if (!title) continue;
    const video = get<{ id: number; publish_at: string | null }>(
      "SELECT id, publish_at FROM videos WHERE title = ? ORDER BY id DESC LIMIT 1",
      title,
    );
    if (!video) {
      skipped++;
      continue;
    }
    const age = video.publish_at ? hoursSince(video.publish_at) : 168;
    const due = age >= 168 ? 168 : age >= 72 ? 72 : 24;
    recordSnapshot(
      video.id,
      due,
      {
        views: Number(row[viewsIndex] ?? 0),
        avgViewPct: pctIndex >= 0 ? Number(row[pctIndex] ?? 0) : 0,
        avgViewSec: secIndex >= 0 ? Number(row[secIndex] ?? 0) : 0,
        likes: likesIndex >= 0 ? Number(row[likesIndex] ?? 0) : 0,
        comments: commentsIndex >= 0 ? Number(row[commentsIndex] ?? 0) : 0,
        shares: sharesIndex >= 0 ? Number(row[sharesIndex] ?? 0) : 0,
        subsGained: subsIndex >= 0 ? Number(row[subsIndex] ?? 0) : 0,
      },
      "studio_csv",
    );
    matched++;
  }
  return { matched, skipped };
}
