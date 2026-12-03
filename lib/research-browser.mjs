// Deterministic YouTube research: real Chrome, real numbers, no LLM in the loop.
// Opens each channel's /shorts tab, reads the view counts off the page, works out the
// channel median and keeps the outliers (views >= outlierMultiple x median).
// Also discovers new channels from the configured searches.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cfg, DATA, readJSON, writeJSON } from "./store.mjs";
import { blockCheck, bestGenreFor } from "./genres.mjs";

const discoveredPath = () => join(DATA, "discovered-channels.json");
const channelStatsPath = () => join(DATA, "channel-stats.json");

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const normHandle = (h) => { const s = String(h || "").trim(); if (!s) return ""; return s.startsWith("@") ? s : "@" + s.replace(/^.*youtube\.com\//, "").replace(/^@/, "").replace(/\/.*$/, ""); };
const slug = (h) => h.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();

// The block list lives in config.json (research.blockKeywords) and is applied by genres.mjs.

const words = (text) => String(text || "")
  .replace(/([a-z])([A-Z])/g, "$1 $2")        // history411 / HistoryChannel -> words
  .replace(/[._\-\d]+/g, " ")
  .replace(/\s+/g, " ")
  .toLowerCase()
  .trim();

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Whole-word-ish match so "war" does not hit "software" and "app" does not hit "happy".
const wordHit = (kw, text) => new RegExp("(^|[^a-z0-9])" + esc(String(kw).toLowerCase()) + "s?([^a-z0-9]|$)").test(text);

// Genre tagging and the block list live in lib/genres.mjs so browser research and the
// API path apply exactly the same rules.

async function settle(page, ms = 2000) {
  await page.waitForTimeout(ms);
  try {
    const reject = page.locator('button:has-text("Reject all"), button:has-text("Reject All")').first();
    if (await reject.count()) await reject.click({ timeout: 3000 });
  } catch {}
}

async function scrollALittle(page) {
  for (let i = 0; i < 3; i++) {
    try { await page.mouse.wheel(0, 2600); } catch {}
    await page.waitForTimeout(1200);
  }
}

// Reads the Shorts grid. View counts come off the page as text ("1.2M views") and are
// converted here, so a model never gets to guess a number.
async function scrapeShorts(page, handle, lastN) {
  await page.goto(`https://www.youtube.com/${handle}/shorts`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await settle(page);
  await scrollALittle(page);

  const rows = await page.evaluate(() => {
    const parseViews = (t) => {
      const m = t.replace(/\u00a0/g, " ").match(/([\d.,]+)\s*([KMB])?\s*views?/i);
      if (!m) return null;
      const n = parseFloat(String(m[1]).replace(/,/g, ""));
      if (!isFinite(n)) return null;
      const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] || "").toLowerCase()] || 1;
      return Math.round(n * mult);
    };
    const out = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/shorts/"]')) {
      const href = (a.href || "").split("?")[0];
      const id = (href.match(/shorts\/([\w-]{6,})/) || [])[1];
      if (!id || seen.has(id)) continue;
      const card = a.closest("ytm-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-rich-item-renderer, ytd-video-renderer") || a.parentElement;
      const text = (card && card.innerText ? card.innerText : a.innerText || a.getAttribute("title") || "").replace(/\u00a0/g, " ");
      const views = parseViews(text);
      if (views == null) continue;
      const title = (text.split("\n").map((s) => s.trim()).filter(Boolean).find((s) => s.length > 2 && !/views?$/i.test(s)) || a.getAttribute("title") || "").slice(0, 200);
      seen.add(id);
      out.push({ id, title, views, url: href });
    }
    return out;
  });

  return rows.slice(0, lastN || 30);
}

