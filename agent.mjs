#!/usr/bin/env node
// Bitsnlogic content agent. Usage:
//   node agent.mjs run              daily pipeline (6 AM task): research -> ... -> asks you to approve
//   node agent.mjs tick             every 30 min: approval -> publish, replies, analytics
//   node agent.mjs step <name> [run]  run one agent (research hooks strategy script factcheck critique style video framecheck cover approval publish).
//                                   Without a run id it uses today's run, or the newest run that has a script.
//   node agent.mjs plan             only research -> fact-checked script, no video (cheap test)
//   node agent.mjs approve <eNN>    approve from the dashboard or the terminal
//   node agent.mjs edit <eNN> "..." ask for a change before publishing
//   node agent.mjs replies | analytics | seed | status | models | login | schedule
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import * as A from "./agents.mjs";
import { runState, cfg, ROOT, contentMap, hookBank, lessons, posted, allRuns, currentRunId, newRunId } from "./lib/store.mjs";
import { ask, work, costSoFar, usageSoFar, listModels, baseUrl, modelText, modelVideo, apiKey } from "./lib/llm.mjs";
import * as yt from "./lib/youtube.mjs";
import * as notify from "./lib/notify.mjs";

const PIPE = ["research", "hooks", "strategy", "script", "factcheck", "critique", "style", "video", "framecheck", "cover", "approval", "publish"];
const PLAN = PIPE.slice(0, 7);

async function pipeline(steps, id = currentRunId()) {
  const s = runState(id);
  if (!contentMap.get().length) A.seed();
  console.log(`Run ${s.date}${s.done.length ? " (resuming after " + s.done.at(-1) + ")" : ""}`);
  for (const step of steps) {
    if (s.done.includes(step)) continue;
    console.log(`> ${step}`);
    s.current = step; s.failed = null; s.save();
    try {
      await A[step](s);
      s.current = null;
    } catch (e) {
      s.current = null; s.failed = step;
      s.note(`${step} FAILED: ${e.message}`);
      await notify.notify(`Content agent stopped at "${step}": ${e.message.slice(0, 300)}`).catch(() => {});
      process.exitCode = 1;
      return s;
    }
    if (step === "approval" && !s.approved) {
      s.save();
      if (s.editRequest) await applyEdit(s);
      return s; // the 30-min tick picks it up again
    }
    s.mark(step);
  }
  const u = usageSoFar();
  console.log(`Done. ${u.prompt + u.completion} tokens this run (${u.prompt} in / ${u.completion} out) on ${modelText()}.`);
  return s;
}

// Which run a command acts on: an explicit id, else today's run if it has a script, else the
// newest run that does (so `step video` after midnight does not land on an empty new run).
function pickRun(id) {
  if (id && id !== "--last") return id;
  if (id !== "--last") {
    const cur = currentRunId();
    if (runState(cur).script) return cur;
  }
  const withScript = allRuns().map((f) => f.replace(".json", "")).reverse().filter((r) => runState(r).script);
  return withScript[0] || currentRunId();
}

async function applyEdit(s) {
  const note = s.editRequest;
  s.editRequest = null; s.asked = false; s.save();
  // Built-in renderer: rewrite the lines, then re-render and ask again.
  if (!cfg().video.project) {
    const c = cfg().script;
    const r = await ask(`The creator asked for this change to episode ${s.episode}: "${note}".
Rewrite the script so the change is applied. Keep the same topic, hook idea and beat structure, ${c.minWords}-${c.maxWords} words, ${c.minLines}-${c.maxLines} lines, the payoff early, and do not add new facts.

${s.script.lines.map((l, i) => `${i} [${(s.script.beats && s.script.beats[i]) || "escalate"}]: ${l}`).join("\n")}`,
      { schema: { type: "object", required: ["slug", "title", "lines"], properties: { slug: { type: "string" }, title: { type: "string" }, lines: { type: "array", items: { type: "string" } } } } });
    s.script = { ...s.script, ...r, beats: A.normalizeBeats(s.script.beats, r.lines.length) };
    s.note(`edit applied: ${r.lines.length} lines, re-rendering`);
    await A.video(s);
    await A.approval(s);
    return;
  }
  await work(`The creator asked for this change to episode ${s.episode}: "${note}".
Apply it in src/ep/${s.episode}.tsx (and in src/scripts.json only if they asked to change words; then also rerun node scripts/make-voice.mjs ${s.episode} and node scripts/make-audio.mjs). Run npx tsc --noEmit, then node scripts/sheet.mjs ${s.episode} 36 and check out/review/${s.episode}.jpg.`,
  { cwd: resolve(ROOT, cfg().video.project), tools: "Read,Edit,Write,Glob,Grep,Bash(node:*),Bash(npx tsc:*)" });
  execFileSync("node", ["scripts/render.mjs", s.episode], { cwd: resolve(ROOT, cfg().video.project), stdio: "inherit" });
  s.note("edit applied and re-rendered, asking again");
  await A.approval(s);
}

