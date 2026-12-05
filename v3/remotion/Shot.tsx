import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import type { Manifest, ManifestShot } from "../src/manifest.ts";

type Props = { shot: ManifestShot; manifest: Manifest; durationInFrames: number };

const EASE = (t: number) => 1 - Math.pow(1 - t, 3);

function motionStyle(motion: ManifestShot["motion"], progress: number): React.CSSProperties {
  const p = EASE(Math.min(1, Math.max(0, progress)));
  switch (motion) {
    case "zoom_out":
      return { transform: `scale(${1.14 - 0.14 * p})` };
    case "pan_left":
      return { transform: `scale(1.12) translateX(${3.5 - 7 * p}%)` };
    case "pan_right":
      return { transform: `scale(1.12) translateX(${-3.5 + 7 * p}%)` };
    case "tilt_up":
      return { transform: `scale(1.12) translateY(${3.5 - 7 * p}%)` };
    case "tilt_down":
      return { transform: `scale(1.12) translateY(${-3.5 + 7 * p}%)` };
    case "zoom_in":
    default:
      return { transform: `scale(${1 + 0.14 * p})` };
  }
}

/** Entrance motion that makes cuts feel intentional rather than abrupt. */
function entranceStyle(frame: number): React.CSSProperties {
  const enter = interpolate(frame, [0, 8], [0, 1], { extrapolateRight: "clamp", easing: EASE });
  return {
    opacity: enter,
    transform: `scale(${interpolate(enter, [0, 1], [1.06, 1])})`,
  };
}

export const Shot: React.FC<Props> = ({ shot, manifest, durationInFrames }) => {
  const frame = useCurrentFrame();
  const progress = durationInFrames <= 1 ? 1 : frame / (durationInFrames - 1);
  const entrance = entranceStyle(frame);

  const base: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    ...entrance,
  };

  if (shot.kind === "photo") {
    return (
      <div style={base}>
        <AbsoluteFill
          style={{
            background: `radial-gradient(110% 80% at 30% 15%, ${manifest.accent}1f 0%, transparent 60%), ${manifest.background}`,
          }}
        />
        {shot.asset ? (
          <Img
            src={staticFile(shot.asset)}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "cover",
              ...motionStyle(shot.motion, progress),
            }}
          />
        ) : null}
      </div>
    );
  }

  if (shot.kind === "number") {
    // The headline number is the first numeric token; the rest is a supporting label.
    const match = /-?[\d,.]+/.exec(shot.overlay);
    const headline = match ? match[0] : "";
    const label = match ? shot.overlay.replace(match[0], "").replace(/^[\s:—-]+/, "").trim() : shot.overlay;
    // Numbers are shown as-is, never counted up: a year mid-animation reads as a typo.
    return (
      <div style={base}>
        <Plate manifest={manifest} />
        <AbsoluteFill style={{ justifyContent: "flex-start", alignItems: "center", padding: "300px 80px 0" }}>
          <div
            style={{
              fontSize: match ? 230 : 96,
              fontWeight: 900,
              color: manifest.accent,
              letterSpacing: -8,
              lineHeight: 1,
              textAlign: "center",
              textShadow: `0 0 90px ${manifest.accent}88, 0 8px 40px rgba(0,0,0,0.8)`,
              transform: `scale(${interpolate(progress, [0, 0.2], [0.86, 1], { extrapolateRight: "clamp" })})`,
            }}
          >
            {match ? headline : shot.overlay}
          </div>
          {label ? (
            <div
              style={{
                marginTop: 34,
                fontSize: 52,
                fontWeight: 800,
                color: "#ffffff",
                textAlign: "center",
                lineHeight: 1.2,
                opacity: interpolate(progress, [0.12, 0.4], [0, 1], { extrapolateRight: "clamp", extrapolateLeft: "clamp" }),
                textShadow: "0 6px 24px rgba(0,0,0,0.8)",
              }}
            >
              {label}
            </div>
          ) : null}
        </AbsoluteFill>
      </div>
    );
  }

  if (shot.kind === "compare") {
    const split = interpolate(progress, [0, 0.4], [50, 50], { extrapolateRight: "clamp" });
    return (
      <div style={base}>
        <AbsoluteFill style={{ flexDirection: "row" }}>
          <div style={{ width: `${split}%`, background: `${manifest.accent}2e`, borderRight: `6px solid ${manifest.accent}` }} />
          <div style={{ flex: 1, background: `${manifest.accent2}24` }} />
        </AbsoluteFill>
        {/* Badge sits in the upper third so it never overlaps the caption band. */}
        <AbsoluteFill style={{ justifyContent: "flex-start", alignItems: "center", padding: "420px 60px 0" }}>
          <div
            style={{
              background: manifest.background,
              color: "#fff",
              padding: "18px 46px",
              borderRadius: 999,
              fontSize: 48,
              fontWeight: 900,
              letterSpacing: 2,
              textAlign: "center",
              border: `4px solid ${manifest.accent}`,
              boxShadow: "0 12px 40px rgba(0,0,0,0.6)",
              transform: `scale(${interpolate(progress, [0, 0.3], [0.7, 1], { extrapolateRight: "clamp" })})`,
            }}
          >
            {shot.overlay || "VS"}
          </div>
        </AbsoluteFill>
      </div>
    );
  }

  if (shot.kind === "diagram") {
    const bars = [0.92, 0.55, 0.72, 0.34];
    return (
      <div style={base}>
        <Plate manifest={manifest} />
        <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", gap: 30, padding: "0 120px" }}>
          {bars.map((width, index) => {
            const grow = interpolate(progress, [index * 0.08, 0.5 + index * 0.08], [0, width], { extrapolateRight: "clamp" });
            return (
              <div
                key={index}
                style={{
                  width: `${grow * 100}%`,
                  height: 52,
                  borderRadius: 10,
                  background: index % 2 ? manifest.accent2 : manifest.accent,
                  boxShadow: `0 0 40px ${(index % 2 ? manifest.accent2 : manifest.accent)}55`,
                }}
              />
            );
          })}
          {shot.overlay ? (
            <div style={{ marginTop: 34, fontSize: 46, fontWeight: 800, color: "#fff", textAlign: "center" }}>{shot.overlay}</div>
          ) : null}
        </AbsoluteFill>
      </div>
    );
  }

  // quote — sits in the upper half so the caption band below stays readable
  return (
    <div style={base}>
      <Plate manifest={manifest} />
      <AbsoluteFill style={{ justifyContent: "flex-start", padding: "330px 96px 0" }}>
        <div
          style={{
            fontSize: 82,
            lineHeight: 1.12,
            fontWeight: 800,
            color: "#ffffff",
            borderLeft: `12px solid ${manifest.accent}`,
            paddingLeft: 36,
            textShadow: "0 6px 30px rgba(0,0,0,0.75)",
          }}
        >
          {shot.overlay}
        </div>
      </AbsoluteFill>
    </div>
  );
};

function Plate({ manifest }: { manifest: Manifest }) {
  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(120% 90% at 25% 12%, ${manifest.accent}26 0%, transparent 58%), radial-gradient(120% 90% at 82% 88%, ${manifest.accent2}1f 0%, transparent 62%), ${manifest.background}`,
      }}
    />
  );
}
