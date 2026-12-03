// The 12 agents from the reel, adapted to Bitsnlogic (YouTube Shorts, code-drawn "box world" videos).
// Each agent reads/writes the shared JSON store, so any step can be re-run on its own.
import { readFileSync, existsSync, writeFileSync, statSync, mkdirSync, readdirSync, copyFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { ask, work } from "./lib/llm.mjs";
import { researchBrowser } from "./lib/research-browser.mjs";
import { pickGenre, exploreGenres, bestGenreFor, blockCheck, catalog, genreById, recordGenre, genreSummary } from "./lib/genres.mjs";
import { renderEpisode, verifyRender, stillAt } from "./lib/render.mjs";
import { cfg, ROOT, DATA, hookBank, contentMap, lessons, posted, readJSON, writeJSON } from "./lib/store.mjs";
import * as yt from "./lib/youtube.mjs";
import * as notify from "./lib/notify.mjs";

const prompt = (name, vars) =>
  readFileSync(join(ROOT, "prompts", name + ".md"), "utf8").replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const P = () => resolve(ROOT, cfg().video.project || "tech-shorts"); // optional tech-shorts folder
const scriptsPath = () => join(P(), "src/scripts.json");
// Every video stage runs inside the companion project. Refuse with one line instead of
// writing into (or creating) a folder that is not a tech-shorts checkout.
// A real tech-shorts checkout: the optional override, not the default anymore.
const hasProject = () => Boolean(cfg().video.project) && existsSync(P()) && existsSync(join(P(), "package.json")) && existsSync(scriptsPath());
const episodesPath = () => join(DATA, "episodes.json");
const requireProject = () => {
  const p = P();
  const gaps = [];
  if (!existsSync(p)) gaps.push(p);
  else {
    if (!existsSync(join(p, "package.json"))) gaps.push(join(p, "package.json"));
    if (!existsSync(scriptsPath())) gaps.push(scriptsPath());
  }
  if (gaps.length) {
    throw new Error(`video project missing: ${gaps[0]}\n  video.project in config.json is "${cfg().video.project}" (= ${p}).\n  Point it at your tech-shorts clone, or remove it to use the built-in renderer.`);
  }
};
const words = (lines) => lines.join(" ").replace(/\[([^|\]]+)\|[^\]]+\]/g, "$1").split(/\s+/).filter(Boolean).length;
const shown = (lines) => lines.map((l, i) => `${i}: ${l}`).join("\n");
const BEATS = new Set(["hook", "stakes", "escalate", "interrupt", "mechanism", "payoff", "twist", "loop"]);
function inferBeats(n) {
  return Array.from({ length: n }, (_, i) => {
    if (i === 0) return "hook";
    if (i === 1) return "stakes";
    if (i === n - 1) return "loop";
    if (i === n - 2) return "twist";
    if (i === n - 3) return "payoff";
    return i === Math.max(3, Math.round(n * 0.45)) ? "interrupt" : "escalate";
  });
}
export function normalizeBeats(list, n) {
  const map = {};
  for (const b of Array.isArray(list) ? list : []) {
    const i = Number(b && (b.index ?? b.line));
    const beat = String((b && b.beat) || "").toLowerCase();
    if (Number.isInteger(i) && i >= 0 && i < n && BEATS.has(beat)) map[i] = beat;
  }
  const fallback = inferBeats(n);
  return Array.from({ length: n }, (_, i) => map[i] || fallback[i]);
}

// 1. RESEARCH: last N uploads of each niche channel -> outliers (views >= multiple x that channel's median)
// mode "browser": Claude opens YouTube in Chrome and reads the numbers off the pages (no API key needed).
// mode "api": YouTube Data API (needs YT_API_KEY).
export async function research(s) {
  const c = cfg().research;
  // Any genre can win the day: the run's genre drives the searches, and the next few packs
  // are watched too so strategy can switch to whatever is actually going viral.
  const primary = pickGenre(s);
  const packs = [primary, ...exploreGenres((cfg().genres && cfg().genres.explore) ?? 0)]
    .filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);
  s.genre = primary;
  s.genrePacks = packs.map((p) => ({ id: p.id, label: p.label, searches: p.searches || [], keywords: p.keywords || [] }));
  s.note(`research: today's genre: ${primary.label} (${primary.pickedBy}); watching ${packs.length} genres`);

  if ((c.mode || "browser") === "browser") return researchBrowser(s);
  if (!yt.hasKey()) { s.note("research: no YT_API_KEY, skipped (strategy will use the content map only)"); s.outliers = []; return; }
  const found = [];
  for (const h of c.channels.filter((x) => !x.includes("REPLACE"))) {
    try {
      const ch = await yt.channelByHandle(h);
      let vids = await yt.lastUploads(ch.uploads, c.lastN);
      if (c.shortsOnly) vids = vids.filter((v) => v.seconds <= c.maxSeconds);
      const norm = median(vids.map((v) => v.views)) || 1;
      for (const v of vids) {
        if (v.views < norm * c.outlierMultiple) continue;
        if (v.views < (c.minOutlierViews || 0)) continue;
        if (!blockCheck(v.title, c).ok) continue;
        const tag = bestGenreFor(v.title, ch.title || h);
        found.push({ ...v, channel: ch.title, multiple: +(v.views / norm).toFixed(1), genre: tag?.id || primary.id, onTopic: true, why: tag ? `genre:${tag.id}` : "" });
      }
      s.note(`research: ${ch.title}: ${vids.length} videos, normal ${norm.toLocaleString()} views`);
    } catch (e) { s.note(`research: ${h} failed: ${e.message}`); }
  }
  s.outliers = found.sort((a, b) => b.multiple - a.multiple).slice(0, 15);
  const byGenre = s.outliers.reduce((m, o) => ({ ...m, [o.genre]: (m[o.genre] || 0) + 1 }), {});
  s.note(`research: ${s.outliers.length} outliers across ${Object.keys(byGenre).length} genres: ` + s.outliers.slice(0, 4).map((o) => `"${o.title}" ${o.multiple}x [${o.genre}]`).join(", "));
}

