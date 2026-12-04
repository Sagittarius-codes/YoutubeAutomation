import type { LlmClient } from "../core/llm.ts";
import { promptParts } from "../core/prompts.ts";
import { JudgeResponseSchema, type JudgeResponse } from "../core/schemas.ts";
import { budgetFor, structureFor, type LengthBucket } from "./structures.ts";
import { wordCount } from "./script.ts";

export const PASS_TOTAL = 49;
export const PASS_DIMENSION = 7;

export type JudgeContext = {
  lines: string[];
  beats: string[];
  structureId: string;
  bucket: LengthBucket;
};

export async function judgeScript(llm: LlmClient, ctx: JudgeContext): Promise<JudgeResponse> {
  const structure = structureFor(ctx.structureId);
  const budget = budgetFor(ctx.bucket);
  const scriptWithBeats = ctx.lines.map((line, i) => `${i}. [${ctx.beats[i] ?? "beat"}] ${line}`).join("\n");

  const parts = promptParts("judge", {
    structure_id: structure.id,
    structure_name: structure.name,
    word_min: budget.minWords,
    word_max: budget.maxWords,
    length_bucket: ctx.bucket,
    script_with_beats: scriptWithBeats,
  });

  const response = await llm.complete({
    stage: "judge",
    tier: "strong",
    system: parts.system,
    user: parts.user,
    schema: JudgeResponseSchema,
    temperature: 0.2,
    mockKey: "judge",
  });

  return enforceThreshold(response);
}

export function enforceThreshold(response: JudgeResponse): JudgeResponse {
  const dimensions = Object.values(response.scores);
  const computedTotal = dimensions.reduce((sum, value) => sum + value, 0);
  const pass = dimensions.every((value) => value >= PASS_DIMENSION) && computedTotal >= PASS_TOTAL;
  return { ...response, total: computedTotal, pass };
}

/** Applies only the judge's rewrites, never adding lines or facts. */
export function applyRewrites(lines: string[], rewrites: JudgeResponse["rewrites"]): string[] {
  const next = [...lines];
  for (const rewrite of rewrites) {
    if (rewrite.line < 0 || rewrite.line >= next.length) continue;
    const originalWords = wordCount(next[rewrite.line]!);
    if (wordCount(rewrite.replacement) <= originalWords) next[rewrite.line] = rewrite.replacement;
  }
  return next;
}
