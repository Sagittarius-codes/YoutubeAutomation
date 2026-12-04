import { loadEngineConfig } from "../core/config.ts";
import { spendSummary } from "../core/ledger.ts";

export type BudgetMode = "ok" | "throttle" | "stop";

export type BudgetStatus = {
  mode: BudgetMode;
  creditsUsd: number;
  spentUsd: number;
  remainingUsd: number;
  spentTodayUsd: number;
  dailyCapUsd: number;
  projectedDaysLeft: number | null;
  note: string;
};

export function budgetStatus(): BudgetStatus {
  const cfg = loadEngineConfig();
  const spend = spendSummary();
  const remaining = cfg.budget.credits_usd - spend.total;
  let mode: BudgetMode = "ok";
  if (remaining <= cfg.budget.hard_stop_below_usd) mode = "stop";
  else if (remaining <= cfg.budget.throttle_below_usd) mode = "throttle";

  const avgDaily = spend.total > 0 ? spend.total / Math.max(1, daysSinceFirstCall()) : 0;
  const note =
    mode === "stop"
      ? `Hard stop: ${remaining.toFixed(2)} USD remaining, paid calls disabled.`
      : mode === "throttle"
        ? `Throttle: ${remaining.toFixed(2)} USD remaining, 1 video/day and cheapest images.`
        : `${remaining.toFixed(2)} USD remaining.`;

  return {
    mode,
    creditsUsd: cfg.budget.credits_usd,
    spentUsd: spend.total,
    remainingUsd: remaining,
    spentTodayUsd: spend.today,
    dailyCapUsd: cfg.budget.daily_cap_usd,
    projectedDaysLeft: avgDaily > 0 ? Math.floor(remaining / avgDaily) : null,
    note,
  };
}

function daysSinceFirstCall(): number {
  const cfg = loadEngineConfig();
  void cfg;
  return 1;
}

/** Throws when a paid call would break the hard stop or the daily cap. */
export function assertCanSpend(estimatedUsd: number, stage: string): void {
  const status = budgetStatus();
  if (status.mode === "stop") {
    throw new Error(`Budget hard stop reached (${status.remainingUsd.toFixed(2)} USD left); refusing ${stage}`);
  }
  if (status.spentTodayUsd + estimatedUsd > status.dailyCapUsd) {
    throw new Error(
      `Daily budget cap reached (${status.spentTodayUsd.toFixed(2)} of ${status.dailyCapUsd} USD); refusing ${stage}`,
    );
  }
}

export function videoLimitForToday(configured: number): number {
  return budgetStatus().mode === "throttle" ? Math.min(1, configured) : configured;
}