const channelStatsPath = () => join(DATA, "channel-stats.json");
const ourPerformance = () => {
  const st = readJSON(channelStatsPath(), null);
  if (!st) return "(unknown yet)";
  const s = [...st.shorts].sort((a, b) => b.views - a.views);
  return `Our normal is ${st.median} views. Best: ` + s.slice(0, 5).map((v) => `"${v.title}" ${v.multiple}x`).join("; ") +
    ". Worst: " + s.slice(-3).map((v) => `"${v.title}" ${v.multiple}x`).join("; ");
};
// 2. HOOK: how each outlier starts -> hook bank
export async function hooks(s) {
  if (!s.outliers?.length) return s.note("hooks: no outliers today, bank unchanged");
  const bank = hookBank.get();
  const r = await ask(prompt("hooks", { niche: cfg().niche, genreLabel: (s.genre && s.genre.label) || cfg().niche,
    outliers: s.outliers.map((o) => `- "${o.title}" (${o.channel}, ${o.views.toLocaleString()} views, ${o.multiple}x normal) ${o.description?.slice(0, 160) || ""}`).join("\n"),
    bank: bank.slice(-40).map((b) => "- " + b.hook).join("\n") || "(empty)" }), {
    schema: { type: "object", required: ["hooks"], properties: { hooks: { type: "array", items: { type: "object", required: ["hook", "type", "sourceTitle", "topic"],
      properties: { hook: { type: "string" }, type: { type: "string" }, sourceTitle: { type: "string" }, topic: { type: "string", description: "the underlying topic, 2-6 words" } } } } } } });
  const add = r.hooks.map((h) => { const o = s.outliers.find((x) => x.title === h.sourceTitle) || {}; return { ...h, views: o.views, multiple: o.multiple, added: s.date }; });
  hookBank.set([...bank, ...add]);
  const map = contentMap.get();
  for (const h of add) if (!map.some((m) => m.topic.toLowerCase() === h.topic.toLowerCase()))
    map.push({ topic: h.topic, status: "proven", proof: `${h.sourceTitle} (${h.multiple}x)`, added: s.date });
  contentMap.set(map);
  s.note(`hooks: +${add.length} hooks in the bank (${bank.length + add.length} total)`);
}

// 3. STRATEGY: content map + lessons + outliers -> today's topic
export async function strategy(s) {
  const map = contentMap.get();
  const packs = catalog();
  const r = await ask(prompt("strategy", { channel: cfg().channel, niche: cfg().niche, audience: cfg().audience,
    multiple: cfg().research.outlierMultiple,
    genreStats: genreSummary(),
    map: map.map((m) => `- [${m.status}] ${m.topic}${m.genre ? " [" + m.genre + "]" : ""}${m.proof ? " | proof: " + m.proof : ""}`).join("\n"),
    lessons: lessons.get().map((l) => "- " + l.lesson).join("\n") || "(none yet)",
    outliers: (s.outliers || []).map((o) => `- [${o.genre || "?"}] "${o.title}" ${o.multiple}x (${o.channel})\n  ${(o.description || "").slice(0, 120)}`).join("\n") || "(no research today)", ours: ourPerformance() }), {
    schema: { type: "object", required: ["genre", "topic", "angle", "twist", "format", "hookType", "whyItGoesViral"], properties: {
      genre: { type: "string", enum: packs.map((p) => p.id) },
      topic: { type: "string" }, angle: { type: "string" }, twist: { type: "string" },
      format: { type: "string" }, hookType: { type: "string" }, whyItGoesViral: { type: "string" } } } });
  const chosen = genreById(r.genre);
  s.genre = { ...chosen, pickedBy: "strategy" };
  s.format = r.format;
  s.topic = { ...r, why: r.whyItGoesViral };
  const m = map.find((x) => x.topic.toLowerCase() === r.topic.toLowerCase());
  if (m) { m.status = "today"; m.genre = chosen.id; }
  else map.push({ topic: r.topic, status: "today", genre: chosen.id, added: s.date });
  contentMap.set(map);
  s.note(`strategy: [${chosen.label}] "${r.topic}" as ${r.format} - ${r.whyItGoesViral}`);
}

