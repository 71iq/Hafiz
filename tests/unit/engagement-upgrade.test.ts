import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { isSyncableUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { ZAYT_TALKS_KEY } from "@/lib/habit/settings";
import { loadHabitOverview } from "@/lib/habit/queries";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { answeredKey, dismissUpgrade, loadHomeSetupOffer } from "@/lib/engagement/upgrade";

jest.mock("@/lib/notifications/platform", () => ({ reminderPlatform: { supportsScheduling: false } }));

let store: OutboxDatabase;
beforeEach(async () => {
  store = await openOutboxDatabase();
});
afterEach(async () => {
  await store.close();
});
async function offer(day: number, web = false, language: "en" | "ar" = "en") {
  const now = new Date(2026, 10, day, 9);
  const overview = await loadHabitOverview(store.db, { now });
  return loadHomeSetupOffer(store.db, overview, language, web, now);
}

it("holds the selected upgrade for the date and remembers answers after reload", async () => {
  await writeUserSetting(store.db, "onboarding_completed", "true");
  expect(await offer(2)).toEqual({ step: "zayt" });
  expect(await offer(2)).toEqual({ step: "zayt" });
  await dismissUpgrade(store.db, "zayt");
  expect(await offer(2)).toBeNull();
  expect(await offer(3)).toEqual({ step: "rules" });
  await dismissUpgrade(store.db, "rules");
  expect(await offer(4)).toEqual({ step: "sleep" });
  await writeUserSetting(store.db, "habit_sleep_time", "23:30");
  expect(await offer(4)).toBeNull();
  expect(await offer(5)).toEqual({ step: "month" });
});

it("keeps the Zayt step's answer on this device with its setting, so a restored account asks again", async () => {
  await writeUserSetting(store.db, "onboarding_completed", "true");
  expect(await offer(2)).toEqual({ step: "zayt" });
  await writeUserSetting(store.db, ZAYT_TALKS_KEY, "false");
  await dismissUpgrade(store.db, "zayt");
  expect(isSyncableUserSetting(answeredKey("zayt"))).toBe(false);
  expect(isSyncableUserSetting(answeredKey("rules"))).toBe(true);
  expect(store.sql.prepare("SELECT row_id FROM sync_queue").all().map((row) => row.row_id)).not.toContain(answeredKey("zayt"));
  expect(await offer(3)).toEqual({ step: "rules" });

  // A reinstall restores only synced keys: neither the choice nor its answer comes back.
  store.sql.exec("DELETE FROM user_settings WHERE substr(key, 1, 7) = 'device_'");
  store.sql.exec("DELETE FROM engagement_log");
  expect(await offer(4)).toEqual({ step: "zayt" });
});

it("skips existing settings and respects mixed-client web and language limits", async () => {
  await writeUserSetting(store.db, "onboarding_completed", "true");
  for (const key of ["habit_hide_zayt", "habit_upgrade_answered_rules", "habit_month_goal"]) {
    await writeUserSetting(store.db, key, "true");
  }
  // D-27: the profile stays on this device, so web offers it without a compatible Android client.
  expect(await offer(2, true, "ar")).toEqual({ step: "profile" });
  await dismissUpgrade(store.db, "profile");
  expect(await offer(2, true, "ar")).toBeNull();
  // GR2-01: Home settles the calendar from the language at its first read; that is not an answer.
  await writeUserSetting(store.db, "habit_month_calendar", "gregorian");
  expect(await offer(3, true, "en")).toEqual({ step: "monthCalendar" });
  await dismissUpgrade(store.db, "monthCalendar");
  expect(await offer(3, true, "en")).toBeNull();
  await writeUserSetting(store.db, "habit_client_min", "1.0.22");
  expect(await offer(4, true, "ar")).toEqual({ step: "sleep" });
});

it("does not show upgrade prompts during Welcome or after new onboarding", async () => {
  expect(await offer(2)).toBeNull();
  await completeOnboarding(store.db, "child", null);
  expect(await offer(2)).toBeNull();
});


it("offers a backup only after Later has been used on this device and only until answered", async () => {
  await completeOnboarding(store.db, "self", null);
  await writeUserSetting(store.db, "device_engagement_used_later", "true");
  expect(await offer(2, true)).toBeNull();
  expect(await offer(2)).toEqual({ step: "backup" });
  await writeUserSetting(store.db, "notif_pref_backup", "off");
  expect(await offer(2)).toBeNull();
});
