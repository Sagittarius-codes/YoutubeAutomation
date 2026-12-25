/**
 * Verification gate 3: Zod rejects malformed stage files.
 *
 * Each case here is a real failure mode from an LLM-written artifact, not a hypothetical:
 * a claim citing a source that does not exist, a verified claim with no citation, a scene
 * id repeated, a chart visual with no fact behind it, a timing file that would drift.
 */
import { describe, expect, it } from "vitest";
import {
  crossValidateScript,
  factsSchema,
  failedSchema,
  packagingSchema,
  scriptSchema,
  timingSchema,
  TITLE_MAX_CHARS,
} from "../src/schemas.ts";
import { VALID_FACTS, validScript } from "./helpers.ts";

describe("facts.json", () => {
  it("accepts a well-formed facts file", () => {
    expect(factsSchema.safeParse(VALID_FACTS).success).toBe(true);
  });

  it("rejects a claim citing a source that does not exist", () => {
    const bad = structuredClone(VALID_FACTS);
    bad.claims[0]!.sourceIds = ["src_9"];
    const parsed = factsSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message).join(" ")).toMatch(/unknown source src_9/);
  });

  it("rejects a claim marked verified with no citation", () => {
    const bad = structuredClone(VALID_FACTS);
    bad.claims[0]!.sourceIds = [];
    const parsed = factsSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message).join(" ")).toMatch(/verified but cites no source/);
  });

  it("rejects duplicate claim ids", () => {
    const bad = structuredClone(VALID_FACTS);
    bad.claims.push({ ...bad.claims[0]! });
    expect(factsSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a facts file with no sources at all", () => {
    expect(factsSchema.safeParse({ ...VALID_FACTS, sources: [] }).success).toBe(false);
  });

  it("rejects a non-http source url", () => {
    const bad = structuredClone(VALID_FACTS);
    bad.sources[0]!.url = "ftp://example.com/paper.pdf";
    expect(factsSchema.safeParse(bad).success).toBe(false);
  });

  it("requires a verdict from the fixed set", () => {
    const bad = structuredClone(VALID_FACTS) as Record<string, unknown>;
    (bad.claims as { verdict: string }[])[0]!.verdict = "probably-true";
    expect(factsSchema.safeParse(bad).success).toBe(false);
  });

  it("strips unknown keys instead of halting on a chatty model", () => {
    const chatty = { ...structuredClone(VALID_FACTS), confidence: 0.92 };
    const parsed = factsSchema.safeParse(chatty);
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("confidence");
  });
});

