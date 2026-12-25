/**
 * Stage `packaging` — everything a viewer meets before the video plays.
 *
 * Runs **before rendering** (§9), which is the whole point: a weak title or an illegible
 * thumbnail is a packaging problem, and discovering it after a 10-minute render wastes
 * the most expensive step in the pipeline. So the 5 titles and 3 thumbnails exist before
 * a single frame is drawn.
 *
 * Division of labour:
 *   - the model writes *ideas* (title text, headline, focal visual, description, comment)
 *   - this module writes *files* (thumbnails via sharp) and enforces *limits*
 *     (58 chars, 2–4 thumbnail words, chapters, source citations)
 *
 * Prompts cannot enforce a character count reliably and a paid repair call to fix one
 * title is absurd, so the enforcement is local and deterministic.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { config, episodeDir } from "./config.ts";
import { chatStructured } from "./llm.ts";
import { log } from "./log.ts";
import {
  MOBILE_SHEET_PATH,
  TITLE_ANGLES,
  TITLE_MAX_CHARS,
  packagingSchema,
  thumbnailConceptSchema,
  thumbnailPath,
  type Facts,
  type Packaging,
  type Script,
  type Thumbnail,
  type ThumbnailConcept,
  type Title,
} from "./schemas.ts";
import {
  artifactPath,
  budgetLine,
  estimateTokens,
  printPreflight,
  readArtifact,
  readFixture,
  validateFixture,
  writeStageArtifact,
  type StageOptions,
} from "./stage.ts";
import { z } from "zod";

/* ------------------------------------------------------------------- prompts */

const SYSTEM = `You package a LogicWeird explainer for YouTube. You write the click, not the video.

TITLES — exactly 5, one per angle
- contrarian: challenges what the viewer assumes
- mechanism: promises the how behind the thing
- stakes: what it costs to not know
- mystery: an open question the title refuses to answer
- payoff: states the outcome plainly and confidently
HARD LIMIT: ${TITLE_MAX_CHARS} characters each. Count them. Shorter is better.
No clickbait the video does not deliver, no ALL CAPS, no emoji, no "you won't believe".

THUMBNAILS — exactly 3 concepts
- "headline": 2–4 words burned on the image. It must COMPLEMENT the titles, never repeat
  one. The title is read; the thumbnail is seen. A number, a contradiction, or a
  concrete object works; a restatement of the title does not.
- "focalVisual": what is actually drawn, in enough detail to render with simple shapes
  and type (e.g. "a red beam shrinking as it sinks through five depth bands").

DESCRIPTION
- Line 1: one sentence restating the hook with the main search phrase in it naturally.
- Blank line, then 2–3 sentences of substance a curious viewer keeps reading.
- Then "Sources:" and the source URLs given to you, one per line, verbatim.
- 400–1200 characters. No hashtags in the body.

CHAPTERS — 6 to 10, first at 0 with title "Intro", each 3–8 minutes apart for a
10-minute video. Use the scene list's structure; exact times are recomputed later from
the measured audio, so give approximate seconds.

PINNED COMMENT — one genuine question a viewer would actually want to answer. Not
"what do you think?", not a poll.

PAYOFF CHECK — "openingLineMatches" is true only if the video's opening line actually
delivers what your strongest title promises.

Return JSON only:
{"titles":[{"angle":"contrarian","text":"..."}],"thumbnails":[{"id":"t1","headline":"...","focalVisual":"..."}],"payoffCheck":{"openingLineMatches":true,"note":"..."},"description":"...","chapters":[{"timeSec":0,"title":"Intro"}],"pinnedComment":"..."}`;

const modelSchema = z.object({
  titles: z.array(z.object({ angle: z.enum(TITLE_ANGLES), text: z.string() })).min(1),
  thumbnails: z.array(z.object({ id: z.string(), headline: z.string(), focalVisual: z.string() })).min(1),
  payoffCheck: z.object({ openingLineMatches: z.boolean(), note: z.string().default("") }),
  description: z.string(),
  chapters: z.array(z.object({ timeSec: z.number(), title: z.string() })).default([]),
  pinnedComment: z.string(),
});

/* ------------------------------------------------------------------ normalisers */

/**
 * Trims a title to the character limit without leaving a dangling conjunction.
 *
 * A model that overshoots by two characters should not cost a paid retry, and a title
 * cut mid-clause reads as a bug to a viewer — so the cut backs off to a word boundary.
 */
