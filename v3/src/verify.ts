import { loadEnv } from "./config.ts";
import { chatJSON } from "./llm.ts";
import { ClaimsSchema, VerdictsSchema, type Claim, type Script, type Verdict } from "./schemas.ts";
import { log } from "./log.ts";

const CLAIMS_SYSTEM = `You extract factual claims from a Shorts script so they can be checked.

A claim is a specific, checkable assertion of fact: a number, a date, a name, a cause-and-effect, a record.
Not a claim: opinions, rhetorical questions, metaphors, obvious framing.

Mark severity "major" only if the video's whole point collapses when the claim is false. Everything else is "minor".

Return JSON only: {"claims":[{"line_index":0,"claim":"...","severity":"major|minor"}]}`;

const VERDICT_SYSTEM = `You verify factual claims against the evidence provided.

For EACH claim, decide:
- "supported": the evidence states it.
- "overstated": directionally right but the evidence is weaker or different in magnitude.
- "unsupported": the evidence contradicts it, or nothing supports it.
- "unverifiable": no evidence either way.

When overstated, write "corrected": a rewrite of the claim that the evidence does support, phrased for spoken narration.
The correction replaces the line in the script, so it must still sound like the line it replaces: same tense and
person, roughly the same length (within about 20%), and the same energy. Correct the fact, not the writing —
"In Germany, red and yellow light up together before green" is a correction; "Traffic lights in some Central
European countries display a red-plus-yellow phase prior to green" is a rewrite that kills the voice. Never
introduce a number, name or date the evidence does not state.
Be strict about numbers, but do not reject a claim merely because the evidence is phrased differently.

Return JSON only: {"verdicts":[{"line_index":0,"verdict":"supported","corrected":"","note":""}]} — one entry per claim, in order.`;

export type SearchHit = { title: string; snippet: string; url: string };

/**
 * Tavily search, bounded to a handful of queries per video.
 *
 * v2 called the search API per claim and re-ran the whole factcheck stage on failure.
 * Here every claim shares one small evidence set, capped at 3 queries.
 */
export async function search(query: string, maxResults = 4): Promise<SearchHit[]> {
  loadEnv();
  const key = process.env.TAVILY_API_KEY ?? process.env.SEARCH_API_KEY;
  if (!key) {
    log.warn("verify: no TAVILY_API_KEY/SEARCH_API_KEY — claims will be marked unverifiable");
    return [];
  }
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        query,
        search_depth: "basic",
        max_results: maxResults,
        include_answer: false,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      log.warn(`verify: search failed ${res.status}`);
      return [];
    }
    const json = (await res.json()) as { results?: { title?: string; content?: string; url?: string }[] };
    return (json.results ?? []).map((item) => ({
      title: item.title ?? "",
      snippet: (item.content ?? "").slice(0, 700),
      url: item.url ?? "",
    }));
  } catch (error) {
    log.warn(`verify: search error ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

export type VerifyResult = {
  script: Script;
  claims: Claim[];
  verdicts: Verdict[];
  searches: number;
  changed: boolean;
  blocking: Claim[];
};

/**
 * The bounded fact-check: extract (1 call) → search (≤3) → verdict all claims (1 call)
 * → apply corrections once. No stage-level retry.
 */
export async function verifyScript(script: Script, title: string): Promise<VerifyResult> {
  const rendered = script.lines.map((line, index) => `${index}: ${line.text}`).join("\n");

  const claimsResult = await chatJSON({
    tier: "fast",
    system: CLAIMS_SYSTEM,
    user: `Title: ${title}\n\nScript lines:\n${rendered}`,
    schema: ClaimsSchema,
    maxTokens: 900,
    label: "claims",
  });

  const claims = claimsResult.claims.filter((claim) => claim.line_index >= 0 && claim.line_index < script.lines.length);
  if (!claims.length) {
    log.info("verify: no checkable claims — nothing to search");
    return { script, claims: [], verdicts: [], searches: 0, changed: false, blocking: [] };
  }

  // Evidence budget: one query per claim up to 3, so cost and latency stay flat.
  const queries = claims.slice(0, 3);
  const evidence: string[] = [];
  let searches = 0;
  for (const claim of queries) {
    const hits = await search(claim.claim);
    searches++;
    if (!hits.length) continue;
    evidence.push(
      `Claim ${claim.line_index}: ${claim.claim}\n` + hits.map((hit) => `  - ${hit.title}: ${hit.snippet}`).join("\n"),
    );
  }

  const verdictsResult = await chatJSON({
    tier: "fast",
    system: VERDICT_SYSTEM,
    user: [
      `Claims:\n${claims.map((c) => `${c.line_index}: ${c.claim} (${c.severity})`).join("\n")}`,
      evidence.length ? `\nEvidence:\n${evidence.join("\n\n")}` : "\nNo evidence was retrieved for any claim.",
    ].join("\n"),
    schema: VerdictsSchema,
    maxTokens: 1200,
    label: "verdicts",
  });

  const verdicts = verdictsResult.verdicts;
  const byLine = new Map(verdicts.map((verdict) => [verdict.line_index, verdict]));
  const blocking = claims.filter((claim) => claim.severity === "major" && !isSupported(byLine.get(claim.line_index)));

  const lines = script.lines.map((line, index) => {
    const verdict = byLine.get(index);
    if (!verdict) return line;
    if (verdict.verdict === "overstated" && verdict.corrected.trim()) {
      return { ...line, text: verdict.corrected.trim() };
    }
    return line;
  });

  const changed = lines.some((line, index) => line.text !== script.lines[index]!.text);

  // Unsupported major claims are cut rather than retried. Losing a line is far cheaper
  // than the v2 loop, and a video with one fewer line still ships.
  const cutIndexes = new Set(blocking.filter((claim) => byLine.get(claim.line_index)?.verdict === "unsupported").map((c) => c.line_index));
  const finalLines = lines.filter((_, index) => !cutIndexes.has(index));

  log.info(
    `verify: ${claims.length} claims, ${verdicts.length} verdicts, ${searches} searches` +
      `${changed ? ", corrections applied" : ""}${cutIndexes.size ? `, ${cutIndexes.size} unsupported line(s) cut` : ""}`,
  );

  return {
    script: { ...script, lines: finalLines.length >= 6 ? finalLines : lines },
    claims,
    verdicts,
    searches,
    changed: changed || cutIndexes.size > 0,
    blocking: blocking.filter((claim) => byLine.get(claim.line_index)?.verdict !== "unsupported"),
  };
}

function isSupported(verdict: Verdict | undefined): boolean {
  return verdict?.verdict === "supported";
}
