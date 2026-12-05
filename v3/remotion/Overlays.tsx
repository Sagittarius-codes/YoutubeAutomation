import { AbsoluteFill } from "remotion";
import type { Manifest } from "../src/manifest.ts";

/** Grain, vignette and a slow light sweep — the texture that stops stills reading flat. */
export function Overlays({ manifest, frame }: { manifest: Manifest; frame: number }) {
  const sweep = 50 + 55 * Math.sin(frame / 34);
  const leak = frame % 240 < 46;

  return (
    <>
      <AbsoluteFill
        style={{
          backgroundImage:
            "repeating-radial-gradient(circle at 30% 20%, rgba(255,255,255,0.055) 0px, rgba(255,255,255,0.055) 1px, transparent 1px, transparent 3px)",
          opacity: 0.16,
          mixBlendMode: "overlay",
          // Per-frame offset guarantees real inter-frame change on slow shots.
          transform: `translate(${(frame * 7) % 13}px, ${(frame * 5) % 11}px) scale(1.04)`,
        }}
      />
      <AbsoluteFill
        style={{
          background: "radial-gradient(120% 80% at 50% 45%, transparent 38%, rgba(0,0,0,0.42) 100%)",
        }}
      />
      <AbsoluteFill
        style={{
          background: `linear-gradient(105deg, transparent ${sweep - 18}%, rgba(255,255,255,0.07) ${sweep}%, transparent ${sweep + 18}%)`,
          mixBlendMode: "screen",
        }}
      />
      {leak ? (
        <AbsoluteFill
          style={{
            background: `radial-gradient(60% 40% at 85% 8%, ${manifest.accent2}55 0%, transparent 70%)`,
            mixBlendMode: "screen",
          }}
        />
      ) : null}
    </>
  );
}
