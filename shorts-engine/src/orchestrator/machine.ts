import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { all, get, nextVideoCode, nowIso, run } from "../core/db.ts";
import { RENDER_DIR, loadEngineConfig, loadNiche, loadSkin, seriesById } from "../core/config.ts";
import { log, logError, stageStart } from "../core/logger.ts";
import { makeLlm, type LlmClient } from "../core/llm.ts";
import type { Brief, Shot } from "../core/schemas.ts";
import { checkAngle } from "../writer/angles.ts";
import { pickHook, writeHookVariants } from "../writer/hooks.ts";
import { mockScript, totalWords, writeScript } from "../writer/script.ts";
import { applyRewrites, judgeScript } from "../writer/judge.ts";
import { budgetFor, structureFor } from "../writer/structures.ts";
import { runFactcheck } from "../factcheck/verdict.ts";
import { buildShotList } from "../director/shotlist.ts";
import { generateImage } from "../assets/images.ts";
import { findStockClip } from "../assets/stock.ts";
import { synthLine, lineSamples } from "../assets/tts.ts";
import { displayText, gapSeconds, wordTimings } from "../assets/align.ts";
import { resolveMusic, loadMusicLibrary } from "../assets/music.ts";
import { cueAudio } from "../assets/sfx.ts";
import { buildMix, writeWavStereo } from "../audio/mix.ts";
import { extractCover, masterToFile, measureLoudness } from "../audio/master.ts";
import { buildManifest, type LineTiming } from "../render/manifest.ts";
import { contactSheet, muxAudio, renderShort } from "../render/render.ts";
import { runQc } from "../qc/checks.ts";
import { generateMetadata } from "../publish/metadata.ts";
import { lintMetadata, lintScript } from "../qc/policy.ts";
import { scriptTooSimilar } from "./variation.ts";
import type { Axes } from "./variation.ts";
import { pickStructure, pickLengthBucket, ruleViolations } from "./variation.ts";

export type VideoState =
  | "PLANNED"
  | "SCRIPTED"
  | "FACTCHECKED"
  | "DIRECTED"
  | "ASSETS_READY"
  | "RENDERED"
  | "QC_PASSED"
  | "AWAITING_REVIEW"
  | "APPROVED"
  | "SCHEDULED"
  | "PUBLISHED"
  | "MEASURED"
  | "NEEDS_EDIT"
  | "REJECTED"
  | "FAILED";

export type VideoRow = {
  id: number;
  brief_id: number | null;
  code: string;
  state: VideoState;
  series_id: string;
  structure_id: string;
  hook_type: string;
  voice: string;
  skin: string;
  music_track_id: string;
  length_s: number | null;
  axes_json: string | null;
  title: string | null;
  description: string | null;
  tags: string | null;
  pinned_comment: string | null;
  video_path: string | null;
  cover_path: string | null;
  youtube_id: string | null;
  publish_at: string | null;
  attempts: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  hook_text: string | null;
  originality_note: string | null;
  word_count: number | null;
  judge_json: string | null;
  audio_path: string | null;
  contact_path: string | null;
};

export type Context = { mock: boolean; llm: LlmClient };

export function videoByCode(code: string): VideoRow {
  const row = get<VideoRow>("SELECT * FROM videos WHERE code = ?", code);
  if (!row) throw new Error(`Unknown video code ${code}`);
  return row;
}

export function videoById(id: number): VideoRow {
  const row = get<VideoRow>("SELECT * FROM videos WHERE id = ?", id);
  if (!row) throw new Error(`Unknown video id ${id}`);
  return row;
}

function setState(videoId: number, state: VideoState, error: string | null = null) {
  run("UPDATE videos SET state = ?, error = ?, updated_at = ? WHERE id = ?", state, error, nowIso(), videoId);
}

