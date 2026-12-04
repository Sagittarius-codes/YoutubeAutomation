import { run } from "../core/db.ts";
import type { LlmClient } from "../core/llm.ts";
import { promptParts } from "../core/prompts.ts";
import { VerdictResponseSchema } from "../core/schemas.ts";
import { evidenceBlock, searchQuery, groupClaims, searchCreditsRemaining, searchCreditsLow, type Source } from "./search.ts";
import { log } from "../core/logger.ts";
import { extractClaims } from "./claims.ts";

export type ClaimVerdict = {
  lineIndex: number;
  claim: string;
  verdict: "supported" | "unsupported" | "contradicted" | "overstated";
  severity: "minor" | "major";
  evidenceUrl: string;
  passage: string;
  corrected: string;
};

export type FactcheckResult = {
  ok: boolean;
  verdicts: ClaimVerdict[];
  sources: { title: string; url: string }[];
  majorLines: number[];
};

export async function runFactcheck(
  llm: LlmClient,
  videoId: number,
  lines: string[],
  mock: boolean,
): Promise<FactcheckResult> {
  const extracted = await extractClaims(llm, lines);
  const verdicts: ClaimVerdict[] = [];
  const allSources: Source[] = [];
  let searchFailed = searchCreditsLow();
  if (searchFailed) log.warn({ remaining: searchCreditsRemaining() }, "search credits low; videos queued in SCRIPTED");

  // Group related claims into fewer queries.
  const groups = groupClaims(extracted.claims.map((c) => c.text));
  const sourcesByClaim = new Map<string, Source[]>();
  if (!mock) {
    for (const group of groups) {
      const query = group.join(" ; ");
      const sources = await searchQuery(query);
      for (const text of group) sourcesByClaim.set(text, sources);
    }
  }

  for (const claim of extracted.claims) {
    const sources = mock
      ? [
          {
            title: "Reference entry",
            url: "https://www.example-university.edu/reference",
            snippet: `Passage supporting: ${claim.text}`,
            text: `A standards body reports the quantity described in the claim, consistent with: ${claim.text}`,
            provider: "mock",
          },
        ]
      : (sourcesByClaim.get(claim.text) ?? await searchQuery(claim.text));
    if (!sources.length) searchFailed = true;
    if (!mock && searchCreditsLow()) {
      searchFailed = true;
      log.warn({ remaining: searchCreditsRemaining() }, "search credits low; video stays SCRIPTED");
    }
    allSources.push(...sources);

    if (!sources.length) {
      verdicts.push({
        lineIndex: claim.line_index,
        claim: claim.text,
        verdict: "unsupported",
        severity: "major",
        evidenceUrl: "",
        passage: "",
        corrected: "",
      });
      continue;
    }

    const parts = promptParts("verdict", {
      line_index: claim.line_index,
      claim: claim.text,
      line: lines[claim.line_index] ?? "",
      evidence: evidenceBlock(sources),
    });

    const response = await llm.complete({
      stage: "verdict",
      tier: "strong",
      system: parts.system,
      user: parts.user,
      schema: VerdictResponseSchema,
      temperature: 0.1,
      mockKey: "verdicts",
      mockOverride: {
        verdicts: [
          {
            line_index: claim.line_index,
            claim: claim.text,
            verdict: "supported",
            severity: "minor",
            evidence_url: sources[0]?.url ?? "",
            passage: (sources[0]?.text ?? sources[0]?.snippet ?? "").slice(0, 240),
            corrected: "",
          },
        ],
      },
    });

    for (const item of response.verdicts) {
      const supportedUrl = sources.some((source) => source.url === item.evidence_url);
      const verdict = item.verdict === "supported" && !item.evidence_url ? "unsupported" : item.verdict;
      verdicts.push({
        lineIndex: item.line_index,
        claim: item.claim,
        verdict,
        severity: item.severity,
        evidenceUrl: supportedUrl ? item.evidence_url : (item.evidence_url || sources[0]?.url || ""),
        passage: item.passage,
        corrected: item.corrected,
      });
    }
  }

  run("DELETE FROM claims WHERE video_id = ?", videoId);
  for (const verdict of verdicts) {
    run(
      `INSERT INTO claims (video_id, line_index, text, verdict, evidence_json, severity)
       VALUES (?, ?, ?, ?, ?, ?)`,
      videoId,
      verdict.lineIndex,
      verdict.claim,
      verdict.verdict,
      JSON.stringify({ url: verdict.evidenceUrl, passage: verdict.passage, corrected: verdict.corrected }),
      verdict.severity,
    );
  }

  const majorLines = [...new Set(verdicts.filter((v) => v.verdict !== "supported" && v.severity === "major").map((v) => v.lineIndex))];
  // A failed search never counts as fact-checked.
  const ok = !searchFailed && majorLines.length === 0 && verdicts.every((v) => v.verdict === "supported");

  return {
    ok,
    verdicts,
    sources: [...new Map(allSources.map((source) => [source.url, { title: source.title, url: source.url }])).values()],
    majorLines,
  };
}
