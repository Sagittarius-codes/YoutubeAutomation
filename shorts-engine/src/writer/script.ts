import { loadNiche, seriesById } from "../core/config.ts";
import type { LlmClient } from "../core/llm.ts";
import { formatList, promptParts } from "../core/prompts.ts";
import { ScriptResponseSchema, type Brief, type ScriptResponse } from "../core/schemas.ts";
import { beatPlan, budgetFor, structureFor, type LengthBucket } from "./structures.ts";

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function totalWords(lines: string[]): number {
  return lines.reduce((sum, line) => sum + wordCount(line), 0);
}

export type ScriptContext = {
  brief: Brief;
  hook: string;
  structureId: string;
  bucket: LengthBucket;
  lessons: string[];
  /** 0 on the first attempt, 1+ when the writer must take a different angle. */
  variant?: number;
};

export async function writeScript(llm: LlmClient, ctx: ScriptContext): Promise<ScriptResponse> {
  const series = seriesById(ctx.brief.series_id);
  const niche = loadNiche();
  const structure = structureFor(ctx.structureId);
  const budget = budgetFor(ctx.bucket);
  const plan = beatPlan(ctx.structureId);
  const beatsText = plan.map((beat) => `${beat.name} (~${beat.words} words)`).join("\n");
  const [lineMin, lineMax] = [Math.max(4, Math.round(budget.minWords / 12)), Math.round(budget.maxWords / 7)];

  const parts = promptParts("script", {
    channel: loadNiche().niche.id,
    series_name: series.name,
    series_promise: series.description,
    topic: ctx.brief.topic,
    angle: ctx.brief.angle,
    claim: ctx.brief.claim,
    twist: ctx.brief.twist,
    hook: ctx.hook,
    structure_id: structure.id,
    structure_name: structure.name,
    structure_promise: structure.promise,
    beats: beatsText,
    length_bucket: ctx.bucket,
    word_min: budget.minWords,
    word_max: budget.maxWords,
    line_min: lineMin,
    line_max: lineMax,
    lessons: formatList(ctx.lessons),
    banned_phrases: niche.banned_phrases.join(", "),
  });

  const response = await llm.complete({
    stage: "script",
    tier: "strong",
    system: parts.system,
    user: parts.user,
    schema: ScriptResponseSchema,
    temperature: 0.85,
    maxTokens: 1600,
    mockKey: "script",
    mockOverride: mockScript(ctx),
  });

  return normalizeScript(response, plan.map((beat) => beat.name), ctx.hook, budget.maxWords);
}

export function normalizeScript(
  script: ScriptResponse,
  beatNames: string[],
  hook: string,
  maxWords: number,
): ScriptResponse {
  const lines = [...script.lines];
  if (lines.length) lines[0] = hook;
  const beats = beatNames.map((name, index) => script.beats[index] ?? name).slice(0, lines.length);
  while (beats.length < lines.length) beats.push(beatNames[beats.length % beatNames.length] ?? "beat");

  let words = totalWords(lines);
  while (words > maxWords && lines.length > beatNames.length) {
    const removed = lines.pop()!;
    beats.pop();
    words -= wordCount(removed);
  }

  return { ...script, lines, beats };
}

/** Deterministic, structure-faithful script used by --mock runs. */
export function mockScript(ctx: ScriptContext): ScriptResponse {
  const plan = beatPlan(ctx.structureId);
  const budget = budgetFor(ctx.bucket);
  const target = Math.round((budget.minWords + budget.maxWords) / 2);
  const perBeat = Math.max(5, Math.round(target / plan.length));
  const noun = ctx.brief.topic.split(/\s+/).slice(-1)[0] ?? "thing";
  const number = 16000;
  const topicSeed = [...ctx.brief.topic].reduce((sum, char) => sum + char.charCodeAt(0), 0) + (ctx.variant ?? 0) * 7;

  const bank: Record<string, string[]> = {
    hook: [ctx.hook],
    stakes: [`The number hides inside every ${noun} you use`],
    escalate: [`At this scale ${number} copies fit in one second`, `One mistake here costs a whole city`, `The margin is thinner than a human hair`],
    interrupt: [`Except the glass is not what guides the light`],
    mechanism: [`Engineers split the glass into a core and a cladding`, `The boundary bends light back towards the centre`],
    payoff: [`That single angle traps the light for a hundred kilometres`],
    twist: [`The signal fails long before the glass does`],
    loop: [`Which means the ${noun} in your pocket is already talking`],
    evidence: [`A standards lab measured the effect in nineteen eighty one`, `Two independent teams repeated the measurement`],
    crack: [`The popular version leaves out the angle`],
    truth: [`The angle is what keeps the light inside the core`],
    "why it matters": [`Every undersea cable depends on that same boundary`],
    "number drop": [`Sixteen thousand calls ride one strand of glass`],
    "scale comparison": [`That is a hundred times a copper pair`, `Laid end to end the strand reaches the moon`, `The whole internet fits in a few thousand of them`],
    "where it comes from": [`Telecom engineers measured it across a single mode fibre`],
    "what it means": [`One cable replaces a trunk of copper the width of a road`],
    "callback to the number": [`Sixteen thousand calls, one hair of glass`],
    "t+1 event": [`Within a second the first packet reaches the splitter`],
    "t+2 event": [`Two seconds later the route recalculates around a fault`],
    "the point of no return": [`The amplifier fires and the signal can no longer stop`],
    outcome: [`Forty milliseconds later your voice arrives intact`],
    "question 1": [`Why does light stay inside a glass thread`],
    "partial answer": [`Because the core bends it back at a shallow angle`],
    "question 2": [`But what happens when the angle is too steep`],
    "question 3": [`And why does the signal fade anyway`],
    "final answer": [`Scattering, not leaking, sets the real limit`],
  };

  const lines = plan.map((beat, index) => {
    const options = bank[beat.name] ?? [`One more detail about the ${noun} matters here`];
    // Different topics and retry variants pick different lines, so mock scripts are not clones.
    const base = options[(topicSeed + index) % options.length]!;
    return index === 0 ? ctx.hook : fitWords(base, perBeat);
  });

  return {
    lines,
    beats: plan.map((beat) => beat.name),
    title_question: `Why does ${ctx.brief.topic} work?`,
    originality_note: `Worked comparison: ${number} calls per strand, derived from the cited capacity figure.`,
    sources_hint: ctx.brief.source_seeds,
  };
}

const QUALIFIERS = [
  "in ordinary conditions",
  "at room temperature",
  "under a microscope",
  "in a single second",
  "on a normal day",
  "by a wide margin",
  "according to the standard",
];

function fitWords(base: string, target: number): string {
  const words = base.replace(/[.]$/, "").split(/\s+/);
  let q = 0;
  while (words.length < target - 2) {
    words.push(...QUALIFIERS[q % QUALIFIERS.length]!.split(" "));
    q++;
  }
  return `${words.slice(0, Math.max(5, target)).join(" ")}.`;
}
