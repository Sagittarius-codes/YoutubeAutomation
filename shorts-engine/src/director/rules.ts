import type { Shot } from "../core/schemas.ts";
import type { Skin } from "../core/schemas.ts";
import { loadEngineConfig } from "../core/config.ts";

const FORBIDDEN = /\b(text|logo|brand|watermark|real person|celebrity|copyrighted character)\b/i;

export type ShotRuleContext = {
  lines: string[];
  beats: string[];
  seconds: number;
  skin: Skin;
};

/** Applies the section 13 rules, mutating a copy and returning it with a list of fixes. */
export function enforceShotRules(shots: Shot[], ctx: ShotRuleContext): { shots: Shot[]; fixes: string[] } {
  const fixes: string[] = [];
  const next = shots.map((shot, index) => ({ ...shot, idx: index }));

  if (!next.length) return { shots: next, fixes: ["empty shot list"] };
  next[0]!.startWord = 0;
  next[0]!.heroImage = true;

  const aiShots = next.filter((shot) => shot.kind === "ai_image");
  for (const shot of next) shot.heroImage = false;
  next[0]!.heroImage = true;
  const payoffIndex = ctx.beats.findIndex((beat) => /payoff|outcome|final answer|what it means|truth/i.test(beat));
  const payoffShot =
    next.find((shot) => shot.lineIndex === Math.max(0, payoffIndex)) ??
    [...next].reverse().find((shot) => shot.kind === "ai_image") ??
    next[next.length - 1]!;
  payoffShot.heroImage = true;
  fixes.push(`hero images: shot 0 and shot ${payoffShot.idx}`);

  const stockCfg = (loadEngineConfig() as { stock?: { enabled?: boolean; max_share?: number } }).stock;
  const stockEnabled = stockCfg?.enabled === true;
  const maxStock = stockEnabled ? Math.floor(next.length * (stockCfg?.max_share ?? 0.25)) : 0;
  const stockCount = next.filter((shot) => shot.kind === "stock").length;
  if (stockCount > maxStock) {
    let toConvert = stockCount - maxStock;
    for (const shot of next) {
      if (toConvert <= 0) break;
      if (shot.kind === "stock") {
        shot.kind = "ai_image";
        shot.prompt = shot.prompt || `${shot.stockQuery ?? "real world texture"}, ${ctx.skin.image_style_prefix}`;
        toConvert--;
      }
    }
    fixes.push(`converted ${stockCount - maxStock} stock shots to AI images (max ${maxStock})`);
  }

  for (const shot of next) {
    if (shot.kind === "ai_image") {
      let prompt = (shot.prompt ?? "").replace(FORBIDDEN, "").trim();
      if (!prompt) prompt = `conceptual illustration of ${shot.overlayText ?? "the described mechanism"}`;
      if (!prompt.toLowerCase().includes(ctx.skin.image_style_prefix.slice(0, 20).toLowerCase())) {
        prompt = `${prompt.replace(/\.$/, "")}, ${ctx.skin.image_style_prefix}`;
      }
      shot.prompt = prompt;
    }
    if (shot.kind === "stock" && !stockEnabled) {
      shot.kind = "ai_image";
      shot.prompt = `documentary photograph of ${shot.overlayText ?? "the subject"}, ${ctx.skin.image_style_prefix}`;
    }
    if (shot.overlayText && shot.overlayText.split(/\s+/).length > 4) {
      shot.overlayText = shot.overlayText.split(/\s+/).slice(0, 4).join(" ");
    }
    const lineWords = (ctx.lines[shot.lineIndex] ?? "").split(/\s+/).length;
    shot.startWord = Math.max(0, Math.min(shot.startWord, Math.max(0, lineWords - 1)));
    shot.endWord = Math.max(shot.startWord, Math.min(shot.endWord, Math.max(0, lineWords - 1)));
  }

  for (let i = 2; i < next.length; i++) {
    if (next[i]!.motion === next[i - 1]!.motion && next[i]!.motion === next[i - 2]!.motion) {
      next[i]!.motion = next[i]!.motion === "zoom_in" ? "pan_right" : "zoom_in";
      fixes.push(`motion repeated three times at shot ${i}`);
    }
  }

  const transitionCounts = new Map<string, number>();
  for (const shot of next) {
    const count = (transitionCounts.get(shot.transitionIn) ?? 0) + 1;
    if (count > 3 && shot.transitionIn !== "cut") {
      shot.transitionIn = "cut";
      fixes.push(`transition '${shot.transitionIn}' capped at 3`);
    } else {
      transitionCounts.set(shot.transitionIn, count);
    }
  }

  if (next.filter((shot) => shot.sfxCue === "riser").length > 1) {
    let seen = false;
    for (const shot of next) {
      if (shot.sfxCue !== "riser") continue;
      if (seen) shot.sfxCue = "none";
      seen = true;
    }
    fixes.push("more than one riser removed");
  }

  if (!aiShots.length) fixes.push("no AI images requested; fill shots will use generated stills");
  return { shots: next, fixes };
}

export function shotWordRanges(shots: Shot[]): { startWord: number; endWord: number }[] {
  return shots.map((shot) => ({ startWord: shot.startWord, endWord: shot.endWord }));
}

/** Average shot length must stay between 1.4 and 2.4 seconds. */
export function averageShotLength(shots: number, seconds: number): number {
  return seconds / Math.max(1, shots);
}
