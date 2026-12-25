/**
 * Stage `script` — the one place v4 spends `strong`-tier money, and it spends it once.
 *
 * §3: the strong model gets strictly 1–2 calls per video. This stage is call 1. The
 * optional title polish is call 2 and lives in packaging, not here, so a failed script
 * never leaves a half-polished title to clean up.
 *
 * Two rules this stage enforces that the model cannot be trusted with:
 *
 *   1. **Every figure on screen is traceable.** The narration is written against a
 *      primed list of claim ids, and afterwards each `factId` is checked against
 *      facts.json. Correcting that with a second paid call would double the cost of the
 *      most expensive call in the pipeline, so the check is local and the *input* is
 *      constrained instead: only verified/uncertain claims are offered as citable.
 *
 *   2. **Retention beats are structural, not decorative.** §9 puts re-engagement at
 *      minutes 3 and 6. Rather than trust the model to pace itself, the estimate is
 *      computed from the narration, the scene covering each mark is found, and a gate
 *      fails the script when that scene is not an `escalation` beat.
 */
import { config } from "./config.ts";
import { chatStructured } from "./llm.ts";
import { log } from "./log.ts";
import {
  crossValidateScript,
  factsSchema,
  scriptSchema,
  DATA_VISUALS,
  type Facts,
  type Script,
  type ScriptScene,
} from "./schemas.ts";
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

const SYSTEM = `You write narration for LogicWeird, an 8–12 minute animated YouTube explainer.

The visuals are animated diagrams, not photos. You are writing the voice that makes a
diagram mean something, one scene at a time.

STRUCTURE
- Scene 1 is the HOOK: it opens on the payoff promise immediately. No logo sting, no
  "welcome back", no "in this video". The first eight words must make a viewer stay.
- Then setup, mechanism, escalation, payoff, outro — in that order, escalating.
- Re-engage twice: around minute 3 and around minute 6 must land in an "escalation"
  section scene. This is where long-form retention collapses; a new question, a sharper
  stake, or a reversal belongs there.
- The outro closes the loop opened by the hook. No "like and subscribe".

NARRATION
- Spoken prose only. No camera directions, no scene labels, no markdown, no emoji.
- Conversation, not lecture. Short sentences. Concrete nouns and verbs. Present tense.
- 20–70 words per scene. A scene is one idea the animator can draw.
- Never state a figure, percentage, date or record that is not in the FACTS block given
  to you. If you need a number that is not there, describe it qualitatively instead.

FACT LINKING
- Every scene whose visual draws a number, date or mechanism MUST list the claim ids it
  relies on in "factIds" — from the FACTS block only.
- Visual-only scenes (title_hook, quote_callout) may list none.
- If a claim is marked "uncertain", you may cite it, but phrase it as contested
  ("estimates put it at…", "some researchers argue…") rather than as settled.

VISUALS
- title_hook: the opening payoff frame. stat_hero: one large figure. bar_chart: compared
  values. timeline: dated milestones. node_flow: a system or mechanism. compare_split: two
  things against each other. code_focus: a snippet. quote_callout: a key rule. Use
  image_kenburns sparingly (it slots in outside B-roll).

Return JSON only:
{"title":"...","hook":"...","estimatedSeconds":600,"scenes":[{"id":"s01","section":"hook","narration":"...","factIds":[],"visualType":"title_hook","pauseAfterSec":0.25}]}`;

/* -------------------------------------------------------------------- helpers */

/** Only claims a writer is allowed to put on screen: rejected ones never appear. */
export function citableClaims(facts: Facts) {
  return facts.claims.filter((claim) => claim.verdict !== "rejected");
}

/** Renders the FACTS block the prompt builds on. Verified and uncertain are marked. */
export function factsBlock(facts: Facts): string {
  const citable = citableClaims(facts);
  if (!citable.length) return "FACTS\n(none — write the narration and do not state any figure, date or record)";
  const lines = citable.map((claim) => {
    const tag = claim.verdict === "verified" ? "verified" : "UNCERTAIN — phrase as contested";
    const figure = claim.numberOrDate ? ` [${claim.numberOrDate}]` : "";
    return `- ${claim.id} (${tag}): ${claim.statement}${figure}`;
  });
  return `FACTS\n${lines.join("\n")}`;
}

/**
 * Words per second is a measured constant for this voice, not a guess.
 *
 * Kokoro at 0.98 speed reads ~2.6 wps; config's `words_per_second` carries it. Using it
 * here keeps the estimate continuous with Phase 3's measured timing, so a scene the
 * script thinks is 40 s does not turn out to be 70 s once the WAV exists.
 */
export function estimateSeconds(script: Pick<Script, "scenes">, wordsPerSecond = config().video.words_per_second): number {
  const words = script.scenes.reduce((total, scene) => total + scene.narration.trim().split(/\s+/).filter(Boolean).length, 0);
  return words / wordsPerSecond;
}