// 4 + 5. SCRIPT -> FACT CHECK loop (a flagged claim sends it back for a rewrite)
export async function script(s, feedback = "") {
  const bank = hookBank.get();
  const hook = feedback && s.script ? { hook: s.script.hook, type: s.script.hookType }
    : bank.length ? [...bank].sort((a, b) => (b.multiple || 0) - (a.multiple || 0))[Math.floor(Math.random() * Math.min(5, bank.length))]
    : { hook: "You do this every day. So why does nobody know how it works?", type: "Question" };
  const c = cfg().script;
  const g = s.genre || pickGenre(s);
  const r = await ask(prompt("script", { channel: cfg().channel, topic: s.topic.topic, angle: s.topic.angle, twist: s.topic.twist,
    genreLabel: g.label || "", niche: g.niche || cfg().niche, audience: g.audience || cfg().audience, tone: g.tone || "",
    format: s.format || (s.topic && s.topic.format) || "explainer",
    hookStyles: (g.hookStyles || []).join(", "),
    hook: hook.hook, hookType: hook.type, ...c, lessons: lessons.get().map((l) => "- " + l.lesson).join("\n") || "(none yet)",
    feedback: feedback ? `\nREVISION. Here is the last draft:\n${shown(s.script.lines)}\n\nThe fact checker flagged these. Change ONLY the flagged lines, using the suggested wording or softer wording the source supports (or cut the claim). Keep every other line, the slug and the title exactly the same. Do not add new facts. The whole script must stay within ${c.maxWords} words (it is ${words(s.script.lines)} now), so make fixed lines shorter, not longer.\n${feedback}` : "" }), {
    schema: { type: "object", required: ["slug", "title", "lines", "beats"], properties: { slug: { type: "string", description: "kebab-case, 2-3 words" },
      title: { type: "string", description: "the question the video answers" }, lines: { type: "array", items: { type: "string" } },
      beats: { type: "array", items: { type: "object", required: ["index", "beat"], properties: { index: { type: "integer" }, beat: { type: "string", enum: ["hook", "stakes", "escalate", "interrupt", "mechanism", "payoff", "twist", "loop"] } } } } } } });
  const beats = normalizeBeats(r.beats, r.lines.length);
  s.script = { ...r, beats, hook: hook.hook, hookType: hook.type };
  s.note(`script: "${r.title}", ${r.lines.length} lines, ${words(r.lines)} words, beats ${beats.join(">")} (hook ${hook.type})`);
}

export async function factcheck(s) {
  for (let round = 0; ; round++) {
    const r = await ask(prompt("factcheck", { script: shown(s.script.lines) }), { tools: "WebSearch,WebFetch",
      system: "You are a meticulous fact checker. Search the web before judging any claim.",
      schema: { type: "object", required: ["pass", "flags", "sources"], properties: { pass: { type: "boolean" },
        flags: { type: "array", items: { type: "object", required: ["line", "problem", "fix", "severity"], properties: { line: { type: "string" }, problem: { type: "string" }, fix: { type: "string" },
          severity: { type: "string", enum: ["major", "minor"], description: "major = false, unsupported, or would mislead a viewer, AND any number, measurement, date or statistic that does not match the sources; minor = wording nitpick that is still basically true and has no wrong numbers" } } } },
        sources: { type: "array", items: { type: "string" } } } } });
    s.factcheck = r;
    const major = r.flags.filter((f) => f.severity === "major");
    if (r.flags.length && !major.length) s.note(`factcheck: ${r.flags.length} minor nitpick(s) only: ${r.flags.map((f) => f.problem).join(" | ").slice(0, 200)}`);
    if (!major.length) return s.note(`factcheck: passed (${r.sources.length} sources)`);
    r.flags = major;
    s.note(`factcheck: ${r.flags.length} claim(s) flagged: ${r.flags.map((f) => f.problem).join(" | ").slice(0, 300)}`);
    if (round >= cfg().script.maxRewrites) throw new Error("factcheck still failing after rewrites; check data/runs/" + s.date + ".json");
    await script(s, r.flags.map((f) => `- "${f.line}": ${f.problem} -> use: ${f.fix}`).join("\n"));
  }
}