async function searchChannels(page, query) {
  await page.goto(`https://www.youtube.com/results?search_query=${encodeURIComponent(query + " shorts")}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await settle(page, 2500);
  await scrollALittle(page);
  return page.evaluate(() => {
    const handles = new Set();
    for (const a of document.querySelectorAll('a[href^="/@"]')) {
      const m = (a.getAttribute("href") || "").match(/^\/(@[\w.-]+)/);
      if (m) handles.add(m[1]);
    }
    return [...handles];
  });
}

export async function researchBrowser(s) {
  const c = cfg().research;
  const shots = join(DATA, "research-shots", s.date);
  mkdirSync(shots, { recursive: true });

  let browser;
  try {
    const { chromium } = await import("playwright");
    try {
      browser = await chromium.launch({ channel: "chrome", headless: !c.showBrowser });
    } catch (noChrome) {
      browser = await chromium.launch({ headless: !c.showBrowser });
      s.note("research: Google Chrome not found by Playwright, using its bundled Chromium");
    }
  } catch (e) {
    throw new Error('research could not start a browser (' + e.message.slice(0, 160) + '). Install Google Chrome, or set research.mode to "api" with YT_API_KEY in .env');
  }

  const takenShots = [];
  const checked = [];
  const found = [];
  const blocked = [];
  let pages = 0, ownShorts = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: "en-US" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(45000);

  const shot = async (name) => {
    try { const p = join(shots, name); await page.screenshot({ path: p }); takenShots.push(p); } catch {}
  };

  try {
    // 0. our own channel: what "normal" looks like for us
    try {
      ownShorts = await scrapeShorts(page, normHandle(cfg().myChannel), c.lastN);
      await shot("00-our-channel.png");
      pages++;
      s.note(`research: our channel: ${ownShorts.length} Shorts read`);
    } catch (e) { s.note(`research: our channel failed: ${e.message.slice(0, 140)}`); }

    // 1. discover candidate channels from the searches of every genre we are watching
    const discovered = readJSON(discoveredPath(), []);
    const known = (c.channels || []).filter((h) => !String(h).includes("REPLACE")).map(normHandle);
    const kept = discovered.filter((d) => d.keep !== false).map((d) => normHandle(d.handle));
    const alreadyChecked = new Set([...known, ...kept]);
    // Split the page budget: a little over half for discovery searches, the rest for reading
    // channels. Otherwise three genres of searches would starve the channel checks.
    const packs = s.genrePacks && s.genrePacks.length ? s.genrePacks : [{ searches: c.searches || [] }];
    const perGenre = Math.max(2, Math.floor(((c.maxPages || 16) * 0.45) / packs.length));
    const searches = packs.flatMap((p) => (p.searches || []).slice(0, perGenre));
    s.note(`research: searching ${searches.length} queries across ${packs.length} genre(s), reserving pages for channel checks`);

    const candidates = [];
    for (const q of searches) {
      if (pages >= (c.maxPages || 14)) break;
      try {
        const handles = await searchChannels(page, q);
        pages++;
        await shot(String(pages).padStart(2, "0") + "-search-" + slug(q).slice(0, 30) + ".png");
        for (const h of handles) if (!alreadyChecked.has(h) && !candidates.includes(h)) candidates.push(h);
        s.note(`research: search "${q}": ${handles.length} channels seen, ${candidates.length} new candidates`);
      } catch (e) { s.note(`research: search "${q}" failed: ${e.message.slice(0, 140)}`); }
    }

    const toCheck = [...new Set([...known, ...kept, ...candidates.slice(0, c.maxDiscover || 4)])];
    if (!toCheck.length) s.note("research: no channels to check (add research.channels or searches in config.json)");

    // 2. read each channel's /shorts tab and keep the outliers
    for (const handle of toCheck) {
      if (pages >= (c.maxPages || 14)) break;
      try {
        const vids = await scrapeShorts(page, handle, c.lastN);
        pages++;
        await shot(String(pages).padStart(2, "0") + "-" + slug(handle).slice(0, 24) + ".png");
        if (!vids.length) { s.note(`research: ${handle}: no Shorts read`); continue; }

        const normal = median(vids.map((v) => v.views)) || 1;
        checked.push({ handle, shortsSeen: vids.length, median: normal });
        s.note(`research: ${handle}: ${vids.length} Shorts, normal ${normal.toLocaleString()} views`);

        for (const v of vids) {
          const multiple = +(v.views / normal).toFixed(1);
          if (v.views < normal * (c.outlierMultiple || 2.5)) continue;
          if (v.views < (c.minOutlierViews || 0)) continue;
          const block = blockCheck(v.title, c);
          if (!block.ok) { blocked.push(`${v.title} (${block.reason})`); continue; }
          const tag = bestGenreFor(v.title, handle);
          found.push({ ...v, channel: handle, channelNormal: normal, multiple, genre: tag?.id || (s.genre && s.genre.id), onTopic: true, why: tag ? `genre:${tag.id}` : "" });
        }

        if (!discovered.some((d) => normHandle(d.handle) === handle) && !known.includes(handle)) {
          discovered.push({ handle, why: "found in a search, kept watching", found: s.date, keep: true });
        }
      } catch (e) { s.note(`research: ${handle} failed: ${e.message.slice(0, 140)}`); }
    }

    writeJSON(discoveredPath(), discovered);
    if (ownShorts.length) {
      const med = median(ownShorts.map((v) => v.views)) || 1;
      writeJSON(channelStatsPath(), { date: s.date, median: med, shorts: ownShorts.map((v) => ({ ...v, multiple: +(v.views / med).toFixed(2) })) });
      const best = [...ownShorts].sort((a, b) => b.views - a.views)[0];
      s.note(`research: our normal is ${med.toLocaleString()} views; best "${best.title}" ${best.views.toLocaleString()}`);
    }

    if (blocked.length) s.note(`research: dropped ${blocked.length} blocked videos: ` + blocked.slice(0, 4).join(", "));
    s.outliers = found.sort((a, b) => b.multiple - a.multiple).slice(0, 15);
    s.channelsChecked = checked;
    s.shots = takenShots;
    const byGenre = s.outliers.reduce((m, o) => ({ ...m, [o.genre]: (m[o.genre] || 0) + 1 }), {});
    s.note(`research: ${s.outliers.length} outliers across ${Object.keys(byGenre).length} genres, ${takenShots.length} screenshots, ${pages} page visits. Top: ` +
      (s.outliers.slice(0, 3).map((o) => `"${o.title}" ${o.multiple}x [${o.genre}]`).join(", ") || "none"));
  } finally {
    await browser.close().catch(() => {});
  }
}
