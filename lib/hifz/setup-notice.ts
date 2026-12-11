import type { HifzPlan } from "@/lib/hifz/plan";
import { formatPages } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";

/** What a saved setup changed, for the screen that shows the saved notice. */
export type SetupSaved = Readonly<{
  plan: HifzPlan;
  declaredPages: number;
  /** Pages made from reviewed ayah cards by a switch to page review (7.6). */
  migratedPages: number;
  /** No plan was saved before: the wird starts today. */
  firstPlan: boolean;
  /** The recitation unit changed between page and ayah review. */
  unitSwitched: boolean;
  /** The recitation unit changed at all, page and half page included; it applies at once. */
  unitChanged: boolean;
  repetitionsChanged: boolean;
}>;

/** What the saved notice says after editing a plan: only what this save changes, and when (7.6). */
export function setupSavedNotice(saved: SetupSaved, s: UIStrings, language: "en" | "ar"): string {
  if (saved.firstPlan) return s.hifzPlanSavedFirst;
  if (saved.unitSwitched && saved.plan.unit === "ayah") return s.hifzPlanSavedToAyat;
  if (saved.unitSwitched && saved.migratedPages > 0) {
    return interpolate(s.hifzPlanSavedToPages, { pages: formatPages(saved.migratedPages, language) });
  }
  // A unit change applies to the next review at once, not from tomorrow.
  if (saved.unitChanged) return saved.plan.unit === "half" ? s.hifzPlanSavedUnitHalf : s.hifzPlanSavedUnitPage;
  return saved.repetitionsChanged && saved.plan.method !== "review_only" ? s.hifzPlanSaved : s.hifzPlanSavedReview;
}
