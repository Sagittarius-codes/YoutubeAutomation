import { z } from "zod";
import type { LlmClient } from "../core/llm.ts";
import { promptParts } from "../core/prompts.ts";
import { loadNiche, seriesById } from "../core/config.ts";
import type { Brief } from "../core/schemas.ts";

export const AngleVerdictSchema = z.object({
  keep: z.boolean(),
  reason: z.string(),
  sharper_angle: z.string(),
});

export async function checkAngle(llm: LlmClient, brief: Brief): Promise<z.infer<typeof AngleVerdictSchema>> {
  const series = seriesById(brief.series_id);
  const parts = promptParts("angles", {
    channel: series ? loadNiche().niche.id : "channel",
    series_name: series.name,
    series_promise: series.description,
    topic: brief.topic,
    angle: brief.angle,
    claim: brief.claim,
    twist: brief.twist,
  });

  return llm.complete({
    stage: "angles",
    tier: "strong",
    system: parts.system,
    user: parts.user,
    schema: AngleVerdictSchema,
    temperature: 0.3,
    mockKey: "angles",
    mockOverride: { keep: true, reason: "mock: single concrete promise", sharper_angle: brief.angle },
  });
}