// 6. CRITIQUE: a retention editor scores the script and rewrites only the weak lines.
// It runs after fact-checking, so it may sharpen the writing but never invent a fact.
export async function critique(s) {
  if (!s.script || !s.script.lines) throw new Error("critique: no script on this run");
  const c = cfg().script;
  const rounds = Number(c.maxCritiqueRounds ?? 2);
  if (!rounds) return s.note("critique: disabled in config");
  const minScore = Number(c.minScore || 7);
  for (let round = 1; round <= rounds; round++) {
    const r = await ask(prompt("critique", {
      genreLabel: (s.genre && s.genre.label) || "", tone: (s.genre && s.genre.tone) || "",
      format: s.format || (s.topic && s.topic.format) || "",
      minWords: c.minWords, maxWords: c.maxWords, minScore,
      script: s.script.lines.map((l, i) => `[${i}: ${(s.script.beats && s.script.beats[i]) || "escalate"}] ${l}`).join("\n"),
    }), { system: "You are a ruthless short-form retention editor. You never invent facts.",
      schema: { type: "object", required: ["pass", "scores", "rewrites"], properties: {
        pass: { type: "boolean" },
        scores: { type: "object", required: ["hook", "retention", "payoff", "rewatch", "share"], properties: {
          hook: { type: "number" }, retention: { type: "number" }, payoff: { type: "number" }, rewatch: { type: "number" }, share: { type: "number" } } },
        rewrites: { type: "array", items: { type: "object", required: ["line", "replacement", "why"], properties: {
          line: { type: "integer" }, replacement: { type: "string" }, why: { type: "string" } } } } } } });
    s.critique = r;
    const sc = r.scores || {};
    const entries = Object.entries(sc).filter(([, v]) => Number.isFinite(Number(v)));
    const lowest = entries.sort((a, b) => Number(a[1]) - Number(b[1]))[0];
    const rewrites = (r.rewrites || []).filter((w) => Number.isInteger(w.line) && w.line >= 0 && w.line < s.script.lines.length && w.replacement);
    if (r.pass || !rewrites.length) {
      s.note(`critique: pass (hook ${sc.hook ?? "?"}, retention ${sc.retention ?? "?"}, payoff ${sc.payoff ?? "?"}, rewatch ${sc.rewatch ?? "?"}, share ${sc.share ?? "?"})`);
      return;
    }
    const snap = [...s.script.lines];
    for (const w of rewrites) s.script.lines[w.line] = String(w.replacement).trim();
    if (words(s.script.lines) > Number(c.maxWords) + 6) {
      s.script.lines = snap;
      s.note(`critique round ${round}: rewrites rejected (would break the ${c.maxWords}-word budget)`);
      return;
    }
    s.note(`critique round ${round}: rewrote ${rewrites.length} line(s), weakest ${lowest ? lowest[0] : "?"} ${lowest ? lowest[1] : "?"}/10`);
  }
  s.note(`critique: stopped after ${rounds} rounds`);
}

// 7. STYLE: rotate the looks (and prefer the ones this genre performs in)
export function style(s) {
  const st = cfg().styles || [];
  const looks = st.map((x) => x.look || x.name);
  const preferred = ((s.genre && s.genre.looks) || []).filter((l) => looks.includes(l));
  const pool = (preferred.length ? preferred : looks).map((l) => st.find((x) => (x.look || x.name) === l)).filter(Boolean);
  const used = posted.get().slice(-looks.length).map((p) => p.style);
  s.style = pool.find((x) => !used.includes(x.name)) || pool[0] || st[0] || { name: "neon-noir" };
  s.look = s.style.look || s.style.name;
  s.note(`style: ${s.style.name}`);
}

// 7. VIDEO: uses a tech-shorts checkout when video.project points at one, otherwise the
// built-in renderer in this repo (system TTS + still frames + ffmpeg).
export async function video(s) {
  if (hasProject()) return videoTechShorts(s);
  return videoInRepo(s);
}

async function videoInRepo(s) {
  const reg = readJSON(episodesPath(), {});
  if (!s.episode || !/^e\d+$/.test(s.episode)) {
    const nums = Object.keys(reg).map((k) => Number(String(k).replace(/^e/, ""))).filter((n) => Number.isFinite(n));
    s.episode = "e" + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, "0");
  }
  const v = cfg().video || {};
  const tts = v.tts || {};
  const voiceName = (s.genre && s.genre.voice) || (tts.kokoro && tts.kokoro.voice) || tts.voice || "?";
  const voice = String(tts.engine || "sapi") === "kokoro"
    ? `kokoro ${voiceName} @${(tts.kokoro && tts.kokoro.speed) || 1}`
    : `sapi ${voiceName}`;
  const lines = s.script.lines;
  s.renderer = "in-repo";
  s.note(`video: ${s.episode} in-repo render of "${s.script.title}" (${lines.length} lines, ${words(lines)} words, ${(s.genre && s.genre.label) || "main"}, look ${s.look || "auto"}, voice ${voice})`);
  const r = await renderEpisode({
    episode: s.episode, slug: s.script.slug, title: s.script.title, lines,
    channel: cfg().channel, style: s.style && s.style.name, look: s.look,
    genre: s.genre, beats: s.script.beats, log: (m) => s.note(m),
  });
  reg[s.episode] = { ...(reg[s.episode] || {}), slug: s.script.slug, title: s.script.title, lines,
    style: s.style && s.style.name, look: s.look, genre: s.genre && s.genre.id, beats: s.script.beats,
    file: r.file, seconds: r.seconds, created: new Date().toISOString() };
  writeJSON(episodesPath(), reg);
  s.videoFile = r.file; s.coverFile = r.cover; s.renderTiming = r.timing; s.videoSeconds = r.seconds; s.musicMood = r.mood;
  s.note(`video: ${s.episode} rendered ${r.seconds.toFixed(1)}s, ${(statSync(r.file).size / 1e6).toFixed(1)} MB -> ${r.file}`);
}

