import { describe, expect, it } from "vitest";
import { totalWords, trimToBudget } from "../src/script.ts";
import { assertNoMockAssets } from "../src/qc.ts";
import { captionText, wordCount } from "../src/voice.ts";
import { paletteFor } from "../src/manifest.ts";
import { synthBed, cueAudio } from "../src/music.ts";
import { autoEmphasize } from "../src/emphasis.ts";
import { descriptionWithHashtags, visibleSnippet, type Seo } from "../src/seo.ts";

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

describe("script trimming", () => {
  const longLine = (beat: string, words: number) => ({ beat, text: Array.from({ length: words }, (_, i) => `w${i}`).join(" ") });

  it("leaves a script that already fits untouched", () => {
    const lines = [
      { beat: "hook" as const, text: "one two three" },
      { beat: "payoff" as const, text: "four five six" },
      { beat: "loop" as const, text: "seven eight nine" },
      { beat: "escalation" as const, text: "ten eleven twelve" },
      { beat: "escalation" as const, text: "a b c" },
      { beat: "stakes" as const, text: "d e f" },
    ];
    expect(totalWords(trimToBudget(lines, 18))).toBe(18);
  });

  it("never drops the hook, payoff, twist or loop", () => {
    const lines = [
      { beat: "hook" as const, text: "h h h" },
      { beat: "escalation" as const, text: Array.from({ length: 40 }, () => "x").join(" ") },
      { beat: "escalation" as const, text: Array.from({ length: 40 }, () => "y").join(" ") },
      { beat: "payoff" as const, text: "p p p" },
      { beat: "twist" as const, text: "t t t" },
      { beat: "loop" as const, text: "l l l" },
    ];
    const trimmed = trimToBudget(lines, 20);
    const beats = trimmed.map((line) => line.beat);
    expect(beats).toContain("hook");
    expect(beats).toContain("payoff");
    expect(beats).toContain("twist");
    expect(beats).toContain("loop");
  });

  it("gets under the budget when the model overshoots", () => {
    const lines = [
      { beat: "hook" as const, text: "h" },
      { beat: "stakes" as const, text: longLine("stakes", 40).text },
      { beat: "escalation" as const, text: longLine("escalation", 40).text },
      { beat: "escalation" as const, text: longLine("escalation", 40).text },
      { beat: "payoff" as const, text: "p" },
      { beat: "twist" as const, text: "t" },
      { beat: "loop" as const, text: "l" },
    ];
    expect(totalWords(lines)).toBeGreaterThan(98);
    expect(totalWords(trimToBudget(lines, 98))).toBeLessThanOrEqual(98);
  });

  it("never trims below six lines", () => {
    const lines = Array.from({ length: 8 }, (_, i) => ({
      beat: (i === 0 ? "hook" : i === 7 ? "loop" : "escalation") as "hook" | "loop" | "escalation",
      text: Array.from({ length: 30 }, () => "z").join(" "),
    }));
    expect(trimToBudget(lines, 10).length).toBeGreaterThanOrEqual(6);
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

describe("automatic emphasis", () => {
  const script = (texts: string[], beats = ["hook", "escalation", "escalation", "payoff", "twist", "loop"]) =>
    ({ title: "t", hook: texts[0]!, mood: "curious", lines: texts.map((text, i) => ({ beat: beats[i % beats.length]!, text })) }) as never;

  it("stresses a number over the words around it", () => {
    const out = autoEmphasize(script(["The Comet broke apart in 1954 above the sea."]));
    expect(out.lines[0]!.text).toContain("*1954*");
  });

  it("stresses a power word", () => {
    const out = autoEmphasize(script(["Engineers discovered the metal had failed completely."]));
    expect(out.lines[0]!.text).toMatch(/\*(failed|completely)\*/);
  });

  it("never stresses a stopword", () => {
    const out = autoEmphasize(script(["The window is the same for every one of them."]));
    expect(out.lines[0]!.text).not.toMatch(/\*(the|is|of|for|them)\*/i);
  });

  it("keeps existing markup and marks nothing twice", () => {
    const out = autoEmphasize(script(["The *corners* were the problem here."]));
    expect(out.lines[0]!.text).toBe("The *corners* were the problem here.");
  });

  it("relies on the model when it already marked enough lines", () => {
    const texts = ["*One* inch.", "*Six* nations.", "*Never* again.", "*Exactly* that.", "*Hidden* here.", "*Really* so."];
    const out = autoEmphasize(script(texts));
    expect(out.lines.map((line) => line.text)).toEqual(texts);
  });

  it("leaves a line of pure function words unmarked", () => {
    const out = autoEmphasize(script(["It is up to you."]));
    expect(out.lines[0]!.text).toBe("It is up to you.");
  });

  it("keeps punctuation outside the markup", () => {
    const out = autoEmphasize(script(["Everyone forgot the 1954 crash, eventually."]));
    expect(out.lines[0]!.text).toMatch(/\*1954\*/);
    expect(out.lines[0]!.text).not.toContain("*1954,*");
  });
});

describe("SEO metadata", () => {
  const seo: Seo = {
    title: "Square Windows Made Planes Fall Out of the Sky",
    description: "Square windows caused fatal crashes.\n\nStress gathered at the corners.\n\nSources: britannica.com",
    tags: ["aviation", "engineering"],
    hashtags: ["#Aviation", "#Engineering", "#Windows"],
  };

  it("appends hashtags below the description", () => {
    const text = descriptionWithHashtags(seo);
    expect(text.endsWith("#Aviation #Engineering #Windows")).toBe(true);
    expect(text).toContain("\n\n#Aviation");
  });

  it("does not duplicate hashtags already in the body", () => {
    const text = descriptionWithHashtags({ ...seo, description: "See #Aviation for more." });
    expect(text.split("#Aviation")).toHaveLength(2);
  });

  it("takes the snippet from the first non-empty line only", () => {
    expect(visibleSnippet(seo)).toBe("Square windows caused fatal crashes.");
  });

  it("caps the snippet at 100 characters", () => {
    const long = visibleSnippet({ ...seo, description: "x".repeat(400) });
    expect(long).toHaveLength(100);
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

describe("thumbnail layout", () => {
  it("keeps a long title inside four lines", async () => {
    const { planThumbnail } = await import("../src/thumbnail.ts");
    const plan = planThumbnail("Square Windows Made Planes Fall Out of the Sky");
    expect(plan.lines.length).toBeLessThanOrEqual(4);
    expect(plan.size).toBeGreaterThan(60);
  });

  it("sets a short title on one or two lines", async () => {
    const { planThumbnail } = await import("../src/thumbnail.ts");
    const plan = planThumbnail("Why Ice Is Slippery");
    expect(plan.lines.length).toBeLessThanOrEqual(2);
    expect(plan.size).toBe(132);
  });

  it("never emits an empty line", async () => {
    const { planThumbnail } = await import("../src/thumbnail.ts");
    const plan = planThumbnail("A   title   with   gaps");
    expect(plan.lines.every((line) => line.trim().length > 0)).toBe(true);
  });

  it("falls back to the channel name for a blank title", async () => {
    const { planThumbnail } = await import("../src/thumbnail.ts");
    expect(planThumbnail("   ").lines.join(" ")).toBe("LOGICWEIRD");
  });
});
