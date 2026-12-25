/**
 * Zod contracts for every stage JSON file in v4.
 *
 * These are the single point where an LLM-written or pipeline-written artifact is
 * allowed to become trusted state. Everything downstream (narration, scene props,
 * timing math, packaging, YouTube upload) reads only validated data.
 *
 * Design notes:
 * - Unknown keys are stripped, not rejected: a chatty model that adds `"confidence"`
 *   should not halt a $0.10 video. Wrong *types* and missing fields do halt.
 * - Cross-field rules live in `superRefine` so a plain `.parse()` is always complete.
 * - Cross-*file* rules (script factIds vs facts.json) cannot live in one schema; they
 *   are exported as `crossValidateScript` and called by the stage that joins them.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";

const CLAIM_ID = /^f\d{2,3}$/;
const SOURCE_ID = /^src_\d+$/;
const SCENE_ID = /^s\d{2,3}$/;
const HTTP_URL = /^https?:\/\/\S+$/i;

/** Titles are capped by YouTube's own truncation point, not by taste. */
export const TITLE_MAX_CHARS = 58;
export const TITLE_ANGLES = ["contrarian", "mechanism", "stakes", "mystery", "payoff"] as const;
export const VISUAL_TYPES = [
  "title_hook",
  "stat_hero",
  "bar_chart",
  "timeline",
  "node_flow",
  "compare_split",
  "code_focus",
  "quote_callout",
  "image_kenburns",
  "manim_slot",
] as const;
/** Visual types that assert a number or a causal claim on screen, so they need facts. */
export const DATA_VISUALS: readonly string[] = ["stat_hero", "bar_chart", "timeline", "node_flow"];
export const SCRIPT_SECTIONS = ["hook", "setup", "mechanism", "escalation", "payoff", "outro"] as const;

const httpUrl = z.string().regex(HTTP_URL, "must be an http(s) URL");

/* ------------------------------------------------------------------ facts.json */

export const sourceSchema = z.object({
  id: z.string().regex(SOURCE_ID, "source id must look like src_1"),
  title: z.string().min(1),
  url: httpUrl,
});

export const claimSchema = z.object({
  id: z.string().regex(CLAIM_ID, "claim id must look like f01"),
  statement: z.string().min(8, "a claim is a full sentence, not a label"),
  verdict: z.enum(["verified", "uncertain", "rejected"]),
  sourceIds: z.array(z.string().regex(SOURCE_ID)).default([]),
  /** Kept verbatim so an on-screen figure can be traced back to the claim. */
  numberOrDate: z.string().min(1).optional(),
});

export const factsSchema = z
  .object({
    topic: z.string().min(3),
    /**
     * Empty is allowed, and honest: with no Tavily key a research run still produces a
     * usable facts file whose claims are all `uncertain`. What is *not* allowed is a
     * claim marked `verified` with no source, which the refinement below enforces —
     * that rule, not a non-empty array, is what makes the file trustworthy.
     */
    sources: z.array(sourceSchema).default([]),
    claims: z.array(claimSchema).min(1),
  })
  .superRefine((value, ctx) => {
    const seenSources = new Set<string>();
    for (const source of value.sources) {
      if (seenSources.has(source.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate source id ${source.id}` });
      }
      seenSources.add(source.id);
    }
    const seenClaims = new Set<string>();
    for (const claim of value.claims) {
      if (seenClaims.has(claim.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate claim id ${claim.id}` });
      }
      seenClaims.add(claim.id);
      for (const sourceId of claim.sourceIds) {
        // A claim citing a source that does not exist is the exact failure mode
        // fact-checking is supposed to catch, so it is a schema error, not a warning.
        if (!seenSources.has(sourceId)) {
          ctx.addIssue({ code: "custom", message: `${claim.id} cites unknown source ${sourceId}` });
        }
      }
      if (claim.verdict === "verified" && claim.sourceIds.length === 0) {
        ctx.addIssue({ code: "custom", message: `${claim.id} is marked verified but cites no source` });
      }
    }
  });

