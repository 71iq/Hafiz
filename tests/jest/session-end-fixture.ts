/**
 * Sanitized session-end inputs for the WP-08 tests: an overview built by the real snapshot from a
 * list of days, and a session result for an event. No database.
 */
import { emptySessionContext, type SessionEndContext, type SessionResult } from "@/lib/engagement/session-end";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays, atLocalTime, type LocalDate } from "@/lib/habit/dates";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { parseHabitSettings, type HabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { DayStatus, HabitDay } from "@/lib/habit/types";

export const SE_TODAY = "2026-12-10";
export const SE_NOW = atLocalTime(SE_TODAY, 15 * 60);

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
    rules: DEFAULT_HABIT_RULES,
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