async function videoTechShorts(s) {
  requireProject();
  const S = readJSON(scriptsPath(), {});
  if (!s.episode || !/^e\d+$/.test(s.episode)) {
    const nums = Object.keys(S).map((k) => Number(String(k).replace(/^e/, ""))).filter((n) => Number.isFinite(n));
    const n = (nums.length ? Math.max(...nums) : 40) + 1;
    s.episode = "e" + String(n).padStart(2, "0");
  }
  S[s.episode] = { slug: s.script.slug, title: s.script.title, lines: s.script.lines };
  writeJSON(scriptsPath(), S);
  s.note(`video: ${s.episode} added to tech-shorts/src/scripts.json, building (this takes a while)...`);
  const styleFlags = (s.style && s.style.flags) || {};
  const flags = Object.keys(styleFlags).length ? `Set these EpisodeDef flags: ${JSON.stringify(styleFlags)}.` : "No experiment flags.";
  await work(`Build episode ${s.episode} ("${s.script.title}") end to end, following HOW-THE-VIDEOS-ARE-MADE.txt exactly (read Part A first, and read two recent episodes such as src/ep/e39.tsx and src/ep/e40.tsx for the current style).
The script is already in src/scripts.json under ${s.episode}. Do NOT change its words.
Steps: 1) check odd words with phonemizer; 2) node scripts/make-voice.mjs ${s.episode} (VOICE=${cfg().video.voice}); 3) add a MOODS entry for ${s.episode} in scripts/make-audio.mjs with a new seed, then node scripts/make-audio.mjs; 4) write src/ep/${s.episode}.tsx with one scene per line synced to words with at("word"), show the main prop from t=0.05, keep art above y~1380; ${flags} 5) register it in src/ep/index.ts; 6) npx tsc --noEmit must be clean; 7) node scripts/sheet.mjs ${s.episode} 36, open out/review/${s.episode}.jpg and fix any empty, overlapping, cut-off or unreadable scene, repeat until clean.
Do not render the final MP4. Finish with one line: DONE ${s.episode}.`, { cwd: P(), tools: "Read,Edit,Write,Glob,Grep,Bash(node:*),Bash(npx tsc:*),Bash(npx remotion:*)" });
  s.note(`video: ${s.episode} built`);
}

// 8. FRAME CHECK: a second, fresh pair of eyes on the contact sheet before rendering
export async function framecheck(s) {
  if (!hasProject()) {
    if (!s.videoFile) throw new Error("framecheck: no video on this run yet (run the video step first)");
    const v = await verifyRender(s.videoFile, s.videoSeconds);
    if (!v.ok) throw new Error("framecheck: " + v.problems.join("; "));
    s.frameChecked = true;
    s.note(`framecheck: in-repo render decodes cleanly (${v.seconds.toFixed(1)}s, ${(v.size / 1e6).toFixed(1)} MB, H.264 + stereo AAC)`);
    s.save();
    return;
  }
  requireProject();
  for (let round = 0; !s.frameChecked && round < cfg().video.maxFixRounds; round++) {
    execFileSync("node", ["scripts/sheet.mjs", s.episode, "36"], { cwd: P(), stdio: "ignore" });
    const verdict = await work(`You are the frame checker. Open out/review/${s.episode}.jpg (a contact sheet of video ${s.episode}) and src/scripts.json (${s.episode}).
Look for: an empty or near-empty scene, text cut off or overlapping, captions covered by art (art must stay above y~1380), a scene that does not match its line, broken or glitchy shapes, unreadable small text.
If you find problems, fix them in src/ep/${s.episode}.tsx, run npx tsc --noEmit, and answer FIXED: <what>. If it is clean answer CLEAN.`, { cwd: P(), tools: "Read,Edit,Glob,Grep,Bash(node:*),Bash(npx tsc:*)" });
    s.note(`framecheck round ${round + 1}: ${verdict.slice(0, 200)}`);
    if (/CLEAN/.test(verdict) && !/FIXED/.test(verdict)) break;
  }
  s.frameChecked = true; s.save(); // a resumed run goes straight to rendering
  // Render, retrying once: Remotion's temp audio-mixing folder occasionally vanishes on Windows.
  for (let attempt = 1; ; attempt++) {
    try { execFileSync("node", ["scripts/render.mjs", s.episode], { cwd: P(), stdio: "inherit" }); break; }
    catch (e) { if (attempt >= 2) throw e; s.note("render failed, retrying once..."); }
  }
  s.videoFile = join(P(), "out", `${s.episode}-${s.script.slug}.mp4`);
  s.note(`render: ${s.videoFile} (${(statSync(s.videoFile).size / 1e6).toFixed(1)} MB)`);
}

