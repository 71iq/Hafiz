import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { HabitBreakSheet } from "@/components/habit/HabitBreakSheet";
import { WirdExtras } from "@/components/habit/WirdExtras";
import { formatShortDate, WirdStreakCard } from "@/components/habit/WirdStreakCard";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import { EXCUSE_DAYS_AHEAD, EXCUSE_DAYS_BACK, readHabitDayRow, type HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { parseHabitSettings, readHabitSettings } from "@/lib/habit/settings";
import { WirdSettingsSection } from "@/components/habit/WirdSettingsSection";
import { useAuthStore } from "@/lib/auth/store";
import { logEngagement, readEngagementLog } from "@/lib/engagement/log";
import { markExcusedDays, readExcusedDays } from "@/lib/habit/queries";
import { removeAccountExcuseReasons } from "@/lib/habit/excuse-account";

jest.mock("@/lib/habit/excuse-account", () => ({ removeAccountExcuseReasons: jest.fn(async () => {}) }));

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

const TODAY = "2026-11-13";
const afternoon = atLocalTime(TODAY, 15 * 60);

function run(last: string, length: number, status: DayStatus = "done"): HabitDay[] {
  return Array.from({ length }, (_, i) => ({ localDate: addDays(last, -(length - 1 - i)), status, fullMet: false }));
}

function overview(days: HabitDay[], extra: Partial<HabitOverview> = {}, now = afternoon): HabitOverview {
  const snapshot = buildHabitSnapshot({
    days,
    today: TODAY,
    now,
    makeUpCutoff: makeUpCutoffFor(addDays(TODAY, -1)),
    pause: null,
    goal: extra.settings?.goal ?? null,
  });
  return {
    ...snapshot,
    settings: { ...parseHabitSettings(new Map()), minimum: DEFAULT_WIRD_MINIMUM, rules: DEFAULT_HABIT_RULES },
    days,
    minimumProgressToday: 0.4,
    ...extra,
  };
}

function renderCard(value: HabitOverview, language: "en" | "ar" = "en", handlers: Partial<React.ComponentProps<typeof WirdStreakCard>> = {}) {
  return render(
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
      <WirdStreakCard
        overview={value}
        language={language}
        isDark={false}
        s={strings[language]}
        graceNoteDismissed={false}
        onDismissGraceNote={jest.fn()}
        onOpenBreak={jest.fn()}
        {...handlers}
      />
    </DirectionProvider>,
  );
}

describe("WirdStreakCard", () => {
  const s = strings.en;

  it("shows the alive streak on the at-risk day with progress toward the minimum (STR-03)", () => {
    const view = renderCard(overview(run(addDays(TODAY, -1), 12)));
    expect(view.getByText("Streak: 12 days")).toBeTruthy();
    expect(view.getByText(s.habitAtRisk)).toBeTruthy();
    expect(view.getByText("Minimum: 1 page or 5 minutes")).toBeTruthy();
  });

  it("names the make-up window with its cutoff time", () => {
    const morning = atLocalTime(TODAY, 9 * 60);
    const view = renderCard(overview(run(addDays(TODAY, -2), 5), {}, morning));
    expect(view.getByText(/Yesterday's wird can still be made up before/)).toBeTruthy();
    expect(view.getByText("Streak: 5 days")).toBeTruthy();
  });

  it("shows earn-back progress with three dots and frames a broken short streak as a fresh start", () => {
    const earnBack = renderCard(overview([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)]));
    // Yesterday, the window's first day, was missed, so only the full-wird path is left (8.2.9).
    expect(earnBack.getByText("Your streak of 9 days is on hold. The full wird today and tomorrow.")).toBeTruthy();
    expect(earnBack.getByText("1 of 3 days")).toBeTruthy();
    const fresh = renderCard(overview(run(addDays(TODAY, -3), 4)));
    expect(fresh.getByText(/Best streak: 4 days\. Today starts the next one\./)).toBeTruthy();
  });

  it("says a rest day keeps the streak only when one goes into it (WIRD-12)", () => {
    // TODAY is a Friday, the rest weekday.
    const rest = { weekdays: [5 as const], from: "2026-11-01", previous: null };
    const restOverview = (days: HabitDay[]) => {
      const snapshot = buildHabitSnapshot({
        days,
        today: TODAY,
        now: afternoon,
        makeUpCutoff: makeUpCutoffFor(addDays(TODAY, -1)),
        pause: null,
        goal: null,
        rest,
      });
      return overview(days, { ...snapshot });
    };
    const kept = renderCard(restOverview([...run(addDays(TODAY, -1), 6), { localDate: TODAY, status: "paused", fullMet: false }]));
    expect(kept.getByText(s.habitRestDayToday)).toBeTruthy();
    expect(kept.queryByText(/Minimum:/)).toBeNull();
    const after = renderCard(restOverview(run(addDays(TODAY, -3), 2)));
    expect(after.getByText(s.habitRestDayPlain)).toBeTruthy();
    const ar = renderCard(restOverview([...run(addDays(TODAY, -1), 6)]), "ar");
    expect(ar.getByText(strings.ar.habitRestDayToday)).toBeTruthy();
  });

  it("shows a grace note that can be dismissed, and opens the break sheet", () => {
    const onDismissGraceNote = jest.fn();
    const onOpenBreak = jest.fn();
    const days = [...run(addDays(TODAY, -2), 9), { localDate: addDays(TODAY, -1), status: "grace" as const, fullMet: false }];
    const view = renderCard(overview(days), "en", { onDismissGraceNote, onOpenBreak });
    expect(view.getByText("A grace day covered yesterday. Grace days left: 0.")).toBeTruthy();
    fireEvent.press(view.getByLabelText(s.habitDismiss));
    expect(onDismissGraceNote).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByText(s.habitTakeBreak));
    expect(onOpenBreak).toHaveBeenCalledTimes(1);
  });

  it("uses Arabic digits and counted nouns in Arabic", () => {
    expect(renderCard(overview(run(addDays(TODAY, -1), 12)), "ar").getByText("السلسلة: ١٢ يومًا")).toBeTruthy();
    const earnBack = renderCard(overview(run(addDays(TODAY, -3), 12)), "ar");
    expect(earnBack.getByText(/سلسلتك التي بلغت ١٢ يومًا معلّقة\./)).toBeTruthy();
    const fresh = renderCard(overview(run(addDays(TODAY, -3), 5)), "ar");
    expect(fresh.getByText(/٥ أيام/)).toBeTruthy();
  });
});

describe("HabitBreakSheet", () => {
  let store: OutboxDatabase;
  const s = strings.en;

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  function renderSheet(language: "en" | "ar" = "en") {
    return render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <HabitBreakSheet open onClose={jest.fn()} db={store.db} pause={null} language={language} isDark={false} s={strings[language]} />
        </DirectionProvider>
      </SafeAreaProvider>,
    );
  }

  it("marks excused days from today, lists them and withdraws one", async () => {
    const today = localDateOf(new Date());
    const view = renderSheet();
    fireEvent.press(view.getByText(s.habitExcuseTravel));
    fireEvent.changeText(view.getByLabelText(s.habitExcuseDays), "2");
    fireEvent.press(view.getByText(s.habitExcuseSave));
    await waitFor(() => expect(view.getByText(s.habitBreakSaved)).toBeTruthy());
    // D-29: habit_days holds 'other'; the sheet still lists the true reason from excuse_detail.
    expect(await readHabitDayRow(store.db, today)).toMatchObject({ status: "excused", reason: "other" });
    expect(await readHabitDayRow(store.db, addDays(today, 1))).toMatchObject({ status: "excused", reason: "other" });
    const removeButtons = await view.findAllByLabelText(/Remove the excuse for/);
    expect(removeButtons).toHaveLength(2);
    expect(view.getAllByText(new RegExp(`· ${s.habitExcuseTravel}$`))).toHaveLength(2);
    fireEvent.press(removeButtons[0]);
    await waitFor(async () => expect(await readHabitDayRow(store.db, today)).toMatchObject({ status: null }));
    expect(await store.db.getFirstAsync("SELECT reason FROM excuse_detail WHERE local_date = ?", [today])).toBeNull();
  });

  it("schedules one day beyond tomorrow and leaves today and tomorrow alone", async () => {
    const today = localDateOf(new Date());
    const target = addDays(today, 2);
    const view = renderSheet();
    fireEvent.press(view.getByRole("button", { name: formatShortDate(target, "en") }));
    fireEvent.press(view.getByText(s.habitExcuseSave));
    await waitFor(() => expect(view.getByText(s.habitBreakSaved)).toBeTruthy());
    expect(await readHabitDayRow(store.db, target)).toMatchObject({ status: "excused" });
    expect(await readHabitDayRow(store.db, today)).toBeNull();
    expect(await readHabitDayRow(store.db, addDays(today, 1))).toBeNull();
  });

  it("accepts the whole allowed window and rejects a length past its last day in Arabic", async () => {
    const today = localDateOf(new Date());
    const first = addDays(today, -EXCUSE_DAYS_BACK);
    const last = addDays(today, EXCUSE_DAYS_AHEAD);
    const view = renderSheet("ar");
    const ar = strings.ar;
    const save = view.getByRole("button", { name: ar.habitExcuseSave });
    fireEvent.press(view.getByRole("button", { name: formatShortDate(first, "ar") }));
    fireEvent.changeText(view.getByLabelText(ar.habitExcuseDays), "٣٤");
    fireEvent.press(save);
    await waitFor(() => expect(view.getByText(ar.habitBreakSaved)).toBeTruthy());
    expect(await readHabitDayRow(store.db, first)).toMatchObject({ status: "excused" });
    expect(await readHabitDayRow(store.db, last)).toMatchObject({ status: "excused" });
    for (let page = 0; page < 4; page++) fireEvent.press(view.getByLabelText(ar.habitExcuseLaterDates));
    expect(view.getByLabelText(ar.habitExcuseLaterDates)).toBeDisabled();
    fireEvent.press(view.getByRole("button", { name: formatShortDate(last, "ar") }));
    expect(save).toBeDisabled();
    fireEvent.changeText(view.getByLabelText(ar.habitExcuseDays), "١");
    expect(save).toBeEnabled();
  });

  it("shows the menstruation note without issuing a ruling", () => {
    const view = renderSheet();
    fireEvent.press(view.getByText(s.habitExcuseMenstruation));
    expect(view.getByText(s.habitMenstruationNote)).toBeTruthy();
  });

  it("starts a pause for the chosen length", async () => {
    const view = renderSheet();
    fireEvent.press(view.getByText(s.habitBreakTabPause));
    fireEvent.press(view.getByText("14 days"));
    fireEvent.press(view.getByText(s.habitPauseStart));
    await waitFor(() => expect(view.getByText(s.habitBreakSaved)).toBeTruthy());
    const setting = store.sql.prepare("SELECT value FROM user_settings WHERE key = 'habit_pause'").get();
    const today = localDateOf(new Date());
    expect(JSON.parse(String(setting?.value))).toEqual({ start: today, end: addDays(today, 13) });
    expect(await readHabitDayRow(store.db, today)).toMatchObject({ status: "paused" });
  });
});

