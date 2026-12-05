import { Composition } from "remotion";
import { Short } from "./Short.tsx";
import type { Manifest } from "../src/manifest.ts";

const defaults: Manifest = {
  code: "e000",
  fps: 30,
  width: 1080,
  height: 1920,
  durationInFrames: 300,
  shots: [
    {
      idx: 0,
      kind: "quote",
      startFrame: 0,
      endFrame: 300,
      asset: "",
      motion: "zoom_in",
      overlay: "LogicWeird",
      hero: false,
    },
  ],
  captions: [{ word: "LogicWeird", startFrame: 0, endFrame: 30 }],
  accent: "#2ef2b3",
  accent2: "#ffd166",
  background: "#08131a",
};

export const RemotionRoot: React.FC = () => (
  <Composition
    id="Short"
    component={Short}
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
