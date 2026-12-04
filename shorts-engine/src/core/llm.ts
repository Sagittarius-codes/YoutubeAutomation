import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { FIXTURE_DIR, ROOT, loadEngineConfig } from "./config.ts";
import { recordCost } from "./ledger.ts";
import { log } from "./logger.ts";
import { retry } from "./retry.ts";
import { assertCanSpend } from "../orchestrator/budget.ts";

const FIREWORKS_URL = "https://api.fireworks.ai/inference/v1/chat/completions";

export function loadEnv(): void {
  if (process.env.FIREWORKS_API_KEY) return;
  // v2 owns shorts-engine/.env; the v1 .env one level up is a compatible fallback.
  for (const envFile of [path.join(ROOT, ".env"), path.resolve(ROOT, "..", ".env")]) {
    if (!existsSync(envFile)) continue;
    try {
      process.loadEnvFile(envFile);
    } catch {
      log.warn({ envFile }, "could not load .env");
    }
  }
  if (!process.env.FIREWORKS_API_KEY && process.env.LLM_API_KEY) {
    process.env.FIREWORKS_API_KEY = process.env.LLM_API_KEY;
  }
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) throw new Error("No JSON object in model output");
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

type CompleteArgs<T> = {
  stage: string;
  tier: "strong" | "fast";
  system: string;
  user: string;
  schema: z.ZodType<T>;
  videoId?: number | null;
  temperature?: number;
  maxTokens?: number;
  /** Fixture name (without .json) used in --mock mode. */
  mockKey?: string;
  /** Deterministic object used in --mock mode instead of a fixture. */
  mockOverride?: unknown;
};

const mockCursor = new Map<string, number>();

function loadFixture(key: string): unknown {
  const file = path.join(FIXTURE_DIR, `${key}.json`);
  if (!existsSync(file)) throw new Error(`Mock fixture missing: ${key}.json`);
  return JSON.parse(readFileSync(file, "utf8"));
}

export class LlmClient {
  constructor(public readonly mock = false) {}

  async complete<T>(args: CompleteArgs<T>): Promise<T> {
    const cfg = loadEngineConfig();

    if (this.mock) {
      const source = args.mockOverride ?? loadFixture(args.mockKey ?? args.stage);
      const index = mockCursor.get(args.mockKey ?? args.stage) ?? 0;
      const chosen = Array.isArray(source) ? source[index % source.length] : source;
      if (Array.isArray(source)) mockCursor.set(args.mockKey ?? args.stage, index + 1);
      recordCost({
        stage: args.stage,
        provider: "mock",
        model: "mock",
        usd: 0,
        mock: true,
        videoId: args.videoId ?? null,
      });
      return args.schema.parse(chosen);
    }

    const model = args.tier === "strong" ? cfg.models.strong : cfg.models.fast;
    const priceIn = args.tier === "strong" ? cfg.prices.strong_in_per_mtok : cfg.prices.fast_in_per_mtok;
    const priceOut = args.tier === "strong" ? cfg.prices.strong_out_per_mtok : cfg.prices.fast_out_per_mtok;
    assertCanSpend(0.02, args.stage);

    let messages: ChatMessage[] = [
      { role: "system", content: args.system },
      { role: "user", content: args.user },
    ];
    let lastRaw = "";

    for (let round = 0; round < 2; round++) {
      const raw = await retry(() => this.chat(model, messages, args.temperature ?? 0.7, args.maxTokens ?? 2000));
      lastRaw = raw.content;
      const usd = (raw.usageIn / 1_000_000) * priceIn + (raw.usageOut / 1_000_000) * priceOut;
      recordCost({
        stage: args.stage,
        provider: "fireworks",
        model,
        unitsIn: raw.usageIn,
        unitsOut: raw.usageOut,
        usd,
        videoId: args.videoId ?? null,
      });

      try {
        const parsed = args.schema.parse(extractJson(raw.content));
        return parsed;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.warn({ stage: args.stage, round, err: message }, "invalid model output");
        if (round === 1) {
          throw new Error(`Invalid ${args.stage} output after repair: ${message}. Raw: ${lastRaw.slice(0, 400)}`);
        }
        messages = [
          ...messages,
          { role: "assistant", content: raw.content },
          {
            role: "user",
            content: `That reply failed schema validation: ${message}\nReturn ONLY corrected JSON that matches the required schema.`,
          },
        ];
      }
    }
    throw new Error(`Invalid ${args.stage} output after repair`);
  }

  private async chat(model: string, messages: ChatMessage[], temperature: number, maxTokens: number) {
    const apiKey = process.env.FIREWORKS_API_KEY;
    if (!apiKey) throw new Error("FIREWORKS_API_KEY is not set (use --mock for offline runs)");
    const res = await fetch(FIREWORKS_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, temperature, max_tokens: Math.max(maxTokens, 4096), response_format: { type: "json_object" }, reasoning_effort: "low" }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Fireworks ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const message = json.choices?.[0]?.message;
    const content = message?.content ?? message?.reasoning_content ?? "";
    const usageIn = json.usage?.prompt_tokens ?? Math.ceil(messages.map((m) => m.content).join(" ").length / 4);
    const usageOut = json.usage?.completion_tokens ?? Math.ceil(content.length / 4);
    return { content, usageIn, usageOut };
  }
}

export function makeLlm(mock: boolean) {
  loadEnv();
  return new LlmClient(mock);
}
