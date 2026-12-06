/**
 * Sanitized session-end inputs for the WP-08 tests: an overview built by the real snapshot from a
 * list of days, and a session result for an event. No database.
 */
import { emptySessionContext, type SessionEndContext, type SessionResult } from "@/lib/engagement/session-end";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays, atLocalTime, type LocalDate } from "@/lib/habit/dates";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitOverview } from "@/lib/habit/queries";
import type { HabitRules } from "@/lib/habit/rules-date";
import { effectiveWeekStart, parseHabitSettings, type HabitSettings } from "@/lib/habit/settings";
import { missedMoments } from "@/lib/engagement/missed-moments";
import { runStartOn } from "@/lib/habit/streak";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { DayStatus, HabitDay } from "@/lib/habit/types";

export const SE_TODAY = "2026-12-10";
export const SE_NOW = atLocalTime(SE_TODAY, 15 * 60);
/**
 * The rules date these cases were written against, fixed so they do not move when HABIT_RULES_FROM
 * moves to a release date: runs from 2026-11-28 count wird days only, earlier ones keep the old weights.
 */
export const SE_RULES: HabitRules = { from: "2026-11-28", oldRulesThrough: null };

/** `length` days of `status` ending on `last`. */
export function seRun(
  last: LocalDate,
  length: number,
  status: DayStatus = "done",
  extra: Partial<HabitDay> = {},
): HabitDay[] {
  return Array.from({ length }, (_, i) => ({
    localDate: addDays(last, -(length - 1 - i)),
    status,
    fullMet: false,
    ...extra,
  }));
}

export function seOverview(
  days: readonly HabitDay[],
  options: Readonly<{ today?: LocalDate; now?: Date; settings?: Partial<HabitSettings> }> = {},
): HabitOverview {
  const today = options.today ?? SE_TODAY;
  const now = options.now ?? SE_NOW;
  const settings: HabitSettings = {
    ...parseHabitSettings(new Map()),
    minimum: DEFAULT_WIRD_MINIMUM,
    rules: SE_RULES,
    hasPlan: true,
    ...options.settings,
  };
  const sorted = [...days].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
  const snapshot = buildHabitSnapshot({
    days: sorted,
    today,
    now,
    makeUpCutoff: makeUpCutoffFor(addDays(today, -1)),
    pause: settings.pause,
    goal: settings.goal,
    rules: settings.rules,
    rest: settings.restWeekdays,
    hasPlan: true,
  });
  return { ...snapshot, settings, days: sorted, minimumProgressToday: 1 };
}

/** A session that met today's minimum with the streak `overview` shows. */
export function seResult(overview: HabitOverview | null, extra: Partial<SessionResult> = {}): SessionResult {
  return {
    event: overview ? { kind: "minimum_met", length: overview.streak.length } : null,
    overview,
    againCount: 0,
    total: 10,
    durationMs: 10 * 60_000,
    ...extra,
  };
}

export function seContext(extra: Partial<SessionEndContext> = {}): SessionEndContext {
  return emptySessionContext({ now: SE_NOW, language: "en", ...extra });
}

/**
 * GR2-02: the celebration keys earlier session ends recorded, so a fixture's past milestones, first
 * grace day and full weeks read as already shown and only today's moment is new. A test of a missed
 * moment passes its own `celebrated` instead.
 */
export function seShownBefore(overview: HabitOverview, language: "en" | "ar" = "en"): ReadonlySet<string> {
  const yesterday = addDays(overview.today, -1);
  const days = overview.days.filter((day) => day.localDate <= yesterday);
  const map = new Map(days.map((day) => [day.localDate, day]));
  const shown = new Set<string>();
  for (let round = 0; round < 50; round += 1) {
    const owed = missedMoments({
      days,
      today: yesterday,
      rules: overview.settings.rules,
      showStreak: overview.settings.showStreak !== false,
      celebrated: shown,
      runStart: runStartOn(map, yesterday),
      weekStart: effectiveWeekStart(overview.settings, language),
      khatm: false,
      offApp: false,
    });
    if (owed.length === 0) break;
    for (const moment of owed) shown.add(moment.key);
  }
  return shown;
}
