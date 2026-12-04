import { all, get, nowIso, run } from "../core/db.ts";
import { loadNiche, loadEngineConfig } from "../core/config.ts";
import { promptParts, formatList } from "../core/prompts.ts";
import { BriefBatchSchema, HookExtractionSchema, type Brief } from "../core/schemas.ts";
import type { LlmClient } from "../core/llm.ts";
import { researchOutliers } from "./research.ts";
import { allocateArms } from "./bandit.ts";
import { normalizeText, textOverlap } from "../qc/similarity.ts";
import { log } from "../core/logger.ts";
import { dateInTz } from "../publish/slots.ts";

const MOCK_TOPICS = [
  ["why fibre optic glass traps light", "how noise cancelling headphones work", "why ice floats on water"],
  ["the number of calls in one fibre", "how much water a cloud holds", "the distance light travels in a second"],
  ["the myth that glass is a slow liquid", "the myth that lightning never strikes twice", "the myth that the tongue has taste zones"],
  ["what happens in the first second of a lightning strike", "what happens when a plane loses cabin pressure", "what happens inside a microwave in the first second"],
  ["why a mirror flips left and right", "why the sky is blue", "why salt melts ice"],
];

function mockBrief(seriesId: string, index: number): Brief {
  const pool = MOCK_TOPICS[index % MOCK_TOPICS.length]!;
  const topic = pool[index % pool.length]!;
  return {
    series_id: seriesId,
    topic,
    angle: `One hidden mechanism explains ${topic} in under forty seconds.`,
    claim: `${topic} depends on a measurable physical effect.`,
    twist: `Most explanations leave out the boundary where the effect happens.`,
    emotion: ["curiosity", "surprise", "awe"][index % 3]!,
    hook_type: (["Question", "Shock-number", "Myth", "Scenario", "Reveal"] as const)[index % 5]!,
    source_seeds: ["https://en.wikipedia.org/wiki/Optics", `${topic} explained primary source`],
    why_original: `We work the numbers for ${topic} and compare two measured values.`,
  };
}

export type PlanResult = { outliers: number; hooks: number; briefs: number; week: string };