/* ----------------------------------------------------------------- script.json */

export const scriptSceneSchema = z.object({
  id: z.string().regex(SCENE_ID, "scene id must look like s01"),
  section: z.enum(SCRIPT_SECTIONS),
  narration: z.string().min(20, "narration is spoken text, not a caption"),
  factIds: z.array(z.string().regex(CLAIM_ID)).default([]),
  visualType: z.enum(VISUAL_TYPES),
  pauseAfterSec: z.number().min(0).max(5).default(0.25),
});

export const scriptSchema = z
  .object({
    title: z.string().min(5).max(120),
    hook: z.string().min(20, "the opening line is the payoff promise; it cannot be empty"),
    estimatedSeconds: z.number().positive(),
    scenes: z.array(scriptSceneSchema).min(6, "an 8-minute explainer cannot be six scenes"),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const scene of value.scenes) {
      if (seen.has(scene.id)) ctx.addIssue({ code: "custom", message: `duplicate scene id ${scene.id}` });
      seen.add(scene.id);
      if (DATA_VISUALS.includes(scene.visualType) && scene.factIds.length === 0) {
        ctx.addIssue({
          code: "custom",
          message: `${scene.id} draws a ${scene.visualType} but cites no factId`,
        });
      }
    }
    if (value.scenes[0]?.section !== "hook") {
      ctx.addIssue({ code: "custom", message: "the first scene must be the hook — no logo stings" });
    }
  });

/* ---------------------------------------------- script.json x facts.json (join) */

export type CrossValidation = { errors: string[]; warnings: string[] };

/**
 * Joins script and facts. Errors would put an unverifiable number on screen;
 * warnings are claims the script leans on that research could not confirm.
 */
export function crossValidateScript(
  script: z.infer<typeof scriptSchema>,
  facts: z.infer<typeof factsSchema>,
): CrossValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map(facts.claims.map((claim) => [claim.id, claim]));
  const cited = new Set<string>();
  for (const scene of script.scenes) {
    for (const factId of scene.factIds) {
      const claim = byId.get(factId);
      if (!claim) {
        errors.push(`${scene.id} cites ${factId}, which is not in facts.json`);
        continue;
      }
      cited.add(factId);
      if (claim.verdict === "rejected") {
        errors.push(`${scene.id} cites rejected claim ${factId}`);
      } else if (claim.verdict === "uncertain") {
        warnings.push(`${scene.id} cites unconfirmed claim ${factId}: ${claim.statement.slice(0, 60)}`);
      }
    }
  }
  const unused = facts.claims.filter((claim) => claim.verdict !== "rejected" && !cited.has(claim.id));
  if (unused.length) {
    warnings.push(`${unused.length} verified claim(s) never reach the narration: ${unused.map((c) => c.id).join(", ")}`);
  }
  return { errors, warnings };
}

/* ----------------------------------------------------------------- timing.json */

export const wordTimingSchema = z
  .object({
    word: z.string().min(1),
    startSec: z.number().min(0),
    endSec: z.number().min(0),
  })
  .superRefine((value, ctx) => {
    if (value.endSec < value.startSec) {
      ctx.addIssue({ code: "custom", message: `word "${value.word}" ends before it starts` });
    }
  });

export const sceneTimingSchema = z.object({
  id: z.string().regex(SCENE_ID),
  wavFile: z.string().min(1),
  startSec: z.number().min(0),
  durationSec: z.number().positive("a scene cannot render for zero seconds"),
  words: z.array(wordTimingSchema).default([]),
});

/** A timing file is the master clock: scenes must tile the timeline with no gaps. */
export const TIMING_TOLERANCE_SEC = 0.001;

