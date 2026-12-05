import { describe, expect, it } from "vitest";
import { totalWords } from "../src/script.ts";
import { assertNoMockAssets } from "../src/qc.ts";
import { captionText, wordCount } from "../src/voice.ts";
import { paletteFor } from "../src/manifest.ts";
import { synthBed, cueAudio } from "../src/music.ts";

describe("script word budget", () => {
  it("counts words across lines", () => {
    expect(totalWords([{ text: "one two three" }, { text: "four five" }])).toBe(5);
  });

  it("ignores extra whitespace", () => {
    expect(totalWords([{ text: "  one   two  " }])).toBe(2);
  });

  it("counts an empty script as zero", () => {
    expect(totalWords([])).toBe(0);
  });
});

describe("mock asset guard", () => {
  it("accepts real providers", () => {
    expect(() => assertNoMockAssets(["pollinations", "pollinations"])).not.toThrow();
  });

  it("rejects a mock provider", () => {
    expect(() => assertNoMockAssets(["pollinations", "mock"])).toThrow(/mock asset/);
  });

  it("rejects the v2 fallback art generator", () => {
    expect(() => assertNoMockAssets(["fallback-art"])).toThrow();
  });

  it("rejects placeholder assets", () => {
    expect(() => assertNoMockAssets(["placeholder"])).toThrow();
  });
});

describe("emphasis markup", () => {
  it("strips asterisks from caption text", () => {
    expect(captionText("It is *exactly* 2.54 centimeters.")).toBe("It is exactly 2.54 centimeters.");
  });

  it("counts only real words", () => {
    // "It is exactly 2.54 centimeters." — five words; the asterisks add none.
    expect(wordCount("It is *exactly* 2.54 centimeters.")).toBe(5);
  });

  it("leaves unmarked text untouched", () => {
    expect(captionText("No emphasis here.")).toBe("No emphasis here.");
  });

  it("handles several marked words in one line", () => {
    expect(captionText("*One* inch, *six* nations")).toBe("One inch, six nations");
  });

  it("never leaks an asterisk into captions", () => {
    const marked = "So *grab* that *ruler* again.";
    expect(captionText(marked)).not.toContain("*");
  });
});

describe("palette selection", () => {
  it("is deterministic for the same code", () => {
    expect(paletteFor("e001")).toEqual(paletteFor("e001"));
  });

  it("returns a complete palette", () => {
    const palette = paletteFor("e007");
    expect(palette.accent).toMatch(/^#[0-9a-f]{6}$/i);
    expect(palette.accent2).toMatch(/^#[0-9a-f]{6}$/i);
    expect(palette.background).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe("synthesised audio", () => {
  it("produces a music bed of the requested length", () => {
    const bed = synthBed(2, "curious", 7);
    expect(bed.rate).toBe(44100);
    expect(bed.left.length).toBeGreaterThan(2 * 44100);
    expect(bed.left.length).toBe(bed.right.length);
  });

  it("keeps the bed within the headroom limit", () => {
    const bed = synthBed(2, "dark", 3);
    const peak = Math.max(...Array.from(bed.left, Math.abs));
    expect(peak).toBeLessThanOrEqual(0.91);
  });

  it("generates every sound cue with audible content", () => {
    for (const cue of ["whoosh", "hit", "riser", "drop", "shimmer", "tick"] as const) {
      const audio = cueAudio(cue);
      expect(audio.length).toBeGreaterThan(100);
      const peak = Math.max(...Array.from(audio, Math.abs));
      expect(peak).toBeGreaterThan(0.5);
    }
  });
});
