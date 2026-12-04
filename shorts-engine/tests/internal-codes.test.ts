import { describe, it, expect } from "vitest";
import { scanInternalCode, lintMetadata } from "../src/qc/policy.ts";

describe("internal codes", () => {
  it("scanInternalCode flags e999 and generic e-digits", () => {
    expect(scanInternalCode("nothing here", "e999")).toBe(false);
    expect(scanInternalCode("intro e999 outro", "e999")).toBe(true);
    expect(scanInternalCode("code e42 appears", "e001")).toBe(true);
  });

  it("lintMetadata rejects any field containing the code", () => {
    const code = "e999";
    const issues = lintMetadata(
      { title: "A fine title", description: "mentions e999 here", tags: ["science"], pinned_comment: "hi" },
      code,
    );
    expect(issues.some((issue) => issue.kind === "internal_code")).toBe(true);
  });

  it("lintMetadata passes clean metadata", () => {
    const issues = lintMetadata(
      { title: "A fine title", description: "no codes", tags: ["science"], pinned_comment: "hi" },
      "e999",
    );
    expect(issues.filter((issue) => issue.kind === "internal_code")).toHaveLength(0);
  });
});
