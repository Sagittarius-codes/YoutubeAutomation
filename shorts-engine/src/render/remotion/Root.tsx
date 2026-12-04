import { Composition } from "remotion";
import { ShortComposition } from "./Short.tsx";
import type { RenderManifest } from "../../core/schemas.ts";

const defaults: RenderManifest = {
  internalCode: "e999",
  skinId: "how_it_works",
  fps: 30,
  width: 1080,
  height: 1920,
  durationInFrames: 300,
  shots: [
    {
      idx: 0,
      kind: "ai_image",
      startFrame: 0,
      endFrame: 300,
      motion: "zoom_in",
      transitionIn: "cut",
      heroImage: true,
      emphasisWords: [],
    },
  ],
  captions: [{ word: "LogicWeird", startFrame: 0, endFrame: 30, emphasis: false }],
  audioPath: "",
  hookText: "One hidden mechanism",
  skin: {
    id: "how_it_works",
    name: "How It Actually Works",
    palette: { background: "#08131a", text: "#f2fffb", accent: "#2ef2b3", accent2: "#ffd166" },
    typography: { heading: "Space Grotesk", body: "Inter", fallback: "Segoe UI, Arial, sans-serif", caption_size: 64, weights: [500, 700] },
    caption: { highlight: "#2ef2b3", stroke: "#04121a", shadow: "0 4px 18px rgba(0,0,0,0.55)", max_lines: 3, words_visible: 4 },
    transitions: ["cut"],
    overlays: { grain: 0.16, vignette: 0.34, light_leak_probability: 0.18 },
    motion: { ken_burns: [1, 1.12], parallax: true },
    image_style_prefix: "cinematic macro photography, no text",
    music_moods: ["curious"],
    sfx_palette: ["whoosh"],
    safe_area: { top: 200, bottom: 400, right: 140, caption_band: [1000, 1380] },
    brand: { show: true, position: "top", opacity: 0.6 },
  },
};

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="Short"
      component={ShortComposition}
      durationInFrames={defaults.durationInFrames}
      fps={defaults.fps}
      width={defaults.width}
      height={defaults.height}
      defaultProps={defaults}
      calculateMetadata={({ props }) => ({
        durationInFrames: props.durationInFrames,
        fps: props.fps,
        width: props.width,
        height: props.height,
      })}
    />
  );
};
