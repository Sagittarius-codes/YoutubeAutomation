/**
 * Tiered, OpenAI-compatible LLM client with hard budget guards and ZERO paid retries.
 *
 * Three rules, each of which is a bug from v2/v3 that must not come back:
 *
 * 1. Budget state is read from SQLite on every call (`spendForEpisode`, `spendToday`,
 *    `spendTotal`). Nothing is cached in a module variable, so a crash cannot refund cap.
 * 2. A schema-invalid reply is a HALT, not a repair call. v3 allowed one paid repair
 *    retry; v4's contract is "harness the prompt, validate locally, and stop". Retrying
 *    a bad generation usually reproduces the same bad generation at full price.
 * 3. Only transport failures that consumed zero tokens (429/5xx, socket resets) are
 *    retried, with exponential backoff — those are free.
 *
 * `reasoning_content` is deliberately never used as the answer. GLM/Kimi models put
 * chain-of-thought there; parsing it as JSON was v3's "reply contained no JSON" bug.
 */
import { apiKey, config, llmBaseUrl } from "./config.ts";
import { store, type Store } from "./db.ts";
import { log } from "./log.ts";
import { formatIssues, StageValidationError } from "./schemas.ts";
import type { z } from "zod";

export type Tier = "strong" | "fast";

export class BudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetError";
  }
  /** Kept as a plain string so the CLI can tell a cap stop (safe to resume) from a crash. */
}

export class LlmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmError";
  }
}

export type BudgetSnapshot = {
  episodeUsd: number;
  episodeCalls: number;
  todayUsd: number;
  totalUsd: number;
  caps: { maxUsdPerEpisode: number; dailyUsd: number; creditsUsd: number; maxCallsPerEpisode: number };
};

export function budgetSnapshot(episode: string | null, database: Store = store()): BudgetSnapshot {
  const cfg = config().budget;
  const perEpisode = episode ? database.spendForEpisode(episode) : { usd: 0, calls: 0 };
  return {
    episodeUsd: perEpisode.usd,
    episodeCalls: perEpisode.calls,
    todayUsd: database.spendToday(),
    totalUsd: database.spendTotal(),
    caps: {
      maxUsdPerEpisode: cfg.max_usd_per_video,
      dailyUsd: cfg.daily_cap_usd,
      creditsUsd: cfg.credits_usd,
      maxCallsPerEpisode: cfg.max_llm_calls_per_video,
    },
  };
}

/**
 * Throws BudgetError before a call would cross any persisted cap.
 *
 * Runs before every request, including transport retries, so a backoff loop cannot walk
 * past a cap while it waits.
 */
export function guardBudget(episode: string | null, database: Store = store()): BudgetSnapshot {
  const state = budgetSnapshot(episode, database);
  const { caps } = state;
  if (episode && state.episodeCalls >= caps.maxCallsPerEpisode) {
    throw new BudgetError(
      `${episode}: LLM call cap reached (${state.episodeCalls}/${caps.maxCallsPerEpisode}). Not calling again — raise max_llm_calls_per_video in config.yaml only if the extra call is worth the spend.`,
    );
  }
  if (episode && state.episodeUsd >= caps.maxUsdPerEpisode) {
    throw new BudgetError(`${episode}: per-video cap reached ($${state.episodeUsd.toFixed(4)} >= $${caps.maxUsdPerEpisode}).`);
  }
  if (state.todayUsd >= caps.dailyUsd) {
    throw new BudgetError(`Daily cap reached ($${state.todayUsd.toFixed(4)} >= $${caps.dailyUsd}). Resumes tomorrow.`);
  }
  if (state.totalUsd >= caps.creditsUsd) {
    throw new BudgetError(`Credit budget exhausted ($${state.totalUsd.toFixed(4)} >= $${caps.creditsUsd}).`);
  }
  return state;
}

export function priceFor(tier: Tier, tokensIn: number, tokensOut: number): number {
  const prices = config().prices;
  const inRate = tier === "strong" ? prices.strong_in_per_mtok : prices.fast_in_per_mtok;
  const outRate = tier === "strong" ? prices.strong_out_per_mtok : prices.fast_out_per_mtok;
  return (tokensIn / 1_000_000) * inRate + (tokensOut / 1_000_000) * outRate;
}

/** Pre-flight estimate, printed before any real (non-mock) call. */
export function estimateUsd(tier: Tier, tokensIn: number, tokensOut: number): number {
  return priceFor(tier, tokensIn, tokensOut);
}

export type ChatRequest = {
  tier: Tier;
  /** Episode this call belongs to, or null for diagnostics (doctor). Null skips per-video caps. */
  episode: string | null;
  stage: string;
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  /** `json_object` asks the provider for JSON mode; omit for free-form prose. */
  json?: boolean;
};