// 9. COVER + CAPTION: title, description, tags, pinned comment, best frame as cover
export async function cover(s) {
  const r = await ask(prompt("caption", { channel: cfg().channel, script: shown(s.script.lines),
    genreLabel: (s.genre && s.genre.label) || "",
    pastTitles: posted.get().slice(-6).map((p) => p.title).join(" / ") || "(none)",
    guide: cfg().reply.guideLink ? `. End it with: Comment "${cfg().reply.guideKeyword}" and I'll send you the guide.` : "" }), {
    schema: { type: "object", required: ["title", "description", "tags", "coverLine", "pinnedComment"], properties: { title: { type: "string" }, description: { type: "string" },
      tags: { type: "array", items: { type: "string" } }, coverLine: { type: "integer" }, pinnedComment: { type: "string" } } } });
  s.meta = r;
  if (!hasProject()) {
    // in-repo render: grab the frame of the line the caption model picked for the cover
    const tm = s.renderTiming || [];
    if (s.videoFile && tm.length) {
      const ln = tm[Math.min(r.coverLine, tm.length - 1)];
      s.coverFile = join(dirname(s.videoFile), `${s.episode}-cover.jpg`);
      await stillAt(s.videoFile, (ln.start + ln.end) / 2, s.coverFile);
    }
  } else {
    requireProject();
    try {
      const tm = readJSON(join(P(), "src/timing", s.episode + ".json"));
      const ln = tm.lines[Math.min(r.coverLine, tm.lines.length - 1)];
      const frame = Math.round(((ln.s + ln.e) / 2) * 60);
      s.coverFile = join(P(), "out", `${s.episode}-cover.jpg`);
      execFileSync("node", ["node_modules/@remotion/cli/remotion-cli.js", "still", "src/index.ts", `${s.episode}-${s.script.slug}`, s.coverFile, `--frame=${frame}`, "--log=error"], { cwd: P(), stdio: "ignore" });
    } catch (e) { s.note("cover: still failed (" + e.message.slice(0, 80) + "), continuing without"); }
  }
  s.note(`cover+caption: "${r.title}"`);
}

// 10. APPROVAL: "Today's reel is ready. Post it at 7pm?" -> you tap yes
export async function approval(s) {
  if (!cfg().publish.requireApproval) return (s.approved = true);
  if (!s.asked) {
    await notify.askApproval(s.episode, { video: s.videoFile, cover: s.coverFile,
      text: `Today's Short is ready: ${s.meta.title}\nPosts at ${cfg().publish.postTime}. Approve?\n\nHook: ${s.script.lines[0]}\nFact check: ${s.factcheck && !s.factcheck.flags.some((f) => f.severity === "major") ? `passed (${s.factcheck.sources.length} sources)` : "see log"}` });
    s.asked = true; s.save();
  }
  const v = await notify.checkApproval(s.episode);
  if (v === "ok") { s.approved = true; s.note("approval: approved"); }
  else if (v?.startsWith("edit:")) { s.editRequest = v.slice(5); s.note("approval: edit requested: " + s.editRequest); }
  else s.note("approval: still waiting");
}

// 11. PUBLISH: scheduled upload at postTime (YouTube publishes it for us, no 7pm job needed)
// One video per day: the first free day after the last scheduled one, never before publish.notBefore.
export function nextPostTime() {
  const [h, m] = cfg().publish.postTime.split(":").map(Number), d = new Date();
  d.setHours(h, m, 0, 0);
  if (d - Date.now() < 30 * 60000) d.setDate(d.getDate() + 1);
  const nb = cfg().publish.notBefore;
  if (nb) { const x = new Date(nb + "T00:00:00"); x.setHours(h, m, 0, 0); if (x > d) d.setTime(x); }
  const taken = new Set(posted.get().map((p) => new Date(p.postAt).toDateString()));
  while (taken.has(d.toDateString())) d.setDate(d.getDate() + 1);
  return d.toISOString();
}
export async function publish(s) {
  const at = nextPostTime();
  const auto = cfg().publish.autoUpload !== false;
  if (cfg().publish.platforms.includes("youtube") && (!yt.hasOAuth() || !auto)) {
    // No YouTube login, or auto-upload switched off: hand-upload pack (video + paste-ready metadata).
    const why = !yt.hasOAuth() ? "no YouTube login" : "auto-upload is off";
    const when = auto ? `Schedule for ${new Date(at).toLocaleString()}` : "Post by hand whenever you are ready (test upload).";
    const q = join(dirname(s.videoFile), "upload-queue"); mkdirSync(q, { recursive: true });
    const base = `${s.episode}-${s.script.slug}`;
    copyFileSync(s.videoFile, join(q, base + ".mp4"));
    if (s.coverFile && existsSync(s.coverFile)) copyFileSync(s.coverFile, join(q, base + ".jpg"));
    writeFileSync(join(q, base + ".txt"), `TITLE\n${s.meta.title}\n\nDESCRIPTION\n${s.meta.description}\n\nTAGS\n${s.meta.tags.join(", ")}\n\nPINNED COMMENT\n${s.meta.pinnedComment}\n\n${when}\nMade for kids: ${cfg().publish.madeForKids ? "Yes" : "No"}\n`);
    s.manualUpload = join(q, base + ".mp4");
    s.note(`publish: ${why}, so upload by hand: ${s.manualUpload} (title, description and tags in ${base}.txt, cover ${base}.jpg). ${when}`);
  } else if (cfg().publish.platforms.includes("youtube")) {
    const id = await yt.upload(s.videoFile, { title: s.meta.title, description: s.meta.description, tags: s.meta.tags, publishAt: at, madeForKids: cfg().publish.madeForKids });
    if (s.coverFile && existsSync(s.coverFile)) await yt.setThumbnail(id, s.coverFile).catch(() => {});
    s.youtubeId = id;
    s.note(`publish: youtube.com/shorts/${id} scheduled for ${new Date(at).toLocaleString()}`);
  }
  for (const p of cfg().publish.platforms.filter((x) => x !== "youtube")) s.note(`publish: ${p} not connected yet (see SETUP.md), post ${s.videoFile} by hand`);
  posted.set([...posted.get(), { episode: s.episode, title: s.meta.title, topic: s.topic.topic, hook: s.script.lines[0], hookType: s.script.hookType,
    genre: s.genre && s.genre.id, look: s.look, format: s.format, style: s.style.name, youtubeId: s.youtubeId, postAt: at, pinnedComment: s.meta.pinnedComment }]);
  const map = contentMap.get(), m = map.find((x) => x.status === "today" && x.topic.toLowerCase() === s.topic.topic.toLowerCase()) || map.find((x) => x.status === "today");
  if (m) { m.status = "made"; m.episode = s.episode; m.genre = (s.genre && s.genre.id) || m.genre; contentMap.set(map); }
  await notify.notify(s.manualUpload ? `Ready to upload by hand: ${s.meta.title}\n${s.manualUpload}` : `Scheduled: ${s.meta.title} (${new Date(at).toLocaleString()})`);
}

