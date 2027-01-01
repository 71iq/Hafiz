import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AccessibilityInfo, StyleSheet, Text } from "react-native";
import { HabitBreakSheet } from "@/components/habit/HabitBreakSheet";
import { OffAppToast } from "@/components/habit/OffAppToast";
import { streakRuleLines } from "@/components/habit/StreakRulesSheet";
import { WelcomeBackHomeCard } from "@/components/habit/WelcomeBackHomeCard";
import { WirdExtras } from "@/components/habit/WirdExtras";
import { WirdSettingsSection } from "@/components/habit/WirdSettingsSection";
import { formatShortDate, WirdStreakCard } from "@/components/habit/WirdStreakCard";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/DropdownMenu";
import { useAuthStore } from "@/lib/auth/store";
import type { AppDatabase } from "@/lib/database/types";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { formatClockTime } from "@/lib/engagement/home-card";
import { buildHomeCard, type HomeCardBuild, type HomeCardContext } from "@/lib/engagement/home-load";
import * as returnActions from "@/lib/engagement/return";
import { logEngagement, readEngagementLog } from "@/lib/engagement/log";
import { fullWeekKey, GRACE_MOMENT_KEY } from "@/lib/engagement/missed-moments";
import { monthGoalForSettings } from "@/lib/engagement/month";
import { useHomeCard, type HomeCardInputs } from "@/lib/engagement/use-home-card";
import {
  elsewhereBackShows,
  lighterChoice,
  lighterWeek,
  WB_ANSWERS,
  wbFollowUp,
  welcomeBackFacts,
  welcomeBackModel,
  welcomeBackPlacement,
  welcomeBackStep,
  welcomeBackTier,
  type WelcomeBackInput,
} from "@/lib/engagement/welcome-back";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { addDays, atLocalTime, localDateOf, weekdayOf } from "@/lib/habit/dates";
import { removeAccountExcuseReasons } from "@/lib/habit/excuse-account";
import { DEFAULT_WIRD_MINIMUM, type LighterStart, type WirdMinimum } from "@/lib/habit/minimum";
import { offAppQueue } from "@/lib/habit/off-app-queue";
import {
  EXCUSE_DAYS_AHEAD,
  EXCUSE_DAYS_BACK,
  markExcusedDays,
  readExcusedDays,
  readHabitDayRow,
  type HabitOverview,
} from "@/lib/habit/queries";
import type { Weekday } from "@/lib/habit/rest-days";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { celebratedKey, minimumFor, parseHabitSettings, readHabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import { deviceClock } from "@/lib/notifications/clock";
import { readReminderPrefs, writeReminderPref } from "@/lib/notifications/settings";
import { DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { createPrayerTimesLookup } from "@/lib/prayer/times";
import { DirectionProvider } from "@/lib/ui/direction";
import { zaytMoment } from "@/lib/zayt/machine";
import { homeZaytHolder } from "@/lib/zayt/presentation";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

let mockLiveZayt = false;
const mockRig = { mounts: 0, unmounts: 0, scenes: [] as import("@/components/zayt/rig-types").ZaytScene[] };
jest.mock("@/components/zayt/ZaytRig", () => {
  const React = require("react") as typeof import("react");
  function CountingRig(props: import("@/components/zayt/rig-types").ZaytRigProps) {
    const ref = React.useRef(props);
    ref.current = props;
    React.useEffect(() => {
      mockRig.mounts++;
      return () => {
        mockRig.unmounts++;
      };
    }, []);
    React.useEffect(() => {
      mockRig.scenes.push(props.scene);
      ref.current.onPaint(props.scene.token);
    }, [props.scene]);
    return null;
  }
  return {
    __esModule: true,
    default: function MaybeRig(props: import("@/components/zayt/rig-types").ZaytRigProps) {
      if (mockLiveZayt) return React.createElement(CountingRig, props);
      const actual = jest.requireActual<typeof import("@/components/zayt/ZaytRig")>("@/components/zayt/ZaytRig");
      return React.createElement(actual.default, props);
    },
  };
});
jest.mock("expo-image", () => {
  const React = require("react") as typeof import("react");
  const actual = jest.requireActual<typeof import("expo-image")>("expo-image");
  function DrawnImage(props: import("expo-image").ImageProps) {
    const { onDisplay } = props;
    React.useEffect(() => {
      if (mockLiveZayt) onDisplay?.();
    }, [onDisplay]);
    return React.createElement(actual.Image, props);
  }
  return { ...actual, Image: DrawnImage };
});
jest.mock("@/lib/zayt/animations", () => {
  const actual = jest.requireActual<typeof import("@/lib/zayt/animations")>("@/lib/zayt/animations");
  return { ...actual, zaytMotionAllowed: (os: import("react-native").PlatformOSType) => mockLiveZayt || actual.zaytMotionAllowed(os) };
});
jest.mock("@/lib/habit/excuse-account", () => ({ removeAccountExcuseReasons: jest.fn(async () => {}) }));
jest.mock("@/lib/notifications/permission", () => ({
  getNotificationPermission: jest.fn(async () => ({ status: "denied", canAskAgain: true })),
}));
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

const TODAY = "2026-11-13";
const at = (minutes: number) => atLocalTime(TODAY, minutes);
const afternoon = at(15 * 60);
const morning = at(9 * 60);
const SAFE_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const wrapUi = (node: React.ReactNode, language: "en" | "ar" = "en") => (
  <SafeAreaProvider initialMetrics={SAFE_METRICS}>
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>{node}</DirectionProvider>
  </SafeAreaProvider>
);

const run = (last: string, length: number, status: DayStatus = "done"): HabitDay[] =>
  Array.from({ length }, (_, i) => ({ localDate: addDays(last, -(length - 1 - i)), status, fullMet: false }));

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

const CONTEXT: HomeCardContext = {
  clockInput: {
    clock: deviceClock,
    prayers: createPrayerTimesLookup(null),
    anchor: DEFAULT_REMINDER_PREFS.anchor,
    reviewAnchor: null,
    ramadanAnchor: null,
    isRamadan: () => false,
    sleepMinutes: 23 * 60,
  },
  prefs: DEFAULT_REMINDER_PREFS,
  storedEvening: null,
  pastEvenings: [null, null, null, null, null, null, null],
  recentSpeech: [],
  todaySpeech: {},
  notesSeen: {},
  finishChoice: null,
  tally: { pageUnits: 0, countedMs: 0, memorizeStep: false },
  laterUsed: true,
  address: "m",
  listener: null,
};

function homeCard(
  value: HabitOverview,
  language: "en" | "ar" = "en",
  extra: Omit<Partial<HomeCardBuild>, "context"> & { context?: Partial<HomeCardContext> } = {},
) {
  const { context, ...rest } = extra;
  return buildHomeCard({
    snapshot: value,
    days: value.days,
    settings: value.settings,
    context: { ...CONTEXT, tally: value.streak.doneToday && !value.streak.makeUpPending ? null : CONTEXT.tally, ...context },
    now: afternoon,
    language,
    step: { kind: "review", href: "/flashcards/session" },
    planUnit: "page",
    wirdLeft: false,
    planLeft: null,
    newLinesLeft: 0,
    hasMemorized: true,
    showZayt: false,
    laterAvailable: false,
    hijri: () => null,
    ...rest,
  });
}

function cardTree(
  value: HabitOverview,
  language: "en" | "ar",
  model: ReturnType<typeof homeCard>["model"],
  handlers: Partial<React.ComponentProps<typeof WirdStreakCard>> = {},
) {
  return wrapUi(
    <WirdStreakCard
      model={model}
      overview={value}
      language={language}
      isDark={false}
      s={strings[language]}
      zaytHere
      onDismissGraceNote={jest.fn()}
      onOpenBreak={jest.fn()}
      onDeclineEarnBack={jest.fn(async () => {})}
      onFinishStrong={jest.fn(async () => {})}
      rulesMinimum={{ unit: "pages", pages: 1 }}
      rulesCutoff="12:30 PM"
      {...handlers}
    />,
    language,
  );
}

const renderCard = (
  value: HabitOverview,
  language: "en" | "ar" = "en",
  handlers: Partial<React.ComponentProps<typeof WirdStreakCard>> = {},
  build: Parameters<typeof homeCard>[2] = {},
  now = afternoon,
) => render(cardTree(value, language, homeCard(value, language, { now, ...build }).model, handlers));

const menuItems = (view: ReturnType<typeof renderCard>) => view.UNSAFE_getByType(DropdownMenu).props.items as DropdownMenuItem[];

describe("Home weeks, setup date, notes, and owed moments", () => {
  it("builds first/returning week strips, revision headlines, protected milestone, and month ring parity (2.4, D-36)", async () => {
    const hafiz = { ...overview(run(addDays(TODAY, -1), 4)), settings: { ...overview([]).settings, hafiz: true } };
    expect(homeCard(hafiz, "en", { planLeft: { unit: "pages", pages: 20 } }).model.message.text).toMatch(/20 pages.*minimum/i);
    expect(homeCard(hafiz, "ar", { planLeft: { unit: "ayahs", ayahs: 7 } }).model.message.text).toContain("٧ آيات");
    expect(homeCard(hafiz, "en", { planLeft: null }).model.message.key).not.toBe("home.revision");

    const history = [...run(addDays(TODAY, -4), 2), ...run(TODAY, 1)];
    expect(homeCard(overview(history)).model.week).toMatchObject({
      label: { key: "home.firstweek.strip" },
      kept: [true, true, true, false, false, false, false],
    });
    expect(homeCard(overview(history), "en", { setupDate: addDays(TODAY, -22) }).model.week).toBeNull();

    const prot = homeCard(overview([...run(addDays(TODAY, -2), 1), ...run(addDays(TODAY, -1), 1, "grace"), ...run(TODAY, 1)]), "en", { showZayt: true });
    expect(prot.model.title.text).toBe("Streak: 3 days");
    expect(prot.model.message.text).toBe("A new milestone today.");
    expect(prot.model.zayt?.speech?.text).not.toMatch(/in a row|3 days/);

    const ret = [...run(addDays(TODAY, -24), 10), ...run(addDays(TODAY, -2), 1), ...run(TODAY, 1)];
    expect(homeCard(overview(ret)).model.week).toMatchObject({
      label: { key: "home.return.strip" },
      kept: [true, false, true, false, false, false, false],
    });

    const other = (v: HabitOverview) => monthGoalForSettings({ days: v.days, date: TODAY, settings: v.settings, language: "en", hijri: () => null })!;
    for (const [len, setupDate] of [[8, "2026-11-01"], [12, TODAY]] as const) {
      const base = overview(run(addDays(TODAY, -1), len));
      const v = { ...base, settings: { ...base.settings, setupDate } };
      const goal = other(v);
      expect([goal.count, goal.target]).toEqual([len, 24]);
      expect(homeCard(v).model.month!.line.text).toBe(`This month: ${goal.count} of ${goal.target} wird days.`);
    }

    const store = await openOutboxDatabase();
    try {
      const put = (key: string, updatedAt: string) =>
        store.sql.prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, 'true', ?, NULL)").run(key, updatedAt);
      put("onboarding_completed", "2026-11-13T12:00:00.000Z");
      expect((await readHabitSettings(store.db)).setupDate).toBeNull();
      put("habit_engagement_onboarded", "2026-10-02T12:00:00.000Z");
      expect((await readHabitSettings(store.db)).setupDate).toBe("2026-10-02");
    } finally {
      await store.close();
    }
  });

  it("controls after-miss (GR3 pending hold, rest weekday) and after-first-week notes", () => {
    const noteKeys = (days: HabitDay[], now = afternoon) => {
      const v = overview(days, {}, now);
      return homeCard({ ...v, settings: { ...v.settings, monthGoal: null } }, "en", { now }).model.notes.map((n) => n.key);
    };
    expect(noteKeys([...run(addDays(TODAY, -2), 14), ...run(addDays(TODAY, -1), 1, "grace")])).toContain("home.afterMiss");
    expect(noteKeys(run(addDays(TODAY, -2), 14), morning)).toContain("home.afterMiss");
    expect(noteKeys([...run(addDays(TODAY, -2), 13), ...run(addDays(TODAY, -1), 1, "grace")])).not.toContain("home.afterMiss");
    expect(noteKeys(run(addDays(TODAY, -2), 13), morning)).not.toContain("home.afterMiss");
    expect(noteKeys(run(addDays(TODAY, -1), 15))).not.toContain("home.afterMiss");

    const zaytDays = [...run(addDays(TODAY, -2), 40), ...run(addDays(TODAY, -1), 1, "grace")];
    const zayt = { ...overview(zaytDays), settings: { ...overview(zaytDays).settings, monthGoal: null, showZayt: true } };
    const pending = homeCard(zayt, "en", { showZayt: true, step: null });
    expect(pending.model.notes.map((n) => n.key)).not.toContain("home.grow.2");
    expect(pending.model.firstShown).toEqual([]);
    const filled = homeCard(zayt, "en", { showZayt: true });
    expect(filled.model.notes.map((n) => n.key)).toContain("home.afterMiss");
    expect(filled.model.firstShown).toEqual([`firstMiss.${addDays(TODAY, -1)}`]);
    expect(
      homeCard(zayt, "en", { showZayt: true, step: null, context: { notesSeen: { [`firstMiss.${addDays(TODAY, -1)}`]: addDays(TODAY, -1) } } }).model
        .firstShown,
    ).toEqual(["grow.2"]);
    const keptZayt = { ...overview(run(addDays(TODAY, -1), 40)), settings: { ...overview([]).settings, monthGoal: null, showZayt: true } };
    expect(homeCard(keptZayt, "en", { showZayt: true, step: null }).model.firstShown).toEqual(["grow.2"]);

    const restVal = overview(run(addDays(TODAY, -2), 14), {}, morning);
    const restCard = homeCard(
      {
        ...restVal,
        settings: {
          ...restVal.settings,
          monthGoal: null,
          restWeekdays: { weekdays: [weekdayOf(addDays(TODAY, -1)) as Weekday], from: "2026-01-01", previous: null },
        },
      },
      "en",
      { now: morning },
    );
    expect(restCard.model.notes.map((n) => n.key)).not.toContain("home.afterMiss");

    expect(noteKeys(run(addDays(TODAY, -1), 7))).not.toContain("home.afterFirstWeek");
    expect(noteKeys(run(addDays(TODAY, -1), 8))).toContain("home.afterFirstWeek");
    expect(noteKeys(run(addDays(TODAY, -1), 30))).toContain("home.afterFirstWeek");
    expect(noteKeys(run(addDays(TODAY, -1), 31))).not.toContain("home.afterFirstWeek");
    expect(noteKeys(run(TODAY, 10))).not.toContain("home.afterFirstWeek");
  });

  it.each([
    ["en", "On Wednesday, your streak reached 30 days!"],
    ["ar", "يوم الأربعاء بلغت سلسلتك ٣٠ يومًا!"],
  ] as const)("renders owed milestone, quietCounts (GR3), and owed khatm screen (GR2-02, %s)", (language, title) => {
    const days = [{ localDate: "2026-01-01", status: "done" as const, fullMet: false }, ...run(TODAY, 32)];
    const value = overview(days);
    const start = addDays(TODAY, -31);
    const shown = [celebratedKey(start, 3), celebratedKey(start, 7), celebratedKey(start, 14), celebratedKey("life", 10), GRACE_MOMENT_KEY];
    const weeks = Array.from({ length: 6 }, (_, i) => [fullWeekKey(addDays("2026-10-12", 7 * i)), fullWeekKey(addDays("2026-10-10", 7 * i))]).flat();
    const owedRead = (extra: readonly string[] = [], khatm = false) => ({ owed: { celebrated: new Set([...shown, ...extra]), read: true, khatm } });

    const card = homeCard(value, language, { context: owedRead(weeks) });
    expect(card.model.moment?.card?.title.text).toBe(title);
    expect(card.model.moment?.keys).toContain(celebratedKey(start, 30));
    const v1 = renderCard(value, language, {}, { context: owedRead(weeks) });
    expect(v1.getByTestId("home-moment")).toBeTruthy();
    expect(v1.getByText(title)).toBeTruthy();
    v1.unmount();
    expect(homeCard(value, language, { context: owedRead([...weeks, celebratedKey(start, 30)]) }).model.moment).toBeNull();
    expect(homeCard(value, language, { context: { owed: { celebrated: new Set(), read: false, khatm: false } } }).model.moment).toBeNull();

    const zayt = { ...value, settings: { ...value.settings, showZayt: true } };
    const quiet = homeCard(zayt, language, { context: owedRead(weeks), showZayt: true });
    expect(quiet.model.quietCounts).toBe(true);
    expect(quiet.model.lifetime).toBeNull();
    expect(quiet.model.notes.filter((n) => n.key.startsWith("home.grow."))).toEqual([]);
    const plain = homeCard(zayt, language, { context: owedRead([...weeks, celebratedKey(start, 30)]), showZayt: true });
    expect(plain.model.quietCounts).toBe(false);
    expect(plain.model.lifetime).not.toBeNull();
    const v2 = renderCard(zayt, language, {}, { context: owedRead(weeks), showZayt: true });
    expect(v2.getByTestId("home-moment")).toBeTruthy();
    expect(v2.queryByText(plain.model.lifetime!.text)).toBeNull();
    v2.unmount();
    expect(
      homeCard(zayt, language, { context: owedRead([...weeks, celebratedKey(start, 30)]), showZayt: true, momentOnScreen: true }).model.lifetime,
    ).toBeNull();

    const all = [...weeks, celebratedKey(start, 30)];
    const v3 = renderCard(value, language, {}, { context: owedRead(all, true) });
    expect(v3.getByTestId("khatm-moment")).toBeTruthy();
    expect(v3.getByText(strings[language]["se.khatm.memorized"])).toBeTruthy();
    expect(v3.getByTestId("session-khatm-dua")).toBeTruthy();
    expect(v3.queryByTestId("home-moment")).toBeNull();
    fireEvent.press(v3.getByText(strings[language]["se.khatm.done"]));
    expect(v3.queryByTestId("khatm-moment")).toBeNull();
    const evening = homeCard(value, language, { now: at(19 * 60), context: owedRead(all, true) });
    expect(evening.model.moment?.khatm).toBeTruthy();
    v3.rerender(cardTree(value, language, evening.model));
    expect(v3.queryByTestId("khatm-moment")).toBeNull();
    v3.unmount();
  });
});

describe("WirdStreakCard and Home streak card model (WP-06, WP-07, WP-21)", () => {
  const s = strings.en;
  const twelve = run(addDays(TODAY, -1), 12);
  const doneToday = (fullMet = false): HabitDay[] => [...twelve, { localDate: TODAY, status: "done", fullMet }];
  const cardAt = (days: HabitDay[], minutes: number, extra: Parameters<typeof homeCard>[2] = {}) =>
    homeCard(overview(days, {}, at(minutes)), "en", { now: at(minutes), showZayt: true, ...extra });
  it("changes the expression at noon and evening without rerolling the speech slot", () => {
    const cards = [11 * 60 + 59, 12 * 60, 18 * 60].map((minutes) => cardAt(twelve, minutes).model.zayt!);
    expect(cards.map(({ art }) => art)).toEqual(["hopeful", "curious", "focused"]);
    expect(new Set(cards.map(({ slot }) => slot)).size).toBe(1);
  });

  it("keeps deadline expressions out of quiet, protected and already counted days", () => {
    const days = run(addDays(TODAY, -1), 2);
    const settings = overview(days).settings;
    const late = 22 * 60 + 30;
    const urgent = cardAt(days, late).model.zayt!;
    expect(urgent.art).toBe("panicked");
    const quiet = cardAt(days, late, { context: { showDeadline: false } }).model.zayt!;
    expect(quiet.art).not.toBe("panicked");
    expect(quiet.slot).toBe(urgent.slot);
    expect(quiet.speech).toEqual(urgent.speech);
    for (const choice of [{ calmEvenings: true }, { showStreak: false }, { profile: "child" as const }]) {
      const card = cardAt(days, late, { settings: { ...settings, ...choice } });
      expect(["worried", "anxious", "panicked", "wistful", "startled", "flustered"]).not.toContain(card.model.zayt?.art);
    }
    const protectedDay = cardAt(twelve, late, { context: { storedEvening: "graceStake" } });
    expect(protectedDay.model.zayt?.art).toBe("focused");
    const counted = cardAt([...days, ...run(TODAY, 1)], late);
    expect(["content", "milestone"]).toContain(counted.model.zayt?.art);
    expect(cardAt(days, late, { showZayt: false }).model.zayt).toBeNull();
  });

  const preds = (key: string) => (COPY_META as Readonly<Record<string, CopyMeta>>)[key]?.preds ?? [];
  const planned = (value: HabitOverview, extra: Partial<HabitOverview["settings"]> = {}): HabitOverview => ({
    ...value,
    settings: { ...value.settings, hasPlan: true, ...extra },
  });

  it.each([
    ["en", "Today's wird is open.", "Today's step: 7 new lines.", "Or any 1 page or 5 minutes", "Minimum: 1 page or 5 minutes"],
    ["ar", "وِرد اليوم مفتوح.", "خطوة اليوم: ٧ أسطر جديدة.", "ويكفي كذلك صفحة واحدة أو ٥ دقائق", "الحد الأدنى: صفحة واحدة أو ٥ دقائق"],
  ] as const)("handles resolver loading, step alternative, and make-up/earn-back minimum (GR3, %s)", (language, open, step, other, minimum) => {
    const empty = overview([]);
    const value = { ...empty, settings: { ...empty.settings, hasPlan: true } };
    const newUser = { newLinesLeft: 7, hasMemorized: false } as const;
    const loading = homeCard(value, language, { ...newUser, step: null });
    expect(loading.model.message.text).toBe(open);
    expect(loading.model.message.text).not.toMatch(/[0-9٠-٩]/);
    const view = render(cardTree(value, language, loading.model));
    expect(view.getByText(open)).toBeTruthy();
    expect(view.getByText(minimum)).toBeTruthy();
    const ready = homeCard(value, language, { ...newUser, step: { kind: "memorize", href: "/hifz/memorize" } });
    expect(ready.model.minimumOther).toBe(true);
    view.rerender(cardTree(value, language, ready.model));
    expect(view.getByText(step)).toBeTruthy();
    expect(view.getByText(other)).toBeTruthy();
    expect(view.queryByText(minimum)).toBeNull();
    view.unmount();
    expect(homeCard(overview(twelve), language).model.minimumOther).toBe(false);

    const memorize = { step: { kind: "memorize", href: "/hifz/memorize" }, ...newUser } as const;
    const makeUp = overview(run(addDays(TODAY, -2), 5), {}, morning);
    const mCard = homeCard(makeUp, language, { ...memorize, now: morning });
    expect([mCard.model.dayState, mCard.model.showMinimum, mCard.model.minimumOther]).toEqual(["DAY-MAKEUP", true, false]);
    const v2 = render(cardTree(makeUp, language, mCard.model));
    expect(v2.getByText(minimum)).toBeTruthy();
    expect(v2.queryByText(strings[language].habitMinimumOr.replace(/\{\{.*/, ""), { exact: false })).toBeNull();
    v2.unmount();
    const ebCard = homeCard(overview(run(addDays(TODAY, -3), 9)), language, memorize);
    expect([ebCard.model.dayState, ebCard.model.showMinimum, ebCard.model.minimumOther]).toEqual(["DAY-EARNBACK", true, false]);
  });

  it("renders streak states, pending stake/make-up, rest day (WIRD-12), grace notes (GR1-03), and Arabic nouns", () => {
    const evening = at(21 * 60 + 30);
    const open40 = overview(run(addDays(TODAY, -1), 40), {}, evening);
    expect(homeCard(open40, "en", { now: evening, step: null }).model.message.key).toBe("home.open.pending");
    expect(homeCard(open40, "en", { now: evening }).model.message.key).toMatch(/^home\.open\.(graceStake|evening)$/);
    const mu40 = overview(run(addDays(TODAY, -2), 40), {}, morning);
    expect(homeCard(mu40, "en", { now: morning, step: null }).model.message.text).not.toMatch(/page|minute/);
    expect(homeCard(mu40, "en", { now: morning }).model.message.key).toMatch(/^home\.makeup/);

    const alive = renderCard(overview(twelve));
    expect(alive.getByText("Streak: 12 days")).toBeTruthy();
    expect(alive.getByText("Keep your streak going today: 1 page.")).toBeTruthy();
    expect(alive.getByText("Minimum: 1 page or 5 minutes")).toBeTruthy();
    alive.unmount();

    const muView = renderCard(overview(run(addDays(TODAY, -2), 5), {}, morning), "en", {}, {}, morning);
    expect(muView.getByText(/^Yesterday('s wird)? (still )?counts until/)).toBeTruthy();
    expect(muView.getByText("Streak: 5 days")).toBeTruthy();
    muView.unmount();

    const ebView = renderCard(overview([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)]));
    expect(ebView.getByText("Your streak of 9 days is on hold. The full wird today and tomorrow.")).toBeTruthy();
    expect(ebView.getByText(s["home.earnback.fresh"])).toBeTruthy();
    ebView.unmount();

    const recovering = overview([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)]);
    const hidden = { ...recovering, settings: { ...recovering.settings, showStreak: false } };
    expect(homeCard(hidden, "en", { wirdLeft: true, planLeft: { unit: "pages", pages: 2 } }).model.message.key).toBe("home.kept");
    expect(homeCard(hidden, "ar", { wirdLeft: true }).model.message.key).toBe("habitMinimumMet");
    const fresh = renderCard(overview(run(addDays(TODAY, -3), 4)));
    expect(fresh.getByText("A new streak starts today. All it takes: 1 page.")).toBeTruthy();
    expect(fresh.queryByText(/Best streak/)).toBeNull();
    fresh.unmount();

    const rest = { weekdays: [5 as const], from: "2026-11-01", previous: null };
    const restOv = (days: HabitDay[]) => {
      const snap = buildHabitSnapshot({ days, today: TODAY, now: afternoon, makeUpCutoff: makeUpCutoffFor(addDays(TODAY, -1)), pause: null, goal: null, rest });
      const base = overview(days, { ...snap });
      return { ...base, settings: { ...base.settings, restWeekdays: rest } };
    };
    const kept = renderCard(restOv([...run(addDays(TODAY, -1), 6), { localDate: TODAY, status: "paused", fullMet: false }]));
    expect(kept.getByText(s["home.restDay"])).toBeTruthy();
    expect(kept.queryByText(/Minimum:/)).toBeNull();
    kept.unmount();
    const after = renderCard(restOv(run(addDays(TODAY, -3), 2)));
    expect(after.getByText(s.habitRestDayPlain)).toBeTruthy();
    after.unmount();
    const arRest = renderCard(restOv([...run(addDays(TODAY, -1), 6)]), "ar");
    expect(arRest.getByText(strings.ar["home.restDay"])).toBeTruthy();
    arRest.unmount();

    const onDismissGraceNote = jest.fn();
    const onOpenBreak = jest.fn();
    const graceAfter = (len: number) => [...run(addDays(TODAY, -2), len), { localDate: addDays(TODAY, -1), status: "grace" as const, fullMet: false }];
    const gView = renderCard(overview(graceAfter(9)), "en", { onDismissGraceNote, onOpenBreak });
    expect(gView.getByText("A grace day covered yesterday.")).toBeTruthy();
    expect(gView.queryByText(/Grace days left/)).toBeNull();
    fireEvent.press(gView.getByLabelText(s.habitDismiss));
    expect(onDismissGraceNote).toHaveBeenCalledTimes(1);
    fireEvent.press(gView.getByText(s.habitTakeBreak));
    expect(onOpenBreak).toHaveBeenCalledTimes(1);
    gView.unmount();
    const dismissed = renderCard(overview(graceAfter(9)), "en", {}, { graceNoteDismissed: true });
    expect(dismissed.queryByText(/A grace day covered yesterday/)).toBeNull();
    dismissed.unmount();

    const graceNotes = (len: number, lang: "en" | "ar" = "en") =>
      homeCard(overview(graceAfter(len)), lang).model.notes.filter((n) => n.id === "grace.used").map((n) => n.text);
    expect(graceNotes(9)).toEqual(["A grace day covered yesterday."]);
    expect(graceNotes(9, "ar")).toEqual(["سدّ يوم سماح مكان الأمس."]);
    expect(graceNotes(30)).toEqual([expect.stringMatching(/^A grace day covered yesterday\. Grace days left: [1-9]\d*\.$/)]);

    const ar1 = renderCard(overview(twelve), "ar");
    expect(ar1.getByText("السلسلة: ١٢ يومًا")).toBeTruthy();
    ar1.unmount();
    const ar2 = renderCard(overview(run(addDays(TODAY, -3), 12)), "ar");
    expect(ar2.getByText(/سلسلتك التي بلغت ١٢ يومًا معلّقة\./)).toBeTruthy();
    ar2.unmount();
    const ar3 = renderCard(overview(run(addDays(TODAY, -3), 5)), "ar");
    expect(ar3.getByText(/تبدأ اليوم سلسلة جديدة/)).toBeTruthy();
    ar3.unmount();
  });

  it("builds seasonal landmarks (Muharram, Dhul-Hijjah, Ramadan, Eid), identity (LS-4), deadlines, calm/child, covered days, Zayt speech, month ring, Later, and growth", () => {
    const notesOf = (card: ReturnType<typeof homeCard>) => card.model.notes.map((n) => n.text);
    const val15 = overview(twelve, {}, afternoon);
    const newYear = (d: string) => (d === addDays(TODAY, 1) ? { year: 1449, month: 1, day: 1 } : { year: 1448, month: 12, day: 29 });
    expect(homeCard(val15, "en", { now: afternoon, hijri: newYear }).model.notes.map((n) => n.key)).not.toContain("home.landmark.muharram");
    const adj = { ...val15, settings: { ...val15.settings, hijriOffset: 1 } };
    expect(homeCard(adj, "en", { now: afternoon, hijri: newYear }).model.notes.find((n) => n.key === "home.landmark.muharram")?.text).toBe("A new Hijri year starts today.");
    expect(homeCard(adj, "ar", { now: morning, hijri: newYear }).model.notes.find((n) => n.key === "home.landmark.muharram")?.text).toBe("يبدأ اليوم عام هجري جديد.");

    const hijri = (month: number, day: number) => () => ({ year: 1448, month, day });
    for (const mins of [9 * 60, 15 * 60]) {
      expect(notesOf(homeCard(overview(twelve, {}, at(mins)), "en", { now: at(mins), hijri: hijri(12, 4) }))).toContain(
        "The first ten days of Dhul-Hijjah. A good stretch for your wird, as it is or a little more.",
      );
    }
    expect(notesOf(homeCard(overview(twelve, {}, morning), "ar", { now: morning, hijri: hijri(12, 4) }))).toContain(
      "العشر الأوائل من ذي الحجة. أيام طيبة لوِردك، كما هو أو أكثر قليلًا.",
    );
    expect(notesOf(homeCard(overview(twelve, {}, morning), "en", { now: morning, hijri: hijri(12, 11) })).join(" ")).not.toMatch(/Dhul-Hijjah/);
    const lastTen = "The last ten nights. Your wird as it is, or a little more if you can.";
    expect(notesOf(homeCard(overview(twelve, {}, at(22 * 60)), "en", { now: at(22 * 60), hijri: hijri(9, 25) }))).toContain(lastTen);
    expect(notesOf(homeCard(overview(twelve, {}, at(10 * 60)), "en", { now: at(10 * 60), hijri: hijri(9, 25) }))).not.toContain(lastTen);

    const plan = { year: 1448, pages: 5 };
    expect(notesOf(homeCard(overview(twelve, {}, morning), "en", { now: morning, hijri: hijri(9, 7), context: { ramadanPlan: plan } }))).toContain(
      "Ramadan plan, day 7 of the month: 5 pages a day.",
    );
    expect(notesOf(homeCard(overview(twelve, {}, morning), "ar", { now: morning, hijri: hijri(9, 7), context: { ramadanPlan: plan } }))).toContain(
      "خطة رمضان، اليوم ٧ من الشهر، و٥ صفحات كل يوم.",
    );
    expect(notesOf(homeCard(overview(twelve, {}, morning), "en", { now: morning, hijri: hijri(9, 20) }))).not.toContain(lastTen);
    expect(notesOf(homeCard(overview(twelve, {}, at(22 * 60)), "en", { now: at(22 * 60), hijri: hijri(9, 20) }))).toContain(lastTen);

    const eid = hijri(10, 1);
    const eidLine = "Eid mubarak, and enjoy the day. A wird today can be as small as 1 page, if you'd like.";
    const eidOpen = homeCard(overview(twelve, {}, morning), "en", { now: morning, hijri: eid });
    expect(notesOf(eidOpen)).toContain(eidLine);
    expect(notesOf(eidOpen).join(" ")).not.toMatch(/streak/i);
    expect(notesOf(homeCard(overview(twelve, {}, morning), "ar", { now: morning, hijri: eid }))).toContain(
      "عيد مبارك، وطاب يومك. وإن أردت وِردًا اليوم فيكفي صفحة واحدة.",
    );
    expect(notesOf(homeCard(overview(doneToday(), {}, morning), "en", { now: morning, hijri: eid }))).not.toContain(eidLine);
    const hidEid = overview(twelve, {}, morning);
    expect(notesOf(homeCard({ ...hidEid, settings: { ...hidEid.settings, showStreak: false } }, "en", { now: morning, hijri: eid }))).toContain(eidLine);

    const steady = run(addDays(TODAY, -1), 70);
    const idFirst = homeCard(overview(steady, {}, morning), "en", { now: morning });
    expect(idFirst.lifecycle).toBe("LS-4");
    expect(idFirst.model.notes.find((n) => n.key === "home.identity")).toMatchObject({ once: true, text: "Your wird is part of your days now." });
    expect(idFirst.model.firstShown).toContain("identity");
    expect(homeCard(overview(steady, {}, morning), "en", { now: morning, context: { notesSeen: { identity: addDays(TODAY, -3) } } }).model.notes.map((n) => n.key)).not.toContain("home.identity");
    expect(homeCard(overview(twelve, {}, morning), "en", { now: morning }).lifecycle).toBe("LS-3");

    const day = cardAt(twelve, 15 * 60);
    expect(day.model.message.text).toBe("Keep your streak going today: 1 page.");
    expect(day.model.zayt).toMatchObject({ pose: "warm", mood: "warm" });
    const stake = cardAt(twelve, 21 * 60 + 30, { context: { storedEvening: "graceStake" } });
    expect(stake.view.evening).toBe("graceStake");
    expect(stake.model.message.text).toBe("Do 1 page tonight to keep your grace day, or 2 pages before 12:30 PM tomorrow.");
    expect(stake.model.zayt).toMatchObject({ pose: "eager", mood: "eager" });
    expect(stake.model.zayt!.speech!.key).toMatch(/^home\.z\.eager/);
    const otherEv = cardAt(twelve, 21 * 60 + 30, { context: { storedEvening: "gain" } });
    expect(otherEv.model.message.text).toBe("Keep your streak going today: 1 page.");
    expect(otherEv.model.zayt).toMatchObject({ pose: "warm", mood: "warm" });
    expect(otherEv.model.zayt!.speech!.key).not.toMatch(/eager/);
    const bed = cardAt(twelve, 23 * 60 + 30);
    expect(bed.model.message.text).toBe("Bedtime. Today's wird can still be made up tomorrow until 12:30 PM, along with tomorrow's.");
    expect(bed.model.zayt).toMatchObject({ pose: "sit", mood: "rest" });
    expect(bed.model.zayt!.speech!.key).toMatch(/^home\.z\.rest/);

    const lrBase = overview(twelve, {}, at(21 * 60 + 30));
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: TODAY, previous: DEFAULT_WIRD_MINIMUM };
    expect(
      homeCard({ ...lrBase, settings: { ...lrBase.settings, minimum: lighter.minimum, storedMinimum: DEFAULT_WIRD_MINIMUM, lighter } }, "en", {
        now: at(21 * 60 + 30),
        showZayt: true,
        context: { storedEvening: "graceStake" },
      }).model.message.text,
    ).toBe("Do half a page tonight to keep your grace day, or 2 pages before 12:30 PM tomorrow.");

    const childEv = cardAt(twelve, 21 * 60 + 30, { context: { storedEvening: "graceStake" }, settings: { ...overview(twelve).settings, profile: "child" } });
    expect([childEv.view.evening, childEv.model.zayt!.pose]).toEqual(["calm", "warm"]);
    expect(cardAt(twelve, 22 * 60 + 30, { context: { storedEvening: "calm" }, settings: { ...overview(twelve).settings, calmEvenings: true } }).model.zayt!.pose).toBe("warm");

    expect(cardAt(doneToday(), 15 * 60, { wirdLeft: true, planLeft: { unit: "pages", pages: 3 } }).model.message.text).toBe("Today counts. Left in today's plan: 3 pages.");
    const done = cardAt(doneToday(), 15 * 60);
    expect(done.model.message.text).toBe("Today's wird is done.");
    expect(done.model.zayt).toMatchObject({ pose: "done", mood: "celebrate", height: 40 });
    expect(done.model.notes.map((n) => n.text)).toContain("Tomorrow your streak can reach 14 days.");
    expect(cardAt(doneToday(true), 15 * 60).model.message.text).toBe("Today's full wird is done.");

    const fourteen = [...run(addDays(TODAY, -1), 13), { localDate: TODAY, status: "done" as const, fullMet: false }];
    const ms = cardAt(fourteen, 15 * 60);
    expect([ms.model.title.text, ms.model.message.text]).toEqual(["Streak: 14 days", "A new milestone today."]);
    expect(ms.model.zayt).toMatchObject({ pose: "milestone", height: 56 });
    for (const lang of ["en", "ar"] as const) {
      for (const stored of [null, "home.z.milestone1", "home.z.milestone4"]) {
        const c = homeCard(overview(fourteen, {}, afternoon), lang, {
          now: afternoon,
          showZayt: true,
          context: { todaySpeech: stored ? { "DAY-DONE|milestone|milestone": stored } : {} },
        });
        expect(c.model.zayt?.speech).not.toBeNull();
        expect([c.model.title.text, c.model.message.text, c.model.zayt?.speech?.text ?? ""].filter((t) => t.includes(lang === "en" ? "14" : "١٤"))).toHaveLength(1);
      }
    }

    const ebZ = cardAt([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)], 15 * 60);
    expect(ebZ.model.dayState).toBe("DAY-EARNBACK");
    expect(ebZ.model.zayt).toMatchObject({ pose: "done", mood: "celebrate" });
    expect(ebZ.model.earnBack).toMatchObject({ done: 1, need: 3 });
    expect(ebZ.model.earnBack!.freshDone.text).toBe("New streak started. Your wird days stay: 10.");

    const { slot, speech } = day.model.zayt!;
    const key = speech!.key;
    expect(cardAt(twelve, 15 * 60, { context: { recentSpeech: [{ key, date: addDays(TODAY, -3) }] } }).model.zayt!.speech!.key).not.toBe(key);
    expect(cardAt(twelve, 15 * 60, { context: { recentSpeech: [{ key, date: addDays(TODAY, -3) }], todaySpeech: { [slot]: key } } }).model.zayt!.speech!.key).toBe(key);
    const amDrop = cardAt(twelve, 15 * 60, { context: { todaySpeech: { [slot]: "home.z.open1" } } });
    expect(preds(amDrop.model.zayt!.speech!.key).filter((p) => p === "am" || p === "pm")).toEqual([]);
    expect(cardAt(twelve, 15 * 60, { showZayt: false }).model.zayt).toBeNull();

    const sparse = [...run(addDays(TODAY, -10), 2), ...run(addDays(TODAY, -2), 2)];
    const setupDate = addDays(TODAY, -25);
    const offered = cardAt(sparse, 15 * 60, { setupDate });
    const month = offered.model.month!;
    expect(month.progress).toBeNull();
    expect(month.line.text).toBe("This month: 4 wird days.");
    expect(month.finish).toMatchObject({ k: 15, m: 18 });
    expect(month.finish!.question.text).toBe("Finish strong: 15 of the last 18 days?");
    const finId = `month.finish:${month.id}`;
    expect(offered.model.firstShown).toContain(finId);
    const sameDay = cardAt(sparse, 15 * 60, { setupDate, context: { notesSeen: { [finId]: TODAY, "month.intro": TODAY } } });
    expect(sameDay.model.month!.finish).not.toBeNull();
    expect(sameDay.model.firstShown).not.toContain(finId);
    const nextDay = cardAt(sparse, 15 * 60, { setupDate, context: { notesSeen: { [finId]: addDays(TODAY, -1) } } });
    expect(nextDay.model.month!.finish).toBeNull();
    expect(nextDay.model.month!.line.text).toBe("This month: 4 wird days.");

    const acc = cardAt(sparse, 15 * 60, { setupDate, context: { finishChoice: { month: month.id, from: TODAY, k: 15, m: 18, accepted: true } } });
    expect(acc.model.month!.finish).toBeNull();
    expect(acc.model.month!.caption!.text).toBe("Finish strong: 0 of 15.");
    expect(cardAt(sparse, 15 * 60, { setupDate, context: { finishChoice: { month: month.id, from: TODAY, k: 15, m: 18, accepted: false } } }).model.month!.finish).toBeNull();
    expect(cardAt(sparse, 15 * 60, { setupDate, settings: { ...overview(sparse).settings, monthGoal: null } }).model.month).toBeNull();
    expect(cardAt(sparse, 15 * 60).model.month).toBeNull();

    const back = cardAt([...run(addDays(TODAY, -12), 2), ...run(addDays(TODAY, -1), 1)], 15 * 60, { setupDate });
    expect([back.lifecycle, back.model.month!.progress, back.model.month!.finish]).toEqual(["LS-9", null, null]);
    expect(back.model.firstShown.some((id) => id.startsWith("month.finish"))).toBe(false);
    const away = cardAt(run(addDays(TODAY, -11), 2), 15 * 60, { setupDate });
    expect([away.lifecycle, away.model.month?.finish ?? null]).toEqual(["LS-6", null]);

    const one = [{ localDate: "2026-11-01", status: "done" as const, fullMet: false }];
    expect(cardAt(one, 15 * 60, { setupDate }).model.month!.line.text).toBe("This month: 1 wird day.");
    expect(homeCard(overview(one, {}, afternoon), "ar", { now: afternoon, setupDate }).model.month!.line.text).toBe("أيام الوِرد هذا الشهر: ١.");

    const muMonth = cardAt(run(addDays(TODAY, -2), 5), 10 * 60, { setupDate });
    expect(muMonth.model.dayState).toBe("DAY-MAKEUP");
    expect(muMonth.model.month!.line.text).toBe("This month: 5 of 24 wird days.");
    expect(muMonth.model.month!.progress).not.toBeNull();
    expect(muMonth.view.facts.monthGoal).toMatchObject({ stillPossible: true });

    const later = cardAt(twelve, 15 * 60, { laterAvailable: true, context: { laterUsed: false } });
    expect(later.model.later!.label.text).toBe(`Later, at ${formatClockTime(at(17 * 60), "en")}`);
    expect(later.model.later!.done.text).toBe(`Reminder moved to ${formatClockTime(at(17 * 60), "en")}.`);
    expect(cardAt(twelve, 15 * 60, { laterAvailable: false, context: { laterUsed: false } }).model.later).toBeNull();
    expect(cardAt(twelve, 15 * 60, { laterAvailable: true, context: { laterUsed: true } }).model.later).toBeNull();
    expect(cardAt(twelve, 21 * 60 + 30, { laterAvailable: true, context: { laterUsed: false } }).model.later).toBeNull();
    expect(cardAt(doneToday(), 15 * 60, { laterAvailable: true, context: { laterUsed: false } }).model.later).toBeNull();

    const fresh400 = cardAt(run(addDays(TODAY, -1), 400), 15 * 60);
    expect(fresh400.model.firstShown).toEqual(["longStreak", "month.intro"]);
    expect(fresh400.model.notes.some((n) => n.key === "home.grow.5")).toBe(false);
    const seen = { longStreak: addDays(TODAY, -1), "month.intro": addDays(TODAY, -1) };
    const later400 = cardAt(run(addDays(TODAY, -1), 400), 15 * 60, { context: { notesSeen: seen } });
    expect(later400.model.notes.map((n) => n.key)).toEqual(["home.grow.5.since"]);
    expect(later400.model.notes[0].text).toBe("400 wird days so far. I can do a cartwheel. I'm as surprised as you.");
    expect(later400.model.month!.caption).toBeNull();

    const growth = (d: number, lang: "en" | "ar" = "en") =>
      homeCard(overview(run(addDays(TODAY, -1), d), {}, afternoon), lang, { now: afternoon, showZayt: true, context: { notesSeen: seen } })
        .model.notes.find((i) => i.key.startsWith("home.grow"));
    expect(growth(34)).toMatchObject({ key: "home.grow.1.since", text: "34 wird days so far. I've put up a little shelf." });
    expect(growth(34, "ar")?.text).toBe("أيام الوِرد حتى الآن: ٣٤، وقد ثبّتُّ رفًّا صغيرًا.");
    expect(growth(10)).toMatchObject({ key: "home.grow.1", text: expect.stringMatching(/^Ten wird days/) });
    expect(growth(40)?.key).toBe("home.grow.2");
    expect([growth(11)?.key, growth(12)?.key]).toEqual(["home.grow.1.since", "home.grow.1.since"]);
    expect(growth(16)).toMatchObject({ key: "home.grow.1.since", text: "16 wird days so far. I've put up a little shelf." });
    expect(growth(46)).toMatchObject({ key: "home.grow.2.since", text: expect.stringMatching(/^46 wird days so far/) });
    expect(growth(150)?.key).toBe("home.grow.3.since");

    const arOpen = homeCard(overview(twelve), "ar", { showZayt: true });
    expect([arOpen.model.title.text, arOpen.model.message.text, arOpen.model.month!.line.text]).toEqual([
      "السلسلة: ١٢ يومًا",
      "اليوم يكفي صفحة واحدة لتستمر سلسلتك.",
      "أيام الوِرد هذا الشهر: ١٢ من ٢٤.",
    ]);
  });

  it("renders Zayt scene props without remounting (5.9, H1) and handles interactive menus, rules, finish strong, off-app, and links", async () => {
    const seen = { longStreak: addDays(TODAY, -1), "month.intro": addDays(TODAY, -1) };
    const propIds = (view: ReturnType<typeof renderCard>) =>
      view.UNSAFE_root
        .findAll((n) => typeof n.props.testID === "string" && n.props.testID.startsWith("zayt-prop-") && typeof n.type === "string")
        .map((n) => n.props.testID);
    for (const [days, lang, showZayt, expected] of [
      [9, "en", true, []],
      [10, "en", true, ["zayt-prop-1"]],
      [46, "ar", true, ["zayt-prop-2"]],
      [1600, "en", true, ["zayt-prop-8"]],
      [46, "en", false, []],
    ] as const) {
      const v = renderCard(overview(run(addDays(TODAY, -1), days), {}, afternoon), lang, {}, { showZayt, context: { notesSeen: seen } }, afternoon);
      expect(propIds(v)).toEqual(expected);
      v.unmount();
    }

    const before = overview(run(addDays(TODAY, -1), 9), {}, afternoon);
    const after = overview(run(TODAY, 10), {}, afternoon);
    const build = { now: afternoon, showZayt: true, context: { notesSeen: seen } };
    const propView = render(cardTree(before, "en", homeCard(before, "en", build).model));
    const slot = () => propView.UNSAFE_root.findAll((n) => n.props.testID === "zayt-poster-layer" && typeof n.type === "string")[0];
    const first = slot();
    propView.rerender(cardTree(after, "en", homeCard(after, "en", build).model));
    expect(propIds(propView)).toEqual(["zayt-prop-1"]);
    expect(slot()).toBe(first);
    propView.unmount();

    expect(strings.en["home.grow.more"]).not.toMatch(/blossom|each|every/i);
    expect(strings.ar["home.grow.more"]).not.toMatch(/لكل|كل احتفال/);
    expect(zaytMoment("A07", undefined, 10).sparkle).toBe(zaytMoment("A15", undefined, 10).sparkle);

    const onLater = jest.fn(async () => true);
    const onToast = jest.fn();
    const lv = renderCard(overview(twelve), "en", { onLater, onToast }, { laterAvailable: true, context: { laterUsed: false } });
    expect(menuItems(lv).map((i) => i.key)).toEqual(["later", "info"]);
    expect(menuItems(lv)[0].label).toMatch(/^Later, at /);
    await act(async () => {
      await menuItems(lv)[0].onPress();
    });
    await waitFor(() => expect(onLater).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/^Reminder moved to /)));
    lv.unmount();

    const onDeclineEarnBack = jest.fn(async () => {});
    const eb = renderCard(overview([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)]), "en", { onDeclineEarnBack, onToast });
    fireEvent.press(eb.getByText(s["home.earnback.fresh"]));
    await waitFor(() => expect(onDeclineEarnBack).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith("New streak started. Your wird days stay: 10."));
    eb.unmount();

    const rules = renderCard(planned(overview(twelve)));
    expect(menuItems(rules).map((i) => i.key)).toEqual(["info"]);
    await act(async () => {
      await menuItems(rules)[0].onPress();
    });
    expect(await rules.findByText("A day counts when you do 1 page. More is welcome, never needed.")).toBeTruthy();
    expect(rules.queryByText(/grace day and earn one every 7/)).toBeNull();
    fireEvent.press(rules.getByText(s["rules.more"]));
    expect(rules.getByText(/grace day and earn one every 7/)).toBeTruthy();
    expect(rules.getByText(s["up.rules"])).toBeTruthy();
    expect(rules.getByText(s["rules.offapp"])).toBeTruthy();
    expect(rules.getByText(s["rules.hide"])).toBeTruthy();
    rules.unmount();

    const ruleKeys = (oldRun: boolean) =>
      streakRuleLines({ language: "en", minimum: { unit: "pages", pages: 1 }, cutoff: "12:30 PM", oldRun }, false).map((l) => l.key);
    expect(ruleKeys(true)).toEqual(["rules.minimum", "rules.streak", "up.rules", "rules.makeup", "rules.lifetime", "rules.why"]);
    expect(ruleKeys(false)).not.toContain("up.rules");
    const newer = renderCard(overview(twelve, { settings: { ...overview(twelve).settings, rules: { from: "2026-01-01", oldRulesThrough: null } } }));
    await act(async () => {
      await menuItems(newer)[0].onPress();
    });
    expect(await newer.findByText("A day counts when you do 1 page. More is welcome, never needed.")).toBeTruthy();
    expect(newer.queryByText(s["up.rules"])).toBeNull();
    newer.unmount();

    const onFinishStrong = jest.fn(async () => {});
    const sparse = [...run(addDays(TODAY, -10), 2), ...run(addDays(TODAY, -2), 2)];
    const fin = renderCard(overview(sparse), "ar", { onFinishStrong }, { setupDate: addDays(TODAY, -25) });
    fireEvent.press(fin.getByText(strings.ar["home.month.finishNo"]));
    await waitFor(() => expect(onFinishStrong).toHaveBeenCalledWith(false));
    fin.unmount();

    // Off-app entry & Show streak (WP-07)
    const muPlan = planned(overview(run(addDays(TODAY, -2), 5), {}, morning));
    const oaEn = homeCard(muPlan, "en", { now: morning, context: { listener: "Ustadh Ahmad" } }).model.offApp!;
    expect([oaEn.today?.text, oaEn.listener?.text, oaEn.done.text, oaEn.undo.text]).toEqual([
      "I did my wird away from Hafiz",
      "I recited to \u2068Ustadh Ahmad\u2069",
      "Added. It counts like any wird day.",
      "Undo",
    ]);
    expect(oaEn.yesterday?.text).toMatch(/^For yesterday \(until .+\)$/);
    const oaAr = homeCard(muPlan, "ar", { now: morning }).model.offApp!;
    expect([oaAr.today?.text, oaAr.listener, oaAr.done.text]).toEqual(["أدّيت وِردي خارج حافظ", null, "أُضيف، ويُحتسب كأي يوم وِرد."]);
    expect(oaAr.yesterday?.text).toMatch(/^عن يوم أمس \(حتى .+\)$/);

    const doneMu = planned(overview([...run(addDays(TODAY, -2), 5), ...run(TODAY, 1)], {}, morning));
    expect(doneMu.streak.makeUpPending).toBe(true);
    expect(homeCard(doneMu, "en", { now: morning }).model.offApp!.today).toBeNull();
    expect(homeCard(doneMu, "en", { now: morning }).model.offApp!.yesterday?.text).toMatch(/^I did my wird away from Hafiz: for yesterday \(until .+\)$/);
    expect(homeCard(planned(overview(twelve)), "en", { offAppStaged: TODAY }).model.offApp).toBeNull();
    expect(homeCard(overview(twelve), "en").model.offApp).toBeNull();
    expect(homeCard(planned(overview(run(TODAY, 4))), "en").model.offApp).toBeNull();

    const onOffApp = jest.fn();
    const oaMenu = renderCard(planned(overview(twelve)), "en", { onOffApp }, { context: { listener: "Mom" } });
    expect(menuItems(oaMenu).map((i) => i.key)).toEqual(["offapp", "listener", "info"]);
    await act(async () => {
      await menuItems(oaMenu)[0].onPress();
    });
    await act(async () => {
      await menuItems(oaMenu)[1].onPress();
    });
    expect(onOffApp.mock.calls).toEqual([["today", false], ["today", true]]);
    oaMenu.unmount();

    const hidden = planned(overview(twelve, { goal: { target: 30, done: 12, reached: false } as HabitOverview["goal"] }), { showStreak: false });
    const hEn = renderCard(hidden);
    expect(hEn.getByText("12 wird days")).toBeTruthy();
    expect(hEn.queryByText(/Streak: /)).toBeNull();
    expect(hEn.queryByText(/12 of 30/)).toBeNull();
    hEn.unmount();
    const hAr = renderCard(hidden, "ar");
    expect(hAr.getByText("أيام الوِرد: ١٢")).toBeTruthy();
    hAr.unmount();

    // Links on Home card (WP-21)
    const links = {
      links: [],
      homeBuddies: ["Maryam", "Ali", "Huda", "Omar"],
      cheers: [
        { linkId: "l1", kind: "wave" as const, from: "Maryam", at: "2026-11-12T09:00:00Z" },
        { linkId: "l1", kind: "cheer" as const, from: "Maryam", at: "2026-11-12T10:00:00Z" },
        { linkId: "l2", kind: "heard" as const, from: "Ustadha Huda", at: "2026-11-12T11:00:00Z" },
      ],
    };
    const lModel = homeCard(overview(twelve), "en", { context: { links } }).model;
    expect(lModel.buddies.map((l) => l.text)).toEqual(["\u2068Maryam\u2069: kept today", "\u2068Ali\u2069: kept today", "\u2068Huda\u2069: kept today", "and 1 more"]);
    expect(lModel.cheers.map((l) => l.text)).toEqual(["A cheer from \u2068Maryam\u2069.", '\u2068Ustadha Huda\u2069: "Heard you today."']);
    expect(homeCard(overview(twelve), "ar", { context: { links } }).model.cheers.map((l) => l.text)).toEqual([
      "تحية من \u2068Maryam\u2069.",
      "\u2068Ustadha Huda\u2069: «سمعتُ منك اليوم.»",
    ]);
    const tRule = (together: boolean) =>
      streakRuleLines({ language: "en", minimum: { unit: "pages", pages: 1 }, cutoff: "12:30 PM", together }, true).map((l) => l.key);
    expect(tRule(false)).not.toContain("rules.together");
    expect(tRule(true)).toContain("rules.together");
    expect(homeCard(overview(twelve), "en", { context: { links: { ...links, links: [{ kind: "buddy" } as never] } } }).model.hasBuddyLink).toBe(true);

    const plainZ = homeCard(overview(twelve), "en", { showZayt: true }).model.zayt!;
    expect(homeCard(overview(twelve), "en", { showZayt: true, context: { links } }).model.zayt!).toMatchObject({
      pose: "wave",
      art: "wave",
      mood: "warm",
      slot: plainZ.slot,
    });
    expect(homeCard(overview(run(TODAY, 12)), "en", { showZayt: true, context: { links } }).model.zayt!.pose).toBe("done");

    const togetherMilestones = [{ linkId: "l1", name: "Sara", days: 30, key: "habit_celebrated_linkl1_30" }];
    const tm = homeCard(overview(twelve), "en", { context: { links: { ...links, togetherMilestones } } }).model;
    expect(tm.together.map((l) => l.text)).toEqual(["You and \u2068Sara\u2069: 30 days kept together."]);
    expect(tm.togetherKeys).toEqual(["habit_celebrated_linkl1_30"]);
    expect(homeCard(overview(twelve), "ar", { context: { links: { ...links, togetherMilestones } } }).model.together[0].text).toMatch(/^أنت و\u2068Sara\u2069: ٣٠ يومًا معًا\.$/);
    expect(homeCard(overview(twelve)).model.together).toEqual([]);

    const lView = renderCard(overview(twelve), "en", {}, { context: { links } });
    expect(lView.getByText("A cheer from \u2068Maryam\u2069.")).toBeTruthy();
    lView.unmount();
    const bare = homeCard(overview(twelve)).model;
    expect([bare.buddies, bare.cheers, bare.hasBuddyLink]).toEqual([[], [], false]);
  });
});