describe("WirdExtras", () => {
  let store: OutboxDatabase;
  const s = strings.en;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
  });

  function renderExtras(props: Partial<React.ComponentProps<typeof WirdExtras>>) {
    return render(
      <DirectionProvider dir="ltr">
        <WirdExtras
          db={store.db}
          inboxCount={0}
          hasMemorizedPages={false}
          memorizeToday={false}
          language="en"
          isDark={false}
          s={s}
          onStrengthen={jest.fn()}
          {...props}
        />
      </DirectionProvider>,
    );
  }

  it("opens the mistake drill from the strengthen extra (5.4)", async () => {
    const onStrengthen = jest.fn();
    const view = renderExtras({ inboxCount: 4, onStrengthen });
    fireEvent.press(await view.findByText(s.habitExtraStrengthen));
    expect(onStrengthen).toHaveBeenCalledTimes(1);
  });

  it("leaves salah as a note with only its hide button and offers no connect extra (8.12)", async () => {
    const onStrengthen = jest.fn();
    const view = renderExtras({ hasMemorizedPages: true, onStrengthen });
    fireEvent.press(await view.findByText(s.habitExtraSalah));
    expect(onStrengthen).not.toHaveBeenCalled();
    expect(view.queryByText(/teacher|someone at home/i)).toBeNull();
    // Salah and deepen are notes: one hide button each, no row button.
    expect(view.getAllByRole("button").length).toBeLessThanOrEqual(2);
  });
});