export const timingSchema = z
  .object({
    sampleRate: z.number().int().positive(),
    totalDurationSec: z.number().positive(),
    scenes: z.array(sceneTimingSchema).min(1),
  })
  .superRefine((value, ctx) => {
    let expectedStart = 0;
    for (const [index, scene] of value.scenes.entries()) {
      if (Math.abs(scene.startSec - expectedStart) > TIMING_TOLERANCE_SEC) {
        ctx.addIssue({
          code: "custom",
          message: `${scene.id} starts at ${scene.startSec}s but scenes ${value.scenes
            .slice(0, index)
            .map((s) => s.id)
            .join("+") || "(none)"} end at ${expectedStart.toFixed(3)}s — timing would drift`,
        });
      }
      for (const word of scene.words) {
        if (word.endSec > scene.durationSec + TIMING_TOLERANCE_SEC) {
          ctx.addIssue({ code: "custom", message: `${scene.id}: word "${word.word}" extends past the scene's duration` });
          break;
        }
      }
      expectedStart = scene.startSec + scene.durationSec;
    }
    if (Math.abs(expectedStart - value.totalDurationSec) > 0.05) {
      ctx.addIssue({
        code: "custom",
        message: `totalDurationSec ${value.totalDurationSec}s disagrees with the summed scenes (${expectedStart.toFixed(3)}s)`,
      });
    }
  });

/* -------------------------------------------------------------- packaging.json */

const THUMB_WORD_LIST = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

const THUMB_WORDS = (text: string) => THUMB_WORD_LIST(text).length;

/** Content words only — "the", "of", "a" overlap between any two English phrases. */
const STOP_WORDS = new Set([
  "the", "a", "an", "of", "is", "are", "was", "to", "in", "on", "and", "or", "for",
  "it", "its", "you", "your", "that", "this", "not", "no", "at", "by", "with", "from",
]);

/** Fraction of a thumbnail's content words that also appear in a title. */
function wordOverlap(thumbWords: Set<string>, title: string): number {
  const content = [...thumbWords].filter((word) => !STOP_WORDS.has(word));
  if (!content.length) return 0;
  const titleWords = new Set(
    title.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((word) => word && !STOP_WORDS.has(word)),
  );
  const shared = content.filter((word) => titleWords.has(word)).length;
  return shared / content.length;
}

export const titleSchema = z.object({
  angle: z.enum(TITLE_ANGLES),
  text: z.string().min(8).max(TITLE_MAX_CHARS, `titles must fit ${TITLE_MAX_CHARS} characters`),
});

/**
 * A thumbnail *concept*.
 *
 * §7's example carries `file1280`/`file160`, but §9 requires packaging to run *before*
 * rendering — so no PNG can exist when this file is written. Those two fields are
 * therefore derived, not authored: `file1280` is computed from the id and `file160`
 * points at the shared mobile sheet, and both are attached by `toThumbnailConcept()`
 * at render time rather than required from the author.
 */
export const thumbnailConceptSchema = z
  .object({
    id: z.string().regex(/^t[1-3]$/, "thumbnail ids are t1, t2, t3"),
    headline: z.string().min(2, "a thumbnail needs a headline"),
    focalVisual: z.string().min(3),
  })
  .superRefine((value, ctx) => {
    const words = THUMB_WORDS(value.headline);
    if (words < 2 || words > 4) {
      ctx.addIssue({ code: "custom", message: `${value.id} headline must be 2–4 words (got ${words})` });
    }
  });

/** A concept with its rendered paths attached — what `packaging.json` stores. */
export const thumbnailSchema = thumbnailConceptSchema.and(
  z.object({
    file1280: z.string().min(1),
    file160: z.string().min(1),
  }),
);

/** The path a concept's 1280x720 render will occupy, relative to the episode folder. */
export function thumbnailPath(id: string): string {
  return `thumbs/${id}.png`;
}

/** Every concept shares the one mobile legibility sheet, as §7's example shows. */
export const MOBILE_SHEET_PATH = "thumbs/mobile_preview.png";

export const chapterSchema = z.object({
  timeSec: z.number().min(0),
  title: z.string().min(1),
});

