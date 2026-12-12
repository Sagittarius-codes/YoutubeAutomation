import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR, ensureDirs } from "./config.ts";

ensureDirs();

export const db = new DatabaseSync(path.join(DATA_DIR, "v3.db"));
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("PRAGMA journal_mode = WAL;");

db.exec(`
CREATE TABLE IF NOT EXISTS videos (
  code TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  topic TEXT,
  title TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);

CREATE TABLE IF NOT EXISTS costs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT,
  stage TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0,
  usd REAL NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT,
  kind TEXT NOT NULL,
  hash TEXT UNIQUE NOT NULL,
  path TEXT NOT NULL,
  meta TEXT,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_costs_code ON costs(code);
CREATE INDEX IF NOT EXISTS idx_costs_at ON costs(at);
`);

export function nowIso(): string {
  return new Date().toISOString();
}

export function all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}

export function get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}

export function run(sql: string, ...params: unknown[]): void {
  db.prepare(sql).run(...(params as never[]));
}

/** Allocates the next sequential video code (e004, e005, ...). */
export function nextCode(): string {
  const row = get<{ max: number | null }>("SELECT MAX(CAST(SUBSTR(code, 2) AS INTEGER)) AS max FROM videos");
  const next = Math.max(1, (row?.max ?? 0) + 1);
  return `e${String(next).padStart(3, "0")}`;
}

export function upsertVideo(code: string, state: string, topic?: string, title?: string): void {
  const at = nowIso();
  const existing = get("SELECT code FROM videos WHERE code = ?", code);
  if (existing) {
    run("UPDATE videos SET state = ?, topic = COALESCE(?, topic), title = COALESCE(?, title), updated_at = ? WHERE code = ?", state, topic ?? null, title ?? null, at, code);
  } else {
    run("INSERT INTO videos (code, state, topic, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", code, state, topic ?? null, title ?? null, at, at);
  }
}

export function recordCost(entry: {
  code: string | null;
  stage: string;
  provider: string;
  model: string;
  tokensIn?: number;
  tokensOut?: number;
  usd: number;
}): void {
  run(
    "INSERT INTO costs (code, stage, provider, model, tokens_in, tokens_out, usd, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    entry.code ?? null,
    entry.stage,
    entry.provider,
    entry.model,
    Math.round(entry.tokensIn ?? 0),
    Math.round(entry.tokensOut ?? 0),
    entry.usd,
    nowIso(),
  );
}

export function spendForVideo(code: string): { usd: number; calls: number } {
  const row = get<{ usd: number | null; calls: number }>(
    "SELECT SUM(usd) AS usd, COUNT(*) AS calls FROM costs WHERE code = ?",
    code,
  );
  return { usd: Number(row?.usd ?? 0), calls: Number(row?.calls ?? 0) };
}

/**
 * "Today" is the local calendar day, not the UTC one.
 *
 * The old version compared against `toISOString()`, so a run at 02:00 in Pakistan
 * counted against the previous UTC day and the daily cap reset mid-morning. SQLite's
 * `localtime` modifier converts the stored UTC timestamps to the machine's day.
 */
export function localDay(): string {
  const row = get<{ day: string }>("SELECT date('now', 'localtime') AS day");
  return row?.day ?? new Date().toISOString().slice(0, 10);
}

export function spendToday(): number {
  const row = get<{ usd: number | null }>(
    "SELECT SUM(usd) AS usd FROM costs WHERE date(at, 'localtime') = date('now', 'localtime')",
  );
  return Number(row?.usd ?? 0);
}

/**
 * How many videos this run has finished today, and which codes they were.
 *
 * Counted from the videos table rather than from the filesystem so a deleted folder
 * cannot inflate the count, and a video that failed mid-way still counts as an attempt
 * only if it reached `qc_passed` or `needs_edit`.
 */
export function madeToday(): { count: number; codes: string[] } {
  const rows = all<{ code: string }>(
    `SELECT code FROM videos
     WHERE date(created_at, 'localtime') = date('now', 'localtime')
       AND state IN ('qc_passed', 'needs_edit')
     ORDER BY code`,
  );
  return { count: rows.length, codes: rows.map((row) => row.code) };
}

/** Codes that were started today but never finished, so a retry can reuse them. */
export function unfinishedToday(): string[] {
  return all<{ code: string }>(
    `SELECT code FROM videos
     WHERE date(created_at, 'localtime') = date('now', 'localtime')
       AND state = 'in_progress'
     ORDER BY code`,
  ).map((row) => row.code);
}

export function spendTotal(): number {
  const row = get<{ usd: number | null }>("SELECT SUM(usd) AS usd FROM costs");
  return Number(row?.usd ?? 0);
}

export function assetRow(hash: string): { path: string; meta: string | null } | undefined {
  return get<{ path: string; meta: string | null }>("SELECT path, meta FROM assets WHERE hash = ?", hash);
}

export function saveAsset(entry: { code: string | null; kind: string; hash: string; path: string; meta?: unknown }): void {
  run(
    "INSERT OR REPLACE INTO assets (code, kind, hash, path, meta, at) VALUES (?, ?, ?, ?, ?, ?)",
    entry.code ?? null,
    entry.kind,
    entry.hash,
    entry.path,
    entry.meta ? JSON.stringify(entry.meta) : null,
    nowIso(),
  );
}
