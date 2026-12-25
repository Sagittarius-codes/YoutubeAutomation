/**
 * node:sqlite store — the only place pipeline state lives.
 *
 * Why SQLite and not JSON: every USD and call-count guard queries these tables, so a
 * crash mid-render cannot reset a cap. v3's failure was tracking `callsThisVideo` in a
 * module variable; v4 reads the count back from disk on every guarded call.
 *
 * `openStore(file)` is a factory so tests can open a throwaway database, close it, and
 * reopen it to prove caps survive a restart. The CLI uses the lazily-created default
 * store at `<data>/v4.db`.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataDir } from "./config.ts";

export const EPISODE_STATUSES = ["in_progress", "awaiting_approval", "halted", "ready", "published"] as const;
export type EpisodeStatus = (typeof EPISODE_STATUSES)[number];

/**
 * The stage machine, in the order `resume` walks it.
 * The two gates are stages, not flags, so `resume` cannot skip a human approval.
 */
export const STAGES = [
  "facts",
  "script",
  "approval_script",
  "packaging",
  "audio_export",
  "audio_import",
  "scenes",
  "qa",
  "compile",
  "approval_final",
  "publish",
] as const;
export type Stage = (typeof STAGES)[number];

export type StageStatus = "pending" | "running" | "awaiting_approval" | "done" | "failed";

