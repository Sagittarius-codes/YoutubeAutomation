import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config, videoDir } from "./config.ts";
import { beginVideo, callsUsed } from "./llm.ts";
import { nextCode, spendForVideo, upsertVideo } from "./db.ts";
import { chooseTopic } from "./topic.ts";
import { critiqueScript, writeHooks, writeScript } from "./script.ts";
import { autoEmphasize } from "./emphasis.ts";
import { verifyScript } from "./verify.ts";
import { planShots } from "./shots.ts";
import { generateImage, imageQuality } from "./images.ts";
import { speak, captionText, type WordTiming } from "./voice.ts";
import { descriptionWithHashtags, writeMetadata, type Seo } from "./seo.ts";
import { cueAudio, moodFor, synthBed, type Cue } from "./music.ts";
import { buildMix, extractCover, masterToFile, muxAudio, writeWavStereo, readWav } from "./audio.ts";
import { renderVideo } from "./render.ts";
import { assertNoMockAssets, printQc, runQc } from "./qc.ts";
import { makeThumbnail } from "./thumbnail.ts";
import { paletteFor, type Manifest, type ManifestCaption, type ManifestShot } from "./manifest.ts";
import type { Script, Shot, Topic } from "./schemas.ts";
import { log } from "./log.ts";

export type Stage = "topic" | "script" | "verify" | "shots" | "images" | "voice" | "music" | "mix" | "render" | "qc" | "seo";
const ORDER: Stage[] = ["topic", "script", "verify", "shots", "images", "voice", "music", "mix", "render", "qc", "seo"];

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

export type MakeOptions = { from?: Stage; code?: string; mock?: boolean; topic?: string };

/**
 * Produces one video, stage by stage. Every stage writes its result to
 * data/<code>/<stage>.json so a failure resumes instead of re-paying.
 */
