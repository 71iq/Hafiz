import type { DatabaseExecutor } from "@/lib/database/types";
import { z } from "zod";
import { putUserSetting, removeUserSetting } from "@/lib/database/user-settings";
import { addDays, type LocalDate } from "@/lib/habit/dates";

/**
 * Device-only widget settings. The device_ prefix is outside every syncable prefix, and these keys
 * are not account-derived (lib/database/sync.ts), so they stay on this device and survive a restore.
 */
export const WIDGET_DEVICE_KEYS = {
  /** "true" when numbers are hidden; absent means shown. */
  hideNumbers: "device_widget_hide_numbers",
  /** "true" when Show today's deadline on the widget is off (engagement 4.8); absent means on. */
  hideDeadline: "device_widget_hide_deadline",
  /** JSON WidgetOfferRecord: the session-end offer's ladder (4.9). Before v4, { "shown_at": ISO string }. */
  offer: "device_widget_offer",
} as const;

async function readValue(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  return row?.value ?? null;
}

/** "Show numbers on the widget", on unless turned off. A failed read shows them. */
export async function readWidgetShowNumbers(db: DatabaseExecutor): Promise<boolean> {
  try {
    return (await readValue(db, WIDGET_DEVICE_KEYS.hideNumbers)) !== "true";
  } catch (error) {
    console.warn("[Widget] Could not read Show numbers:", error);
    return true;
  }
}

export async function writeWidgetShowNumbers(db: DatabaseExecutor, show: boolean): Promise<void> {
  if (show) await removeUserSetting(db, WIDGET_DEVICE_KEYS.hideNumbers);
  else await putUserSetting(db, WIDGET_DEVICE_KEYS.hideNumbers, "true");
}

/** "Show today's deadline on the widget", on unless turned off. A failed read keeps it on. */
export async function readWidgetShowDeadline(db: DatabaseExecutor): Promise<boolean> {
  try {
    return (await readValue(db, WIDGET_DEVICE_KEYS.hideDeadline)) !== "true";
  } catch (error) {
    console.warn("[Widget] Could not read Show today's deadline:", error);
    return true;
  }
}

export async function writeWidgetShowDeadline(db: DatabaseExecutor, show: boolean): Promise<void> {
  if (show) await removeUserSetting(db, WIDGET_DEVICE_KEYS.hideDeadline);
  else await putUserSetting(db, WIDGET_DEVICE_KEYS.hideDeadline, "true");
}

/** 4.9: the rungs of the session-end widget offer's ladder, each shown at most once. */
export type WidgetOfferRung = "day4" | "day11" | "declined";

/**
 * 4.9: where the ladder stands on this device. `ended` after No thanks, and for a record an earlier
 * version wrote ({ shown_at }), whose single offer was its last (WIDGET-08 before v4).
 */
export type WidgetOfferRecord = Readonly<{
  shown: readonly Readonly<{ date: LocalDate; rung: WidgetOfferRung }>[];
  ended: boolean;
}>;

const offerSchema = z.object({
  shown: z.array(z.object({ date: z.string(), rung: z.enum(["day4", "day11", "declined"]) })),
  ended: z.boolean(),
});

/** 4.9: at most 3 offers per device. */
const WIDGET_OFFER_MAX = 3;
/** 4.9: at least 7 days apart. */
const WIDGET_OFFER_GAP_DAYS = 7;

/** The ladder on this device. A failed read, or a record an earlier version wrote, keeps the offer away. */
export async function readWidgetOffer(db: DatabaseExecutor): Promise<WidgetOfferRecord> {
  try {
    const value = await readValue(db, WIDGET_DEVICE_KEYS.offer);
    if (value === null) return { shown: [], ended: false };
    const parsed = offerSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : { shown: [], ended: true };
  } catch (error) {
    console.warn("[Widget] Could not read the widget offer:", error);
    return { shown: [], ended: true };
  }
}

/** Records that `rung` showed today. */
export async function markWidgetOfferShown(
  db: DatabaseExecutor,
  rung: WidgetOfferRung,
  date: LocalDate,
): Promise<void> {
  const record = await readWidgetOffer(db);
  if (record.shown.some((entry) => entry.rung === rung)) return;
  await putUserSetting(
    db,
    WIDGET_DEVICE_KEYS.offer,
    JSON.stringify({ ...record, shown: [...record.shown, { date, rung }] }),
  );
}

/** 4.9: No thanks ends the ladder. */
export async function endWidgetOffers(db: DatabaseExecutor): Promise<void> {
  const record = await readWidgetOffer(db);
  await putUserSetting(db, WIDGET_DEVICE_KEYS.offer, JSON.stringify({ ...record, ended: true }));
}

/**
 * 4.9: the rung due today, or null. Lifetime day 4, then the first day from lifetime day 11, then
 * the first session after notifications were declined; at most 3, at least 7 days apart.
 */
export function widgetOfferRung(
  input: Readonly<{ record: WidgetOfferRecord; lifetime: number; today: LocalDate; notificationsDeclined: boolean }>,
): WidgetOfferRung | null {
  const { record, lifetime, today } = input;
  if (record.ended || record.shown.length >= WIDGET_OFFER_MAX) return null;
  const last = record.shown.reduce<LocalDate | null>(
    (latest, entry) => (latest === null || entry.date > latest ? entry.date : latest),
    null,
  );
  if (last !== null && addDays(last, WIDGET_OFFER_GAP_DAYS) > today) return null;
  const used = new Set(record.shown.map((entry) => entry.rung));
  if (!used.has("day4") && lifetime >= 4) return "day4";
  if (!used.has("day11") && lifetime >= 11) return "day11";
  if (!used.has("declined") && input.notificationsDeclined) return "declined";
  return null;
}