describe("WirdSettingsSection rest days (WIRD-12)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  function renderSettings(language: "en" | "ar" = "en") {
    return render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <WirdSettingsSection db={store.db} language={language} isDark={false} s={strings[language]} onOpenPlan={jest.fn()} />
        </DirectionProvider>
      </SafeAreaProvider>,
    );
  }

  it("stores up to 2 weekdays from tomorrow, then holds the rest back", async () => {
    const s = strings.en;
    const view = renderSettings();
    fireEvent.press(await view.findByRole("checkbox", { name: s.habitWeekdayFriday }));
    await waitFor(async () => expect((await readHabitSettings(store.db)).restWeekdays?.weekdays).toEqual([5]));
    const tomorrow = addDays(localDateOf(new Date()), 1);
    expect((await readHabitSettings(store.db)).restWeekdays).toEqual({ weekdays: [5], from: tomorrow, previous: null });
    await waitFor(() => expect(view.getByRole("checkbox", { name: s.habitWeekdayFriday }).props.accessibilityState).toMatchObject({ checked: true }));
    fireEvent.press(view.getByRole("checkbox", { name: s.habitWeekdaySaturday }));
    await waitFor(async () => expect((await readHabitSettings(store.db)).restWeekdays?.weekdays).toEqual([5, 6]));
    await waitFor(() =>
      expect(view.getByRole("checkbox", { name: s.habitWeekdayMonday }).props.accessibilityState).toMatchObject({ disabled: true }),
    );
    expect(view.getByText(s.habitSettingsRestDaysHint)).toBeTruthy();
    // Unticking one frees the others again.
    fireEvent.press(view.getByRole("checkbox", { name: s.habitWeekdayFriday }));
    await waitFor(async () => expect((await readHabitSettings(store.db)).restWeekdays?.weekdays).toEqual([6]));
  });

  it("names the weekdays in Arabic, starting from the Arabic week start", async () => {
    const ar = strings.ar;
    const view = renderSettings("ar");
    const chips = await view.findAllByRole("checkbox");
    expect(view.getByText(ar.habitSettingsRestDays)).toBeTruthy();
    expect(view.getByText(ar.habitSettingsRestDaysHint)).toBeTruthy();
    expect(chips).toHaveLength(7);
    expect(view.getByRole("checkbox", { name: ar.habitWeekdaySaturday })).toBe(chips[0]);
    expect(view.getByRole("checkbox", { name: ar.habitWeekdayFriday })).toBe(chips[6]);
  });
});

