import type { LlmClient } from "../core/llm.ts";
import { promptParts } from "../core/prompts.ts";
import { ClaimsResponseSchema, type ClaimsResponse } from "../core/schemas.ts";

export async function extractClaims(llm: LlmClient, lines: string[]): Promise<ClaimsResponse> {
  const numbered = lines.map((line, index) => `${index}: ${line}`).join("\n");
  const parts = promptParts("claims", { numbered_lines: numbered });

  const response = await llm.complete({
    stage: "claims",
    tier: "fast",
    system: parts.system,
    user: parts.user,
    schema: ClaimsResponseSchema,
    temperature: 0.1,
    mockKey: "claims",
    mockOverride: {
      claims: (() => {
        const candidates = lines.map((line, index) => ({ line, index })).filter((item) => item.index > 0);
        const pool = candidates.filter((item) => /\d/.test(item.line));
        const chosen = (pool.length ? pool : candidates.length ? candidates : [{ line: lines[0] ?? "", index: 0 }]).slice(0, 3);
        return chosen.map((item) => ({ line_index: item.index, text: item.line }));
      })(),
    },
  });

  const valid = response.claims.filter((claim) => claim.line_index >= 0 && claim.line_index < lines.length);
  if (!valid.length) {
    return { claims: [{ line_index: Math.min(1, lines.length - 1), text: lines[Math.min(1, lines.length - 1)] ?? "" }] };
  }
  return { claims: valid };
}
