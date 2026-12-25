#!/usr/bin/env node
/**
 * v4 command line.
 *
 * Phase 1 ships five commands — `doctor`, `status`, `cost`, `resume`, `fix` — plus the
 * dry `new` that creates an episode row so `status`/`resume` have something to act on.
 * Stage modules (facts, script, packaging, audio, scenes, qa, compile, publish) arrive in
 * Phases 2–5; `resume` already walks the machine in order and reports the stage it stops
 * at, so each phase only has to register its implementation here.
 *
 * Exit codes: 0 success, 1 failure, 2 usage error, 3 halted/budget stop (safe to resume).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { episodeCode, countFlag, flag, has, positionals, UsageError } from "./args.ts";
import { ensureDirs, episodeDir } from "./config.ts";
import { STAGES, store, type Stage } from "./db.ts";
import { BudgetError, budgetSnapshot } from "./llm.ts";
import { log } from "./log.ts";
import { doctor, printDoctor } from "./doctor.ts";
import { normaliseSceneId, sceneNumber } from "./notify.ts";

const EXIT = { ok: 0, failed: 1, usage: 2, halted: 3 } as const;

/** Flags that consume a following value, so `positionals` does not mistake it for an argument. */
const VALUE_FLAGS = ["scene", "instruction", "limit", "topic"] as const;

const USAGE = `v4 — LogicWeird long-form explainer pipeline

  npm run v4 -- doctor                        environment, media, key, db, budget (free)
  npm run v4 -- status [e001]                 all episodes, or one episode's stages
  npm run v4 -- cost [--limit 60]             spend by episode/stage plus cap headroom
  npm run v4 -- new <e001> "<topic>"          create an episode at stage:facts
  npm run v4 -- resume [e001]                 run from the first unfinished stage
  npm run v4 -- fix <e001> --scene <NN> "<instruction>"
                                              regenerate only scene NN, then its render + QA

  --mock    generate fixtures instead of calling the LLM (Phases 2+; costs $0.00)
`;

/* ---------------------------------------------------------------- status */

function cmdStatus(argv: string[]): number {
  const database = store();
  const target = positionals(argv, VALUE_FLAGS)[0];

  if (target) {
    const code = episodeCode(target);
    const episode = database.episode(code);
    if (!episode) {
      log.error(`status: no episode ${code}`);
      return EXIT.usage;
    }
    const spend = database.spendForEpisode(code);
    log.step(`${code} · ${episode.topic}`);
    log.plain(`  title   ${episode.title ?? "(not written yet)"}`);
    log.plain(`  stage   ${episode.stage ?? "—"}   status ${episode.status}`);
    log.plain(`  spend   $${spend.usd.toFixed(4)} · ${spend.calls} LLM call(s)`);
    if (episode.error) log.plain(`  error   ${episode.error}`);

    const stages = new Map(database.stages(code).map((row) => [row.stage, row]));
    const next = database.nextStage(code);
    log.step("stages");
    for (const stage of STAGES) {
      const row = stages.get(stage);
      const mark = row?.status === "done" ? "✓" : stage === next ? "→" : row?.status === "failed" ? "✗" : "·";
      const artifact = row?.artifact_path ? ` ${path.relative(process.cwd(), row.artifact_path)}` : "";
      log.plain(`  ${mark} ${stage.padEnd(18)} ${(row?.status ?? "pending").padEnd(16)}${artifact}`);
    }
    const scenes = database.scenes(code);
    if (scenes.length) {
      log.step("scenes");
      for (const scene of scenes) {
        log.plain(
          `  ${scene.scene_id}  ${(scene.template ?? "?").padEnd(14)} ${(scene.status ?? "pending").padEnd(12)} ` +
            `${scene.duration_sec?.toFixed(2) ?? "—"}s  qa=${scene.qa_passed === null ? "—" : scene.qa_passed ? "pass" : "FAIL"}` +
            `${scene.error ? `  ${scene.error.slice(0, 60)}` : ""}`,
        );
      }
    }
    const failedFile = path.join(episodeDir(code), "failed.json");
    if (episode.status === "halted") log.warn(`halted — see ${path.relative(process.cwd(), failedFile)}`);
    return EXIT.ok;
  }

  const episodes = database.episodes(25);
  if (!episodes.length) {
    log.info("status: no episodes yet — create one with  npm run v4 -- new e001 \"<topic>\"");
    return EXIT.ok;
  }
  log.step("episodes");
  for (const episode of episodes) {
    const spend = database.spendForEpisode(episode.code);
    const next = database.nextStage(episode.code) ?? "done";
    log.plain(
      `  ${episode.code}  ${episode.status.padEnd(17)} ${(episode.stage ?? "—").padEnd(15)} ` +
        `next=${next.padEnd(16)} $${spend.usd.toFixed(4)}  ${(episode.title ?? episode.topic).slice(0, 52)}`,
    );
  }
  return EXIT.ok;
}

/* ------------------------------------------------------------------ cost */

