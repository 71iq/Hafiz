import React from "react";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { HijriCheckCard } from "@/components/habit/HijriCheckCard";
import { LongTermCard } from "@/components/habit/LongTermCard";
import { MotivationCheckCard } from "@/components/habit/MotivationCheckCard";
import { SessionHabitCards } from "@/components/habit/SessionHabitCards";
import type { AppDatabase } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { renderCopy } from "@/lib/engagement/copy";
import { hijriCheckDue, HIJRI_CHECK_KEY, type HijriCheck } from "@/lib/engagement/hijri-check";
import { weekdayName } from "@/lib/engagement/home-card";
import { logEngagement, readEngagementLog, type EngagementEvent } from "@/lib/engagement/log";
import { readLongTermState, RAMADAN_PLAN_KEY, saveRamadanPlan } from "@/lib/engagement/long-term-load";
import { fullWeekKey, GRACE_MOMENT_KEY, homeMomentOf, missedMoments } from "@/lib/engagement/missed-moments";
import {
  motivationCheckDue,
  motivationCheckToday,
  motivationOffer,
  motivationOfferCopyKey,
} from "@/lib/engagement/motivation";
import { useHomeCard, type HomeCardInputs } from "@/lib/engagement/use-home-card";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import { loadHabitOverview, type HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { celebratedKey, parseHabitSettings, readCelebrated, readHabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import { runStartOn } from "@/lib/habit/streak";
import type { HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import { hijriDateOf } from "@/lib/notifications/ramadan";
import type { PrayerLocation } from "@/lib/prayer/times";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { seOverview, seResult, seRun } from "@/tests/jest/session-end-fixture";
import { zonedClock } from "@/tests/jest/zoned-clock";

const mockSettings = {
  isDark: false,
  isRTL: false,
  uiLanguage: "en",
  themeSurface: "#ffffff",
  effectiveTheme: "white",
  themeColors: { surfaceHigh: "#eeeeee", surfaceMid: "#f4f4f4" },
};
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context"),
  useSettings: () => mockSettings,
}));
let mockHijri: { year: number; month: number; day: number } | null | undefined = undefined;
jest.mock("@/lib/notifications/ramadan", () => {
  const actual = jest.requireActual<typeof import("@/lib/notifications/ramadan")>("@/lib/notifications/ramadan");
  return {
    ...actual,
    hijriDateOf: (...args: Parameters<typeof actual.hijriDateOf>) =>
      mockHijri === undefined ? actual.hijriDateOf(...args) : mockHijri,
  };
});
jest.mock("@/lib/notifications/permission", () => ({
  ...jest.requireActual<typeof import("@/lib/notifications/permission")>("@/lib/notifications/permission"),
  readPermissionPrompt: jest.fn(async () => null),
}));
const mockLoadHijriCheck = jest.fn();
const mockAnswerHijriCheck = jest.fn(async (..._args: unknown[]) => 1);
jest.mock("@/lib/engagement/hijri-check", () => ({
  ...jest.requireActual<typeof import("@/lib/engagement/hijri-check")>("@/lib/engagement/hijri-check"),
  loadHijriCheck: (...args: unknown[]) => mockLoadHijriCheck(...args),
  answerHijriCheck: (...args: unknown[]) => mockAnswerHijriCheck(...args),
}));
let mockAddressForm: { form: "m" | "f"; chosen: boolean } | undefined = undefined;
jest.mock("@/lib/engagement/address", () => {
  const actual = jest.requireActual<typeof import("@/lib/engagement/address")>("@/lib/engagement/address");
  return {
    ...actual,
    readAddressForm: (...args: Parameters<typeof actual.readAddressForm>) =>
      mockAddressForm ? Promise.resolve(mockAddressForm) : actual.readAddressForm(...args),
  };
});
jest.mock("@/components/notifications/ReminderPromptCard", () => ({ ReminderPromptCard: () => null }));
jest.mock("@/components/habit/WidgetOfferCard", () => ({ WidgetOfferCard: () => null }));

const TODAY = localDateOf(new Date());
const SELF = { profile: "self" as const, calmEvenings: false, showStreak: true };
const SAFE_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const run = (last: string, length: number): HabitDay[] =>
  Array.from({ length }, (_, index) => ({
    localDate: addDays(last, -(length - 1 - index)),
    status: "done",
    fullMet: false,
  }));

function buildOverview(
  days: HabitDay[],
  today = TODAY,
  settings: Partial<HabitOverview["settings"]> = {},
): HabitOverview {
  const snapshot = buildHabitSnapshot({
    days,
    today,
    now: atLocalTime(today, 15 * 60),
    makeUpCutoff: makeUpCutoffFor(addDays(today, -1)),
    pause: null,
    goal: null,
  });
  return {
    ...snapshot,
    settings: { ...parseHabitSettings(new Map()), minimum: DEFAULT_WIRD_MINIMUM, rules: DEFAULT_HABIT_RULES, ...settings },
    days,
    minimumProgressToday: 1,
  };
}

