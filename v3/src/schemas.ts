import { z } from "zod";

/**
 * All model output is validated here. Every schema is deliberately tolerant of the
 * shapes small models actually emit, while still guaranteeing the fields the renderer
 * and the voice stage require. One repair pass is allowed in llm.ts, never a loop.
 */

export const BeatSchema = z.enum(["hook", "stakes", "escalation", "payoff", "twist", "loop"]);
export type Beat = z.infer<typeof BeatSchema>;

export const TopicSchema = z.object({
  topic: z.string().min(3).max(120),
  angle: z.string().min(3).max(300),
  why_curious: z.string().min(3).max(400),
  mood: z.enum(["dark", "curious", "uplift", "epic"]).catch("curious"),
});
export type Topic = z.infer<typeof TopicSchema>;

export const HooksSchema = z.object({
  hooks: z
    .array(
      z.object({
        text: z.string().min(8).max(160),
        mechanic: z.string().max(200).catch("information gap"),
      }),
    )
    .min(1)
    .max(6),
});
export type Hooks = z.infer<typeof HooksSchema>;

export const ScriptLineSchema = z.object({
  beat: BeatSchema,
  // Spoken text. Short, one idea, no stage directions.
  text: z.string().min(1).max(400),
});
export type ScriptLine = z.infer<typeof ScriptLineSchema>;

export const ScriptSchema = z.object({
  title: z.string().min(3).max(120),
  hook: z.string().min(8).max(200),
  lines: z.array(ScriptLineSchema).min(6).max(18),
  mood: z.enum(["dark", "curious", "uplift", "epic"]).catch("curious"),
});
export type Script = z.infer<typeof ScriptSchema>;

export const CritiqueSchema = z.object({
  // 1-10. Below the threshold the script is rewritten once, then accepted as-is.
  score: z.number().min(1).max(10),
  issues: z.array(z.string().max(300)).max(8).default([]),
  improved_lines: z.array(ScriptLineSchema).max(18).default([]),
});
export type Critique = z.infer<typeof CritiqueSchema>;

export const ClaimSchema = z.object({
  line_index: z.number().int().min(0),
  claim: z.string().min(3).max(300),
  // Only "major" claims block a publish; minor ones get softened, not retried.
  severity: z.enum(["major", "minor"]).catch("minor"),
});
export const ClaimsSchema = z.object({
  claims: z.array(ClaimSchema).max(12).default([]),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const VerdictSchema = z.object({
  line_index: z.number().int().min(0),
  verdict: z.enum(["supported", "overstated", "unsupported", "unverifiable"]).catch("unverifiable"),
  corrected: z.string().max(400).default(""),
  note: z.string().max(300).default(""),
});
export const VerdictsSchema = z.object({
  verdicts: z.array(VerdictSchema).max(12).default([]),
});
export type Verdict = z.infer<typeof VerdictSchema>;

export const ShotKindSchema = z.enum(["photo", "number", "compare", "diagram", "quote"]);
export type ShotKind = z.infer<typeof ShotKindSchema>;

export const ShotSchema = z.object({
  idx: z.number().int().min(0),
  line_index: z.number().int().min(0),
  kind: ShotKindSchema.catch("photo"),
  // A literal photographic description for the image model. No text, no logos.
  image_prompt: z.string().max(600).default(""),
  motion: z.enum(["zoom_in", "zoom_out", "pan_left", "pan_right", "tilt_up", "tilt_down"]).catch("zoom_in"),
  // Optional on-screen words for number/compare/quote shots.
  overlay: z.string().max(80).default(""),
  hero: z.boolean().catch(false),
});
export const ShotsSchema = z.object({
  shots: z.array(ShotSchema).min(6).max(18),
});
export type Shot = z.infer<typeof ShotsSchema>["shots"][number];

export const MetadataSchema = z.object({
  title: z.string().min(5).max(140),
  description: z.string().min(10).max(2000),
  tags: z.array(z.string().max(40)).min(3).max(20),
  hashtags: z.array(z.string().max(40)).default([]),
});
export type Metadata = z.infer<typeof MetadataSchema>;