export const packagingSchema = z
  .object({
    titles: z.array(titleSchema).length(5, "five angles, one per TITLE_ANGLES entry"),
    thumbnails: z.array(thumbnailSchema).length(3),
    payoffCheck: z.object({ openingLineMatches: z.boolean(), note: z.string() }),
    description: z.string().min(40),
    chapters: z.array(chapterSchema).min(3),
    pinnedComment: z.string().min(10),
  })
  .superRefine((value, ctx) => {
    const angles = new Set(value.titles.map((title) => title.angle));
    if (angles.size !== TITLE_ANGLES.length) {
      ctx.addIssue({ code: "custom", message: `titles must cover all five angles, got ${[...angles].join(", ")}` });
    }
    const ids = new Set(value.thumbnails.map((thumb) => thumb.id));
    if (ids.size !== 3) ctx.addIssue({ code: "custom", message: "thumbnail ids must be distinct" });

    // §9: thumbnails must *complement* the title, not repeat it. A headline whose words
    // already fill a title angle is paying twice for the same idea, and the image slot
    // is the most expensive real estate in the package.
    for (const thumb of value.thumbnails) {
      const thumbWords = new Set(THUMB_WORD_LIST(thumb.headline));
      for (const title of value.titles) {
        const shared = wordOverlap(thumbWords, title.text.toLowerCase());
        if (shared >= 0.75 && THUMB_WORDS(thumb.headline) >= 2) {
          ctx.addIssue({
            code: "custom",
            message: `thumbnail ${thumb.id} ("${thumb.headline}") repeats the ${title.angle} title instead of complementing it`,
          });
          break;
        }
      }
    }
    let previous = -1;
    for (const chapter of value.chapters) {
      if (chapter.timeSec < previous) {
        ctx.addIssue({ code: "custom", message: `chapters out of order at "${chapter.title}"` });
        break;
      }
      previous = chapter.timeSec;
    }
  });

/* ---------------------------------------------------------------- failed.json */

/** Written by us, never by a model — so it is strict: a stray key is our own bug. */
export const failedSchema = z.strictObject({
  episode: z.string().regex(/^e\d{3}$/),
  stage: z.string().min(1),
  sceneId: z.string().regex(SCENE_ID).optional(),
  error: z.string().min(3),
  usdSoFar: z.number().min(0),
  callsSoFar: z.number().int().min(0),
  previewPath: z.string().min(1).optional(),
  recovery: z.string().min(1),
});

export type Facts = z.infer<typeof factsSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type Script = z.infer<typeof scriptSchema>;
export type ScriptScene = z.infer<typeof scriptSceneSchema>;
export type Timing = z.infer<typeof timingSchema>;
export type Packaging = z.infer<typeof packagingSchema>;
export type ThumbnailConcept = z.infer<typeof thumbnailConceptSchema>;
export type Thumbnail = z.infer<typeof thumbnailSchema>;
export type Title = z.infer<typeof titleSchema>;
export type FailedRecord = z.infer<typeof failedSchema>;

/* ------------------------------------------------------------------- plumbing */

export class StageValidationError extends Error {
  readonly issues: string[];
  constructor(readonly stage: string, issues: string[]) {
    super(`${stage}: ${issues.join("; ")}`);
    this.name = "StageValidationError";
    this.issues = issues;
  }
}

/** Compact, log-sized rendering of a Zod failure: "f02.verdict: invalid enum value". */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length ? issue.path.join(".") : "(root)";
    return `${where}: ${issue.message}`;
  });
}

export const stageSchemas = {
  facts: factsSchema,
  script: scriptSchema,
  timing: timingSchema,
  packaging: packagingSchema,
  failed: failedSchema,
} as const;

export type StageName = keyof typeof stageSchemas;

/**
 * Reads and validates one stage artifact.
 *
 * Throws StageValidationError (never a bare ZodError) so the halt handler can name the
 * stage and the exact fields without unwrapping Zod internals at every call site.
 */
export function readStageFile<T>(stage: StageName, file: string): T {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new StageValidationError(stage, [`${file}: ${error instanceof Error ? error.message : String(error)}`]);
  }
  const parsed = stageSchemas[stage].safeParse(raw);
  if (!parsed.success) throw new StageValidationError(stage, formatIssues(parsed.error));
  return parsed.data as T;
}
