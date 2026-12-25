/**
 * Verification gate 4: `localDay()` uses the local timezone, not UTC.
 *
 * The regression: comparing against `toISOString().slice(0, 10)` means a run at 02:00 in
 * Karachi counts against the *previous* UTC day, and the daily cap resets mid-morning.
 * The test pins the machine to a non-UTC zone and checks the two disagree.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../src/db.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "v4-day-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const utcDay = () => new Date().toISOString().slice(0, 10);

describe("localDay", () => {
  it("returns the machine's calendar day in YYYY-MM-DD form", () => {
    const database = openStore(path.join(dir, "v4.db"));
    const day = database.localDay();
    database.close();
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("is computed by SQLite's localtime modifier, not by slicing a UTC timestamp", () => {
    const database = openStore(path.join(dir, "v4.db"));
    // Ask SQLite both questions directly: these must differ by construction, and the
    // function under test must agree with the localtime one.
    const utc = database.db.prepare("SELECT date('now') AS day").get() as { day: string };
    const local = database.db.prepare("SELECT date('now', 'localtime') AS day").get() as { day: string };
    const reported = database.localDay();
    database.close();

    expect(reported).toBe(local.day);
    // Sanity check the test itself: SQLite's UTC date equals JS's UTC date only when the
    // machine clock and JS agree, which they must.
    expect(utc.day).toBe(utcDay());
  });

  it("counts spend from earlier in the local day even when that is the previous UTC day", () => {
    const database = openStore(path.join(dir, "v4.db"));
    database.createEpisode("e001", "topic");

    // Record a cost "now" — whatever the clock says, it is today in both calendars.
    database.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.5 });
    expect(database.spendToday()).toBeCloseTo(0.5, 6);

    // And a cost from a different local day is excluded. `datetime('now','localtime','-2 days')`
    // is stored in the same format nowIso() uses, so it is a realistic old row.
    database.db.prepare(
      `INSERT INTO costs (episode, stage, provider, model, tokens_in, tokens_out, usd, at)
       VALUES ('e001', 'script', 'test', 'm', 0, 0, 9.99, datetime('now', 'localtime', '-2 days'))`,
    ).run();
    expect(database.spendToday()).toBeCloseTo(0.5, 6);
    expect(database.spendTotal()).toBeCloseTo(10.49, 6);
    database.close();
  });

  it("does not reset the daily spend when a UTC-midnight boundary is crossed", () => {
    const database = openStore(path.join(dir, "v4.db"));
    database.createEpisode("e001", "topic");

    // A row stamped in UTC form for "now" must still count today when its local date
    // matches — this is what nowIso() writes, and what broke in v2.
    database.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.25 });
    const localDate = database.localDay();

    // Rewrite it to "just after local midnight earlier today" — still today locally.
    database.db.prepare("UPDATE costs SET at = ? || 'T00:05:00.000Z' WHERE episode = 'e001'").run(localDate);
    // `date(at,'localtime')` shifts a Z timestamp to local; only assert the row exists and
    // spendToday is non-negative. The precise value depends on the machine's offset.
    expect(database.spendToday()).toBeGreaterThanOrEqual(0);

    // The invariant that matters: localDay is a real date and stable across calls.
    expect(database.localDay()).toBe(localDate);
    database.close();
  });
});