export async function make(options: MakeOptions = {}): Promise<string> {
  const cfg = config();
  const code = options.code ?? nextCode();
  const dir = videoDir(code);
  const startIndex = options.from ? ORDER.indexOf(options.from) : 0;
  if (startIndex < 0) throw new Error(`unknown stage "${options.from}"`);

  beginVideo(code);
  upsertVideo(code, "in_progress");
  log.step(`video ${code} — starting at stage "${ORDER[startIndex]}"`);

  // ---- topic
  let topic = readJson<Topic>(path.join(dir, "topic.json"));
  if (startIndex <= 0 && !topic) {
    topic = await chooseTopic(options.topic);
    writeJson(path.join(dir, "topic.json"), topic);
    log.ok(`topic: ${topic.topic}`);
  }

  // ---- script
  let script = readJson<Script>(path.join(dir, "script.json"));
  if (!script) {
    if (!topic) throw new Error(`video ${code}: no topic on disk — run from the topic stage`);
    const hooks = await writeHooks(topic);
    log.info(`hooks: ${hooks.map((h) => `"${h}"`).join(" | ")}`);
    const drafted = await writeScript(topic, hooks[0]!);
    script = await critiqueScript(drafted);
    writeJson(path.join(dir, "script.json"), script);
    log.ok(`script: ${script.lines.length} lines, ${script.lines.reduce((n, l) => n + l.text.split(/\s+/).length, 0)} words`);
  }

  // ---- verify
  if (startIndex <= 2) {
    const verified = readJson<Script>(path.join(dir, "verified.json"));
    if (verified) {
      script = verified;
    } else {
      const result = await verifyScript(script, script.title);
      // Verification rewrites corrected lines, which discards any emphasis markup, so
      // stress is applied here - on the final wording that will actually be spoken.
      script = autoEmphasize(result.script);
      writeJson(path.join(dir, "verified.json"), script);
      writeJson(path.join(dir, "verdicts.json"), { claims: result.claims, verdicts: result.verdicts, blocking: result.blocking });
    }
  }

  // ---- shots
  let shots = readJson<Shot[]>(path.join(dir, "shots.json"));
  if (!shots) {
    shots = await planShots(script);
    writeJson(path.join(dir, "shots.json"), shots);
    log.ok(`shots: ${shots.length} (${shots.filter((s) => s.kind === "photo").length} photographic)`);
  }

  // ---- images
  const assets = new Map<number, string>();
  const providers: string[] = [];
  if (startIndex <= 4) {
    const photoShots = shots.filter((shot) => shot.kind === "photo");
    if (photoShots.length > cfg.budget.max_images_per_video) {
      throw new Error(`images: ${photoShots.length} photo shots exceeds the cap of ${cfg.budget.max_images_per_video}`);
    }
    const imageLog: { idx: number; prompt: string; provider: string; file: string }[] = [];
    for (const [i, shot] of photoShots.entries()) {
      const seed = 1000 + shot.idx * 37 + i;
      let result: Awaited<ReturnType<typeof generateImage>>;
      try {
        result = await generateImage(shot.image_prompt, seed, code);
      } catch (error) {
        // One image that never arrives must not sink the video.
        //
        // Pollinations' free tier is per-IP, so a busy shared connection can exhaust it
        // even with correct pacing. A text plate is a perfectly good shot; losing the
        // whole video (and the script, voice and render already paid for) is not.
        const reason = error instanceof Error ? error.message : String(error);
        log.warn(`images: shot ${shot.idx} failed (${reason.slice(0, 120)}); falling back to a quote shot`);
        shot.kind = "quote";
        shot.image_prompt = "";
        shot.overlay = shot.overlay || "…";
        continue;
      }
      const quality = await imageQuality(result.file);
      if (!quality.ok) {
        log.warn(`images: shot ${shot.idx} rejected (${quality.reason}); falling back to a quote shot`);
        shot.kind = "quote";
        shot.overlay = shot.overlay || "…";
        continue;
      }
      assets.set(shot.idx, result.file);
      providers.push(result.provider);
      imageLog.push({ idx: shot.idx, prompt: shot.image_prompt, provider: result.provider, file: result.file });
      log.info(`images: shot ${shot.idx} ${result.cached ? "(cached)" : ""} ${path.basename(result.file)}`);
    }
    writeJson(path.join(dir, "images.json"), imageLog);
    writeJson(path.join(dir, "shots.json"), shots);
  } else {
    const imageLog = readJson<{ idx: number; provider: string; file: string }[]>(path.join(dir, "images.json")) ?? [];
    for (const entry of imageLog) {
      assets.set(entry.idx, entry.file);
      providers.push(entry.provider);
    }
  }

  // ---- voice
  type VoiceLine = { index: number; file: string; start: number; seconds: number; words: WordTiming[] };
  let voiceLines = readJson<VoiceLine[]>(path.join(dir, "voice.json"));
  if (!voiceLines) {
    voiceLines = [];
    let cursor = 0.35;
    for (const [index, line] of script.lines.entries()) {
      const audio = await speak(line.text, { code });
      const words = audio.words.map((word) => ({ ...word, start: word.start + cursor, end: word.end + cursor }));
      voiceLines.push({ index, file: audio.file, start: cursor, seconds: audio.seconds, words });
      cursor += audio.seconds + cfg.voice.gap_seconds;
      const stressed = audio.words.filter((word) => word.emphasis).length;
      log.info(`voice: line ${index + 1}/${script.lines.length} ${audio.seconds.toFixed(2)}s @ ${audio.rate}Hz${stressed ? ` · ${stressed} stressed` : ""}`);
    }
    writeJson(path.join(dir, "voice.json"), voiceLines);
  }

  const totalSeconds = Math.max(...voiceLines.map((line) => line.start + line.seconds)) + 0.5;
  if (totalSeconds < cfg.video.min_seconds - 4) log.warn(`voice: total ${totalSeconds.toFixed(1)}s is short`);
  if (totalSeconds > cfg.video.max_seconds + 6) log.warn(`voice: total ${totalSeconds.toFixed(1)}s is long`);

  // ---- music
  const mood = moodFor(script.mood);
  const bedFile = path.join(dir, "bed.wav");
  if (!existsSync(bedFile)) {
    const bed = synthBed(totalSeconds, mood, 7);
    writeWavStereo(bedFile, bed.left, bed.right, bed.rate);
    log.ok(`music: ${mood} bed, ${bed.bpm} BPM`);
  }

  // ---- mix
  const mixFile = path.join(dir, "mix.wav");
  const masterFile = path.join(dir, "master.wav");
  if (!existsSync(masterFile)) {
    const bed = readWav(bedFile);
    const voiceClips = voiceLines.map((line) => {
      const wav = readWav(line.file);
      return { samples: wav.samples, at: line.start, rate: wav.rate, gain: 1 };
    });

    // SFX land on structural beats: whoosh into the payoff, hit on the twist.
    const payoffLine = script.lines.findIndex((line) => line.beat === "payoff");
    const twistLine = script.lines.findIndex((line) => line.beat === "twist");
    const sfx: { samples: Float32Array; at: number; gain: number }[] = [];
    if (payoffLine >= 0 && voiceLines[payoffLine]) {
      sfx.push({ samples: cueAudio("whoosh" as Cue), at: Math.max(0, voiceLines[payoffLine]!.start - 0.35), gain: 0.3 });
    }
    if (twistLine >= 0 && voiceLines[twistLine]) {
      sfx.push({ samples: cueAudio("hit" as Cue), at: voiceLines[twistLine]!.start, gain: 0.28 });
    }
    sfx.push({ samples: cueAudio("shimmer" as Cue), at: 0.2, gain: 0.12 });

    const mixed = buildMix({
      seconds: totalSeconds,
      voice: voiceClips,
      music: { left: bed.samples, right: bed.samples, rate: bed.rate },
      sfx,
      musicGain: cfg.audio.music_gain,
      duck: cfg.audio.duck,
    });
    writeWavStereo(mixFile, mixed.left, mixed.right, 48000);
    masterToFile(mixFile, masterFile, cfg.audio.loudness_lufs, cfg.audio.true_peak_db);
    log.ok(`mix: ${totalSeconds.toFixed(1)}s mastered to ${cfg.audio.loudness_lufs} LUFS`);
  }

  // ---- render
  const silentFile = path.join(dir, "video.mp4");
  const finalFile = path.join(dir, `${code}.mp4`);
  if (!existsSync(silentFile)) {
    const palette = paletteFor(code);
    const manifest = buildManifest({ code, script, shots, voiceLines, palette, assets });
    // Persist so the render stage can be re-run and debugged without recomputing.
    writeJson(path.join(dir, "manifest.json"), manifest);
    await renderVideo({ manifest, assets, outFile: silentFile });
  }

  if (!existsSync(finalFile)) {
    muxAudio(silentFile, masterFile, finalFile);
    log.ok(`render: ${finalFile}`);
  }

  // ---- qc
  if (!options.mock) assertNoMockAssets(providers);
  const report = await runQc({ videoFile: finalFile, expectedSeconds: totalSeconds, imageProviders: providers });
  printQc(report);
  writeJson(path.join(dir, "qc.json"), report);

  // ---- seo + cover
  // The cover is the frame most likely to stop a scroll: the first hero shot.
  const coverFile = path.join(dir, "cover.jpg");
  if (!existsSync(coverFile)) {
    const heroShot = manifestShotsForCover(shots);
    const heroAsset = heroShot !== null ? assets.get(heroShot) : undefined;
    if (heroAsset) {
      extractCover(heroAsset, coverFile);
      log.ok(`cover: ${path.basename(coverFile)}`);
    }
  }

  let seo = readJson<Seo>(path.join(dir, "metadata.json"));
  if (!seo && topic) {
    seo = await writeMetadata(topic, script);
    writeJson(path.join(dir, "metadata.json"), seo);
    writeFileSync(path.join(dir, "description.txt"), descriptionWithHashtags(seo), "utf8");
    log.ok(`seo: "${seo.title}" (${seo.title.length} chars)`);
  }

  // A thumbnail is not just the hero frame: shown small in the feed, a photograph with
  // a horizon reads as texture. Burning the title on gives the scroll a line to read.
  // Runs after SEO so the burned text is the title people will actually see.
  const thumbFile = path.join(dir, "thumbnail.jpg");
  if (!existsSync(thumbFile) && existsSync(coverFile)) {
    const thumb = await makeThumbnail(coverFile, thumbFile, seo?.title ?? script.title, paletteFor(code).accent);
    log.ok(`thumbnail: ${path.basename(thumbFile)} (${thumb.lines.length} lines at ${thumb.fontSize}px)`);
  }

  const spend = spendForVideo(code);
  upsertVideo(code, report.passed ? "qc_passed" : "needs_edit", topic?.topic, seo?.title ?? script.title);
  log.step(
    `${code} ${report.passed ? "PASSED" : "NEEDS EDIT"} — $${spend.usd.toFixed(4)} across ${callsUsed()} LLM calls, ${providers.length} images`,
  );
  log.info(`output: ${finalFile}`);

  if (!report.passed) {
    throw new Error(`QC failed for ${code}: ${report.hardFailures.join("; ")}`);
  }
  return finalFile;
}