function cmdCost(argv: string[]): number {
  const database = store();
  const limit = countFlag(argv, "limit", 60);
  const rows = database.costsByStage(limit);
  const budget = budgetSnapshot(null, database);
  const { caps } = budget;

  if (rows.length) {
    log.step("cost by episode / stage");
    for (const row of rows) {
      log.plain(`  ${(row.episode ?? "(none)").padEnd(8)} ${row.stage.padEnd(16)} $${row.usd.toFixed(5)}  ${row.calls} call(s)`);
    }
  } else {
    log.info("cost: no LLM spend recorded yet");
  }

  log.step("caps");
  const line = (label: string, used: number, cap: number) =>
    log.plain(`  ${label.padEnd(10)} $${used.toFixed(4)} / $${cap.toFixed(2)}   ${cap > 0 ? `${((used / cap) * 100).toFixed(0)}%` : "—"}`);
  line("today", budget.todayUsd, caps.dailyUsd);
  line("all time", budget.totalUsd, caps.creditsUsd);
  if (rows.length) log.plain(`  per video  cap $${caps.maxUsdPerEpisode.toFixed(2)} · cap ${caps.maxCallsPerEpisode} calls`);
  return EXIT.ok;
}

/* ------------------------------------------------------------------- new */

function cmdNew(argv: string[]): number {
  const args = positionals(argv, VALUE_FLAGS);
  const code = episodeCode(args[0]);
  const topic = args.slice(1).join(" ").trim() || flag(argv, "topic")?.trim();
  if (!topic) {
    log.error('new: a topic is required — npm run v4 -- new e001 "why the ocean is blue"');
    return EXIT.usage;
  }
  const database = store();
  if (database.episode(code)) {
    log.error(`new: ${code} already exists`);
    return EXIT.usage;
  }
  database.createEpisode(code, topic);
  episodeDir(code);
  log.ok(`new: ${code} created at stage facts`);
  log.info(`next: npm run v4 -- resume ${code}`);
  return EXIT.ok;
}

/* ---------------------------------------------------------------- resume */

async function cmdResume(argv: string[]): Promise<number> {
  const target = positionals(argv, VALUE_FLAGS)[0];
  if (!target) {
    log.error("resume: an episode code is required — npm run v4 -- resume e001");
    return EXIT.usage;
  }
  const code = episodeCode(target);
  const database = store();
  const episode = database.episode(code);
  if (!episode) {
    log.error(`resume: no episode ${code}`);
    return EXIT.usage;
  }

  const next = database.nextStage(code);
  if (!next) {
    log.ok(`resume: ${code} has finished every stage`);
    return EXIT.ok;
  }

  // A human gate is a stage, so resume can never walk past an approval by accident.
  if (next === "approval_script" || next === "approval_final") {
    database.setEpisodeField(code, { stage: next, status: "awaiting_approval", error: null });
    database.setStage(code, next, "awaiting_approval");
    log.warn(`resume: ${code} is waiting at ${next}`);
    log.plain(`  review the artifacts in ${path.relative(process.cwd(), episodeDir(code))}, then run:`);
    log.plain(`    npm run v4 -- resume ${code} --approve`);
    return EXIT.ok;
  }

  const registry = stageRegistry();
  const run = registry[next];
  if (!run) {
    // Phase 1 ships the machine, not the stages. This is the honest state of the code.
    log.warn(`resume: ${code} stops at ${next} — that stage lands in Phase ${phaseFor(next)}`);
    log.plain(`  phase 1 provides: doctor, status, cost, resume, fix`);
    log.plain(`  current progress: ${describeProgress(database, code)}`);
    return EXIT.halted;
  }

  log.step(`resume: ${code} from ${next}`);
  return guard(() => run(code, argv));
}

/**
 * `--approve` closes the gate resume is currently waiting at.
 *
 * Approval is an explicit flag rather than "press enter" because it is the one place a
 * human costs money by being absent: rendering past an unreviewed script burns the whole
 * render budget on narration nobody signed off on.
 */
function approveGate(code: string, gate: "approval_script" | "approval_final"): number {
  const database = store();
  database.setStage(code, gate, "done");
  const next = database.nextStage(code) ?? "done";
  database.setEpisodeField(code, { status: "in_progress", stage: next, error: null });
  log.ok(`approve: ${code} passed ${gate}`);
  log.info(`next: ${next === "done" ? "every stage is complete" : `npm run v4 -- resume ${code}`} (will run ${next})`);
  return EXIT.ok;
}

function describeProgress(database: ReturnType<typeof store>, code: string): string {
  const done = database.stages(code).filter((row) => row.status === "done").map((row) => row.stage);
  return done.length ? `done: ${done.join(", ")}` : "no stage completed yet";
}

/* ------------------------------------------------------------------- fix */