describe("script.json", () => {
  it("accepts a well-formed script", () => {
    expect(scriptSchema.safeParse(validScript()).success).toBe(true);
  });

  it("rejects a first scene that is not the hook", () => {
    const bad = validScript();
    bad.scenes[0]!.section = "setup";
    const parsed = scriptSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message).join(" ")).toMatch(/first scene must be the hook/);
  });

  it("rejects a chart scene with no factId behind it", () => {
    const bad = validScript();
    bad.scenes[2]!.factIds = [];
    const parsed = scriptSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message).join(" ")).toMatch(/bar_chart but cites no factId/);
  });

  it("allows a title/quote scene to cite nothing", () => {
    // Only DATA_VISUALS need factIds. title_hook and quote_callout make no factual claim
    // on screen, so they may legitimately carry none — that asymmetry is the rule.
    const script = validScript();
    expect(script.scenes[0]!.visualType).toBe("title_hook");
    expect(script.scenes[0]!.factIds).toEqual([]);
    expect(scriptSchema.safeParse(script).success).toBe(true);
  });

  it("rejects duplicate scene ids", () => {
    const bad = validScript();
    bad.scenes[1]!.id = "s01";
    expect(scriptSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a scene id in the wrong shape", () => {
    const bad = validScript();
    bad.scenes[0]!.id = "scene-1";
    expect(scriptSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an unknown visualType", () => {
    const bad = validScript() as Record<string, unknown>;
    (bad.scenes as { visualType: string }[])[0]!.visualType = "powerpoint";
    expect(scriptSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a script too short to be an 8-minute explainer", () => {
    const bad = { ...validScript(), scenes: validScript().scenes.slice(0, 2) };
    expect(scriptSchema.safeParse(bad).success).toBe(false);
  });
});

describe("script x facts cross-validation", () => {
  it("passes when every cited fact exists and is not rejected", () => {
    const facts = factsSchema.parse(VALID_FACTS);
    const result = crossValidateScript(scriptSchema.parse(validScript()), facts);
    expect(result.errors).toEqual([]);
  });

  it("errors when the script cites a factId missing from facts.json", () => {
    const facts = factsSchema.parse(VALID_FACTS);
    const script = validScript();
    script.scenes[1]!.factIds = ["f99"];
    const result = crossValidateScript(scriptSchema.parse(script), facts);
    expect(result.errors.join(" ")).toMatch(/s02 cites f99, which is not in facts.json/);
  });

  it("errors when the script cites a rejected claim", () => {
    const facts = factsSchema.parse({ ...structuredClone(VALID_FACTS), claims: [{ ...VALID_FACTS.claims[0]!, verdict: "rejected" }] });
    const result = crossValidateScript(scriptSchema.parse(validScript()), facts);
    expect(result.errors.join(" ")).toMatch(/cites rejected claim f01/);
  });

  it("warns — but does not error — on an uncertain claim", () => {
    const facts = factsSchema.parse({ ...structuredClone(VALID_FACTS), claims: [{ ...VALID_FACTS.claims[0]!, verdict: "uncertain" }] });
    const result = crossValidateScript(scriptSchema.parse(validScript()), facts);
    expect(result.errors).toEqual([]);
    expect(result.warnings.join(" ")).toMatch(/unconfirmed claim f01/);
  });

  it("warns about verified claims that never reach the narration", () => {
    const facts = factsSchema.parse({
      ...structuredClone(VALID_FACTS),
      claims: [
        VALID_FACTS.claims[0]!,
        { id: "f02", statement: "An unused but verified claim.", verdict: "verified", sourceIds: ["src_1"] },
      ],
    });
    const result = crossValidateScript(scriptSchema.parse(validScript()), facts);
    expect(result.errors).toEqual([]);
    expect(result.warnings.join(" ")).toMatch(/never reach the narration: f02/);
  });
});

describe("timing.json", () => {
  const valid = () => ({
    sampleRate: 48000,
    totalDurationSec: 12.5,
    scenes: [
      { id: "s01", wavFile: "audio/s01.wav", startSec: 0, durationSec: 8.64, words: [{ word: "Every", startSec: 0.04, endSec: 0.31 }] },
      { id: "s02", wavFile: "audio/s02.wav", startSec: 8.64, durationSec: 3.86, words: [] },
    ],
  });

  it("accepts a gapless timeline", () => {
    expect(timingSchema.safeParse(valid()).success).toBe(true);
  });

  it("rejects a gap between scenes — the drift bug the master clock exists to prevent", () => {
    const bad = valid();
    bad.scenes[1]!.startSec = 8.7; // 0.06s of drift
    const parsed = timingSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message).join(" ")).toMatch(/timing would drift/);
  });

  it("rejects a total that disagrees with the summed scenes", () => {
    const bad = { ...valid(), totalDurationSec: 30 };
    expect(timingSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a zero-length scene", () => {
    const bad = valid();
    bad.scenes[1]!.durationSec = 0;
    expect(timingSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a word that ends before it starts", () => {
    const bad = valid();
    bad.scenes[0]!.words = [{ word: "Every", startSec: 0.4, endSec: 0.1 }];
    expect(timingSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a word that outlives its scene", () => {
    const bad = valid();
    bad.scenes[0]!.words = [{ word: "Every", startSec: 8.0, endSec: 9.5 }];
    const parsed = timingSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message).join(" ")).toMatch(/past the scene's duration/);
  });
});

describe("packaging.json", () => {
  const valid = () => ({
    titles: [
      { angle: "contrarian", text: "The ocean is not reflecting the sky" },
      { angle: "mechanism", text: "How water eats red light" },
      { angle: "stakes", text: "Every blue photo you own is slightly wrong" },
      { angle: "mystery", text: "The colour water refuses to keep" },
      { angle: "payoff", text: "Why the sea looks blue, finally explained" },
    ],
    thumbnails: [
      { id: "t1", headline: "The water said no", focalVisual: "a red beam vanishing in blue water", file1280: "thumbs/t1.png", file160: "thumbs/mobile_preview.png" },
      { id: "t2", headline: "Red light dies", focalVisual: "a spectrum with the red end cut off", file1280: "thumbs/t2.png", file160: "thumbs/mobile_preview.png" },
      { id: "t3", headline: "Not a mirror", focalVisual: "an ocean under a grey sky with the same blue", file1280: "thumbs/t3.png", file160: "thumbs/mobile_preview.png" },
    ],
    payoffCheck: { openingLineMatches: true, note: "hook promises the mechanism the video delivers" },
    description: "Two lines of hook, the core topic keywords, and the NOAA source link for the claim about absorption.",
    chapters: [
      { timeSec: 0, title: "Intro" },
      { timeSec: 40, title: "Absorption" },
      { timeSec: 180, title: "What reaches your eye" },
    ],
    pinnedComment: "Where did you first hear the sky-reflection explanation?",
  });

  it("accepts well-formed packaging", () => {
    expect(packagingSchema.safeParse(valid()).success).toBe(true);
  });

  it(`rejects a title longer than ${TITLE_MAX_CHARS} characters`, () => {
    const bad = valid();
    bad.titles[0]!.text = "x".repeat(TITLE_MAX_CHARS + 1);
    expect(packagingSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects fewer than five title angles", () => {
    const bad = valid();
    bad.titles = bad.titles.slice(0, 4);
    expect(packagingSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects five titles that repeat an angle", () => {
    const bad = valid();
    bad.titles[4]!.angle = "contrarian";
    const parsed = packagingSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message).join(" ")).toMatch(/all five angles/);
  });

  it("rejects a thumbnail headline outside 2–4 words", () => {
    const bad = valid();
    bad.thumbnails[0]!.headline = "The ocean is not a mirror for the sky at all";
    expect(packagingSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects out-of-order chapters", () => {
    const bad = valid();
    bad.chapters.reverse();
    expect(packagingSchema.safeParse(bad).success).toBe(false);
  });

  it("requires exactly three thumbnails and five titles", () => {
    expect(packagingSchema.safeParse({ ...valid(), thumbnails: valid().thumbnails.slice(0, 2) }).success).toBe(false);
  });
});

describe("failed.json", () => {
  const valid = {
    episode: "e001",
    stage: "qa",
    sceneId: "s14",
    error: "text overflow",
    usdSoFar: 0.0842,
    callsSoFar: 9,
    previewPath: "v4/data/e001/qa/s14.png",
    recovery: 'npm run v4 -- fix e001 --scene 14 "<what to change>"',
  };

  it("accepts a well-formed halt record", () => {
    expect(failedSchema.safeParse(valid).success).toBe(true);
  });

  it("allows a stage halt with no scene", () => {
    const { sceneId, previewPath, ...rest } = valid;
    expect(failedSchema.safeParse(rest).success).toBe(true);
  });

  it("rejects a stage-only halt that carries a scene id in the wrong shape", () => {
    expect(failedSchema.safeParse({ ...valid, sceneId: "scene14" }).success).toBe(false);
  });

  it("rejects a malformed episode code", () => {
    expect(failedSchema.safeParse({ ...valid, episode: "001" }).success).toBe(false);
  });

  it("rejects an unknown key — failed.json is ours, not a model's", () => {
    expect(failedSchema.safeParse({ ...valid, retryCount: 3 }).success).toBe(false);
  });

  it("rejects a negative or fractional call count", () => {
    expect(failedSchema.safeParse({ ...valid, callsSoFar: 9.5 }).success).toBe(false);
    expect(failedSchema.safeParse({ ...valid, callsSoFar: -1 }).success).toBe(false);
  });
});
