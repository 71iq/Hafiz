/**
 * Engagement 6.6, 6.8 and 6.9 (WP-19): Home's long-term card against the real schema. The weekly
 * note with its share card, the reason echo and its hide, and the Ramadan plan offer and Shawwal
 * step-down, in English and Arabic.
 */
import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LongTermCard } from "@/components/habit/LongTermCard";
import { putUserSetting } from "@/lib/database/user-settings";
import { logEngagement } from "@/lib/engagement/log";
import { readLongTermState, RAMADAN_PLAN_KEY, saveRamadanPlan } from "@/lib/engagement/long-term-load";
import { addDays, atLocalTime } from "@/lib/habit/dates";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { parseHabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const mockSettings = {
  isDark: false,
  isRTL: false,
  uiLanguage: "en",
  themeSurface: "#ffffff",
  effectiveTheme: "white",
  themeColors: { surfaceHigh: "#eeeeee", surfaceMid: "#f4f4f4" },
};
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => mockSettings };
});
let mockHijri: { year: number; month: number; day: number } | null = null;
jest.mock("@/lib/notifications/ramadan", () => {
  const actual = jest.requireActual<typeof import("@/lib/notifications/ramadan")>("@/lib/notifications/ramadan");
  return { ...actual, hijriDateOf: () => mockHijri };
});

// 2026-11-16 is a Monday, the English week start.
const MONDAY = "2026-11-16";
const run = (last: string, length: number): HabitDay[] =>
  Array.from({ length }, (_, index) => ({
    localDate: addDays(last, -(length - 1 - index)),
    status: "done",
    fullMet: false,
  }));

function overview(days: HabitDay[], today = MONDAY, settings: Partial<HabitOverview["settings"]> = {}): HabitOverview {
  const now = atLocalTime(today, 15 * 60);
  const snapshot = buildHabitSnapshot({
    days,
    today,
    now,
    makeUpCutoff: makeUpCutoffFor(addDays(today, -1)),
    pause: null,
    goal: null,
  });
  return {
    ...snapshot,
    settings: {
      ...parseHabitSettings(new Map()),
      minimum: DEFAULT_WIRD_MINIMUM,
      rules: DEFAULT_HABIT_RULES,
      ...settings,
    },
    days,
    minimumProgressToday: 1,
  };
}

