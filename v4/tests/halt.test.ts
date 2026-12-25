/**
 * Verification gate 2: a zero-retry halt writes `failed.json`.
 *
 * This is the behavioural core of v4's error policy. Two things are asserted that a
 * "does it write a file" test would miss:
 *   - the LLM client makes exactly ONE request on a schema failure (no paid repair call),
 *   - a transport 4xx (not 429/5xx) is also not retried, because retrying it is pure
 *     wall-clock loss with a misleading error at the end.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { openStore } from "../src/db.ts";
import { chatStructured, chat, LlmError } from "../src/llm.ts";
import { haltEpisode, normaliseSceneId, recoveryCommand, sceneNumber } from "../src/notify.ts";
import { failedSchema, StageValidationError } from "../src/schemas.ts";
import { sandbox, type Sandbox } from "./helpers.ts";

let box: Sandbox;
let outDir: string;
const originalKey = process.env.FIREWORKS_API_KEY;
const originalAlt = process.env.LLM_API_KEY;

beforeEach(() => {
  box = sandbox();
  outDir = mkdtempSync(path.join(tmpdir(), "v4-halt-"));
  // Fake key: these tests must never reach a real provider.
  process.env.FIREWORKS_API_KEY = "fake-key-for-tests-0123456789";
  delete process.env.LLM_API_KEY;
});
afterEach(() => {
  box.dispose();
  rmSync(outDir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  if (originalKey === undefined) delete process.env.FIREWORKS_API_KEY;
  else process.env.FIREWORKS_API_KEY = originalKey;
  if (originalAlt === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = originalAlt;
});

/** A fetch stub that records every request and replies with the given bodies in order. */
function stubFetch(responses: { status?: number; body: unknown }[]) {
  const calls: { url: string; body: string }[] = [];
  const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    const response = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    const status = response.status ?? 200;
    return new Response(typeof response.body === "string" ? response.body : JSON.stringify(response.body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", mock);
  return { calls, mock };
}

const okBody = (content: string) => ({
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 100, completion_tokens: 50 },
});

describe("zero paid retries", () => {
  it("makes exactly one request when the reply is valid JSON but schema-invalid", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    const { calls } = stubFetch([{ body: okBody('{"answer": 42}') }]);

    await expect(
      chatStructured(
        {
          tier: "fast",
          episode: "e001",
          stage: "scene_props",
          system: "You emit props.",
          user: "Make props for s01.",
          schema: z.object({ label: z.string(), value: z.number() }),
        },
        database,
      ),
    ).rejects.toBeInstanceOf(StageValidationError);

    expect(calls).toHaveLength(1);
    // The one call that did happen is still charged — a halt does not refund spend.
    expect(database.spendForEpisode("e001").calls).toBe(1);
    database.close();
  });

  it("makes exactly one request when the reply contains no JSON at all", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    const { calls } = stubFetch([{ body: okBody("Sure! Here is your script: (no JSON)") }]);

    await expect(
      chatStructured({ tier: "fast", episode: "e001", stage: "script", system: "s", user: "u", schema: z.object({ ok: z.boolean() }) }, database),
    ).rejects.toThrow(/no JSON object/);

    expect(calls).toHaveLength(1);
    database.close();
  });

  it("never reads reasoning_content as the answer", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    // A reasoning model that put JSON in reasoning_content but left content empty.
    stubFetch([
      {
        body: {
          choices: [{ message: { content: "", reasoning_content: '{"ok":true}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        },
      },
    ]);

    await expect(
      chatStructured({ tier: "fast", episode: "e001", stage: "script", system: "s", user: "u", schema: z.object({ ok: z.boolean() }) }, database),
    ).rejects.toBeInstanceOf(LlmError);

    database.close();
  });

  it("does not retry a 400 (caller error) — only 429/5xx are transient", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    const { calls } = stubFetch([{ status: 400, body: { error: "model not found" } }]);

    await expect(chat({ tier: "fast", episode: "e001", stage: "script", system: "s", user: "u" }, database)).rejects.toThrow(/HTTP 400/);
    expect(calls).toHaveLength(1);
    // A failed transport response consumed no tokens, so nothing is charged.
    expect(database.spendForEpisode("e001").calls).toBe(0);
    database.close();
  });

  it("retries a 503 up to transient_attempts, then surfaces the error", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    // Sandbox config sets transient_attempts: 3 and transient_statuses: [429, 503].
    const { calls } = stubFetch([{ status: 503, body: { error: "overloaded" } }]);

    await expect(chat({ tier: "fast", episode: "e001", stage: "script", system: "s", user: "u" }, database)).rejects.toThrow(/HTTP 503/);
    expect(calls).toHaveLength(3);
    expect(database.spendForEpisode("e001").calls).toBe(0);
    database.close();
  }, 20_000);

  it("refuses to call at all once the persisted call cap is reached", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    for (let i = 0; i < 16; i++) {
      database.recordCost({ episode: "e001", stage: "script", provider: "test", model: "m", usd: 0.001 });
    }
    const { calls } = stubFetch([{ body: okBody('{"ok":true}') }]);

    await expect(chat({ tier: "fast", episode: "e001", stage: "script", system: "s", user: "u" }, database)).rejects.toThrow(/call cap reached/i);
    // The guard runs before fetch, so the provider was never contacted.
    expect(calls).toHaveLength(0);
    database.close();
  });
});

