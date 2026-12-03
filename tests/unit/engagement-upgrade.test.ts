import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { writeUserSetting } from "@/lib/database/user-settings";
import { loadHabitOverview } from "@/lib/habit/queries";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { dismissUpgrade, loadHomeSetupOffer } from "@/lib/engagement/upgrade";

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

it("skips existing settings and respects mixed-client web and language limits", async () => {
  await writeUserSetting(store.db, "onboarding_completed", "true");
  for (const key of ["habit_hide_zayt", "habit_upgrade_answered_rules", "habit_month_goal"]) {
    await writeUserSetting(store.db, key, "true");
  }
  // D-27: the profile stays on this device, so web offers it without a compatible Android client.
  expect(await offer(2, true, "ar")).toEqual({ step: "profile" });
  await dismissUpgrade(store.db, "profile");
  expect(await offer(2, true, "ar")).toBeNull();
  expect(await offer(3, true, "en")).toEqual({ step: "monthCalendar" });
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
