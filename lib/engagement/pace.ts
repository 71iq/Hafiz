import { z } from "zod";
import type { AppDatabase } from "@/lib/database/types";
import { putHifzPlan, readHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { readLocalSetting, writeLocalSetting } from "@/lib/notifications/settings";
import { readSettingsLock } from "@/lib/engagement/settings-lock";

const PACE_KEY = "device_engagement_observed_pace";
/**
 * The plan fields a pace choice sets together (the setup's presets change several at once), so
 * "Keep the smaller pace" restores all of them. Baselines saved before these were added lack the
 * last three; those fields then keep the live plan's value.
 */
const PACE_FIELDS = ["newPerDay", "cycleDays", "recentDays", "recentEvery", "dailyBudgetMin"] as const;
const paceSchema = z.object({
  unit: z.enum(["page", "half", "ayah"]),
  method: z.enum(["standard", "ottoman", "review_only"]),
  fullCoverage: z.boolean().default(false),
  newPerDay: z.number().min(0).max(2),
  cycleDays: z.number().int().min(1).max(60),
  recentDays: z.number().int().min(1).max(60).optional(),
  recentEvery: z.number().int().min(1).max(3).optional(),
  dailyBudgetMin: z.number().int().min(5).max(240).optional(),
});
type Pace = z.infer<typeof paceSchema>;
/** field names what rose by more than half: new memorization, or the revision portion through a shorter cycle. */
export type PaceReview = { before: Pace; after: Pace; field: "newPerDay" | "cycleDays" };

function sample(plan: HifzPlan, fullCoverage: boolean): Pace {
  const { unit, method, newPerDay, cycleDays, recentDays, recentEvery, dailyBudgetMin } = plan;
  return { unit, method, newPerDay, cycleDays, recentDays, recentEvery, dailyBudgetMin, fullCoverage };
}
function samePlan(a: Pace, b: Pace): boolean {
  return a.unit === b.unit && a.method === b.method && PACE_FIELDS.every((field) => a[field] === b[field]);
}
/** The live plan with the baseline's pace: anchor and unrelated choices stay as they are now. */
function withPace(live: HifzPlan, pace: Pace): HifzPlan {
  const next = { ...live };
  for (const field of PACE_FIELDS) {
    const value = pace[field];
    if (value !== undefined) next[field] = value;
  }
  return next;
}

/** Compare the user's own prior setting. Ordinary fluctuations in the due queue do not imply a pace change. */
export async function observePace(db: AppDatabase, plan: HifzPlan, fullCoverage: boolean): Promise<PaceReview | null> {
  const after = sample(plan, fullCoverage);
  let review: PaceReview | null = null;
  await db.withTransactionAsync(async (tx) => {
    const live = await readHifzPlan(tx);
    if (!live || !samePlan(sample(live, fullCoverage), after)) return;
    const before = await readLocalSetting(tx, PACE_KEY, paceSchema);
    if (before && samePlan(before, after) && before.fullCoverage === fullCoverage) return;
    if (before && before.unit === after.unit && before.method === after.method) {
      if (after.method !== "review_only" && before.newPerDay > 0 && after.newPerDay > before.newPerDay * 1.5) {
        review = { before, after, field: "newPerDay" };
      } else if (
        before.cycleDays > after.cycleDays * 1.5 &&
        (after.method !== "review_only" || (fullCoverage && before.fullCoverage))
      ) {
        // 6.11: for the same memorized portion, a cycle shorter by more than a third raises the daily
        // revision by more than half. A review-only plan counts it only with the same full coverage.
        review = { before, after, field: "cycleDays" };
      }
    }
    if (!review) await writeLocalSetting(tx, PACE_KEY, after);
  });
  return review;
}

export async function confirmPace(db: AppDatabase, review: PaceReview, smaller: boolean): Promise<boolean> {
  let saved = false;
  await db.withTransactionAsync(async (tx) => {
    const live = await readHifzPlan(tx);
    if (!live || !samePlan(sample(live, review.after.fullCoverage), review.after)) return;
    if (smaller && (await readSettingsLock(tx))) return;
    // Read the current plan inside this transaction so an updated anchor or unrelated choice survives.
    const next = smaller ? withPace(live, review.before) : live;
    if (smaller) await putHifzPlan(tx, next);
    await writeLocalSetting(tx, PACE_KEY, sample(next, review.after.fullCoverage));
    saved = true;
  });
  return saved;
}
