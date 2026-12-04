import { AbsoluteFill, Sequence, useCurrentFrame } from "remotion";
import type { RenderManifest } from "../../core/schemas.ts";
import { Shot } from "./components/shots.tsx";
import { CaptionTrack } from "./components/captions.tsx";
import { Overlays } from "./components/overlays.tsx";

export const ShortComposition: React.FC<RenderManifest> = (props) => {
  const frame = useCurrentFrame();
  const { skin } = props;

  // Breathing zoom plus a sub-pixel-scale drift: a centred zoom alone cannot move a
  // centred colour seam (split cards, quote cards), which freezedetect reads as a stall.
  const breathe = 1.02 + 0.006 * Math.sin(frame / 3.2);
  const driftX = 4 * Math.sin(frame / 4.1);
  const driftY = 4 * Math.cos(frame / 5.3);
  return (
    <AbsoluteFill
      style={{
        backgroundColor: skin.palette.background,
        fontFamily: skin.typography.fallback,
        transform: `translate(${driftX.toFixed(2)}px, ${driftY.toFixed(2)}px) scale(${breathe})`,
        transformOrigin: "50% 50%",
      }}
    >
      {props.shots.map((shot) => {
        const duration = Math.max(1, shot.endFrame - shot.startFrame);
        return (
          <Sequence key={shot.idx} from={shot.startFrame} durationInFrames={duration} name={`shot-${shot.idx}`}>
            <Shot shot={shot} skin={skin} durationInFrames={duration} hookFrame={shot.idx === 0} />
          </Sequence>
        );
      })}

      <Overlays skin={skin} frame={frame} />

      <CaptionTrack manifest={props} frame={frame} />

      {skin.brand.show ? (
        <div
          style={{
            position: "absolute",
            top: 236,
            left: 0,
            right: 0,
            textAlign: "center",
            color: skin.palette.text,
            opacity: skin.brand.opacity,
            fontSize: 30,
            letterSpacing: 4,
            fontWeight: 600,
            fontFamily: skin.typography.fallback,
            textTransform: "uppercase",
          }}
        >
          LogicWeird
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
