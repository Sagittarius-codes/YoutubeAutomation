import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { QUEUE_DIR, loadEngineConfig } from "../core/config.ts";
import { all } from "../core/db.ts";
import { log } from "../core/logger.ts";
import { slotFor } from "./slots.ts";

export type QueuePack = { folder: string; csv: string; videos: number };

function csvEscape(value: string): string {
  return `"${value.replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
}

/** Writes data/queue/<date>/<code>/ packs and one schedule.csv per day (Studio mode). */
export function writeStudioQueue(): QueuePack[] {
  const cfg = loadEngineConfig();
  const rows = all<{
    id: number;
    code: string;
    title: string | null;
    description: string | null;
    tags: string | null;
    pinned_comment: string | null;
    video_path: string | null;
    cover_path: string | null;
    publish_at: string | null;
  }>("SELECT * FROM videos WHERE state = 'SCHEDULED' AND publish_at IS NOT NULL ORDER BY publish_at");

  const byDate = new Map<string, typeof rows>();
  for (const row of rows) {
    const { date } = slotFor(row.publish_at!);
    byDate.set(date, [...(byDate.get(date) ?? []), row]);
  }

  const packs: QueuePack[] = [];
  for (const [date, items] of byDate) {
    const dayDir = path.join(QUEUE_DIR, date);
    mkdirSync(dayDir, { recursive: true });
    const lines = ["file,title,description,tags,publish_time,synthetic_media_disclosure"];

    for (const item of items) {
      const dir = path.join(dayDir, item.code);
      mkdirSync(dir, { recursive: true });
      if (item.video_path) copyFileSync(item.video_path, path.join(dir, `${item.code}.mp4`));
      if (item.cover_path) copyFileSync(item.cover_path, path.join(dir, `${item.code}-cover.jpg`));
      const { time } = slotFor(item.publish_at!);
      const meta = {
        code: item.code,
        title: item.title,
        description: item.description,
        tags: item.tags ? (JSON.parse(item.tags) as string[]) : [],
        pinned_comment: item.pinned_comment,
        publish_at: item.publish_at,
        publish_time_local: time,
        synthetic_media_disclosure: /ai|generated/i.test(item.description ?? "") ? "yes" : "no",
      };
      writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2));
      writeFileSync(
        path.join(dir, "meta.txt"),
        `${item.title}\n\n${item.description}\n\nTags: ${meta.tags.join(", ")}\nPinned: ${item.pinned_comment}\nPublish: ${date} ${time} (${cfg.channel.audience_tz})\n`,
      );

      lines.push(
        [
          path.join(date, item.code, `${item.code}.mp4`),
          item.title ?? "",
          item.description ?? "",
          meta.tags.join("|"),
          time,
          meta.synthetic_media_disclosure,
        ]
          .map(csvEscape)
          .join(","),
      );
    }

    const csv = path.join(dayDir, "schedule.csv");
    writeFileSync(csv, `${lines.join("\n")}\n`);
    packs.push({ folder: dayDir, csv, videos: items.length });
    log.info({ folder: dayDir, videos: items.length }, "studio queue pack written");
  }
  return packs;
}
