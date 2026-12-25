/**
 * Stage `facts` — build `facts.json`, the single source of truth for the video.
 *
 * The contract that makes every later stage safe: a claim enters the script only by
 * `factId`, and a claim only reaches `verified` if a real source backs it. So this stage
 * has exactly one job — never invent a citation.
 *
 * Three steps, and the cost of each is bounded and knowable up front:
 *   1. extract  — 1 `fast` call. The model proposes atomic, checkable claims. It does
 *                 NOT propose ids or sources; both are assigned here, so nothing can be
 *                 cited that does not exist.
 *   2. evidence — Tavily, ≤ `max_searches_per_video` queries, no LLM tokens.
 *   3. verdict  — 1 `fast` call, and only when evidence was actually retrieved. With no
 *                 search key or no hits, every claim is marked `uncertain` locally for
 *                 $0.00 rather than paying a model to guess.
 *
 * Step 3's conditional is the difference between a $0.00 offline run and a paid one that
 * produces the same answer: a model asked to verify unbacked claims can only say
 * "uncertain", and it charges for the privilege.
 */
import { config, tavilyKey } from "./config.ts";
import { chatStructured } from "./llm.ts";
import { log } from "./log.ts";
import { factsSchema, type Claim, type Facts, type Source } from "./schemas.ts";
import {
  artifactPath,
  budgetLine,
  estimateTokens,
  printPreflight,
  readArtifact,
  readFixture,
  validateFixture,
  writeStageArtifact,
  type StageOptions,
} from "./stage.ts";
import { z } from "zod";

/* ------------------------------------------------------------------- prompts */

const EXTRACT_SYSTEM = `You research an explainer video and return the atomic factual claims it can be built on.

A claim is ONE checkable assertion: a number, a date, a named mechanism, a cause and effect, a record.
Not a claim: opinions, framing, metaphors, rhetorical questions, or anything a viewer would call "obvious".

RULES
- 8 to 16 claims. Each must be worth a scene on its own.
- One idea per claim. If a sentence contains two facts, split it.
- State claims in the present tense, declaratively, as a narration line would say them.
- Put the exact figure in "numberOrDate" whenever the claim rests on one, verbatim
  (e.g. "70%", "since 1958", "2.54 cm"). Omit it for claims with no figure.
- Prefer claims that a curious adult would find surprising and that a careful writer
  could check. Skip trivia that needs no explanation.

Return JSON only:
{"claims":[{"statement":"...","numberOrDate":"..."}]}`;

const VERDICT_SYSTEM = `You grade factual claims against the web evidence supplied.

For EACH claim, choose one verdict:
- "verified"  — the evidence states it, or states something equivalent.
- "uncertain" — the evidence is silent, partial, or too weak to confirm.
- "rejected"  — the evidence contradicts it.

Judge numbers strictly. A claim that is directionally right but wrong in magnitude is
"uncertain", not "verified". Do not use outside knowledge: if the evidence does not say
it, it is not verified, however sure you are.

"sourceIds" lists which provided sources support the claim, by id. Use an empty list
when nothing supports it. Never invent a source id.

Return JSON only:
{"claims":[{"id":"f01","verdict":"verified","sourceIds":["src_1"]}]} — one entry per claim, same ids.`;

/* ------------------------------------------------------------------- Tavily */

export type SearchHit = { title: string; snippet: string; url: string };

/**
 * Tavily search. Returns [] on any problem rather than throwing: a search outage must
 * degrade the facts file to "uncertain", not kill a run that has already paid for step 1.
 */
