import { z } from "zod";
import type { AppDatabase } from "@/lib/database/types";
import { putHifzPlan, readHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { readLocalSetting, writeLocalSetting } from "@/lib/notifications/settings";
import { readSettingsLock } from "@/lib/engagement/settings-lock";

const PACE_KEY = "device_engagement_observed_pace";
const paceSchema = z.object({
  unit: z.enum(["page", "half", "ayah"]),
  method: z.enum(["standard", "ottoman", "review_only"]),
  fullCoverage: z.boolean().default(false),
  newPerDay: z.number().min(0).max(2),
  cycleDays: z.number().int().min(1).max(60),
});
type Pace = z.infer<typeof paceSchema>;
export type PaceReview = { before: Pace; after: Pace; field: "newPerDay" | "cycleDays" };

function sample(plan: HifzPlan, fullCoverage: boolean): Pace {
  const { unit, method, newPerDay, cycleDays } = plan;
  return { unit, method, newPerDay, cycleDays, fullCoverage };
}
function samePlan(a: Pace, b: Pace): boolean {
  return a.unit === b.unit && a.method === b.method && a.newPerDay === b.newPerDay && a.cycleDays === b.cycleDays;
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
        fullCoverage &&
        before.fullCoverage &&
        after.method === "review_only" &&
        before.cycleDays > after.cycleDays * 1.5
      ) {
        // For the same full coverage, a shorter revision cycle raises the target daily portion.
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
    const next = smaller ? { ...live, [review.field]: review.before[review.field] } : live;
    // Read the current plan inside this transaction so an updated anchor or unrelated choice survives.
    if (smaller) await putHifzPlan(tx, next);
    await writeLocalSetting(tx, PACE_KEY, sample(next, review.after.fullCoverage));
    saved = true;
  });
  return saved;
}
