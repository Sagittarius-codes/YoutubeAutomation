import { z } from "zod";

export const HookTypeSchema = z.enum([
  "Question",
  "Myth",
  "Shock-number",
  "Story",
  "Personal-claim",
  "Scenario",
  "Challenge",
  "List",
  "Reveal",
]);

export const LengthBucketSchema = z.enum(["short", "mid", "long"]);

export const StructureIdSchema = z.enum(["S1", "S2", "S3", "S4", "S5"]);

export const BriefSchema = z.object({
  series_id: z.string().min(1),
  topic: z.string().min(1).describe("3 to 8 words"),
  angle: z.string().min(1),
  claim: z.string().min(1),
  twist: z.string().min(1),
  emotion: z.string().min(1),
  hook_type: HookTypeSchema,
  source_seeds: z.array(z.string().min(3)).min(2).max(4),
  why_original: z.string().min(1),
});
export type Brief = z.infer<typeof BriefSchema>;

export const BriefBatchSchema = z.object({
  briefs: z.array(BriefSchema).min(1),
});

export const HookVariantSchema = z.object({
  text: z.string().min(1),
  mechanic: z.string().min(1),
  image_idea: z.string().min(1),
});
export const HooksResponseSchema = z.object({
  hooks: z.array(HookVariantSchema).min(2).max(5),
});
export type HookVariant = z.infer<typeof HookVariantSchema>;

export const JudgeScoresSchema = z.object({
  hook: z.number().min(0).max(10),
  retention: z.number().min(0).max(10),
  payoff: z.number().min(0).max(10),
  rewatch: z.number().min(0).max(10),
  share: z.number().min(0).max(10),
  originality: z.number().min(0).max(10),
  clarity: z.number().min(0).max(10),
});

export const RewriteSchema = z.object({
  line: z.number().int().min(0),
  replacement: z.string().min(1),
  why: z.string().min(1),
});

export const JudgeResponseSchema = z.object({
  scores: JudgeScoresSchema,
  total: z.number().min(0).max(70),
  pass: z.boolean(),
  rewrites: z.array(RewriteSchema).max(3).default([]),
});
export type JudgeResponse = z.infer<typeof JudgeResponseSchema>;

export const ScriptResponseSchema = z.object({
  lines: z.array(z.string().min(1)).min(4),
  beats: z.array(z.string().min(1)).min(4),
  title_question: z.string().min(1),
  originality_note: z.string().min(1),
  sources_hint: z.array(z.string()).default([]),
});
export type ScriptResponse = z.infer<typeof ScriptResponseSchema>;

export const ClaimsResponseSchema = z.object({
  claims: z
    .array(
      z.object({
        line_index: z.number().int().min(0),
        text: z.string().min(1),
      }),
    )
    .min(1),
});
export type ClaimsResponse = z.infer<typeof ClaimsResponseSchema>;

export const VerdictSchema = z.enum(["supported", "unsupported", "contradicted", "overstated"]);
export const SeveritySchema = z.enum(["minor", "major"]);

export const VerdictResponseSchema = z.object({
  verdicts: z.array(
    z.object({
      line_index: z.number().int().min(0),
      claim: z.string().min(1),
      verdict: VerdictSchema,
      severity: SeveritySchema,
      evidence_url: z.string().default(""),
      passage: z.string().default(""),
      corrected: z.string().default(""),
    }),
  ),
});
export type VerdictResponse = z.infer<typeof VerdictResponseSchema>;

export const ShotKindSchema = z.enum(["ai_image", "stock", "number", "split", "quote", "diagram"]);
export const MotionSchema = z.enum([
  "zoom_in",
  "zoom_out",
  "pan_left",
  "pan_right",
  "tilt_up",
  "tilt_down",
  "parallax",
  "static_punch",
]);
export const SfxCueSchema = z.enum(["whoosh", "hit", "riser", "drop", "tick", "shimmer", "none"]);
export const TransitionSchema = z.enum(["cut", "whip", "flash", "zoom_punch", "slide"]);

