import type { DatabaseExecutor } from "@/lib/database/types";
import { MEANINGS_DECK_ID, putDeckReviewSettings, readDeckReviewSettings, readDecksReviewSettings } from "@/lib/fsrs/queries";
import { SMART_DECK_IDS, type SmartDeckId } from "@/lib/fsrs/smart-decks";
import {
  DECK_DAILY_REVIEW_LIMIT_STEP,
  DECK_NEW_CARD_LIMIT_STEP,
  MIN_DECK_DAILY_REVIEW_LIMIT,
  MIN_DECK_NEW_CARD_LIMIT,
} from "@/lib/fsrs/types";
import type { HifzPlan } from "@/lib/hifz/plan";

export type StartingDeckLimit = Readonly<{ newCardsLimit: number; dailyReviewLimit: number }>;

type Tier = Readonly<{
  retentionNew: number;
  mutashabihatNew: number;
  similarTailsNew: number;
  dailyReviewLimit: number;
  /** New word-meaning cards a day (SPEC 3.6). Unlike the others, setup writes it on every save. */
  meaningsNew: number;
}>;

// Starting numbers by daily minutes. Qira'at and Reasons of revelation are left at the deck defaults:
// they are off unless the user is a full hafiz or turns them on (SPEC 3.7), and writing 0 here made a
// deck turned on later offer nothing.
const SHORT: Tier = { retentionNew: 5, mutashabihatNew: 0, similarTailsNew: 0, dailyReviewLimit: 10, meaningsNew: 5 };
const MEDIUM: Tier = { retentionNew: 10, mutashabihatNew: 5, similarTailsNew: 0, dailyReviewLimit: 20, meaningsNew: 5 };
const LONG: Tier = { retentionNew: 15, mutashabihatNew: 5, similarTailsNew: 5, dailyReviewLimit: 30, meaningsNew: 10 };

function tierOf(plan: Pick<HifzPlan, "dailyBudgetMin">): Tier {
  return plan.dailyBudgetMin <= 10 ? SHORT : plan.dailyBudgetMin <= 30 ? MEDIUM : LONG;
}

function onStep(value: number, step: number, min: number): number {
  return Math.max(min, Math.round(value / step) * step);
}

/** The meanings deck's new-card limit for a pace: 5, 5 or 10 for the short, medium and long tiers. */
export function meaningsRateFor(plan: Pick<HifzPlan, "dailyBudgetMin">): number {
  return onStep(tierOf(plan).meaningsNew, DECK_NEW_CARD_LIMIT_STEP, MIN_DECK_NEW_CARD_LIMIT);
}

/**
 * SPEC 3.6: every setup save sets the meanings rate from the pace, plan edits included, keeping the
 * deck's review limit. A rate the deck already has, stored or the unstored default of five, is not
 * written again, so the save adds no sync row for it.
 */
export async function writeMeaningsRate(db: DatabaseExecutor, plan: Pick<HifzPlan, "dailyBudgetMin">): Promise<void> {
  const rate = meaningsRateFor(plan);
  const settings = await readDeckReviewSettings(db, MEANINGS_DECK_ID);
  if (settings.newCardsLimit === rate) return;
  await putDeckReviewSettings(db, MEANINGS_DECK_ID, { ...settings, newCardsLimit: rate });
}

/**
 * The smart decks' daily limits for a first setup, from the minutes a day the chosen pace allows
 * (issue 14). With the defaults of 20 new and 20 cards in each of five decks, day one offered 70 to
 * 90 cards whatever the pace. Values stay on the settings steppers' steps and above their minimums.
 */
export function startingDeckLimits(
  plan: Pick<HifzPlan, "dailyBudgetMin">,
): Readonly<Partial<Record<SmartDeckId, StartingDeckLimit>>> {
  const tier = tierOf(plan);
  const daily = onStep(tier.dailyReviewLimit, DECK_DAILY_REVIEW_LIMIT_STEP, MIN_DECK_DAILY_REVIEW_LIMIT);
  const limit = (newCards: number): StartingDeckLimit => ({
    newCardsLimit: onStep(newCards, DECK_NEW_CARD_LIMIT_STEP, MIN_DECK_NEW_CARD_LIMIT),
    dailyReviewLimit: daily,
  });
  return {
    [SMART_DECK_IDS.retention]: limit(tier.retentionNew),
    [SMART_DECK_IDS.mutashabihat]: limit(tier.mutashabihatNew),
    [SMART_DECK_IDS.similarTails]: limit(tier.similarTailsNew),
  };
}

/**
 * Write the starting limits on a true first setup only: no earlier plan, no review ever logged, and
 * per deck no stored review settings, which the person or a sync wrote. Plan edits, existing users
 * and restored or synced settings keep their limits, and no card changes. Runs in the setup
 * transaction before the unit switch, so page review records the pace's ayah limit. The settings
 * sync through user_settings like any other deck setting.
 */
export async function writeStartingDeckLimits(
  db: DatabaseExecutor,
  { plan, hadPlan }: { plan: Pick<HifzPlan, "dailyBudgetMin">; hadPlan: boolean },
): Promise<void> {
  if (hadPlan) return;
  if (await db.getFirstAsync("SELECT 1 FROM study_log LIMIT 1")) return;
  const entries = Object.entries(startingDeckLimits(plan)).filter((entry): entry is [string, StartingDeckLimit] => !!entry[1]);
  if (entries.length === 0) return;
  const settingKeys = entries.map(([deckId]) => `review_settings_${deckId}`);
  const existingRows = await db.getAllAsync<{ key: string }>(
    `SELECT key FROM user_settings WHERE key IN (${settingKeys.map(() => "?").join(", ")})`,
    settingKeys,
  );
  const existing = new Set(existingRows.map((row) => row.key));
  const missingEntries = entries.filter(([deckId]) => !existing.has(`review_settings_${deckId}`));
  if (missingEntries.length === 0) return;
  const defaults = await readDecksReviewSettings(db, missingEntries.map(([deckId]) => deckId));
  for (const [deckId, limits] of missingEntries) {
    await putDeckReviewSettings(db, deckId, { ...defaults.get(deckId)!, ...limits });
  }
}