describe("the 90-day check (9.3, D-53)", () => {
  const ev = (kind: EngagementEvent["kind"], localDate: string): EngagementEvent => ({
    id: localDate,
    kind,
    localDate,
    at: `${localDate}T10:00:00.000Z`,
    surface: null,
    slot: null,
    key: null,
    data: {},
  });
  const base = { today: "2026-12-01", lifetime: 30, doneToday: true, settings: SELF, events: [] as EngagementEvent[] };

  it("checks due/today timing and calm, reason, copy-key, and web-support offers", () => {
    expect(motivationCheckDue(base)).toBe(true);
    expect(motivationCheckDue({ ...base, lifetime: 29 })).toBe(false);
    expect(motivationCheckDue({ ...base, doneToday: false })).toBe(false);
    expect(motivationCheckDue({ ...base, settings: { ...SELF, profile: "child" } })).toBe(false);
    expect(motivationCheckDue({ ...base, events: [ev("motivation", addDays("2026-12-01", -89))] })).toBe(false);
    expect(motivationCheckDue({ ...base, events: [ev("motivation_skip", addDays("2026-12-01", -90))] })).toBe(true);

    expect(motivationCheckToday(base)).toBe(true);
    expect(motivationCheckToday({ ...base, events: [ev("motivation", "2026-12-01")] })).toBe(true);
    expect(motivationCheckToday({ ...base, events: [ev("motivation_skip", "2026-11-30")] })).toBe(false);
    expect(motivationCheckToday({ ...base, doneToday: false })).toBe(false);

    expect(motivationOffer("a2", SELF, true)).toEqual({ key: "calm", calm: true, hideStreak: true });
    expect(motivationOffer("a2", { ...SELF, showStreak: false }, true)).toEqual({ key: "calm", calm: true, hideStreak: false });
    expect(motivationOffer("a2", { ...SELF, calmEvenings: true, showStreak: false }, true)).toBeNull();
    for (const answer of ["a1", "a3", "a4", "a5", null] as const) expect(motivationOffer(answer, SELF, true)).toBeNull();

    expect(motivationOffer("a4", SELF, true, " For my teacher ")).toEqual({ key: "reason", reason: "For my teacher" });
    expect(motivationOffer("a4", SELF, true, "  ")).toBeNull();
    expect(motivationOffer("a1", SELF, true, "For my teacher")).toBeNull();

    const calm = (offer: ReturnType<typeof motivationOffer>) => {
      if (offer?.key !== "calm") throw new Error("not a calm offer");
      return offer;
    };
    const both = calm(motivationOffer("a2", SELF, true));
    const calmOnly = calm(motivationOffer("a2", { ...SELF, showStreak: false }, true));
    const hideOnly = calm(motivationOffer("a2", { ...SELF, calmEvenings: true }, true));
    expect(hideOnly).toEqual({ key: "calm", calm: false, hideStreak: true });
    expect(motivationOfferCopyKey(both)).toBe("home.motivation.calmOffer");
    expect(motivationOfferCopyKey(calmOnly)).toBe("home.motivation.calmOnly");
    expect(motivationOfferCopyKey(hideOnly)).toBe("home.motivation.hideOffer");
    expect(strings.en["home.motivation.calmOnly"]).not.toMatch(/streak/);
    expect(strings.ar["home.motivation.calmOnly"]).not.toMatch(/السلسلة/);
    expect(strings.en["home.motivation.hideOffer"]).not.toMatch(/evening/);
    expect(strings.ar["home.motivation.hideOffer"]).not.toMatch(/الأمسيات/);

    expect(motivationOffer("a2", SELF, false)).toEqual({ key: "calm", calm: false, hideStreak: true });
    expect(motivationOffer("a2", { ...SELF, showStreak: false }, false)).toBeNull();
  });
});