describe("HabitBreakSheet, WirdExtras, and WirdSettingsSection", () => {
  let store: OutboxDatabase;
  const s = strings.en;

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

  const renderBreak = (language: "en" | "ar" = "en", props: Partial<React.ComponentProps<typeof HabitBreakSheet>> = {}) =>
    render(
      wrapUi(
        <HabitBreakSheet open onClose={jest.fn()} db={store.db} pause={null} language={language} isDark={false} s={strings[language]} {...props} />,
        language,
      ),
    );

  const renderSettings = (language: "en" | "ar" = "en") =>
    render(
      wrapUi(
        <WirdSettingsSection db={store.db} language={language} isDark={false} s={strings[language]} onOpenPlan={jest.fn()} />,
        language,
      ),
    );

  it("HabitBreakSheet handles off-app, travel excuse CRUD (D-29), future scheduling, 34-day AR window, menstruation note, pause, and initialReason", async () => {
    const today = localDateOf(new Date());
    const onPress = jest.fn();
    const onClose = jest.fn();
    const oa = renderBreak("en", { onClose, offApp: { today: s["home.offapp"], yesterday: "For yesterday (until 12:30 PM)", onPress } });
    fireEvent.press(oa.getByText("For yesterday (until 12:30 PM)"));
    expect(onPress).toHaveBeenCalledWith("yesterday");
    expect(onClose).toHaveBeenCalledTimes(1);
    oa.unmount();

    const v1 = renderBreak();
    expect(v1.queryByText(s["home.offapp"])).toBeNull();
    fireEvent.press(v1.getByText(s.habitExcuseMenstruation));
    expect(v1.getByText(s.habitMenstruationNote)).toBeTruthy();
    expect(v1.queryByText(s.habitExcuseHadith)).toBeNull();
    fireEvent.press(v1.getByText(s.habitExcuseOther));
    expect(v1.queryByText(s.habitExcuseHadith)).toBeNull();
    fireEvent.press(v1.getByText(s.habitExcuseTravel));
    expect(v1.getByText(s.habitExcuseHadith)).toBeTruthy();
    fireEvent.changeText(v1.getByLabelText(s.habitExcuseDays), "2");
    fireEvent.press(v1.getByText(s.habitExcuseSave));
    await waitFor(() => expect(v1.getByText(s.habitBreakSaved)).toBeTruthy());
    expect(await readHabitDayRow(store.db, today)).toMatchObject({ status: "excused", reason: "other" });
    expect(await readHabitDayRow(store.db, addDays(today, 1))).toMatchObject({ status: "excused", reason: "other" });
    const removeButtons = await v1.findAllByLabelText(/Remove the excuse for/);
    expect(removeButtons).toHaveLength(2);
    expect(v1.getAllByText(new RegExp(`· ${s.habitExcuseTravel}$`))).toHaveLength(2);
    fireEvent.press(removeButtons[0]);
    await waitFor(async () => expect(await readHabitDayRow(store.db, today)).toMatchObject({ status: null }));
    expect(await store.db.getFirstAsync("SELECT reason FROM excuse_detail WHERE local_date = ?", [today])).toBeNull();
    v1.unmount();

    await store.db.runAsync("DELETE FROM habit_days");
    const target = addDays(today, 2);
    const v2 = renderBreak();
    fireEvent.press(v2.getByRole("button", { name: formatShortDate(target, "en") }));
    fireEvent.press(v2.getByText(s.habitExcuseSave));
    await waitFor(() => expect(v2.getByText(s.habitBreakSaved)).toBeTruthy());
    expect(await readHabitDayRow(store.db, target)).toMatchObject({ status: "excused" });
    expect(await readHabitDayRow(store.db, today)).toBeNull();
    expect(await readHabitDayRow(store.db, addDays(today, 1))).toBeNull();
    v2.unmount();

    const ar = strings.ar;
    const first = addDays(today, -EXCUSE_DAYS_BACK);
    const last = addDays(today, EXCUSE_DAYS_AHEAD);
    const v3 = renderBreak("ar");
    const save = v3.getByRole("button", { name: ar.habitExcuseSave });
    fireEvent.press(v3.getByRole("button", { name: formatShortDate(first, "ar") }));
    fireEvent.changeText(v3.getByLabelText(ar.habitExcuseDays), "٣٤");
    fireEvent.press(save);
    await waitFor(() => expect(v3.getByText(ar.habitBreakSaved)).toBeTruthy());
    expect(await readHabitDayRow(store.db, first)).toMatchObject({ status: "excused" });
    expect(await readHabitDayRow(store.db, last)).toMatchObject({ status: "excused" });
    for (let page = 0; page < 4; page++) fireEvent.press(v3.getByLabelText(ar.habitExcuseLaterDates));
    expect(v3.getByLabelText(ar.habitExcuseLaterDates)).toBeDisabled();
    fireEvent.press(v3.getByRole("button", { name: formatShortDate(last, "ar") }));
    expect(save).toBeDisabled();
    fireEvent.changeText(v3.getByLabelText(ar.habitExcuseDays), "١");
    expect(save).toBeEnabled();
    v3.unmount();

    await store.db.runAsync("DELETE FROM habit_days");
    const v4 = renderBreak("en", { initialReason: "travel" });
    await waitFor(() =>
      expect(v4.getByRole("button", { name: s.habitExcuseTravel }).props.accessibilityState).toMatchObject({ selected: true }),
    );
    fireEvent.press(v4.getByText(s.habitBreakTabPause));
    fireEvent.press(v4.getByText("14 days"));
    fireEvent.press(v4.getByText(s.habitPauseStart));
    await waitFor(() => expect(v4.getByText(s.habitBreakSaved)).toBeTruthy());
    const setting = store.sql.prepare("SELECT value FROM user_settings WHERE key = 'habit_pause'").get();
    expect(JSON.parse(String(setting?.value))).toEqual({ start: today, end: addDays(today, 13) });
    expect(await readHabitDayRow(store.db, today)).toMatchObject({ status: "paused" });
    v4.unmount();
  });

  it("WirdExtras opens mistake drill (5.4) and leaves salah as a note with no connect extra (8.12)", async () => {
    const onStrengthen = jest.fn();
    const v1 = render(
      <DirectionProvider dir="ltr">
        <WirdExtras db={store.db} inboxCount={4} hasMemorizedPages={false} memorizeToday={false} language="en" isDark={false} s={s} onStrengthen={onStrengthen} />
      </DirectionProvider>,
    );
    fireEvent.press(await v1.findByText(s.habitExtraStrengthen));
    expect(onStrengthen).toHaveBeenCalledTimes(1);
    v1.unmount();

    onStrengthen.mockClear();
    const v2 = render(
      <DirectionProvider dir="ltr">
        <WirdExtras db={store.db} inboxCount={0} hasMemorizedPages memorizeToday={false} language="en" isDark={false} s={s} onStrengthen={onStrengthen} />
      </DirectionProvider>,
    );
    fireEvent.press(await v2.findByText(s.habitExtraSalah));
    expect(onStrengthen).not.toHaveBeenCalled();
    expect(v2.queryByText(/teacher|someone at home/i)).toBeNull();
    expect(v2.getAllByRole("button").length).toBeLessThanOrEqual(2);
    v2.unmount();
  });

  it("WirdSettingsSection manages rest days (WIRD-12), calm evenings, month goal, hijri offset, Show streak, listener, rhythm, Clear, and account reason removal", async () => {
    const tomorrow = addDays(localDateOf(new Date()), 1);
    const v1 = renderSettings();
    fireEvent.press(await v1.findByRole("checkbox", { name: s.habitWeekdayFriday }));
    await waitFor(async () => expect((await readHabitSettings(store.db)).restWeekdays).toEqual({ weekdays: [5], from: tomorrow, previous: null }));
    await waitFor(() => expect(v1.getByRole("checkbox", { name: s.habitWeekdayFriday }).props.accessibilityState).toMatchObject({ checked: true }));
    fireEvent.press(v1.getByRole("checkbox", { name: s.habitWeekdaySaturday }));
    await waitFor(async () => expect((await readHabitSettings(store.db)).restWeekdays?.weekdays).toEqual([5, 6]));
    await waitFor(() => expect(v1.getByRole("checkbox", { name: s.habitWeekdayMonday }).props.accessibilityState).toMatchObject({ disabled: true }));
    expect(v1.getByText(s.habitSettingsRestDaysHint)).toBeTruthy();
    fireEvent.press(v1.getByRole("checkbox", { name: s.habitWeekdayFriday }));
    await waitFor(async () => expect((await readHabitSettings(store.db)).restWeekdays?.weekdays).toEqual([6]));

    expect(v1.getByText(s["set.calmEveningsHint"])).toBeTruthy();
    fireEvent(v1.getByLabelText(s["set.calmEvenings"]), "valueChange", true);
    await waitFor(async () => expect((await readHabitSettings(store.db)).calmEvenings).toBe(true));
    expect(
      await store.db.getFirstAsync("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings' AND row_id = 'habit_calm_evenings'"),
    ).toEqual({ row_id: "habit_calm_evenings" });
    fireEvent(v1.getByLabelText(s["set.calmEvenings"]), "valueChange", false);
    await waitFor(async () => expect((await readHabitSettings(store.db)).calmEvenings).toBe(false));

    expect(v1.getByText(s["set.showStreakHint"])).toBeTruthy();
    fireEvent(v1.getByLabelText(s["set.showStreak"]), "valueChange", false);
    await waitFor(async () => expect((await readHabitSettings(store.db)).showStreak).toBe(false));
    expect(
      await store.db.getFirstAsync("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings' AND row_id = 'habit_show_streak'"),
    ).toEqual({ row_id: "habit_show_streak" });
    expect((await readEngagementLog(store.db, { kinds: ["opt_out"] })).map((e) => e.key)).toEqual(["show_streak"]);
    fireEvent(v1.getByLabelText(s["set.showStreak"]), "valueChange", true);
    await waitFor(async () => expect((await readHabitSettings(store.db)).showStreak).toBe(true));

    expect(v1.queryByText(s["set.removeReasonsHint"])).toBeNull();
    fireEvent.press(v1.getByText(s["set.rhythm"]));
    expect(await v1.findByText("Wird days in the last 30: 0")).toBeTruthy();
    expect(v1.getByText("Returns after a break: 0")).toBeTruthy();
    v1.unmount();

    const today = localDateOf(new Date());
    await markExcusedDays(store.db, { from: today, to: today, reason: "illness" });
    await logEngagement(store.db, { kind: "motivation", data: { answer: "a1" } });
    const vClear = renderSettings();
    fireEvent.press(await vClear.findByLabelText(s["set.clear"]));
    await waitFor(() => expect(vClear.getAllByText(s["set.clearHint"])).toHaveLength(2));
    fireEvent.press(vClear.getAllByText(s["set.clearConfirm"]).at(-1)!);
    await waitFor(async () => expect(await readEngagementLog(store.db)).toEqual([]));
    expect((await readExcusedDays(store.db, today, today))[0]).toMatchObject({ reason: "other", covered: true });
    expect(await vClear.findByText(s["set.clearDone"])).toBeTruthy();
    vClear.unmount();

    const ar = strings.ar;
    const remove = removeAccountExcuseReasons as jest.Mock;
    remove.mockClear();
    useAuthStore.setState({ user: { id: "user-1" } as never });
    const vAr = renderSettings("ar");
    const chips = await vAr.findAllByRole("checkbox");
    expect(vAr.getByText(ar.habitSettingsRestDays)).toBeTruthy();
    expect(vAr.getByText(ar.habitSettingsRestDaysHint)).toBeTruthy();
    expect(chips).toHaveLength(7);
    expect(vAr.getByRole("checkbox", { name: ar.habitWeekdaySaturday })).toBe(chips[0]);
    expect(vAr.getByRole("checkbox", { name: ar.habitWeekdayFriday })).toBe(chips[6]);

    expect(vAr.getByText(ar["set.month"])).toBeTruthy();
    fireEvent.press(vAr.getByText("٧٠٪"));
    await waitFor(async () => expect((await readHabitSettings(store.db)).monthGoal).toBe(70));
    fireEvent.press(await vAr.findByText(ar["set.monthCalendar.gregorian"]));
    await waitFor(async () => expect((await readHabitSettings(store.db)).monthCalendar).toBe("gregorian"));
    fireEvent.press(vAr.getByText(ar["set.monthOff"]));
    await waitFor(async () => expect((await readHabitSettings(store.db)).monthGoal).toBeNull());
    await waitFor(() => expect(vAr.queryByText(ar["set.monthCalendar"])).toBeNull());

    expect(vAr.getByText(ar["set.hijriOffset"])).toBeTruthy();
    expect(vAr.getByText(ar["set.hijriOffsetHint"])).toBeTruthy();
    for (const label of ["\u2212٢", "\u2212١", "٠", "+١", "+٢"]) expect(vAr.getByText(label)).toBeTruthy();
    fireEvent.press(vAr.getByText("+١"));
    await waitFor(async () => expect((await readHabitSettings(store.db)).hijriOffset).toBe(1));
    expect((await store.db.getAllAsync<{ row_id: string }>("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings'")).map((r) => r.row_id)).toContain(
      "habit_hijri_offset",
    );
    fireEvent.press(vAr.getByText("\u2212٢"));
    await waitFor(async () => expect((await readHabitSettings(store.db)).hijriOffset).toBe(-2));

    const field = await vAr.findByLabelText(ar["set.listener"]);
    fireEvent.changeText(field, "  الأستاذ أحمد ");
    fireEvent(field, "blur");
    await waitFor(async () =>
      expect(await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = 'device_engagement_listener'")).toEqual({
        value: "الأستاذ أحمد",
      }),
    );
    expect(await store.db.getFirstAsync("SELECT row_id FROM sync_queue WHERE row_id = 'device_engagement_listener'")).toBeNull();
    fireEvent.press(vAr.getByLabelText(ar["set.clear"]));
    await waitFor(() => expect(vAr.getAllByText(ar["set.clearHint"])).toHaveLength(2));
    fireEvent.press(vAr.getAllByText(ar["set.clearConfirm"]).at(-1)!);
    await waitFor(async () =>
      expect(await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = 'device_engagement_listener'")).toBeNull(),
    );

    expect(vAr.getByText(ar["set.removeReasonsHint"])).toBeTruthy();
    fireEvent.press(vAr.getAllByText(ar["set.removeReasons"]).at(-1)!);
    await waitFor(() => expect(vAr.getAllByText(ar["set.removeReasonsHint"])).toHaveLength(2));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.press(vAr.getByText(ar.flashcardsCancel));
    await waitFor(() => expect(vAr.getAllByText(ar["set.removeReasonsHint"])).toHaveLength(1));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.press(vAr.getAllByText(ar["set.removeReasons"]).at(-1)!);
    fireEvent.press(await vAr.findByText(ar["set.removeReasonsConfirm"]));
    await waitFor(() => expect(vAr.getByText(ar["set.removeReasonsDone"])).toBeTruthy());
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("user-1");
    vAr.unmount();
  });
});

