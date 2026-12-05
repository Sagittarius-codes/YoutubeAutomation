import { AbsoluteFill, Sequence, useCurrentFrame } from "remotion";
import type { Manifest } from "../src/manifest.ts";
import { Shot } from "./Shot.tsx";
import { Captions } from "./Captions.tsx";
import { Overlays } from "./Overlays.tsx";

export const Short: React.FC<Manifest> = (props) => {
  const frame = useCurrentFrame();
  const { background } = props;

  // A slow breathing scale keeps even a perfectly still photograph alive.
  const breathe = 1.015 + 0.008 * Math.sin(frame / 26);
  const driftX = 5 * Math.sin(frame / 41);
  const driftY = 5 * Math.cos(frame / 53);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: background,
        fontFamily: "'Segoe UI', Arial, sans-serif",
        transform: `translate(${driftX.toFixed(2)}px, ${driftY.toFixed(2)}px) scale(${breathe})`,
        transformOrigin: "50% 50%",
      }}
    >
      {props.shots.map((shot) => {
        const duration = Math.max(1, shot.endFrame - shot.startFrame);
        return (
          <Sequence key={shot.idx} from={shot.startFrame} durationInFrames={duration} name={`shot-${shot.idx}`}>
            <Shot shot={shot} manifest={props} durationInFrames={duration} />
          </Sequence>
        );
      })}

      <Overlays manifest={props} frame={frame} />
      <Captions manifest={props} frame={frame} />

      <div
        style={{
          position: "absolute",
          top: 120,
          left: 0,
          right: 0,
          textAlign: "center",
          color: "#ffffff",
          opacity: 0.55,
          fontSize: 26,
          letterSpacing: 6,
          fontWeight: 700,
          textTransform: "uppercase",
        }}
      >
        LogicWeird
      </div>
    </AbsoluteFill>
  );
};
