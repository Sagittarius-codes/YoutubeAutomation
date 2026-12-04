import { all, get, nowIso, run } from "../core/db.ts";

export type Experiment = {
  id: number;
  name: string;
  variable: string;
  arm_a: string;
  arm_b: string;
  min_samples: number;
  status: string;
  result_json: string | null;
};

export function createExperiment(input: Omit<Experiment, "id" | "status" | "result_json">): number {
  const running = get<{ n: number }>("SELECT COUNT(*) AS n FROM experiments WHERE status = 'running'")?.n ?? 0;
  if (Number(running) >= 1) throw new Error("Only one experiment may run at a time");
  run(
    "INSERT INTO experiments (name, variable, arm_a, arm_b, min_samples, status) VALUES (?, ?, ?, ?, ?, 'running')",
    input.name,
    input.variable,
    input.arm_a,
    input.arm_b,
    input.min_samples,
  );
  return Number(get<{ id: number }>("SELECT MAX(id) AS id FROM experiments")!.id);
}

function statsFor(variable: string, value: string) {
  const column = /^[a-z_]+$/.test(variable) ? variable : "hook_type";
  const rows = all<{ score: number }>(`SELECT score FROM videos WHERE ${column} = ? AND score IS NOT NULL`, value);
  const n = rows.length;
  const mean = n ? rows.reduce((sum, row) => sum + row.score, 0) / n : 0;
  const variance = n > 1 ? rows.reduce((sum, row) => sum + (row.score - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean, variance };
}

/** Decides only when both arms reach min_samples and the difference beats one standard error. */
export function evaluateExperiments(): string[] {
  const decisions: string[] = [];
  const running = all<Experiment>("SELECT * FROM experiments WHERE status = 'running'");
  for (const experiment of running) {
    const a = statsFor(experiment.variable, experiment.arm_a);
    const b = statsFor(experiment.variable, experiment.arm_b);
    if (a.n < experiment.min_samples || b.n < experiment.min_samples) continue;
    const standardError = Math.sqrt(a.variance / a.n + b.variance / b.n);
    const difference = Math.abs(a.mean - b.mean);
    if (difference <= standardError) {
      run("UPDATE experiments SET status = 'no_effect', result_json = ? WHERE id = ?", JSON.stringify({ a, b, standardError }), experiment.id);
      decisions.push(`${experiment.name}: no effect (diff ${difference.toFixed(3)} <= SE ${standardError.toFixed(3)})`);
    } else {
      const winner = a.mean > b.mean ? experiment.arm_a : experiment.arm_b;
      run("UPDATE experiments SET status = 'decided', result_json = ? WHERE id = ?", JSON.stringify({ a, b, standardError, winner }), experiment.id);
      decisions.push(`${experiment.name}: ${winner} wins (diff ${difference.toFixed(3)} > SE ${standardError.toFixed(3)})`);
    }
  }
  return decisions;
}

export function runningExperiment(): Experiment | undefined {
  return get<Experiment>("SELECT * FROM experiments WHERE status = 'running' LIMIT 1");
}

export function experimentBriefArm(): { variable: string; arm: string } | null {
  const experiment = runningExperiment();
  if (!experiment) return null;
  return { variable: experiment.variable, arm: Math.random() < 0.5 ? experiment.arm_a : experiment.arm_b };
}

export function closeExperiment(id: number, result: string) {
  run("UPDATE experiments SET status = 'closed', result_json = ? WHERE id = ?", JSON.stringify({ manual: result }), id);
  void nowIso;
}
