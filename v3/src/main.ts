#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { apiKey, config, loadEnv, videoDir } from "./config.ts";
import { all, spendForVideo, spendToday, spendTotal, upsertVideo } from "./db.ts";
import { make, ORDER, type Stage } from "./pipeline.ts";
import { loadKokoro, speak } from "./voice.ts";
import { FFMPEG, FFPROBE, ffmpeg } from "./audio.ts";
import { generateImage, imageQuality } from "./images.ts";
import { visibleSnippet, type Seo } from "./seo.ts";
import { log } from "./log.ts";

const [, , command, ...rest] = process.argv;

function flag(name: string): string | undefined {
  const index = rest.indexOf(`--${name}`);
  if (index === -1) return undefined;
  return rest[index + 1];
}

function has(name: string): boolean {
  return rest.includes(`--${name}`);
}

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
      const count = Number(flag("n") ?? 1);
      for (let i = 0; i < count; i++) {
        log.step(`batch ${i + 1}/${count}`);
        await make({ mock: has("mock") });
      }
      break;
    }
    case "cost":
      await cost();
      break;
    case "status":
      await status();
      break;
    case "pack":
      await showPack();
      break;
    default:
      log.info("usage: v3 <doctor|preview voice|make|batch|cost|status|pack>");
      process.stdout.write(`  doctor              check ffmpeg, Fireworks, images, voice\n`);
      process.stdout.write(`  preview voice [id]  render a voice sample to listen to\n`);
      process.stdout.write(`  make [--from s]     produce one video (resumable by stage)\n`);
      process.stdout.write(`       [--topic "…"]  your own subject instead of a picked one\n`);
      process.stdout.write(`       [--code e007]  write into a specific video folder\n`);
      process.stdout.write(`  batch -n 2          produce several videos\n`);
      process.stdout.write(`  cost                per-video spend breakdown\n`);
      process.stdout.write(`  status              recent videos and their state\n`);
      process.stdout.write(`  pack <code>         title, description and tags for upload\n`);
  }
}

main().catch((error) => {
  log.error(error instanceof Error ? error.message : String(error));
  if (process.env.DEBUG) console.error(error);
  process.exitCode = 1;
});

void ffmpeg;