// 12. REPLY: answer comments in your voice; keyword comments get the guide link
export async function replies() {
  if (!yt.hasOAuth()) return console.log("  reply: not signed in to YouTube, skipped");
  const r = cfg().reply, drafts = readJSON(join(DATA, "reply-drafts.json"), []);
  for (const p of posted.get().filter((x) => x.youtubeId && new Date(x.postAt) < new Date()).slice(-7)) {
    const fresh = (await yt.commentThreads(p.youtubeId)).filter((c) => !c.myReply && !drafts.some((d) => d.id === c.id));
    if (!fresh.length) continue;
    const out = await ask(prompt("reply", { channel: cfg().channel, voice: r.voiceSample, title: p.title,
      guideRule: r.guideLink ? `If a comment contains "${r.guideKeyword}", thank them and give this link: ${r.guideLink}` : "",
      comments: fresh.map((c) => `[${c.id}] ${c.author}: ${c.text}`).join("\n") }), {
      schema: { type: "object", required: ["replies"], properties: { replies: { type: "array", items: { type: "object", required: ["id", "skip", "reply"],
        properties: { id: { type: "string" }, skip: { type: "boolean" }, reply: { type: "string" } } } } } } });
    for (const x of out.replies.filter((y) => !y.skip)) {
      const c = fresh.find((f) => f.id === x.id); if (!c) continue;
      if (r.autoPost) await yt.reply(x.id, x.reply);
      drafts.push({ id: x.id, video: p.title, comment: c.text, reply: x.reply, posted: r.autoPost, at: new Date().toISOString() });
    }
    console.log(`  reply: ${p.title}: ${out.replies.filter((y) => !y.skip).length} replies ${r.autoPost ? "posted" : "drafted"}`);
  }
  writeJSON(join(DATA, "reply-drafts.json"), drafts);
}