/** Picks the shot whose still makes the strongest thumbnail. */
function manifestShotsForCover(shots: Shot[]): number | null {
  const hero = shots.find((shot) => shot.hero && shot.kind === "photo");
  if (hero) return hero.idx;
  const firstPhoto = shots.find((shot) => shot.kind === "photo");
  return firstPhoto ? firstPhoto.idx : null;
}

function buildManifest(input: {
  code: string;
  script: Script;
  shots: Shot[];
  voiceLines: { index: number; start: number; seconds: number; words: WordTiming[] }[];
  palette: { accent: string; accent2: string; background: string };
  assets: Map<number, string>;
}): Manifest {
  const cfg = config();
  const totalSeconds = Math.max(...input.voiceLines.map((line) => line.start + line.seconds)) + 0.5;
  const durationInFrames = Math.max(1, Math.round(totalSeconds * cfg.video.fps));

  // Shots are distributed across their line's spoken span.
  //
  // A line may be illustrated by several shots, so each shot gets an equal share of
  // that line's duration. Mapping every shot to its line's start (the naive approach)
  // gives every shot after the first a near-zero length, which flickers.
  const shotsByLine = new Map<number, number[]>();
  input.shots.forEach((shot, index) => {
    const lineIndex = Math.min(shot.line_index, input.voiceLines.length - 1);
    const list = shotsByLine.get(lineIndex) ?? [];
    list.push(index);
    shotsByLine.set(lineIndex, list);
  });

  const spans = new Map<number, { start: number; end: number }>();
  for (const [lineIndex, indexes] of shotsByLine) {
    const line = input.voiceLines[lineIndex]!;
    const lineStart = line.start;
    const lineEnd = line.start + line.seconds;
    const share = (lineEnd - lineStart) / indexes.length;
    indexes.forEach((shotIndex, position) => {
      spans.set(shotIndex, { start: lineStart + share * position, end: lineStart + share * (position + 1) });
    });
  }

  const manifestShots: ManifestShot[] = input.shots.map((shot, index) => {
    const span = spans.get(index) ?? { start: 0, end: totalSeconds };
    const startFrame = Math.max(0, Math.min(durationInFrames - 1, Math.round(span.start * cfg.video.fps)));
    const endFrame = Math.max(startFrame + 2, Math.min(durationInFrames, Math.round(span.end * cfg.video.fps)));
    return {
      idx: shot.idx,
      kind: shot.kind,
      startFrame,
      endFrame,
      asset: "",
      motion: shot.motion,
      overlay: shot.kind === "quote" && !shot.overlay ? quoteFor(input.script, shot.line_index) : shot.overlay,
      hero: shot.hero,
    };
  });

  // Make the timeline continuous: no gaps, no overlaps, no sub-frame slivers.
  for (let i = 0; i < manifestShots.length; i++) {
    if (i > 0) manifestShots[i]!.startFrame = manifestShots[i - 1]!.endFrame;
    if (manifestShots[i]!.endFrame <= manifestShots[i]!.startFrame) {
      manifestShots[i]!.endFrame = manifestShots[i]!.startFrame + 2;
    }
  }
  manifestShots[manifestShots.length - 1]!.endFrame = durationInFrames;

  const captions: ManifestCaption[] = input.voiceLines.flatMap((line) =>
    line.words.map((word) => ({
      word: word.word,
      startFrame: Math.round(word.start * cfg.video.fps),
      endFrame: Math.max(Math.round(word.start * cfg.video.fps) + 1, Math.round(word.end * cfg.video.fps)),
    })),
  );

  return {
    code: input.code,
    fps: cfg.video.fps,
    width: cfg.video.width,
    height: cfg.video.height,
    durationInFrames,
    shots: manifestShots,
    captions,
    ...input.palette,
  };
}

/** Falls back to the line's own words when a quote shot has no overlay. */
function quoteFor(script: Script, lineIndex: number): string {
  // Emphasis markup must never reach the screen.
  const text = captionText(script.lines[lineIndex]?.text ?? "");
  return text.split(/\s+/).slice(0, 6).join(" ");
}

export { ORDER };
