import { AbsoluteFill } from "remotion";
import type { Manifest } from "../src/manifest.ts";

type Props = { manifest: Manifest; frame: number };

/**
 * Karaoke captions: 3-5 words visible, the spoken word in the accent colour with a
 * pop. Confined to y 1000-1380 so the Shorts UI (title, channel, buttons) never
 * covers the words.
 */
export function Captions({ manifest, frame }: Props) {
  const { captions } = manifest;
  if (!captions.length) return null;

  const PER_GROUP = 4;
  const active = captions.findIndex((caption) => frame >= caption.startFrame && frame < caption.endFrame);
  const index = active === -1 ? Math.max(0, captions.length - 1) : active;
  const groupStart = Math.floor(index / PER_GROUP) * PER_GROUP;
  const group = captions.slice(groupStart, groupStart + PER_GROUP);

  return (
    <AbsoluteFill style={{ paddingTop: 1010, paddingLeft: 64, paddingRight: 64, pointerEvents: "none" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          alignContent: "flex-start",
          gap: "6px 20px",
          maxHeight: 360,
          overflow: "hidden",
        }}
      >
        {group.map((caption, i) => {
          const spoken = frame >= caption.startFrame;
          const current = spoken && frame < caption.endFrame;
          return (
            <span
              key={`${groupStart + i}-${caption.word}`}
              style={{
                fontSize: 84,
                lineHeight: 1.08,
                fontWeight: 900,
                color: current ? manifest.accent : "#ffffff",
                opacity: spoken ? 1 : 0.3,
                WebkitTextStroke: "4px rgba(0,0,0,0.85)",
                paintOrder: "stroke fill",
                textShadow: "0 6px 24px rgba(0,0,0,0.7)",
                transform: current ? "scale(1.1) translateY(-4px)" : "scale(1)",
                display: "inline-block",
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
