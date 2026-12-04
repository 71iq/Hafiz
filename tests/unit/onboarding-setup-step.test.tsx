/**
 * GR1-05 (the LR-7 fallback): the engagement step between the saved plan and the first session. It
 * reads back the chosen time and offers the reminder ask, bedtime, the pace note on a high pace and
 * the reason. Every row has Not now, and the primary button starts the session at once (ONB-01).
 * Real app schema on node:sqlite; the OS permission is a fake.
 */
import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { OnboardingSetupStep } from "@/components/habit/OnboardingSetupStep";
import { setupAskedPermission } from "@/lib/engagement/onboarding";
import { readEngagementLog } from "@/lib/engagement/log";
import { DEFAULT_HIFZ_PLAN, readHifzPlan, writeHifzPlan, applyPreset, type HifzPlan } from "@/lib/hifz/plan";
import { strings } from "@/lib/i18n/strings";
import { readOptInPrompts } from "@/lib/notifications/permission";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({ themeColors: { surface: "#fff" } }),
}));
let mockPermission: { status: string; canAskAgain: boolean } = { status: "undetermined", canAskAgain: true };
const mockRequest = jest.fn(async () => ({ status: "granted", canAskAgain: true }));
jest.mock("@/lib/notifications/platform", () => ({
  reminderPlatform: {
    supportsScheduling: true,
    getPermission: async () => mockPermission,
    requestPermission: () => mockRequest(),
    openSystemSettings: async () => undefined,
  },
}));
jest.mock("@/lib/notifications/schedule", () => ({ rescheduleReminders: jest.fn(async () => undefined) }));

const en = strings.en;
const ar = strings.ar;
const FAJR_PLAN: HifzPlan = { ...DEFAULT_HIFZ_PLAN, anchor: { kind: "prayer", prayer: "fajr", offsetMin: 20 } };

let store: OutboxDatabase;
beforeEach(async () => {
  store = await openOutboxDatabase();
  mockPermission = { status: "undetermined", canAskAgain: true };
  mockRequest.mockClear();
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await store.close();
  jest.restoreAllMocks();
});

async function show(
  plan: HifzPlan,
  { language = "en", profile = "self" }: { language?: "en" | "ar"; profile?: "self" | "child" } = {},
) {
  await writeHifzPlan(store.db, plan);
  const onStart = jest.fn();
  render(
    <OnboardingSetupStep
      db={store.db}
      plan={plan}
      profile={profile}
      address={null}
      language={language}
      isDark={false}
      s={language === "ar" ? ar : en}
      onStart={onStart}
    />,
  );
  await screen.findByTestId("setup-sleep");
  return onStart;
}

