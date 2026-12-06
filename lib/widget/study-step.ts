/**
 * GR3 review: the resolver's step for the widget, kept on the device so a publish never waits for the
 * resolver (loadStudyState can take seconds on web and minutes on a slow phone, past a background
 * job's time limit). A publish words the last step read today with its own reads (today's tally and
 * wird), then a fresh read runs after it and republishes only when the step changed.
 *
 * The stored step is read on each publish rather than held in memory, so an account restore, which
 * clears it with the other account-derived device keys (lib/database/sync.ts), cannot leave the
 * replaced account's step behind.
 */
import { z } from "zod";
import type { AppDatabase } from "@/lib/database/types";
import { readStudyStep } from "@/lib/engagement/today-step";
import { isLocalDate, type LocalDate } from "@/lib/habit/dates";
import { deviceClock } from "@/lib/notifications/clock";
import { readLocalSetting, writeLocalSetting } from "@/lib/notifications/settings";
import { DAILY_SESSION_HREF, type StudyStep } from "@/lib/study/resolve";

export const WIDGET_STUDY_STEP_KEY = "device_widget_study_step";

const storedSchema = z.object({
  date: z.string().refine(isLocalDate),
  kind: z.enum(["welcome_back", "review", "memorize", "cards", "done", "no_plan"]),
});
type Stored = z.infer<typeof storedSchema>;

function toStored(date: LocalDate, step: StudyStep): Stored | null {
  if (step.kind !== "home") return { date, kind: step.kind };
  return step.reason === "failed" ? null : { date, kind: step.reason };
}

function fromStored(stored: Stored): StudyStep {
  // describeStep reads only the kind; a widget tap resolves its own route when it opens.
  if (stored.kind === "done" || stored.kind === "no_plan") return { kind: "home", reason: stored.kind };
  return { kind: stored.kind, href: DAILY_SESSION_HREF };
}

async function readStored(db: AppDatabase): Promise<Stored | null> {
  return readLocalSetting(db, WIDGET_STUDY_STEP_KEY, storedSchema).catch(() => null);
}

/** The step last read today, or null before the first read of the day. */
export async function knownStudyStep(db: AppDatabase, today: LocalDate): Promise<StudyStep | null> {
  const stored = await readStored(db);
  return stored && stored.date === today ? fromStored(stored) : null;
}

let reading = false;
let again = false;

/**
 * Reads the step after a publish and stores it; `republish` runs when it differs from the stored
 * one. A publish while a read runs asks for one more read after it, since that read may have started
 * before the change that caused the publish.
 */
export function refreshStudyStep(db: AppDatabase, republish: () => void): void {
  if (reading) {
    again = true;
    return;
  }
  reading = true;
  again = false;
  void (async () => {
    try {
      const now = new Date();
      const step = await readStudyStep(db, now);
      const next = step ? toStored(deviceClock.dateOf(now), step) : null;
      if (!next) return;
      const before = await readStored(db);
      if (before?.date === next.date && before.kind === next.kind) return;
      await writeLocalSetting(db, WIDGET_STUDY_STEP_KEY, next);
      republish();
    } catch (error) {
      console.warn("[Widget] Could not keep today's step:", error);
    } finally {
      reading = false;
      if (again) refreshStudyStep(db, republish);
    }
  })();
}
