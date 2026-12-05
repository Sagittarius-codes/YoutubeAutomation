import type { z } from "zod";
import { config, apiKey } from "./config.ts";
import { recordCost, spendForVideo, spendToday, spendTotal } from "./db.ts";

const URL = "https://api.fireworks.ai/inference/v1/chat/completions";

export type Tier = "strong" | "fast";

export class BudgetError extends Error {}

/** Tracks calls for the video currently being produced. */
let activeCode: string | null = null;
let callsThisVideo = 0;

export function beginVideo(code: string): void {
  activeCode = code;
  callsThisVideo = 0;
}

export function callsUsed(): number {
  return callsThisVideo;
}

function priceFor(tier: Tier, tokensIn: number, tokensOut: number): number {
  const p = config().prices;
  const inRate = tier === "strong" ? p.strong_in_per_mtok : p.fast_in_per_mtok;
  const outRate = tier === "strong" ? p.strong_out_per_mtok : p.fast_out_per_mtok;
  return (tokensIn / 1_000_000) * inRate + (tokensOut / 1_000_000) * outRate;
}

function guard(): void {
  const cfg = config();
  if (callsThisVideo >= cfg.budget.max_llm_calls_per_video) {
    throw new BudgetError(
      `LLM call cap reached for this video (${cfg.budget.max_llm_calls_per_video}). Refusing to continue — the v2 retry storm is what cost a dollar a video.`,
    );
  }
  if (activeCode) {
    const spent = spendForVideo(activeCode).usd;
    if (spent >= cfg.budget.max_usd_per_video) {
      throw new BudgetError(`Per-video spend cap reached ($${spent.toFixed(4)} >= $${cfg.budget.max_usd_per_video}).`);
    }
  }
  const today = spendToday();
  if (today >= cfg.budget.daily_cap_usd) {
    throw new BudgetError(`Daily cap reached ($${today.toFixed(4)} >= $${cfg.budget.daily_cap_usd}).`);
  }
  const total = spendTotal();
  if (total >= cfg.budget.credits_usd) {
    throw new BudgetError(`Credit budget exhausted ($${total.toFixed(4)} >= $${cfg.budget.credits_usd}).`);
  }
}

type ChatResponse = {
  choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

async function rawCall(tier: Tier, system: string, user: string, maxTokens: number): Promise<{ content: string; tokensIn: number; tokensOut: number }> {
  guard();
  const model = config().models[tier];
  const res = await fetch(URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey()}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.7,
      max_tokens: Math.max(maxTokens, 1024),
      // Kimi/GLM reason before answering; low effort keeps latency and cost down
      // while still producing valid JSON on the first try.
      reasoning_effort: "low",
      response_format: { type: "json_object" },
    }),
  });
  callsThisVideo++;
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Fireworks ${res.status}: ${body.slice(0, 400)}`);
  }
  const json = (await res.json()) as ChatResponse;
  const message = json.choices?.[0]?.message;
  const content = message?.content ?? message?.reasoning_content ?? "";
  const tokensIn = json.usage?.prompt_tokens ?? Math.ceil((system.length + user.length) / 4);
  const tokensOut = json.usage?.completion_tokens ?? Math.ceil(content.length / 4);
  const usd = priceFor(tier, tokensIn, tokensOut);
  recordCost({ code: activeCode, stage: tier === "strong" ? "script" : "fast", provider: "fireworks", model, tokensIn, tokensOut, usd });
  return { content, tokensIn, tokensOut };
}

/** Extracts the first JSON object from a reply that may include prose or fences. */
function extractJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  return candidate.slice(start, end + 1);
}

export type ChatOptions<T> = {
  tier: Tier;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  maxTokens?: number;
  label: string;
};

/**
 * One call, one schema, at most one repair.
 *
 * v2's cost blowup came from re-running whole stages. Here a failed parse gets exactly
 * one corrective retry with the validation error quoted back, then the pipeline stops
 * with a clear message instead of looping.
 */
export async function chatJSON<T>(options: ChatOptions<T>): Promise<T> {
  const first = await rawCall(options.tier, options.system, options.user, options.maxTokens ?? 2048);
  const firstJson = extractJson(first.content);
  if (firstJson) {
    const parsed = options.schema.safeParse(safeParse(firstJson));
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ").slice(0, 500);
    const repair = await rawCall(
      options.tier,
      options.system,
      `${options.user}\n\n---\nYour previous reply failed schema validation:\n${issue}\n\nReply again with ONLY corrected JSON matching the schema.`,
      options.maxTokens ?? 2048,
    );
    const repairJson = extractJson(repair.content);
    if (repairJson) {
      const second = options.schema.safeParse(safeParse(repairJson));
      if (second.success) return second.data;
      throw new Error(`${options.label}: schema invalid after one repair — ${second.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300)}`);
    }
    throw new Error(`${options.label}: repair reply contained no JSON`);
  }
  throw new Error(`${options.label}: reply contained no JSON object`);
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
