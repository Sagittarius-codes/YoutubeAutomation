import { z } from "zod";
import type { LlmClient } from "../core/llm.ts";
import { promptParts, formatList } from "../core/prompts.ts";
import { loadNiche, seriesById } from "../core/config.ts";
import { HooksResponseSchema, type Brief, type HookVariant } from "../core/schemas.ts";
import { wordCount } from "../writer/script.ts";

export function hookTemplates(hookType: string): string[] {
  return [
    `${hookType}: name the impossible detail before naming the subject`,
    `${hookType}: put the viewer physically inside the scene in the first three words`,
    `${hookType}: state a number that cannot be true, then promise the mechanism`,
  ];
}

export async function writeHookVariants(
  llm: LlmClient,
  brief: Brief,
  lessons: string[],
): Promise<HookVariant[]> {
  const series = seriesById(brief.series_id);
  const niche = loadNiche();
  const parts = promptParts("hooks", {
    channel: loadNiche().niche.id,
    series_name: series.name,
    series_promise: series.description,
    topic: brief.topic,
    claim: brief.claim,
    twist: brief.twist,
    hook_type: brief.hook_type,
    hook_templates: formatList(hookTemplates(brief.hook_type)),
    lessons: formatList(lessons),
    banned_phrases: niche.banned_phrases.slice(0, 8).join(", "),
  });

  const response = await llm.complete({
    stage: "hooks",
    tier: "strong",
    system: parts.system,
    user: parts.user,
    schema: HooksResponseSchema,
    temperature: 0.9,
    mockKey: "hooks",
  });

  return response.hooks.map((hook) => ({
    ...hook,
    text: trimToWords(hook.text, 9),
  }));
}

/** Picks the strongest hook: judges all variants in one pairwise pass. */
export async function pickHook(llm: LlmClient, hooks: HookVariant[], brief: Brief): Promise<HookVariant> {
  if (hooks.length === 1) return hooks[0]!;
  const numbered = hooks.map((hook, i) => `${i + 1}. ${hook.text}`).join("\n");
  const result = await llm.complete({
    stage: "hook_judge",
    tier: "strong",
    system:
      "You pick the strongest opening line for a YouTube Short. Reward a concrete image, a gap opened under 3 seconds, and a line a stranger understands immediately. Return JSON only.",
    user: `Topic: ${brief.topic}\nClaim: ${brief.claim}\nVariants:\n${numbered}\nReturn JSON: { "winner": 0, "why": "" }`,
    schema: z.object({ winner: z.number().int(), why: z.string() }),
    temperature: 0.2,
    mockKey: "hook_judge",
    mockOverride: { winner: 0, why: "mock: first variant names the concrete object" },
  });
  return hooks[Math.max(0, Math.min(hooks.length - 1, result.winner))] ?? hooks[0]!;
}

export function trimToWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/);
  return words.length <= max ? text.trim() : words.slice(0, max).join(" ").replace(/[,;:]$/, "");
}

export function hookWordCount(hook: string): number {
  return wordCount(hook);
}
