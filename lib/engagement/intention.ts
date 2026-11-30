import type { DatabaseExecutor } from "@/lib/database/types";
import { readEngagementLog } from "@/lib/engagement/log";
import { addDays, isLocalDate, type LocalDate } from "@/lib/habit/dates";

export const INTENTION_EVENTS = [
  ["fajr", "intentEventFajr"],
  ["breakfast", "intentEventBreakfast"],
  ["work", "intentEventWork"],
  ["dinner", "intentEventDinner"],
  ["isha", "intentEventIsha"],
  ["bed", "intentEventBed"],
] as const;
export type IntentionEvent = (typeof INTENTION_EVENTS)[number][0] | "anchor";

/** Only the latest answered intention for the target date counts, including a later "Not sure yet". */
export async function readPlannedCues(db: DatabaseExecutor, today: LocalDate): Promise<Map<LocalDate, IntentionEvent>> {
  const entries = await readEngagementLog(db, { kinds: ["intent"], since: addDays(today, -1) });
  const cues = new Map<LocalDate, IntentionEvent>();
  for (const entry of entries) {
    const date = entry.data.for;
    if (typeof date !== "string" || !isLocalDate(date) || date < today) continue;
    const cue = INTENTION_EVENTS.find(([id]) => entry.key === `event:${id}`);
    if (entry.key === "anchor") cues.set(date, "anchor");
    else if (cue) cues.set(date, cue[0]);
    else cues.delete(date);
  }
  return cues;
}
