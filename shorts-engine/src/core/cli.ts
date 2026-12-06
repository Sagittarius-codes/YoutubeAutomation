#!/usr/bin/env node
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { Command } from "commander";
import { all, get, run } from "./db.ts";
import { ROOT, ensureDirs, loadEngineConfig, loadNiche } from "./config.ts";
import { makeLlm, loadEnv } from "./llm.ts";
import { log } from "./logger.ts";
import { spendSummary } from "./ledger.ts";
import { budgetStatus, videoLimitForToday } from "../orchestrator/budget.ts";
import {
  advance,
  createVideoFromBrief,
  engineStatus,
  pendingVideos,
  produceToReview,
  recoverRunningJobs,
  videoByCode,
  videoById,
  type Context,
  type VideoState,
} from "../orchestrator/machine.ts";
import { openBriefs, planWeek } from "../planner/calendar.ts";
import { refreshLessons, learningReport } from "../learn/lessons.ts";
import { captureDueSnapshots, importStudioCsv } from "../learn/analytics.ts";
import { scoreVideos } from "../learn/score.ts";
import { createExperiment, evaluateExperiments } from "../learn/experiments.ts";
import { scheduleApproved } from "../publish/slots.ts";
import { writeStudioQueue } from "../publish/studioQueue.ts";
import { hasToken, postComment, setThumbnail, uploadVideo } from "../publish/youtube.ts";
import { startReviewServer } from "../review/server.ts";

const program = new Command();
program.name("engine").description("LogicWeird Shorts Engine v2").option("--mock", "run offline with fixtures and synthetic media");

function ctxFor(mock: boolean): Context {
  loadEnv();
  ensureDirs();
  return { mock, llm: makeLlm(mock) };
}

function isMock(): boolean {
  return Boolean(program.opts().mock);
}

const STATE_FOR_STAGE: Record<string, VideoState> = {
  script: "SCRIPTED",
  factcheck: "FACTCHECKED",
  director: "DIRECTED",
  assets: "ASSETS_READY",
  render: "RENDERED",
  qc: "AWAITING_REVIEW",
};

program
  .command("status")
  .description("Show video states, open briefs and spend")
  .action(() => {
    const status = engineStatus();
    const budget = budgetStatus();
    console.log(`\nLogicWeird Engine — ${loadEngineConfig().channel.name}`);
    console.log(`Videos by state: ${status.states.map((row) => `${row.state}=${row.n}`).join("  ") || "none"}`);
    console.log(`Open briefs: ${status.openBriefs}`);
    console.log(`Spend: $${status.spendUsd.toFixed(3)} of $${budget.creditsUsd} (${budget.mode}) — ${budget.note}`);
    const recent = all<{ code: string; state: string; series_id: string; title: string | null; updated_at: string }>(
      "SELECT code, state, series_id, title, updated_at FROM videos ORDER BY id DESC LIMIT 8",
    );
    if (recent.length) {
      console.log("\nRecent videos:");
      for (const row of recent) console.log(`  ${row.code}  ${row.state.padEnd(15)} ${row.series_id.padEnd(18)} ${row.title ?? ""}`);
    }
    console.log();
  });

program
  .command("cost")
  .description("Cost per stage, per video and per day")
  .action(() => {
    const spend = spendSummary();
    const budget = budgetStatus();
    console.log(`\nTotal: $${spend.total.toFixed(4)} over ${spend.calls} calls (${spend.mockCalls} mock)`);
    console.log(`Today: $${spend.today.toFixed(4)} of cap $${budget.dailyCapUsd}`);
    console.log(`Remaining: $${budget.remainingUsd.toFixed(2)} — ${budget.note}`);
    if (budget.projectedDaysLeft) console.log(`Projected days left at current rate: ${budget.projectedDaysLeft}`);
    console.log("\nBy stage:");
    for (const row of spend.byStage) console.log(`  ${row.stage.padEnd(16)} $${row.usd.toFixed(4)}  (${row.calls} calls)`);
    const videos = all<{ total: number | null; n: number }>("SELECT SUM(usd) AS total, COUNT(DISTINCT video_id) AS n FROM cost_ledger WHERE video_id IS NOT NULL")[0];
    if (videos?.n) console.log(`\nAverage per video: $${(Number(videos.total ?? 0) / Number(videos.n)).toFixed(4)}`);
    console.log();
  });