export async function search(query: string, maxResults: number): Promise<SearchHit[]> {
  const key = tavilyKey();
  if (!key) return [];
  const cfg = config().research;
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        query,
        search_depth: "basic",
        max_results: maxResults,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(cfg.timeout_ms),
    });
    if (!res.ok) {
      log.warn(`facts: search HTTP ${res.status} — claims will stay uncertain`);
      return [];
    }
    const json = (await res.json()) as { results?: { title?: string; content?: string; url?: string }[] };
    return (json.results ?? [])
      .map((hit) => ({ title: (hit.title ?? "").trim(), snippet: (hit.content ?? "").replace(/\s+/g, " ").trim().slice(0, 600), url: (hit.url ?? "").trim() }))
      .filter((hit) => hit.url && /^https?:\/\//i.test(hit.url));
  } catch (error) {
    log.warn(`facts: search failed (${error instanceof Error ? error.message : String(error)}) — claims will stay uncertain`);
    return [];
  }
}

/* -------------------------------------------------------------- model shapes */

const extractSchema = z.object({
  claims: z
    .array(
      z.object({
        statement: z.string().min(12),
        numberOrDate: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

const verdictSchema = z.object({
  claims: z
    .array(
      z.object({
        id: z.string(),
        verdict: z.enum(["verified", "uncertain", "rejected"]),
        sourceIds: z.array(z.string()).default([]),
      }),
    )
    .min(1),
});

/* -------------------------------------------------------------------- stage */

export type FactsResult = { facts: Facts; searches: number; verified: number; artifact: string };

/** Assigns ids locally: `f01`, `f02`…, so the model cannot duplicate or skip one. */
function idFor(index: number): string {
  return `f${String(index + 1).padStart(2, "0")}`;
}

/** Packs retrieved hits into one evidence block, deduped by URL, numbered `src_n`. */
function toSources(hits: SearchHit[]): Source[] {
  const seen = new Map<string, Source>();
  for (const hit of hits) {
    if (seen.has(hit.url)) continue;
    seen.set(hit.url, { id: `src_${seen.size + 1}`, title: hit.title || hit.url, url: hit.url });
  }
  return [...seen.values()];
}

export async function buildFacts(episode: string, topic: string, options: StageOptions): Promise<FactsResult> {
  const file = artifactPath(episode, "facts.json");

  // Resume semantics: an existing valid artifact is reused unless --force.
  if (!options.force) {
    const existing = readArtifact<Facts>(file);
    if (existing) {
      const parsed = factsSchema.safeParse(existing);
      if (parsed.success) {
        log.info(`facts: reusing ${file} (${parsed.data.claims.length} claims) — pass --force to regenerate`);
        return { facts: parsed.data, searches: 0, verified: parsed.data.claims.filter((c) => c.verdict === "verified").length, artifact: file };
      }
      log.warn("facts: existing facts.json is invalid — regenerating");
    }
  }

  let facts: Facts;
  let searches = 0;

  if (options.mock) {
    log.step("facts: --mock, reading fixture, $0.00");
    facts = validateFixture(factsSchema, readFixture("facts"), "facts");
    facts = { ...facts, topic };
  } else {
    const budget = budgetLine(options.store, episode);
    const budgetOpts = { mock: false, episode, ...budget };

    /* ---- 1. extract -------------------------------------------------------- */
    const user = `Topic: ${topic}\n\nReturn the claims this video will be built on.`;
    printPreflight(
      { tier: "fast", stage: "facts", label: "facts.extract", tokensIn: estimateTokens(EXTRACT_SYSTEM, user), tokensOut: 1200 },
      budgetOpts,
    );
    const extracted = await chatStructured(
      { tier: "fast", episode, stage: "facts", system: EXTRACT_SYSTEM, user, schema: extractSchema, maxTokens: 1600, label: "facts.extract" },
      options.store,
    );
    const claims: Claim[] = extracted.data.claims.map((claim, index) => ({
      id: idFor(index),
      statement: claim.statement.trim(),
      // Set to uncertain until something proves otherwise. Defaulting to verified here
      // would make the whole file a lie the moment search is unavailable.
      verdict: "uncertain" as const,
      sourceIds: [],
      ...(claim.numberOrDate ? { numberOrDate: claim.numberOrDate.trim() } : {}),
    }));
    log.info(`facts: ${claims.length} claims extracted`);

    /* ---- 2. evidence ------------------------------------------------------- */
    const cfg = config().research;
    const key = tavilyKey();
    const allHits: SearchHit[] = [];
    if (!cfg.search_enabled) {
      log.info("facts: search disabled in config — claims will stay uncertain");
    } else if (!key) {
      log.warn("facts: no TAVILY_API_KEY/SEARCH_API_KEY — claims will stay uncertain (add a key to verify)");
    } else {
      // Budget: one query per claim up to max_searches_per_video, so cost and latency
      // stay flat regardless of how many claims were extracted.
      const queries = claims.slice(0, cfg.max_searches_per_video);
      for (const claim of queries) {
        const hits = await search(claim.statement, cfg.results_per_search);
        searches++;
        allHits.push(...hits);
        log.info(`facts: search ${searches}/${queries.length} "${claim.statement.slice(0, 48)}…" → ${hits.length} hit(s)`);
      }
    }
    const sources = toSources(allHits);

    /* ---- 3. verdicts ------------------------------------------------------- */
    if (!sources.length) {
      // No evidence means no paid verification: the only correct answer is "uncertain".
      log.info("facts: no sources retrieved — marking every claim uncertain (no LLM call)");
      facts = factsSchema.parse({ topic, sources: [], claims });
    } else {
      const evidence = claims
        .map((claim) => {
          const ids = sources.map((s) => s.id).join(", ");
          const lines = sources.map((s) => `  [${s.id}] ${s.title} — ${s.url}`).join("\n");
          return `${claim.id}: ${claim.statement}${claim.numberOrDate ? ` (${claim.numberOrDate})` : ""}\n  available sources: ${ids}\n${lines}`;
        })
        .join("\n\n");
      const verdictUser = `Claims:\n${claims.map((c) => `${c.id}: ${c.statement}`).join("\n")}\n\nEvidence:\n${evidence}`;
      printPreflight(
        { tier: "fast", stage: "facts", label: "facts.verdict", tokensIn: estimateTokens(VERDICT_SYSTEM, verdictUser), tokensOut: 800 },
        budgetOpts,
      );
      const verdicts = await chatStructured(
        { tier: "fast", episode, stage: "facts", system: VERDICT_SYSTEM, user: verdictUser, schema: verdictSchema, maxTokens: 1200, label: "facts.verdict" },
        options.store,
      );
      const byId = new Map(verdicts.data.claims.map((v) => [v.id, v]));
      const known = new Set(sources.map((s) => s.id));
      facts = factsSchema.parse({
        topic,
        sources,
        claims: claims.map((claim) => {
          const verdict = byId.get(claim.id);
          if (!verdict) return claim;
          // Drop any source id the model invented: citing a nonexistent source is worse
          // than citing none, and the schema would reject it anyway.
          const sourceIds = verdict.sourceIds.filter((id) => known.has(id));
          // A "verified" claim with no surviving citation is downgraded, not trusted:
          // the schema forbids it, and the honest reading is that nothing backed it.
          const resolved = verdict.verdict === "verified" && sourceIds.length === 0 ? "uncertain" : verdict.verdict;
          return { ...claim, verdict: resolved, sourceIds };
        }),
      });
    }
  }

  const written = writeStageArtifact(file, "facts", facts);
  const verified = written.claims.filter((claim) => claim.verdict === "verified").length;
  const rejected = written.claims.filter((claim) => claim.verdict === "rejected").length;
  log.ok(`facts: ${written.claims.length} claims · ${verified} verified · ${rejected} rejected · ${written.sources.length} source(s) → ${file}`);
  if (!written.sources.length) {
    log.warn("facts: no sources — the script stage will refuse to put any figure on screen as verified");
  }
  return { facts: written, searches, verified, artifact: file };
}
