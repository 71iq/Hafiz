/**
 * GR2-01, engagement 2.8 and D-43: today's step as Home's streak card words it, read for the
 * reminder planner, so a reminder and Home name the same amount at the same minute. The inputs are
 * the ones Home passes to describeStep (app/(tabs)/home.tsx with buildHomeCard): the resolver's
 * step, today's merged tally (yesterday's make-up tally while it is open), the plan's unit and the
 * new lines left in today's portion.
 */
import type { AppDatabase } from "@/lib/database/types";
import { describeStep, type StepText } from "@/lib/engagement/step";
import { getMemorizedAyahCardCount } from "@/lib/fsrs/queries";
import { addDays } from "@/lib/habit/dates";
import type { WirdMinimum, WirdTally } from "@/lib/habit/minimum";
import { loadHabitOverview, readWirdTally } from "@/lib/habit/queries";
import { loadTodayWird, type TodayWird } from "@/lib/hifz/pages";
import { loadStudyState, type StudyStep } from "@/lib/study/resolve";

export type TodayStep = Readonly<{
  step: StepText;
  /** Pages or ayah cards are memorized, so a later date has review (forecastStep). */
  hasMemorized: boolean;
}>;

export const NO_TALLY: WirdTally = { pageUnits: 0, countedMs: 0, memorizeStep: false };

/**
 * Today's step from the resolver's step and the reads around it, as Home's card builds it. The tally
 * decides the target: today's own, or yesterday's make-up tally while it is open (Home's card).
 */
export function describeTodayStep(input: {
  study: StudyStep;
  minimum: WirdMinimum;
  tally: WirdTally;
  wird: TodayWird | null;
  memorizedCards: number;
}): TodayStep {
  const { wird } = input;
  const step = describeStep({
    study: { step: input.study },
    minimum: input.minimum,
    tally: input.tally,
    planUnit: wird?.plan.unit ?? null,
    newLines: wird ? Math.max(0, wird.newLines - wird.memorizeLinesToday) : 0,
  });
  return { step, hasMemorized: input.memorizedCards > 0 || (wird?.memorizedPages ?? 0) > 0 };
}

/**
 * GR3 review: only the resolver's step, for the widget, which keeps the last one and words it with
 * its own reads, so a publish never waits for the resolver. Null when the read failed.
 */
export async function readStudyStep(db: AppDatabase, now: Date): Promise<StudyStep | null> {
  try {
    const { step } = await loadStudyState(db, now);
    return step.kind === "home" && step.reason === "failed" ? null : step;
  } catch (error) {
    console.warn("[Widget] Could not read today's step:", error);
    return null;
  }
}

/**
 * Today's step, or null when a read fails; the planner then names the full minimum, as before. The
 * widget words the same step from readStudyStep and today's own tally (GR3 review).
 */
export async function readTodayStep(db: AppDatabase, now: Date): Promise<TodayStep | null> {
  try {
    const [study, wird, overview, memorizedCards] = await Promise.all([
      loadStudyState(db, now),
      loadTodayWird(db, now).catch(() => null),
      loadHabitOverview(db, { now }),
      getMemorizedAyahCardCount(db).catch(() => 0),
    ]);
    const makeUp = overview.streak.makeUpPending;
    const tally =
      !makeUp && overview.streak.doneToday
        ? NO_TALLY
        : await readWirdTally(db, {
            day: makeUp ? addDays(overview.today, -1) : overview.today,
            makeUp,
            settings: overview.settings,
          }).catch(() => NO_TALLY);
    return describeTodayStep({ study: study.step, minimum: overview.settings.minimum, tally, wird, memorizedCards });
  } catch (error) {
    console.warn("[Reminders] Could not read today's step:", error);
    return null;
  }
}
