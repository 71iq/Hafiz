import { isLocalDate, type LocalDate } from "@/lib/habit/dates";

/**
 * D-02: the local date from which a new run counts wird days only and takes grace by the per-run
 * rule (D-05). A run that started earlier keeps the deployed weights and grace until it ends, so an
 * update never lowers a streak. supabase/migrations/20261128120000_habit_rules_from.sql carries the
 * same literal for the server's profile streak. Both must be the day Android 1.0.25 is published,
 * merged that day, so the server, web and installed phones switch together and the date is in the
 * past for tests on the real clock.
 */
export const HABIT_RULES_FROM: LocalDate = "2026-12-06";

/** How a run counts: the deployed weights (`old`) or wird days only (`new`). */
export type RunRules = "old" | "new";

/**
 * What decides a run's rules. `oldRulesThrough` is the latest day an older client counted on this
 * account (synced `habit_old_rules_run_<date>` markers): a run that starts on or before it keeps the
 * deployed weights, because that client counted it that way.
 */
export type HabitRules = Readonly<{
  from: LocalDate;
  oldRulesThrough: LocalDate | null;
}>;

export const DEFAULT_HABIT_RULES: HabitRules = { from: HABIT_RULES_FROM, oldRulesThrough: null };

/**
 * A run's rules from its first day. A day synced later can only move a run's start earlier or join
 * it to an earlier run, so a run that is old-rule stays old-rule.
 */
export function rulesOfRun(runStart: LocalDate, rules: HabitRules = DEFAULT_HABIT_RULES): RunRules {
  if (runStart < rules.from) return "old";
  return rules.oldRulesThrough !== null && runStart <= rules.oldRulesThrough ? "old" : "new";
}

/**
 * Each upgraded device writes its own marker key, named by its date, so last-write-wins sync can
 * never replace one device's marker with another's. Readers take the latest date of every key with
 * this prefix; the bare key is read too.
 */
export const OLD_RULES_MARKER_PREFIX = "habit_old_rules_run";

export function oldRulesMarkerKey(through: LocalDate): string {
  return `${OLD_RULES_MARKER_PREFIX}_${through}`;
}

export function isOldRulesMarkerKey(key: string): boolean {
  return key === OLD_RULES_MARKER_PREFIX || key.startsWith(`${OLD_RULES_MARKER_PREFIX}_`);
}

/**
 * Reads one marker value: a bare date, or a JSON date or array of dates. Anything else is an empty
 * list.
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

/** The latest date across marker values, or null. */
export function oldRulesThroughOf(values: Iterable<string>): LocalDate | null {
  let latest: LocalDate | null = null;
  for (const value of values) {
    for (const date of parseRunMarker(value)) if (latest === null || date > latest) latest = date;
  }
  return latest;
}

/**
 * D-02, P-13: on a device that ran an older client, the marker date to write on this client's first
 * start: the latest covered day through today, which that client counted by the deployed weights.
 * Null when it changes nothing: no such day, a day before the rules date (every run through it is
 * old-rule already), or a marker that already reaches it.
 */
export function planOldRulesThrough(
  input: Readonly<{ dates: Iterable<LocalDate>; today: LocalDate; rules: HabitRules }>,
): LocalDate | null {
  const { today, rules } = input;
  let latest: LocalDate | null = null;
  for (const date of input.dates) if (date <= today && (latest === null || date > latest)) latest = date;
  if (latest === null || latest < rules.from) return null;
  if (rules.oldRulesThrough !== null && latest <= rules.oldRulesThrough) return null;
  return latest;
}