export function fitTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= TITLE_MAX_CHARS) return clean;
  const clipped = clean.slice(0, TITLE_MAX_CHARS);
  const lastSpace = clipped.lastIndexOf(" ");
  const candidate = lastSpace > 0 ? clipped.slice(0, lastSpace) : clipped;
  // Drop trailing punctuation and filler so a clipped title still reads as finished.
  const tidied = candidate.replace(/[\s,;:—–-]+$/, "");
  const withoutFiller = tidied.replace(/\s+(the|a|an|of|to|and|or|for|in|on|with|that|is|are)$/i, "");
  return (withoutFiller || tidied).trim();
}

/** Keeps exactly five titles, one per angle, in TITLE_ANGLES order. */
export function normaliseTitles(raw: { angle: string; text: string }[]): Title[] | undefined {
  const byAngle = new Map<string, string>();
  for (const title of raw) {
    // First occurrence wins: a model that returned two "contrarian" entries has the
    // better idea first as often as not, and later duplicates would displace a needed angle.
    if (!byAngle.has(title.angle)) byAngle.set(title.angle, fitTitle(title.text));
  }
  const missing = TITLE_ANGLES.filter((angle) => !byAngle.has(angle));
  if (missing.length) return undefined;
  return TITLE_ANGLES.map((angle) => ({ angle, text: byAngle.get(angle)! }));
}

/** Normalises three concepts to t1/t2/t3, enforcing the 2–4 word headline rule. */
export function normaliseThumbnails(raw: { id: string; headline: string; focalVisual: string }[]): ThumbnailConcept[] | undefined {
  const out: ThumbnailConcept[] = [];
  for (const [index, concept] of raw.slice(0, 3).entries()) {
    const headline = concept.headline.replace(/\s+/g, " ").trim();
    const parsed = thumbnailConceptSchema.safeParse({
      id: `t${index + 1}`,
      headline,
      focalVisual: concept.focalVisual.trim(),
    });
    // One bad headline is a normalisation job, not a halt: drop to the first 4 words or
    // pad is impossible, so this reports and lets the caller halt with a specific message.
    if (!parsed.success) {
      const words = headline.split(/\s+/).filter(Boolean);
      const trimmed = words.slice(0, 4).join(" ");
      const retry = thumbnailConceptSchema.safeParse({ id: `t${index + 1}`, headline: trimmed, focalVisual: concept.focalVisual.trim() });
      if (!retry.success || words.length < 2) return undefined;
      out.push(retry.data);
      continue;
    }
    out.push(parsed.data);
  }
  return out.length === 3 ? out : undefined;
}

/**
 * Appends the source URLs from facts.json to the description.
 *
 * §9 requires citations; the model is asked for them but cannot be trusted to reproduce
 * a URL exactly, so the truth is appended from the facts file and duplicates are dropped.
 */
export function withSources(description: string, facts: Facts): string {
  const body = description.trim();
  const already = new Set(body.match(/https?:\/\/\S+/g) ?? []);
  const missing = facts.sources.filter((source) => !already.has(source.url)).map((source) => source.url);
  if (!missing.length) return body;
  return `${body}\n\nSources:\n${missing.join("\n")}`;
}

/** Chapters must start at 0, ascend, and fit inside the video. */
export function normaliseChapters(raw: { timeSec: number; title: string }[], totalSeconds: number): { timeSec: number; title: string }[] {
  const cleaned = raw
    .filter((chapter) => Number.isFinite(chapter.timeSec) && chapter.title.trim())
    .map((chapter) => ({ timeSec: Math.max(0, Math.round(chapter.timeSec)), title: chapter.title.trim() }))
    .sort((a, b) => a.timeSec - b.timeSec)
    // A chapter past the end is unplayable; clamp it out rather than let YouTube reject it.
    .filter((chapter) => chapter.timeSec <= totalSeconds);

  const withIntro = cleaned.length && cleaned[0]!.timeSec === 0 ? cleaned : [{ timeSec: 0, title: "Intro" }, ...cleaned];
  // De-duplicate identical timestamps, keeping the first title.
  const seen = new Set<number>();
  return withIntro.filter((chapter) => {
    if (seen.has(chapter.timeSec)) return false;
    seen.add(chapter.timeSec);
    return true;
  });
}