export async function planWeek(llm: LlmClient, mock: boolean, week = dateInTz(0)): Promise<PlanResult> {
  const niche = loadNiche();
  const outliers = await researchOutliers(week, mock);
  const lessons = all<{ text: string }>("SELECT text FROM lessons WHERE active = 1 ORDER BY confidence DESC LIMIT 12").map((row) => row.text);

  let hookCount = 0;
  const patterns: string[] = [];
  for (const outlier of outliers.slice(0, 40)) {
    if (!outlier.transcript) {
      patterns.push(`${outlier.title} (${outlier.multiple}x)`);
      continue;
    }
    const extraction = await llm.complete({
      stage: "hook_extraction",
      tier: "fast",
      system:
        "You extract opening-hook patterns from transcripts. Copy the mechanic, never the content. Return JSON only.",
      user: `Transcript opening: ${outlier.transcript}\nReturn JSON: { "hooks": [ { "first_sentence": "", "template": "", "hook_type": "Question", "mechanic": "" } ] }`,
      schema: HookExtractionSchema,
      temperature: 0.2,
      mockKey: "hook_extraction",
      mockOverride: { hooks: [{ first_sentence: outlier.title, template: outlier.title, hook_type: "Question", mechanic: "information gap" }] },
    });
    for (const hook of extraction.hooks) {
      const normalised = normalizeText(hook.template);
      const duplicate = get<{ id: number }>("SELECT id FROM hook_bank WHERE LOWER(template) = ?", hook.template.toLowerCase());
      if (duplicate) continue;
      run(
        `INSERT INTO hook_bank (template, hook_type, mechanic, source_url, source_views, source_multiple, transcript_excerpt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        hook.template.slice(0, 130),
        hook.hook_type,
        hook.mechanic,
        `https://www.youtube.com/watch?v=${outlier.videoId}`,
        outlier.views,
        outlier.multiple,
        outlier.transcript.slice(0, 300),
        nowIso(),
      );
      hookCount++;
      patterns.push(`${hook.template} [${hook.mechanic}] (${outlier.multiple}x)`);
      void normalised;
    }
  }

  const recentTopics = all<{ topic: string }>("SELECT topic FROM briefs ORDER BY id DESC LIMIT 60").map((row) => row.topic);
  const outlierText = outliers
    .slice(0, 25)
    .map((outlier) => `${outlier.title} — ${outlier.multiple}x median, tags: ${outlier.topicTags || "none"}`)
    .join("\n");

  const candidates: Brief[] = [];
  for (const series of niche.series) {
    const parts = promptParts("planner", {
      channel: loadEngineConfig().channel.name,
      niche: niche.niche.description,
      series_id: series.id,
      series_name: series.name,
      series_promise: series.description,
      outliers: outlierText || "(no outliers this week; use the niche definition)",
      hook_patterns: formatList(patterns.slice(0, 15)),
      lessons: formatList(lessons),
      blocked_topics: niche.blocked_topics.join(", "),
      recent_topics: formatList(recentTopics.slice(0, 40)),
      count: 14,
    });

    const response = await llm.complete({
      stage: "planner",
      tier: "strong",
      system: parts.system,
      user: parts.user,
      schema: BriefBatchSchema,
      temperature: 0.9,
      maxTokens: 3000,
      mockKey: "briefs",
      mockOverride: { briefs: Array.from({ length: 10 }, (_, index) => mockBrief(series.id, index)) },
    });

    for (const brief of response.briefs) {
      const blocked = niche.blocked_topics.some((topic) => normalizeText(brief.topic).includes(normalizeText(topic)));
      const sensitive = /(invest|diagnos|prescription|lawsuit|supplement|diet)/i.test(`${brief.topic} ${brief.claim}`);
      const repeat = recentTopics.some((topic) => textOverlap(topic, brief.topic) > 0.5);
      if (blocked || sensitive || repeat) continue;
      candidates.push({ ...brief, series_id: series.id });
    }
  }

  const target = 35;
  const arms = allocateArms(target);
  const bySeries = new Map<string, Brief[]>();
  for (const brief of candidates) bySeries.set(brief.series_id, [...(bySeries.get(brief.series_id) ?? []), brief]);

  const selected: { brief: Brief; slotDate: string; slotIndex: number }[] = [];
  const usedTopics = new Set<string>();
  let day = 0;
  for (let i = 0; i < target; i++) {
    const arm = arms[i]!;
    const pool = bySeries.get(arm.seriesId) ?? [];
    const brief = pool.find((candidate) => !usedTopics.has(candidate.topic)) ?? pool[0];
    if (!brief) continue;
    usedTopics.add(brief.topic);
    const slotIndex = i % 5;
    if (slotIndex === 0 && i > 0) day++;
    selected.push({ brief, slotDate: dateInTz(day + 1), slotIndex });
  }

  run("DELETE FROM briefs WHERE status = 'open'");
  for (const item of selected) {
    const arm = arms.find((candidate) => candidate.seriesId === item.brief.series_id);
    run(
      `INSERT INTO briefs (week, series_id, topic, angle, claim, twist, emotion, hook_type, structure_id,
         length_bucket, source_seeds, slot_date, slot_index, status, why_original)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      week,
      item.brief.series_id,
      item.brief.topic,
      item.brief.angle,
      item.brief.claim,
      item.brief.twist,
      item.brief.emotion,
      item.brief.hook_type,
      arm?.structureId ?? null,
      ["short", "mid", "long"][item.slotIndex % 3]!,
      JSON.stringify(item.brief.source_seeds),
      item.slotDate,
      item.slotIndex,
      item.brief.why_original,
    );
  }

  log.info({ week, outliers: outliers.length, hooks: hookCount, briefs: selected.length }, "planner finished");
  return { outliers: outliers.length, hooks: hookCount, briefs: selected.length, week };
}

export function openBriefs(limit: number) {
  return all<{ id: number; series_id: string; topic: string; set_date?: string }>(
    "SELECT id, series_id, topic FROM briefs WHERE status = 'open' ORDER BY slot_date, slot_index LIMIT ?",
    limit,
  );
}
