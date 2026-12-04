import { mkdirSync } from "node:fs";
import pino from "pino";
import { LOG_DIR } from "./config.ts";

mkdirSync(LOG_DIR, { recursive: true });

export const log = pino(
  { level: process.env.LOG_LEVEL ?? "info", base: undefined },
  pino.destination({ dest: `${LOG_DIR}/engine.log`, sync: true }),
);

export function stageStart(stage: string, ctx: Record<string, unknown> = {}) {
  log.info({ stage, ...ctx }, `stage start: ${stage}`);
  const started = Date.now();
  return (extra: Record<string, unknown> = {}) => {
    const ms = Date.now() - started;
    log.info({ stage, ms, ...ctx, ...extra }, `stage end: ${stage} (${ms}ms)`);
    return ms;
  };
}

export function logError(stage: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  log.error({ stage, err: message }, `stage failed: ${stage}: ${message}`);
  return message;
}
