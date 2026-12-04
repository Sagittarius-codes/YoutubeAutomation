import { RenderManifestSchema, type RenderManifest, type Skin } from "../core/schemas.ts";
import type { Shot } from "../core/schemas.ts";

export type LineTiming = {
  index: number;
  start: number;
  end: number;
  seconds: number;
  words: { word: string; start: number; end: number; emphasis: boolean }[];
};

export type ManifestInput = {
  internalCode: string;
  skin: Skin;
  fps: number;
  width: number;
  height: number;
  shots: Shot[];
  timings: LineTiming[];
  shotAssets: Map<number, string>;
  audioPath: string;
  hookText: string;
  skinVariant: "a" | "b";
};

function variantSkin(skin: Skin, variant: "a" | "b"): Skin {
  if (variant === "a") return skin;
  return { ...skin, palette: { ...skin.palette, accent: skin.palette.accent2, accent2: skin.palette.accent } };
}

export function buildManifest(input: ManifestInput): RenderManifest {
  const totalSeconds = input.timings.reduce((sum, line) => sum + line.seconds, 0);
  const durationInFrames = Math.max(1, Math.round(totalSeconds * input.fps));
  const lineStarts = new Map(input.timings.map((line) => [line.index, line.start]));

  const shots = input.shots.map((shot) => {
    const lineTiming = input.timings.find((line) => line.index === shot.lineIndex) ?? input.timings[input.timings.length - 1]!;
    const words = lineTiming.words;
    const startWord = words[Math.min(shot.startWord, Math.max(0, words.length - 1))];
    const endWord = words[Math.min(Math.max(shot.endWord, shot.startWord), Math.max(0, words.length - 1))];
    const start = startWord?.start ?? lineTiming.start;
    const end = Math.max(start + 0.35, endWord?.end ?? lineTiming.end);
    const isLast = shot.idx === input.shots.length - 1;
    const endFrame = isLast ? durationInFrames : Math.min(durationInFrames, Math.round(end * input.fps));
    return {
      idx: shot.idx,
      kind: shot.kind,
      startFrame: Math.max(0, Math.min(durationInFrames - 1, Math.round(start * input.fps))),
      endFrame: Math.max(1, endFrame),
      assetPath: input.shotAssets.get(shot.idx),
      motion: shot.motion,
      overlayText: shot.overlayText,
      transitionIn: shot.transitionIn,
      heroImage: shot.heroImage,
      emphasisWords: shot.emphasisWords,
    };
  });

  for (let i = 1; i < shots.length; i++) {
    if (shots[i]!.startFrame < shots[i - 1]!.endFrame) shots[i]!.startFrame = shots[i - 1]!.endFrame;
    if (shots[i]!.endFrame <= shots[i]!.startFrame) shots[i]!.endFrame = shots[i]!.startFrame + 2;
  }

  const captions = input.timings.flatMap((line) =>
    line.words.map((word) => ({
      word: word.word,
      startFrame: Math.round(word.start * input.fps),
      endFrame: Math.max(Math.round(word.start * input.fps) + 1, Math.round(word.end * input.fps)),
      emphasis: word.emphasis,
    })),
  );

  void lineStarts;
  return RenderManifestSchema.parse({
    internalCode: input.internalCode,
    skinId: input.skin.id,
    fps: input.fps,
    width: input.width,
    height: input.height,
    durationInFrames,
    shots,
    captions,
    audioPath: input.audioPath,
    hookText: input.hookText,
    skin: variantSkin(input.skin, input.skinVariant),
  });
}
