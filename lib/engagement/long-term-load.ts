/**
 * Engagement spec v4, 6.6, 6.8 and 6.9: what Home's long-term card reads and writes on the device.
 *
 * Device-only records (`device_engagement_*`, never synced, cleared with the engagement data):
 * - the week of the last weekly note closed;
 * - the reason echo's hide flag and the date it last showed (the reason itself is
 *   device_engagement_reason, kept by the session-end reason card);
 * - which recap anniversaries were closed.
 * Synced: habit_ramadan_plan (6.8, a private plan the user's own devices share). Released clients
 * keep unknown habit_ keys as rows they never read, so it is safe for 1.0.17 to 1.0.21 (10.2).
 */
import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import type { ReasonEchoState, RamadanPlan, RecapFigures } from "@/lib/engagement/long-term";
import { recapFiguresOf } from "@/lib/engagement/long-term";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitRules } from "@/lib/habit/rules-date";
import type { HabitDay } from "@/lib/habit/types";
import { loadPageCards } from "@/lib/hifz/pages";
import type { HifzPlan } from "@/lib/hifz/plan";
import { pagesOfJuz } from "@/lib/hifz/units";

/** session-end-load.ts REASON_KEY, repeated so this module does not import session end (which imports Home). */
const REASON_KEY = "device_engagement_reason";
export const WEEKLY_NOTE_KEY = "device_engagement_weekly_note";
export const REASON_ECHO_KEY = "device_engagement_reason_echo";
export const RECAP_CLOSED_KEY = "device_engagement_recap";
export const RAMADAN_PLAN_KEY = "habit_ramadan_plan";

const reasonEchoSchema = z.object({
  hidden: z.boolean(),
  shownOn: z.string().nullable(),
  closedOn: z.string().nullable().optional(),
});
const recapClosedSchema = z.array(z.number().int().positive());
const ramadanPlanSchema = z.object({
  year: z.number().int(),
  pages: z.number().int().min(0).max(604),
  after: z
    .union([z.object({ choice: z.literal("keep"), until: z.string() }), z.object({ choice: z.literal("usual") })])
    .optional(),
});

async function readSetting(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  return row?.value ?? null;
}

function parse<T>(value: string | null, schema: z.ZodType<T>): T | null {
  if (!value) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readRamadanPlan(db: DatabaseExecutor): Promise<RamadanPlan | null> {
  return parse(await readSetting(db, RAMADAN_PLAN_KEY), ramadanPlanSchema);
}

/** 6.8: save the plan, a declined offer (pages 0) or the Shawwal answer. Synced. */
export async function saveRamadanPlan(db: DatabaseExecutor, plan: RamadanPlan): Promise<void> {
  await putUserSetting(db, RAMADAN_PLAN_KEY, JSON.stringify(plan));
}

export type LongTermDeviceState = Readonly<{
  reason: string | null;
  reasonEcho: ReasonEchoState;
  weeklyClosed: LocalDate | null;
  recapClosed: readonly number[];
  ramadanPlan: RamadanPlan | null;
}>;

export async function readLongTermState(db: DatabaseExecutor): Promise<LongTermDeviceState> {
  const [reason, echo, weekly, recap, ramadanPlan] = await Promise.all([
    readSetting(db, REASON_KEY),
    readSetting(db, REASON_ECHO_KEY),
    readSetting(db, WEEKLY_NOTE_KEY),
    readSetting(db, RECAP_CLOSED_KEY),
    readRamadanPlan(db),
  ]);
  return {
    reason: reason?.trim() ? reason.trim() : null,
    reasonEcho: parse(echo, reasonEchoSchema) ?? { hidden: false, shownOn: null },
    weeklyClosed: weekly,
    recapClosed: parse(recap, recapClosedSchema) ?? [],
    ramadanPlan,
  };
}

export async function closeWeeklyNote(db: DatabaseExecutor, week: LocalDate): Promise<void> {
  await putUserSetting(db, WEEKLY_NOTE_KEY, week);
}

/** Remember that the echo showed today, so it waits 30 days; that it was closed today; or hide it for good. */
export async function saveReasonEcho(db: DatabaseExecutor, state: ReasonEchoState): Promise<void> {
  await putUserSetting(db, REASON_ECHO_KEY, JSON.stringify(state));
}

export async function closeRecap(db: DatabaseExecutor, n: number, closed: readonly number[]): Promise<void> {
  await putUserSetting(db, RECAP_CLOSED_KEY, JSON.stringify([...new Set([...closed, n])].sort((a, b) => a - b)));
}

/** Review totals over a date range, from the sessions' own rows. */
export async function readSessionTotals(
  db: DatabaseExecutor,
  from: LocalDate,
  through: LocalDate,
): Promise<{ pages: number; lines: number }> {
  const row = await db.getFirstAsync<{ pages: number | null; lines: number | null }>(
    "SELECT SUM(pages_reviewed) AS pages, SUM(new_lines) AS lines FROM review_sessions WHERE deleted_at IS NULL AND local_date >= ? AND local_date <= ?",
    [from, through],
  );
  return { pages: row?.pages ?? 0, lines: row?.lines ?? 0 };
}

/**
 * Juz whose every page is memorized and whose last page was memorized in the app (its fluent date)
 * inside [from, through]. Declared pages carry no such date, so a juz declared at setup is not
 * counted as completed in a year.
 */
export async function readJuzCompleted(
  db: DatabaseExecutor,
  plan: HifzPlan | null,
  from: LocalDate,
  through: LocalDate,
  today: LocalDate,
): Promise<number> {
  if (!plan) return 0;
  const cards = await loadPageCards(db, { today, plan });
  const fluent = new Map(cards.map((card) => [card.page, card.history.firstFluentDate]));
  let count = 0;
  for (let juz = 1; juz <= 30; juz += 1) {
    const pages = pagesOfJuz(juz);
    if (!pages.every((page) => fluent.has(page))) continue;
    const dates = pages.map((page) => fluent.get(page) ?? null);
    const last = dates.reduce<LocalDate | null>(
      (latest, date) => (date && (!latest || date > latest) ? date : latest),
      null,
    );
    if (last && last >= from && last <= through) count += 1;
  }
  return count;
}

/** 6.6: the recap's five figures for the anniversary. */
export async function loadRecap(
  db: DatabaseExecutor,
  input: Readonly<{
    days: readonly HabitDay[];
    anniversary: LocalDate;
    today: LocalDate;
    rules: HabitRules;
    plan: HifzPlan | null;
    monthOf: (date: LocalDate) => Readonly<{ id: string; value: number | string }>;
  }>,
): Promise<RecapFigures> {
  const through = addDays(input.anniversary, -1);
  const shape = recapFiguresOf({ ...input, pagesReviewed: 0, juzCompleted: 0 });
  const [totals, juz] = await Promise.all([
    readSessionTotals(db, shape.from, through),
    readJuzCompleted(db, input.plan, shape.from, through, input.today),
  ]);
  return { ...shape, pagesReviewed: totals.pages, juzCompleted: juz };
}
