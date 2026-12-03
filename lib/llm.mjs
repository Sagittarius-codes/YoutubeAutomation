// The "brain" for every agent: any OpenAI-compatible chat API.
// Default is Fireworks AI (OpenAI-compatible, supports tool calling, pay per token).
// Any other provider works the same way, just set these in .env:
//   Fireworks         LLM_BASE_URL=https://api.fireworks.ai/inference/v1                     LLM_API_KEY=<Fireworks key>
//   Google AI Studio  LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai  LLM_API_KEY=<AI Studio key>
//   Groq              LLM_BASE_URL=https://api.groq.com/openai/v1                             LLM_API_KEY=<Groq key>
//   OpenRouter        LLM_BASE_URL=https://openrouter.ai/api/v1                               LLM_API_KEY=<key>
//   Ollama (local)    LLM_BASE_URL=http://127.0.0.1:11434/v1                                  LLM_API_KEY=ollama
//
// ask()  -> one answer, optionally JSON matching a schema (schema goes in the prompt, then a
//           parse/repair loop fixes a sloppy answer; providers are not trusted to enforce it)
// work() -> bounded agent loop with file + shell tools inside one folder (the video builder)
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve, sep, dirname } from "node:path";
import { spawn } from "node:child_process";
import { cfg } from "./store.mjs";

export const DEFAULT_BASE = "https://api.fireworks.ai/inference/v1";

const env = (...names) => names.map((n) => process.env[n]).find((v) => v && v.trim()) || "";
export const apiKey = () => env("LLM_API_KEY", "FIREWORKS_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY");
export const baseUrl = () => (process.env.LLM_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
export const modelText = () => process.env.LLM_MODEL_TEXT || cfg().models.text;
export const modelVideo = () => process.env.LLM_MODEL_VIDEO || cfg().models.video;

const NO_KEY = () =>
  "No AI key found. Set one in .env (any OpenAI-compatible provider works):\n" +
  "  Fireworks (default): LLM_BASE_URL=https://api.fireworks.ai/inference/v1 and LLM_API_KEY=<key from fireworks.ai/account/api-keys>\n" +
  "  Google AI Studio (free tier): LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai and LLM_API_KEY=<aistudio.google.com/apikey>\n" +
  "  Groq (free tier): LLM_BASE_URL=https://api.groq.com/openai/v1 and LLM_API_KEY=<console.groq.com/keys>\n" +
  "  Ollama (local, no key): LLM_BASE_URL=http://127.0.0.1:11434/v1 and LLM_API_KEY=ollama\n" +
  "Then run: node agent.mjs models";

// ---------- usage ----------
const tokens = { prompt: 0, completion: 0 };
function track(u) {
  if (!u) return;
  tokens.prompt += u.prompt_tokens || 0;
  tokens.completion += u.completion_tokens || 0;
}
export const usageSoFar = () => ({ ...tokens });
// Kept for the call sites that printed dollars; we now report tokens (these providers are free).
export const costSoFar = () => Number(process.env.LLM_PRICE_PER_1K || 0) * ((tokens.prompt + tokens.completion) / 1000);

// ---------- http ----------
let pinnedBase = null;
let jsonSchemaUnsupported = false;

async function postOnce(base, body) {
  const key = apiKey();
  const r = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS || 300000)),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { r, text, json };
}