function cmdFix(argv: string[]): number {
  const args = positionals(argv, VALUE_FLAGS);
  const code = episodeCode(args[0]);
  const sceneFlag = flag(argv, "scene");
  if (!sceneFlag) {
    log.error('fix: --scene is required — npm run v4 -- fix e001 --scene 14 "shorten the label"');
    return EXIT.usage;
  }
  const sceneId = normaliseSceneId(sceneFlag);
  const instruction = args.slice(1).join(" ").trim();
  if (!instruction) {
    log.error(`fix: an instruction is required — npm run v4 -- fix ${code} --scene ${sceneNumber(sceneId)} "<what to change>"`);
    return EXIT.usage;
  }

  const database = store();
  if (!database.episode(code)) {
    log.error(`fix: no episode ${code}`);
    return EXIT.usage;
  }
  const scene = database.scene(code, sceneId);
  if (!scene) {
    log.error(`fix: ${code} has no scene ${sceneId} — scenes are registered by the scenes stage (Phase 4)`);
    return EXIT.usage;
  }

  // The whole point of `fix`: touch one scene, leave every other scene and the audio alone.
  log.step(`fix: ${code} scene ${sceneId} — ${instruction}`);
  log.plain(`  template ${scene.template ?? "?"} · current status ${scene.status ?? "pending"}`);
  log.warn(`fix: scene regeneration lands in Phase 4 (scenes.ts / render.ts / qa.ts)`);
  log.plain(`  when it lands this command will: re-generate props for ${sceneId} only, re-render it, re-run its QA`);
  return EXIT.halted;
}

/* ----------------------------------------------------------------- stage map */

/**
 * Stage implementations, registered by later phases.
 *
 * Typed as a map of optional functions so an unregistered stage is a *known* gap
 * (`stops at <stage> — lands in Phase N`) rather than a crash or, worse, a silent skip.
 */
export type StageRunner = (code: string, argv: string[]) => Promise<number> | number;

const REGISTRY: Partial<Record<Stage, StageRunner>> = {};

export function registerStage(stage: Stage, runner: StageRunner): void {
  REGISTRY[stage] = runner;
}

function stageRegistry(): Partial<Record<Stage, StageRunner>> {
  return REGISTRY;
}

function phaseFor(stage: Stage): number {
  switch (stage) {
    case "facts":
    case "script":
    case "packaging":
      return 2;
    case "audio_export":
    case "audio_import":
      return 3;
    case "scenes":
    case "qa":
      return 4;
    case "compile":
    case "publish":
      return 5;
    default:
      return 0;
  }
}

/* ----------------------------------------------------------------- plumbing */

/**
 * Maps failures onto exit codes the shell can branch on.
 *
 *   2 usage   — the operator typed something wrong; nothing ran.
 *   3 halted  — a cap or an unbuilt stage stopped a legitimate run; safe to resume.
 *   1 failure — anything else.
 */
async function guard(fn: () => Promise<number> | number): Promise<number> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof UsageError) {
      log.error(error.message);
      return EXIT.usage;
    }
    if (error instanceof BudgetError) {
      log.error(error.message);
      return EXIT.halted;
    }
    log.error(error instanceof Error ? error.message : String(error));
    return EXIT.failed;
  }
}

async function main(): Promise<number> {
  const [, , command, ...argv] = process.argv;
  ensureDirs();

  switch (command) {
    case "doctor":
      return printDoctor(doctor());

    case "status":
      return await guard(() => cmdStatus(argv));

    case "cost":
      return await guard(() => cmdCost(argv));

    case "new":
      return await guard(() => cmdNew(argv));

    case "resume":
      if (has(argv, "approve")) {
        const code = episodeCode(positionals(argv, VALUE_FLAGS)[0]);
        const database = store();
        const gate = database.nextStage(code);
        if (gate !== "approval_script" && gate !== "approval_final") {
          log.error(`approve: ${code} is not waiting at a gate (next stage is ${gate ?? "none"})`);
          return EXIT.usage;
        }
        return await guard(() => approveGate(code, gate));
      }
      return await guard(() => cmdResume(argv));

    case "fix":
      return await guard(() => cmdFix(argv));

    case "help":
    case "--help":
    case "-h":
    case undefined:
      log.plain(USAGE);
      return command === undefined ? EXIT.usage : EXIT.ok;

    default:
      log.error(`unknown command "${command}"`);
      log.plain(USAGE);
      return EXIT.usage;
  }
}

/**
 * Only run when executed as the program, not when a test imports this module.
 *
 * Tests need `registerStage` and the command functions; without this guard, importing
 * cli.ts would execute `main()` against the test runner's argv and exit the process.
 */
const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
main()
  .then((code) => {
    // exitCode rather than exit(): lets stdout flush, so a piped `doctor` still prints.
    process.exitCode = code;
  })
    .catch((error: unknown) => {
      log.error(error instanceof Error ? error.message : String(error));
      process.exitCode = EXIT.failed;
    });
}

export { main, cmdStatus, cmdCost, cmdNew, cmdResume, cmdFix, approveGate, phaseFor, EXIT };