program
  .command("doctor")
  .description("Check environment, keys and tools")
  .action(async () => {
    loadEnv();
    const cfg = loadEngineConfig();
    const mock = Boolean(program.opts().mock);

    const ffmpegPath = path.join(ROOT, "node_modules", "ffmpeg-static", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    const ffprobePath = path.join(ROOT, "node_modules", "ffprobe-static", "bin", process.platform === "win32" ? "win32" : process.platform, process.arch === "ia32" ? "ia32" : "x64", process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
    const ffmpegOk = existsSync(ffmpegPath) && spawnSync(ffmpegPath, ["-version"], { stdio: "ignore" }).status === 0;
    const ffprobeOk = existsSync(ffprobePath) && spawnSync(ffprobePath, ["-version"], { stdio: "ignore" }).status === 0;
    const ytDlpProbe = spawnSync(process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp", ["--version"], { stdio: "ignore" });
    const ytDlpOk = ytDlpProbe.status === 0;

    const checks: [string, boolean, string][] = [
      ["Node >= 22", Number(process.versions.node.split(".")[0]) >= 22, process.version],
      ["ffmpeg", ffmpegOk, ffmpegOk ? "available" : "missing"],
      ["ffprobe", ffprobeOk, ffprobeOk ? "available" : "missing"],
      ["yt-dlp", ytDlpOk, ytDlpOk ? "installed" : "missing (optional, needed for transcripts)"],
      ["Remotion installed", existsSync(path.join(ROOT, "node_modules", "remotion")), "node_modules/remotion"],
      ["FIREWORKS_API_KEY", Boolean(process.env.FIREWORKS_API_KEY), process.env.FIREWORKS_API_KEY ? "set" : "missing"],
      ["PIXABAY_API_KEY", Boolean(process.env.PIXABAY_API_KEY), process.env.PIXABAY_API_KEY ? "set (stock disabled by default)" : "missing (stock disabled)"],
      ["SEARCH_API_KEY", Boolean(process.env.SEARCH_API_KEY), process.env.SEARCH_API_KEY ? "set (or Wikipedia fallback)" : "missing (Wikipedia fallback)"],
      ["YT_CLIENT_ID", Boolean(process.env.YT_CLIENT_ID), process.env.YT_CLIENT_ID ? "set" : "missing"],
      ["YT_CLIENT_SECRET", Boolean(process.env.YT_CLIENT_SECRET), process.env.YT_CLIENT_SECRET ? "set" : "missing"],
      ["YT_API_KEY", Boolean(process.env.YT_API_KEY), process.env.YT_API_KEY ? "set" : "missing (research needs it)"],
      ["NOTIFY_WEBHOOK_URL", Boolean(process.env.NOTIFY_WEBHOOK_URL), process.env.NOTIFY_WEBHOOK_URL ? "set" : "optional"],
      ["YouTube OAuth", hasToken(), hasToken() ? "token present" : "missing (Studio queue mode)"],
      ["Channel handle", cfg.channel.handle !== "REPLACE_ME", cfg.channel.handle],
      ["Niche/series", loadNiche().series.length >= 1, `${loadNiche().series.length} series`],
    ];
    console.log("");
    for (const [name, ok, detail] of checks) console.log(`${ok ? "ok  " : "MISS"}  ${name.padEnd(22)} ${detail}`);

    if (mock) {
      console.log("\nLive calls skipped (--mock).");
      console.log();
      return;
    }

    // Tiny live call to Fireworks.
    try {
      const fwKey = process.env.FIREWORKS_API_KEY;
      if (!fwKey) throw new Error("FIREWORKS_API_KEY not set");
      const res = await fetch("https://api.fireworks.ai/inference/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${fwKey}` },
        body: JSON.stringify({
          model: cfg.models.fast,
          messages: [{ role: "user", content: 'Reply with JSON: {"ok":true}' }],
          max_tokens: 16,
          response_format: { type: "json_object" },
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      const content = json.choices?.[0]?.message?.content ?? "";
      const inTok = json.usage?.prompt_tokens ?? 0;
      const outTok = json.usage?.completion_tokens ?? 0;
      const usd = (inTok / 1_000_000) * cfg.prices.fast_in_per_mtok + (outTok / 1_000_000) * cfg.prices.fast_out_per_mtok;
      const { recordCost } = await import("./ledger.ts");
      recordCost({ stage: "doctor", provider: "fireworks", model: cfg.models.fast, unitsIn: inTok, unitsOut: outTok, usd, mock: false });
      console.log(`ok   Fireworks live call  ${content.slice(0, 60)}`);
    } catch (error) {
      console.log(`MISS  Fireworks live call  ${error instanceof Error ? error.message : String(error)}`);
    }

    // Tiny live call to Tavily.
    try {
      const searchKey = process.env.SEARCH_API_KEY;
      if (!searchKey) throw new Error("SEARCH_API_KEY not set");
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ api_key: searchKey, query: "test", max_results: 1, search_depth: "basic" }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { results?: unknown[] };
      const { recordCost } = await import("./ledger.ts");
      recordCost({ stage: "doctor", provider: "tavily", model: "basic", unitsOut: 1, usd: 0, mock: false });
      console.log(`ok   Tavily live call      ${json.results?.length ?? 0} result(s)`);
    } catch (error) {
      console.log(`MISS  Tavily live call      ${error instanceof Error ? error.message : String(error)}`);
    }

    console.log();
  });

program
  .command("plan")
  .description("Run the weekly planner and create 35 briefs")
  .action(async () => {
    const mock = isMock();
    const ctx = ctxFor(mock);
    const result = await planWeek(ctx.llm, mock);
    console.log(`Planned week ${result.week}: ${result.outliers} outliers, ${result.hooks} hooks, ${result.briefs} briefs.`);
  });

async function produceOne(videoId: number, ctx: Context, stopState?: VideoState): Promise<VideoState> {
  if (stopState) {
    for (let i = 0; i < 8; i++) {
      const state = await advance(videoId, ctx);
      if (state === stopState || state === "FAILED" || state === "REJECTED") return state;
    }
    return videoById(videoId).state;
  }
  return produceToReview(videoId, ctx);
}

program
  .command("produce")
  .description("Produce videos from open briefs")
  .option("-n, --n <count>", "how many videos", "2")
  .option("--stage <stage>", "stop after a stage (script|factcheck|director|assets|render|qc)")
  .action(async (options: { n: string; stage?: string }) => {
    const mock = isMock();
    const ctx = ctxFor(mock);
    recoverRunningJobs();
    const cfg = loadEngineConfig();
    let count = videoLimitForToday(Math.max(1, Number(options.n)));
    const stopState = options.stage ? STATE_FOR_STAGE[options.stage] : undefined;
    if (options.stage && !stopState) throw new Error(`Unknown stage ${options.stage}`);

    let briefs = openBriefs(count);
    if (briefs.length < count) {
      console.log("Not enough open briefs; running the planner first.");
      await planWeek(ctx.llm, mock);
      briefs = openBriefs(count);
    }

    const results: { code: string; state: VideoState }[] = [];
    for (const brief of briefs.slice(0, count)) {
      const videoId = createVideoFromBrief(brief.id, ctx);
      const code = videoById(videoId).code;
      console.log(`Producing ${code} (${brief.series_id})…`);
      const state = await produceOne(videoId, ctx, stopState);
      const row = videoById(videoId);
      console.log(`  ${code}: ${state}${row.error ? ` — ${row.error}` : ""}`);
      results.push({ code, state });
      count--;
      if (count <= 0) break;
    }
    void cfg;
    console.log(`\nDone: ${results.filter((result) => result.state !== "FAILED").length}/${results.length} produced.`);
  });

program
  .command("step <stage> <code>")
  .description("Run one stage for a video")
  .action(async (stage: string, code: string) => {
    const ctx = ctxFor(isMock());
    const state = STATE_FOR_STAGE[stage];
    if (!state) throw new Error(`Unknown stage ${stage}`);
    const video = videoByCode(code);
    if (stage === "script") run("UPDATE videos SET state = 'PLANNED' WHERE id = ?", video.id);
    if (stage === "factcheck") run("UPDATE videos SET state = 'SCRIPTED' WHERE id = ?", video.id);
    if (stage === "director") run("UPDATE videos SET state = 'FACTCHECKED' WHERE id = ?", video.id);
    if (stage === "assets") run("UPDATE videos SET state = 'DIRECTED' WHERE id = ?", video.id);
    if (stage === "render") run("UPDATE videos SET state = 'ASSETS_READY' WHERE id = ?", video.id);
    if (stage === "qc") run("UPDATE videos SET state = 'RENDERED' WHERE id = ?", video.id);
    const next = await advance(video.id, ctx);
    console.log(`${code}: ${next}`);
  });

program
  .command("review")
  .description("Open the local batch review UI")
  .option("-p, --port <port>", "port", "4177")
  .action((options: { port: string }) => {
    ensureDirs();
    startReviewServer(Number(options.port));
  });

program
  .command("publish")
  .description("Fill slots and write Studio queue packs (or upload in API mode)")
  .action(async () => {
    const cfg = loadEngineConfig();
    const scheduled = scheduleApproved(cfg.throughput.videos_per_day);
    console.log(`Scheduled ${scheduled.length} video(s).`);
    for (const slot of scheduled) console.log(`  ${slot.code} -> ${slot.date} ${slot.time} (${slot.publishAt})`);

    if (cfg.publish.mode === "studio_queue") {
      const packs = writeStudioQueue();
      for (const pack of packs) console.log(`Queue pack: ${pack.folder} (${pack.videos} videos, ${pack.csv})`);
      return;
    }

    for (const slot of scheduled) {
      const video = videoByCode(slot.code);
      if (!video.video_path) continue;
      const id = await uploadVideo({
        file: video.video_path,
        title: video.title ?? slot.code,
        description: video.description ?? "",
        tags: video.tags ? (JSON.parse(video.tags) as string[]) : [],
        publishAt: slot.publishAt,
      });
      run("UPDATE videos SET youtube_id = ?, state = 'PUBLISHED' WHERE id = ?", id, video.id);
      if (video.cover_path) await setThumbnail(id, video.cover_path);
      if (video.pinned_comment) await postComment(id, video.pinned_comment);
      console.log(`Uploaded ${slot.code} -> ${id}`);
    }
  });

program
  .command("learn")
  .description("Capture snapshots, score videos, decide experiments, refresh lessons")
  .option("--report", "print the learning report")
  .option("--import <file>", "import a Studio CSV instead")
  .action(async (options: { report?: boolean; import?: string }) => {
    const mock = isMock();
    if (options.import) {
      const result = importStudioCsv(options.import);
      console.log(`Imported ${result.matched} rows (${result.skipped} unmatched).`);
      return;
    }
    const captured = await captureDueSnapshots(mock);
    const scored = scoreVideos();
    const decisions = evaluateExperiments();
    const lessons = await refreshLessons(ctxFor(mock).llm, mock);
    console.log(`Snapshots: ${captured}, scored: ${scored.scored}, lessons: ${lessons}`);
    for (const decision of decisions) console.log(`Experiment: ${decision}`);
    if (options.report) {
      const report = learningReport();
      console.log(`\nScored videos: ${report.total}`);
      for (const stat of report.stats.filter((item) => item.n >= 3)) {
        console.log(`  ${stat.axis}=${stat.value}: mean ${stat.mean.toFixed(3)} (n=${stat.n})`);
      }
      for (const lesson of report.lessons) console.log(`  lesson: ${lesson.text} (${lesson.confidence})`);
    }
  });

program
  .command("experiment <variable> <armA> <armB>")
  .description("Start a one-variable experiment")
  .action((variable: string, armA: string, armB: string) => {
    const id = createExperiment({ name: `${variable}: ${armA} vs ${armB}`, variable, arm_a: armA, arm_b: armB, min_samples: 6 });
    console.log(`Experiment ${id} running.`);
  });

program
  .command("find <query>")
  .description("Find a video by code, YouTube id or title fragment")
  .action((query: string) => {
    const row = get<Record<string, unknown>>(
      "SELECT * FROM videos WHERE code = ? OR youtube_id = ? OR title LIKE ? ORDER BY id DESC LIMIT 1",
      query,
      query,
      `%${query}%`,
    );
    if (!row) {
      console.log("No match.");
      return;
    }
    for (const [key, value] of Object.entries(row)) console.log(`${key}: ${String(value ?? "")}`);
    const score = get<{ score: number | null }>("SELECT score FROM videos WHERE id = ?", row.id);
    if (score?.score) console.log(`score: ${score.score}`);
  });

program
  .command("daemon")
  .description("Run the production, publishing and learning loops")
  .action(async () => {
    const mock = isMock();
    const ctx = ctxFor(mock);
    console.log(`Daemon started${mock ? " (mock)" : ""}. Ctrl+C to stop.`);
    recoverRunningJobs();

    const tick = async () => {
      try {
        const waiting = Number(get<{ n: number }>("SELECT COUNT(*) AS n FROM videos WHERE state = 'AWAITING_REVIEW'")?.n ?? 0);
        const cfg = loadEngineConfig();
        if (waiting < cfg.throughput.videos_per_day * 2) {
          const briefs = openBriefs(videoLimitForToday(cfg.throughput.videos_per_day));
          for (const brief of briefs) {
            const videoId = createVideoFromBrief(brief.id, ctx);
            await produceToReview(videoId, ctx);
          }
        }
        await captureDueSnapshots(mock);
        scoreVideos();
        evaluateExperiments();
      } catch (error) {
        log.error({ err: error instanceof Error ? error.message : String(error) }, "daemon tick failed");
      }
    };

    await tick();
    setInterval(tick, 15 * 60_000);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
