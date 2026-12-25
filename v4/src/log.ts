/**
 * Shared console logging. No dependency, no config, no state.
 */
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const COLORS: Record<string, string> = {
  info: "\x1b[36m",
  ok: "\x1b[32m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
  step: "\x1b[35m",
};

function write(level: string, message: string, extra?: Record<string, unknown>): void {
  const suffix = extra && Object.keys(extra).length ? ` ${DIM}${JSON.stringify(extra)}${RESET}` : "";
  process.stdout.write(`${COLORS[level] ?? ""}${level.padEnd(5)}${RESET} ${message}${suffix}\n`);
}

export const log = {
  info: (message: string, extra?: Record<string, unknown>) => write("info", message, extra),
  ok: (message: string, extra?: Record<string, unknown>) => write("ok", message, extra),
  warn: (message: string, extra?: Record<string, unknown>) => write("warn", message, extra),
  error: (message: string, extra?: Record<string, unknown>) => write("error", message, extra),
  step: (message: string, extra?: Record<string, unknown>) => write("step", message, extra),
  /** A raw line, uncoloured — for tables the operator will read or paste. */
  plain: (message: string) => process.stdout.write(`${message}\n`),
};
