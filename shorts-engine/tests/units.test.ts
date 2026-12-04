import { describe, expect, it, beforeEach } from "vitest";
import { jaccard5Gram, textOverlap, firstSixWords } from "../src/qc/similarity.ts";
import { budgetFor, wordRange } from "../src/writer/structures.ts";
import { totalWords, mockScript } from "../src/writer/script.ts";
import { compositeScore } from "../src/learn/score.ts";
import { toUtcIso, dateInTz } from "../src/publish/slots.ts";
import { pickArm } from "../src/planner/bandit.ts";
import { ruleViolations, type Axes } from "../src/orchestrator/variation.ts";
import { lintMetadata, lintScript, scanInternalCode } from "../src/qc/policy.ts";
import { buildManifest } from "../src/render/manifest.ts";
import { RenderManifestSchema, type Shot } from "../src/core/schemas.ts";
import { loadSkin } from "../src/core/config.ts";
import { run } from "../src/core/db.ts";
import { cueAudio } from "../src/assets/sfx.ts";
import { wordTimings, displayText, spokenText } from "../src/assets/align.ts";
import type { Brief } from "../src/core/schemas.ts";

const brief: Brief = {
  series_id: "how_it_works",
  topic: "why fibre optic glass traps light",
  angle: "Light stays trapped inside a glass thread because of one angle.",
  claim: "Total internal reflection keeps light inside an optical fibre core.",
  twist: "The boundary between two glasses guides the light, not the glass itself.",
  emotion: "awe",
  hook_type: "Question",
  source_seeds: ["https://en.wikipedia.org/wiki/Total_internal_reflection", "fibre core cladding"],
  why_original: "We compare the critical angle with a worked number.",
};

describe("similarity", () => {
  it("detects near-duplicate scripts and ignores unrelated ones", () => {
    const a = "light stays inside the glass because the boundary bends it back at a shallow angle";
    const b = "light stays inside the glass because the boundary bends it back at a shallow angle today";
    expect(jaccard5Gram(a, b)).toBeGreaterThan(0.5);
    expect(jaccard5Gram(a, "a completely different sentence about ocean currents and weather")).toBeLessThan(0.1);
  });

  it("compares topic overlap by tokens", () => {
    expect(textOverlap("fibre optic glass traps light", "why fibre optic cable traps light")).toBeGreaterThan(0.5);
    expect(firstSixWords("One  hair of glass carries 16,000 calls")).toBe("one hair of glass carries 16");
  });
});

describe("word and duration math", () => {
  it("uses the three buckets from the spec", () => {
    expect(wordRange("short")).toEqual([55, 78]);
    expect(wordRange("mid")).toEqual([80, 105]);
    expect(wordRange("long")).toEqual([110, 135]);
    expect(budgetFor("mid").minSeconds).toBe(29);
  });

  it("generates a mock script inside the bucket and with one beat per line", () => {
    const script = mockScript({ brief, hook: "Your phone knows where you slept", structureId: "S1", bucket: "mid", lessons: [] });
    expect(script.lines.length).toBe(script.beats.length);
    expect(script.lines.length).toBeGreaterThanOrEqual(8);
    expect(totalWords(script.lines)).toBeGreaterThan(55);
    expect(totalWords(script.lines)).toBeLessThan(150);
    expect(script.lines[0]).toBe("Your phone knows where you slept");
    expect(script.originality_note.length).toBeGreaterThan(20);
  });
});

describe("composite score", () => {
  it("rewards retention and sits between 0 and 1", () => {
    const trailing = [
      { avgViewPct: 40, views: 1000, subsPer1000: 1, sharesPer1000: 2 },
      { avgViewPct: 60, views: 4000, subsPer1000: 3, sharesPer1000: 6 },
      { avgViewPct: 80, views: 9000, subsPer1000: 5, sharesPer1000: 10 },
    ];
    expect(compositeScore(trailing[0]!, trailing)).toBeGreaterThan(0);
    expect(compositeScore(trailing[2]!, trailing)).toBeLessThanOrEqual(1);
    expect(compositeScore(trailing[2]!, trailing)).toBeGreaterThan(compositeScore(trailing[0]!, trailing));
  });
});