// 13 + 14. ANALYTICS after N days -> hit: 3 new hooks to remake it / flop: one lesson -> content map
export async function analytics() {
  const a = cfg().analytics, list = posted.get(), login = yt.hasOAuth();
  const due = list.filter((p) => !p.checked && Date.now() - new Date(p.postAt) > a.checkAfterDays * 864e5);
  if (!due.length) return console.log("  analytics: nothing due");
  // With login: YouTube Analytics API. Without: public view counts the research agent read off our Shorts tab today.
  const pub = readJSON(channelStatsPath(), null);
  const recent = login ? await yt.lastUploads((await yt.myChannel()).uploads, a.normalOverLast + 5, true) : null;
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (const p of due) {
    let views, normal, st = null;
    if (login && p.youtubeId) {
      normal = median(recent.filter((v) => v.id !== p.youtubeId).slice(0, a.normalOverLast).map((v) => v.views)) || 1;
      st = await yt.videoAnalytics(p.youtubeId, p.postAt.slice(0, 10)).catch(() => null);
      views = st?.views ?? recent.find((v) => v.id === p.youtubeId)?.views;
    } else {
      const v = pub?.shorts.find((x) => norm(x.title) === norm(p.title) || norm(x.title).includes(norm(p.title)));
      if (!v) { console.log(`  analytics: "${p.title}" not found on the channel yet (uploaded?)`); continue; }
      views = v.views;
      normal = median(pub.shorts.filter((x) => x !== v).slice(0, a.normalOverLast).map((x) => x.views)) || 1;
    }
    if (views == null) continue;
    p.stats = st || { views, source: login ? "api" : "public page" }; p.multiple = +(views / normal).toFixed(2); p.checked = new Date().toISOString();
    // Feed the genre engine: this is how the pipeline learns which genre is actually viral for us.
    recordGenre(p.genre, { episode: p.episode, multiple: p.multiple, views });
    console.log(`  analytics: "${p.title}" [${p.genre || "?"}] ${views} views = ${p.multiple}x normal`);
    if (p.multiple >= a.hitMultiple) {
      p.result = "hit";
      const S = readJSON(scriptsPath(), {});
      const r = await ask(prompt("remix", { multiple: p.multiple, title: p.title, script: (S[p.episode]?.lines || []).join("\n") }), {
        schema: { type: "object", required: ["hooks"], properties: { hooks: { type: "array", items: { type: "object", required: ["hook", "type"], properties: { hook: { type: "string" }, type: { type: "string" } } } } } } });
      hookBank.set([...hookBank.get(), ...r.hooks.map((h) => ({ ...h, sourceTitle: "OUR HIT: " + p.title, multiple: p.multiple, added: new Date().toISOString().slice(0, 10) }))]);
      contentMap.set([...contentMap.get(), { topic: p.topic + " (remake)", status: "remix", proof: `our ${p.episode} did ${p.multiple}x`, hooks: r.hooks }]);
      await notify.notify(`HIT: ${p.title} = ${p.multiple}x your normal. Queued a remake with 3 new hooks.`);
    } else if (p.multiple <= a.flopMultiple) {
      p.result = "flop";
      const r = await ask(prompt("lesson", { multiple: p.multiple, flop: `${p.title} | genre: ${p.genre || "?"} | hook: ${p.hook} (${p.hookType}) | style: ${p.style} | format: ${p.format || "?"}`,
        others: list.filter((x) => x.checked && x !== p).slice(-12).map((x) => `${x.title} | ${x.genre || "?"} | ${x.hook} (${x.hookType}) | ${x.multiple}x`).join("\n") || "(no history yet)",
        lessons: lessons.get().map((l) => "- " + l.lesson).join("\n") || "(none)" }), {
        schema: { type: "object", required: ["lesson"], properties: { lesson: { type: "string" } } } });
      lessons.set([...lessons.get(), { lesson: r.lesson, from: p.episode, date: new Date().toISOString().slice(0, 10) }]);
      await notify.notify(`Flop: ${p.title} = ${p.multiple}x. Lesson saved: ${r.lesson}`);
    } else p.result = "normal";
  }
  posted.set(list);
}

// Seed the content map from what is already made + the proven topics noted earlier.
export function seed() {
  const map = contentMap.get();
  const S = readJSON(scriptsPath(), {});
  for (const [ep, v] of Object.entries(S)) if (!map.some((m) => m.episode === ep)) map.push({ topic: v.title, status: "made", episode: ep });
  // A starting map across genres so day one is not tech-only. Proof points are real viral
  // Shorts; they only guide the idea, they are never reused word for word.
  const proven = [
    ["How touchscreens know where you touched", "14M views", "tech"], ["How barcodes actually work", "10M", "tech"],
    ["The year 2038 problem", "8.3M", "tech"], ["The illegal prime number", "11M", "tech"],
    ["What a USB killer does", "27M", "tech"], ["Hidden iPhone features", "34M", "tech"],
    ["Why your brain edits your memories", "21M", "psychology"], ["The body language tell nobody notices", "17M", "psychology"],
    ["Why free shipping costs more", "19M", "money"], ["How credit card interest really works", "12M", "money"],
    ["The 3 minutes before a plane crash", "24M", "survival"], ["What cold water does to your body", "15M", "survival"],
    ["The war that started over a pig", "13M", "history"], ["Why the pyramids are not where you think", "11M", "history"],
    ["What is actually inside a black hole", "18M", "space"], ["How far space really is", "9M", "space"],
    ["The animal that can survive being frozen", "16M", "animals"], ["Why octopuses have three hearts", "14M", "animals"],
    ["Why you crave sugar at night", "12M", "health"], ["What sleep deprivation actually does", "18M", "health"],
    ["The country with no capital city", "10M", "geography"], ["The border that runs through a library", "8M", "geography"],
    ["Why supermarkets put milk at the back", "22M", "business"], ["The company that failed on purpose", "9M", "business"],
    ["Why diet food tastes sweet anyway", "11M", "food"]];
  for (const [t, p, g] of proven) if (!map.some((m) => m.topic === t)) map.push({ topic: t, status: "proven", genre: g, proof: p + " views on a Short" });
  contentMap.set(map);
  console.log(`content map: ${map.length} topics (${map.filter((m) => m.status === "made").length} made, ${map.filter((m) => m.status === "proven").length} proven)`);
}
