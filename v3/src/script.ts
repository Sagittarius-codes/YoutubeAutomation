import { config } from "./config.ts";
import { chatJSON } from "./llm.ts";
import { CritiqueSchema, HooksSchema, ScriptSchema, type Script, type ScriptLine, type Topic } from "./schemas.ts";
import { log } from "./log.ts";

const HOOK_SYSTEM = `You write opening lines for vertical Shorts that stop the scroll in under 1.5 seconds.

A strong hook is ONE sentence, under 14 words, and creates an information gap the viewer must close. Use concrete nouns. No "did you know", no "in this video", no questions with obvious answers, no hashtags.

Return JSON only: {"hooks":[{"text":"...","mechanic":"why it grips"}]} — give exactly 3.`;

const SCRIPT_SYSTEM = `You write scripts for LogicWeird, a vertical Shorts channel explaining hidden mechanisms.

RULES
- The spoken script only. No camera directions, no scene notes, no labels.
- Beats in order: hook, stakes, escalation, payoff, twist, loop.
  * hook: the given opening line, verbatim.
  * stakes: why it matters / what breaks without it.
  * escalation: 2-3 lines building tension or detail.
  * payoff: the actual mechanism, plainly stated.
  * twist: one surprising consequence.
  * loop: a final line that sends the viewer back to the hook.
- Short sentences. Concrete nouns and verbs. Present tense.
- Every line must be speakable in one breath (roughly 8-22 words).
- Facts must be true and checkable. If unsure of a number, describe it qualitatively.
- Total spoken length {{MIN}} to {{MAX}} seconds at {{WPS}} words per second.

EMPHASIS
- Wrap 1-2 words per line in asterisks to mark vocal stress: the word that carries the
  meaning, e.g. "It is *exactly* 2.54 centimeters."
- Never wrap a whole phrase, never wrap the same word twice in a line, and leave at
  least half the lines unmarked so the stress still means something.
- Commas and full stops are read as real pauses, so punctuate deliberately.

Return JSON only:
{"title":"...","hook":"...","lines":[{"beat":"hook","text":"..."},...],"mood":"dark|curious|uplift|epic"}`;

const CRITIQUE_SYSTEM = `You are a ruthless Shorts editor. Score the script 1-10 on: does the first line stop a scroll, is each line necessary, is the payoff concrete, does it loop.

Return JSON only: {"score":7,"issues":["..."],"improved_lines":[{"beat":"...","text":"..."}]}
improved_lines must be the FULL corrected line list (same beats, same order) when score < 8, otherwise an empty array.`;

export async function writeHooks(topic: Topic): Promise<string[]> {
  const result = await chatJSON({
    tier: "fast",
    system: HOOK_SYSTEM,
    user: `Topic: ${topic.topic}\nAngle: ${topic.angle}\nWhy it is curious: ${topic.why_curious}\n\nWrite 3 hooks.`,
    schema: HooksSchema,
    maxTokens: 700,
    label: "hooks",
  });
  const hooks = result.hooks.map((h) => h.text.trim()).filter(Boolean);
  if (!hooks.length) throw new Error("hooks: model returned no usable hooks");
  return hooks.slice(0, 3);
}

export async function writeScript(topic: Topic, hook: string): Promise<Script> {
  const cfg = config().video;
  const minWords = Math.round(cfg.min_seconds * cfg.words_per_second);
  const maxWords = Math.round(cfg.target_seconds * cfg.words_per_second);
  const system = SCRIPT_SYSTEM.replace("{{MIN}}", String(cfg.min_seconds))
    .replace("{{MAX}}", String(cfg.max_seconds))
    .replace("{{WPS}}", String(cfg.words_per_second));

  const script = await chatJSON({
    tier: "strong",
    system,
    user: [
      `Topic: ${topic.topic}`,
      `Angle: ${topic.angle}`,
      `Mood: ${topic.mood}`,
      `Opening line (use verbatim as the hook beat): "${hook}"`,
      `Target: ${minWords}-${maxWords} words total.`,
    ].join("\n"),
    schema: ScriptSchema,
    maxTokens: 1600,
    label: "script",
  });

  return normaliseScript(script, hook, minWords, maxWords);
}

