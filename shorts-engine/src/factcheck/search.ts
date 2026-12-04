import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR } from "../core/config.ts";
import { loadEngineConfig } from "../core/config.ts";
import { log } from "../core/logger.ts";
import { fetchWithRetry, retry } from "../core/retry.ts";
import { contentHash } from "../assets/cache.ts";
import { recordCost } from "../core/ledger.ts";
import { get } from "../core/db.ts";

export type Source = { title: string; url: string; snippet: string; text: string; provider: string };

const TRUSTED = /(\.gov|\.edu|\.ac\.uk|wikipedia\.org|wikidata\.org|who\.int|nasa\.gov|nist\.gov|nature\.com|science\.org|ieee\.org|bbc\.co\.uk|reuters\.com)/i;

export interface SearchProvider {
  name: string;
  search(query: string): Promise<Source[]>;
}

function cacheFile(query: string) {
  const dir = path.join(CACHE_DIR, "search");
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${contentHash(query)}.json`);
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function pageText(url: string): Promise<string> {
  try {
    const res = await fetchWithRetry(url, { headers: { "user-agent": "LogicWeirdEngine/2.0 (fact-check)" } }, 2);
    if (!res.ok) return "";
    const html = await res.text();
    return stripHtml(html).slice(0, 6000);
  } catch {
    return "";
  }
}

class TavilyProvider implements SearchProvider {
  name = "tavily";
  constructor(private key?: string) {}
  async search(query: string): Promise<Source[]> {
    if (!this.key) return [];
    const cfg = loadEngineConfig();
    const depth = cfg.search?.depth ?? "basic";
    const res = await fetchWithRetry("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: this.key, query, max_results: 5, search_depth: depth, include_answer: false }),
    });
    if (!res.ok) throw new Error(`Tavily ${res.status}`);
    const json = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
    return (json.results ?? []).map((item) => ({
      title: item.title ?? "",
      url: item.url ?? "",
      snippet: item.content ?? "",
      text: item.content ?? "",
      provider: "tavily",
    }));
  }
}

class BraveProvider implements SearchProvider {
  name = "brave";
  constructor(private key?: string) {}
  async search(query: string): Promise<Source[]> {
    if (!this.key) return [];
    const res = await fetchWithRetry(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, {
      headers: { accept: "application/json", "x-subscription-token": this.key },
    });
    if (!res.ok) throw new Error(`Brave ${res.status}`);
    const json = (await res.json()) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
    return (json.web?.results ?? []).map((item) => ({
      title: item.title ?? "",
      url: item.url ?? "",
      snippet: item.description ?? "",
      text: item.description ?? "",
      provider: "brave",
    }));
  }
}

class ExaProvider implements SearchProvider {
  name = "exa";
  constructor(private key?: string) {}
  async search(query: string): Promise<Source[]> {
    if (!this.key) return [];
    const res = await fetchWithRetry("https://api.exa.ai/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": this.key },
      body: JSON.stringify({ query, numResults: 5, contents: { text: true } }),
    });
    if (!res.ok) throw new Error(`Exa ${res.status}`);
    const json = (await res.json()) as { results?: { title?: string; url?: string; text?: string }[] };
    return (json.results ?? []).map((item) => ({
      title: item.title ?? "",
      url: item.url ?? "",
      snippet: (item.text ?? "").slice(0, 400),
      text: item.text ?? "",
      provider: "exa",
    }));
  }
}

export function getSearchProvider(name?: string): SearchProvider {
  const cfg = loadEngineConfig();
  const provider = (name ?? cfg.search?.provider ?? process.env.SEARCH_PROVIDER ?? "tavily").toLowerCase();
  const key = process.env.SEARCH_API_KEY;
  if (provider === "brave") return new BraveProvider(key);
  if (provider === "exa") return new ExaProvider(key);
  return new TavilyProvider(key);
}

async function wikipedia(query: string): Promise<Source[]> {
  const searchRes = await fetchWithRetry(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=3`,
  );
  if (!searchRes.ok) return [];
  const search = (await searchRes.json()) as { query?: { search?: { title: string; snippet?: string }[] } };
  const titles = (search.query?.search ?? []).map((item) => item.title);
  const sources: Source[] = [];
  for (const title of titles) {
    const summaryRes = await fetchWithRetry(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
    if (!summaryRes.ok) continue;
    const summary = (await summaryRes.json()) as { extract?: string; content_urls?: { desktop?: { page?: string } } };
    sources.push({
      title,
      url: summary.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      snippet: summary.extract ?? "",
      text: stripHtml(summary.extract ?? ""),
      provider: "wikipedia",
    });
  }
  return sources;
}