const [cmd, arg] = process.argv.slice(2);
switch (cmd) {
  case "run": await pipeline(PIPE, arg === "--new" ? newRunId() : currentRunId()); break;
  case "plan": { const s = await pipeline(PLAN, arg === "--new" ? newRunId() : currentRunId()); if (s.script) console.log("\n" + s.script.title + "\n" + s.script.lines.map((l, i) => `${i}: ${l}`).join("\n")); break; }
  case "tick": {
    // Any run from the last 3 days that is waiting for approval or publish.
    for (const f of allRuns().slice(-6)) {
      const id = f.replace(".json", ""), s = runState(id);
      if (Date.now() - new Date(s.date.slice(0, 10)) < 3 * 864e5 && s.done.includes("cover") && !s.done.includes("publish")) await pipeline(PIPE, id);
    }
    await A.replies().catch((e) => console.log("  reply failed: " + e.message));
    await A.analytics().catch((e) => console.log("  analytics failed: " + e.message));
    break;
  }
  case "step": {
    const id = pickRun(process.argv[4]);
    console.log(`Run ${id}`);
    const s = runState(id); s.current = arg; s.failed = null; s.save();
    try { await A[arg](s); s.current = null; s.mark(arg); }
    catch (e) { s.current = null; s.failed = arg; s.note(`${arg} FAILED: ${e.message}`); process.exitCode = 1; }
    break;
  }
  case "dashboard": (await import("./lib/dashboard.mjs")).serve(Number(arg) || 4777); break;
  case "approve": notify.approveLocal(arg); console.log(`Approved ${arg}. The next tick (or: node agent.mjs tick) will publish it.`); break;
  case "research": { const s = runState(currentRunId()); await A.research(s); s.mark("research"); break; }
  case "replies": await A.replies(); break;
  case "analytics": await A.analytics(); break;
  case "seed": A.seed(); break;
  case "login": await yt.login(); break;
  case "edit": {
    const note = process.argv.slice(3).join(" ").trim();
    if (!arg || !note) { console.log('Usage: node agent.mjs edit e41 "make the hook punchier"'); break; }
    notify.requestEdit(arg, note);
    console.log(`Edit requested for ${arg}: "${note}". The next run applies it and re-renders: node agent.mjs run`);
    break;
  }
  case "models": {
    try {
      const list = await listModels();
      console.log(`Provider: ${baseUrl()}`);
      console.log(`Now using: text ${modelText()} | video ${modelVideo()}`);
      console.log(list.length ? "\nModels your key can call:" : "\nYour key lists no models.");
      for (const m of list.slice(0, 40)) console.log(`  ${m.id}${m.tools ? "" : "  (no tool calls)"}`);
      if (list.length > 40) console.log(`  … ${list.length - 40} more`);
      console.log("\nPut the one you want in .env as LLM_MODEL_TEXT=... and LLM_MODEL_VIDEO=... (tool calls are needed for the video steps).");
    } catch (e) { console.log("models FAILED: " + e.message); process.exitCode = 1; }
    break;
  }
  case "status": {
    const m = contentMap.get();
    console.log(`Hook bank: ${hookBank.get().length} | Content map: ${m.length} (${m.filter((x) => x.status === "proven").length} proven, ${m.filter((x) => x.status === "made").length} made) | Lessons: ${lessons.get().length} | Posted by agent: ${posted.get().length}`);
    console.log(`Brain: ${baseUrl()}`);
    console.log(`  text model ${modelText()} | video model ${modelVideo()} | AI key ${apiKey() ? "yes" : "NO (add LLM_API_KEY to .env)"}`);
    console.log(`Keys: YouTube API ${yt.hasKey() ? "yes" : "NO"} | YouTube login ${yt.hasOAuth() ? "yes" : "NO"} | phone webhook ${notify.hasWebhook() ? "yes" : "no"}`);
    const waiting = notify.pending();
    console.log(waiting.length ? `Approvals waiting for you: ${waiting.join(", ")} (node agent.mjs approve <ep>)` : "Approvals: nothing pending");
    const last = allRuns().at(-1);
    if (last) { const s = runState(last.replace(".json", "")); console.log(`Last run ${s.date}: done ${s.done.join(" > ") || "-"}\n` + s.log.slice(-8).join("\n")); }
    break;
  }
  case "schedule": {
    const node = process.execPath, here = resolve(ROOT, "agent.mjs");
    const mk = (name, sched, sub) => execFileSync("schtasks", ["/Create", "/F", "/TN", name, "/TR", `cmd /c cd /d "${ROOT}" && "${node}" "${here}" ${sub} >> "${ROOT}\\data\\agent.log" 2>&1`, ...sched], { stdio: "inherit" });
    mk("Bitsnlogic Agent Daily", ["/SC", "DAILY", "/ST", "06:00"], "run");
    mk("Bitsnlogic Agent Tick", ["/SC", "MINUTE", "/MO", "30"], "tick");
    console.log("Scheduled: daily run at 06:00, tick every 30 min. Log: data/agent.log. Remove with: schtasks /Delete /TN \"Bitsnlogic Agent Daily\" /F");
    break;
  }
  default: console.log(readFileSyncHelp());
}
function readFileSyncHelp() { return "Commands: run | plan | tick | dashboard | step <name> | approve <eNN> | edit <eNN> \"note\" | replies | analytics | seed | status | models | login | schedule"; }