// GET /models — used by `node agent.mjs models` so you can see what your key may call.
export async function listModels() {
  if (!apiKey()) throw new Error(NO_KEY());
  const r = await fetch(baseUrl() + "/models", {
    headers: apiKey() ? { Authorization: "Bearer " + apiKey() } : {},
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!r.ok) throw new Error(`models: HTTP ${r.status} ${(json?.error?.message || text).slice(0, 300)}`);
  return (json?.data || []).map((m) => ({ id: m.id, tools: !!(m.capabilities?.toolCalls ?? m.capabilities?.tools ?? true) }));
}

async function chat(body) {
  if (!apiKey()) throw new Error(NO_KEY());
  const configured = baseUrl();
  let res = await postOnce(pinnedBase || configured, body);
  // One guess at the neighbouring path, only for Freebuff-style bases, so a wrong
  // /api/v1 vs /api/v1/paid suffix is a one-line fix rather than a code edit.
  if (res.r.status === 404 && !pinnedBase && /freebuff\.com/.test(configured)) {
    const alt = (() => { try { return new URL(configured).origin + "/api/v1"; } catch { return null; } })();
    if (alt && alt !== configured) {
      const second = await postOnce(alt, body);
      if (second.r.ok) { pinnedBase = alt; console.log("   [llm] using " + alt); res = second; }
    }
  }
  if (!res.r.ok) {
    const msg = res.json?.error?.message || res.text.slice(0, 400) || "HTTP " + res.r.status;
    const hint = res.r.status === 404 ? "\n  (a 404 at this stage is usually a wrong model id — run: node agent.mjs models)" : "";
    const err = new Error(`LLM ${res.r.status}: ${msg}${hint}`);
    err.status = res.r.status;
    err.body = res.text;
    throw err;
  }
  const choice = res.json?.choices?.[0];
  if (!choice) throw new Error("LLM: empty response: " + res.text.slice(0, 300));
  const m = choice.message || {};
  track(res.json?.usage);
  if (process.env.AGENT_DEBUG)
    console.log(`   [llm] ${body.model}: ${res.json?.usage?.prompt_tokens || 0}+${res.json?.usage?.completion_tokens || 0} tokens (run total ${tokens.prompt + tokens.completion})`);
  return { content: m.content ?? "", toolCalls: m.tool_calls || [], finish: choice.finish_reason };
}

// ---------- JSON ----------
function firstBalanced(s) {
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

export function extractJson(text) {
  if (typeof text !== "string" || !text.trim()) return { ok: false, error: "empty reply" };
  const clean = text.replace(/^\uFEFF/, "").trim();
  const fenced = clean.match(/```(?:json)?\s*([\s\S]*?)```/i);
  for (const c of [fenced ? fenced[1].trim() : null, clean].filter(Boolean)) {
    try { return { ok: true, value: JSON.parse(c) }; } catch {}
    const slice = firstBalanced(c);
    if (slice) { try { return { ok: true, value: JSON.parse(slice) }; } catch {} }
  }
  return { ok: false, error: "no JSON object in the reply" };
}

// ---------- tools ----------
const T = {
  read_file: {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file. Returns its contents (capped).",
      parameters: { type: "object", properties: { path: { type: "string", description: "Path relative to the working folder" } }, required: ["path"] },
    },
  },
  write_file: {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or fully overwrite a file with the given content.",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    },
  },
  edit_file: {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace ONE exact occurrence of old_string with new_string in a file.",
      parameters: { type: "object", properties: { path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" } }, required: ["path", "old_string", "new_string"] },
    },
  },
  list_files: {
    type: "function",
    function: {
      name: "list_files",
      description: 'List files matching a glob such as "src/**/*.tsx" or "scripts/*.mjs".',
      parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
    },
  },
  grep: {
    type: "function",
    function: {
      name: "grep",
      description: "Search file contents with a JavaScript regular expression. Returns file:line matches.",
      parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string", description: "Optional subfolder to search" } }, required: ["pattern"] },
    },
  },
  run_command: {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command in the working folder. Allowed programs: node, npx, npm, git. No pipes, redirects or && chaining.",
      parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    },
  },
  web_search: {
    type: "function",
    function: {
      name: "web_search",
      description: "Search the web. Returns titles, URLs and snippets.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
  },
  fetch_url: {
    type: "function",
    function: {
      name: "fetch_url",
      description: "Fetch one web page and return its readable text.",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    },
  },
};

const SKIP_DIRS = new Set(["node_modules", ".git", ".freebuff", "out", "dist", "build", ".next", "data", "assets"]);
const MAX_READ = 200000;

function walk(root, dir, acc, depth = 0) {
  if (depth > 8 || acc.length > 4000) return acc;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (acc.length > 4000) break;
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(root, full, acc, depth + 1); }
    else acc.push(full);
  }
  return acc;
}