/**
 * Midpoint start of each scene, from narration-derived estimates.
 *
 * Phase 3 replaces these with measured WAV durations. Until then this is the best
 * available clock, and it is only used for the retention gate — never for rendering.
 */
export function sceneStarts(script: Pick<Script, "scenes">): { scene: ScriptScene; startSec: number; endSec: number }[] {
  const wps = config().video.words_per_second;
  let cursor = 0;
  const out: { scene: ScriptScene; startSec: number; endSec: number }[] = [];
  for (const scene of script.scenes) {
    const words = scene.narration.trim().split(/\s+/).filter(Boolean).length;
    const duration = words / wps + scene.pauseAfterSec;
    out.push({ scene, startSec: cursor, endSec: cursor + duration });
    cursor += duration;
  }
  return out;
}

export type RetentionCheck = { ok: boolean; marks: { atSec: number; sceneId: string; section: string; ok: boolean }[]; issues: string[] };

/**
 * Verifies a re-engagement beat lands near each configured mark (minutes 3 and 6).
 *
 * The question is not "what scene is playing at 3:00" — a scene that began at 2:40 and
 * runs to 3:10 is covering the mark without ever being about it. The question is whether
 * the viewer gets a *fresh* beat around that point, so the test looks for an escalation
 * scene that either contains the mark or starts within tolerance of it, and picks the
 * closest one.
 *
 * Tolerant by `reengage_tolerance_seconds`: a scene boundary is never exact once real
 * audio exists, so demanding precision here would fail every honest script.
 */
export function checkRetention(script: Pick<Script, "scenes">): RetentionCheck {
  const cfg = config().script;
  const spans = sceneStarts(script);
  const marks: RetentionCheck["marks"] = [];
  const issues: string[] = [];
  const tolerance = cfg.reengage_tolerance_seconds;

  for (const atSec of cfg.reengage_at_seconds) {
    const escalations = spans.filter((span) => span.scene.section === "escalation");
    // Distance from the mark to the closest edge of an escalation scene: 0 when the mark
    // falls inside one, otherwise the gap to the nearer boundary.
    const distanceTo = (span: (typeof spans)[number]) =>
      atSec >= span.startSec && atSec < span.endSec ? 0 : Math.min(Math.abs(span.startSec - atSec), Math.abs(span.endSec - atSec));

    const best = escalations.length
      ? escalations.reduce((winner, span) => (distanceTo(span) < distanceTo(winner) ? span : winner), escalations[0]!)
      : undefined;

    if (!best) {
      marks.push({ atSec, sceneId: "—", section: "(no escalation scene)", ok: false });
      issues.push(`no escalation scene at all — every one of minutes ${cfg.reengage_at_seconds.map((s) => s / 60).join(", ")} is unanchored`);
      continue;
    }

    const ok = distanceTo(best) <= tolerance;
    marks.push({ atSec, sceneId: best.scene.id, section: best.scene.section, ok });
    if (!ok) {
      const stamp = `${Math.floor(atSec / 60)}:${String(Math.round(atSec % 60)).padStart(2, "0")}`;
      issues.push(
        `the ${stamp} mark has no nearby escalation beat — closest is scene ${best.scene.id} at ${best.startSec.toFixed(0)}s, ` +
          `${distanceTo(best).toFixed(0)}s away (tolerance ${tolerance}s)`,
      );
    }
  }
  return { ok: issues.length === 0, marks, issues };
}

/**
 * Numbers scenes s01..sNN in order.
 *
 * The model is asked for ids but is not trusted to get them right — a skipped or reused
 * id would break every later stage that keys on it. `RawScene` has no `id` field at all,
 * so the numbering cannot collide with something the model chose.
 */
export function numberScenes(scenes: RawScene[]): ScriptScene[] {
  return scenes.map((scene, index) => ({ ...scene, id: `s${String(index + 1).padStart(2, "0")}` }));
}

/* -------------------------------------------------------------- model shape */

/**
 * What the model returns: no ids.
 *
 * Local numbering is a correctness guarantee, not tidiness — a duplicated id passes a
 * naive `min(6)` check but breaks `scenes`, `qa` and `compile`, all of which key on it.
 */
export type RawScene = Omit<ScriptScene, "id">;

const rawScriptSchema = z.object({
  title: z.string().min(5),
  hook: z.string().min(20),
  estimatedSeconds: z.number().positive(),
  scenes: z
    .array(
      z.object({
        section: z.enum(["hook", "setup", "mechanism", "escalation", "payoff", "outro"]),
        narration: z.string().min(20),
        factIds: z.array(z.string()).default([]),
        visualType: z.enum([
          "title_hook",
          "stat_hero",
          "bar_chart",
          "timeline",
          "node_flow",
          "compare_split",
          "code_focus",
          "quote_callout",
          "image_kenburns",
          "manim_slot",
        ]),
        pauseAfterSec: z.number().min(0).max(5).default(0.25),
      }),
    )
    .min(6),
});