/**
 * First-15-seconds payoff check.
 *
 * The claim being tested: does the title promise what the opening line actually says?
 * A title that oversells the first 15 seconds hurts retention on the one metric that
 * matters most, and no post-render fix exists for it.
 */
export type PayoffCheck = { openingLineMatches: boolean; note: string; titleText: string; openingWords: string[] };

export function checkPayoff(script: Script, titles: Title[], modelSays: boolean, note: string): PayoffCheck {
  const opening = `${script.hook} ${script.scenes[0]?.narration ?? ""}`;
  const openingWords = opening
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 4);

  // The strongest title is the payoff angle: it states the outcome the hook must deliver.
  const payoff = titles.find((title) => title.angle === "payoff") ?? titles[0]!;
  const titleWords = new Set(
    payoff.text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((word) => word.length > 4),
  );
  const overlap = openingWords.filter((word) => titleWords.has(word)).length;
  // Lexical overlap is evidence, not proof — a payoff title can be right with different
  // words. It only forces a warning when the model also flagged a mismatch.
  const lexicalSupport = overlap >= 2;

  return {
    openingLineMatches: modelSays || lexicalSupport,
    note: modelSays
      ? note || "model confirmed the opening delivers the title"
      : lexicalSupport
        ? `model flagged a mismatch but the opening shares ${overlap} content words with the payoff title: "${payoff.text}"`
        : note || `no lexical overlap between the opening and the payoff title: "${payoff.text}"`,
    titleText: payoff.text,
    openingWords: openingWords.slice(0, 12),
  };
}

/* ---------------------------------------------------------------- thumbnails */

const FONT_STACK = "'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

/** Accent colours, one per template so the three options are distinguishable at a glance. */
const ACCENTS = ["#f43f5e", "#22d3ee", "#a78bfa"];

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char] ?? char);
}

/**
 * Builds the 1280x720 thumbnail SVG.
 *
 * Design constraints that come from where it is seen, not from taste:
 * - Text is huge relative to the frame because the mobile feed renders this at 160px
 *   wide, where anything under ~40px of a 1280 frame is illegible.
 * - The headline sits centre-left with a dark scrim behind the whole frame, so it stays
 *   readable regardless of what Phase 4's B-roll puts underneath.
 * - No external fonts: a headless render must never wait on a network font request.
 */
