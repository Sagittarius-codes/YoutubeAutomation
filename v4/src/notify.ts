/**
 * Halt-and-notify.
 *
 * The whole point of v4's error policy: when anything goes wrong we stop, spend nothing
 * more, leave a machine-readable `failed.json` next to the artifacts, and print the one
 * command that fixes it. There is no retry loop here by design — a paid retry storm is
 * what a dollar-per-video budget buys you if you let one exist.
 *
 * Alerting is best-effort. A missing bot token or a Telegram outage must never mask the
 * underlying failure or change the exit path, so `alert()` swallows its own errors.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { telegram } from "./config.ts";
import type { Store } from "./db.ts";
import { failedSchema, formatIssues, type FailedRecord } from "./schemas.ts";
import { log } from "./log.ts";

export type HaltInput = {
  episode: string;
  stage: string;
  error: string;
  sceneId?: string;
  previewPath?: string;
  /** Overrides the generated recovery command (e.g. a stage-specific resume hint). */
  recovery?: string;
};

/**
 * `--scene 14`, `s14`, `S014` and `s0014` all become `s14`, matching script.json ids.
 *
 * The number is parsed before padding, so `S014` normalises to `s14` rather than `s014`;
 * otherwise a zero-padded id would miss its own scene row and `fix` would report "no such
 * scene" for a scene that plainly exists.
 */
export function normaliseSceneId(raw: string | number): string {
  const text = String(raw).trim().toLowerCase();
  const digits = text.replace(/^s/, "");
  if (!/^\d{1,4}$/.test(digits)) throw new Error(`v4: "${raw}" is not a scene id — use --scene 14 or s14`);
  return `s${String(Number(digits)).padStart(2, "0")}`;
}

/** The number form the operator types: `s14` → `14`. */
export function sceneNumber(sceneId: string): string {
  return String(Number(normaliseSceneId(sceneId).slice(1)));
}

export function recoveryCommand(input: HaltInput): string {
  if (input.recovery) return input.recovery;
  if (input.sceneId) {
    return `npm run v4 -- fix ${input.episode} --scene ${sceneNumber(input.sceneId)} "<what to change>"`;
  }
  // A failed stage is retried by resuming; resume re-runs from the first unfinished stage.
  return `npm run v4 -- resume ${input.episode}`;
}

/** Sends a Telegram message if a bot token and chat id are configured; never throws. */
export async function alert(text: string): Promise<boolean> {
  const tg = telegram();
  if (!tg) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${tg.botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: tg.chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) log.warn(`telegram: HTTP ${res.status}`);
    return res.ok;
  } catch (error) {
    log.warn(`telegram: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

function consoleBox(record: FailedRecord): void {
  const rule = "─".repeat(72);
  const lines = [
    rule,
    ` HALTED  ${record.episode} · ${record.stage}${record.sceneId ? ` · ${record.sceneId}` : ""}`,
    rule,
    ` ${record.error}`,
    "",
    ` spent $${record.usdSoFar.toFixed(4)} · ${record.callsSoFar} LLM call(s) so far`,
    record.previewPath ? ` preview ${record.previewPath}` : "",
    "",
    ` fix: ${record.recovery}`,
    rule,
  ].filter((line) => line !== "");
  process.stderr.write(`${lines.join("\n")}\n`);
}

export type HaltResult = { record: FailedRecord; file: string; notified: boolean };

/**
 * Writes `failed.json`, marks the episode halted, alerts, prints the box, returns.
 *
 * Callers do not catch and continue: the contract is that a halt ends the stage loop.
 */
export async function haltEpisode(
  input: HaltInput,
  deps: { store: Store; outDir: string; alert?: (text: string) => Promise<boolean> },
): Promise<HaltResult> {
  const spend = deps.store.spendForEpisode(input.episode);
  const record: FailedRecord = {
    episode: input.episode,
    stage: input.stage,
    error: input.error.slice(0, 2000),
    usdSoFar: Number(spend.usd.toFixed(6)),
    callsSoFar: spend.calls,
    recovery: recoveryCommand(input),
    ...(input.sceneId ? { sceneId: normaliseSceneId(input.sceneId) } : {}),
    ...(input.previewPath ? { previewPath: input.previewPath } : {}),
  };

  // Validate our own artifact before writing it: a malformed failed.json would send the
  // operator to the wrong command, which is worse than no file at all.
  const checked = failedSchema.safeParse(record);
  if (!checked.success) {
    throw new Error(`v4: refusing to write an invalid failed.json — ${formatIssues(checked.error).join("; ")}`);
  }

  const file = path.join(deps.outDir, "failed.json");
  writeFileSync(file, `${JSON.stringify(checked.data, null, 2)}\n`, "utf8");

  try {
    deps.store.setEpisodeField(input.episode, {
      stage: input.stage,
      status: "halted",
      error: checked.data.error,
    });
    deps.store.setStage(input.episode, input.stage, "failed");
    if (input.sceneId) deps.store.setScene(input.episode, checked.data.sceneId!, { status: "failed", error: checked.data.error });
  } catch (error) {
    // A halt must still report even if the DB write fails (locked file, missing episode).
    log.warn(`halt: could not persist state — ${error instanceof Error ? error.message : String(error)}`);
  }

  consoleBox(checked.data);
  const message = [
    `🛑 v4 halted — ${checked.data.episode} · ${checked.data.stage}${checked.data.sceneId ? ` (${checked.data.sceneId})` : ""}`,
    checked.data.error,
    `spent $${checked.data.usdSoFar.toFixed(4)} · ${checked.data.callsSoFar} call(s)`,
    `fix: ${checked.data.recovery}`,
  ].join("\n");
  // The artifact and DB state above are already durable. A failing notifier must not turn
  // a clean halt into an exception that hides the halt box from the operator.
  let notified = false;
  try {
    notified = await (deps.alert ?? alert)(message);
  } catch (error) {
    log.warn(`halt: alerting failed — ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!notified && !telegram()) log.info("telegram not configured — the halt box above is the alert");

  return { record: checked.data, file, notified };
}