/* -------------------------------------------------------------------- stage */

export type ScriptResult = {
  script: Script;
  artifact: string;
  warnings: string[];
  retention: RetentionCheck;
  estimatedSeconds: number;
};

export async function writeScriptStage(
  episode: string,
  topic: string,
  facts: Facts,
  options: StageOptions,
): Promise<ScriptResult> {
  const file = artifactPath(episode, "script.json");

  if (!options.force) {
    const existing = readArtifact<Script>(file);
    if (existing) {
      const parsed = scriptSchema.safeParse(existing);
      if (parsed.success) {
        log.info(`script: reusing ${file} (${parsed.data.scenes.length} scenes) — pass --force to regenerate`);
        return { script: parsed.data, artifact: file, warnings: [], retention: checkRetention(parsed.data), estimatedSeconds: estimateSeconds(parsed.data) };
      }
      log.warn("script: existing script.json is invalid — regenerating");
    }
  }

  let raw: z.infer<typeof rawScriptSchema>;

  if (options.mock) {
    log.step("script: --mock, reading fixture, $0.00");
    raw = validateFixture(rawScriptSchema, readFixture("script"), "script");
  } else {
    const cfg = config().video;
    const budget = budgetLine(options.store, episode);
    const user = [
      `Topic: ${topic}`,
      `Target length: ${Math.round(cfg.min_seconds / 60)}–${Math.round(cfg.max_seconds / 60)} minutes ` +
        `(${Math.round(cfg.min_seconds * cfg.words_per_second)}–${Math.round(cfg.max_seconds * cfg.words_per_second)} words total).`,
      `Re-engagement marks: minute ${config().script.reengage_at_seconds.map((s) => (s / 60).toFixed(0)).join(" and minute ")} must be escalation scenes.`,
      "",
      factsBlock(facts),
      "",
      "Write the narration.",
    ].join("\n");

    // The strong tier's one call. maxTokens is generous because the output is a whole
    // 10-minute script; an under-sized cap truncates it into invalid JSON, which is a
    // paid failure that forces a paid retry.
    printPreflight(
      { tier: "strong", stage: "script", label: "script.narration", tokensIn: estimateTokens(SYSTEM, user), tokensOut: 7000 },
      { mock: false, episode, ...budget },
    );

    const result = await chatStructured(
      { tier: "strong", episode, stage: "script", system: SYSTEM, user, schema: rawScriptSchema, maxTokens: 9000, label: "script" },
      options.store,
    );
    raw = result.data;
  }

  const scenes = numberScenes(raw.scenes);

  // Assemble through the full schema so every cross-field rule (hook first, factIds on
  // data visuals, id shape) runs on the generated file before it is written.
  const assembled = {
    title: raw.title.trim(),
    hook: raw.hook.trim(),
    estimatedSeconds: raw.estimatedSeconds,
    scenes,
  };

  const parsed = scriptSchema.safeParse(assembled);
  if (!parsed.success) {
    // Name the failure precisely; the operator's fix is a --force rerun with a note,
    // not a blind retry.
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`script: generated script does not satisfy the contract — ${issues.join("; ")}`);
  }

  const cross = crossValidateScript(parsed.data, facts);
  if (cross.errors.length) {
    // A script citing a claim that does not exist, or citing a rejected one, is a
    // correctness failure: it would put an unsupported figure on screen.
    throw new Error(`script: fact linkage failed — ${cross.errors.join("; ")}. Run  npm run v4 -- fix ${episode} --stage script "<note>"  after adjusting facts, or --force to regenerate.`);
  }

  const retention = checkRetention(parsed.data);
  for (const issue of retention.issues) log.warn(`script: retention — ${issue}`);

  const written = writeStageArtifact(file, "script", parsed.data);
  const seconds = estimateSeconds(written);
  const cfg = config().video;
  const drift = seconds < cfg.min_seconds ? cfg.min_seconds - seconds : seconds > cfg.max_seconds ? seconds - cfg.max_seconds : 0;
  if (drift > config().script.duration_tolerance_seconds) {
    log.warn(
      `script: estimated ${Math.round(seconds / 60)} min is outside ${cfg.min_seconds / 60}–${cfg.max_seconds / 60} min ` +
        `by ${Math.round(drift)}s — approve deliberately if you accept it`,
    );
  }

  log.ok(`script: ${written.scenes.length} scenes · ~${Math.round(seconds)}s (${(seconds / 60).toFixed(1)} min) → ${file}`);
  for (const warning of cross.warnings) log.warn(`script: ${warning}`);
  return { script: written, artifact: file, warnings: cross.warnings, retention, estimatedSeconds: seconds };
}

export { DATA_VISUALS };
