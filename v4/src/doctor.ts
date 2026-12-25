/**
 * `npm run v4 -- doctor` — proves the machine can run v4 before any episode does.
 *
 * Every check here is free. In particular the LLM check is a *key presence* check, not a
 * live call: a doctor run should cost $0.00, so "is the key valid" is answered the first
 * time a real stage calls the API, and a rejected key halts like any other error.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";
import ffprobeStatic from "ffprobe-static";
import { ROOT, REPO_ROOT, apiKey, config, dataDir, llmBaseUrl, loadEnv } from "./config.ts";
import { store } from "./db.ts";
import { budgetSnapshot } from "./llm.ts";
import { log } from "./log.ts";

export type Check = { name: string; ok: boolean; detail: string; warn?: boolean };
export type DoctorReport = { checks: Check[]; failures: number; warnings: number };

const NODE_FLOOR = 22;
const NODE_RECOMMENDED = 26;

function sh(bin: string, args: string[]): string {
  return execFileSync(bin, args, { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/)[0] ?? "").trim();
}

/**
 * ffmpeg-static / ffprobe-static type their export as `string | null` (null when the
 * postinstall download failed). Fail with a message that names the fix, not a TypeError.
 */
function binaryPath(value: string | null, pkg: string): string {
  if (!value) {
    throw new Error(`${pkg} did not resolve a binary — reinstall it (npm rebuild ${pkg})`);
  }
  return value;
}

/**
 * Filter names from `ffmpeg -filters`.
 *
 * Rows look like ` ... ass               V->V       Render ASS subtitles ...`. Matching on
 * the word alone hits the description text; the leading `...` column is what makes a row
 * a filter, so it is part of the pattern.
 */
export function parseFilterNames(output: string): Set<string> {
  const names = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*\.\.\.\s+(\S+)\s/.exec(line);
    if (match) names.add(match[1]!);
  }
  return names;
}