function globToRegex(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") { i++; if (pattern[i + 1] === "/") i++; re += "(?:.*[/\\\\])?"; }
      else re += "[^/\\\\]*";
    } else if (c === "?") re += "[^/\\\\]";
    else if ("+.^${}()|[]\\".includes(c)) re += "\\" + c;
    else if (c === "/" || c === "\\") re += "[/\\\\]";
    else re += c;
  }
  return new RegExp("^" + re + "$", "i");
}

function safePath(root, p) {
  const abs = resolve(root, p);
  if (abs !== root && !abs.startsWith(root + sep)) throw new Error(`refused: ${p} is outside the working folder`);
  return abs;
}

function runCommand(root, command) {
  const cmd = String(command || "").trim();
  if (!cmd) throw new Error("refused: empty command");
  if (/[&|;<>`$\r\n]/.test(cmd)) throw new Error("refused: pipes, redirects, $ and && chaining are not allowed; run one program per call");
  const first = (cmd.match(/^("[^"]+"|'[^']+'|\S+)/) || [""])[0].replace(/^["']|["']$/g, "");
  const base = first.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
  const ALLOWED = new Set(["node", "npx", "npm", "git"]);
  if (!ALLOWED.has(base)) throw new Error(`refused: "${base}" is not allowed (allowed: node, npx, npm, git)`);

  const win = process.platform === "win32";
  const shell = win ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
  const args = win ? ["/d", "/s", "/c", cmd] : ["-c", cmd];

  return new Promise((done) => {
    let out = "", err = "", ended = false;
    const child = spawn(shell, args, { cwd: root, windowsHide: true });
    const cap = (s) => (s.length > 12000 ? s.slice(0, 12000) + "\n… (truncated)" : s);
    const timer = setTimeout(() => {
      if (ended) return;
      try { child.kill(); } catch {}
      ended = true;
      done({ ok: false, exit: null, output: cap(out + err) + "\n(timed out after 10 minutes)" });
    }, 600000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      if (ended) return;
      ended = true; clearTimeout(timer);
      done({ ok: false, exit: null, output: "spawn failed: " + e.message });
    });
    child.on("close", (code) => {
      if (ended) return;
      ended = true; clearTimeout(timer);
      const output = cap(out + (err ? "\n[stderr]\n" + err : ""));
      done({ ok: code === 0, exit: code, output: output.trim() || "(no output)" });
    });
  });
}

function fsHandlers(root) {
  return {
    read_file: ({ path }) => {
      const abs = safePath(root, path);
      const st = statSync(abs);
      if (st.isDirectory()) throw new Error(`${path} is a directory; use list_files`);
      const text = readFileSync(abs, "utf8");
      return text.length > MAX_READ ? text.slice(0, MAX_READ) + "\n… (truncated)" : text;
    },
    write_file: ({ path, content }) => {
      const abs = safePath(root, path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content ?? "");
      return { wrote: path, bytes: Buffer.byteLength(content ?? "") };
    },
    edit_file: ({ path, old_string, new_string }) => {
      const abs = safePath(root, path);
      const before = readFileSync(abs, "utf8");
      const parts = before.split(old_string);
      if (old_string === "" || parts.length === 1) throw new Error("old_string not found in " + path);
      if (parts.length > 2) throw new Error(`old_string appears ${parts.length - 1} times in ${path}; include more context so it is unique`);
      const after = parts.join(new_string ?? "");
      writeFileSync(abs, after);
      return { edited: path, removed: Buffer.byteLength(old_string), added: Buffer.byteLength(new_string ?? "") };
    },
    list_files: ({ pattern }) => {
      const re = globToRegex(pattern || "**/*");
      const rows = walk(root, root, [])
        .map((f) => f.slice(root.length + 1).replace(/\\/g, "/"))
        .filter((rel) => re.test(rel));
      return rows.slice(0, 300).join("\n") || "(no files match " + pattern + ")";
    },
    grep: ({ pattern, path }) => {
      const re = new RegExp(pattern, "i");
      const base = path ? safePath(root, path) : root;
      const hits = [];
      for (const file of walk(base, base, [])) {
        if (hits.length >= 120) break;
        let text;
        try { if (statSync(file).size > 1e6) continue; text = readFileSync(file, "utf8"); } catch { continue; }
        if (text.includes("\u0000")) continue;
        text.split(/\r?\n/).forEach((line, i) => {
          if (hits.length < 120 && re.test(line)) hits.push(`${file.slice(root.length + 1).replace(/\\/g, "/")}:${i + 1}: ${line.trim().slice(0, 200)}`);
        });
      }
      return hits.join("\n") || "(no matches)";
    },
    run_command: ({ command }) => runCommand(root, command),
  };
}

// ---------- web (for fact check) ----------
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n")
    .trim();
}

const webHandlers = {
  web_search: async ({ query }) => {
    const r = await fetch("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query), {
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" },
      signal: AbortSignal.timeout(30000),
    });
    const html = await r.text();
    const rows = [];
    const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) && rows.length < 8) {
      const href = m[1].replace(/&amp;/g, "&");
      const title = htmlToText(m[2]).slice(0, 160);
      const rest = html.slice(m.index, m.index + 2000);
      const snip = (rest.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i) || [])[1];
      rows.push({ title, url: /uddg=/.test(href) ? decodeURIComponent((href.match(/uddg=([^&]+)/) || [])[1] || href) : href, snippet: snip ? htmlToText(snip).slice(0, 300) : "" });
    }
    if (!rows.length) return "No results (search endpoint may be rate limiting). Try fetch_url on a known reference page instead.";
    return rows.map((x) => `- ${x.title}\n  ${x.url}\n  ${x.snippet}`).join("\n");
  },
  fetch_url: async ({ url }) => {
    if (!/^https?:\/\//i.test(url || "")) throw new Error("fetch_url needs an http(s) URL");
    const r = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow", signal: AbortSignal.timeout(30000) });
    const text = htmlToText(await r.text());
    return `HTTP ${r.status} ${url}\n\n` + (text.length > 8000 ? text.slice(0, 8000) + "\n… (truncated)" : text);
  },
};

// ---------- core loop ----------
async function run({ model, system, prompt, defs = [], handlers = {}, maxSteps = 1, json = false, schema }) {
  const messages = [{ role: "system", content: system }, { role: "user", content: prompt }];
  let repairs = 0;
  for (let step = 0; step < maxSteps; step++) {
    const body = { model, messages };
    // Providers recommend a low temperature for tool calling so parameter values stay literal.
    if (defs.length) { body.tools = defs; body.tool_choice = "auto"; body.temperature = Number(process.env.LLM_TEMPERATURE || 0.2); }
    const wantFormat = json && schema && !jsonSchemaUnsupported;
    if (wantFormat) body.response_format = { type: "json_schema", json_schema: { name: "result", schema } };

    let res;
    try {
      res = await chat(body);
    } catch (e) {
      if (wantFormat && (e.status === 400 || e.status === 422 || e.status === 404)) {
        jsonSchemaUnsupported = true;
        continue; // same step again, schema now carried by the prompt only
      }
      throw e;
    }

    if (res.toolCalls.length) {
      messages.push({ role: "assistant", content: res.content || "", tool_calls: res.toolCalls });
      for (const call of res.toolCalls) {
        const name = call.function?.name || "";
        let args = {};
        try { args = typeof call.function?.arguments === "string" ? JSON.parse(call.function.arguments || "{}") : call.function?.arguments || {}; } catch {}
        let result;
        try {
          if (!handlers[name]) throw new Error(`unknown tool "${name}"`);
          result = await handlers[name](args);
        } catch (e) {
          result = { error: e.message };
        }
        messages.push({ role: "tool", tool_call_id: call.id || name, content: typeof result === "string" ? result : JSON.stringify(result) });
      }
      continue;
    }

    const text = (res.content || "").trim();
    if (!json) return { text };
    const parsed = extractJson(text);
    if (parsed.ok) return { json: parsed.value, text };
    if (++repairs > 2) throw new Error("the model did not return valid JSON (" + parsed.error + "): " + text.slice(0, 200));
    messages.push({ role: "assistant", content: text });
    messages.push({ role: "user", content: `That was not valid JSON (${parsed.error}). Reply with only the JSON object, no prose and no code fences.` });
  }
  // Out of tool steps: take the tools away and ask once more, so what was already looked up
  // becomes an answer instead of a failed stage.
  messages.push({
    role: "user",
    content: "You have used all of your steps. Using only what you have already found, give your final answer now. Do not call any tools." + (json ? " Reply with only the JSON object." : ""),
  });
  for (let tries = 0; tries < 3; tries++) {
    const res = await chat({ model, messages });
    const text = (res.content || "").trim();
    if (!json) { if (text) return { text }; continue; }
    const parsed = extractJson(text);
    if (parsed.ok) return { json: parsed.value, text };
    if (tries === 2) break;
    messages.push({ role: "assistant", content: text });
    messages.push({ role: "user", content: `That was not valid JSON (${parsed.error}). Reply with only the JSON object, no prose and no code fences.` });
  }
  throw new Error(`the model stopped without an answer after ${maxSteps} step(s)`);
}

// ---------- public API (same shape the agents already call) ----------
export async function ask(prompt, { schema, system = "You are a sharp short-form video strategist. Be concrete.", model, tools = "" } = {}) {
  const web = /web|fetch|search/i.test(tools || "");
  const sys = [
    system,
    schema ? "Reply with ONE JSON object and nothing else: no prose, no markdown, no code fences. It must match this JSON Schema exactly:\n" + JSON.stringify(schema) : "",
  ].filter(Boolean).join("\n\n");

  const out = await run({
    model: model || modelText(),
    system: sys,
    prompt,
    defs: web ? [T.web_search, T.fetch_url] : [],
    handlers: web ? webHandlers : {},
    maxSteps: web ? Number(process.env.LLM_TOOL_STEPS || 20) : 1,
    json: !!schema,
    schema,
  });
  return schema ? out.json : out.text;
}

const WORK_SYSTEM = `You are an autonomous coding agent working inside ONE project folder. You edit real files with the tools.
Rules:
- Read a file before you change it. Prefer edit_file over rewriting a whole file.
- run_command may only call node, npx, npm or git, one command per call (no pipes, no &&).
- Keep the change as small as the task allows. Do not touch files the task does not need.
- When the work is done, stop calling tools and answer in 2-3 plain sentences: what you changed and the checks you ran.`;

export async function work(prompt, { cwd, tools, model, addDirs = [] } = {}) {
  const root = resolve(cwd || process.cwd());
  const requested = String(tools || "");
  const allow = new Set(["read_file", "list_files"]);
  if (/write|edit/i.test(requested)) { allow.add("write_file"); allow.add("edit_file"); }
  if (/grep/i.test(requested)) allow.add("grep");
  if (/bash|command|node|npx/i.test(requested)) allow.add("run_command");
  if (!requested) { allow.add("write_file"); allow.add("edit_file"); allow.add("grep"); allow.add("run_command"); }
  for (const d of addDirs) if (d) root; // accepted for compatibility; paths are pinned to cwd

  const out = await run({
    model: model || modelVideo(),
    system: WORK_SYSTEM,
    prompt,
    defs: [...allow].map((n) => T[n]),
    handlers: fsHandlers(root),
    maxSteps: Number(process.env.LLM_MAX_STEPS || 60),
  });
  return out.text;
}
