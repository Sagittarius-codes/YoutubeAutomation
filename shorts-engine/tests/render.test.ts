import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { DATA_DIR, loadSkin } from "../src/core/config.ts";
import { generateFallbackImage } from "../src/assets/images.ts";
import { buildManifest } from "../src/render/manifest.ts";
import { renderShort } from "../src/render/render.ts";
import { ffmpeg } from "../src/audio/master.ts";
import { wordTimings } from "../src/assets/align.ts";
import type { Shot } from "../src/core/schemas.ts";

const enabled = process.env.RENDER_TEST === "1";

describe.skipIf(!enabled)("golden render", () => {
  it("renders a 3 second composition with recognisable streams", async () => {
    const skin = loadSkin("how_it_works");
    const dir = path.join(DATA_DIR, "test-render");
    mkdirSync(dir, { recursive: true });
    const image = path.join(dir, "source.jpg");
    await generateFallbackImage(image, "glass fibre", 1080, 1920, 42);

    const lines = ["One hair of glass carries the internet"];
    const timings = [
      {
        index: 0,
        start: 0,
        end: 3,
        seconds: 3,
        words: wordTimings(lines[0]!, 0.1, 2.6).map((word) => ({ ...word, emphasis: false })),
      },
    ];
    const shots: Shot[] = [
      {
        idx: 0,
        lineIndex: 0,
        startWord: 0,
        endWord: 3,
        kind: "ai_image",
        prompt: "glass",
        motion: "zoom_in",
        emphasisWords: [],
        sfxCue: "none",
        transitionIn: "cut",
        heroImage: true,
      },
    ];
    const manifest = buildManifest({
      internalCode: "e999",
      skin,
      fps: 30,
      width: 1080,
      height: 1920,
      shots,
      timings,
      shotAssets: new Map([[0, image]]),
      audioPath: "",
      hookText: lines[0]!,
      skinVariant: "a",
    });

    const out = path.join(dir, "golden-silent.mp4");
    await renderShort(manifest, out);
    expect(existsSync(out)).toBe(true);

    const frame = path.join(dir, "first.jpg");
    ffmpeg(["-y", "-ss", "0.2", "-i", out, "-frames:v", "1", "-q:v", "3", frame]);
    const stats = await sharp(frame).stats();
    expect(stats.channels[0]!.stdev).toBeGreaterThan(4);
  });
});
