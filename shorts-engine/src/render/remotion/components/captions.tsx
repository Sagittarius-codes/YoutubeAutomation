import { AbsoluteFill } from "remotion";
import type { RenderManifest } from "../../../core/schemas.ts";

type Props = { manifest: RenderManifest; frame: number };

/** Groups words into short phrases; only the current group is drawn, max 3 lines. */
export function CaptionTrack({ manifest, frame }: Props) {
  const { skin, captions } = manifest;
  const visible = Math.max(2, Math.min(5, skin.caption.words_visible));
  const activeIndex = captions.findIndex((caption) => frame >= caption.startFrame && frame < caption.endFrame);
  const index = activeIndex === -1 ? Math.max(0, captions.length - 1) : activeIndex;
  const groupStart = Math.floor(index / visible) * visible;
  const group = captions.slice(groupStart, groupStart + visible);

  const [bandTop] = skin.safe_area.caption_band;

  return (
    <AbsoluteFill style={{ paddingTop: bandTop, paddingLeft: 70, paddingRight: 70 + skin.safe_area.right * 0.35, pointerEvents: "none" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          alignContent: "flex-start",
          gap: "8px 18px",
          maxHeight: 380,
          overflow: "hidden",
        }}
      >
        {group.map((caption, i) => {
          const spoken = frame >= caption.startFrame;
          const current = spoken && frame < caption.endFrame;
          const emphasised = caption.emphasis || skin.caption.highlight === skin.palette.accent2;
          return (
            <span
              key={`${caption.word}-${groupStart + i}`}
              style={{
                fontSize: skin.typography.caption_size,
                lineHeight: 1.08,
                fontWeight: 800,
                fontFamily: skin.typography.fallback,
                color: current ? skin.caption.highlight : emphasised && spoken ? skin.palette.accent2 : skin.palette.text,
                opacity: spoken ? 1 : 0.34,
                WebkitTextStroke: `2px ${skin.caption.stroke}`,
                paintOrder: "stroke fill",
                textShadow: skin.caption.shadow,
                transform: current ? "scale(1.06)" : "scale(1)",
                transition: "none",
              }}
            >
              {caption.word}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}
