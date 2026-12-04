import { AbsoluteFill, Img, OffthreadVideo, interpolate, staticFile, useCurrentFrame } from "remotion";
import type { RenderManifest, Skin } from "../../../core/schemas.ts";

type ShotProps = {
  shot: RenderManifest["shots"][number];
  skin: Skin;
  durationInFrames: number;
  hookFrame: boolean;
};

function motionTransform(motion: string, progress: number, range: [number, number]) {
  const [from, to] = range;
  switch (motion) {
    case "zoom_in":
      return { transform: `scale(${from + (to - from) * progress})` };
    case "zoom_out":
      return { transform: `scale(${to - (to - from) * progress})` };
    case "pan_left":
      return { transform: `scale(${to}) translateX(${interpolate(progress, [0, 1], [3, -3])}%)` };
    case "pan_right":
      return { transform: `scale(${to}) translateX(${interpolate(progress, [0, 1], [-3, 3])}%)` };
    case "tilt_up":
      return { transform: `scale(${to}) translateY(${interpolate(progress, [0, 1], [3, -3])}%)` };
    case "tilt_down":
      return { transform: `scale(${to}) translateY(${interpolate(progress, [0, 1], [-3, 3])}%)` };
    case "parallax":
      return { transform: `scale(${to}) translateX(${interpolate(progress, [0, 1], [2, -2])}%)` };
    case "static_punch":
    default:
      return { transform: `scale(${to})` };
  }
}

function transitionStyle(kind: string, frame: number): React.CSSProperties {
  const enter = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: "clamp" });
  switch (kind) {
    case "whip":
      return { opacity: enter, transform: `translateX(${interpolate(enter, [0, 1], [18, 0])}%)`, filter: `blur(${interpolate(enter, [0, 1], [12, 0])}px)` };
    case "flash":
      return { opacity: interpolate(frame, [0, 3, 8], [0.1, 1, 1], { extrapolateRight: "clamp" }) };
    case "zoom_punch":
      return { transform: `scale(${interpolate(enter, [0, 1], [1.14, 1])})` };
    case "slide":
      return { transform: `translateY(${interpolate(enter, [0, 1], [12, 0])}%)`, opacity: enter };
    default:
      return {};
  }
}

function BackgroundArt({ skin }: { skin: Skin }) {
  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(120% 90% at 30% 10%, ${skin.palette.accent}22 0%, transparent 55%), radial-gradient(120% 90% at 80% 90%, ${skin.palette.accent2}1f 0%, transparent 60%), ${skin.palette.background}`,
      }}
    />
  );
}

export const Shot: React.FC<ShotProps> = ({ shot, skin, durationInFrames, hookFrame }) => {
  const frame = useCurrentFrame();
  const progress = Math.min(1, frame / Math.max(1, durationInFrames));
  const range = skin.motion.ken_burns;
  const punch = hookFrame ? interpolate(frame, [0, 6, 14], [1.06, 1.02, 1], { extrapolateRight: "clamp" }) : 1;

  const enter = transitionStyle(shot.transitionIn, frame);
  // Every shot keeps moving: a static text frame would fail the frozen-frame QC check.
  const drift = 1 + progress * 0.03;
  const wrapper: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    ...enter,
    transform: `${enter.transform ?? ""} scale(${drift * punch})`,
  };

  if (shot.kind === "ai_image" || shot.kind === "stock") {
    return (
      <div style={wrapper}>
        <BackgroundArt skin={skin} />
        {shot.assetPath ? (
          shot.kind === "stock" && /\.(mp4|mov|webm)$/i.test(shot.assetPath) ? (
            <OffthreadVideo
              src={staticFile(shot.assetPath)}
              muted
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", ...motionTransform(shot.motion, progress, range) }}
            />
          ) : (
            <Img
              src={staticFile(shot.assetPath)}
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", ...motionTransform(shot.motion, progress, range) }}
            />
          )
        ) : null}
      </div>
    );
  }

  if (shot.kind === "number") {
    const match = /-?[\d,.]+/.exec(shot.overlayText ?? "");
    const target = match ? Number(match[0].replace(/,/g, "")) : 0;
    const value = Math.round(interpolate(progress, [0, 0.65], [0, target], { extrapolateRight: "clamp" }));
    return (
      <div style={wrapper}>
        <BackgroundArt skin={skin} />
        <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", padding: "0 90px" }}>
          <div
            style={{
              fontSize: 240,
              fontWeight: 900,
              color: skin.palette.accent,
              fontFamily: skin.typography.fallback,
              letterSpacing: -8,
              textShadow: `0 0 60px ${skin.palette.accent}66`,
              transform: `scale(${interpolate(progress, [0, 0.25], [0.86, 1], { extrapolateRight: "clamp" })})`,
            }}
          >
            {match ? value.toLocaleString("en-US") : (shot.overlayText ?? "")}
          </div>
          {match ? (
            <div style={{ marginTop: 26, fontSize: 44, color: skin.palette.text, opacity: 0.85, textAlign: "center" }}>{shot.overlayText}</div>
          ) : null}
        </AbsoluteFill>
      </div>
    );
  }

  if (shot.kind === "split") {
    return (
      <div style={wrapper}>
        <BackgroundArt skin={skin} />
        <AbsoluteFill style={{ flexDirection: "row" }}>
          <div style={{ flex: 1, background: `${skin.palette.accent}33`, borderRight: `4px solid ${skin.palette.text}22` }} />
          <div style={{ flex: 1, background: `${skin.palette.accent2}26` }} />
        </AbsoluteFill>
        <AbsoluteFill style={{ justifyContent: "center", alignItems: "center" }}>
          <div
            style={{
              background: skin.palette.background,
              color: skin.palette.text,
              padding: "18px 38px",
              borderRadius: 999,
              fontSize: 40,
              fontWeight: 800,
              letterSpacing: 3,
              textTransform: "uppercase",
              border: `3px solid ${skin.palette.accent}`,
            }}
          >
            vs
          </div>
        </AbsoluteFill>
      </div>
    );
  }

  if (shot.kind === "diagram") {
    return (
      <div style={wrapper}>
        <BackgroundArt skin={skin} />
        <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", gap: 26, padding: "0 120px" }}>
          {[0.9, 0.6, 0.35, 0.75].map((height, index) => (
            <div
              key={index}
              style={{
                width: `${height * 100}%`,
                height: 46,
                background: index % 2 ? skin.palette.accent2 : skin.palette.accent,
                opacity: interpolate(progress, [0, 1], [0.25, 0.9]),
                borderRadius: 8,
              }}
            />
          ))}
        </AbsoluteFill>
      </div>
    );
  }

  return (
    <div style={wrapper}>
      <BackgroundArt skin={skin} />
      <AbsoluteFill style={{ justifyContent: "center", padding: "0 100px" }}>
        <div
          style={{
            fontSize: 70,
            lineHeight: 1.15,
            fontWeight: 700,
            color: skin.palette.text,
            borderLeft: `10px solid ${skin.palette.accent}`,
            paddingLeft: 34,
            fontFamily: skin.typography.fallback,
          }}
        >
          {shot.overlayText ?? ""}
        </div>
      </AbsoluteFill>
    </div>
  );
};