export const ShotSchema = z.object({
  idx: z.number().int().min(0),
  lineIndex: z.number().int().min(0),
  startWord: z.number().int().min(0),
  endWord: z.number().int().min(0),
  kind: ShotKindSchema,
  prompt: z.string().optional(),
  stockQuery: z.string().optional(),
  motion: MotionSchema,
  overlayText: z.string().optional(),
  emphasisWords: z.array(z.string()).default([]),
  sfxCue: SfxCueSchema.default("none"),
  transitionIn: TransitionSchema.default("cut"),
  heroImage: z.boolean().default(false),
});
export type Shot = z.infer<typeof ShotSchema>;

export const ShotListSchema = z.object({ shots: z.array(ShotSchema).min(1) });

export const MetadataResponseSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  tags: z.array(z.string().min(1)).min(3).max(20),
  pinned_comment: z.string().min(1),
});
export type MetadataResponse = z.infer<typeof MetadataResponseSchema>;

export const HookTemplateSchema = z.object({
  template: z.string().min(1),
  hook_type: HookTypeSchema,
  mechanic: z.string().min(1),
  source_url: z.string().default(""),
  source_views: z.number().default(0),
  source_multiple: z.number().default(0),
  transcript_excerpt: z.string().default(""),
});

export const HookExtractionSchema = z.object({
  hooks: z.array(
    z.object({
      first_sentence: z.string().default(""),
      template: z.string().max(500),
      hook_type: HookTypeSchema.catch("Question"),
      mechanic: z.string().default("information gap"),
    }),
  ),
});

export const CaptionItemSchema = z.object({
  word: z.string(),
  startFrame: z.number().int().min(0),
  endFrame: z.number().int().min(0),
  emphasis: z.boolean().default(false),
});

export const SkinSchema = z.object({
  id: z.string(),
  name: z.string(),
  palette: z.object({
    background: z.string(),
    text: z.string(),
    accent: z.string(),
    accent2: z.string(),
  }),
  typography: z.object({
    heading: z.string(),
    body: z.string(),
    fallback: z.string(),
    caption_size: z.number(),
    weights: z.array(z.number()).default([400, 700]),
  }),
  caption: z.object({
    highlight: z.string(),
    stroke: z.string(),
    shadow: z.string(),
    max_lines: z.number().int().min(1).max(4).default(3),
    words_visible: z.number().int().min(2).max(6).default(4),
  }),
  transitions: z.array(TransitionSchema).min(1),
  overlays: z.object({
    grain: z.number(),
    vignette: z.number(),
    light_leak_probability: z.number(),
  }),
  motion: z.object({
    ken_burns: z.tuple([z.number(), z.number()]),
    parallax: z.boolean(),
  }),
  image_style_prefix: z.string(),
  music_moods: z.array(z.string()).min(1),
  sfx_palette: z.array(SfxCueSchema).min(1),
  safe_area: z.object({
    top: z.number(),
    bottom: z.number(),
    right: z.number(),
    caption_band: z.tuple([z.number(), z.number()]),
  }),
  brand: z.object({
    show: z.boolean(),
    position: z.string(),
    opacity: z.number(),
  }),
});
export type Skin = z.infer<typeof SkinSchema>;

export const RenderShotSchema = z.object({
  idx: z.number().int(),
  kind: ShotKindSchema,
  startFrame: z.number().int().min(0),
  endFrame: z.number().int().min(0),
  assetPath: z.string().optional(),
  motion: MotionSchema,
  overlayText: z.string().optional(),
  transitionIn: TransitionSchema,
  heroImage: z.boolean().default(false),
  emphasisWords: z.array(z.string()).default([]),
});

export const RenderManifestSchema = z.object({
  internalCode: z.string().regex(/^e\d{3,4}$/),
  skinId: z.string(),
  fps: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  durationInFrames: z.number().int().positive(),
  shots: z.array(RenderShotSchema).min(1),
  captions: z.array(CaptionItemSchema),
  audioPath: z.string(),
  hookText: z.string(),
  skin: SkinSchema,
});
export type RenderManifest = z.infer<typeof RenderManifestSchema>;