describe("welcome back model and WelcomeBackHomeCard (WP-05, LR-6)", () => {
  const s = strings.en;
  const minutes = { unit: "minutes", minutes: 5 } as const;
  const lighter = { unit: "minutes", minutes: 3 } as const;
  const base: Omit<WelcomeBackInput, "gap"> = {
    lifetime: 40,
    wbMode: false,
    step: minutes,
    lighterStep: lighter,
    lighter: "none",
    remindersStopped: false,
    answered: false,
    showZayt: true,
    language: "en",
  };

  it("evaluates tiers, placement, steps, copy, lighter week/choice, answers, facts, Zayt holder, and elsewhereBackShows", () => {
    expect([6, 7, 13, 14, 29, 30, 120, null].map(welcomeBackTier)).toEqual([null, 7, 7, 14, 14, 30, 30, null]);

    const place = (extra: Partial<Parameters<typeof welcomeBackPlacement>[0]>) =>
      welcomeBackPlacement({ headline: "fresh_start", gap: 10, hasPlan: true, step: { kind: "review", href: "/flashcards/session" }, elsewhere: false, ...extra });
    expect([place({}), place({ step: { kind: "welcome_back", href: "/hifz/review" } }), place({ step: { kind: "memorize", href: "/hifz/memorize" } })]).toEqual([
      "engagement",
      "engagement",
      "engagement",
    ]);
    for (const ex of [
      { gap: 6 },
      { headline: "at_risk" as const },
      { hasPlan: false },
      { step: { kind: "home" as const, reason: "failed" as const } },
      { step: null },
      { elsewhere: true },
      { elsewhere: true, gap: 45 },
      { elsewhere: true, step: { kind: "welcome_back" as const, href: "/hifz/review" } },
    ]) {
      expect(place(ex)).toBeNull();
    }

    const amount = (kind: "welcome_back" | "review" | "memorize" | "cards", unit: "page" | "half" | "ayah", newLinesLeft = 0) =>
      welcomeBackStep({ step: { kind, href: "/" }, minimum: DEFAULT_WIRD_MINIMUM, unit, newLinesLeft });
    expect(amount("review", "page")).toEqual({ unit: "pages", pages: 1 });
    expect(amount("welcome_back", "page")).toEqual({ unit: "pages", pages: 1 });
    expect(amount("memorize", "page", 3)).toEqual({ unit: "newLines", lines: 3 });
    expect(amount("memorize", "page", 0)).toEqual({ unit: "pages", pages: 1 });
    expect([amount("cards", "page"), amount("cards", "ayah"), amount("review", "ayah")]).toEqual([minutes, minutes, minutes]);
    expect(welcomeBackModel({ ...base, gap: 9, step: amount("memorize", "page", 3), language: "en" })!.options[0].label).toBe("Start with 3 new lines");
    expect(welcomeBackModel({ ...base, gap: 9, step: amount("memorize", "page", 3), language: "ar" })!.options[0].label).not.toMatch(/\{\{|صفح/);

    for (const lang of ["en", "ar"] as const) {
      const wb = welcomeBackModel({ ...base, language: lang, gap: 9, wbMode: true })!;
      const plain = welcomeBackModel({ ...base, language: lang, gap: 9 })!;
      expect(wb.keys).toContain("wb.body7");
      expect(plain.keys).toContain("wb.body7.plain");
      expect(plain.keys).not.toContain("wb.body7");
      expect(plain.title).toBe(strings[lang]["wb.title"]);
      expect(plain.body).not.toMatch(/\{\{/);
    }
    expect(welcomeBackModel({ ...base, gap: 9 })!.body).toBe("Wird days so far: 40. A short review is a good start.");
    expect(welcomeBackModel({ ...base, gap: 6 })).toBeNull();

    const opts = (gap: number, extra: Partial<typeof base> = {}) =>
      welcomeBackModel({ ...base, gap, ...extra })!.options.map((o) => [o.kind, o.label]);
    expect(opts(8)).toEqual([["start", "Start with 5 minutes"]]);
    expect(opts(20)).toEqual([["start", "Start with 5 minutes"]]);
    expect(welcomeBackModel({ ...base, gap: 20 })!.keys).not.toContain("wb.body14");
    expect(welcomeBackModel({ ...base, gap: 20 })!.body).toBe("Wird days so far: 40. A short review is a good start.");
    expect(opts(45)).toEqual([["usual", s["wb.usual"]]]);
    expect(opts(45, { remindersStopped: true }).map(([k]) => k)).toEqual(["usual", "reminders"]);
    expect(welcomeBackModel({ ...base, gap: 45 })!.keys).not.toContain("wb.body30");
    for (const gap of [8, 20, 45]) {
      const m = welcomeBackModel({ ...base, gap })!;
      expect(m.keys.some((k) => k === "wb.lighter" || k === "wb.lighterWeek")).toBe(false);
      expect(m.skip).toBe(s["wb.skip"]);
    }

    expect(opts(8, { lighter: "offer" })).toEqual([["start", "Start with 5 minutes"]]);
    expect(opts(20, { lighter: "offer" })).toEqual([
      ["lighter", "Lighter start: a day counts with 3 minutes, for 7 days"],
      ["start", "Start with 5 minutes"],
    ]);
    expect(welcomeBackModel({ ...base, gap: 20, lighter: "offer" })!.keys).toContain("wb.body14");
    expect(opts(45, { lighter: "offer" })).toEqual([
      ["lighterWeek", "Lighter week: each day counts with 3 minutes, for 7 days"],
      ["usual", s["wb.usual"]],
    ]);
    const on = { step: lighter, lighter: "on" } as const;
    expect(opts(20, on)).toEqual([["start", "Start with 3 minutes"]]);
    expect(opts(45, on)).toEqual([["start", "Start with 3 minutes"]]);
    expect(welcomeBackModel({ ...base, gap: 45, ...on })!.keys).toContain("wb.body30");
    for (const gap of [20, 45]) expect(welcomeBackModel({ ...base, gap, lighter: "offer", language: "ar" })!.options[0].label).toMatch(/٣ دقائق.*سبعة أيام/);

    expect(lighterWeek({ pages: 1, minutes: 5 }, TODAY)).toEqual({
      minimum: { pages: 0.5, minutes: 3 },
      until: addDays(TODAY, 6),
      previous: { pages: 1, minutes: 5 },
    });
    expect(lighterWeek({ pages: 0.5, minutes: 3 }, TODAY)).toBeNull();
    const choice = (stored: WirdMinimum, unit: "page" | "ayah", lighterStart: LighterStart | null = null) =>
      lighterChoice({ stored, lighter: lighterStart, today: TODAY, unit, stepKind: "review" });
    expect([
      choice({ pages: 1, minutes: 5 }, "page"),
      choice({ pages: 0.5, minutes: 5 }, "page"),
      choice({ pages: 0.5, minutes: 5 }, "ayah"),
      choice({ pages: 1, minutes: 3 }, "ayah"),
    ]).toEqual(["offer", "none", "offer", "none"]);
    const week = lighterWeek({ pages: 1, minutes: 5 }, addDays(TODAY, -2))!;
    expect(choice({ pages: 1, minutes: 5 }, "page", week)).toBe("on");
    expect(choice({ pages: 1, minutes: 5 }, "page", lighterWeek({ pages: 1, minutes: 5 }, addDays(TODAY, -7)))).toBe("offer");
    expect(choice({ pages: 2, minutes: 5 }, "page", week)).toBe("offer");
    const mem = { stored: { pages: 1, minutes: 5 }, today: TODAY, unit: "page" as const, stepKind: "memorize" as const };
    expect([lighterChoice({ ...mem, lighter: null }), lighterChoice({ ...mem, lighter: week }), lighterChoice({ ...mem, stepKind: "welcome_back", lighter: null })]).toEqual([
      "none",
      "on",
      "offer",
    ]);

    const asked = welcomeBackModel({ ...base, gap: 10 })!;
    expect(asked.ask?.answers.map((i) => i.answer)).toEqual([...WB_ANSWERS]);
    expect(asked.zaytLine).toBe(s["wb.z"]);
    expect(welcomeBackModel({ ...base, gap: 10, answered: true })!.ask).toBeNull();
    expect(welcomeBackModel({ ...base, gap: 10, showZayt: false })!.zaytLine).toBeNull();
    for (const gap of [10, 20, 45]) {
      for (const k of welcomeBackModel({ ...base, gap, remindersStopped: true })!.keys) {
        expect([k, (COPY_META as Readonly<Record<string, CopyMeta>>)[k]?.adult === true]).toEqual([k, false]);
      }
    }
    expect(WB_ANSWERS.map(wbFollowUp)).toEqual(["excuse", "excuse", null, "move", "elsewhere", null]);

    const hist: HabitDay[] = [...run("2026-11-01", 5), { localDate: "2026-11-05", status: "excused", fullMet: false }];
    expect(welcomeBackFacts(hist, TODAY)).toEqual({ gap: 11, lifetime: 5, lastWirdDay: "2026-11-01" });
    expect(welcomeBackFacts(hist, TODAY, (d) => d === "2026-11-10").gap).toBe(10);

    expect(homeZaytHolder({ showZayt: true, welcomeBack: true, juzNotice: true })).toBe("welcome");
    expect(homeZaytHolder({ showZayt: true, welcomeBack: false, juzNotice: true })).toBe("juz");
    expect(homeZaytHolder({ showZayt: true, welcomeBack: false, juzNotice: false })).toBe("streak");
    expect(homeZaytHolder({ showZayt: false, welcomeBack: true, juzNotice: true })).toBeNull();
    expect(homeZaytHolder({ showZayt: true, welcomeBack: false, juzNotice: false, reliabilityCard: true })).toBeNull();
    expect(homeZaytHolder({ showZayt: true, welcomeBack: true, juzNotice: false, reliabilityCard: true })).toBeNull();

    const eb = (extra: Partial<Parameters<typeof elsewhereBackShows>[0]>) =>
      elsewhereBackShows({ elsewhere: "2026-11-01", today: TODAY, doneToday: true, closedFor: null, ...extra });
    expect([eb({}), eb({ elsewhere: null }), eb({ elsewhere: TODAY }), eb({ doneToday: false }), eb({ closedFor: "2026-11-01" }), eb({ closedFor: "2026-10-01" })]).toEqual([
      true,
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it("WelcomeBackHomeCard writes lighter week, tracks answers/episodes, syncs elsewhere, restores reminders, and reloads on refreshKey", async () => {
    const store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const EPISODE = "2026-11-01";
    const wbTree = (props: Partial<React.ComponentProps<typeof WelcomeBackHomeCard>> = {}, language: "en" | "ar" = "en", handlers = {
      onStart: jest.fn(),
      onOpenExcuse: jest.fn(),
      onOpenReminderSettings: jest.fn(),
      onToast: jest.fn(),
    }) => ({
      handlers,
      el: (
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <WelcomeBackHomeCard
            db={store.db}
            language={language}
            s={strings[language]}
            today={TODAY}
            episode={EPISODE}
            gap={12}
            lifetime={30}
            wbMode={false}
            step={minutes}
            lighterStep={lighter}
            lighter="none"
            lighterWeek={null}
            showZayt={false}
            elsewhereAvailable
            zaytEventId={null}
            {...handlers}
            {...props}
          />
        </DirectionProvider>
      ),
    });
    const renderWelcome = (props: Partial<React.ComponentProps<typeof WelcomeBackHomeCard>> = {}, language: "en" | "ar" = "en") => {
      const { handlers, el } = wbTree(props, language);
      return { view: render(el), ...handlers };
    };

    try {
      const week = { minimum: { pages: 0.5, minutes: 3 }, until: addDays(TODAY, 6), previous: { pages: 1, minutes: 5 } };
      const read = jest.spyOn(returnActions, "readWelcomeBackState").mockRejectedValueOnce(new Error("read"));
      const onReady = jest.fn();
      const failed = renderWelcome({ onReady });
      expect(onReady).not.toHaveBeenCalled();
      fireEvent.press(await failed.view.findByText("Start with 5 minutes"));
      expect(failed.onStart).toHaveBeenCalledTimes(1);
      expect(onReady).toHaveBeenCalledWith(EPISODE);
      expect(failed.view.queryByText(s["wb.ask"])).toBeNull();
      failed.view.unmount();
      read.mockRestore();

      const save = jest.spyOn(returnActions, "chooseLighterWeek").mockRejectedValueOnce(new Error("write"));
      const retry = renderWelcome({ gap: 20, lighter: "offer", lighterWeek: week });
      fireEvent.press(await retry.view.findByText(/Lighter start/));
      await waitFor(() => expect(retry.onToast).toHaveBeenCalledWith(s.settingSaveFailed));
      expect(retry.onStart).not.toHaveBeenCalled();
      fireEvent.press(retry.view.getByText(/Lighter start/));
      await waitFor(() => expect(retry.onStart).toHaveBeenCalledTimes(1));
      retry.view.unmount();
      save.mockRestore();

      const lw = renderWelcome({ gap: 20, lighter: "offer", lighterWeek: week });
      fireEvent.press(await lw.view.findByText("Lighter start: a day counts with 3 minutes, for 7 days"));
      await waitFor(() => expect(lw.onStart).toHaveBeenCalledTimes(1));
      const st = await readHabitSettings(store.db);
      expect(st.lighter).toEqual(week);
      expect(minimumFor(st, TODAY)).toEqual({ pages: 0.5, minutes: 3 });
      expect(st.storedMinimum).toEqual({ pages: 1, minutes: 5 });
      lw.view.unmount();

      const locked = renderWelcome({ gap: 20, lighter: "offer", lighterWeek: week, reminderChangesAllowed: false });
      expect(await locked.view.findByText("Start with 5 minutes")).toBeTruthy();
      expect(locked.view.queryByText(/Lighter start/)).toBeNull();
      locked.view.unmount();

      const basic = renderWelcome();
      fireEvent.press(await basic.view.findByText("Start with 5 minutes"));
      fireEvent.press(basic.view.getByText(s["wb.skip"]));
      expect(basic.onStart).toHaveBeenCalledTimes(2);
      basic.view.unmount();
      const ar = renderWelcome({}, "ar");
      expect(await ar.view.findByText(strings.ar["wb.title"])).toBeTruthy();
      expect(ar.view.getByText(strings.ar["wb.skip"])).toBeTruthy();
      ar.view.unmount();

      await store.db.runAsync("DELETE FROM sync_queue");
      const travel = renderWelcome();
      fireEvent.press(await travel.view.findByText(s["wb.ask.travel"]));
      fireEvent.press(await travel.view.findByText(s["wb.ask.excuse"]));
      expect(travel.onOpenExcuse).toHaveBeenCalledWith("travel");
      await waitFor(async () =>
        expect((await readEngagementLog(store.db, { kinds: ["return_answer"] })).map((e) => [e.key, e.data])).toEqual([
          ["travel", { episode: EPISODE, tier: 7 }],
        ]),
      );
      expect((await store.db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM sync_queue"))?.n).toBe(0);
      travel.view.unmount();

      const sameEp = renderWelcome();
      await sameEp.view.findByText(s["wb.title"]);
      expect(sameEp.view.queryByText(s["wb.ask"])).toBeNull();
      sameEp.view.unmount();
      const nextEp = renderWelcome({ episode: "2026-11-02" });
      expect(await nextEp.view.findByText(s["wb.ask"])).toBeTruthy();
      nextEp.view.unmount();

      const work = renderWelcome({ episode: "2026-10-21" });
      fireEvent.press(await work.view.findByText(s["wb.ask.work"]));
      fireEvent.press(await work.view.findByText(s["wb.ask.move"]));
      expect(work.onOpenReminderSettings).toHaveBeenCalledTimes(1);
      work.view.unmount();

      const noEls = renderWelcome({ episode: "2026-10-22", elsewhereAvailable: false });
      fireEvent.press(await noEls.view.findByText(s["wb.ask.elsewhere"]));
      expect(await noEls.view.findByText(s["wb.elsewhere.back"])).toBeTruthy();
      expect(noEls.view.queryByText(s["wb.elsewhere.keep"])).toBeNull();
      noEls.view.unmount();

      const els = renderWelcome({ episode: "2026-10-20" });
      fireEvent.press(await els.view.findByText(s["wb.ask.elsewhere"]));
      expect(await els.view.findByText(s["wb.elsewhere.body"])).toBeTruthy();
      fireEvent.press(els.view.getByText(s["wb.elsewhere.keep"]));
      await waitFor(() => expect(els.onToast).toHaveBeenCalledWith(s["toast.elsewhere"]));
      expect((await readHabitSettings(store.db)).elsewhere).toBe(TODAY);
      expect(await store.db.getFirstAsync("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings'")).toEqual({
        row_id: "habit_elsewhere",
      });
      expect(work.onToast).not.toHaveBeenCalled();
      els.view.unmount();

      await store.db.runAsync("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES ('notif_pref_enabled', 'off', '2026-11-01T00:00:00Z')");
      await store.db.runAsync("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES ('habit_elsewhere', '2026-10-01', '2026-11-01T00:00:00Z')");
      const rem = renderWelcome({ gap: 40 });
      expect(await rem.view.findByText(s["wb.usual"])).toBeTruthy();
      fireEvent.press(rem.view.getByText(s["wb.reminders"]));
      await waitFor(() => expect(rem.view.queryByText(s["wb.reminders"])).toBeNull());
      expect(rem.onOpenReminderSettings).toHaveBeenCalledTimes(1);
      expect((await readReminderPrefs(store.db)).enabled).toBe(true);
      expect((await readHabitSettings(store.db)).elsewhere).toBeNull();
      rem.view.unmount();

      await writeReminderPref(store.db, { kind: "enabled", value: false });
      const ref = renderWelcome({ gap: 40, refreshKey: 0 });
      expect(await ref.view.findByText(s["wb.reminders"])).toBeTruthy();
      await writeReminderPref(store.db, { kind: "enabled", value: true });
      ref.view.rerender(wbTree({ gap: 40, refreshKey: 1 }).el);
      await waitFor(() => expect(ref.view.queryByText(s["wb.reminders"])).toBeNull(), { timeout: 5000 });
      expect(ref.view.getByText(s["wb.usual"])).toBeTruthy();
      ref.view.unmount();
    } finally {
      await store.db.getFirstAsync("SELECT 1");
      await store.close();
      jest.restoreAllMocks();
    }
  }, 15_000);
});

describe("OffAppToast (D-16) and Home's live Zayt (INT-02)", () => {
  const twelve = run(addDays(TODAY, -1), 12);
  const measureInWindow = jest.requireActual<{ default: { measureInWindow: jest.Mock } }>("react-native/jest/MockNativeMethods")
    .default.measureInWindow;
  const opacity = (view: ReturnType<typeof render>, layer: string) =>
    StyleSheet.flatten(view.getByTestId(layer, { includeHiddenElements: true }).props.style).opacity;

  afterEach(async () => {
    await offAppQueue.flush();
    mockLiveZayt = false;
    measureInWindow.mockReset();
  });

  it("OffAppToast cancels on Undo and commits after 8s", async () => {
    const commit1 = jest.fn(async () => undefined);
    const v1 = render(<OffAppToast language="en" />);
    expect(v1.queryByText(strings.en["home.offapp.done"])).toBeNull();
    act(() => {
      offAppQueue.stage({ id: "toast-a", date: TODAY, target: "today", commit: commit1 });
    });
    expect(v1.getByText(strings.en["home.offapp.done"])).toBeTruthy();
    fireEvent.press(v1.getByLabelText(strings.en["home.offapp.undo"]));
    expect(v1.queryByText(strings.en["home.offapp.done"])).toBeNull();
    await offAppQueue.flush();
    expect(commit1).not.toHaveBeenCalled();
    v1.unmount();

    jest.useFakeTimers();
    try {
      const commit2 = jest.fn(async () => undefined);
      const v2 = render(<OffAppToast language="ar" />);
      act(() => {
        offAppQueue.stage({ id: "toast-b", date: TODAY, target: "today", commit: commit2 });
      });
      expect(v2.getByText(strings.ar["home.offapp.done"])).toBeTruthy();
      await act(async () => {
        jest.advanceTimersByTime(8_000);
      });
      expect(commit2).toHaveBeenCalledTimes(1);
      expect(v2.queryByText(strings.ar["home.offapp.done"])).toBeNull();
      v2.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it("idles in each Home state's Rive pose and keeps the same Rive surface across a warm return reload", async () => {
    const reduceMotionSpy = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
    try {
    mockLiveZayt = true;
    mockRig.mounts = 0;
    mockRig.unmounts = 0;
    mockRig.scenes = [];
    measureInWindow.mockImplementation((cb: (x: number, y: number, w: number, h: number) => void) => cb(20, 100, 32, 40));

    const { files, performances } = jest.requireActual<typeof import("@/lib/zayt/performances")>("@/lib/zayt/performances");
    for (const state of [
      { name: "open", days: twelve, minutes: 15 * 60, context: {}, art: "curious" },
      { name: "graceStake", days: twelve, minutes: 21 * 60 + 30, context: { storedEvening: "graceStake" as const }, art: "focused" },
      { name: "bedtime", days: twelve, minutes: 23 * 60 + 30, context: {}, art: "sleepy" },
      { name: "done", days: [...twelve, { localDate: TODAY, status: "done" as const, fullMet: false }], minutes: 15 * 60, context: {}, art: "content" },
      { name: "milestone", days: [...run(addDays(TODAY, -1), 13), { localDate: TODAY, status: "done" as const, fullMet: false }], minutes: 15 * 60, context: {}, art: "milestone" },
    ]) {
      mockRig.scenes = [];
      const now = at(state.minutes);
      const view = renderCard(overview(state.days, {}, now), "en", {}, { now, showZayt: true, context: state.context }, now);
      await act(async () => {});
      expect([state.name, mockRig.scenes.at(-1)]).toEqual([
        state.name,
        expect.objectContaining({ source: files[performances.S[state.art].light], idle: true, fps: 12, timeline: "Zayt" }),
      ]);
      expect([state.name, opacity(view, "zayt-poster-layer"), opacity(view, "zayt-surface-layer")]).toEqual([state.name, 0, 1]);
      view.unmount();
    }

    mockRig.mounts = 0;
    mockRig.unmounts = 0;
    mockRig.scenes = [];
    jest.useFakeTimers({ now: afternoon, doNotFake: ["nextTick", "queueMicrotask", "setImmediate"] });
    const homeLoad = jest.requireActual<typeof import("@/lib/engagement/home-load")>("@/lib/engagement/home-load");
    const reloaded: { resolve?: (value: HomeCardContext) => void } = {};
    const load = jest
      .spyOn(homeLoad, "loadHomeCardContext")
      .mockResolvedValueOnce(CONTEXT)
      .mockImplementationOnce(() => new Promise((resolve) => (reloaded.resolve = resolve)));
    const speech = jest.spyOn(homeLoad, "rememberHomeSpeech").mockResolvedValue(undefined);
    const notes = jest.spyOn(homeLoad, "rememberHomeNotes").mockResolvedValue({});
    const inputs: HomeCardInputs = {
      language: "en",
      step: { kind: "review", href: "/flashcards/session" },
      planUnit: "page",
      wirdLeft: false,
      planLeft: null,
      newLinesLeft: 0,
      hasMemorized: true,
      showZayt: true,
      hijri: () => null,
    };
    const db = {} as AppDatabase;
    function Home({ snapshot }: { snapshot: HabitOverview }) {
      const { card } = useHomeCard(db, snapshot, inputs);
      if (!card) return <Text testID="streak-skeleton">loading</Text>;
      return (
        <WirdStreakCard
          model={card.model}
          overview={snapshot}
          language="en"
          isDark={false}
          s={strings.en}
          zaytHere
          onDismissGraceNote={jest.fn()}
          onOpenBreak={jest.fn()}
          onDeclineEarnBack={jest.fn(async () => {})}
          onFinishStrong={jest.fn(async () => {})}
          rulesMinimum={{ unit: "pages", pages: 1 }}
          rulesCutoff="12:30 PM"
        />
      );
    }
    const wrap = (snapshot: HabitOverview) => wrapUi(<Home snapshot={snapshot} />);
    try {
      const view = render(wrap(overview(twelve)));
      await act(async () => {});
      expect(mockRig.mounts).toBe(1);
      const idle = mockRig.scenes.at(-1);
      expect(idle).toMatchObject({ idle: true });

      view.rerender(wrap(overview(twelve)));
      await act(async () => {});
      expect(view.queryByTestId("streak-skeleton")).toBeNull();
      expect([mockRig.mounts, mockRig.unmounts]).toEqual([1, 0]);

      await act(async () => {
        reloaded.resolve?.(CONTEXT);
      });
      expect(load).toHaveBeenCalledTimes(2);
      expect([mockRig.mounts, mockRig.unmounts]).toEqual([1, 0]);
      expect(mockRig.scenes.at(-1)).toBe(idle);
      expect([opacity(view, "zayt-poster-layer"), opacity(view, "zayt-surface-layer")]).toEqual([0, 1]);
      view.unmount();
    } finally {
      load.mockRestore();
      speech.mockRestore();
      notes.mockRestore();
      jest.useRealTimers();
    }
    } finally {
      reduceMotionSpy.mockRestore();
    }
  });
});
