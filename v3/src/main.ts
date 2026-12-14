#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT, apiKey, config, loadEnv, videoDir } from "./config.ts";
import { all, madeToday, nextCode, spendForVideo, spendToday, spendTotal, unfinishedToday, upsertVideo } from "./db.ts";
import { BudgetError } from "./llm.ts";
import { countFlag as countFlagIn, flag as flagIn, has as hasIn } from "./args.ts";
import { hasOAuth, publish } from "./publish.ts";
import { make, ORDER, type Stage } from "./pipeline.ts";
import { loadKokoro, speak } from "./voice.ts";
import { FFMPEG, FFPROBE, ffmpeg } from "./audio.ts";
import { generateImage, imageQuality } from "./images.ts";
import { descriptionWithHashtags, visibleSnippet, type Seo } from "./seo.ts";
import { log } from "./log.ts";

const [, , command, ...rest] = process.argv;

/**
 * Reads a flag as either `--name value` or `-name value`.
 *
 * Both forms are accepted; the parsing and its regression tests live in args.ts so
 * they can be tested without executing this CLI.
 */
const flag = (name: string) => flagIn(rest, name);
const has = (name: string) => hasIn(rest, name);
const countFlag = (name: string, fallback: number) => countFlagIn(rest, name, fallback);

async function doctor(): Promise<void> {
  const cfg = config();
  let failures = 0;
  const check = (name: string, ok: boolean, detail: string) => {
    process.stdout.write(`  ${ok ? "✓" : "✗"} ${name.padEnd(22)} ${detail}\n`);
    if (!ok) failures++;
  };

  log.step("doctor: environment");
  check("node", Number(process.versions.node.split(".")[0]) >= 22, process.versions.node);
  check("ffmpeg", existsSync(FFMPEG), FFMPEG);
  check("ffprobe", existsSync(FFPROBE), FFPROBE);

  log.step("doctor: Fireworks");
  try {
    const key = apiKey();
    check("api key", key.length > 20, `${key.slice(0, 6)}… (${key.length} chars)`);
    const res = await fetch("https://api.fireworks.ai/inference/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: cfg.models.fast,
        messages: [{ role: "user", content: 'Reply with JSON only: {"ok":true}' }],
        max_tokens: 50,
        temperature: 0,
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = await res.text();
    check("live text call", res.ok, res.ok ? `${cfg.models.fast.split("/").pop()} ok` : `${res.status}: ${body.slice(0, 120)}`);
  } catch (error) {
    check("live text call", false, error instanceof Error ? error.message : String(error));
  }

  log.step("doctor: image provider");
  try {
    const started = Date.now();
    const result = await generateImage("cinematic photograph of a steel gear on a dark workbench, warm rim light", 4242, null);
    const quality = await imageQuality(result.file);
    check("image generation", quality.ok, `${path.basename(result.file)} ${quality.ok ? "ok" : quality.reason} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (error) {
    check("image generation", false, error instanceof Error ? error.message : String(error));
  }

  log.step("doctor: Kokoro voice");
  try {
    await loadKokoro();
    const line = await speak("This is the LogicWeird voice check.");
    check("voice synthesis", line.rate === 44100 && line.seconds > 0.5, `${line.seconds.toFixed(2)}s @ ${line.rate}Hz`);
    log.info(`sample: ${line.file}`);
  } catch (error) {
    check("voice synthesis", false, error instanceof Error ? error.message : String(error));
  }

  log.step("doctor: spend");
  log.info(`today $${spendToday().toFixed(4)} / $${cfg.budget.daily_cap_usd} · total $${spendTotal().toFixed(4)} / $${cfg.budget.credits_usd}`);

  if (failures) {
    log.error(`doctor: ${failures} check(s) failed`);
    process.exitCode = 1;
  } else {
    log.ok("doctor: all checks passed");
  }
}

async function previewVoice(): Promise<void> {
  const cfg = config();
  // Skip the flag itself and its value, or "--text hello" is read as two voices.
  const textFlagAt = rest.indexOf("--text");
  const voices = rest.filter((item, index) => {
    if (item.startsWith("--")) return false;
    if (item === "voice") return false;
    if (textFlagAt !== -1 && index === textFlagAt + 1) return false;
    return true;
  });
  const list = voices.length ? voices : [cfg.voice.default_voice, "af_bella", "am_michael", "bf_emma"];
  const dir = videoDir("voice-preview");
  const text = flag("text") ?? "The ocean looks blue because water absorbs red light, and the deeper you go, the bluer it gets.";
  log.step(`preview: ${list.length} voice(s)`);
  for (const voice of list) {
    try {
      const line = await speak(text, { voice });
      log.ok(`${voice.padEnd(12)} ${line.seconds.toFixed(2)}s @ ${line.rate}Hz → ${line.file}`);
    } catch (error) {
      log.error(`${voice}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  log.info(`folder: ${dir}`);
}

async function cost(): Promise<void> {
  const cfg = config();
  const rows = all<{ code: string | null; stage: string; usd: number; calls: number }>(
    `SELECT code, stage, ROUND(SUM(usd), 6) AS usd, COUNT(*) AS calls
     FROM costs GROUP BY code, stage ORDER BY code DESC, usd DESC LIMIT 60`,
  );
  if (!rows.length) {
    log.info("cost: no spend recorded yet");
    return;
  }
  log.step("cost by video / stage");
  for (const row of rows) {
    process.stdout.write(`  ${(row.code ?? "(none)").padEnd(8)} ${row.stage.padEnd(10)} $${row.usd.toFixed(5)}  ${row.calls} call(s)\n`);
  }
  log.step("totals");
  log.info(`today $${spendToday().toFixed(4)} / $${cfg.budget.daily_cap_usd}`);
  log.info(`all   $${spendTotal().toFixed(4)} / $${cfg.budget.credits_usd}`);
}

async function status(): Promise<void> {
  const rows = all<{ code: string; state: string; topic: string | null; title: string | null; created_at: string }>(
    "SELECT code, state, topic, title, created_at FROM videos ORDER BY created_at DESC LIMIT 25",
  );
  if (!rows.length) {
    log.info("status: no videos yet");
    return;
  }
  for (const row of rows) {
    const spend = spendForVideo(row.code);
    process.stdout.write(
      `  ${row.code}  ${row.state.padEnd(12)} $${spend.usd.toFixed(4)}  ${(row.title ?? row.topic ?? "").slice(0, 60)}\n`,
    );
  }
}

/** Prints the upload-ready metadata for a finished video. */
async function publishOne(code: string): Promise<void> {
  const dir = videoDir(code);
  const videoFile = path.join(dir, `${code}.mp4`);
  const metaFile = path.join(dir, "metadata.json");
  if (!existsSync(videoFile)) throw new Error(`publish: ${code} has no rendered video`);
  if (!existsSync(metaFile)) throw new Error(`publish: ${code} has no metadata.json — run  v3 make --code ${code} --from seo`);

  const meta = JSON.parse(readFileSync(metaFile, "utf8")) as Seo;
  const privacy = (flag("privacy") ?? "private") as "private" | "unlisted" | "public";
  if (!["private", "unlisted", "public"].includes(privacy)) {
    throw new Error(`--privacy must be private, unlisted or public (got "${privacy}")`);
  }

  const thumb = path.join(dir, "thumbnail.jpg");
  const result = await publish({
    code,
    videoFile,
    thumbnailFile: existsSync(thumb) ? thumb : null,
    title: meta.title,
    description: descriptionWithHashtags(meta),
    tags: meta.tags,
    privacy,
    publishAt: flag("at"),
  });

  log.ok(`publish: ${code} → ${result.url}`);
  log.info(`  privacy ${result.privacy}${result.privacy !== privacy ? ` (YouTube downgraded from ${privacy} — the project has not passed the API audit)` : ""}`);
  log.info(`  thumbnail ${result.thumbnailSet ? "set" : "not set"}`);
}

/** Uploads every finished reel that has not been published yet. */
async function publishPending(): Promise<void> {
  const privacy = (flag("privacy") ?? "private") as "private" | "unlisted" | "public";
  const rows = all<{ code: string }>(
    "SELECT code FROM videos WHERE state = 'qc_passed' ORDER BY code",
  );
  if (!rows.length) {
    log.info("publish: nothing waiting — no video is in the qc_passed state");
    return;
  }
  log.step(`publish: ${rows.length} finished reel(s) not yet uploaded`);
  let ok = 0;
  for (const row of rows) {
    try {
      await publishOne(row.code);
      ok++;
    } catch (error) {
      // One failure must not stop the rest, same rule the daily runner follows.
      log.error(`publish: ${row.code} failed — ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  log.step(`publish: ${ok}/${rows.length} uploaded`);
  if (ok < rows.length) process.exitCode = 1;
}

async function showPack(): Promise<void> {
  const code = rest[0];
  if (!code) {
    log.error("usage: v3 pack <code>");
    process.exitCode = 1;
    return;
  }
  const dir = videoDir(code);
  const read = (name: string) => {
    const file = path.join(dir, name);
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const meta = read("metadata.json") as (Seo & Record<string, unknown>) | null;
  const script = read("script.json") as { title?: string; hook?: string } | null;
  const qc = read("qc.json") as { passed?: boolean } | null;
  const video = path.join(dir, `${code}.mp4`);
  const cover = path.join(dir, "cover.jpg");
  const thumb = path.join(dir, "thumbnail.jpg");

  process.stdout.write(`\n  code     ${code}\n`);
  process.stdout.write(`  video    ${existsSync(video) ? video : "(not rendered)"}\n`);
  process.stdout.write(`  cover    ${existsSync(cover) ? cover : "(none)"}\n`);
  process.stdout.write(`  thumb    ${existsSync(thumb) ? thumb : "(none — upload cover.jpg as-is)"}\n`);
  process.stdout.write(`  qc       ${qc?.passed ? "PASSED" : "not passed"}\n`);
  process.stdout.write(`  title    ${meta?.title ?? script?.title ?? ""}   (${(meta?.title ?? script?.title ?? "").length} chars)\n`);
  process.stdout.write(`  hook     ${script?.hook ?? ""}\n`);
  if (meta) {
    process.stdout.write(`  snippet  ${visibleSnippet(meta)}\n`);
    process.stdout.write(`\n  description\n${meta.description.split("\n").map((line) => `    ${line}`).join("\n")}\n`);
    process.stdout.write(`\n  tags     ${meta.tags.join(", ")}\n`);
    process.stdout.write(`  hashtags ${meta.hashtags.join(" ")}\n`);
  }
  const spend = spendForVideo(code);
  process.stdout.write(`\n  cost     $${spend.usd.toFixed(4)} across ${spend.calls} paid call(s)\n`);
  // The description file is the thing to paste: it already ends with the hashtags.
  if (meta) process.stdout.write(`  paste    ${path.join(dir, "description.txt")}\n\n`);
}

/**
 * Produces the day's quota of videos, one at a time, and never lets one failure stop
 * the rest.
 *
 * Why this exists separately from `batch`: `batch` rethrows on the first error, so a
 * single bad LLM reply at 6am would leave the channel with zero videos instead of four.
 * Here every video is its own try/catch, the run reports what it made, and the exit
 * code is non-zero only when the quota was not met — which is what the scheduler checks.
 *
 * Resuming: a video that died mid-way is left as `in_progress` and gets retried from its
 * last finished stage on the next attempt, so a rate-limit stall at the image stage does
 * not pay for the script again.
 */
async function daily(): Promise<void> {
  const cfg = config();
  const target = countFlag("count", 5);
  const mock = has("mock");
  // Publishing is on by default, matching `schedule`, so a hand-run `npm run daily`
  // behaves the same as the 10 PM task. Opt out with --no-publish.
  const publishing = !has("no-publish");

  // The budget guard throws BudgetError from inside make(); catching it here stops the
  // whole run rather than burning through five failures that all say the same thing.
  const done = madeToday();
  const remaining = Math.max(0, target - done.count);
  log.step(`daily: target ${target}, already made today ${done.count}${done.codes.length ? ` (${done.codes.join(", ")})` : ""}, ${remaining} to go`);

  if (remaining === 0) {
    log.ok("daily: quota already met for today");
    // A second run in the day is still useful when publishing is on: reels made earlier
    // (or a run that died before upload) get pushed without making anything new.
    if (publishing) await publishPending();
    return;
  }

  const retryable = unfinishedToday();
  if (retryable.length) log.info(`daily: resuming unfinished video(s) ${retryable.join(", ")}`);

  const made: string[] = [];
  const needsEdit: string[] = [];
  const failed: { code?: string; error: string }[] = [];
  let stoppedByBudget: string | null = null;

  for (let i = 0; i < remaining; i++) {
    // Allocate the code here rather than inside make(), so a video that fails still has
    // a known code to report. make() records the row before its first paid call, so
    // nextCode() advances even when the attempt dies.
    const code = retryable[i] ?? nextCode();
    log.step(`daily: video ${done.count + i + 1}/${target}${retryable[i] ? ` (resume ${code})` : ""}`);
    try {
      await make({ code, mock });
      made.push(code);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof BudgetError) {
        stoppedByBudget = message;
        log.warn(`daily: stopping — ${message}`);
        break;
      }
      // A QC failure has already written the video and its metadata; it is still a
      // usable artifact, just one that needs a human look, so it counts as made.
      if (/^QC failed/.test(message)) {
        needsEdit.push(code);
        log.warn(`daily: ${code} needs an edit — ${message}`);
      } else {
        failed.push({ code, error: message });
        log.error(`daily: video ${done.count + i + 1} failed — ${message}`);
      }
    }
    log.info(`daily: spend today $${spendToday().toFixed(4)} / $${cfg.budget.daily_cap_usd}`);
  }

  const produced = made.length + needsEdit.length;
  log.step(`daily: ${produced}/${target} made${needsEdit.length ? ` (${needsEdit.length} need an edit)` : ""}, ${failed.length} failed`);
  for (const item of failed) log.error(`  ${item.code ?? "(new)"}: ${item.error.slice(0, 200)}`);
  if (stoppedByBudget) log.warn(`daily: halted by budget — ${stoppedByBudget}`);

  const met = done.count + produced >= target;
  if (!met) process.exitCode = 1;
  if (publishing) {
    // Uploads everything in qc_passed, which includes any backlog from earlier days.
    await publishPending();
  } else if (produced) {
    log.info(`daily: upload with  v3 pack <code>  for each: ${[...made, ...needsEdit].join(", ")}`);
  }
}

/**
 * Registers a Windows Task Scheduler job that runs `v3 daily` every evening.
 *
 * `schtasks` is used directly (as agent.mjs does) so there is no extra dependency.
 *
 * The task does not hold the real command. `/TR` is capped at 261 characters by
 * schtasks, and the full line — node path, tsx path, checkout path, log path — runs
 * past that on a normal install, which fails with "Value for '/TR' option cannot be
 * more than 261 character(s)". So the long command is written to a small .cmd wrapper
 * next to the checkout and the task only has to point at that file.
 */
async function schedule(): Promise<void> {
  if (process.platform !== "win32") {
    throw new Error("schedule: only Windows Task Scheduler is supported here; on macOS/Linux use cron with `npm run daily`");
  }
  const time = flag("time") ?? "22:00";
  const count = countFlag("count", 5);
  const name = flag("name") ?? "LogicWeird v3 Daily";
  // Publishing is on unless the operator explicitly opts out. A scheduled run that makes
  // reels and never uploads is not "fully automatic", which is the whole point.
  const publishing = !has("no-publish");
  const privacy = flag("privacy") ?? "private";
  const logFile = path.join(ROOT, "data", "daily.log");
  const tsx = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  if (!existsSync(tsx)) throw new Error(`schedule: tsx not found at ${tsx} — run npm install first`);
  if (publishing && !hasOAuth()) {
    throw new Error(
      "schedule: --publish needs a YouTube login, and none was found at data/youtube-token.json.\n" +
        "  Run  node agent.mjs login  from the repo root once, or re-run schedule with --no-publish.",
    );
  }

  // The wrapper lives outside data/ so a clean of generated media cannot remove it.
  const wrapper = path.join(ROOT, "run-daily.cmd");
  const publishArgs = publishing ? ` --publish --privacy ${privacy}` : "";
  const script = [
    "@echo off",
    "REM Generated by: v3 schedule — change the time with `v3 schedule --time HH:MM` instead.",
    "chcp 65001 >nul",
    `cd /d "${ROOT}"`,
    `"${process.execPath}" "${tsx}" src/main.ts daily --count ${count}${publishArgs} >> "${logFile}" 2>&1`,
    "",
  ].join("\r\n");
  writeFileSync(wrapper, script, "utf8");

  // /TR still needs its own quotes because the wrapper path contains spaces. Those
  // inner quotes push it over the limit, so fall back to the 8.3 short path when it
  // exists — that is what makes this work for a checkout under "Automation Pipeline".
  let target = `"${wrapper}"`;
  if (target.length > 261) {
    const short = shortPath(wrapper);
    if (short) target = `"${short}"`;
  }
  if (target.length > 261) {
    throw new Error(
      `schedule: the task command is ${target.length} chars, over Windows' 261 limit even with a wrapper.\n` +
        `Move the checkout to a shorter path (e.g. C:\\BitsLogicReelAutomation) or create the task by hand:\n` +
        `  schtasks /Create /F /TN "${name}" /SC DAILY /ST ${time} /TR "${target}"`,
    );
  }

  execFileSync("schtasks", ["/Create", "/F", "/TN", name, "/SC", "DAILY", "/ST", time, "/TR", target], { stdio: "inherit" });
  log.ok(`schedule: "${name}" will run  v3 daily --count ${count}  every day at ${time}`);
  log.info(`wrapper: ${wrapper}`);
  log.info(`log: ${logFile}`);
  log.info(`remove with:  v3 unschedule`);
}

/** The 8.3 form of a path, or null when 8.3 names are disabled on the volume. */
function shortPath(file: string): string | null {
  try {
    const out = execFileSync("cmd", ["/c", `for %I in ("${file}") do @echo %~sI`], { encoding: "utf8" }).trim();
    // cmd echoes the literal expression back when the path does not resolve.
    return out && !out.includes("%") && existsSync(out) ? out : null;
  } catch {
    return null;
  }
}

async function unschedule(): Promise<void> {
  const name = flag("name") ?? "LogicWeird v3 Daily";
  try {
    execFileSync("schtasks", ["/Delete", "/TN", name, "/F"], { stdio: "inherit" });
    log.ok(`schedule: removed "${name}"`);
  } catch {
    log.warn(`schedule: no task named "${name}"`);
  }
}

async function main(): Promise<void> {
  loadEnv();
  switch (command) {
    case "doctor":
      await doctor();
      break;
    case "preview":
      if (rest[0] === "voice") await previewVoice();
      else log.error("usage: v3 preview voice [voiceIds...] [--text \"...\"]");
      break;
    case "make": {
      const from = flag("from") as Stage | undefined;
      if (from && !ORDER.includes(from)) {
        log.error(`unknown stage "${from}". Valid: ${ORDER.join(", ")}`);
        process.exitCode = 1;
        return;
      }
      const code = flag("code");
      if (code) upsertVideo(code, "in_progress");
      const file = await make({ from, code, mock: has("mock"), topic: flag("topic") });
      log.ok(`done: ${file}`);
      break;
    }
    case "batch": {
      const count = countFlag("n", 1);
      for (let i = 0; i < count; i++) {
        log.step(`batch ${i + 1}/${count}`);
        await make({ mock: has("mock") });
      }
      break;
    }
    case "daily":
      await daily();
      break;
    case "schedule":
      await schedule();
      break;
    case "unschedule":
      await unschedule();
      break;
    case "cost":
      await cost();
      break;
    case "status":
      await status();
      break;
    case "pack":
      await showPack();
      break;
    case "publish": {
      // No code means "upload everything finished that has not gone up yet".
      const code = rest.find((item) => !item.startsWith("-") && /^e\d{3}$/.test(item));
      if (!hasOAuth()) {
        log.error("publish: no YouTube login. Run  node agent.mjs login  from the repo root once.");
        process.exitCode = 1;
        break;
      }
      if (code) await publishOne(code);
      else await publishPending();
      break;
    }
    default:
      log.info("usage: v3 <doctor|preview voice|make|batch|daily|schedule|unschedule|cost|status|pack|publish>");
      process.stdout.write(`  doctor              check ffmpeg, Fireworks, images, voice\n`);
      process.stdout.write(`  preview voice [id]  render a voice sample to listen to\n`);
      process.stdout.write(`  make [--from s]     produce one video (resumable by stage)\n`);
      process.stdout.write(`       [--topic "…"]  your own subject instead of a picked one\n`);
      process.stdout.write(`       [--code e007]  write into a specific video folder\n`);
      process.stdout.write(`  batch -n 2          produce several videos (stops on the first failure)\n`);
      process.stdout.write(`  daily [--count 5]   make today's quota, resuming unfinished work\n`);
      process.stdout.write(`       [--publish]    then upload every finished reel to YouTube\n`);
      process.stdout.write(`  schedule [--time 06:00] [--count 5]   run daily automatically every day\n`);
      process.stdout.write(`  unschedule          remove the scheduled task\n`);
      process.stdout.write(`  cost                per-video spend breakdown\n`);
      process.stdout.write(`  status              recent videos and their state\n`);
      process.stdout.write(`  pack <code>         title, description and tags for upload\n`);
      process.stdout.write(`  publish [code]      upload to YouTube (all finished reels if no code)\n`);
      process.stdout.write(`       [--privacy private|unlisted|public]\n`);
      process.stdout.write(`       [--at "2026-12-09T18:00:00Z"]  schedule instead of posting now\n`);
  }
}

main().catch((error) => {
  log.error(error instanceof Error ? error.message : String(error));
  if (process.env.DEBUG) console.error(error);
  process.exitCode = 1;
});

void ffmpeg;
