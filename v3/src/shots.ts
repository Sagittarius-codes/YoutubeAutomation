import { chatJSON } from "./llm.ts";
import { ShotsSchema, type Script, type Shot } from "./schemas.ts";
import { log } from "./log.ts";

const SYSTEM = `You are the visual director for a vertical Shorts channel. Turn a spoken script into a shot list.

You get numbered script lines. Return 12-14 shots covering the whole script in order.

For each shot choose a kind:
- "photo": a cinematic still. This is the default and should be most shots.
- "number": one big number on screen (use for stats).
- "compare": a split A/B visual.
- "diagram": a simple mechanism shown as bars or arrows.
- "quote": one short punchy sentence on a plate.

For "photo" shots, image_prompt must be a literal description of a photograph:
  subject, setting, lighting, lens and mood. Example:
  "macro photograph of a steel ball bearing resting on a scratched workbench, warm side light, shallow depth of field, dust in the air"
  Never mention text, letters, logos, charts or UI. Never describe an abstract concept — describe a physical scene that represents it.

Rules:
- Every line of the script must be covered by at least one shot, in order.
- Hero shots (the most striking visual) get "hero": true — at most 2 total.
- Vary motion across shots; never repeat the same motion twice in a row.
- overlay: for number/compare/quote only, 1-6 words. Empty string for photo.

Return JSON only: {"shots":[{"idx":0,"line_index":0,"kind":"photo","image_prompt":"...","motion":"zoom_in","overlay":"","hero":true}]}`;

export async function planShots(script: Script): Promise<Shot[]> {
  const rendered = script.lines.map((line, index) => `${index} [${line.beat}]: ${line.text}`).join("\n");

  const result = await chatJSON({
    tier: "fast",
    system: SYSTEM,
    user: `Title: ${script.title}\nMood: ${script.mood}\n\nScript:\n${rendered}\n\nReturn the shot list.`,
    schema: ShotsSchema,
    maxTokens: 2200,
    label: "shots",
  });

  return normalise(result.shots, script.lines.length);
}

/**
 * Enforces the invariants the renderer depends on: sequential indexes, valid line
 * references, photographic prompts for photo shots, and at most two hero images.
 */
function normalise(shots: Shot[], lineCount: number): Shot[] {
  const sorted = [...shots].sort((a, b) => a.idx - b.idx);
  let heroes = 0;
  const out: Shot[] = [];
  let lastMotion = "";

  for (const shot of sorted) {
    const lineIndex = Math.max(0, Math.min(lineCount - 1, shot.line_index));
    let kind = shot.kind;
    let prompt = shot.image_prompt.trim();

    // A photo shot without a description cannot be generated; downgrade to quote.
    if (kind === "photo" && prompt.length < 12) {
      kind = "quote";
      prompt = "";
    }
    if (kind !== "photo") prompt = "";

    let motion = shot.motion;
    if (motion === lastMotion) {
      const order: Shot["motion"][] = ["zoom_in", "pan_left", "zoom_out", "tilt_up", "pan_right", "tilt_down"];
      motion = order[(order.indexOf(motion) + 1) % order.length]!;
    }
    lastMotion = motion;

    const hero = shot.hero && heroes < 2;
    if (hero) heroes++;

    out.push({
      idx: out.length,
      line_index: lineIndex,
      kind,
      image_prompt: prompt,
      motion,
      overlay: kind === "photo" ? "" : shot.overlay.trim().slice(0, 80),
      hero,
    });
  }

  // Cover any script line the model skipped so no beat goes unillustrated.
  const covered = new Set(out.map((shot) => shot.line_index));
  for (let line = 0; line < lineCount; line++) {
    if (covered.has(line)) continue;
    out.push({
      idx: out.length,
      line_index: line,
      kind: "quote",
      image_prompt: "",
      motion: "zoom_in",
      overlay: "",
      hero: false,
    });
  }

  if (out.length > 18) log.warn(`shots: trimmed ${out.length - 18} excess shots`);
  return out.slice(0, 18).map((shot, index) => ({ ...shot, idx: index }));
}
