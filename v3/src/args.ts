/**
 * Command-line flag parsing.
 *
 * This lives in its own module rather than inside main.ts so it can be tested without
 * executing the CLI: main.ts calls main() at import time, so any test that imported it
 * would run a real pipeline.
 *
 * The bug this fixes: only the double-dash form was recognised. The documented
 * `batch -n 2` matched nothing, `Number(undefined)` became NaN, the loop ran zero
 * times, and the command still exited 0 — a silent no-op that looks like success.
 */

/** Reads a flag as either `--name value` or `-name value`. */
export function flag(argv: string[], name: string): string | undefined {
  for (const prefix of ["--", "-"]) {
    const index = argv.indexOf(`${prefix}${name}`);
    if (index === -1) continue;
    const value = argv[index + 1];
    // A flag followed by another flag has no value; treat it as a bare switch.
    if (value === undefined || value.startsWith("-")) return undefined;
    return value;
  }
  return undefined;
}

export function has(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`) || argv.includes(`-${name}`);
}

/**
 * A flag that must be a positive whole number.
 *
 * Throws rather than falling back to a default, because a typo in `--count` should not
 * quietly produce a different number of videos than the operator asked for.
 *
 * A negative value (`--count -2`) parses as "flag followed by another flag" and so has
 * no value; that is an error too, not a silent fall back to the default. Only a flag
 * that is genuinely absent gets the default.
 */
export function countFlag(argv: string[], name: string, fallback: number): number {
  const raw = flag(argv, name);
  if (raw === undefined) {
    if (!has(argv, name)) return fallback;
    throw new Error(`--${name} needs a whole number of 1 or more, e.g. --${name} 5`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--${name} must be a whole number of 1 or more (got "${raw}")`);
  }
  return value;
}