async function wikidata(query: string): Promise<Source[]> {
  const res = await fetchWithRetry(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=en&format=json&limit=5`,
  );
  if (!res.ok) return [];
  const json = (await res.json()) as { search?: { id: string; label?: string; description?: string }[] };
  return (json.search ?? []).map((item) => ({
    title: item.label ?? item.id,
    url: `https://www.wikidata.org/wiki/${item.id}`,
    snippet: item.description ?? "",
    text: item.description ?? "",
    provider: "wikidata",
  }));
}

export function searchCreditsUsedThisMonth(): number {
  const month = new Date().toISOString().slice(0, 7);
  const row = get<{ c: number | null }>("SELECT SUM(units_out) AS c FROM cost_ledger WHERE stage = 'search' AND SUBSTR(at, 1, 7) = ?", month);
  return Number(row?.c ?? 0);
}

export function searchCreditsRemaining(): number {
  const cfg = loadEngineConfig();
  const limit = cfg.search?.monthly_credit_limit ?? 1000;
  return limit - searchCreditsUsedThisMonth();
}

export function searchCreditsLow(): boolean {
  const cfg = loadEngineConfig();
  const threshold = cfg.search?.low_credit_threshold ?? 50;
  return searchCreditsRemaining() <= threshold;
}

/** Group related claims into fewer queries by token overlap. */
export function groupClaims(claims: string[]): string[][] {
  const groups: string[][] = [];
  const tokens = (text: string) => new Set(text.toLowerCase().split(/\W+/).filter((t) => t.length > 3));
  for (const claim of claims) {
    const claimTokens = tokens(claim);
    let placed = false;
    for (const group of groups) {
      const groupTokens = tokens(group[0] ?? "");
      const intersection = [...claimTokens].filter((t) => groupTokens.has(t)).length;
      const union = new Set([...claimTokens, ...groupTokens]).size;
      const overlap = union ? intersection / union : 0;
      if (overlap >= 0.2) {
        group.push(claim);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([claim]);
  }
  return groups.length ? groups : [claims];
}

/** Single query search with cache, Wikipedia/Wikidata first, paid provider fallback. */
export async function searchQuery(query: string): Promise<Source[]> {
  const file = cacheFile(query);
  if (existsSync(file)) {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Source[];
    } catch {
      // fall through
    }
  }

  const cfg = loadEngineConfig();
  const threshold = cfg.search?.low_credit_threshold ?? 50;
  const lowCredits = searchCreditsRemaining() <= threshold;
  if (lowCredits) {
    log.warn({ remaining: searchCreditsRemaining() }, "search credits low; paid search skipped");
  }

  let results: Source[] = [];

  // Wikipedia/Wikidata first (free).
  const freeResults: Source[] = [];
  try {
    freeResults.push(...(await wikipedia(query)));
  } catch (error) {
    log.warn({ err: error instanceof Error ? error.message : String(error) }, "wikipedia failed");
  }
  try {
    freeResults.push(...(await wikidata(query)));
  } catch (error) {
    log.warn({ err: error instanceof Error ? error.message : String(error) }, "wikidata failed");
  }

  if (freeResults.length >= 2) {
    results = freeResults;
  } else if (!lowCredits) {
    const provider = getSearchProvider();
    const key = process.env.SEARCH_API_KEY;
    if (key) {
      try {
        const paid = await retry(() => provider.search(query), { attempts: 3 });
        results = paid.length ? paid : freeResults;
        if (paid.length) {
          recordCost({ stage: "search", provider: provider.name, model: "basic", unitsOut: 1, usd: 0, mock: false });
        }
      } catch (error) {
        log.warn({ err: error instanceof Error ? error.message : String(error) }, "primary search failed, falling back to Wikipedia");
        results = freeResults;
      }
    } else {
      results = freeResults;
    }
  } else {
    results = freeResults;
  }

  if (!results.length) results = freeResults;
  if (!results.length) return [];

  results.sort((a, b) => Number(TRUSTED.test(b.url)) - Number(TRUSTED.test(a.url)));
  const top = results.slice(0, 5);
  for (const source of top.slice(0, 2)) {
    if (!source.text || source.text.length < 200) source.text = (await pageText(source.url)) || source.text;
  }
  writeFileSync(file, JSON.stringify(top, null, 2));
  return top;
}

/** Backwards-compatible single-claim search. */
export async function searchClaim(claim: string): Promise<Source[]> {
  return searchQuery(claim);
}

export function evidenceBlock(sources: Source[]): string {
  if (!sources.length) return "(no sources retrieved)";
  return sources
    .map((source, index) => `[${index + 1}] ${source.title} (${source.url})\n${(source.text || source.snippet).slice(0, 1200)}`)
    .join("\n\n");
}
