import type { LlmClient } from "../core/llm.ts";
import { promptParts } from "../core/prompts.ts";
import { ShotListSchema, type Shot } from "../core/schemas.ts";
import type { Skin } from "../core/schemas.ts";
import { enforceShotRules } from "./rules.ts";

export type DirectorContext = {
  lines: string[];
  beats: string[];
  seconds: number;
  skin: Skin;
  seriesName: string;
};

export async function buildShotList(llm: LlmClient, ctx: DirectorContext): Promise<{ shots: Shot[]; fixes: string[] }> {
  const numbered = ctx.lines.map((line, i) => `${i}: [${ctx.beats[i] ?? "beat"}] ${line}`).join("\n");
  const parts = promptParts("director", {
    series_name: ctx.seriesName,
    skin_id: ctx.skin.id,
    image_style_prefix: ctx.skin.image_style_prefix,
    lines: numbered,
  });

  const response = await llm.complete({
    stage: "director",
    tier: "strong",
    system: parts.system,
    user: parts.user,
    schema: ShotListSchema,
    temperature: 0.6,
    maxTokens: 2600,
    mockKey: "shots",
    mockOverride: mockShotList(ctx),
  });

  return enforceShotRules(response.shots, ctx);
}

function mockShotList(ctx: DirectorContext): { shots: Shot[] } {
  const shots: Shot[] = [];
  const payoffIndex = Math.max(0, ctx.beats.findIndex((beat) => /payoff|outcome|final answer|what it means|truth/i.test(beat)));
  const motions = ["zoom_in", "pan_right", "zoom_out", "pan_left"] as const;
  const transitions = ["cut", "whip", "zoom_punch", "slide"] as const;

  ctx.lines.forEach((line, lineIndex) => {
    const words = line.split(/\s+/).length;
    const pieces = words > 11 ? 2 : 1;
    for (let piece = 0; piece < pieces; piece++) {
      const startWord = Math.floor((piece * words) / pieces);
      const endWord = Math.floor(((piece + 1) * words) / pieces) - 1;
      const hasNumber = /\d/.test(line);
      const beat = ctx.beats[lineIndex] ?? "beat";
      const kind = hasNumber && piece === 0 ? "number" : lineIndex % 5 === 3 ? "split" : piece === 1 ? "quote" : "ai_image";
      const motion = motions[(lineIndex + piece) % motions.length]!;
      shots.push({
        idx: shots.length,
        lineIndex,
        startWord,
        endWord: Math.max(startWord, endWord),
        kind,
        prompt:
          kind === "ai_image"
            ? `a single clear subject illustrating "${line.slice(0, 60)}", ${ctx.skin.image_style_prefix}`
            : undefined,
        motion,
        overlayText:
          kind === "number" ? (/(\d[\d,.]*)/.exec(line)?.[1] ?? "the number") : kind === "quote" ? beat : undefined,
        emphasisWords: kind === "number" ? [/(\d[\d,.]*)/.exec(line)?.[1] ?? ""] : [],
        sfxCue: lineIndex === 0 ? "whoosh" : kind === "number" ? "hit" : beat === "payoff" ? "drop" : "none",
        transitionIn: transitions[lineIndex % transitions.length]!,
        heroImage: lineIndex === 0,
      });
    }
  });

  if (shots[payoffIndex]) shots[payoffIndex]!.heroImage = true;
  return { shots };
}
