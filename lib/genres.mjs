// Genre engine: the pipeline is no longer locked to tech.
// Every genre is a "pack" (niche, audience, tone, searches, keywords, voice, mood, looks).
// A run picks one pack by rotation or by measured performance, research tags outliers with
// the pack they belong to, and the strategy agent is free to move to whichever genre is
// actually going viral that week.
import { join } from "node:path";
import { cfg, DATA, posted, readJSON, writeJSON } from "./store.mjs";

const statsPath = () => join(DATA, "genre-performance.json");

// Normalised form used for keyword matching: lowercase, punctuation removed.
const norm = (t) => String(t || "")
  .replace(/([a-z])([A-Z])/g, "$1 $2")
  .replace(/[._\-\d]+/g, " ")
  .replace(/\s+/g, " ")
  .toLowerCase()
  .trim();

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Keyword stems: "manipulat" matches manipulate/manipulating/manipulation. Short keywords
// ("star", "war", "sun") must be whole words, or "star" would match "started".
const stemHit = (kw, text) => {
  const k = String(kw).toLowerCase();
  const re = k.length <= 5
    ? new RegExp("(^|[^a-z])" + esc(k) + "(?:s|es)?([^a-z]|$)", "i")
    : new RegExp("(^|[^a-z])" + esc(k) + "[a-z]*", "i");
  return re.test(text);
};
const wordHit = (kw, text) => new RegExp("(^|[^a-z0-9])" + esc(String(kw).toLowerCase()) + "s?([^a-z0-9]|$)", "i").test(text);

function legacyPack() {
  const r = cfg().research || {};
  return {
    id: "main",
    label: "Main niche",
    niche: cfg().niche || "viral curiosity shorts",
    audience: cfg().audience || "people who scroll short-form",
    tone: "confident, curious, a little conspiratorial",
    searches: r.searches || [],
    keywords: r.allowKeywords || [],
    voice: "",
    mood: "curious",
    looks: [],
    formats: ["myth-bust", "list", "story", "reveal"],
    hookStyles: ["Question", "Myth", "Shock-number"],
  };
}

export function catalog() {
  const packs = (cfg().genres && Array.isArray(cfg().genres.packs)) ? cfg().genres.packs : [];
  return packs.length ? packs : [legacyPack()];
}

export const genreById = (id) => catalog().find((g) => g.id === id) || catalog()[0];

export function rotationOrder() {
  const g = cfg().genres || {};
  const ids = catalog().map((x) => x.id);
  const order = (g.order || []).filter((id) => ids.includes(id));
  return order.length ? order : ids;
}

export const genreStats = {
  get() { return readJSON(statsPath(), {}); },
  set(v) { writeJSON(statsPath(), v); },
};

function average(rows) {
  if (!rows || !rows.length) return null;
  const m = rows.reduce((a, b) => a + (Number(b.multiple) || 0), 0) / rows.length;
  return { n: rows.length, avg: +m.toFixed(2) };
}

