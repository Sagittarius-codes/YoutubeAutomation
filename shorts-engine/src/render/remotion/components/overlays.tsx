import { AbsoluteFill } from "remotion";
import type { Skin } from "../../../core/schemas.ts";

export function Overlays({ skin, frame }: { skin: Skin; frame: number }) {
  const leak = (frame % 210) < 42 && skin.overlays.light_leak_probability > 0.12;
  // An always-visible oscillating highlight keeps every frame alive, even on smooth stills.
  const sweep = 50 + 55 * Math.sin(frame / 34);
  return (
    <>
      <AbsoluteFill
        style={{
          backgroundImage:
            "repeating-radial-gradient(circle at 30% 20%, rgba(255,255,255,0.06) 0px, rgba(255,255,255,0.06) 1px, transparent 1px, transparent 3px)",
          opacity: skin.overlays.grain,
          mixBlendMode: "overlay",
          // A per-frame grain offset guarantees real inter-frame change on slow shots.
          transform: `translate(${(frame * 7) % 13}px, ${(frame * 5) % 11}px) scale(1.04)`,
        }}
      />
      <AbsoluteFill
        style={{
          background: `radial-gradient(120% 80% at 50% 45%, transparent 40%, rgba(0,0,0,${skin.overlays.vignette}) 100%)`,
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
            background: `radial-gradient(60% 40% at 85% 8%, rgba(255,214,140,0.38) 0%, transparent 70%)`,
            mixBlendMode: "screen",
          }}
        />
      ) : null}
    </>
  );
}
