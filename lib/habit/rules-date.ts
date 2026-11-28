import { isLocalDate, type LocalDate } from "@/lib/habit/dates";

/**
 * D-02: the local date from which a new run counts wird days only and takes grace by the per-run
 * rule (D-05). A run that started earlier keeps the deployed weights and grace until it ends, so an
 * update never lowers a streak. supabase/migrations/20261128120000_habit_rules_from.sql carries the
 * same literal for the server's profile streak; change both in one merge, and keep it in the past
 * so tests on the real clock do not change behavior on the day it arrives.
 */
export const HABIT_RULES_FROM: LocalDate = "2026-11-28";

/** How a run counts: the deployed weights (`old`) or wird days only (`new`). */
export type RunRules = "old" | "new";

/**
 * What decides a run's rules. `oldRulesRuns` lists the starts of runs that began on or after
 * `from` but were counted by an older client (synced `habit_old_rules_run`).
 */
export type HabitRules = Readonly<{
  from: LocalDate;
  oldRulesRuns: readonly LocalDate[];
}>;

export const DEFAULT_HABIT_RULES: HabitRules = { from: HABIT_RULES_FROM, oldRulesRuns: [] };

export function rulesOfRun(runStart: LocalDate, rules: HabitRules = DEFAULT_HABIT_RULES): RunRules {
  return runStart < rules.from || rules.oldRulesRuns.includes(runStart) ? "old" : "new";
}

/** A marker list keeps this many run starts, the latest ones. */
const MAX_MARKED_RUNS = 30;

/**
 * Reads a run marker. The value is a JSON array of run starts; a bare date (the spec's single
 * start) is read as a list of one. Anything else is an empty list.
 */
export function parseRunMarker(value: string | undefined): LocalDate[] {
  if (!value) return [];
  if (isLocalDate(value)) return [value];
  try {
    const parsed: unknown = JSON.parse(value);
    if (isLocalDate(parsed)) return [parsed];
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter(isLocalDate))].sort();
  } catch {
    return [];
  }
}

/** The run starts a marker keeps: sorted, unique, the latest MAX_MARKED_RUNS. */
export function keptRunMarks(starts: Iterable<LocalDate>): LocalDate[] {
  return [...new Set(starts)].sort().slice(-MAX_MARKED_RUNS);
}

export function formatRunMarker(starts: Iterable<LocalDate>): string {
  return JSON.stringify(keptRunMarks(starts));
}