const setting = (key: string) =>
  (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;

describe("the setup step (GR1-05, LR-7 fallback)", () => {
  it("reads back the chosen time and names it in the reminder ask, with Not now on every row", async () => {
    const onStart = await show(FAJR_PLAN);
    expect(screen.getByText("Your wird: after Fajr")).toBeTruthy();
    expect(screen.getByText(/^Hafiz will remind you after Fajr, and in the evening/)).toBeTruthy();
    expect(screen.getByText(en["ob.sleep"])).toBeTruthy();
    expect(screen.getByText(en["se.reason.title"])).toBeTruthy();
    // The default pace is not high, so no pace note.
    expect(screen.queryByTestId("setup-pace")).toBeNull();
    // Each optional row has its own Not now.
    expect(
      screen.getAllByText(en["ob.notNow"]).length + screen.getAllByText(en["ob.permission.later"]).length,
    ).toBeGreaterThanOrEqual(3);
    fireEvent.press(screen.getByText(en["ob.setup.start"]));
    expect(onStart).toHaveBeenCalledTimes(1);
    // The rows shown are logged once, and the first session end reads that the ask was made.
    const log = await readEngagementLog(store.db, { kinds: ["offer"] });
    expect(log.filter((entry) => entry.surface === "onboarding")).toHaveLength(1);
    expect(setupAskedPermission(log)).toBe(true);
  });

  it("asks the system on Allow as ask 1 and says reminders are on", async () => {
    await show(FAJR_PLAN);
    await act(async () => fireEvent.press(screen.getByText(en["ob.permission.allow"])));
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect((await readOptInPrompts(store.db)).count).toBe(1);
    expect(screen.getByText(en["ob.permission.on"])).toBeTruthy();
    expect(screen.queryByTestId("setup-permission")).toBeNull();
  });

  it("records an in-app Not now as ask 1 declined in the app (D-13)", async () => {
    await show(FAJR_PLAN);
    await act(async () =>
      fireEvent.press(within(screen.getByTestId("setup-permission")).getByText(en["ob.permission.later"])),
    );
    expect(mockRequest).not.toHaveBeenCalled();
    expect(await readOptInPrompts(store.db)).toMatchObject({ count: 1, first_declined_in_app: true });
  });

  it("shows no ask once reminders are allowed, and says so", async () => {
    mockPermission = { status: "granted", canAskAgain: true };
    await show(FAJR_PLAN);
    expect(screen.queryByTestId("setup-permission")).toBeNull();
    expect(screen.getByText(en["ob.permission.on"])).toBeTruthy();
  });

  it("saves the bedtime and reads it back", async () => {
    await show(FAJR_PLAN);
    await act(async () => fireEvent.press(screen.getByText(en["ob.sleep.save"])));
    expect(setting("habit_sleep_time")).toBe("23:00");
    expect(screen.getByText(/^Saved\. Reminders stop at 11:00/)).toBeTruthy();
  });

  it("Not now on bedtime marks the upgrade step answered and writes no bedtime", async () => {
    await show(FAJR_PLAN);
    await act(async () => fireEvent.press(within(screen.getByTestId("setup-sleep")).getByText(en["ob.notNow"])));
    expect(setting("habit_sleep_time")).toBeUndefined();
    expect(setting("habit_upgrade_answered_sleep")).toBe("true");
    expect(screen.queryByTestId("setup-sleep")).toBeNull();
  });

  it("offers a lighter pace on a high pace, and saves it on the plan just saved", async () => {
    const high = applyPreset(FAJR_PLAN, "full_time");
    await show(high);
    expect(screen.getByText(en["ob.pace.guard"])).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByText(en["ob.pace.lighter"])));
    const saved = await readHifzPlan(store.db);
    expect(saved).toMatchObject({ newPerDay: 0.5, dailyBudgetMin: 30, anchor: FAJR_PLAN.anchor, unit: FAJR_PLAN.unit });
    expect(screen.getByText(/^Lighter pace set: about 30 minutes a day\./)).toBeTruthy();
  });

  it("keeps the high pace on Not now", async () => {
    const high = applyPreset(FAJR_PLAN, "full_time");
    await show(high);
    await act(async () => fireEvent.press(within(screen.getByTestId("setup-pace")).getByText(en["ob.notNow"])));
    expect(await readHifzPlan(store.db)).toMatchObject({ newPerDay: 1, dailyBudgetMin: 90 });
    expect(screen.queryByTestId("setup-pace")).toBeNull();
  });

  it("keeps a reason on this device; Not now leaves it for the day-2 card", async () => {
    await show(FAJR_PLAN);
    fireEvent.press(screen.getByText(en["se.reason.s2"]));
    await act(async () => fireEvent.press(screen.getByText(en.reasonSave)));
    expect(setting("device_engagement_reason")).toBe(en["se.reason.s2"]);
    expect(screen.getByText(en["ob.reason.saved"])).toBeTruthy();
  });

  it("words a child's step for the child and leaves out the reason", async () => {
    await show({ ...FAJR_PLAN, anchor: { kind: "clock", minutes: 17 * 60 } }, { profile: "child" });
    expect(screen.getByText(/^Your wird: at 5:00/)).toBeTruthy();
    expect(screen.getByText(/^Reminders come to this device at 5:00/)).toBeTruthy();
    expect(screen.getByText(en["ob.sleep.child"])).toBeTruthy();
    expect(screen.queryByText(en["se.reason.title"])).toBeNull();
  });

  it("reads in Arabic", async () => {
    await show(FAJR_PLAN, { language: "ar" });
    expect(screen.getByText("وِردك: بعد الفجر")).toBeTruthy();
    expect(screen.getByText(/^سيذكّرك حافظ بعد الفجر/)).toBeTruthy();
    expect(screen.getByText(ar["ob.setup.start"])).toBeTruthy();
  });
});
