/**
 * Command-line parsing helpers.
 *
 * Kept out of cli.ts so they can be unit-tested: `cli.ts` runs `main()` when imported as
 * a program, so any test that imported the parser from there would execute a real run.
 *
 * Why not use a framework: v4 has five commands and one optional flag each. A dependency
 * here would be one more thing to break on Node 26 with no behaviour to show for it.
 */

/**
 * A bad invocation, not a failed run.
 *
 * Distinguished from any other error so the CLI can exit 2 (usage) instead of 1
 * (failure): a typo in the episode code must not look like a pipeline crash to a script
 * or a human watching the exit status.
 */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** Reads `--name value` or `-name value`. A flag followed by another flag has no value. */
export function flag(argv: readonly string[], name: string): string | undefined {
  for (const prefix of ["--", "-"]) {
    const index = argv.indexOf(`${prefix}${name}`);
    if (index === -1) continue;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) return undefined;
    return value;
  }
  return undefined;
}

export function has(argv: readonly string[], name: string): boolean {
  return argv.includes(`--${name}`) || argv.includes(`-${name}`);
}

/**
 * Positional arguments: everything that is not a flag and not the value of a flag.
 *
 * `flagValueIndexes` is passed in because `--scene 14` makes `14` a value, not a
 * positional — without this, `fix e001 --scene 14 "shorten it"` would read `14` as the
 * instruction and silently rewrite the wrong thing.
 */
export function positionals(argv: readonly string[], flagNames: readonly string[]): string[] {
  const out: string[] = [];
  const skip = new Set<number>();
  for (const name of flagNames) {
    for (const prefix of ["--", "-"]) {
      const index = argv.indexOf(`${prefix}${name}`);
      if (index === -1) continue;
      const value = argv[index + 1];
      if (value !== undefined && !value.startsWith("-")) skip.add(index + 1);
    }
  }
  argv.forEach((item, index) => {
    if (skip.has(index)) return;
    if (item.startsWith("-")) return;
    out.push(item);
  });
  return out;
}

/**
 * A positive whole number flag.
 *
 * Throws instead of defaulting when the flag is present but unusable: `--scene` with a
 * typo must not quietly re-render scene 1.
 */
export function countFlag(argv: readonly string[], name: string, fallback: number): number {
  const raw = flag(argv, name);
  if (raw === undefined) {
    if (!has(argv, name)) return fallback;
    throw new UsageError(`--${name} needs a whole number of 1 or more, e.g. --${name} 5`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new UsageError(`--${name} must be a whole number of 1 or more (got "${raw}")`);
  }
  return value;
}

/** Episode codes are `e001`-style and never inferred, so a typo cannot touch e002. */
export function episodeCode(raw: string | undefined): string {
  if (!raw) throw new UsageError("an episode code is required, e.g. e001");
  const match = /^e(\d{1,3})$/i.exec(raw.trim());
  if (!match) throw new UsageError(`"${raw}" is not an episode code — expected e001 style`);
  return `e${match[1]!.padStart(3, "0")}`;
}
