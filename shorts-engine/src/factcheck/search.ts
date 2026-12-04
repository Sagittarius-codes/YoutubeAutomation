import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR } from "../core/config.ts";
import { log } from "../core/logger.ts";
import { fetchWithRetry, retry } from "../core/retry.ts";
import { contentHash } from "../assets/cache.ts";

export type Source = { title: string; url: string; snippet: string; text: string; provider: string };

const TRUSTED = /(\.gov|\.edu|\.ac\.uk|wikipedia\.org|who\.int|nasa\.gov|nist\.gov|nature\.com|science\.org|ieee\.org|bbc\.co\.uk|reuters\.com)/i;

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

async function tavily(query: string, key: string): Promise<Source[]> {
  const res = await fetchWithRetry("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: key, query, max_results: 5, search_depth: "basic", include_answer: false }),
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

async function brave(query: string, key: string): Promise<Source[]> {
  const res = await fetchWithRetry(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, {
    headers: { accept: "application/json", "x-subscription-token": key },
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

/** Top 5 results with trusted domains first, cached by claim text. */
export async function searchClaim(claim: string): Promise<Source[]> {
  const file = cacheFile(claim);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as Source[];

  const key = process.env.SEARCH_API_KEY;
  const provider = (process.env.SEARCH_PROVIDER ?? "tavily").toLowerCase();
  let results: Source[] = [];

  if (key) {
    try {
      results = await retry(() => (provider === "brave" ? brave(claim, key) : tavily(claim, key)), { attempts: 3 });
    } catch (error) {
      log.warn({ err: error instanceof Error ? error.message : String(error) }, "primary search failed, falling back to Wikipedia");
    }
  }
  if (!results.length) results = await wikipedia(claim);
  if (!results.length) return [];

  results.sort((a, b) => Number(TRUSTED.test(b.url)) - Number(TRUSTED.test(a.url)));
  const top = results.slice(0, 5);
  for (const source of top.slice(0, 2)) {
    if (!source.text || source.text.length < 200) source.text = (await pageText(source.url)) || source.text;
  }
  writeFileSync(file, JSON.stringify(top, null, 2));
  return top;
}

export function evidenceBlock(sources: Source[]): string {
  if (!sources.length) return "(no sources retrieved)";
  return sources
    .map((source, index) => `[${index + 1}] ${source.title} (${source.url})\n${(source.text || source.snippet).slice(0, 1200)}`)
    .join("\n\n");
}
