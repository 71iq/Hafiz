import { localDateOf } from "@/lib/habit/dates";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { writeAddressForm, type AddressForm } from "@/lib/engagement/address";
import { ENGAGEMENT_ONBOARDING_KEY, PROFILE_KEY, type HabitProfile } from "@/lib/habit/settings";

export { ENGAGEMENT_ONBOARDING_KEY } from "@/lib/habit/settings";

/** GR1-05: the setup step's offer row in engagement_log (lib/engagement/setup-step.ts). */
export const SETUP_SURFACE = "onboarding";
export const SETUP_OFFER_KEY = "setup";

/** The setup step showed the reminder ask in these log rows, so the first session end does not repeat it. */
export function setupAskedPermission(
  entries: readonly Readonly<{ surface: string | null; key: string | null; data: Readonly<Record<string, unknown>> }>[],
): boolean {
  return entries.some(
    (entry) => entry.surface === SETUP_SURFACE && entry.key === SETUP_OFFER_KEY && entry.data.permission === true,
  );
}

export async function completeOnboarding(
  db: AppDatabase,
  profile: HabitProfile | null,
  address: AddressForm | null,
): Promise<void> {
  await db.withTransactionAsync(async (tx) => {
    if (profile !== null) await putUserSetting(tx, PROFILE_KEY, profile);
    if (address !== null) await writeAddressForm(tx, address);
    await putUserSetting(tx, ENGAGEMENT_ONBOARDING_KEY, "true");
    await putUserSetting(tx, "onboarding_completed", "true");
  });
}

/**
 * How long the app must stay in the background before the first visit counts as ended. Android
 * reports "background" whenever the activity pauses, which a system dialog (location or
 * notification permission) or a sign-in browser tab also does mid-setup.
 */
export const FIRST_VISIT_PAUSE_MS = 30_000;

/**
 * Turns AppState changes into the first visit's end: the moment the app left, once it has stayed
 * away for FIRST_VISIT_PAUSE_MS. A return within that time cancels it. While the process lives the
 * timer reports it; where timers stop in the background (iOS), the return does. If the OS kills the
 * app instead, recordFirstVisit closes the visit on the next cold start.
 */
export function firstVisitEndTracker(
  onEnd: (at: Date) => void,
  now: () => Date = () => new Date(),
  pauseMs: number = FIRST_VISIT_PAUSE_MS,
): { onChange: (state: string) => void; stop: () => void } {
  let leftAt: Date | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const end = () => {
    stop();
    const at = leftAt;
    leftAt = null;
    if (at) onEnd(at);
  };
  return {
    onChange(state) {
      if (state === "background") {
        if (leftAt) return;
        leftAt = now();
        timer = setTimeout(end, pauseMs);
      } else if (state === "active" && leftAt) {
        if (now().getTime() - leftAt.getTime() >= pauseMs) end();
        else {
          stop();
          leftAt = null;
        }
      }
    },
    stop,
  };
}

/** End the first visit when it backgrounds, or on the next cold start if the OS killed it first. */
export async function recordFirstVisitEnd(db: DatabaseExecutor, at: Date): Promise<void> {
  await db.runAsync(
    `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, key, data)
     SELECT 'onboarding:first_run_end', 'onboarding', ?, ?, 'first_run_end', '{}'
     WHERE EXISTS (SELECT 1 FROM engagement_log WHERE id = 'onboarding:first_launch' AND at <= ?)`,
    [localDateOf(at), at.toISOString(), at.toISOString()],
  );
}

/** M-13 and M-14 are local to a new install. A second mount in this launch must keep the original start. */
export async function recordFirstVisit(db: AppDatabase, launchedAt: Date): Promise<void> {
  const stamp = launchedAt.toISOString();
  await db.withTransactionAsync(async (tx) => {
    const first = await tx.getFirstAsync<{ at: string }>(
      "SELECT at FROM engagement_log WHERE id = 'onboarding:first_launch'",
    );
    if (first) {
      if (first.at < stamp) await recordFirstVisitEnd(tx, launchedAt);
      return;
    }
    // A restored account, a pre-onboarding install with sessions, or a first visit whose log aged
    // out of the 180-day window must never get a new onboarding measurement.
    const result = await tx.runAsync(
      `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, key, data)
       SELECT 'onboarding:first_launch', 'onboarding', ?, ?, 'first_launch', '{}'
       WHERE NOT EXISTS (SELECT 1 FROM user_settings WHERE key = 'device_onboarding_visit_seen'
                         OR (key = 'onboarding_completed' AND value = 'true' AND deleted_at IS NULL))
         AND NOT EXISTS (SELECT 1 FROM review_sessions LIMIT 1)`,
      [localDateOf(launchedAt), stamp],
    );
    if (result.changes) await putUserSetting(tx, "device_onboarding_visit_seen", "true");
  });
}
