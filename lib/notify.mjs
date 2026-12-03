// "Today's Short is ready. Approve / Edit" — in the dashboard or the terminal, no Telegram.
//   dashboard: node agent.mjs dashboard  ->  http://127.0.0.1:4777, click the approval node
//   terminal : node agent.mjs approve e41   /   node agent.mjs edit e41 "make the hook punchier"
// Approval state lives in data/approvals/<episode>.txt: "PENDING", "APPROVED ..." or "EDIT: ...".
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./store.mjs";

const dir = () => join(DATA, "approvals");
const file = (ep) => join(dir(), ep + ".txt");
export const dashboardUrl = () => process.env.DASHBOARD_URL || "http://127.0.0.1:4777";

function ensure() { mkdirSync(dir(), { recursive: true }); }
function write(ep, body) { ensure(); writeFileSync(file(ep), body); }

export const hasWebhook = () => !!process.env.NOTIFY_WEBHOOK_URL;

export async function notify(text) {
  console.log("  [notify] " + text);
  try {
    ensure();
    appendFileSync(join(DATA, "notify.log"), `${new Date().toISOString()} ${String(text).replace(/\s+/g, " ")}\n`);
  } catch {}
  const url = process.env.NOTIFY_WEBHOOK_URL;
  if (!url) return;
  try {
    // Discord wants {content}, Slack wants {text}; sending both is harmless to each.
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, text }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    console.log("  [notify] webhook failed: " + e.message);
  }
}

export async function askApproval(ep, { text, video, cover } = {}) {
  write(ep, [
    "PENDING " + new Date().toISOString(),
    String(text || "").replace(/\r?\n/g, " "),
    "Video: " + (video || "-"),
    "Cover: " + (cover || "-"),
    "",
    "Approve:  node agent.mjs approve " + ep,
    "Or open " + dashboardUrl() + " and press Approve.",
    "Change:   node agent.mjs edit " + ep + ' "what to change"',
  ].join("\n"));
  console.log(`  Waiting for your approval of ${ep}.`);
  console.log(`    dashboard: ${dashboardUrl()}`);
  console.log(`    terminal : node agent.mjs approve ${ep}   |   node agent.mjs edit ${ep} "your note"`);
  if (video) console.log(`    video    : ${video}`);
  if (hasWebhook()) await notify(`${ep} is ready for approval: ${text || ""}`).catch(() => {});
}

// "ok" | "edit:<note>" | null (still waiting)
export async function checkApproval(ep) {
  if (!existsSync(file(ep))) return null;
  const body = readFileSync(file(ep), "utf8").trim();
  if (/^APPROVED/i.test(body)) return "ok";
  const edit = body.match(/^EDIT:\s*([\s\S]+)$/m);
  if (edit) return "edit:" + edit[1].trim();
  return null;
}

export function approveLocal(ep) { write(ep, "APPROVED " + new Date().toISOString() + "\n"); }

export function requestEdit(ep, note) {
  if (!note || !String(note).trim()) throw new Error("an edit needs a note");
  write(ep, "EDIT: " + String(note).replace(/\r?\n+/g, " ").trim() + "\n" + new Date().toISOString() + "\n");
}

// Episodes still waiting on you (used by `status` and the dashboard pill).
export function pending() {
  try {
    return readdirSync(dir())
      .filter((f) => f.endsWith(".txt"))
      .map((f) => ({ episode: f.replace(/\.txt$/, ""), body: readFileSync(join(dir(), f), "utf8") }))
      .filter((x) => /^PENDING/i.test(x.body.trim()))
      .map((x) => x.episode);
  } catch {
    return [];
  }
}