describe("halt writes failed.json", () => {
  it("writes a schema-valid failed.json with spend, scene and recovery command", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");
    database.recordCost({ episode: "e001", stage: "scenes", provider: "test", model: "m", usd: 0.0842 });

    const result = await haltEpisode(
      {
        episode: "e001",
        stage: "qa",
        sceneId: "s14",
        error: "text overflow detected in #label-3 (1940px > 1800px safe width)",
        previewPath: "data/e001/qa/s14.png",
      },
      { store: database, outDir, alert: async () => false },
    );

    const file = path.join(outDir, "failed.json");
    expect(existsSync(file)).toBe(true);
    const written = JSON.parse(readFileSync(file, "utf8"));
    // The file validates against our own schema — a malformed halt record is worse than none.
    expect(failedSchema.safeParse(written).success).toBe(true);
    expect(written).toMatchObject({
      episode: "e001",
      stage: "qa",
      sceneId: "s14",
      usdSoFar: 0.0842,
      callsSoFar: 1,
      previewPath: "data/e001/qa/s14.png",
    });
    expect(written.recovery).toBe('npm run v4 -- fix e001 --scene 14 "<what to change>"');
    expect(result.file).toBe(file);

    // The episode is marked halted and the stage marked failed, so `status` tells the truth.
    expect(database.episode("e001")?.status).toBe("halted");
    expect(database.stage("e001", "qa")?.status).toBe("failed");
    expect(database.scene("e001", "s14")?.status).toBe("failed");
    database.close();
  });

  it("generates a resume command when the halt is not scene-specific", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");

    const result = await haltEpisode(
      { episode: "e001", stage: "script", error: "schema invalid: scenes: expected array, received string" },
      { store: database, outDir, alert: async () => false },
    );

    expect(result.record.recovery).toBe("npm run v4 -- resume e001");
    expect(result.record.sceneId).toBeUndefined();
    database.close();
  });

  it("still writes the file when Telegram alerting throws", async () => {
    const database = openStore(box.dbFile);
    database.createEpisode("e001", "topic");

    // A notification outage must never turn a clean halt into a crash: the artifact and
    // DB state are already durable, and the console box already printed.
    const result = await haltEpisode(
      { episode: "e001", stage: "facts", error: "no verifiable claims found" },
      {
        store: database,
        outDir,
        alert: async () => {
          throw new Error("network down");
        },
      },
    );

    expect(result.notified).toBe(false);
    expect(existsSync(path.join(outDir, "failed.json"))).toBe(true);
    expect(database.episode("e001")?.status).toBe("halted");
    database.close();
  });
});

describe("recovery command formatting", () => {
  it("normalises every way an operator might type a scene", () => {
    expect(normaliseSceneId("14")).toBe("s14");
    expect(normaliseSceneId("s14")).toBe("s14");
    expect(normaliseSceneId("S014")).toBe("s14");
    expect(normaliseSceneId(7)).toBe("s07");
    expect(() => normaliseSceneId("scene14")).toThrow(/not a scene id/);
  });

  it("prints the bare number the operator types back", () => {
    expect(sceneNumber("s14")).toBe("14");
    expect(sceneNumber("s07")).toBe("7");
  });

  it("uses an explicit override when a stage supplies one", () => {
    expect(recoveryCommand({ episode: "e001", stage: "compile", error: "x", recovery: "re-run compile" })).toBe("re-run compile");
  });
});