describe("slots", () => {
  it("converts audience-local time to UTC", () => {
    const iso = toUtcIso("2026-12-10", "07:30");
    const back = new Intl.DateTimeFormat("en-GB", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
    expect(back).toBe("07:30");
    expect(dateInTz(0)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("bandit", () => {
  it("returns a valid arm", () => {
    const arm = pickArm();
    expect(arm.seriesId).toBeTruthy();
    expect(arm.structureId).toMatch(/^S[1-5]$/);
  });
});

describe("variation", () => {
  beforeEach(() => {
    run("DELETE FROM videos");
  });

  it("rejects a triple repeated within six videos", () => {
    const axes: Axes = {
      series: "how_it_works",
      structure: "S1",
      hook_type: "Question",
      voice: "am_michael",
      skin_variant: "a",
      length_bucket: "mid",
      music_track_id: "synth:curious",
    };
    for (let i = 0; i < 6; i++) {
      run(
        `INSERT INTO videos (code, state, series_id, structure_id, hook_type, voice, skin, music_track_id, length_bucket, axes_json, created_at, updated_at)
         VALUES (?, 'PUBLISHED', ?, ?, ?, ?, 'how_it_works', ?, ?, ?, '2026-01-01', '2026-01-01')`,
        `e90${i}`,
        axes.series,
        axes.structure,
        axes.hook_type,
        axes.voice,
        axes.music_track_id,
        axes.length_bucket,
        JSON.stringify(axes),
      );
    }
    const problems = ruleViolations(axes, "A brand new opening line");
    expect(problems.join(" ")).toContain("triple repeated");
    expect(problems.join(" ")).toContain("voice");
  });
});

describe("policy", () => {
  it("flags banned phrases and sensitive advice", () => {
    expect(lintScript(["Did you know glass flows", "You should invest in glass"], "hook", "LogicWeird").map((i) => i.kind)).toContain("banned_phrase");
    expect(lintScript(["You should invest now"], "hook", "LogicWeird").map((i) => i.kind)).toContain("sensitive_advice");
  });

  it("rejects internal codes in metadata", () => {
    expect(scanInternalCode("This is e014")).toBe(true);
    const issues = lintMetadata(
      { title: "A perfectly normal title about glass and how fibre optics actually work e014", description: "text", tags: ["science"], pinned_comment: "question?" },
      "e014",
    );
    expect(issues.map((issue) => issue.kind)).toContain("internal_code");
    expect(issues.map((issue) => issue.kind)).toContain("title_length");
  });
});

describe("captions and manifest", () => {
  it("keeps pronunciation markup separate and timings monotonic", () => {
    expect(displayText("A [G P S|GPS] fix in [nineteen eighty one|1981]")).toBe("A GPS fix in 1981");
    expect(spokenText("A [G P S|GPS] fix")).toBe("A G P S fix");
    const words = wordTimings("The core is thinner than a hair.", 1, 2);
    expect(words[0]!.start).toBe(1);
    for (let i = 1; i < words.length; i++) expect(words[i]!.start).toBeGreaterThanOrEqual(words[i - 1]!.end - 1e-6);
  });

  it("builds a schema-valid manifest without any internal code text in captions", () => {
    const skin = loadSkin("how_it_works");
    const lines = ["Your phone knows where you slept", "The cable carries sixteen thousand calls"];
    const timing = lines.map((line, index) => {
      const start = index * 2;
      return { index, start, end: start + 2, seconds: 2, words: wordTimings(line, start, 2).map((w) => ({ ...w, emphasis: false })) };
    });
    const shots: Shot[] = [
      { idx: 0, lineIndex: 0, startWord: 0, endWord: 3, kind: "ai_image", prompt: "glass", motion: "zoom_in", emphasisWords: [], sfxCue: "whoosh", transitionIn: "cut", heroImage: true },
      { idx: 1, lineIndex: 1, startWord: 0, endWord: 3, kind: "number", motion: "static_punch", overlayText: "16,000", emphasisWords: [], sfxCue: "hit", transitionIn: "zoom_punch", heroImage: false },
    ];
    const manifest = buildManifest({
      internalCode: "e999",
      skin,
      fps: 30,
      width: 1080,
      height: 1920,
      shots,
      timings: timing,
      shotAssets: new Map([[0, "/tmp/none.jpg"]]),
      audioPath: "mix.wav",
      hookText: lines[0]!,
      skinVariant: "a",
    });
    expect(RenderManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.internalCode).toBe("e999");
    expect(manifest.captions.some((caption) => /e\d{2,4}/i.test(caption.word))).toBe(false);
    expect(manifest.shots[0]!.startFrame).toBe(0);
    expect(manifest.durationInFrames).toBe(120);
  });
});

describe("brand", () => {
  it("has no legacy brand names outside DECISIONS.md", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(import.meta.dirname, "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (["node_modules", "data", ".git", "fixtures", "tests"].includes(entry)) continue;
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx|js|mjs|json|ya?ml|md|html)$/.test(entry) && entry !== "DECISIONS.md") {
          const text = readFileSync(full, "utf8").toLowerCase();
          if (text.includes("bitsnlogic") || text.includes("bitslogic")) offenders.push(full);
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});

describe("sfx", () => {
  it("returns non-silent cue audio for every cue the director can emit", () => {
    for (const cue of ["whoosh", "hit", "riser", "drop", "tick", "shimmer"]) {
      const samples = cueAudio(cue);
      expect(samples.length).toBeGreaterThan(100);
      expect(Math.max(...samples.map((v) => Math.abs(v)))).toBeGreaterThan(0.5);
    }
  });
});