describe("WirdSettingsSection engagement rows (WIRD-13, WIRD-15, D-53)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    useAuthStore.setState({ user: null });
    jest.restoreAllMocks();
  });

  function renderSettings(language: "en" | "ar" = "en") {
    return render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <WirdSettingsSection db={store.db} language={language} isDark={false} s={strings[language]} onOpenPlan={jest.fn()} />
        </DirectionProvider>
      </SafeAreaProvider>,
    );
  }

  it("turns calmer evenings on and off as a synced setting", async () => {
    const s = strings.en;
    const view = renderSettings();
    expect(await view.findByText(s["set.calmEveningsHint"])).toBeTruthy();
    fireEvent(view.getByLabelText(s["set.calmEvenings"]), "valueChange", true);
    await waitFor(async () => expect((await readHabitSettings(store.db)).calmEvenings).toBe(true));
    const queued = await store.db.getFirstAsync<{ row_id: string }>("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings'");
    expect(queued).toEqual({ row_id: "habit_calm_evenings" });
    fireEvent(view.getByLabelText(s["set.calmEvenings"]), "valueChange", false);
    await waitFor(async () => expect((await readHabitSettings(store.db)).calmEvenings).toBe(false));
  });

  it("opens Your rhythm with this device's figures", async () => {
    const s = strings.en;
    const view = renderSettings();
    fireEvent.press(await view.findByText(s["set.rhythm"]));
    expect(await view.findByText("Wird days in the last 30: 0")).toBeTruthy();
    expect(view.getByText("Returns after a break: 0")).toBeTruthy();
  });

  it("clears engagement data from this device after the confirmation, keeping the excused day", async () => {
    const s = strings.en;
    const today = localDateOf(new Date());
    await markExcusedDays(store.db, { from: today, to: today, reason: "illness" });
    await logEngagement(store.db, { kind: "motivation", data: { answer: "a1" } });
    const view = renderSettings();
    fireEvent.press(await view.findByLabelText(s["set.clear"]));
    // The dialog repeats the hint; its Clear button is the last one.
    await waitFor(() => expect(view.getAllByText(s["set.clearHint"])).toHaveLength(2));
    fireEvent.press(view.getAllByText(s["set.clearConfirm"]).at(-1)!);
    await waitFor(async () => expect(await readEngagementLog(store.db)).toEqual([]));
    expect((await readExcusedDays(store.db, today, today))[0]).toMatchObject({ reason: "other", covered: true });
    expect(await view.findByText(s["set.clearDone"])).toBeTruthy();
  });

  it("offers to remove excuse reasons from the account only while signed in, after a confirmation", async () => {
    const s = strings.en;
    const remove = removeAccountExcuseReasons as jest.Mock;
    remove.mockClear();
    const signedOut = renderSettings();
    await signedOut.findByText(s["set.rhythm"]);
    expect(signedOut.queryByText(s["set.removeReasonsHint"])).toBeNull();
    signedOut.unmount();

    useAuthStore.setState({ user: { id: "user-1" } as never });
    const view = renderSettings("ar");
    const ar = strings.ar;
    expect(await view.findByText(ar["set.removeReasonsHint"])).toBeTruthy();
    // The server rewrite cannot be undone: the first tap only opens the dialog, and Cancel sends nothing.
    fireEvent.press(view.getAllByText(ar["set.removeReasons"]).at(-1)!);
    await waitFor(() => expect(view.getAllByText(ar["set.removeReasonsHint"])).toHaveLength(2));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.press(view.getByText(ar.flashcardsCancel));
    await waitFor(() => expect(view.getAllByText(ar["set.removeReasonsHint"])).toHaveLength(1));
    expect(remove).not.toHaveBeenCalled();

    fireEvent.press(view.getAllByText(ar["set.removeReasons"]).at(-1)!);
    fireEvent.press(await view.findByText(ar["set.removeReasonsConfirm"]));
    await waitFor(() => expect(view.getByText(ar["set.removeReasonsDone"])).toBeTruthy());
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("user-1");
  });
});