function workDir(code: string): string {
  const dir = path.join(RENDER_DIR, code);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function createVideoFromBrief(briefId: number, ctx: Context): number {
  const brief = get<{ id: number; series_id: string; hook_type: string; structure_id: string | null; topic: string }>(
    "SELECT * FROM briefs WHERE id = ?",
    briefId,
  );
  if (!brief) throw new Error(`Unknown brief ${briefId}`);
  const series = seriesById(brief.series_id);
  const structure = pickStructure(brief.series_id, brief.structure_id ?? undefined);
  const code = nextVideoCode();
  const axes: Axes = {
    series: brief.series_id,
    structure,
    hook_type: brief.hook_type,
    voice: series.voice_pool[Math.floor(Math.random() * series.voice_pool.length)]!,
    skin_variant: Math.random() < 0.5 ? "a" : "b",
    length_bucket: pickLengthBucket(),
    music_track_id: pickTrackId(series.music_moods, code),
  };
  run(
    `INSERT INTO videos (brief_id, code, state, series_id, structure_id, hook_type, voice, skin, music_track_id,
       length_bucket, axes_json, created_at, updated_at)
     VALUES (?, ?, 'PLANNED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    briefId,
    code,
    axes.series,
    axes.structure,
    axes.hook_type,
    axes.voice,
    series.skin,
    axes.music_track_id,
    axes.length_bucket,
    JSON.stringify(axes),
    nowIso(),
    nowIso(),
  );
  const id = Number(get<{ id: number }>("SELECT id FROM videos WHERE code = ?", code)!.id);
  run("UPDATE briefs SET status = 'produced' WHERE id = ?", briefId);
  return id;
}

function pickTrackId(moods: string[], videoCode: string): string {
  const library = loadMusicLibrary().filter((track) => moods.includes(track.mood));
  if (library.length) return library[Math.floor(Math.random() * library.length)]!.id;
  return `synth:${moods[0] ?? "curious"}:${videoCode}`;
}

function briefFor(video: VideoRow): Brief {
  const row = get<{ topic: string; angle: string; claim: string; twist: string; emotion: string; hook_type: string; source_seeds: string; why_original: string; series_id: string }>(
    "SELECT * FROM briefs WHERE id = ?",
    video.brief_id,
  );
  if (!row) throw new Error(`Brief missing for ${video.code}`);
  return {
    series_id: row.series_id,
    topic: row.topic,
    angle: row.angle,
    claim: row.claim,
    twist: row.twist,
    emotion: row.emotion,
    hook_type: row.hook_type as Brief["hook_type"],
    source_seeds: JSON.parse(row.source_seeds) as string[],
    why_original: row.why_original,
  };
}

function activeLessons(): string[] {
  return all<{ text: string }>("SELECT text FROM lessons WHERE active = 1 ORDER BY confidence DESC LIMIT 12").map((row) => row.text);
}

function latestScript(videoId: number): { lines: string[]; beats: string[]; originality_note: string } {
  const row = get<{ lines_json: string; beats_json: string; originality_note: string }>(
    "SELECT * FROM script_versions WHERE video_id = ? ORDER BY version DESC LIMIT 1",
    videoId,
  );
  if (!row) throw new Error("No script version saved");
  return { lines: JSON.parse(row.lines_json) as string[], beats: JSON.parse(row.beats_json) as string[], originality_note: row.originality_note };
}

function saveScript(videoId: number, lines: string[], beats: string[], originality: string, stage: string, judge?: unknown) {
  const version = (get<{ v: number | null }>("SELECT MAX(version) AS v FROM script_versions WHERE video_id = ?", videoId)?.v ?? 0) + 1;
  run(
    `INSERT INTO script_versions (video_id, version, stage, lines_json, beats_json, originality_note, word_count, judge_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    videoId,
    version,
    stage,
    JSON.stringify(lines),
    JSON.stringify(beats),
    originality,
    totalWords(lines),
    judge ? JSON.stringify(judge) : null,
    nowIso(),
  );
  run("UPDATE videos SET word_count = ?, originality_note = ?, updated_at = ? WHERE id = ?", totalWords(lines), originality, nowIso(), videoId);
}

async function stageScript(video: VideoRow, ctx: Context): Promise<void> {
  const brief = briefFor(video);
  const axes = JSON.parse(video.axes_json ?? "{}") as Axes;
  const angle = await checkAngle(ctx.llm, brief);
  if (!angle.keep && angle.sharper_angle) brief.angle = angle.sharper_angle;

  const hooks = await writeHookVariants(ctx.llm, brief, activeLessons());
  let hook = await pickHook(ctx.llm, hooks, brief);
  const hookProblems = ruleViolations(axes, hook.text);
  if (hookProblems.some((problem) => problem.includes("hook opens"))) {
    hook = hooks.find((candidate) => !ruleViolations(axes, candidate.text).some((p) => p.includes("hook opens"))) ?? hook;
  }

  let script: { lines: string[]; beats: string[]; title_question: string; originality_note: string; sources_hint: string[] } | null = null;
  let judgeResult = null;
  const bucket = axes.length_bucket ?? "mid";
  const maxWords = budgetFor(bucket).maxWords;

  for (let attempt = 0; attempt < 2; attempt++) {
    script = await writeScript(ctx.llm, { brief, hook: hook.text, structureId: axes.structure, bucket, lessons: activeLessons(), variant: attempt });
    if (scriptTooSimilar(script.lines.join(" ")).similar && attempt === 0) {
      log.warn({ code: video.code }, "script too similar to recent work, regenerating");
      continue;
    }
    const issues = lintScript(script.lines, hook.text, loadEngineConfig().channel.name);
    if (issues.length) {
      throw new Error(`policy lint: ${issues.map((issue) => issue.message).join("; ")}`);
    }

    judgeResult = await judgeScript(ctx.llm, { lines: script.lines, beats: script.beats, structureId: axes.structure, bucket });
    let rounds = 0;
    while (!judgeResult.pass && rounds < 2) {
      script.lines = applyRewrites(script.lines, judgeResult.rewrites);
      judgeResult = await judgeScript(ctx.llm, { lines: script.lines, beats: script.beats, structureId: axes.structure, bucket });
      rounds++;
    }
    if (judgeResult.pass) break;
  }

  if (!script || !judgeResult?.pass) throw new Error(`judge rejected the script after rewrites (total ${judgeResult?.total ?? 0})`);
  if (totalWords(script.lines) > maxWords + 12) throw new Error(`script exceeds the ${bucket} word budget`);
  if (!script.originality_note || script.originality_note.trim().length < 25) {
    throw new Error("originality_note is missing or generic (DR-2)");
  }

  saveScript(video.id, script.lines, script.beats, script.originality_note, "writer", judgeResult);
  run("UPDATE videos SET hook_text = ?, judge_json = ?, structure_id = ?, updated_at = ? WHERE id = ?", hook.text, JSON.stringify(judgeResult), axes.structure, nowIso(), video.id);
  setState(video.id, "SCRIPTED");
}

async function stageFactcheck(video: VideoRow, ctx: Context): Promise<void> {
  const scriptRow = latestScript(video.id);
  let result = await runFactcheck(ctx.llm, video.id, scriptRow.lines, ctx.mock);

  if (!result.ok && result.majorLines.length) {
    const lines = [...scriptRow.lines];
    let changed = false;
    for (const verdict of result.verdicts) {
      if (verdict.verdict === "supported") continue;
      const index = verdict.lineIndex;
      if (index < 0 || index >= lines.length) continue;
      if (verdict.verdict === "overstated" && verdict.corrected) {
        lines[index] = verdict.corrected;
        changed = true;
      }
    }
    if (changed) {
      saveScript(video.id, lines, scriptRow.beats, scriptRow.originality_note, "factcheck");
      result = await runFactcheck(ctx.llm, video.id, lines, ctx.mock);
    }

    if (!result.ok) {
      const removable = new Set(result.majorLines);
      if (lines.length - removable.size >= 4) {
        const keptLines = lines.filter((_, index) => !removable.has(index));
        const keptBeats = scriptRow.beats.filter((_, index) => !removable.has(index));
        saveScript(video.id, keptLines, keptBeats, scriptRow.originality_note, "factcheck-cut");
        result = await runFactcheck(ctx.llm, video.id, keptLines, ctx.mock);
      }
    }
  }

  if (!result.ok) {
    // Never mark a video fact-checked on a failed check.
    run("UPDATE videos SET attempts = attempts + 1, error = ?, updated_at = ? WHERE id = ?", "factcheck unresolved", nowIso(), video.id);
    throw new Error("factcheck unresolved: video stays at SCRIPTED for a retry");
  }
  setState(video.id, "FACTCHECKED");
}

async function stageDirect(video: VideoRow, ctx: Context): Promise<void> {
  const script = latestScript(video.id);
  const skin = loadSkin(video.skin);
  const series = seriesById(video.series_id);
  const seconds = totalWords(script.lines) / loadEngineConfig().video.words_per_second;
  const { shots, fixes } = await buildShotList(ctx.llm, {
    lines: script.lines,
    beats: script.beats,
    seconds,
    skin,
    seriesName: series.name,
  });

  run("DELETE FROM shots WHERE video_id = ?", video.id);
  for (const shot of shots) {
    run(
      `INSERT INTO shots (video_id, idx, line_index, start_s, end_s, kind, prompt, stock_query, motion, overlay_text,
         sfx_cue, transition, emphasis_json, hero_image)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      video.id,
      shot.idx,
      shot.lineIndex,
      shot.startWord,
      shot.endWord,
      shot.kind,
      shot.prompt ?? null,
      shot.stockQuery ?? null,
      shot.motion,
      shot.overlayText ?? null,
      shot.sfxCue,
      shot.transitionIn,
      JSON.stringify(shot.emphasisWords),
      shot.heroImage ? 1 : 0,
    );
  }
  log.info({ code: video.code, shots: shots.length, fixes }, "director shot list ready");
  setState(video.id, "DIRECTED");
}

function shotsFor(videoId: number): Shot[] {
  return all<{
    idx: number;
    line_index: number;
    kind: Shot["kind"];
    prompt: string | null;
    stock_query: string | null;
    motion: Shot["motion"];
    overlay_text: string | null;
    sfx_cue: Shot["sfxCue"];
    transition: Shot["transitionIn"];
    emphasis_json: string | null;
    hero_image: number;
    start_s: number;
    end_s: number;
  }>("SELECT * FROM shots WHERE video_id = ? ORDER BY idx", videoId).map((row) => ({
    idx: row.idx,
    lineIndex: row.line_index,
    startWord: row.start_s,
    endWord: row.end_s,
    kind: row.kind,
    prompt: row.prompt ?? undefined,
    stockQuery: row.stock_query ?? undefined,
    motion: row.motion,
    overlayText: row.overlay_text ?? undefined,
    emphasisWords: row.emphasis_json ? (JSON.parse(row.emphasis_json) as string[]) : [],
    sfxCue: row.sfx_cue,
    transitionIn: row.transition,
    heroImage: row.hero_image === 1,
  }));
}

async function stageAssets(video: VideoRow, ctx: Context): Promise<void> {
  const script = latestScript(video.id);
  const shots = shotsFor(video.id);
  const dir = workDir(video.code);
  const assets = new Map<number, string>();

  for (const shot of shots) {
    if (shot.kind === "ai_image") {
      const seed = Number(video.code.replace(/\D/g, "")) * 100 + shot.idx;
      const image = await generateImage({
        prompt: shot.prompt ?? "a single clear subject",
        hero: shot.heroImage,
        seed,
        videoCode: video.code,
        mock: ctx.mock,
        index: shot.idx,
      });
      assets.set(shot.idx, image.file);
      run("UPDATE shots SET asset_path = ? WHERE video_id = ? AND idx = ?", image.file, video.id, shot.idx);
    } else if (shot.kind === "stock") {
      const clip = await findStockClip(shot.stockQuery ?? "science laboratory", 8, ctx.mock);
      if (clip) {
        assets.set(shot.idx, clip.file);
        run("UPDATE shots SET asset_path = ? WHERE video_id = ? AND idx = ?", clip.file, video.id, shot.idx);
        run(
          `INSERT OR IGNORE INTO assets (kind, hash, path, source, license_json, phash, meta_json, created_at)
           VALUES ('stock', ?, ?, ?, ?, NULL, ?, ?)`,
          `stock-${clip.id}`,
          clip.file,
          clip.source,
          JSON.stringify({ license: clip.license, source_url: clip.sourceUrl, attribution: clip.attribution }),
          JSON.stringify({ query: shot.stockQuery }),
          nowIso(),
        );
      } else {
        const image = await generateImage({
          prompt: `${shot.stockQuery ?? "science"} ${loadSkin(video.skin).image_style_prefix}`,
          hero: false,
          seed: 911 + shot.idx,
          videoCode: video.code,
          mock: ctx.mock,
          index: shot.idx,
        });
        assets.set(shot.idx, image.file);
        run("UPDATE shots SET kind = 'ai_image', asset_path = ? WHERE video_id = ? AND idx = ?", image.file, video.id, shot.idx);
      }
    }
  }

  const clips = [];
  let cursor = 0;
  const timings: LineTiming[] = [];
  for (let index = 0; index < script.lines.length; index++) {
    const line = script.lines[index]!;
    const beat = script.beats[index] ?? "beat";
    const audio = await synthLine(line, video.voice, ctx.mock);
    const lead = index === 0 ? 0.14 : 0.05;
    const tail = gapSeconds(beat, script.beats[index + 1]);
    const lineSeconds = lead + audio.seconds + tail;
    const words = wordTimings(line, cursor + lead, audio.seconds).map((word) => ({
      word: word.display,
      start: word.start,
      end: word.end,
      emphasis: /[\d]/.test(word.word),
    }));
    timings.push({ index, start: cursor, end: cursor + lineSeconds, seconds: lineSeconds, words });
    const samples = lineSamples(audio.file);
    clips.push({ samples: samples.samples, rate: samples.rate, at: cursor + lead });
    cursor += lineSeconds;
  }

  let seconds = cursor;
  const bucket = (JSON.parse(video.axes_json ?? "{}") as Axes).length_bucket ?? "mid";
  const budget = budgetFor(bucket);
  while (seconds > budget.maxSeconds + 3 && timings.length > 4) {
    const dropped = timings.pop()!;
    clips.pop();
    script.lines.pop();
    script.beats.pop();
    seconds = dropped.start;
  }
  if (seconds > budget.maxSeconds + 3) throw new Error(`voice runs over the ${bucket} bucket by more than 3s`);

  const mood = seriesById(video.series_id).music_moods[0] ?? "curious";
  const usedTracks = all<{ music_track_id: string }>("SELECT music_track_id FROM videos ORDER BY id DESC LIMIT 15").map((row) => row.music_track_id);
  const music = resolveMusic([mood, ...seriesById(video.series_id).music_moods], seconds + 0.4, usedTracks, path.join(dir, "music.wav"), video.music_track_id);
  if (music.trackId !== video.music_track_id) {
    run("UPDATE videos SET music_track_id = ? WHERE id = ?", music.trackId, video.id);
  }

  const sfx = [] as { samples: Float32Array; at: number; gain: number; pan: number }[];
  for (const shot of shotsFor(video.id)) {
    if (shot.sfxCue === "none") continue;
    const timing = timings.find((line) => line.index === shot.lineIndex);
    if (!timing) continue;
    const gain = shot.sfxCue === "riser" ? 0.22 : shot.sfxCue === "hit" ? 0.34 : 0.28;
    sfx.push({ samples: cueAudio(shot.sfxCue), at: timing.start, gain, pan: shot.idx % 2 ? 0.2 : -0.2 });
  }

  const mixed = buildMix({
    seconds,
    voice: clips,
    music: music.audio,
    sfx,
    musicGain: 0.16,
    duck: 0.7,
  });
  const mixFile = path.join(dir, "mix.wav");
  writeWavStereo(mixFile, mixed.left, mixed.right, 44100);

  run("UPDATE videos SET audio_path = ?, length_s = ?, updated_at = ? WHERE id = ?", mixFile, seconds, nowIso(), video.id);
  writeFileSync(path.join(dir, "timings.json"), JSON.stringify({ timings, assets: [...assets.entries()], attribution: music.attribution }, null, 2));
  setState(video.id, "ASSETS_READY");
}

async function stageRender(video: VideoRow, ctx: Context): Promise<void> {
  const dir = workDir(video.code);
  const payload = JSON.parse(readFileSync(path.join(dir, "timings.json"), "utf8")) as {
    timings: LineTiming[];
    assets: [number, string][];
    attribution: string;
  };
  const script = latestScript(video.id);
  const axes = JSON.parse(video.axes_json ?? "{}") as Axes;
  const skin = loadSkin(video.skin);
  const cfg = loadEngineConfig();

  const manifest = buildManifest({
    internalCode: video.code,
    skin,
    fps: cfg.video.fps,
    width: cfg.video.width,
    height: cfg.video.height,
    shots: shotsFor(video.id),
    timings: payload.timings,
    shotAssets: new Map(payload.assets),
    audioPath: video.audio_path ?? path.join(dir, "mix.wav"),
    hookText: video.hook_text ?? script.lines[0] ?? "",
    skinVariant: axes.skin_variant ?? "a",
  });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));

  const silent = path.join(dir, `${video.code}-silent.mp4`);
  const started = Date.now();
  await renderShort(manifest, silent);
  log.info({ code: video.code, ms: Date.now() - started }, "render: composition rendered");

  const mastered = masterToFile(video.audio_path ?? path.join(dir, "mix.wav"), path.join(dir, "master.wav"), dir);
  const finalFile = path.join(dir, `${video.code}.mp4`);
  muxAudio(silent, mastered, finalFile);

  const cover = extractCover(finalFile, Math.max(0.4, (payload.timings[0]?.seconds ?? 1) * 0.4), path.join(dir, `${video.code}-cover.jpg`), dir);
  const sheet = contactSheet(finalFile, payload.timings.reduce((sum, line) => sum + line.seconds, 0), path.join(dir, `${video.code}-contact.jpg`));

  run("UPDATE videos SET video_path = ?, cover_path = ?, contact_path = ?, updated_at = ? WHERE id = ?", finalFile, cover, sheet, nowIso(), video.id);
  setState(video.id, "RENDERED");
  void ctx;
}

async function stageQc(video: VideoRow, ctx: Context): Promise<void> {
  const script = latestScript(video.id);
  const axes = JSON.parse(video.axes_json ?? "{}") as Axes;
  const skin = loadSkin(video.skin);
  const dir = workDir(video.code);
  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as ReturnType<typeof buildManifest>;
  const seconds = manifest.durationInFrames / manifest.fps;

  const metadata = await generateMetadata(video, ctx, script);
  const claims = all<{ verdict: string }>("SELECT verdict FROM claims WHERE video_id = ?", video.id);
  const contractOk = claims.length > 0 && claims.every((claim) => claim.verdict === "supported");
  const violations = ruleViolations(axes, video.hook_text ?? script.lines[0] ?? "", video.code);

  const report = await runQc({
    file: video.video_path!,
    seconds,
    manifest,
    skin,
    lines: script.lines,
    hook: video.hook_text ?? script.lines[0] ?? "",
    bucket: axes.length_bucket ?? "mid",
    contractOk,
    variationOk: violations.length === 0,
    metadata: {
      title: metadata.title,
      description: metadata.description,
      tags: metadata.tags,
      pinned_comment: metadata.pinned_comment,
    },
    videoCode: video.code,
  });

  run("INSERT INTO qc_results (video_id, passed, report_json, created_at) VALUES (?, ?, ?, ?)", video.id, report.passed ? 1 : 0, JSON.stringify(report), nowIso());
  if (!report.passed) {
    const failing = report.checks.filter((check) => !check.passed);
    log.warn({ code: video.code, failing }, "QC failed");
    setState(video.id, "FAILED", `QC failed: ${failing.map((check) => check.name).join(", ")}`);
    return;
  }
  setState(video.id, "AWAITING_REVIEW");
}

const STAGE_BY_STATE: Partial<Record<VideoState, string>> = {
  PLANNED: "script",
  SCRIPTED: "factcheck",
  FACTCHECKED: "director",
  DIRECTED: "assets",
  ASSETS_READY: "render",
  RENDERED: "qc",
  NEEDS_EDIT: "script",
};

/** Runs exactly one stage for the video and persists the next state. */
export async function advance(videoId: number, ctx: Context): Promise<VideoState> {
  const video = videoById(videoId);
  const stage = STAGE_BY_STATE[video.state];
  if (!stage) return video.state;
  const done = stageStart(stage, { code: video.code });

  run("INSERT INTO jobs (video_id, stage, status, attempts, started_at) VALUES (?, ?, 'running', 1, ?)", videoId, stage, nowIso());
  try {
    if (stage === "script") await stageScript(video, ctx);
    else if (stage === "factcheck") await stageFactcheck(video, ctx);
    else if (stage === "director") await stageDirect(video, ctx);
    else if (stage === "assets") await stageAssets(video, ctx);
    else if (stage === "render") await stageRender(video, ctx);
    else if (stage === "qc") await stageQc(video, ctx);
    run("UPDATE jobs SET status = 'done', finished_at = ? WHERE video_id = ? AND stage = ? AND status = 'running'", nowIso(), videoId, stage);
    done({ state: videoById(videoId).state });
  } catch (error) {
    const message = logError(stage, error);
    run("UPDATE jobs SET status = 'failed', last_error = ?, finished_at = ? WHERE video_id = ? AND stage = ? AND status = 'running'", message, nowIso(), videoId, stage);
    const attempts = videoById(videoId).attempts + 1;
    run("UPDATE videos SET attempts = ?, error = ?, updated_at = ? WHERE id = ?", attempts, message, nowIso(), videoId);
    if (attempts >= 3) setState(videoId, "FAILED", message);
    else setState(videoId, video.state, message);
    done({ state: videoById(videoId).state, error: message });
  }
  return videoById(videoId).state;
}

/** Drives a video through production until it waits for review or fails. */
export async function produceToReview(videoId: number, ctx: Context): Promise<VideoState> {
  for (let step = 0; step < 8; step++) {
    const state = await advance(videoId, ctx);
    if (state === "AWAITING_REVIEW" || state === "FAILED" || state === "REJECTED") return state;
  }
  return videoById(videoId).state;
}

export async function recoverRunningJobs(): Promise<void> {
  run("UPDATE jobs SET status = 'pending' WHERE status = 'running'");
}

export function pendingVideos(): VideoRow[] {
  return all<VideoRow>(
    "SELECT * FROM videos WHERE state IN ('PLANNED','SCRIPTED','FACTCHECKED','DIRECTED','ASSETS_READY','RENDERED') ORDER BY id",
  );
}

export function engineStatus() {
  const states = all<{ state: string; n: number }>("SELECT state, COUNT(*) AS n FROM videos GROUP BY state");
  const pending = get<{ n: number }>("SELECT COUNT(*) AS n FROM briefs WHERE status = 'open'")?.n ?? 0;
  const spend = all<{ usd: number | null }>("SELECT SUM(usd) AS usd FROM cost_ledger")[0]?.usd ?? 0;
  return { states, openBriefs: Number(pending), spendUsd: Number(spend) };
}

export function loadMockScriptForTest() {
  return mockScript;
}

export type { Shot };
export { seriesById, loadNiche };