function normaliseScript(script: Script, hook: string, minWords: number, maxWords: number): Script {
  const lines = script.lines.map((line) => ({ beat: line.beat, text: line.text.trim() })).filter((line) => line.text.length > 0);

  // The hook line must be present and identical so the paid hook call is not wasted.
  const hookIndex = lines.findIndex((line) => line.beat === "hook");
  if (hookIndex === -1) lines.unshift({ beat: "hook", text: hook });
  else lines[hookIndex] = { beat: "hook", text: hook };

  const words = totalWords(lines);
  if (words < minWords) {
    log.warn(`script: ${words} words is below the ${minWords} target; keeping it rather than retrying`);
  }

  // Over-length is trimmed locally, not rejected.
  //
  // v2's habit of re-rolling on a failed constraint is what produced the retry storm.
  // Dropping the least essential lines costs nothing and still ships a coherent video;
  // the hook, payoff and loop are always preserved.
  const trimmed = trimToBudget(lines, maxWords);
  const finalWords = totalWords(trimmed);
  if (finalWords < words) {
    log.info(`script: trimmed ${words} → ${finalWords} words to fit the ${maxWords} budget`);
  }
  return { ...script, hook, lines: trimmed };
}

/** Cuts middle lines until the script fits, never dropping hook, payoff or loop. */
export function trimToBudget(lines: ScriptLine[], maxWords: number): ScriptLine[] {
  if (totalWords(lines) <= maxWords) return lines;

  const protectedBeats = new Set(["hook", "payoff", "twist", "loop"]);
  // Cut from the escalation beats inward, longest line first — the same judgement an
  // editor makes when a script runs long.
  const order = lines
    .map((line, index) => ({ index, weight: protectedBeats.has(line.beat) ? 1000 : line.text.split(/\s+/).length }))
    .sort((a, b) => b.weight - a.weight);

  const removed = new Set<number>();
  let total = totalWords(lines);
  for (const candidate of order) {
    if (total <= maxWords) break;
    if (protectedBeats.has(lines[candidate.index]!.beat)) continue;
    // Never trim to fewer than 6 lines; the renderer needs them for shot coverage.
    if (lines.length - removed.size <= 6) break;
    removed.add(candidate.index);
    total -= lines[candidate.index]!.text.split(/\s+/).filter(Boolean).length;
  }

  // If removing whole lines was not enough, shorten the longest remaining ones.
  let result = lines.filter((_, index) => !removed.has(index));
  if (totalWords(result) > maxWords) {
    result = result.map((line) => {
      const words = line.text.split(/\s+/);
      if (protectedBeats.has(line.beat) || words.length <= 8) return line;
      const allowed = Math.max(8, Math.floor(words.length * 0.75));
      return { ...line, text: words.slice(0, allowed).join(" ").replace(/[,;:]$/, "") + "." };
    });
  }
  return result;
}

export function totalWords(lines: { text: string }[]): number {
  return lines.reduce((sum, line) => sum + line.text.split(/\s+/).filter(Boolean).length, 0);
}

/**
 * One critique call. If the editor scores below 8 and returns a full replacement,
 * that replacement is used. There is no second critique — that is the loop v2 had.
 */
export async function critiqueScript(script: Script): Promise<Script> {
  const rendered = script.lines.map((line, index) => `${index + 1}. [${line.beat}] ${line.text}`).join("\n");
  const critique = await chatJSON({
    tier: "fast",
    system: CRITIQUE_SYSTEM,
    user: `Title: ${script.title}\nOpening hook: ${script.hook}\n\nScript:\n${rendered}`,
    schema: CritiqueSchema,
    maxTokens: 1600,
    label: "critique",
  });

  log.info(`script: editor score ${critique.score}/10${critique.issues.length ? ` — ${critique.issues.slice(0, 3).join("; ")}` : ""}`);

  if (critique.score < 8 && critique.improved_lines.length >= 6) {
    const lines = critique.improved_lines.map((line) => ({ beat: line.beat, text: line.text.trim() })).filter((line) => line.text);
    if (lines.length >= 6) {
      log.info("script: applying the editor's rewrite (single pass, no re-critique)");
      return { ...script, lines };
    }
  }
  return script;
}
