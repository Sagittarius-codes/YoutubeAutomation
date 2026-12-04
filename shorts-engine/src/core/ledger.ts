import { all, get, run } from "./db.ts";

export type LedgerEntry = {
  videoId?: number | null;
  stage: string;
  provider: string;
  model: string;
  unitsIn?: number;
  unitsOut?: number;
  usd: number;
  mock?: boolean;
};

export function recordCost(entry: LedgerEntry) {
  run(
    `INSERT INTO cost_ledger (at, video_id, stage, provider, model, units_in, units_out, usd, mock)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    new Date().toISOString(),
    entry.videoId ?? null,
    entry.stage,
    entry.provider,
    entry.model,
    Math.round(entry.unitsIn ?? 0),
    Math.round(entry.unitsOut ?? 0),
    entry.usd,
    entry.mock ? 1 : 0,
  );
}

export type SpendSummary = {
  total: number;
  today: number;
  byStage: { stage: string; usd: number; calls: number }[];
  byVideo: { videoId: number | null; usd: number; calls: number }[];
  calls: number;
  mockCalls: number;
};

export function spendSummary(): SpendSummary {
  const totalRow = get<{ usd: number | null; calls: number | null; mock: number | null }>(
    "SELECT SUM(usd) AS usd, COUNT(*) AS calls, SUM(mock) AS mock FROM cost_ledger",
  );
  const today = new Date().toISOString().slice(0, 10);
  const todayRow = get<{ usd: number | null }>(
    "SELECT SUM(usd) AS usd FROM cost_ledger WHERE SUBSTR(at, 1, 10) = ?",
    today,
  );
  const byStage = all<{ stage: string; usd: number; calls: number }>(
    "SELECT stage, ROUND(SUM(usd), 6) AS usd, COUNT(*) AS calls FROM cost_ledger GROUP BY stage ORDER BY usd DESC",
  );
  const byVideo = all<{ videoId: number | null; usd: number; calls: number }>(
    `SELECT video_id AS videoId, ROUND(SUM(usd), 6) AS usd, COUNT(*) AS calls
     FROM cost_ledger GROUP BY video_id ORDER BY usd DESC LIMIT 20`,
  );
  return {
    total: Number(totalRow?.usd ?? 0),
    today: Number(todayRow?.usd ?? 0),
    byStage,
    byVideo,
    calls: Number(totalRow?.calls ?? 0),
    mockCalls: Number(totalRow?.mock ?? 0),
  };
}

export function spendForVideo(videoId: number): number {
  const row = get<{ usd: number | null }>("SELECT SUM(usd) AS usd FROM cost_ledger WHERE video_id = ?", videoId);
  return Number(row?.usd ?? 0);
}
