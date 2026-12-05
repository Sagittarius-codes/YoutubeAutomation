export type ManifestShot = {
  idx: number;
  kind: "photo" | "number" | "compare" | "diagram" | "quote";
  startFrame: number;
  endFrame: number;
  /** Path relative to the Remotion public dir, or "" for text-only shots. */
  asset: string;
  motion: "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "tilt_up" | "tilt_down";
  overlay: string;
  hero: boolean;
};

export type ManifestCaption = { word: string; startFrame: number; endFrame: number };

export type Manifest = {
  code: string;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  shots: ManifestShot[];
  captions: ManifestCaption[];
  accent: string;
  accent2: string;
  background: string;
};

export const PALETTES = [
  { accent: "#2ef2b3", accent2: "#ffd166", background: "#08131a" },
  { accent: "#ff5c7a", accent2: "#ffd166", background: "#120810" },
  { accent: "#4cc9f0", accent2: "#f72585", background: "#06101c" },
  { accent: "#ffb703", accent2: "#8ecae6", background: "#0d0a06" },
  { accent: "#a78bfa", accent2: "#34d399", background: "#0b0714" },
] as const;

export function paletteFor(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return PALETTES[hash % PALETTES.length]!;
}