export type ChatResult = {
  content: string;
  tokensIn: number;
  tokensOut: number;
  usd: number;
  model: string;
};

type ChatResponse = {
  choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One request, with free-only retries.
 *
 * A 4xx other than 429 is a caller bug (bad model name, bad key, oversized context) and
 * throws immediately: retrying it burns wall-clock, never tokens, and hides the message.
 */
async function postOnce(request: ChatRequest, model: string, key: string): Promise<ChatResponse> {
  const cfg = config().llm;
  const res = await fetch(llmBaseUrl(), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      temperature: request.temperature ?? 0.7,
      max_tokens: Math.max(request.maxTokens ?? 2048, 256),
      ...(request.json === false ? {} : { response_format: { type: "json_object" } }),
    }),
    signal: AbortSignal.timeout(cfg.timeout_ms),
  });

  if (res.ok) return (await res.json()) as ChatResponse;

  const body = (await res.text()).slice(0, 600);
  const error = Object.assign(new Error(`LLM HTTP ${res.status}: ${body}`), { status: res.status });
  throw error;
}

function isTransient(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  const cfg = config().llm;
  if (typeof status === "number") return cfg.transient_statuses.includes(status);
  // Node's fetch reports DNS/TCP resets as TypeError("fetch failed"); those cost no tokens.
  const message = error instanceof Error ? error.message : String(error);
  return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(message);
}

export async function chat(request: ChatRequest, database: Store = store()): Promise<ChatResult> {
  const key = apiKey();
  if (!key) throw new LlmError("No API key: set FIREWORKS_API_KEY or LLM_API_KEY in the repo-root .env");
  const cfg = config();
  const model = cfg.models[request.tier];
  const attempts = cfg.llm.transient_attempts;

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    // Re-checked every attempt: a backoff loop must not outlive its cap.
    guardBudget(request.episode, database);
    try {
      const json = await postOnce(request, model, key);
      const message = json.choices?.[0]?.message;
      // Only `content` is the answer. `reasoning_content` is scratchpad, never JSON.
      const content = message?.content ?? "";
      if (!content.trim()) {
        throw new LlmError(`${request.stage}: provider returned an empty message (finish_reason may be length — raise maxTokens)`);
      }
      const tokensIn = json.usage?.prompt_tokens ?? Math.ceil((request.system.length + request.user.length) / 4);
      const tokensOut = json.usage?.completion_tokens ?? Math.ceil(content.length / 4);
      const usd = priceFor(request.tier, tokensIn, tokensOut);
      database.recordCost({
        episode: request.episode,
        stage: request.stage,
        provider: new URL(llmBaseUrl()).host,
        model,
        tokensIn,
        tokensOut,
        usd,
      });
      return { content, tokensIn, tokensOut, usd, model };
    } catch (error) {
      lastError = error;
      if (error instanceof BudgetError || error instanceof LlmError) throw error;
      if (!isTransient(error) || attempt === attempts) throw error;
      const delay = 1000 * 2 ** (attempt - 1);
      log.warn(`${request.stage}: transient failure (${error instanceof Error ? error.message.slice(0, 120) : String(error)}) — retrying in ${delay}ms (attempt ${attempt + 1}/${attempts})`);
      await sleep(delay);
    }
  }
  throw lastError instanceof Error ? lastError : new LlmError(String(lastError));
}

/**
 * Extracts the first JSON object from a reply that may include prose or a code fence.
 * Returns `undefined` rather than throwing so the caller's halt message can be specific.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export type StructuredRequest<T> = Omit<ChatRequest, "json"> & { schema: z.ZodType<T>; label?: string };

/**
 * One call, one schema, no repair retry.
 *
 * On a schema miss this throws StageValidationError naming the exact fields, which the
 * stage loop turns into a `failed.json` halt. That is intentional: a paid repair call is
 * the cheapest-looking and most expensive habit in an LLM pipeline.
 */
export async function chatStructured<T>(request: StructuredRequest<T>, database: Store = store()): Promise<{ data: T; usd: number; model: string }> {
  const result = await chat({ ...request, json: true }, database);
  const label = request.label ?? request.stage;
  const json = extractJson(result.content);
  if (json === undefined) {
    throw new StageValidationError(label, [`reply contained no JSON object; first 200 chars: ${result.content.slice(0, 200)}`]);
  }
  const parsed = request.schema.safeParse(json);
  if (!parsed.success) throw new StageValidationError(label, formatIssues(parsed.error));
  return { data: parsed.data, usd: result.usd, model: result.model };
}
