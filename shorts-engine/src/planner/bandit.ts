import { all } from "../core/db.ts";
import { loadNiche } from "../core/config.ts";

export type Arm = { seriesId: string; structureId: string; n: number; mean: number };

export function armStats(): Arm[] {
  const rows = all<{ seriesId: string; structureId: string; n: number; mean: number | null }>(
    `SELECT series_id AS seriesId, structure_id AS structureId, COUNT(*) AS n, AVG(score) AS mean
     FROM videos WHERE score IS NOT NULL GROUP BY series_id, structure_id`,
  );
  return rows.map((row) => ({
    seriesId: row.seriesId,
    structureId: row.structureId,
    n: Number(row.n),
    mean: Number(row.mean ?? 0),
  }));
}

export function scoredCount(): number {
  const row = all<{ n: number }>("SELECT COUNT(*) AS n FROM videos WHERE score IS NOT NULL")[0];
  return Number(row?.n ?? 0);
}

/** UCB1 selection; round robin until 20 scored videos exist. */
export function pickArm(exclude: Set<string> = new Set()): { seriesId: string; structureId: string } {
  const niche = loadNiche();
  const total = scoredCount();
  const arms = armStats();
  const mean = arms.length ? arms.reduce((sum, a) => sum + a.mean, 0) / arms.length : 0;

  const candidates: { seriesId: string; structureId: string; value: number }[] = [];
  for (const series of niche.series) {
    for (const structureId of series.structure_pool) {
      const key = `${series.id}:${structureId}`;
      if (exclude.has(key)) continue;
      const stat = arms.find((a) => a.seriesId === series.id && a.structureId === structureId);
      const n = stat?.n ?? 0;
      const value =
        total < 20
          ? 1 / (n + 1) + Math.random() * 0.01
          : (stat?.mean ?? mean) + 0.5 * Math.sqrt(Math.log(Math.max(1, total)) / Math.max(1, n));
      candidates.push({ seriesId: series.id, structureId, value });
    }
  }
  if (!candidates.length) throw new Error("No series/structure arms available");
  candidates.sort((a, b) => b.value - a.value);
  const winner = candidates[0]!;
  return { seriesId: winner.seriesId, structureId: winner.structureId };
}

/**
 * Splits a target count into exploit (70%), explore (20%) and wildcard (10%) shares.
 * Wildcards come from a series the channel has used least recently.
 */
export function allocateArms(count: number): { seriesId: string; structureId: string; mode: string }[] {
  const niche = loadNiche();
  const out: { seriesId: string; structureId: string; mode: string }[] = [];
  const exploreCount = Math.floor(count * 0.2);
  const wildcardCount = Math.floor(count * 0.1);

  for (let i = 0; i < count - exploreCount - wildcardCount; i++) {
    out.push({ ...pickArm(), mode: "exploit" });
  }

  const arms = armStats();
  const sorted = [...arms].sort((a, b) => a.n - b.n);
  for (let i = 0; i < exploreCount; i++) {
    const arm = sorted[i % Math.max(1, sorted.length)];
    if (arm) out.push({ seriesId: arm.seriesId, structureId: arm.structureId, mode: "explore" });
    else out.push({ ...pickArm(), mode: "explore" });
  }

  for (let i = 0; i < wildcardCount; i++) {
    const series = niche.series[(i + 1) % niche.series.length]!;
    out.push({ seriesId: series.id, structureId: series.structure_pool[0]!, mode: "wildcard" });
  }
  return out;
}
