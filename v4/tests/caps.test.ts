/**
 * Verification gate 1: SQLite caps persist across a DB reopen.
 *
 * The regression this guards: v2 tracked `callsThisVideo` in a module variable, so every
 * restart handed the pipeline a fresh call allowance and the daily cap could never fire.
 * These tests close the database file and reopen it, which is exactly what a crash does.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../src/db.ts";
import { budgetSnapshot, guardBudget, BudgetError, priceFor } from "../src/llm.ts";
import { sandbox, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => {
  box = sandbox({ budget: { max_usd_per_video: 0.25, daily_cap_usd: 1.0, max_llm_calls_per_video: 3, credits_usd: 20 } });
});
afterEach(() => box.dispose());

describe("persisted caps", () => {
  it("counts calls recorded before a close+reopen", () => {
    const first = openStore(box.dbFile);
    first.createEpisode("e001", "test topic");
    for (let i = 0; i < 2; i++) {
      first.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", tokensIn: 10, tokensOut: 10, usd: 0.001 });
    }
    expect(first.spendForEpisode("e001")).toEqual({ usd: expect.closeTo(0.002, 6), calls: 2 });
    first.close();

    // A crash + restart: brand new DatabaseSync over the same file.
    const second = openStore(box.dbFile);
    const after = second.spendForEpisode("e001");
    second.close();

    expect(after.calls).toBe(2);
    expect(after.usd).toBeCloseTo(0.002, 6);
  });

  it("refuses the call after a reopen when the call cap is already spent", () => {
    const first = openStore(box.dbFile);
    first.createEpisode("e001", "test topic");
    for (let i = 0; i < 3; i++) {
      first.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.001 });
    }
    first.close();

    const second = openStore(box.dbFile);
    // The cap is 3 and 3 calls already happened, so the very first guard after restart trips.
    expect(() => guardBudget("e001", second)).toThrow(BudgetError);
    second.close();
  });

  it("refuses the call after a reopen when the per-video USD cap is already spent", () => {
    const first = openStore(box.dbFile);
    first.createEpisode("e001", "test topic");
    first.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.30 });
    first.close();

    const second = openStore(box.dbFile);
    expect(() => guardBudget("e001", second)).toThrow(/per-video cap/i);
    second.close();
  });

  it("does not charge one episode's calls against another episode's cap", () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "one");
    database.createEpisode("e002", "two");
    for (let i = 0; i < 3; i++) {
      database.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.001 });
    }
    expect(() => guardBudget("e001", database)).toThrow(BudgetError);
    // e002 has spent nothing, so it is free to run. Only the *daily* cap is shared.
    expect(() => guardBudget("e002", database)).not.toThrow();
    database.close();
  });

  it("counts the daily cap across all episodes", () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "one");
    database.createEpisode("e002", "two");
    // Sandbox caps: per-video $0.25, daily $1.00. Keep each episode under its own cap so
    // the trip that fires is provably the shared daily one, not a per-video stop.
    database.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.2 });
    database.recordCost({ episode: "e002", stage: "script", provider: "test", model: "m", usd: 0.2 });
    // e003 has spent nothing itself, so only the shared daily total can refuse it.
    database.createEpisode("e003", "three");
    database.recordCost({ episode: "e002", stage: "packaging", provider: "test", model: "m", usd: 0.6 });

    expect(database.spendForEpisode("e003").usd).toBe(0);
    expect(() => guardBudget("e003", database)).toThrow(/daily cap/i);
    expect(budgetSnapshot("e003", database).todayUsd).toBeCloseTo(1.0, 6);
    database.close();
  });

  it("reports cap headroom in the snapshot the CLI prints", () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    database.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.05 });
    const snapshot = budgetSnapshot("e001", database);
    expect(snapshot.caps.maxUsdPerEpisode).toBe(0.25);
    expect(snapshot.caps.maxCallsPerEpisode).toBe(3);
    expect(snapshot.episodeUsd).toBeCloseTo(0.05, 6);
    database.close();
  });
});

describe("pricing", () => {
  it("prices fast and strong tiers differently", () => {
    // 1 Mtok in + 1 Mtok out on each tier.
    expect(priceFor("fast", 1_000_000, 1_000_000)).toBeCloseTo(0.65, 6);
    expect(priceFor("strong", 1_000_000, 1_000_000)).toBeCloseTo(5.8, 6);
  });

  it("matches the documented per-10-minute-video cost band", () => {
    // A 10-minute video is roughly 3k in / 6k out per fast call over ~12 calls.
    const usd = 12 * priceFor("fast", 3000, 6000);
    expect(usd).toBeLessThan(0.25);
    expect(usd).toBeGreaterThan(0);
  });
});

describe("nextStage", () => {
  it("walks the stage machine in order and never skips a gate", () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    expect(database.nextStage("e001")).toBe("facts");
    database.setStage("e001", "facts", "done");
    expect(database.nextStage("e001")).toBe("script");
    database.setStage("e001", "script", "done");
    // approval_script comes before packaging — a gate cannot be walked past.
    expect(database.nextStage("e001")).toBe("approval_script");
    database.close();
  });

  it("returns undefined when every stage is done", () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    for (const stage of ["facts", "script", "approval_script", "packaging", "audio_export", "audio_import", "scenes", "qa", "compile", "approval_final", "publish"]) {
      database.setStage("e001", stage, "done");
    }
    expect(database.nextStage("e001")).toBeUndefined();
    database.close();
  });
});
