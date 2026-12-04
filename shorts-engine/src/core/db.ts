import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR, loadEngineConfig } from "./config.ts";

mkdirSync(DATA_DIR, { recursive: true });

export const DB_PATH = process.env.ENGINE_DB ?? path.join(DATA_DIR, "engine.db");
export const db = new DatabaseSync(DB_PATH);

db.exec("PRAGMA busy_timeout = 5000;");
// Only switch journal mode when it is not already WAL: the pragma needs exclusive
// access, and a long-lived reader (review server) must not block a new process.
try {
  const mode = db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string } | undefined;
  if ((mode?.journal_mode ?? "").toLowerCase() !== "wal") db.exec("PRAGMA journal_mode = WAL;");
} catch {
  // Fall back to the existing journal mode rather than failing to start.
}
db.exec("PRAGMA foreign_keys = ON;");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS series (
  id TEXT PRIMARY KEY, name TEXT, description TEXT, skin TEXT,
  voice_pool TEXT, music_moods TEXT, structure_pool TEXT, active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS briefs (
  id INTEGER PRIMARY KEY, week TEXT, series_id TEXT, topic TEXT, angle TEXT,
  claim TEXT, twist TEXT, emotion TEXT, hook_type TEXT, structure_id TEXT,
  length_bucket TEXT, source_seeds TEXT, experiment_id INTEGER,
  slot_date TEXT, slot_index INTEGER, status TEXT DEFAULT 'open', why_original TEXT
);

CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY, brief_id INTEGER, code TEXT UNIQUE, state TEXT,
  series_id TEXT, structure_id TEXT, hook_type TEXT, voice TEXT, skin TEXT,
  music_track_id TEXT, length_s REAL, axes_json TEXT,
  title TEXT, description TEXT, tags TEXT, pinned_comment TEXT,
  video_path TEXT, cover_path TEXT, youtube_id TEXT, publish_at TEXT,
  attempts INTEGER DEFAULT 0, error TEXT, created_at TEXT, updated_at TEXT,
  hook_text TEXT, originality_note TEXT, word_count INTEGER, judge_json TEXT, score REAL,
  audio_path TEXT, contact_path TEXT, length_bucket TEXT
);

CREATE TABLE IF NOT EXISTS script_versions (
  id INTEGER PRIMARY KEY, video_id INTEGER, version INTEGER, stage TEXT,
  lines_json TEXT, beats_json TEXT, originality_note TEXT, word_count INTEGER,
  judge_json TEXT, created_at TEXT
);

CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY, video_id INTEGER, line_index INTEGER, text TEXT,
  verdict TEXT, evidence_json TEXT, severity TEXT
);

CREATE TABLE IF NOT EXISTS shots (
  id INTEGER PRIMARY KEY, video_id INTEGER, idx INTEGER, line_index INTEGER,
  start_s REAL, end_s REAL, kind TEXT, prompt TEXT, stock_query TEXT,
  motion TEXT, overlay_text TEXT, sfx_cue TEXT, transition TEXT, asset_id INTEGER,
  emphasis_json TEXT, hero_image INTEGER DEFAULT 0, asset_path TEXT
);

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY, kind TEXT, hash TEXT UNIQUE, path TEXT, source TEXT,
  license_json TEXT, phash TEXT, meta_json TEXT, created_at TEXT
);

CREATE TABLE IF NOT EXISTS qc_results (
  id INTEGER PRIMARY KEY, video_id INTEGER, passed INTEGER, report_json TEXT, created_at TEXT
);

CREATE TABLE IF NOT EXISTS analytics_snapshots (
  id INTEGER PRIMARY KEY, video_id INTEGER, hours_since_publish INTEGER,
  views INTEGER, avg_view_pct REAL, avg_view_sec REAL, likes INTEGER, comments INTEGER,
  shares INTEGER, subs_gained INTEGER, swiped_away_pct REAL, source TEXT, taken_at TEXT
);

CREATE TABLE IF NOT EXISTS experiments (
  id INTEGER PRIMARY KEY, name TEXT, variable TEXT, arm_a TEXT, arm_b TEXT,
  min_samples INTEGER DEFAULT 6, status TEXT DEFAULT 'running', result_json TEXT
);

CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY, text TEXT, evidence_json TEXT, confidence REAL,
  active INTEGER DEFAULT 1, expires_at TEXT, created_at TEXT
);

CREATE TABLE IF NOT EXISTS hook_bank (
  id INTEGER PRIMARY KEY, template TEXT, hook_type TEXT, mechanic TEXT,
  source_url TEXT, source_views INTEGER, source_multiple REAL, transcript_excerpt TEXT, created_at TEXT
);

CREATE TABLE IF NOT EXISTS outliers (
  id INTEGER PRIMARY KEY, week TEXT, channel TEXT, video_id TEXT, title TEXT,
  views INTEGER, channel_median INTEGER, multiple REAL, transcript TEXT, topic_tags TEXT
);

CREATE TABLE IF NOT EXISTS cost_ledger (
  id INTEGER PRIMARY KEY, at TEXT, video_id INTEGER, stage TEXT, provider TEXT,
  model TEXT, units_in INTEGER, units_out INTEGER, usd REAL, mock INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY, video_id INTEGER, stage TEXT, status TEXT,
  attempts INTEGER DEFAULT 0, last_error TEXT, started_at TEXT, finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_videos_state ON videos(state);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_claims_video ON claims(video_id);
CREATE INDEX IF NOT EXISTS idx_ledger_at ON cost_ledger(at);
`;

function ensureColumn(table: string, column: string, type: string) {
  const columns = all<{ name: string }>(`PRAGMA table_info(${table})`).map((row) => row.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

export function migrate() {
  db.exec(SCHEMA);
  ensureColumn("videos", "score", "REAL");
  ensureColumn("videos", "audio_path", "TEXT");
  ensureColumn("videos", "contact_path", "TEXT");
  ensureColumn("videos", "length_bucket", "TEXT");
  ensureColumn("shots", "asset_path", "TEXT");
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number | null };
  if (!row.v) {
    db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (1, ?)").run(new Date().toISOString());
  }
}

export function nowIso() {
  return new Date().toISOString();
}

type Row = Record<string, unknown>;

export function all<T = Row>(sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}

export function get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}

export function run(sql: string, ...params: unknown[]) {
  return db.prepare(sql).run(...(params as never[]));
}

/** Runs fn in a single write transaction; rolls back on throw. */
export function tx<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function nextVideoCode(): string {
  const start = loadEngineConfig().ids.start;
  const row = get<{ max: number | null }>("SELECT MAX(CAST(SUBSTR(code, 2) AS INTEGER)) AS max FROM videos");
  const next = Math.max(start, (row?.max ?? 0) + 1);
  return `e${String(next).padStart(next > 999 ? 4 : 3, "0")}`;
}


migrate();
