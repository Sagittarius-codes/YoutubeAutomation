/**
 * Phase 1 CLI contract tests.
 *
 * These cover the parsing rules that v3 got wrong in ways that produced *silent* wrong
 * behaviour — a flag that matched nothing, a positional read from the wrong index — which
 * a human reading the output would not notice but which rewrites the wrong scene.
 */
import { describe, expect, it } from "vitest";
import { countFlag, episodeCode, flag, has, positionals, UsageError } from "../src/args.ts";

describe("flag", () => {
  it("reads both --name and -name", () => {
    expect(flag(["--scene", "14"], "scene")).toBe("14");
    expect(flag(["-scene", "14"], "scene")).toBe("14");
  });

  it("treats a flag followed by another flag as a bare switch", () => {
    expect(flag(["--scene", "--approve"], "scene")).toBeUndefined();
  });

  it("returns undefined for an absent flag", () => {
    expect(flag(["resume", "e001"], "scene")).toBeUndefined();
  });

  it("finds has() in both forms", () => {
    expect(has(["--approve"], "approve")).toBe(true);
    expect(has(["-approve"], "approve")).toBe(true);
    expect(has([], "approve")).toBe(false);
  });
});

describe("positionals", () => {
  it("does not mistake a flag's value for a positional", () => {
    // The bug this guards: `fix e001 --scene 14 "instruction"` reading 14 as the instruction.
    const argv = ["e001", "--scene", "14", "shorten the label"];
    expect(positionals(argv, ["scene"])).toEqual(["e001", "shorten the label"]);
  });

  it("keeps a multi-word positional as one argument when the shell already joined it", () => {
    expect(positionals(["e001", "a long topic string"], [])).toEqual(["e001", "a long topic string"]);
  });

  it("drops bare switches", () => {
    expect(positionals(["--approve", "e001"], [])).toEqual(["e001"]);
  });
});

describe("countFlag", () => {
  it("returns the fallback when the flag is absent", () => {
    expect(countFlag([], "limit", 60)).toBe(60);
  });

  it("throws a UsageError when the flag is present with no usable value", () => {
    expect(() => countFlag(["--limit"], "limit", 60)).toThrow(UsageError);
    expect(() => countFlag(["--limit", "abc"], "limit", 60)).toThrow(UsageError);
    expect(() => countFlag(["--limit", "0"], "limit", 60)).toThrow(UsageError);
  });

  it("accepts a positive whole number", () => {
    expect(countFlag(["--limit", "25"], "limit", 60)).toBe(25);
  });
});

describe("episodeCode", () => {
  it("padding-normalises to three digits", () => {
    expect(episodeCode("e1")).toBe("e001");
    expect(episodeCode("E042")).toBe("e042");
    expect(episodeCode("e999")).toBe("e999");
  });

  it("rejects anything that is not an episode code", () => {
    for (const bad of [undefined, "", "001", "e12x", "episode1", "e1234"]) {
      expect(() => episodeCode(bad)).toThrow(UsageError);
    }
  });

  it("never infers a code from a topic or a filename", () => {
    // A topic string must not be silently coerced into an episode.
    expect(() => episodeCode("why the ocean is blue")).toThrow(UsageError);
  });
});