describe("Home long-term card (WP-19)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockHijri = null;
    // The 90-day check was answered 10 days ago, so it is not on Home in these tests unless one clears it.
    await logEngagement(store.db, {
      kind: "motivation",
      data: { answer: "a1" },
      now: atLocalTime(addDays(MONDAY, -10), 600),
    });
  });
  afterEach(async () => {
    await store.close();
  });

  const show = (
    value: HabitOverview,
    props: Partial<React.ComponentProps<typeof LongTermCard>> = {},
    language: "en" | "ar" = "en",
  ) =>
    render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <LongTermCard
            db={store.db}
            overview={value}
            lifecycle="LS-4"
            dayState="DAY-DONE"
            practiceLocked={false}
            showZayt={false}
            language={language}
            s={strings[language]}
            onToast={() => {}}
            {...props}
          />
        </DirectionProvider>
      </SafeAreaProvider>,
    );

  it("shows last week on the week-start day with the reason, shares on a tap and closes for the week", async () => {
    await putUserSetting(store.db, "device_engagement_reason", "For my mother");
    const days = run(MONDAY, 71);
    const view = show(overview(days));
    await waitFor(() => expect(view.getByText("Last week was a full week.")).toBeTruthy());
    expect(view.getByText(/Your reason: .*For my mother/)).toBeTruthy();
    // The echo is remembered for today, so it waits 30 days.
    await waitFor(async () => expect((await readLongTermState(store.db)).reasonEcho.shownOn).toBe(MONDAY));

    fireEvent.press(view.getByTestId("weekly-share"));
    await waitFor(() => expect(view.getByTestId("share-card-preview")).toBeTruthy());
    // GR2-01: the week's share opens with the streak hidden; the user can add it.
    expect(view.queryByText("71-day streak with Hafiz")).toBeNull();
    fireEvent.press(view.getByLabelText("Hide the streak"));
    expect(view.getByText("71-day streak with Hafiz")).toBeTruthy();
    fireEvent.press(view.getByLabelText("Hide the streak"));
    expect(view.queryByText("71-day streak with Hafiz")).toBeNull();

    view.unmount();

    const again = show(overview(days));
    await waitFor(() => expect(again.getByText("Last week was a full week.")).toBeTruthy());
    fireEvent.press(again.getByLabelText(strings.en.habitDismiss));
    await waitFor(() => expect(again.queryByText("Last week was a full week.")).toBeNull());
    expect((await readLongTermState(store.db)).weeklyClosed).toBe(addDays(MONDAY, -7));
  });

  it("hides the reason for good, and offers no share to a child", async () => {
    await putUserSetting(store.db, "device_engagement_reason", "For my mother");
    const days = run(MONDAY, 70);
    const view = show(overview(days));
    await waitFor(() => expect(view.getByText(strings.en["home.reason.hide"])).toBeTruthy());
    fireEvent.press(view.getByText(strings.en["home.reason.hide"]));
    await waitFor(async () => expect((await readLongTermState(store.db)).reasonEcho.hidden).toBe(true));
    view.unmount();

    const child = show(overview(days, MONDAY, { profile: "child" }));
    await waitFor(() => expect(child.getByText("Last week was a full week.")).toBeTruthy());
    expect(child.queryByTestId("weekly-share")).toBeNull();
  });

  it("echoes the reason alone on a done day that is not the week start, in Arabic", async () => {
    await putUserSetting(store.db, "device_engagement_reason", "لأجل أمي");
    const tuesday = addDays(MONDAY, 1);
    const view = show(overview(run(tuesday, 70), tuesday), {}, "ar");
    await waitFor(() => expect(view.getByText(/سببك: .*لأجل أمي/)).toBeTruthy());
    view.unmount();
    const open = show(overview(run(tuesday, 70), tuesday), { dayState: "DAY-OPEN" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(open.queryByTestId("long-term-reason")).toBeNull();
  });

  it("offers the Ramadan plan on 1 Ramadan and saves the pages chosen, then asks on 2 Shawwal", async () => {
    mockHijri = { year: 1448, month: 9, day: 1 };
    const tuesday = addDays(MONDAY, 1);
    const view = show(overview(run(tuesday, 20), tuesday), { lifecycle: "LS-3", dayState: "DAY-OPEN" });
    await waitFor(() => expect(view.getByText(strings.en["home.season.ramadanOffer"])).toBeTruthy());
    // GR2-01: the offer says what its largest choice means.
    expect(view.getByText(strings.en["home.season.ramadanCapacity"])).toBeTruthy();
    fireEvent.press(view.getByText("5 pages"));
    await waitFor(async () =>
      expect((await readLongTermState(store.db)).ramadanPlan).toEqual({ year: 1448, pages: 5 }),
    );
    view.unmount();
    // Locked practice settings (a child's) hide the offer.
    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [RAMADAN_PLAN_KEY]);
    const locked = show(overview(run(tuesday, 20), tuesday), { practiceLocked: true, dayState: "DAY-OPEN" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(locked.queryByTestId("long-term-ramadanOffer")).toBeNull();
    locked.unmount();

    await saveRamadanPlan(store.db, { year: 1448, pages: 5 });
    mockHijri = { year: 1448, month: 10, day: 2 };
    const shawwal = show(overview(run(tuesday, 20), tuesday), { lifecycle: "LS-3", dayState: "DAY-OPEN" });
    await waitFor(() => expect(shawwal.getByText(strings.en["home.season.shawwal"])).toBeTruthy());
    fireEvent.press(shawwal.getByText(strings.en["home.season.shawwalKeep"]));
    await waitFor(async () =>
      expect((await readLongTermState(store.db)).ramadanPlan).toEqual({
        year: 1448,
        pages: 5,
        after: { choice: "keep", until: addDays(tuesday, 29) },
      }),
    );
  });

  it("echoes a full starter reason without cutting it to a name's 20 characters", async () => {
    await putUserSetting(store.db, "device_engagement_reason", strings.en["se.reason.s2"]);
    const tuesday = addDays(MONDAY, 1);
    const view = show(overview(run(tuesday, 70), tuesday));
    await waitFor(() => expect(view.getByText("Your reason: \u2068To recite it in my prayer\u2069")).toBeTruthy());
  });

  it("keeps the reason echo closed for the rest of the day after X, across a Home reload", async () => {
    await putUserSetting(store.db, "device_engagement_reason", "For my mother");
    const tuesday = addDays(MONDAY, 1);
    const view = show(overview(run(tuesday, 70), tuesday));
    await waitFor(() => expect(view.getByTestId("long-term-reason")).toBeTruthy());
    fireEvent.press(view.getByLabelText(strings.en.habitDismiss));
    await waitFor(() => expect(view.queryByTestId("long-term-reason")).toBeNull());
    await waitFor(async () => expect((await readLongTermState(store.db)).reasonEcho.closedOn).toBe(tuesday));
    // A focus refresh hands Home a new overview for the same day.
    view.rerender(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <DirectionProvider dir="ltr">
          <LongTermCard
            db={store.db}
            overview={overview(run(tuesday, 70), tuesday)}
            lifecycle="LS-4"
            dayState="DAY-DONE"
            practiceLocked={false}
            showZayt={false}
            language="en"
            s={strings.en}
            onToast={() => {}}
          />
        </DirectionProvider>
      </SafeAreaProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.queryByTestId("long-term-reason")).toBeNull();
  });

  it("leaves the reason to the 90-day check on a day the check is on Home", async () => {
    await store.db.runAsync("DELETE FROM engagement_log");
    await putUserSetting(store.db, "device_engagement_reason", "For my mother");
    const tuesday = addDays(MONDAY, 1);
    const view = show(overview(run(tuesday, 70), tuesday));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.queryByTestId("long-term-reason")).toBeNull();
    expect((await readLongTermState(store.db)).reasonEcho.shownOn).toBeNull();
  });

  it("does not offer the Ramadan plan to a user in a lapse, whose Home the welcome back owns", async () => {
    mockHijri = { year: 1448, month: 9, day: 1 };
    const tuesday = addDays(MONDAY, 1);
    const view = show(overview(run(addDays(tuesday, -40), 20), tuesday), { lifecycle: "LS-8", dayState: "DAY-OPEN" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.queryByTestId("long-term-ramadanOffer")).toBeNull();
  });
});
