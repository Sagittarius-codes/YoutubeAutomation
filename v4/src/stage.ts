/**
 * Shared plumbing for LLM-backed stages.
 *
 * Three phases need the same four things, so they live here rather than being copied:
 *
 *   1. `--mock` resolution — a stage either calls the provider or reads a fixture, and
 *      the decision is made once per run, not per call site.
 *   2. Pre-flight estimates — every real call prints what it is about to cost before it
 *      spends it. A cap that is only discovered after the spend is not a cap.
 *   3. Artifact write-then-validate — a stage file is validated *before* it lands, so a
 *      crash cannot leave a half-valid `script.json` that the next stage trusts.
 *   4. Halt wrapping — turning a thrown stage error into `failed.json` + non-zero exit.
 *
 * v3's rule that v4 keeps: never overwrite a good artifact on a transient failure. These
 * helpers write to a temp name and rename, so a killed process leaves the old file intact.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config, episodeDir, fixturesDir } from "./config.ts";
import type { Store } from "./db.ts";
import { estimateUsd, type Tier } from "./llm.ts";
import { log } from "./log.ts";
import { formatIssues, stageSchemas, type StageName } from "./schemas.ts";
import type { z } from "zod";

export type StageOptions = {
  /** Read/write fixtures instead of calling the provider. Costs $0.00. */
  mock: boolean;
  /** Regenerate from scratch even if the artifact already exists. */
  force: boolean;
  store: Store;
};

/** Reads `--mock` / `--force` from argv once, so every stage agrees. */
export function stageOptions(argv: readonly string[], store: Store): StageOptions {
  return {
    mock: argv.includes("--mock") || argv.includes("-mock"),
    force: argv.includes("--force") || argv.includes("-force"),
    store,
  };
}

/* ------------------------------------------------------------------- budgets */

export type Preflight = {
  tier: Tier;
  stage: string;
  label: string;
  tokensIn: number;
  tokensOut: number;
};

const CHARS_PER_TOKEN = 4;

/**
 * Rough token count from characters.
 *
 * Deliberately an over-estimate: 4 chars/token is the pessimistic end for English and
 * JSON, and a pre-flight number that under-states spend teaches the operator to ignore it.
 */
export function estimateTokens(...texts: string[]): number {
  return Math.ceil(texts.join("").length / CHARS_PER_TOKEN);
}

/**
 * Prints the cost of a call about to happen, and the headroom it leaves.
 *
 * Runs before every real (non-mock) call. In `--mock` it prints the same line with
 * $0.00, so a mock run still shows the shape and size of what production would do.
 */
export function printPreflight(
  preflight: Preflight,
  options: { mock: boolean; episode: string; spentUsd: number; maxUsd: number; callsUsed: number; maxCalls: number },
): number {
  const usd = estimateUsd(preflight.tier, preflight.tokensIn, preflight.tokensOut);
  const label = preflight.label.padEnd(16);
  if (options.mock) {
    log.info(
      `preflight ${label} ${preflight.tier.padEnd(6)} ~${preflight.tokensIn}in/${preflight.tokensOut}out  $0.0000 (mock)`,
    );
    return 0;
  }
  const after = options.spentUsd + usd;
  log.info(
    `preflight ${label} ${preflight.tier.padEnd(6)} ~${preflight.tokensIn}in/${preflight.tokensOut}out  ` +
      `~$${usd.toFixed(4)}  → $${after.toFixed(4)}/$${options.maxUsd.toFixed(2)} · ` +
      `call ${options.callsUsed + 1}/${options.maxCalls}`,
  );
  return usd;
}

/* ---------------------------------------------------------------- artifacts */

/**
 * Validates then atomically writes a stage artifact.
 *
 * The validate-before-write order is the point: a schema violation must not become a
 * file on disk that a later stage reads and trusts. Writing to `.tmp` and renaming is
 * what makes this safe to interrupt.
 */
export function writeStageArtifact<T>(file: string, stage: StageName, data: T): T {
  const parsed = stageSchemas[stage].safeParse(data);
  if (!parsed.success) {
    throw new Error(`${stage}: refusing to write an invalid artifact — ${formatIssues(parsed.error).join("; ")}`);
  }
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(parsed.data, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
  return parsed.data as T;
}

export function readArtifact<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/* ------------------------------------------------------------------ fixtures */

/**
 * Where a stage's fixture lives.
 *
 * Fixtures are keyed by stage and, for per-scene artifacts, by id, so one mock run can
 * cover a whole episode without every scene sharing a single canned response.
 */
export function fixtureFile(stage: string, key?: string): string {
  const dir = fixturesDir();
  return key ? path.join(dir, stage, `${key}.json`) : path.join(dir, `${stage}.json`);
}

/**
 * Reads a fixture, or throws with the two ways to fix a missing one.
 *
 * A missing fixture in `--mock` is a hard stop: silently falling back to a real paid call
 * would turn a zero-spend run into a billed one, which is the exact opposite of what
 * `--mock` promises.
 */
export function readFixture<T>(stage: string, key?: string): T {
  const file = fixtureFile(stage, key);
  if (!existsSync(file)) {
    throw new Error(
      `--mock: no fixture for ${stage}${key ? `/${key}` : ""} at ${path.relative(process.cwd(), file)}.\n` +
        `  Either add that fixture, or drop --mock to make a real call (which costs money).`,
    );
  }
  const parsed = JSON.parse(readFileSync(file, "utf8")) as T | { fixtures: T[] };
  // A list fixture lets one file serve `--mock --all` across several episodes.
  if (parsed && typeof parsed === "object" && "fixtures" in parsed && Array.isArray(parsed.fixtures)) {
    const first = parsed.fixtures[0];
    if (first === undefined) throw new Error(`--mock: ${path.relative(process.cwd(), file)} has an empty fixtures list`);
    return first;
  }
  return parsed as T;
}

/** Writes a real response back as a fixture, so a paid run can seed future mock runs. */
export function writeFixture(stage: string, data: unknown, key?: string): string {
  const file = fixtureFile(stage, key);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return file;
}

/* -------------------------------------------------------------- stage result */

export type StageOutcome = { ok: true; artifact: string; usd: number } | { ok: false; error: string; artifact?: string };

/** Path of a stage artifact inside the episode folder. */
export function artifactPath(episode: string, name: string): string {
  return path.join(episodeDir(episode), name);
}

/** The budget numbers a pre-flight line needs, read fresh each time. */
export function budgetLine(store: Store, episode: string) {
  const caps = config().budget;
  const spend = store.spendForEpisode(episode);
  return {
    spentUsd: spend.usd,
    maxUsd: caps.max_usd_per_video,
    callsUsed: spend.calls,
    maxCalls: caps.max_llm_calls_per_video,
  };
}

export type ValidatedFixture<T> = { data: T; issues: string[] };

/** Validates a fixture against a schema before the stage consumes it. */
export function validateFixture<T>(schema: z.ZodType<T>, data: unknown, label: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`fixture ${label} does not match its schema — ${formatIssues(parsed.error).join("; ")}`);
  }
  return parsed.data;
}