describe("MotivationCheckCard (WIRD-14)", () => {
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

  const ov = (lifetime: number, doneToday = true, settings: Partial<HabitOverview["settings"]> = {}) =>
    buildOverview(run(doneToday ? TODAY : addDays(TODAY, -1), lifetime), TODAY, settings);
  const settled = () => store.db.getFirstAsync("SELECT 1");
  async function pressAndSettle(node: Parameters<typeof fireEvent.press>[0]) {
    await act(async () => {
      fireEvent.press(node);
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  const renderCard = (value: HabitOverview, language: "en" | "ar" = "en") =>
    render(
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        <MotivationCheckCard db={store.db} overview={value} language={language} s={strings[language]} />
      </DirectionProvider>,
    );

  it("handles saved reason echo, daily dedupe, calm offer, overview reload survival, and hide-streak option", async () => {
    const s = strings.en;
    await putUserSetting(store.db, "device_engagement_reason", "For my teacher");
    const r1 = renderCard(ov(30));
    fireEvent.press(await r1.findByRole("radio", { name: s["home.motivation.a4"] }));
    fireEvent.press(r1.getByText(s["home.motivation.done"]));
    await r1.findByText(/Your reason: .*For my teacher/);
    await pressAndSettle(r1.getByText(s["home.reason.hide"]));
    expect((await readLongTermState(store.db)).reasonEcho).toEqual({ hidden: true, shownOn: TODAY });
    expect(r1.queryByText(/Your reason/)).toBeNull();
    r1.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    await putUserSetting(store.db, "device_engagement_reason_echo", JSON.stringify({ hidden: false, shownOn: TODAY }));
    const r2 = renderCard(ov(30));
    fireEvent.press(await r2.findByRole("radio", { name: s["home.motivation.a4"] }));
    await pressAndSettle(r2.getByText(s["home.motivation.done"]));
    expect(r2.queryByText(/Your reason/)).toBeNull();
    expect(r2.queryByText(s["home.motivation.q"])).toBeNull();
    r2.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    const first = ov(30);
    const v = renderCard(first);
    fireEvent.press(await v.findByRole("radio", { name: s["home.motivation.a2"] }));
    fireEvent.press(v.getByRole("radio", { name: `1, ${s["home.motivation.m16Low"]}` }));
    expect(v.getByText(s["home.motivation.note"])).toBeTruthy();
    await pressAndSettle(v.getByText(s["home.motivation.done"]));
    expect(v.getByText(s["home.motivation.calmOffer"])).toBeTruthy();
    expect(v.getByText(s["home.motivation.hideStreak"])).toBeTruthy();
    expect(v.getByText(s["home.motivation.keep"])).toBeTruthy();
    v.rerender(
      <DirectionProvider dir="ltr">
        <MotivationCheckCard db={store.db} overview={{ ...first, settings: { ...first.settings } }} language="en" s={s} />
      </DirectionProvider>,
    );
    await act(async () => {
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(v.getByText(s["home.motivation.calmOffer"])).toBeTruthy();
    await pressAndSettle(v.getByText(s["home.motivation.calmYes"]));
    expect(v.queryByText(s["home.motivation.calmOffer"])).toBeNull();
    expect((await readHabitSettings(store.db)).calmEvenings).toBe(true);
    const entries = (await readEngagementLog(store.db)).map((row) => [row.kind, row.key, row.data]);
    expect(entries).toHaveLength(3);
    expect(entries.slice(0, 2)).toEqual(
      expect.arrayContaining([
        ["motivation", null, { answer: "a2", automaticity: 1 }],
        ["offer", "calm", { choice: null, source: "motivation" }],
      ]),
    );
    expect(entries[2]).toEqual(["offer", "calm", { choice: "accept", source: "motivation" }]);
    v.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    await store.db.runAsync("DELETE FROM user_settings");
    const hide = renderCard(ov(40));
    fireEvent.press(await hide.findByRole("radio", { name: s["home.motivation.a2"] }));
    fireEvent.press(hide.getByText(s["home.motivation.done"]));
    fireEvent.press(await hide.findByText(s["home.motivation.hideStreak"]));
    await waitFor(async () => expect((await readHabitSettings(store.db)).showStreak).toBe(false));
    expect((await readHabitSettings(store.db)).calmEvenings).toBe(false);
    hide.unmount();
  });

  it("adapts calm/hide offer for web clientMin, existing settings, and WP-23 study arm", async () => {
    const s = strings.en;
    jest.replaceProperty(Platform, "OS", "web");
    const w1 = renderCard(ov(30));
    fireEvent.press(await w1.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(w1.getByText(s["home.motivation.done"]));
    expect(w1.getByText(s["home.motivation.hideOffer"])).toBeTruthy();
    expect(w1.queryByText(s["home.motivation.calmYes"])).toBeNull();
    expect(w1.getByText(s["home.motivation.hideStreak"])).toBeTruthy();
    w1.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    const w2 = renderCard(ov(30, true, { clientMin: "1.0.22" }));
    fireEvent.press(await w2.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(w2.getByText(s["home.motivation.done"]));
    expect(w2.getByText(s["home.motivation.calmOffer"])).toBeTruthy();
    expect(w2.getByText(s["home.motivation.calmYes"])).toBeTruthy();
    w2.unmount();
    jest.restoreAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});

    const own = { calmEvenings: true, zaytTalks: true, zaytSounds: true };
    const cases: [Partial<HabitOverview["settings"]>, string, string | null][] = [
      [{ showStreak: false }, s["home.motivation.calmOnly"], s["home.motivation.hideStreak"]],
      [{ calmEvenings: true, ownChoices: own }, s["home.motivation.hideOffer"], s["home.motivation.calmYes"]],
      [{ calmEvenings: true, ownChoices: { ...own, calmEvenings: false } }, s["home.motivation.calmYes"], null],
    ];
    for (const [settings, present, absent] of cases) {
      await store.db.runAsync("DELETE FROM engagement_log");
      const view = renderCard(ov(30, true, settings));
      fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a2"] }));
      await pressAndSettle(view.getByText(s["home.motivation.done"]));
      expect(view.getByText(present)).toBeTruthy();
      if (absent) expect(view.queryByText(absent)).toBeNull();
      view.unmount();
    }
  });

  it("handles a5 close, disabled Done + Skip, hidden thresholds, and Arabic scale digits", async () => {
    const s = strings.en;
    const v1 = renderCard(ov(30));
    fireEvent.press(await v1.findByRole("radio", { name: s["home.motivation.a5"] }));
    await pressAndSettle(v1.getByText(s["home.motivation.done"]));
    expect(v1.queryByText(s["home.motivation.q"])).toBeNull();
    v1.unmount();

    const v2 = renderCard(ov(31));
    await waitFor(async () => expect((await readEngagementLog(store.db)).length).toBe(1));
    expect(v2.queryByText(s["home.motivation.q"])).toBeNull();
    v2.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    const v3 = renderCard(ov(30));
    await v3.findByText(s["home.motivation.q"]);
    expect(v3.getByRole("button", { name: s["home.motivation.done"] }).props.accessibilityState).toMatchObject({ disabled: true });
    await pressAndSettle(v3.getByText(s["home.motivation.skip"]));
    expect(v3.queryByText(s["home.motivation.q"])).toBeNull();
    expect((await readEngagementLog(store.db)).map((row) => row.kind)).toEqual(["motivation_skip"]);
    v3.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    const open = renderCard(ov(30, false));
    expect(open.queryByText(s["home.motivation.q"])).toBeNull();
    open.unmount();
    const young = renderCard(ov(29));
    await waitFor(() => expect(young.queryByText(s["home.motivation.q"])).toBeNull());
    young.unmount();
    await logEngagement(store.db, { kind: "motivation_skip", now: new Date() });
    const recent = renderCard(ov(60));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recent.queryByText(s["home.motivation.q"])).toBeNull();
    recent.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    const ar = renderCard(ov(30), "ar");
    expect(await ar.findByText(strings.ar["home.motivation.q"])).toBeTruthy();
    expect(ar.getByRole("radio", { name: strings.ar["home.motivation.a1"] })).toBeTruthy();
    expect(ar.getByText("٧")).toBeTruthy();
    expect(ar.getByText(strings.ar["home.motivation.note"])).toBeTruthy();
  });
});

describe("Home long-term card (WP-19)", () => {
  const MONDAY = "2026-11-16";
  const TUESDAY = addDays(MONDAY, 1);
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockHijri = null;
    await logEngagement(store.db, {
      kind: "motivation",
      data: { answer: "a1" },
      now: atLocalTime(addDays(MONDAY, -10), 600),
    });
  });
  afterEach(async () => {
    mockHijri = undefined;
    await store.close();
  });

  const tree = (
    value: HabitOverview,
    props: Partial<React.ComponentProps<typeof LongTermCard>> = {},
    language: "en" | "ar" = "en",
  ) => (
    <SafeAreaProvider initialMetrics={SAFE_METRICS}>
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
    </SafeAreaProvider>
  );
  const show = (
    value: HabitOverview,
    props: Partial<React.ComponentProps<typeof LongTermCard>> = {},
    language: "en" | "ar" = "en",
  ) => render(tree(value, props, language));

  it("lets an adult opt into sharing a zero streak on the weekly card", async () => {
    const days = run(addDays(MONDAY, -4), 4);
    const view = show(buildOverview(days, MONDAY), { dayState: "DAY-FRESH" });
    fireEvent.press(await view.findByTestId("weekly-share"));
    expect(await view.findByTestId("share-card-preview")).toBeTruthy();
    expect(view.queryByText("0-day streak with Hafiz")).toBeNull();
    fireEvent.press(view.getByLabelText("Hide the streak"));
    expect(view.getByText("0-day streak with Hafiz")).toBeTruthy();
    view.unmount();

    const hidden = show(buildOverview(days, MONDAY, { showStreak: false }), { dayState: "DAY-FRESH" });
    fireEvent.press(await hidden.findByTestId("weekly-share"));
    expect(await hidden.findByTestId("share-card-preview")).toBeTruthy();
    expect(hidden.queryByLabelText("Hide the streak")).toBeNull();
  });

  it("shows weekly note + share card (streak hidden by default, GR2-01) + dismiss, hide reason, and child no-share", async () => {
    await putUserSetting(store.db, "device_engagement_reason", "For my mother");
    const days = run(MONDAY, 71);
    const v1 = show(buildOverview(days, MONDAY));
    await waitFor(() => expect(v1.getByText("Last week was a full week.")).toBeTruthy());
    expect(v1.getByText(/Your reason: .*For my mother/)).toBeTruthy();
    await waitFor(async () => expect((await readLongTermState(store.db)).reasonEcho.shownOn).toBe(MONDAY));

    fireEvent.press(v1.getByTestId("weekly-share"));
    await waitFor(() => expect(v1.getByTestId("share-card-preview")).toBeTruthy());
    expect(v1.queryByText("71-day streak with Hafiz")).toBeNull();
    fireEvent.press(v1.getByLabelText("Hide the streak"));
    expect(v1.getByText("71-day streak with Hafiz")).toBeTruthy();
    fireEvent.press(v1.getByLabelText("Hide the streak"));
    expect(v1.queryByText("71-day streak with Hafiz")).toBeNull();
    v1.unmount();

    const v2 = show(buildOverview(days, MONDAY));
    await waitFor(() => expect(v2.getByText("Last week was a full week.")).toBeTruthy());
    fireEvent.press(v2.getByLabelText(strings.en.habitDismiss));
    await waitFor(() => expect(v2.queryByText("Last week was a full week.")).toBeNull());
    expect((await readLongTermState(store.db)).weeklyClosed).toBe(addDays(MONDAY, -7));
    v2.unmount();

    await store.db.runAsync("DELETE FROM user_settings WHERE key != 'device_engagement_reason'");
    const v3 = show(buildOverview(run(MONDAY, 70), MONDAY));
    await waitFor(() => expect(v3.getByText(strings.en["home.reason.hide"])).toBeTruthy());
    fireEvent.press(v3.getByText(strings.en["home.reason.hide"]));
    await waitFor(async () => expect((await readLongTermState(store.db)).reasonEcho.hidden).toBe(true));
    v3.unmount();

    const child = show(buildOverview(run(MONDAY, 70), MONDAY, { profile: "child" }));
    await waitFor(() => expect(child.getByText("Last week was a full week.")).toBeTruthy());
    expect(child.queryByTestId("weekly-share")).toBeNull();
  });

  it("handles Arabic/full-starter reason echoes, X dismiss across reload, DAY-OPEN hiding, and 90-day check deferral", async () => {
    await putUserSetting(store.db, "device_engagement_reason", "لأجل أمي");
    const ar = show(buildOverview(run(TUESDAY, 70), TUESDAY), {}, "ar");
    await waitFor(() => expect(ar.getByText(/سببك: .*لأجل أمي/)).toBeTruthy());
    ar.unmount();

    const open = show(buildOverview(run(TUESDAY, 70), TUESDAY), { dayState: "DAY-OPEN" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(open.queryByTestId("long-term-reason")).toBeNull();
    open.unmount();

    await store.db.runAsync("DELETE FROM user_settings");
    await putUserSetting(store.db, "device_engagement_reason", strings.en["se.reason.s2"]);
    const starter = show(buildOverview(run(TUESDAY, 70), TUESDAY));
    await waitFor(() => expect(starter.getByText("Your reason: \u2068To recite it in my prayer\u2069")).toBeTruthy());
    starter.unmount();

    await store.db.runAsync("DELETE FROM user_settings");
    await putUserSetting(store.db, "device_engagement_reason", "For my mother");
    const dismiss = show(buildOverview(run(TUESDAY, 70), TUESDAY));
    await waitFor(() => expect(dismiss.getByTestId("long-term-reason")).toBeTruthy());
    fireEvent.press(dismiss.getByLabelText(strings.en.habitDismiss));
    await waitFor(() => expect(dismiss.queryByTestId("long-term-reason")).toBeNull());
    await waitFor(async () => expect((await readLongTermState(store.db)).reasonEcho.closedOn).toBe(TUESDAY));
    dismiss.rerender(tree(buildOverview(run(TUESDAY, 70), TUESDAY)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dismiss.queryByTestId("long-term-reason")).toBeNull();
    dismiss.unmount();

    await store.db.runAsync("DELETE FROM user_settings");
    await store.db.runAsync("DELETE FROM engagement_log");
    await putUserSetting(store.db, "device_engagement_reason", "For my mother");
    const deferred = show(buildOverview(run(TUESDAY, 70), TUESDAY));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(deferred.queryByTestId("long-term-reason")).toBeNull();
    expect((await readLongTermState(store.db)).reasonEcho.shownOn).toBeNull();
  });

  it("offers Ramadan plan on 1 Ramadan (GR2-01), hides for locked child & LS-8 lapse, and asks on 2 Shawwal", async () => {
    mockHijri = { year: 1448, month: 9, day: 1 };
    const offer = show(buildOverview(run(TUESDAY, 20), TUESDAY), { lifecycle: "LS-3", dayState: "DAY-OPEN" });
    await waitFor(() => expect(offer.getByText(strings.en["home.season.ramadanOffer"])).toBeTruthy());
    expect(offer.getByText(strings.en["home.season.ramadanCapacity"])).toBeTruthy();
    fireEvent.press(offer.getByText("5 pages"));
    await waitFor(async () =>
      expect((await readLongTermState(store.db)).ramadanPlan).toEqual({ year: 1448, pages: 5 }),
    );
    offer.unmount();

    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [RAMADAN_PLAN_KEY]);
    const locked = show(buildOverview(run(TUESDAY, 20), TUESDAY), { practiceLocked: true, dayState: "DAY-OPEN" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(locked.queryByTestId("long-term-ramadanOffer")).toBeNull();
    locked.unmount();

    const lapse = show(buildOverview(run(addDays(TUESDAY, -40), 20), TUESDAY), { lifecycle: "LS-8", dayState: "DAY-OPEN" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lapse.queryByTestId("long-term-ramadanOffer")).toBeNull();
    lapse.unmount();

    await saveRamadanPlan(store.db, { year: 1448, pages: 5 });
    mockHijri = { year: 1448, month: 10, day: 2 };
    const shawwal = show(buildOverview(run(TUESDAY, 20), TUESDAY), { lifecycle: "LS-3", dayState: "DAY-OPEN" });
    await waitFor(() => expect(shawwal.getByText(strings.en["home.season.shawwal"])).toBeTruthy());
    fireEvent.press(shawwal.getByText(strings.en["home.season.shawwalKeep"]));
    await waitFor(async () =>
      expect((await readLongTermState(store.db)).ramadanPlan).toEqual({
        year: 1448,
        pages: 5,
        after: { choice: "keep", until: addDays(TUESDAY, 29) },
      }),
    );
  });
});

describe("the Hijri check (D-32, WIRD-20)", () => {
  const RIYADH = zonedClock("Asia/Riyadh");
  const EVE = "2027-02-06";
  const LOCATION: PrayerLocation = {
    latitude: 24.71,
    longitude: 46.68,
    method: "MoonsightingCommittee",
    madhab: "shafi",
    source: "manual",
  };
  const { answerHijriCheck: realAnswer, loadHijriCheck: realLoad } =
    jest.requireActual<typeof import("@/lib/engagement/hijri-check")>("@/lib/engagement/hijri-check");

  afterEach(() => {
    mockAddressForm = undefined;
  });

  it("checks hijriCheckDue rules on the Umm al-Qura calendar and SQLite answer persistence", async () => {
    expect(hijriDateOf(EVE)).toEqual({ year: 1448, month: 8, day: 29 });
    expect(hijriDateOf("2027-02-08")).toEqual({ year: 1448, month: 9, day: 1 });
    const due = (overrides: Partial<Parameters<typeof hijriCheckDue>[0]> = {}) =>
      hijriCheckDue({ now: RIYADH.at(EVE, 19 * 60), clock: RIYADH, offset: 0, location: LOCATION, answered: [], ...overrides });

    expect(due()).toEqual({ date: EVE, offset: 0, month: { month: 9, year: 1448 } });
    expect(due({ now: RIYADH.at(EVE, 15 * 60) })).toBeNull();
    expect(due({ location: { ...LOCATION, method: "UmmAlQura" } })).toBeNull();
    expect(due({ location: null })).toBeNull();
    expect(due({ answered: ["1448-9"] })).toBeNull();
    expect(due({ now: RIYADH.at("2027-02-05", 19 * 60), offset: 1 })).toEqual({
      date: "2027-02-05",
      offset: 1,
      month: { month: 9, year: 1448 },
    });
    expect(due({ now: RIYADH.at("2027-02-05", 19 * 60) })).toBeNull();

    const store = await openOutboxDatabase();
    try {
      const check: HijriCheck = { date: EVE, offset: 0, month: { month: 9, year: 1448 } };
      const offset = async () => (await readHabitSettings(store.db)).hijriOffset;
      const queued = () =>
        (store.sql.prepare("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings'").all() as { row_id: string }[]).map(
          (r) => r.row_id,
        );

      expect(await realAnswer(store.db, check, "yes")).toBe(1);
      expect(await offset()).toBe(1);
      expect(queued()).toContain("habit_hijri_offset");
      expect(queued()).not.toContain(HIJRI_CHECK_KEY);
      await store.db.runAsync(
        "INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES ('notif_prayer_location', ?, ?)",
        [JSON.stringify(LOCATION), new Date().toISOString()],
      );
      expect(await realLoad(store.db, { now: RIYADH.at(EVE, 19 * 60), clock: RIYADH })).toBeNull();

      await store.db.runAsync("DELETE FROM user_settings");
      expect(await realAnswer(store.db, check, "no")).toBe(0);
      expect(await offset()).toBe(0);
      expect(await realAnswer(store.db, { ...check, month: { month: 10, year: 1448 } }, "unsure")).toBe(0);
      expect(await offset()).toBe(0);
    } finally {
      await store.close();
    }
  });

  it("renders HijriCheckCard in English, Arabic (with address form), and hides when none is due", async () => {
    const db = {} as AppDatabase;
    mockAddressForm = { form: "f", chosen: true };
    mockLoadHijriCheck.mockResolvedValue({ date: EVE, offset: 0, month: { month: 9, year: 1448 } });
    mockAnswerHijriCheck.mockClear();

    const renderCard = async (language: "en" | "ar") => {
      const view = render(
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <HijriCheckCard db={db} today={EVE} language={language} s={strings[language]} />
        </DirectionProvider>,
      );
      await act(async () => {});
      return view;
    };

    const en = await renderCard("en");
    expect(en.getByText("Has Ramadan begun where you are?")).toBeTruthy();
    for (const label of ["Yes", "Not yet", "Not sure"]) expect(en.getByText(label)).toBeTruthy();
    await act(async () => {
      fireEvent.press(en.getByText("Yes"));
    });
    expect(mockAnswerHijriCheck).toHaveBeenCalledWith(db, expect.objectContaining({ month: { month: 9, year: 1448 } }), "yes");
    expect(en.queryByTestId("hijri-check")).toBeNull();
    en.unmount();

    const ar = await renderCard("ar");
    expect(ar.getByText("هل بدأ شهر رمضان عندكم؟")).toBeTruthy();
    expect(ar.getByText("لست متأكدة")).toBeTruthy();
    await act(async () => {
      fireEvent.press(ar.getByText("ليس بعد"));
    });
    expect(mockAnswerHijriCheck).toHaveBeenCalledWith(db, expect.anything(), "no");
    ar.unmount();

    mockLoadHijriCheck.mockResolvedValue(null);
    const none = await renderCard("en");
    expect(none.queryByTestId("hijri-check")).toBeNull();
  });
});

describe("owed moments (GR2-02)", () => {
  const REF_TODAY = "2026-12-10";
  const OLD: HabitDay = { localDate: "2026-01-01", status: "done", fullMet: false };

  function owed(
    days: HabitDay[],
    celebrated: readonly string[] = [],
    extra: Partial<Parameters<typeof missedMoments>[0]> = {},
  ) {
    const sorted = [...days].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
    const map = new Map(sorted.map((day) => [day.localDate, day]));
    return missedMoments({
      days: sorted,
      today: REF_TODAY,
      rules: DEFAULT_HABIT_RULES,
      showStreak: true,
      celebrated: new Set(celebrated),
      runStart: runStartOn(map, map.has(REF_TODAY) ? REF_TODAY : addDays(REF_TODAY, -1)),
      weekStart: 1,
      khatm: false,
      offApp: false,
      ...extra,
    });
  }

  it("evaluates streak, off-app, full-week, khatm, and bilingual Home moment copy", () => {
    const days = [OLD, ...seRun(addDays(REF_TODAY, -1), 30)];
    const key = celebratedKey(addDays(REF_TODAY, -30), 30);
    expect(owed(days, [celebratedKey(addDays(REF_TODAY, -30), 14)]).find((i) => i.kind === "streak")).toMatchObject({
      key,
      days: 30,
      date: addDays(REF_TODAY, -1),
    });
    expect(owed(days, [key, celebratedKey(addDays(REF_TODAY, -30), 14)]).find((i) => i.kind === "streak")).toBeUndefined();
    expect(owed([OLD, ...seRun(addDays(REF_TODAY, -8), 30)]).find((i) => i.kind === "streak" && i.days === 30)).toBeUndefined();
    expect(owed([OLD, ...seRun(addDays(REF_TODAY, -3), 30), ...seRun(REF_TODAY, 1)]).some((i) => i.kind === "streak" && i.days === 30)).toBe(false);

    const offAppDays = [OLD, ...seRun(addDays(REF_TODAY, -2), 6), { localDate: addDays(REF_TODAY, -1), status: "done" as const, fullMet: false, offApp: true }];
    const shown = [celebratedKey(addDays(REF_TODAY, -7), 3)];
    expect(owed(offAppDays, shown).some((i) => i.kind === "streak" && i.days === 7)).toBe(false);
    expect(owed(offAppDays, shown, { offApp: true }).find((i) => i.kind === "streak")).toMatchObject({ days: 7, offApp: true });
    expect(owed(offAppDays, shown, { offApp: true, showStreak: false }).some((i) => i.kind === "streak")).toBe(false);

    const weekDays = [...seRun("2026-11-20", 5), ...seRun(addDays(REF_TODAY, -1), 16)];
    expect(owed(weekDays).find((i) => i.kind === "week")).toMatchObject({ key: fullWeekKey("2026-11-30"), date: "2026-12-06" });
    expect(owed(weekDays, [fullWeekKey("2026-11-30")]).some((i) => i.kind === "week")).toBe(false);
    expect(owed(seRun("2026-12-06", 7)).some((i) => i.kind === "week")).toBe(false);
    expect(owed(weekDays, [], { khatm: true })[0]).toMatchObject({ kind: "khatm" });

    const renderLang = (language: "en" | "ar") => (k: string, values = {}) => renderCopy(k, values, { language });
    const moments = [
      { kind: "streak" as const, key: "a", date: addDays(REF_TODAY, -2), days: 30, offApp: false },
      { kind: "grace" as const, key: GRACE_MOMENT_KEY, date: addDays(REF_TODAY, -2) },
    ];
    const en = homeMomentOf(moments, { today: REF_TODAY, graceHeld: 2, render: renderLang("en"), weekdayOf: (d) => weekdayName(d, "en") });
    expect(en?.card?.title.text).toBe("On Tuesday, your streak reached 30 days!");
    expect(en?.card?.lines.map((l) => l.text)).toEqual(["Grace day earned! You hold 2 now."]);
    expect(en?.keys).toEqual(["a", GRACE_MOMENT_KEY]);
    const ar = homeMomentOf(moments, { today: REF_TODAY, graceHeld: 2, render: renderLang("ar"), weekdayOf: (d) => weekdayName(d, "ar") });
    expect(ar?.card?.title.text).toBe("يوم الثلاثاء بلغت سلسلتك ٣٠ يومًا!");
    const todayM = homeMomentOf([{ kind: "lifetime", key: "b", date: REF_TODAY, value: 100, offApp: false }], {
      today: REF_TODAY,
      graceHeld: 0,
      render: renderLang("en"),
      weekdayOf: (d) => weekdayName(d, "en"),
    });
    expect(todayM?.card?.title.text).toBe("A new milestone!");
  });

  it("shows a missed session-end milestone once on the next Home open and records it (SQLite)", async () => {
    const store = await openOutboxDatabase();
    try {
      const now = new Date();
      const today = localDateOf(now);
      const yesterday = addDays(today, -1);
      const stamp = new Date(now.getTime() - 86_400_000).toISOString();
      for (const day of seRun(yesterday, 30)) {
        store.sql
          .prepare("INSERT INTO habit_days (local_date, status, minimum_met, created_at, updated_at) VALUES (?, 'done', 1, ?, ?)")
          .run(day.localDate, stamp, stamp);
      }
      const sessionOverview = seOverview(seRun(yesterday, 30), { today: yesterday, now: atLocalTime(yesterday, 15 * 60) });
      const session = render(
        <SessionHabitCards input={seResult(sessionOverview)} db={store.db} language="en" isDark={false} s={strings.en} />,
      );
      session.unmount();
      await act(async () => {
        await new Promise((done) => setTimeout(done, 100));
      });
      const key = celebratedKey(addDays(today, -30), 30);
      expect([...(await readCelebrated(store.db))]).toEqual([]);

      const inputs = {
        language: "en",
        step: { kind: "home", reason: "done" },
        planUnit: "page",
        wirdLeft: false,
        planLeft: null,
        newLinesLeft: 0,
        hasMemorized: true,
        showZayt: false,
      } as unknown as HomeCardInputs;

      const ov1 = await loadHabitOverview(store.db, { now });
      const open1 = renderHook(() => useHomeCard(store.db, ov1, inputs));
      await waitFor(() => expect(open1.result.current.card).not.toBeNull());
      const moment = open1.result.current.card!.model.moment;
      expect(moment?.card?.title.text).toBe(`On ${weekdayName(yesterday, "en")}, your streak reached 30 days!`);
      expect(moment?.keys).toContain(key);
      await waitFor(async () => expect((await readCelebrated(store.db)).has(key)).toBe(true));
      open1.unmount();

      const ov2 = await loadHabitOverview(store.db, { now });
      const open2 = renderHook(() => useHomeCard(store.db, ov2, inputs));
      await waitFor(() => expect(open2.result.current.card).not.toBeNull());
      expect(open2.result.current.card!.model.moment).toBeNull();
      open2.unmount();
    } finally {
      await store.close();
    }
  });
});
