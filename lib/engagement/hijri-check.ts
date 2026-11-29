/**
 * Engagement spec v4, 6.8 and D-32: the Hijri check card. A Moonsighting Committee user sees "Has
 * {{month}} begun where you are?" after Maghrib on the adjusted 29 Sha'ban and 29 Ramadan, with
 * Yes, Not yet and Not sure. Yes or Not yet sets habit_hijri_offset so the next day, or the day
 * after, is day 1 of that month; Not sure changes nothing. Each month is asked once per device: the
 * answered months live in a device_engagement_* record, which never syncs.
 */
import { z } from "zod";
import { putUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import type { LocalDate } from "@/lib/habit/dates";
import { HABIT_SETTING_KEYS, readHabitSettings } from "@/lib/habit/settings";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { hijriCheckMonthOn, hijriOffsetForAnswer, type HijriCheckMonth } from "@/lib/notifications/ramadan";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { computePrayerTimes, type PrayerLocation } from "@/lib/prayer/times";

export const HIJRI_CHECK_KEY = "device_engagement_hijri_check";
/** The one calculation method whose users are asked (D-32). */
const ASKED_METHOD = "MoonsightingCommittee";

const answeredSchema = z.array(z.string()).max(48);

export type HijriCheckAnswer = "yes" | "no" | "unsure";

export type HijriCheck = Readonly<{ date: LocalDate; offset: number; month: HijriCheckMonth }>;

function monthId(month: HijriCheckMonth): string {
  return `${month.year}-${month.month}`;
}

/** Pure: the check due at `now`, or null. */
export function hijriCheckDue(
  input: Readonly<{
    now: Date;
    clock: Pick<DayClock, "dateOf">;
    offset: number;
    location: PrayerLocation | null;
    answered: readonly string[];
  }>,
): HijriCheck | null {
  const { location } = input;
  if (!location || location.method !== ASKED_METHOD) return null;
  const date = input.clock.dateOf(input.now);
  const month = hijriCheckMonthOn(date, input.offset);
  if (!month || input.answered.includes(monthId(month))) return null;
  const maghrib = computePrayerTimes(location, date)?.maghrib ?? null;
  if (!maghrib || input.now.getTime() < maghrib.getTime()) return null;
  return { date, offset: input.offset, month };
}

async function readAnswered(db: DatabaseExecutor): Promise<string[]> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [HIJRI_CHECK_KEY],
  );
  if (!row?.value) return [];
  try {
    const parsed = answeredSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export async function loadHijriCheck(
  db: AppDatabase,
  { now = new Date(), clock = deviceClock }: { now?: Date; clock?: Pick<DayClock, "dateOf"> } = {},
): Promise<HijriCheck | null> {
  const [settings, location, answered] = await Promise.all([
    readHabitSettings(db),
    readPrayerLocation(db),
    readAnswered(db),
  ]);
  return hijriCheckDue({ now, clock, offset: settings.hijriOffset, location, answered });
}

/**
 * Records the answer for the month, and for Yes or Not yet writes the offset that puts day 1 where
 * the answer says. Returns the offset now in force.
 */
export async function answerHijriCheck(db: AppDatabase, check: HijriCheck, answer: HijriCheckAnswer): Promise<number> {
  const answered = await readAnswered(db);
  const id = monthId(check.month);
  if (!answered.includes(id)) await putUserSetting(db, HIJRI_CHECK_KEY, JSON.stringify([...answered, id].slice(-24)));
  if (answer === "unsure") return check.offset;
  const next = hijriOffsetForAnswer(check.date, check.offset, answer, check.month);
  if (next === null || next === check.offset) return check.offset;
  await writeUserSetting(db, HABIT_SETTING_KEYS.hijriOffset, String(next));
  return next;
}