// Which genre today's video belongs to.
//   fixed  -> always the configured pack
//   rotate -> next pack in the rotation order after the last one we published
//   score  -> the pack with the best measured average, with forced exploration so a new
//             genre is not starved forever (1 in 6 runs tries a fresh pack)
export function pickGenre(s = {}) {
  const g = cfg().genres || {};
  const order = rotationOrder();
  const stats = genreStats.get();
  const fixed = g.mode === "fixed" && g.fixed ? g.fixed : "";

  if (fixed) return { ...genreById(fixed), pickedBy: "fixed" };

  if (g.mode !== "rotate" && g.weightByPerformance !== false) {
    const scored = order
      .map((id) => ({ id, ...(average(stats[id]) || { n: 0, avg: 0 }) }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.avg * (1 + 0.12 * Math.log2(1 + b.n)) - a.avg * (1 + 0.12 * Math.log2(1 + a.n)));
    const fresh = order.filter((id) => !(stats[id] && stats[id].length));
    if (fresh.length && Math.random() < 1 / 6) {
      return { ...genreById(fresh[0]), pickedBy: "explore" };
    }
    if (scored.length >= 2) {
      return { ...genreById(scored[0].id), pickedBy: `score ${scored[0].avg}x over ${scored[0].n}` };
    }
  }

  const last = [...posted.get()].reverse().find((p) => p.genre && order.includes(p.genre));
  const at = last ? order.indexOf(last.genre) : -1;
  const id = order[(at + 1) % order.length];
  return { ...genreById(id), pickedBy: "rotate" };
}

// A few extra genres to watch this week, so strategy can switch to whatever is hot.
export function exploreGenres(n = 2) {
  const order = rotationOrder();
  const last = [...posted.get()].reverse().find((p) => p.genre && order.includes(p.genre));
  const at = last ? order.indexOf(last.genre) : -1;
  return Array.from({ length: Math.max(0, n) }, (_, i) => genreById(order[(at + 1 + i) % order.length]));
}

// Tag a video title with every genre pack it plausibly belongs to.
export function tagGenres(title, handle = "") {
  const t = norm(title) + " " + norm(handle);
  const hits = [];
  for (const g of catalog()) {
    // Longer keywords are more specific ("octopus" beats "heart"), so they weigh more.
    const score = (g.keywords || []).reduce((n, k) => (stemHit(k, t) ? n + 1 + Math.min(1, String(k).length / 10) : n), 0);
    if (score) hits.push({ id: g.id, score: +score.toFixed(2) });
  }
  return hits.sort((a, b) => b.score - a.score);
}

export function bestGenreFor(title, handle = "") {
  const hits = tagGenres(title, handle);
  return hits.length ? { id: hits[0].id, score: hits[0].score } : null;
}

// Drop things we cannot make and things that are pure noise, whatever the genre.
export function blockCheck(title, c = cfg().research || {}) {
  const t = norm(title);
  const blocked = (c.blockKeywords || []).filter((k) => wordHit(k, t));
  if (blocked.length) return { ok: false, reason: "blocked:" + blocked[0] };
  return { ok: true, reason: "" };
}

// Kept for older call sites: allow/deny lists are now genre keywords + block list.
export function nicheCheck(title, handle = "", c = cfg().research || {}) {
  const block = blockCheck(title, c);
  if (!block.ok) return { onTopic: false, reason: block.reason };
  const g = bestGenreFor(title, handle);
  if (g) return { onTopic: true, reason: `genre:${g.id}` };
  const allow = (c.allowKeywords || []).filter((k) => wordHit(k, norm(title)));
  if (allow.length) return { onTopic: true, reason: "allow:" + allow[0] };
  const deny = (c.denyKeywords || []).filter((k) => wordHit(k, norm(title)));
  if (deny.length) return { onTopic: false, reason: "deny:" + deny[0] };
  return { onTopic: true, reason: "" };
}

export function recordGenre(genreId, { episode, multiple, views } = {}) {
  if (!genreId) return;
  const stats = genreStats.get();
  stats[genreId] = stats[genreId] || [];
  stats[genreId].push({ episode, multiple: Number(multiple) || 0, views: Number(views) || 0, at: new Date().toISOString().slice(0, 10) });
  genreStats.set(stats);
}

export function genreSummary() {
  const stats = genreStats.get();
  const rows = catalog().map((g) => {
    const a = average(stats[g.id]);
    return `${g.label} (${g.id}): ${a ? `${a.avg}x over ${a.n}` : "no data"}`;
  });
  return rows.join("\n");
}

export function genreVoice(g, configTts) {
  const tts = configTts || {};
  const kokoro = tts.kokoro || {};
  return (g && g.voice) || kokoro.voice || "am_fenrir";
}

export function genreMood(g) {
  return (g && g.mood) || "curious";
}

export function genreLook(g, styles) {
  const looks = (styles || cfg().styles || []).map((x) => (typeof x === "string" ? x : x.look || x.name)).filter(Boolean);
  const preferred = (g && g.looks) || [];
  const hit = preferred.find((l) => looks.includes(l));
  return hit || looks[0] || "neon-noir";
}