export function thumbnailSvg(headline: string, index: number): string {
  const { width, height } = config().thumbnails;
  const accent = ACCENTS[index % ACCENTS.length]!;
  const words = headline.toUpperCase().split(/\s+/).filter(Boolean);

  // Plain string, then a fitted font size from estimated advance widths. Sizing is the
  // difference between a headline that reads at 160px and one that turns into a smear.
  const longest = words.reduce((best, word) => (word.length > best.length ? word : best), "");
  const maxWidth = width * 0.86;
  const size = Math.min(
    Math.floor(maxWidth / Math.max(1, longest.length * 0.62)),
    Math.floor((height * 0.52) / Math.max(1, words.length) / 1.06),
    190,
  );
  const lineHeight = size * 1.06;
  const blockHeight = words.length * lineHeight;
  const top = (height - blockHeight) / 2 + lineHeight * 0.78;

  const text = words
    .map(
      (word, i) =>
        `<text x="${width / 2}" y="${(top + lineHeight * i).toFixed(1)}" text-anchor="middle" font-family="${FONT_STACK}" ` +
        `font-size="${size}" font-weight="800" fill="#ffffff" stroke="#000000" stroke-width="${Math.max(5, Math.round(size * 0.07))}" ` +
        `paint-order="stroke" stroke-linejoin="round" letter-spacing="-2">${escapeXml(word)}</text>`,
    )
    .join("\n");

  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b1020"/>
      <stop offset="1" stop-color="#1b2340"/>
    </linearGradient>
    <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#000000" stop-opacity="0.10"/>
      <stop offset="0.5" stop-color="#000000" stop-opacity="0.45"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.75"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <rect width="${width}" height="${height}" fill="url(#scrim)"/>
  <rect x="0" y="${height - 14}" width="${width}" height="14" fill="${accent}"/>
  <rect x="${width * 0.06}" y="${(height / 2 - blockHeight / 2 - size * 0.55).toFixed(1)}" width="${Math.round(size * 0.9)}" height="${Math.round(size * 0.13)}" rx="4" fill="${accent}"/>
  ${text}
</svg>`;
}

export type ThumbnailRender = { id: string; file1280: string; width: number; height: number; bytes: number };

/** Renders one 1280x720 PNG. */
export async function renderThumbnail(concept: ThumbnailConcept, dir: string, index: number): Promise<ThumbnailRender> {
  const cfg = config().thumbnails;
  const svg = thumbnailSvg(concept.headline, index);
  mkdirSync(path.join(dir, "thumbs"), { recursive: true });
  const file = path.join(dir, thumbnailPath(concept.id));
  const info = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(file);
  return { id: concept.id, file1280: thumbnailPath(concept.id), width: info.width, height: info.height, bytes: info.size };
}

/**
 * Renders the 160px-wide mobile legibility sheet: the three options side by side, each
 * at the size the feed actually draws them.
 *
 * This is the only honest test of a thumbnail. At 1280 anything looks fine; at 160 a
 * headline either reads or it does not, and that is the decision the sheet supports.
 */
export async function renderMobileSheet(concepts: ThumbnailConcept[], dir: string): Promise<{ file: string; width: number; height: number; bytes: number }> {
  const cfg = config().thumbnails;
  const rendered = await Promise.all(
    concepts.map(async (concept, index) => {
      const svg = thumbnailSvg(concept.headline, index);
      return sharp(Buffer.from(svg)).resize(cfg.mobile_width, Math.round((cfg.mobile_width * cfg.height) / cfg.width)).png().toBuffer();
    }),
  );

  const tileWidth = cfg.mobile_width;
  const tileHeight = Math.round((cfg.mobile_width * cfg.height) / cfg.width);
  const gap = cfg.mobile_gap;
  const sheetWidth = tileWidth * rendered.length + gap * (rendered.length + 1);
  const sheetHeight = tileHeight + gap * 2;

  const composites = rendered.map((buffer, index) => ({
    input: buffer,
    left: gap + index * (tileWidth + gap),
    top: gap,
  }));

  const file = path.join(dir, MOBILE_SHEET_PATH);
  mkdirSync(path.dirname(file), { recursive: true });
  const info = await sharp({
    create: { width: sheetWidth, height: sheetHeight, channels: 3, background: { r: 24, g: 26, b: 32 } },
  })
    .composite(composites)
    .png({ compressionLevel: 9 })
    .toFile(file);

  return { file: MOBILE_SHEET_PATH, width: info.width, height: info.height, bytes: info.size };
}

/* -------------------------------------------------------------------- stage */

export type PackagingResult = {
  packaging: Packaging;
  artifact: string;
  thumbnails: ThumbnailRender[];
  mobileSheet: { file: string; width: number; height: number };
  payoff: PayoffCheck;
};

export async function writePackagingStage(
  episode: string,
  script: Script,
  facts: Facts,
  options: StageOptions,
): Promise<PackagingResult> {
  const dir = episodeDir(episode);
  const file = path.join(dir, "packaging.json");

  if (!options.force) {
    const existing = readArtifact<Packaging>(file);
    if (existing) {
      const parsed = packagingSchema.safeParse(existing);
      // Reuse only when the files it points at still exist: a packaging.json whose
      // thumbnails were deleted would pass this stage and then fail at the upload API.
      const filesPresent =
        parsed.success &&
        parsed.data.thumbnails.every((thumb) => existsSync(path.join(dir, thumb.file1280))) &&
        existsSync(path.join(dir, parsed.data.thumbnails[0]!.file160));
      if (parsed.success && filesPresent) {
        log.info(`packaging: reusing ${file} — pass --force to regenerate`);
        return {
          packaging: parsed.data,
          artifact: file,
          thumbnails: parsed.data.thumbnails.map((thumb) => ({ id: thumb.id, file1280: thumb.file1280, width: config().thumbnails.width, height: config().thumbnails.height, bytes: 0 })),
          mobileSheet: { file: MOBILE_SHEET_PATH, width: 0, height: 0 },
          payoff: { openingLineMatches: parsed.data.payoffCheck.openingLineMatches, note: parsed.data.payoffCheck.note, titleText: parsed.data.titles[0]!.text, openingWords: [] },
        };
      }
      log.warn("packaging: existing packaging.json is invalid or its thumbnails are missing — regenerating");
    }
  }

  let raw: z.infer<typeof modelSchema>;
  if (options.mock) {
    log.step("packaging: --mock, reading fixture, $0.00");
    raw = validateFixture(modelSchema, readFixture("packaging"), "packaging");
  } else {
    const totalSeconds = script.estimatedSeconds;
    const budget = budgetLine(options.store, episode);
    const user = [
      `Topic: ${facts.topic}`,
      `Working title: ${script.title}`,
      `Opening hook (first 15 seconds): ${script.hook}`,
      `Estimated length: ${Math.round(totalSeconds / 60)} minutes`,
      "",
      "Scene structure:",
      ...script.scenes.map((scene, index) => `  ${index + 1}. ${scene.id} [${scene.section}] ${scene.visualType}`),
      "",
      "Source URLs (reproduce verbatim in the description):",
      ...(facts.sources.length ? facts.sources.map((source) => `  ${source.url}`) : ["  (none)"]),
      "",
      `Write the packaging. Every title must be ${TITLE_MAX_CHARS} characters or fewer.`,
    ].join("\n");

    printPreflight(
      { tier: "fast", stage: "packaging", label: "packaging.proposals", tokensIn: estimateTokens(SYSTEM, user), tokensOut: 2200 },
      { mock: false, episode, ...budget },
    );
    const result = await chatStructured(
      { tier: "fast", episode, stage: "packaging", system: SYSTEM, user, schema: modelSchema, maxTokens: 3000, label: "packaging" },
      options.store,
    );
    raw = result.data;
  }

  /* ---- enforce limits locally ------------------------------------------- */
  const titles = normaliseTitles(raw.titles);
  if (!titles) {
    const got = raw.titles.map((title) => title.angle).join(", ");
    throw new Error(
      `packaging: titles must cover all five angles (${TITLE_ANGLES.join(", ")}) — model returned ${got}. ` +
        `Re-run with --force; no paid retry is attempted.`,
    );
  }
  const concepts = normaliseThumbnails(raw.thumbnails);
  if (!concepts) {
    throw new Error(
      `packaging: thumbnails must be 3 concepts with 2–4 word headlines — model returned ` +
        `${raw.thumbnails.map((thumb) => `"${thumb.headline}"`).join(", ")}. Re-run with --force.`,
    );
  }

  const payoff = checkPayoff(script, titles, raw.payoffCheck.openingLineMatches, raw.payoffCheck.note);
  if (!payoff.openingLineMatches) log.warn(`packaging: payoff check failed — ${payoff.note}`);

  const chapters = normaliseChapters(raw.chapters, script.estimatedSeconds);
  if (chapters.length < 3) {
    throw new Error(`packaging: only ${chapters.length} usable chapters — YouTube needs 3+; re-run with --force`);
  }

  /* ---- render thumbnails (free, local) ---------------------------------- */
  log.step(`packaging: rendering ${concepts.length} thumbnails + mobile sheet`);
  const rendered = [];
  for (const [index, concept] of concepts.entries()) {
    const result = await renderThumbnail(concept, dir, index);
    rendered.push(result);
    log.info(`  ${result.id} ${result.width}x${result.height} ${(result.bytes / 1024).toFixed(0)} KB — "${concept.headline}"`);
  }
  const mobileSheet = await renderMobileSheet(concepts, dir);
  log.info(`  mobile ${mobileSheet.width}x${mobileSheet.height} — ${MOBILE_SHEET_PATH}`);

  const thumbnails: Thumbnail[] = concepts.map((concept) => ({
    ...concept,
    file1280: thumbnailPath(concept.id),
    file160: MOBILE_SHEET_PATH,
  }));

  const packaging: Packaging = {
    titles,
    thumbnails,
    payoffCheck: { openingLineMatches: payoff.openingLineMatches, note: payoff.note },
    description: withSources(raw.description, facts),
    chapters,
    pinnedComment: raw.pinnedComment.trim(),
  };

  const written = writeStageArtifact(file, "packaging", packaging);
  log.ok(`packaging: ${written.titles.length} titles · ${written.thumbnails.length} thumbnails · ${written.chapters.length} chapters → ${file}`);
  log.plain(`  strongest title: "${written.titles.find((title) => title.angle === "payoff")?.text ?? written.titles[0]!.text}"`);
  log.plain(`  description: ${written.description.length} chars · ${facts.sources.length} source(s) cited`);

  return { packaging: written, artifact: file, thumbnails: rendered, mobileSheet, payoff };
}