/** Writes a probe file and deletes it again — the folder existing is not the same as being writable. */
function canWrite(dir: string): { ok: boolean; detail: string } {
  const probe = path.join(dir, `.v4-write-probe-${process.pid}`);
  try {
    writeFileSync(probe, "ok");
    rmSync(probe, { force: true });
    return { ok: true, detail: dir };
  } catch (error) {
    return { ok: false, detail: `${dir} — ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function doctor(): DoctorReport {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string, warn = false) => checks.push({ name, ok, detail, warn });
  const finish = (): DoctorReport => ({
    checks,
    failures: checks.filter((check) => !check.ok && !check.warn).length,
    warnings: checks.filter((check) => !check.ok && check.warn).length,
  });

  loadEnv();

  /* ---------------------------------------------------------------- runtime */
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  add("node", nodeMajor >= NODE_FLOOR, `${process.versions.node}${nodeMajor < NODE_RECOMMENDED ? ` (works; ${NODE_RECOMMENDED}+ is the target)` : ""}`);

  let cfg: ReturnType<typeof config>;
  try {
    cfg = config();
    add("config.yaml", true, path.relative(ROOT, process.env.V4_CONFIG ?? path.join(ROOT, "config.yaml")) || "config.yaml");
  } catch (error) {
    add("config.yaml", false, error instanceof Error ? error.message : String(error));
    return finish();
  }

  /* ------------------------------------------------------------------ media */
  try {
    const bin = binaryPath(ffmpegPath, "ffmpeg-static");
    const version = sh(bin, ["-hide_banner", "-version"]);
    add("ffmpeg", true, `${firstLine(version).replace(/^ffmpeg version /, "")} — ${bin}`);
    // libass is what Phase 5's `ass` karaoke filter needs. Checked two ways so a build
    // that omits the configure line is not a false failure.
    const configureFlag = /--enable-libass/.test(version);
    let filter = false;
    try {
      filter = parseFilterNames(sh(bin, ["-hide_banner", "-filters"])).has("ass");
    } catch {
      filter = false;
    }
    add("ffmpeg libass", configureFlag && filter, `configure=${configureFlag} ass-filter=${filter}`);
  } catch (error) {
    add("ffmpeg", false, error instanceof Error ? error.message : String(error));
  }

  try {
    const bin = binaryPath(ffprobeStatic.path, "ffprobe-static");
    add("ffprobe", true, `${firstLine(sh(bin, ["-hide_banner", "-version"]))} — ${bin}`);
  } catch (error) {
    add("ffprobe", false, error instanceof Error ? error.message : String(error));
  }

  /* -------------------------------------------------------------------- llm */
  const key = apiKey();
  add(
    "llm api key",
    Boolean(key),
    key ? `${key.slice(0, 6)}… (${key.length} chars) → ${llmBaseUrl()}` : "no FIREWORKS_API_KEY or LLM_API_KEY in v4/.env, repo .env or the environment",
  );
  if (key) {
    // Presence only — a live probe here would make `doctor` cost money.
    add("llm models", true, `strong=${cfg.models.strong.split("/").pop()} fast=${cfg.models.fast.split("/").pop()} (no call made)`);
  }

  /* ------------------------------------------------------------ filesystem */
  for (const [name, dir] of [["data writable", dataDir()], ["v4 root writable", ROOT]] as const) {
    const result = canWrite(dir);
    add(name, result.ok, result.detail);
  }

  try {
    const stats = statfsSync(dataDir());
    const freeGb = (stats.bavail * stats.bsize) / 1024 ** 3;
    // A 10-minute 1080p master plus the scene clips it is built from is roughly 2 GB;
    // 5 GB leaves room for a retry of one scene without deleting the previous master.
    add("disk free", freeGb >= 5, `${freeGb.toFixed(1)} GB free (want ≥ 5 GB)`);
  } catch (error) {
    add("disk free", true, `unknown — ${error instanceof Error ? error.message : String(error)}`, true);
  }

  const templates = path.join(ROOT, cfg.paths.templates);
  const templateFiles = existsSync(templates) ? readdirSync(templates) : [];
  // Expected to be empty in Phase 1: the 10 templates are a Phase 4 deliverable, so this
  // is a note about where the code stands, not a failure the operator must fix now.
  add(
    "templates",
    templateFiles.length > 0,
    templateFiles.length ? `${templateFiles.length} file(s)` : "empty — the 10 scene templates arrive in Phase 4",
    true,
  );

  /* --------------------------------------------------------------------- db */
  try {
    const database = store();
    const mode = database.db.prepare("PRAGMA journal_mode;").get() as { journal_mode?: string } | undefined;
    add("sqlite", true, `${path.relative(ROOT, database.file)} · journal=${mode?.journal_mode ?? "?"} · local day ${database.localDay()}`);
    const budget = budgetSnapshot(null, database);
    add(
      "budget",
      true,
      `today $${budget.todayUsd.toFixed(4)}/$${budget.caps.dailyUsd} · all $${budget.totalUsd.toFixed(4)}/$${budget.caps.creditsUsd} · per video $${budget.caps.maxUsdPerEpisode}/${budget.caps.maxCallsPerEpisode} calls`,
    );
  } catch (error) {
    add("sqlite", false, error instanceof Error ? error.message : String(error));
  }

  /* -------------------------------------------------------------------- env */
  const envFiles = [path.join(ROOT, ".env"), path.join(REPO_ROOT, ".env")].filter((file) => existsSync(file));
  add(
    "env file",
    envFiles.length > 0,
    envFiles.length ? envFiles.map((file) => path.relative(ROOT, file)).join(", ") : "no .env — keys must come from the environment",
    true,
  );

  return finish();
}

export function printDoctor(report: DoctorReport): number {
  log.step("doctor: environment");
  for (const check of report.checks) {
    log.plain(`  ${check.ok ? "✓" : check.warn ? "!" : "✗"} ${check.name.padEnd(18)} ${check.detail}`);
  }
  if (report.failures) {
    log.error(`doctor: ${report.failures} check(s) failed${report.warnings ? `, ${report.warnings} warning(s)` : ""}`);
    return 1;
  }
  log.ok(`doctor: all checks passed${report.warnings ? ` (${report.warnings} warning(s))` : ""}`);
  return 0;
}