export type EpisodeRow = {
  code: string;
  topic: string;
  title: string | null;
  stage: string | null;
  status: EpisodeStatus;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type StageRow = {
  episode: string;
  stage: string;
  status: StageStatus;
  artifact_path: string | null;
  updated_at: string;
};

export type SceneRow = {
  episode: string;
  scene_id: string;
  template: string | null;
  status: string | null;
  duration_sec: number | null;
  qa_passed: number | null;
  error: string | null;
  updated_at: string;
};

export type CostRow = {
  id: number;
  episode: string | null;
  stage: string;
  provider: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  usd: number;
  at: string;
};

export function nowIso(): string {
  return new Date().toISOString();
}

export type Store = ReturnType<typeof openStore>;

export function openStore(file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS episodes (
      code TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      title TEXT,
      stage TEXT,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stages (
      episode TEXT NOT NULL,
      stage TEXT NOT NULL,
      status TEXT NOT NULL,
      artifact_path TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (episode, stage)
    );

    CREATE TABLE IF NOT EXISTS scenes (
      episode TEXT NOT NULL,
      scene_id TEXT NOT NULL,
      template TEXT,
      status TEXT,
      duration_sec REAL,
      qa_passed INTEGER,
      error TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (episode, scene_id)
    );

    CREATE TABLE IF NOT EXISTS costs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      episode TEXT,
      stage TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      usd REAL NOT NULL,
      at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_costs_episode ON costs(episode);
    CREATE INDEX IF NOT EXISTS idx_costs_at ON costs(at);
  `);

  const all = <T>(sql: string, ...params: unknown[]): T[] =>
    db.prepare(sql).all(...(params as never[])) as T[];
  const one = <T>(sql: string, ...params: unknown[]): T | undefined =>
    db.prepare(sql).get(...(params as never[])) as T | undefined;
  const run = (sql: string, ...params: unknown[]): void => {
    db.prepare(sql).run(...(params as never[]));
  };

  /**
   * "Today" is the machine's calendar day, never UTC.
   *
   * A run at 02:00 in Pakistan is still "today" locally but yesterday in UTC, which is
   * how v2 let the daily cap reset itself mid-morning.
   */
  function localDay(): string {
    return one<{ day: string }>("SELECT date('now', 'localtime') AS day")?.day ?? new Date().toISOString().slice(0, 10);
  }

  function nextEpisodeCode(): string {
    const row = one<{ max: number | null }>(
      "SELECT MAX(CAST(SUBSTR(code, 2) AS INTEGER)) AS max FROM episodes",
    );
    return `e${String(Math.max(1, (row?.max ?? 0) + 1)).padStart(3, "0")}`;
  }

  return {
    file,
    db,
    close(): void {
      db.close();
    },
    localDay,

    /* ------------------------------------------------------------- episodes */

    createEpisode(code: string, topic: string): void {
      const at = nowIso();
      run(
        `INSERT INTO episodes (code, topic, title, stage, status, error, created_at, updated_at)
         VALUES (?, ?, NULL, 'facts', 'in_progress', NULL, ?, ?)`,
        code,
        topic,
        at,
        at,
      );
    },

    episode(code: string): EpisodeRow | undefined {
      return one<EpisodeRow>("SELECT * FROM episodes WHERE code = ?", code);
    },

    episodes(limit = 25): EpisodeRow[] {
      return all<EpisodeRow>("SELECT * FROM episodes ORDER BY created_at DESC, code DESC LIMIT ?", limit);
    },

    setEpisodeField(code: string, patch: { stage?: string; status?: EpisodeStatus; title?: string | null; error?: string | null }): void {
      const current = one<EpisodeRow>("SELECT * FROM episodes WHERE code = ?", code);
      if (!current) throw new Error(`v4: episode ${code} does not exist`);
      run(
        `UPDATE episodes SET stage = ?, status = ?, title = ?, error = ?, updated_at = ? WHERE code = ?`,
        patch.stage ?? current.stage,
        patch.status ?? current.status,
        patch.title === undefined ? current.title : patch.title,
        patch.error === undefined ? current.error : patch.error,
        nowIso(),
        code,
      );
    },

    /* --------------------------------------------------------------- stages */

    setStage(episode: string, stage: string, status: StageStatus, artifactPath?: string | null): void {
      run(
        `INSERT INTO stages (episode, stage, status, artifact_path, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (episode, stage) DO UPDATE SET
           status = excluded.status,
           artifact_path = COALESCE(excluded.artifact_path, stages.artifact_path),
           updated_at = excluded.updated_at`,
        episode,
        stage,
        status,
        artifactPath ?? null,
        nowIso(),
      );
    },

    stage(episode: string, stage: string): StageRow | undefined {
      return one<StageRow>("SELECT * FROM stages WHERE episode = ? AND stage = ?", episode, stage);
    },

    stages(episode: string): StageRow[] {
      return all<StageRow>("SELECT * FROM stages WHERE episode = ? ORDER BY updated_at", episode);
    },

    /** First stage in STAGES order that is not `done`. `STAGES` is the source of truth. */
    nextStage(episode: string): Stage | undefined {
      const done = new Set(
        all<StageRow>("SELECT * FROM stages WHERE episode = ? AND status = 'done'", episode).map((row) => row.stage),
      );
      return STAGES.find((stage) => !done.has(stage));
    },

    /* --------------------------------------------------------------- scenes */

    setScene(episode: string, sceneId: string, patch: {
      template?: string | null;
      status?: string | null;
      durationSec?: number | null;
      qaPassed?: boolean | null;
      error?: string | null;
    }): void {
      const current = one<SceneRow>("SELECT * FROM scenes WHERE episode = ? AND scene_id = ?", episode, sceneId);
      run(
        `INSERT INTO scenes (episode, scene_id, template, status, duration_sec, qa_passed, error, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (episode, scene_id) DO UPDATE SET
           template = excluded.template,
           status = excluded.status,
           duration_sec = excluded.duration_sec,
           qa_passed = excluded.qa_passed,
           error = excluded.error,
           updated_at = excluded.updated_at`,
        episode,
        sceneId,
        patch.template === undefined ? (current?.template ?? null) : patch.template,
        patch.status === undefined ? (current?.status ?? null) : patch.status,
        patch.durationSec === undefined ? (current?.duration_sec ?? null) : patch.durationSec,
        patch.qaPassed === undefined ? (current?.qa_passed ?? null) : patch.qaPassed === null ? null : patch.qaPassed ? 1 : 0,
        patch.error === undefined ? (current?.error ?? null) : patch.error,
        nowIso(),
      );
    },

    scene(episode: string, sceneId: string): SceneRow | undefined {
      return one<SceneRow>("SELECT * FROM scenes WHERE episode = ? AND scene_id = ?", episode, sceneId);
    },

    scenes(episode: string): SceneRow[] {
      return all<SceneRow>("SELECT * FROM scenes WHERE episode = ? ORDER BY scene_id", episode);
    },

    /* ---------------------------------------------------------------- costs */

    recordCost(entry: {
      episode: string | null;
      stage: string;
      provider: string;
      model: string;
      tokensIn?: number;
      tokensOut?: number;
      usd: number;
    }): void {
      run(
        `INSERT INTO costs (episode, stage, provider, model, tokens_in, tokens_out, usd, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        entry.episode ?? null,
        entry.stage,
        entry.provider,
        entry.model,
        Math.round(entry.tokensIn ?? 0),
        Math.round(entry.tokensOut ?? 0),
        entry.usd,
        nowIso(),
      );
    },

    spendForEpisode(episode: string): { usd: number; calls: number } {
      const row = one<{ usd: number | null; calls: number }>(
        "SELECT SUM(usd) AS usd, COUNT(*) AS calls FROM costs WHERE episode = ?",
        episode,
      );
      return { usd: Number(row?.usd ?? 0), calls: Number(row?.calls ?? 0) };
    },

    spendToday(): number {
      const row = one<{ usd: number | null }>(
        "SELECT SUM(usd) AS usd FROM costs WHERE date(at, 'localtime') = date('now', 'localtime')",
      );
      return Number(row?.usd ?? 0);
    },

    spendTotal(): number {
      return Number(one<{ usd: number | null }>("SELECT SUM(usd) AS usd FROM costs")?.usd ?? 0);
    },

    costsByStage(limit = 60): { episode: string | null; stage: string; usd: number; calls: number }[] {
      return all<{ episode: string | null; stage: string; usd: number; calls: number }>(
        `SELECT episode, stage, ROUND(SUM(usd), 6) AS usd, COUNT(*) AS calls
         FROM costs GROUP BY episode, stage ORDER BY episode DESC, usd DESC LIMIT ?`,
        limit,
      );
    },

    costRows(limit = 100): CostRow[] {
      return all<CostRow>("SELECT * FROM costs ORDER BY id DESC LIMIT ?", limit);
    },
  };
}

let defaultStore: Store | undefined;

/** Lazily opens `<data>/v4.db`. The CLI is the only thing that should need this. */
export function store(): Store {
  defaultStore ??= openStore(process.env.V4_DB ?? path.join(dataDir(), "v4.db"));
  return defaultStore;
}

export function closeStore(): void {
  defaultStore?.close();
  defaultStore = undefined;
}
