import { loadEngineConfig } from "../core/config.ts";
import { all, get, nowIso, run } from "../core/db.ts";
import type { Axes } from "../orchestrator/variation.ts";

export type ScheduledSlot = { date: string; time: string; videoId: number; code: string; publishAt: string };

export function dateInTz(offsetDays = 0, timeZone = loadEngineConfig().channel.audience_tz): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** Converts a local wall-clock time in the audience zone to a UTC ISO timestamp. */
export function toUtcIso(date: string, time: string, timeZone = loadEngineConfig().channel.audience_tz): string {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const guess = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(guess)).map((part) => [part.type, part.value]));
  const asIfUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour === "24" ? "00" : parts.hour), Number(parts.minute));
  const offset = asIfUtc - guess;
  return new Date(guess - offset).toISOString();
}

function jitter(minutes: number): number {
  return Math.round((Math.random() * 2 - 1) * minutes);
}

function minutesToTime(totalMinutes: number): string {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

/** Fills today's and tomorrow's slots with approved videos, ordering adjacent videos to differ. */
export function scheduleApproved(limitPerDay = loadEngineConfig().throughput.videos_per_day): ScheduledSlot[] {
  const cfg = loadEngineConfig();
  const approved = all<{ id: number; code: string; series_id: string; axes_json: string | null }>(
    "SELECT id, code, series_id, axes_json FROM videos WHERE state = 'APPROVED' ORDER BY id",
  );
  const scheduled: ScheduledSlot[] = [];
  let index = 0;

  for (let dayOffset = 0; dayOffset < 2 && index < approved.length; dayOffset++) {
    const date = dateInTz(dayOffset + 1);
    const slots = cfg.publish.slots.slice(0, limitPerDay);
    let previousSeries = "";
    for (const slot of slots) {
      if (index >= approved.length) break;
      const candidates = approved.slice(index);
      const next = candidates.find((candidate) => candidate.series_id !== previousSeries) ?? candidates[0]!;
      index = approved.indexOf(next) + 1;
      previousSeries = next.series_id;

      const [hour = 0, minute = 0] = slot.split(":").map(Number);
      const time = minutesToTime(hour * 60 + minute + jitter(cfg.publish.jitter_minutes));
      const publishAt = toUtcIso(date, time);
      run("UPDATE videos SET state = 'SCHEDULED', publish_at = ?, updated_at = ? WHERE id = ?", publishAt, nowIso(), next.id);
      scheduled.push({ date, time, videoId: next.id, code: next.code, publishAt });
    }
  }
  return scheduled;
}

export function slotFor(publishAt: string): { date: string; time: string } {
  const cfg = loadEngineConfig();
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: cfg.channel.audience_tz }).format(new Date(publishAt));
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: cfg.channel.audience_tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(publishAt));
  return { date, time };
}

export function approvedCount(): number {
  return Number(get<{ n: number }>("SELECT COUNT(*) AS n FROM videos WHERE state = 'APPROVED'")?.n ?? 0);
}

export function axesOf(json: string | null): Axes | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as Axes;
  } catch {
    return null;
  }
}
