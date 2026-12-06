import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/DropdownMenu";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StyleSheet, Text } from "react-native";
import { HabitBreakSheet } from "@/components/habit/HabitBreakSheet";
import { OffAppToast } from "@/components/habit/OffAppToast";
import { offAppQueue } from "@/lib/habit/off-app-queue";
import { WirdExtras } from "@/components/habit/WirdExtras";
import { formatShortDate, WirdStreakCard } from "@/components/habit/WirdStreakCard";
import { addDays, atLocalTime, localDateOf, weekdayOf } from "@/lib/habit/dates";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import { EXCUSE_DAYS_AHEAD, EXCUSE_DAYS_BACK, readHabitDayRow, type HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import type { Weekday } from "@/lib/habit/rest-days";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { celebratedKey, minimumFor, parseHabitSettings, readHabitSettings } from "@/lib/habit/settings";
import { WirdSettingsSection } from "@/components/habit/WirdSettingsSection";
import { streakRuleLines } from "@/components/habit/StreakRulesSheet";
import { useAuthStore } from "@/lib/auth/store";
import { logEngagement, readEngagementLog } from "@/lib/engagement/log";
import { markExcusedDays, readExcusedDays } from "@/lib/habit/queries";
import { removeAccountExcuseReasons } from "@/lib/habit/excuse-account";
import { WelcomeBackHomeCard } from "@/components/habit/WelcomeBackHomeCard";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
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
import { readReminderPrefs, writeReminderPref } from "@/lib/notifications/settings";
import type { LighterStart, WirdMinimum } from "@/lib/habit/minimum";
import { zaytMoment } from "@/lib/zayt/machine";
import { homeZaytHolder } from "@/lib/zayt/presentation";
import { buildHomeCard, type HomeCardBuild, type HomeCardContext } from "@/lib/engagement/home-load";
import { monthGoalForSettings } from "@/lib/engagement/month";
import { useHomeCard, type HomeCardInputs } from "@/lib/engagement/use-home-card";
import type { AppDatabase } from "@/lib/database/types";
import { formatClockTime } from "@/lib/engagement/home-card";
import { fullWeekKey, GRACE_MOMENT_KEY } from "@/lib/engagement/missed-moments";
import { deviceClock } from "@/lib/notifications/clock";
import { DEFAULT_REMINDER_PREFS } from "@/lib/notifications/types";
import { createPrayerTimesLookup } from "@/lib/prayer/times";

// INT-02: the live Home Zayt cases swap in a counting rig and a poster that reports itself drawn.
// Every other case keeps the real modules.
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
// Jest runs as iOS, which keeps posters; the live cases stand in for Android, which passes the gate.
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

function renderCard(
  value: HabitOverview,
  language: "en" | "ar" = "en",
  handlers: Partial<React.ComponentProps<typeof WirdStreakCard>> = {},
  build: Parameters<typeof homeCard>[2] = {},
  now = afternoon,
) {
  return render(cardTree(value, language, homeCard(value, language, { now, ...build }).model, handlers));
}

/** The streak card for a built model, so a test can rerender it with a rebuilt one. */
function cardTree(
  value: HabitOverview,
  language: "en" | "ar",
  model: ReturnType<typeof homeCard>["model"],
  handlers: Partial<React.ComponentProps<typeof WirdStreakCard>> = {},
) {
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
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
      />
    </DirectionProvider>
    </SafeAreaProvider>
  );
}

describe("Home's first and returning weeks", () => {
  it("headlines the known revision portion and keeps the minimum distinct", () => {
    const base = overview(run(addDays(TODAY, -1), 4));
    const value = { ...base, settings: { ...base.settings, hafiz: true } };
    expect(homeCard(value, "en", { planLeft: { unit: "pages", pages: 20 } }).model.message.text).toMatch(/20 pages.*minimum/i);
    expect(homeCard(value, "ar", { planLeft: { unit: "ayahs", ayahs: 7 } }).model.message.text).toContain("٧ آيات");
    expect(homeCard(value, "en", { planLeft: null }).model.message.key).not.toBe("home.revision");
  });

  it("uses lifetime practice days through a break, and expires the initial arc after setup", () => {
    const history = [...run(addDays(TODAY, -4), 2), ...run(TODAY, 1)];
    const { week } = homeCard(overview(history)).model;
    expect(week?.label.key).toBe("home.firstweek.strip");
    expect(week?.kept).toEqual([true, true, true, false, false, false, false]);
    expect(homeCard(overview(history), "en", { setupDate: addDays(TODAY, -22) }).model.week).toBeNull();
  });
  it("celebrates a protected streak without saying each day was practised", () => {
    const days = [...run(addDays(TODAY, -2), 1), ...run(addDays(TODAY, -1), 1, "grace"), ...run(TODAY, 1)];
    const card = homeCard(overview(days), "en", { showZayt: true });
    // GR1-01: the title names the streak once; the message and Zayt's line do not repeat it.
    expect(card.model.title.text).toBe("Streak: 3 days");
    expect(card.model.message.text).toBe("A new milestone today.");
    expect(card.model.zayt?.speech?.text).not.toMatch(/in a row|3 days/);
  });
  it("marks actual practice on a returning week, including a miss between two kept days", () => {
    const history = [...run(addDays(TODAY, -24), 10), ...run(addDays(TODAY, -2), 1), ...run(TODAY, 1)];
    const { week } = homeCard(overview(history)).model;
    expect(week?.label.key).toBe("home.return.strip");
    expect(week?.kept).toEqual([true, false, true, false, false, false, false]);
  });
});
describe("Home's setup date and month ring (2.4, D-36)", () => {
  // Session end, the widget and the planner call monthGoalForSettings with the settings alone.
  const otherSurfaces = (value: HabitOverview) =>
    monthGoalForSettings({ days: value.days, date: TODAY, settings: value.settings, language: "en", hijri: () => null })!;
  const withSetup = (days: HabitDay[], setupDate: string) => {
    const value = overview(days);
    return { ...value, settings: { ...value.settings, setupDate } };
  };

  it("counts the same month as the other surfaces for a learner who started mid-month", () => {
    const value = withSetup(run(addDays(TODAY, -1), 8), "2026-11-01");
    const goal = otherSurfaces(value);
    expect([goal.count, goal.target]).toEqual([8, 24]);
    expect(homeCard(value).model.month!.line.text).toBe(`This month: ${goal.count} of ${goal.target} wird days.`);
  });

  it("keeps practice before a restored onboarding date in the month on every surface", () => {
    const value = withSetup(run(addDays(TODAY, -1), 12), TODAY);
    const goal = otherSurfaces(value);
    expect([goal.count, goal.target]).toEqual([12, 24]);
    expect(homeCard(value).model.month!.line.text).toBe(`This month: ${goal.count} of ${goal.target} wird days.`);
  });

  describe("readHabitSettings", () => {
    let store: OutboxDatabase;
    beforeEach(async () => {
      store = await openOutboxDatabase();
    });
    afterEach(async () => {
      await store.close();
    });
    const put = (key: string, updatedAt: string) =>
      store.sql
        .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, 'true', ?, NULL)")
        .run(key, updatedAt);

    it("dates setup from this onboarding, not from a restore that rewrote onboarding_completed", async () => {
      put("habit_engagement_onboarded", "2026-10-02T12:00:00.000Z");
      put("onboarding_completed", "2026-11-13T12:00:00.000Z");
      expect((await readHabitSettings(store.db)).setupDate).toBe("2026-10-02");
    });

    it("leaves an older account without the engagement flag to the first habit day", async () => {
      put("onboarding_completed", "2026-11-13T12:00:00.000Z");
      expect((await readHabitSettings(store.db)).setupDate).toBeNull();
    });
  });
});

describe("Home's after-miss and after-first-week notes", () => {
  // The month ring is off so its intro, another once-note, does not take the day's slot.
  const keys = (days: HabitDay[], now = afternoon) => {
    const value = overview(days, {}, now);
    return homeCard({ ...value, settings: { ...value.settings, monthGoal: null } }, "en", { now }).model.notes.map(
      (note) => note.key,
    );
  };
  const morning = atLocalTime(TODAY, 9 * 60);

  it("echoes the next step after the first miss that follows a run of 14 or more", () => {
    // Yesterday covered by grace after a 14-day run.
    expect(keys([...run(addDays(TODAY, -2), 14), ...run(addDays(TODAY, -1), 1, "grace")])).toContain("home.afterMiss");
    // Yesterday missed outright after a 14-day run, while its make-up is open.
    expect(keys(run(addDays(TODAY, -2), 14), morning)).toContain("home.afterMiss");
    // A 13-day run is under the two-week milestone.
    expect(keys([...run(addDays(TODAY, -2), 13), ...run(addDays(TODAY, -1), 1, "grace")])).not.toContain("home.afterMiss");
    expect(keys(run(addDays(TODAY, -2), 13), morning)).not.toContain("home.afterMiss");
    // Practised yesterday: no miss.
    expect(keys(run(addDays(TODAY, -1), 15))).not.toContain("home.afterMiss");
  });

  it("holds the day's once-note for the after-miss line while the resolver loads (GR3 review)", () => {
    // A 40-day run, then a grace day yesterday: the first miss after two weeks, on lifetime tier 2's
    // first day, with Zayt on. The after-miss line names the step, so it waits for the resolver.
    const days = [...run(addDays(TODAY, -2), 40), ...run(addDays(TODAY, -1), 1, "grace")];
    const value = overview(days);
    const zayt = { ...value, settings: { ...value.settings, monthGoal: null, showZayt: true } };
    const pending = homeCard(zayt, "en", { showZayt: true, step: null });
    expect(pending.model.notes.map((note) => note.key)).not.toContain("home.grow.2");
    expect(pending.model.firstShown).toEqual([]);
    // The step arrives with the same notes read: the after-miss line takes the slot, and the tier
    // story, never recorded, waits for a later day.
    const filled = homeCard(zayt, "en", { showZayt: true });
    expect(filled.model.notes.map((note) => note.key)).toContain("home.afterMiss");
    expect(filled.model.firstShown).toEqual([`firstMiss.${addDays(TODAY, -1)}`]);
    const tomorrow = homeCard(zayt, "en", {
      showZayt: true,
      step: null,
      context: { notesSeen: { [`firstMiss.${addDays(TODAY, -1)}`]: addDays(TODAY, -1) } },
    });
    expect(tomorrow.model.firstShown).toEqual(["grow.2"]);
    // Without a miss, the pending card shows the tier story at once.
    const kept = overview(run(addDays(TODAY, -1), 40));
    const keptZayt = { ...kept, settings: { ...kept.settings, monthGoal: null, showZayt: true } };
    expect(homeCard(keptZayt, "en", { showZayt: true, step: null }).model.firstShown).toEqual(["grow.2"]);
  });

  it("does not call a rest weekday a miss", () => {
    const value = overview(run(addDays(TODAY, -2), 14), {}, morning);
    const restYesterday = {
      ...value.settings,
      monthGoal: null,
      restWeekdays: { weekdays: [weekdayOf(addDays(TODAY, -1)) as Weekday], from: "2026-01-01", previous: null },
    };
    const card = homeCard({ ...value, settings: restYesterday }, "en", { now: morning });
    expect(card.model.notes.map((note) => note.key)).not.toContain("home.afterMiss");
  });

  it("suggests the minimum on an open day from the eighth to the thirtieth wird day", () => {
    expect(keys(run(addDays(TODAY, -1), 7))).not.toContain("home.afterFirstWeek");
    expect(keys(run(addDays(TODAY, -1), 8))).toContain("home.afterFirstWeek");
    expect(keys(run(addDays(TODAY, -1), 30))).toContain("home.afterFirstWeek");
    expect(keys(run(addDays(TODAY, -1), 31))).not.toContain("home.afterFirstWeek");
    // Done today: the day is not open.
    expect(keys(run(TODAY, 10))).not.toContain("home.afterFirstWeek");
  });
});

describe("an owed moment on Home (GR2-02)", () => {
  // TODAY is a Friday: day 30 of this run was Wednesday, and no surface recorded it.
  const days = [{ localDate: "2026-01-01", status: "done" as const, fullMet: false }, ...run(TODAY, 32)];
  const value = overview(days);
  const start = addDays(TODAY, -31);
  const shown = [celebratedKey(start, 3), celebratedKey(start, 7), celebratedKey(start, 14), celebratedKey("life", 10), GRACE_MOMENT_KEY];
  const owedRead = (extra: readonly string[] = [], khatm = false) => ({
    owed: { celebrated: new Set([...shown, ...extra]), read: true, khatm },
  });
  // Every full week of the run is recorded, from Monday (English) and Saturday (Arabic) starts.
  const weeks = Array.from({ length: 6 }, (_, i) => [
    fullWeekKey(addDays("2026-10-12", 7 * i)),
    fullWeekKey(addDays("2026-10-10", 7 * i)),
  ]).flat();

  it.each([
    ["en", "On Wednesday, your streak reached 30 days!"],
    ["ar", "يوم الأربعاء بلغت سلسلتك ٣٠ يومًا!"],
  ] as const)("shows the milestone with its weekday once, and records its key (%s)", (language, title) => {
    const card = homeCard(value, language, { context: owedRead(weeks) });
    expect(card.model.moment?.card?.title.text).toBe(title);
    expect(card.model.moment?.keys).toContain(celebratedKey(start, 30));
    const view = renderCard(value, language, {}, { context: owedRead(weeks) });
    expect(view.getByTestId("home-moment")).toBeTruthy();
    expect(view.getByText(title)).toBeTruthy();
    view.unmount();
    // Recorded, or with the celebrations unread, nothing is owed.
    expect(homeCard(value, language, { context: owedRead([...weeks, celebratedKey(start, 30)]) }).model.moment).toBeNull();
    expect(homeCard(value, language, { context: { owed: { celebrated: new Set(), read: false, khatm: false } } }).model.moment).toBeNull();
  });

  it.each(["en", "ar"] as const)("names the count once in the moment and once in the streak line (GR3, %s)", (language) => {
    // Zayt on, so the lifetime tier's line would be due today.
    const zayt = { ...value, settings: { ...value.settings, showZayt: true } };
    const quiet = homeCard(zayt, language, { context: owedRead(weeks), showZayt: true });
    expect(quiet.model.moment?.card).toBeTruthy();
    expect(quiet.model.quietCounts).toBe(true);
    expect(quiet.model.lifetime).toBeNull();
    expect(quiet.model.notes.filter((note) => note.key.startsWith("home.grow."))).toEqual([]);
    // Once recorded, the counts come back.
    const plain = homeCard(zayt, language, { context: owedRead([...weeks, celebratedKey(start, 30)]), showZayt: true });
    expect(plain.model.quietCounts).toBe(false);
    expect(plain.model.lifetime).not.toBeNull();
    const view = renderCard(zayt, language, {}, { context: owedRead(weeks), showZayt: true });
    expect(view.getByTestId("home-moment")).toBeTruthy();
    expect(view.queryByText(plain.model.lifetime!.text)).toBeNull();
    view.unmount();
    // A moment Home still holds from an earlier build keeps them quiet for the day.
    const held = homeCard(zayt, language, { context: owedRead([...weeks, celebratedKey(start, 30)]), showZayt: true, momentOnScreen: true });
    expect(held.model.lifetime).toBeNull();
  });

  it.each(["en", "ar"] as const)("opens an owed khatm on its own screen, with the du'a apart (%s)", (language) => {
    const all = [...weeks, celebratedKey(start, 30)];
    const view = renderCard(value, language, {}, { context: owedRead(all, true) });
    expect(view.getByTestId("khatm-moment")).toBeTruthy();
    expect(view.getByText(strings[language]["se.khatm.memorized"])).toBeTruthy();
    expect(view.getByTestId("session-khatm-dua")).toBeTruthy();
    expect(view.queryByTestId("home-moment")).toBeNull();
    fireEvent.press(view.getByText(strings[language]["se.khatm.done"]));
    expect(view.queryByTestId("khatm-moment")).toBeNull();
    // The phase timer rebuilds the card from the same context, which still owes the khatm: a new
    // moment object with the same keys. Done keeps it closed (GR2-02 review).
    const evening = homeCard(value, language, { now: atLocalTime(TODAY, 19 * 60), context: owedRead(all, true) });
    expect(evening.model.moment?.khatm).toBeTruthy();
    view.rerender(cardTree(value, language, evening.model));
    expect(view.queryByTestId("khatm-moment")).toBeNull();
  });
});

describe("WirdStreakCard", () => {
  const s = strings.en;

  it.each([
    ["en", "Today's wird is open.", "Today's step: 7 new lines.", "Or any 1 page or 5 minutes", "Minimum: 1 page or 5 minutes"],
    ["ar", "وِرد اليوم مفتوح.", "خطوة اليوم: ٧ أسطر جديدة.", "ويكفي كذلك صفحة واحدة أو ٥ دقائق", "الحد الأدنى: صفحة واحدة أو ٥ دقائق"],
  ] as const)("names no amount while the resolver loads, then one step and its alternative (GR3, %s)", (language, open, step, other, minimum) => {
    // A new user: nothing memorized, today's portion has 7 new lines.
    const empty = overview([]);
    const value = { ...empty, settings: { ...empty.settings, hasPlan: true } };
    const newUser = { newLinesLeft: 7, hasMemorized: false } as const;
    const loading = homeCard(value, language, { ...newUser, step: null });
    expect(loading.model.message.text).toBe(open);
    expect(loading.model.message.text).not.toMatch(/[0-9٠-٩]/);
    const view = render(cardTree(value, language, loading.model));
    expect(view.getByText(open)).toBeTruthy();
    expect(view.getByText(minimum)).toBeTruthy();
    // The resolver answers: the same card fills the step in, and words the minimum as the other way.
    const ready = homeCard(value, language, { ...newUser, step: { kind: "memorize", href: "/hifz/memorize" } });
    expect(ready.model.minimumOther).toBe(true);
    view.rerender(cardTree(value, language, ready.model));
    expect(view.getByText(step)).toBeTruthy();
    expect(view.getByText(other)).toBeTruthy();
    expect(view.queryByText(minimum)).toBeNull();
    // A review day names the minimum as its step, so the line still says Minimum.
    const review = homeCard(overview(run(addDays(TODAY, -1), 12)), language);
    expect(review.model.minimumOther).toBe(false);
  });

  it.each([
    ["en", "Minimum: 1 page or 5 minutes"],
    ["ar", "الحد الأدنى: صفحة واحدة أو ٥ دقائق"],
  ] as const)("offers no alternative under a line that names no step (GR3 review, %s)", (language, minimum) => {
    // A memorize plan with 7 new lines left and nothing memorized; yesterday missed after 5 days.
    const memorize = { step: { kind: "memorize", href: "/hifz/memorize" }, newLinesLeft: 7, hasMemorized: false } as const;
    const morning = atLocalTime(TODAY, 9 * 60);
    const makeUp = overview(run(addDays(TODAY, -2), 5), {}, morning);
    const card = homeCard(makeUp, language, { ...memorize, now: morning });
    expect(card.model.dayState).toBe("DAY-MAKEUP");
    expect(card.model.showMinimum).toBe(true);
    expect(card.model.minimumOther).toBe(false);
    const view = render(cardTree(makeUp, language, card.model));
    expect(view.getByText(minimum)).toBeTruthy();
    expect(view.queryByText(strings[language].habitMinimumOr.replace(/\{\{.*/, ""), { exact: false })).toBeNull();
    view.unmount();
    // An earn-back day names its path, not the step.
    const earnBack = homeCard(overview(run(addDays(TODAY, -3), 9)), language, memorize);
    expect(earnBack.model.dayState).toBe("DAY-EARNBACK");
    expect(earnBack.model.showMinimum).toBe(true);
    expect(earnBack.model.minimumOther).toBe(false);
  });

  it("names no amount in the stake and make-up lines while the resolver loads (GR3)", () => {
    const evening = atLocalTime(TODAY, 21 * 60 + 30);
    const open = overview(run(addDays(TODAY, -1), 40), {}, evening);
    const card = homeCard(open, "en", { now: evening, step: null });
    expect(card.model.message.key).toBe("home.open.pending");
    // With the step known the same evening names the stake and its amount.
    expect(homeCard(open, "en", { now: evening }).model.message.key).toMatch(/^home\.open\.(graceStake|evening)$/);
    const morning = atLocalTime(TODAY, 9 * 60);
    const makeUp = homeCard(overview(run(addDays(TODAY, -2), 40), {}, morning), "en", { now: morning, step: null });
    expect(makeUp.model.message.text).not.toMatch(/page|minute/);
    expect(homeCard(overview(run(addDays(TODAY, -2), 40), {}, morning), "en", { now: morning }).model.message.key).toMatch(/^home\.makeup/);
  });

  it("shows the alive streak on the at-risk day with progress toward the minimum (STR-03)", () => {
    const view = renderCard(overview(run(addDays(TODAY, -1), 12)));
    expect(view.getByText("Streak: 12 days")).toBeTruthy();
    expect(view.getByText("Keep your streak going today: 1 page.")).toBeTruthy();
    expect(view.getByText("Minimum: 1 page or 5 minutes")).toBeTruthy();
  });

  it("names the make-up window with its cutoff time", () => {
    const morning = atLocalTime(TODAY, 9 * 60);
    const view = renderCard(overview(run(addDays(TODAY, -2), 5), {}, morning), "en", {}, {}, morning);
    expect(view.getByText(/^Yesterday('s wird)? (still )?counts until/)).toBeTruthy();
    expect(view.getByText("Streak: 5 days")).toBeTruthy();
  });

  it("shows earn-back progress with three dots and frames a broken short streak as a fresh start", () => {
    const earnBack = renderCard(overview([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)]));
    // Yesterday, the window's first day, was missed, so only the full-wird path is left (8.2.9).
    expect(earnBack.getByText("Your streak of 9 days is on hold. The full wird today and tomorrow.")).toBeTruthy();
    expect(earnBack.getByText(strings.en["home.earnback.fresh"])).toBeTruthy();
    const fresh = renderCard(overview(run(addDays(TODAY, -3), 4)));
    expect(fresh.getByText("A new streak starts today. All it takes: 1 page.")).toBeTruthy();
    // The best streak is the one that just ended, so it is not named (2.4 bestNotJustEnded).
    expect(fresh.queryByText(/Best streak/)).toBeNull();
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
      const base = overview(days, { ...snapshot });
      return { ...base, settings: { ...base.settings, restWeekdays: rest } };
    };
    const kept = renderCard(restOverview([...run(addDays(TODAY, -1), 6), { localDate: TODAY, status: "paused", fullMet: false }]));
    expect(kept.getByText(strings.en["home.restDay"])).toBeTruthy();
    expect(kept.queryByText(/Minimum:/)).toBeNull();
    const after = renderCard(restOverview(run(addDays(TODAY, -3), 2)));
    expect(after.getByText(s.habitRestDayPlain)).toBeTruthy();
    const ar = renderCard(restOverview([...run(addDays(TODAY, -1), 6)]), "ar");
    expect(ar.getByText(strings.ar["home.restDay"])).toBeTruthy();
  });

  it("shows a grace note that can be dismissed, and opens the break sheet", () => {
    const onDismissGraceNote = jest.fn();
    const onOpenBreak = jest.fn();
    const days = [...run(addDays(TODAY, -2), 9), { localDate: addDays(TODAY, -1), status: "grace" as const, fullMet: false }];
    const view = renderCard(overview(days), "en", { onDismissGraceNote, onOpenBreak });
    // The run's only grace day was spent, so no count of zero is announced (GR1-03).
    expect(view.getByText("A grace day covered yesterday.")).toBeTruthy();
    expect(view.queryByText(/Grace days left/)).toBeNull();
    fireEvent.press(view.getByLabelText(s.habitDismiss));
    expect(onDismissGraceNote).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByText(s.habitTakeBreak));
    expect(onOpenBreak).toHaveBeenCalledTimes(1);
    const dismissed = renderCard(overview(days), "en", {}, { graceNoteDismissed: true });
    expect(dismissed.queryByText(/A grace day covered yesterday/)).toBeNull();
  });

  it("names the grace days left only while one is left (GR1-03)", () => {
    const graceAfter = (length: number) => [
      ...run(addDays(TODAY, -2), length),
      { localDate: addDays(TODAY, -1), status: "grace" as const, fullMet: false },
    ];
    const notes = (length: number, language: "en" | "ar" = "en") =>
      homeCard(overview(graceAfter(length)), language).model.notes.filter((note) => note.id === "grace.used").map((note) => note.text);
    expect(notes(9)).toEqual(["A grace day covered yesterday."]);
    expect(notes(9, "ar")).toEqual(["سدّ يوم سماح مكان الأمس."]);
    const long = notes(30);
    expect(long).toHaveLength(1);
    expect(long[0]).toMatch(/^A grace day covered yesterday\. Grace days left: [1-9]\d*\.$/);
  });

  it("uses Arabic digits and counted nouns in Arabic", () => {
    expect(renderCard(overview(run(addDays(TODAY, -1), 12)), "ar").getByText("السلسلة: ١٢ يومًا")).toBeTruthy();
    const earnBack = renderCard(overview(run(addDays(TODAY, -3), 12)), "ar");
    expect(earnBack.getByText(/سلسلتك التي بلغت ١٢ يومًا معلّقة\./)).toBeTruthy();
    const fresh = renderCard(overview(run(addDays(TODAY, -3), 5)), "ar");
    expect(fresh.getByText(/تبدأ اليوم سلسلة جديدة/)).toBeTruthy();
  });
});

describe("Home streak card model (engagement 8.3, WP-06)", () => {
  const twelve = run(addDays(TODAY, -1), 12);
  const doneToday = (fullMet = false): HabitDay[] => [...twelve, { localDate: TODAY, status: "done", fullMet }];
  const at = (minutes: number) => atLocalTime(TODAY, minutes);
  const cardAt = (days: HabitDay[], minutes: number, extra: Parameters<typeof homeCard>[2] = {}) =>
    homeCard(overview(days, {}, at(minutes)), "en", { now: at(minutes), showZayt: true, ...extra });
  const preds = (key: string) => (COPY_META as Readonly<Record<string, CopyMeta>>)[key]?.preds ?? [];

  it("notes the new Hijri year on 1 Muharram on the adjusted date, all day and in both locales (6.8)", () => {
    const value = overview(twelve, {}, at(15 * 60));
    const newYear = (date: string) => (date === addDays(TODAY, 1) ? { year: 1449, month: 1, day: 1 } : { year: 1448, month: 12, day: 29 });
    const plain = homeCard(value, "en", { now: at(15 * 60), hijri: newYear });
    expect(plain.model.notes.map((note) => note.key)).not.toContain("home.landmark.muharram");
    // With +1, today reads as tomorrow's Hijri date.
    const adjusted = { ...value, settings: { ...value.settings, hijriOffset: 1 } };
    const en = homeCard(adjusted, "en", { now: at(15 * 60), hijri: newYear });
    expect(en.model.notes.find((note) => note.key === "home.landmark.muharram")?.text).toBe("A new Hijri year starts today.");
    const ar = homeCard(adjusted, "ar", { now: at(9 * 60), hijri: newYear });
    expect(ar.model.notes.find((note) => note.key === "home.landmark.muharram")?.text).toBe("يبدأ اليوم عام هجري جديد.");
  });

  it("invites to the first ten days of Dhul-Hijjah all day with no streak, and words the last ten nights each evening (GR1-06)", () => {
    const hijri = (month: number, day: number) => () => ({ year: 1448, month, day });
    const notes = (card: ReturnType<typeof homeCard>) => card.model.notes.map((note) => note.text);
    for (const [days, minutes] of [[twelve, 9 * 60], [twelve, 15 * 60]] as const) {
      const en = notes(homeCard(overview(days, {}, at(minutes)), "en", { now: at(minutes), hijri: hijri(12, 4) }));
      expect(en).toContain("The first ten days of Dhul-Hijjah. A good stretch for your wird, as it is or a little more.");
    }
    expect(notes(homeCard(overview(twelve, {}, at(9 * 60)), "ar", { now: at(9 * 60), hijri: hijri(12, 4) }))).toContain(
      "العشر الأوائل من ذي الحجة. أيام طيبة لوِردك، كما هو أو أكثر قليلًا.",
    );
    expect(notes(homeCard(overview(twelve, {}, at(9 * 60)), "en", { now: at(9 * 60), hijri: hijri(12, 11) })).join(" ")).not.toMatch(/Dhul-Hijjah/);
    const lastTen = "The last ten nights. Your wird as it is, or a little more if you can.";
    expect(notes(homeCard(overview(twelve, {}, at(22 * 60)), "en", { now: at(22 * 60), hijri: hijri(9, 25) }))).toContain(lastTen);
    expect(notes(homeCard(overview(twelve, {}, at(10 * 60)), "en", { now: at(10 * 60), hijri: hijri(9, 25) }))).not.toContain(lastTen);
  });

  it("adds the Ramadan plan line, the last ten nights on the evening of the 20th and Eid on an open day (6.8, WP-19)", () => {
    const ramadan = (day: number) => () => ({ year: 1448, month: 9, day });
    const plan = { year: 1448, pages: 5 };
    const notes = (card: ReturnType<typeof homeCard>) => card.model.notes.map((note) => note.text);
    expect(notes(homeCard(overview(twelve, {}, at(9 * 60)), "en", { now: at(9 * 60), hijri: ramadan(7), context: { ramadanPlan: plan } }))).toContain(
      "Ramadan plan, day 7 of the month: 5 pages a day.",
    );
    expect(notes(homeCard(overview(twelve, {}, at(9 * 60)), "ar", { now: at(9 * 60), hijri: ramadan(7), context: { ramadanPlan: plan } }))).toContain(
      "خطة رمضان، اليوم ٧ من الشهر، و٥ صفحات كل يوم.",
    );
    // The last ten nights start at sunset on the 20th: the line waits for V.
    expect(notes(homeCard(overview(twelve, {}, at(9 * 60)), "en", { now: at(9 * 60), hijri: ramadan(20) }))).not.toContain(
      "The last ten nights. Your wird as it is, or a little more if you can.",
    );
    expect(notes(homeCard(overview(twelve, {}, at(22 * 60)), "en", { now: at(22 * 60), hijri: ramadan(20) }))).toContain(
      "The last ten nights. Your wird as it is, or a little more if you can.",
    );
    const eid = () => ({ year: 1448, month: 10, day: 1 });
    const open = homeCard(overview(twelve, {}, at(9 * 60)), "en", { now: at(9 * 60), hijri: eid });
    // GR1-01: the Eid line leads with the day and names no streak; it offers the step while today is open.
    const eidLine = "Eid mubarak, and enjoy the day. A wird today can be as small as 1 page, if you'd like.";
    expect(notes(open)).toContain(eidLine);
    expect(notes(homeCard(overview(twelve, {}, at(9 * 60)), "ar", { now: at(9 * 60), hijri: eid }))).toContain(
      "عيد مبارك، وطاب يومك. وإن أردت وِردًا اليوم فيكفي صفحة واحدة.",
    );
    expect(notes(open).join(" ")).not.toMatch(/streak/i);
    // Done, it asks for nothing.
    expect(notes(homeCard(overview(doneToday(), {}, at(9 * 60)), "en", { now: at(9 * 60), hijri: eid }))).not.toContain(eidLine);
    // With the streak hidden, the same line, since it names no streak.
    const hidden = overview(twelve, {}, at(9 * 60));
    const plainCard = homeCard({ ...hidden, settings: { ...hidden.settings, showStreak: false } }, "en", { now: at(9 * 60), hijri: eid });
    expect(notes(plainCard)).toContain(eidLine);
  });

  it("says the identity line once, at the first entry to steady (LS-4, 6.6)", () => {
    const steady = run(addDays(TODAY, -1), 70);
    const first = homeCard(overview(steady, {}, at(9 * 60)), "en", { now: at(9 * 60) });
    expect(first.lifecycle).toBe("LS-4");
    expect(first.model.notes.find((note) => note.key === "home.identity")).toMatchObject({ once: true, text: "Your wird is part of your days now." });
    expect(first.model.firstShown).toContain("identity");
    const later = homeCard(overview(steady, {}, at(9 * 60)), "en", { now: at(9 * 60), context: { notesSeen: { identity: addDays(TODAY, -3) } } });
    expect(later.model.notes.map((note) => note.key)).not.toContain("home.identity");
    expect(homeCard(overview(twelve, {}, at(9 * 60)), "en", { now: at(9 * 60) }).lifecycle).toBe("LS-3");
  });

  it("words an open day by the real deadline: steady, a grace-stake evening, another evening and bedtime", () => {
    const day = cardAt(twelve, 15 * 60);
    expect(day.model.message.text).toBe("Keep your streak going today: 1 page.");
    expect(day.model.zayt).toMatchObject({ pose: "warm", mood: "warm" });
    const stake = cardAt(twelve, 21 * 60 + 30, { context: { storedEvening: "graceStake" } });
    expect(stake.view.evening).toBe("graceStake");
    expect(stake.model.message.text).toBe("Do 1 page tonight to keep your grace day, or 2 pages before 12:30 PM tomorrow.");
    expect(stake.model.zayt).toMatchObject({ pose: "eager", mood: "eager" });
    expect(stake.model.zayt!.speech!.key).toMatch(/^home\.z\.eager/);
    // Any other evening stays warm, and the eager lines stay with the stake evenings (D-48).
    const other = cardAt(twelve, 21 * 60 + 30, { context: { storedEvening: "gain" } });
    expect(other.model.message.text).toBe("Keep your streak going today: 1 page.");
    expect(other.model.zayt).toMatchObject({ pose: "warm", mood: "warm" });
    expect(other.model.zayt!.speech!.key).not.toMatch(/eager/);
    const bedtime = cardAt(twelve, 23 * 60 + 30);
    expect(bedtime.model.message.text).toBe(
      "Bedtime. Today's wird can still be made up tomorrow until 12:30 PM, along with tomorrow's.",
    );
    expect(bedtime.model.zayt).toMatchObject({ pose: "sit", mood: "rest" });
    expect(bedtime.model.zayt!.speech!.key).toMatch(/^home\.z\.rest/);
  });

  it("prices waiting on a lighter week's last day by the saved minimum for tomorrow (LR-6)", () => {
    const base = overview(twelve, {}, at(21 * 60 + 30));
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: TODAY, previous: DEFAULT_WIRD_MINIMUM };
    const value = { ...base, settings: { ...base.settings, minimum: lighter.minimum, storedMinimum: DEFAULT_WIRD_MINIMUM, lighter } };
    const stake = homeCard(value, "en", { now: at(21 * 60 + 30), showZayt: true, context: { storedEvening: "graceStake" } });
    // Half a page for today plus the saved page for tomorrow is 1.5 pages, named as 2, never 1.
    expect(stake.model.message.text).toBe("Do half a page tonight to keep your grace day, or 2 pages before 12:30 PM tomorrow.");
  });

  it("never turns eager for a child or with calm evenings", () => {
    const child = cardAt(twelve, 21 * 60 + 30, {
      context: { storedEvening: "graceStake" },
      settings: { ...overview(twelve).settings, profile: "child" },
    });
    expect(child.view.evening).toBe("calm");
    expect(child.model.zayt!.pose).toBe("warm");
    const calm = cardAt(twelve, 22 * 60 + 30, {
      context: { storedEvening: "calm" },
      settings: { ...overview(twelve).settings, calmEvenings: true },
    });
    expect(calm.model.zayt!.pose).toBe("warm");
  });

  it("words a covered day: kept with plan left, done, full and a milestone", () => {
    expect(cardAt(doneToday(), 15 * 60, { wirdLeft: true, planLeft: { unit: "pages", pages: 3 } }).model.message.text).toBe(
      "Today counts. Left in today's plan: 3 pages.",
    );
    const done = cardAt(doneToday(), 15 * 60);
    expect(done.model.message.text).toBe("Today's wird is done.");
    expect(done.model.zayt).toMatchObject({ pose: "done", mood: "celebrate", height: 40 });
    // The eve of 14: the next wird day reaches it.
    expect(done.model.notes.map((note) => note.text)).toContain("Tomorrow your streak can reach 14 days.");
    expect(cardAt(doneToday(true), 15 * 60).model.message.text).toBe("Today's full wird is done.");
    const milestone = cardAt([...run(addDays(TODAY, -1), 13), { localDate: TODAY, status: "done", fullMet: false }], 15 * 60);
    expect(milestone.model.title.text).toBe("Streak: 14 days");
    expect(milestone.model.message.text).toBe("A new milestone today.");
    expect(milestone.model.zayt).toMatchObject({ pose: "milestone", height: 56 });
    // GR1-01: one card, one mention of the streak, in both languages and on every pick of Zayt's line.
    const fourteen = [...run(addDays(TODAY, -1), 13), { localDate: TODAY, status: "done" as const, fullMet: false }];
    for (const language of ["en", "ar"] as const) {
      // A stored pick of a line that names the number is dropped, not kept for the day.
      for (const stored of [null, "home.z.milestone1", "home.z.milestone4"]) {
        const card = homeCard(overview(fourteen, {}, at(15 * 60)), language, {
          now: at(15 * 60),
          showZayt: true,
          context: { todaySpeech: stored ? { "DAY-DONE|milestone|milestone": stored } : {} },
        });
        expect(card.model.zayt?.speech).not.toBeNull();
        const texts = [card.model.title.text, card.model.message.text, card.model.zayt?.speech?.text ?? ""];
        expect(texts.filter((text) => text.includes(language === "en" ? "14" : "١٤"))).toHaveLength(1);
      }
    }
  });

  it("shows Zayt done once today counts toward an earn-back, as the widget does", () => {
    const card = cardAt([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)], 15 * 60);
    expect(card.model.dayState).toBe("DAY-EARNBACK");
    expect(card.model.zayt).toMatchObject({ pose: "done", mood: "celebrate" });
    expect(card.model.earnBack).toMatchObject({ done: 1, need: 3 });
    expect(card.model.earnBack!.freshDone.text).toBe("New streak started. Your wird days stay: 10.");
  });

  it("keeps the stored Zayt line for its slot, and otherwise avoids the lines of the last 10 days (D-10, 3.9)", () => {
    const first = cardAt(twelve, 15 * 60);
    const { slot, speech } = first.model.zayt!;
    const key = speech!.key;
    const avoided = cardAt(twelve, 15 * 60, { context: { recentSpeech: [{ key, date: addDays(TODAY, -3) }] } });
    expect(avoided.model.zayt!.speech!.key).not.toBe(key);
    const kept = cardAt(twelve, 15 * 60, { context: { recentSpeech: [{ key, date: addDays(TODAY, -3) }], todaySpeech: { [slot]: key } } });
    expect(kept.model.zayt!.speech!.key).toBe(key);
    // A morning line stored for the slot gives way after noon to a line with no time of day.
    const morning = cardAt(twelve, 15 * 60, { context: { todaySpeech: { [slot]: "home.z.open1" } } });
    expect(preds(morning.model.zayt!.speech!.key).filter((pred) => pred === "am" || pred === "pm")).toEqual([]);
  });

  it("shows no Zayt and no line with Show Zayt off", () => {
    expect(cardAt(twelve, 15 * 60, { showZayt: false }).model.zayt).toBeNull();
  });

  it("turns the month ring to a count once it cannot fill, then offers finish strong once (D-54)", () => {
    // 4 wird days by 13 November: 24 of 30 is out of reach, as it was yesterday.
    const sparse = [...run(addDays(TODAY, -10), 2), ...run(addDays(TODAY, -2), 2)];
    // Set up before November and started within 21 days of it, so the first week is over.
    const setupDate = addDays(TODAY, -25);
    const offered = cardAt(sparse, 15 * 60, { setupDate });
    const month = offered.model.month!;
    expect(month.progress).toBeNull();
    expect(month.line.text).toBe("This month: 4 wird days.");
    expect(month.finish).toMatchObject({ k: 15, m: 18 });
    expect(month.finish!.question.text).toBe("Finish strong: 15 of the last 18 days?");
    const accepted = cardAt(sparse, 15 * 60, {
      setupDate,
      context: { finishChoice: { month: month.id, from: TODAY, k: 15, m: 18, accepted: true } },
    });
    expect(accepted.model.month!.finish).toBeNull();
    expect(accepted.model.month!.caption!.text).toBe("Finish strong: 0 of 15.");
    const declined = cardAt(sparse, 15 * 60, {
      setupDate,
      context: { finishChoice: { month: month.id, from: TODAY, k: 15, m: 18, accepted: false } },
    });
    expect(declined.model.month!.finish).toBeNull();
    // Off hides the ring.
    expect(cardAt(sparse, 15 * 60, { setupDate, settings: { ...overview(sparse).settings, monthGoal: null } }).model.month).toBeNull();
    // In the first week the ring waits (2.6 LS-2).
    expect(cardAt(sparse, 15 * 60).model.month).toBeNull();
  });

  it("holds finish strong back after 7 days away and in the week after a return (GR1-03)", () => {
    // Away 1 to 11 November, back on the 12th: the ring is out of reach, and this is the return week.
    const back = [...run(addDays(TODAY, -12), 2), ...run(addDays(TODAY, -1), 1)];
    const card = cardAt(back, 15 * 60, { setupDate: addDays(TODAY, -25) });
    expect(card.lifecycle).toBe("LS-9");
    expect(card.model.month!.progress).toBeNull();
    expect(card.model.month!.finish).toBeNull();
    expect(card.model.firstShown.some((id) => id.startsWith("month.finish"))).toBe(false);
    // Nor on a welcome back day, still away: 1 to 11 November kept nothing after the 2nd.
    const away = cardAt(run(addDays(TODAY, -11), 2), 15 * 60, { setupDate: addDays(TODAY, -25) });
    expect(away.lifecycle).toBe("LS-6");
    expect(away.model.month?.finish ?? null).toBeNull();
  });

  it("asks finish strong on one date only, answered or not (D-54 offers once)", () => {
    const sparse = [...run(addDays(TODAY, -10), 2), ...run(addDays(TODAY, -2), 2)];
    const setupDate = addDays(TODAY, -25);
    const first = cardAt(sparse, 15 * 60, { setupDate });
    const id = `month.finish:${first.model.month!.id}`;
    expect(first.model.firstShown).toContain(id);
    // Later that day it still shows; from the next day it does not come back.
    const again = cardAt(sparse, 15 * 60, { setupDate, context: { notesSeen: { [id]: TODAY, "month.intro": TODAY } } });
    expect(again.model.month!.finish).not.toBeNull();
    expect(again.model.firstShown).not.toContain(id);
    const next = cardAt(sparse, 15 * 60, { setupDate, context: { notesSeen: { [id]: addDays(TODAY, -1) } } });
    expect(next.model.month!.finish).toBeNull();
    expect(next.model.month!.line.text).toBe("This month: 4 wird days.");
  });

  it("words one wird day in a count-only month in the singular", () => {
    const one = [{ localDate: "2026-11-01", status: "done" as const, fullMet: false }];
    const setupDate = addDays(TODAY, -25);
    expect(cardAt(one, 15 * 60, { setupDate }).model.month!.line.text).toBe("This month: 1 wird day.");
    const ar = homeCard(overview(one, {}, at(15 * 60)), "ar", { now: at(15 * 60), setupDate });
    expect(ar.model.month!.line.text).toBe("أيام الوِرد هذا الشهر: ١.");
  });

  it("keeps the month's target while yesterday can still be made up (D-54)", () => {
    // 7 to 11 November kept, the 12th open for make-up at 10:00: 5 + 18 days left reach 24 only with it.
    const five = run(addDays(TODAY, -2), 5);
    const card = cardAt(five, 10 * 60, { setupDate: addDays(TODAY, -25) });
    expect(card.model.dayState).toBe("DAY-MAKEUP");
    const month = card.model.month!;
    expect(month.line.text).toBe("This month: 5 of 24 wird days.");
    expect(month.progress).not.toBeNull();
    expect(card.view.facts.monthGoal).toMatchObject({ stillPossible: true });
  });

  it("offers Later once a day on an open day where it fits, and never on web (2.8.1)", () => {
    const offered = cardAt(twelve, 15 * 60, { laterAvailable: true, context: { laterUsed: false } });
    expect(offered.model.later!.label.text).toBe(`Later, at ${formatClockTime(at(17 * 60), "en")}`);
    expect(offered.model.later!.done.text).toBe(`Reminder moved to ${formatClockTime(at(17 * 60), "en")}.`);
    expect(cardAt(twelve, 15 * 60, { laterAvailable: false, context: { laterUsed: false } }).model.later).toBeNull();
    expect(cardAt(twelve, 15 * 60, { laterAvailable: true, context: { laterUsed: true } }).model.later).toBeNull();
    // Too close to bedtime: no point is left before R_day − 30 min.
    expect(cardAt(twelve, 21 * 60 + 30, { laterAvailable: true, context: { laterUsed: false } }).model.later).toBeNull();
    expect(cardAt(doneToday(), 15 * 60, { laterAvailable: true, context: { laterUsed: false } }).model.later).toBeNull();
  });

  it("shows a once-note on the first date only, one new one a day", () => {
    const fresh = cardAt(run(addDays(TODAY, -1), 400), 15 * 60);
    expect(fresh.model.firstShown).toEqual(["longStreak", "month.intro"]);
    expect(fresh.model.notes.some((note) => note.key === "home.grow.5")).toBe(false);
    const later = cardAt(run(addDays(TODAY, -1), 400), 15 * 60, {
      context: { notesSeen: { longStreak: addDays(TODAY, -1), "month.intro": addDays(TODAY, -1) } },
    });
    // 400 wird days is 35 past the 365 tier, so the line names the real count, not 365.
    expect(later.model.notes.map((note) => note.key)).toEqual(["home.grow.5.since"]);
    expect(later.model.notes[0].text).toBe("400 wird days so far. I can do a cartwheel. I'm as surprised as you.");
    expect(later.model.month!.caption).toBeNull();
  });

  it("picks the growth line from the real lifetime count, never a lower tier's number (5.9)", () => {
    const seen = { longStreak: addDays(TODAY, -1), "month.intro": addDays(TODAY, -1) };
    const growth = (days: number, language: "en" | "ar" = "en") =>
      homeCard(overview(run(addDays(TODAY, -1), days), {}, at(15 * 60)), language, {
        now: at(15 * 60),
        showZayt: true,
        context: { notesSeen: seen },
      }).model.notes.find((item) => item.key.startsWith("home.grow"));
    // An upgrade with 34 wird days: tier 1, worded with 34, not "Ten wird days".
    expect(growth(34)).toMatchObject({ key: "home.grow.1.since", text: "34 wird days so far. I've put up a little shelf." });
    expect(growth(34, "ar")?.text).toBe("أيام الوِرد حتى الآن: ٣٤، وقد ثبّتُّ رفًّا صغيرًا.");
    // The named line shows only on the count it names; a day past it, the real count.
    expect(growth(10)).toMatchObject({ key: "home.grow.1" });
    expect(growth(10)?.text).toMatch(/^Ten wird days/);
    expect(growth(40)?.key).toBe("home.grow.2");
    expect(growth(11)?.key).toBe("home.grow.1.since");
    expect(growth(12)?.key).toBe("home.grow.1.since");
    expect(growth(16)).toMatchObject({ key: "home.grow.1.since", text: "16 wird days so far. I've put up a little shelf." });
    expect(growth(46)?.key).toBe("home.grow.2.since");
    expect(growth(46)?.text).toMatch(/^46 wird days so far/);
    expect(growth(150)?.key).toBe("home.grow.3.since");
  });

  it("stands the lifetime tier's scene prop beside Zayt's still, from 10 wird days and never past tier 8 (5.9)", () => {
    const seen = { longStreak: addDays(TODAY, -1), "month.intro": addDays(TODAY, -1) };
    const card = (days: number, language: "en" | "ar" = "en", showZayt = true) =>
      renderCard(overview(run(addDays(TODAY, -1), days), {}, at(15 * 60)), language, {}, {
        showZayt,
        context: { notesSeen: seen },
      }, at(15 * 60));
    const prop = (view: ReturnType<typeof card>) =>
      view.UNSAFE_root.findAll((node) => typeof node.props.testID === "string" && node.props.testID.startsWith("zayt-prop-") && typeof node.type === "string").map((node) => node.props.testID);
    expect(prop(card(9))).toEqual([]);
    expect(prop(card(10))).toEqual(["zayt-prop-1"]);
    expect(prop(card(46, "ar"))).toEqual(["zayt-prop-2"]);
    expect(prop(card(1600))).toEqual(["zayt-prop-8"]);
    expect(prop(card(46, "en", false))).toEqual([]);
    // B3-FIX H1: the session end that reaches tier 1 adds the prop without remounting Zayt.
    const before = overview(run(addDays(TODAY, -1), 9), {}, at(15 * 60));
    const after = overview(run(TODAY, 10), {}, at(15 * 60));
    const build = { now: at(15 * 60), showZayt: true, context: { notesSeen: seen } };
    const view = render(cardTree(before, "en", homeCard(before, "en", build).model));
    const slot = () =>
      view.UNSAFE_root.findAll((node) => node.props.testID === "zayt-poster-layer" && typeof node.type === "string")[0];
    const first = slot();
    view.rerender(cardTree(after, "en", homeCard(after, "en", build).model));
    expect(prop(view)).toEqual(["zayt-prop-1"]);
    expect(slot()).toBe(first);

    // The line about tiers past 8 names only what is drawn: a new sparkle color, no blossom. The color
    // changes once per tier (zaytMoment), so neither locale promises a new one for each celebration.
    expect(strings.en["home.grow.more"]).not.toMatch(/blossom/);
    expect(strings.en["home.grow.more"]).not.toMatch(/each|every/i);
    expect(strings.ar["home.grow.more"]).not.toMatch(/لكل|كل احتفال/);
    expect(zaytMoment("A07", undefined, 10).sparkle).toBe(zaytMoment("A15", undefined, 10).sparkle);
  });

  it("renders Later, Start a new streak, finish strong and the rules from the card", async () => {
    const onLater = jest.fn(async () => true);
    const onToast = jest.fn();
    const view = renderCard(overview(twelve), "en", { onLater, onToast }, { laterAvailable: true, context: { laterUsed: false } });
    // The overflow menu holds Later and the rules (8.3); its items are pressed as the menu would.
    const items = () => view.UNSAFE_getByType(DropdownMenu).props.items as DropdownMenuItem[];
    expect(items().map((item) => item.key)).toEqual(["later", "info"]);
    expect(items()[0].label).toMatch(/^Later, at /);
    await act(async () => items()[0].onPress());
    await waitFor(() => expect(onLater).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/^Reminder moved to /)));

    const onDeclineEarnBack = jest.fn(async () => {});
    const earn = renderCard(overview([...run(addDays(TODAY, -3), 9), ...run(TODAY, 1)]), "en", { onDeclineEarnBack, onToast });
    fireEvent.press(earn.getByText(strings.en["home.earnback.fresh"]));
    await waitFor(() => expect(onDeclineEarnBack).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith("New streak started. Your wird days stay: 10."));

    const rules = renderCard(overview(twelve));
    expect(rules.UNSAFE_getByType(DropdownMenu).props.items.map((item: DropdownMenuItem) => item.key)).toEqual(["info"]);
    await act(async () => rules.UNSAFE_getByType(DropdownMenu).props.items[0].onPress());
    expect(await rules.findByText("A day counts when you do 1 page. More is welcome, never needed.")).toBeTruthy();
    expect(rules.queryByText(/grace day and earn one every 7/)).toBeNull();
    fireEvent.press(rules.getByText(strings.en["rules.more"]));
    expect(rules.getByText(/grace day and earn one every 7/)).toBeTruthy();
    // This streak began before the new rules, so the sheet says it keeps the earlier ones.
    expect(rules.getByText(strings.en["up.rules"])).toBeTruthy();
  });

  it("says a streak from before the new rules keeps them, and says nothing of it for a newer streak (WP-01)", async () => {
    const lines = (oldRun: boolean) =>
      streakRuleLines({ language: "en", minimum: { unit: "pages", pages: 1 }, cutoff: "12:30 PM", oldRun }, false).map(
        (line) => line.key,
      );
    expect(lines(true)).toEqual(["rules.minimum", "rules.streak", "up.rules", "rules.makeup", "rules.lifetime", "rules.why"]);
    expect(lines(false)).not.toContain("up.rules");
    const newer = renderCard(
      overview(twelve, { settings: { ...overview(twelve).settings, rules: { from: "2026-01-01", oldRulesThrough: null } } }),
    );
    await act(async () => newer.UNSAFE_getByType(DropdownMenu).props.items[0].onPress());
    expect(await newer.findByText("A day counts when you do 1 page. More is welcome, never needed.")).toBeTruthy();
    expect(newer.queryByText(strings.en["up.rules"])).toBeNull();
  });

  it("answers finish strong from the card", async () => {
    const onFinishStrong = jest.fn(async () => {});
    const sparse = [...run(addDays(TODAY, -10), 2), ...run(addDays(TODAY, -2), 2)];
    const month = renderCard(overview(sparse), "ar", { onFinishStrong }, { setupDate: addDays(TODAY, -25) });
    fireEvent.press(month.getByText(strings.ar["home.month.finishNo"]));
    await waitFor(() => expect(onFinishStrong).toHaveBeenCalledWith(false));
  });

  it("renders the open card in Arabic with Arabic digits", () => {
    const ar = homeCard(overview(twelve), "ar", { showZayt: true });
    expect(ar.model.title.text).toBe("السلسلة: ١٢ يومًا");
    expect(ar.model.message.text).toBe("اليوم يكفي صفحة واحدة لتستمر سلسلتك.");
    expect(ar.model.month!.line.text).toBe("أيام الوِرد هذا الشهر: ١٢ من ٢٤.");
  });
});

describe("off-app entry and Show streak on the Home card (D-16, 6.10, WP-07)", () => {
  const twelve = run(addDays(TODAY, -1), 12);
  const planned = (value: HabitOverview, extra: Partial<HabitOverview["settings"]> = {}): HabitOverview => ({
    ...value,
    settings: { ...value.settings, hasPlan: true, ...extra },
  });
  const items = (view: ReturnType<typeof renderCard>) => view.UNSAFE_getByType(DropdownMenu).props.items as DropdownMenuItem[];

  it("offers today, yesterday while it can be made up, and the listener, in both locales", () => {
    const morning = atLocalTime(TODAY, 9 * 60);
    const makeUp = planned(overview(run(addDays(TODAY, -2), 5), {}, morning));
    const en = homeCard(makeUp, "en", { now: morning, context: { listener: "Ustadh Ahmad" } }).model.offApp!;
    expect(en.today?.text).toBe("I did my wird away from Hafiz");
    expect(en.yesterday?.text).toMatch(/^For yesterday \(until .+\)$/);
    expect(en.listener?.text).toBe("I recited to \u2068Ustadh Ahmad\u2069");
    expect(en.done.text).toBe("Added. It counts like any wird day.");
    expect(en.undo.text).toBe("Undo");
    const ar = homeCard(makeUp, "ar", { now: morning }).model.offApp!;
    expect(ar.today?.text).toBe("أدّيت وِردي خارج حافظ");
    expect(ar.yesterday?.text).toMatch(/^عن يوم أمس \(حتى .+\)$/);
    expect(ar.listener).toBeNull();
    expect(ar.done.text).toBe("أُضيف، ويُحتسب كأي يوم وِرد.");
  });

  it("names the entry on its own when only yesterday is open, and leaves out a staged date", () => {
    const morning = atLocalTime(TODAY, 9 * 60);
    const doneToday = planned(overview([...run(addDays(TODAY, -2), 5), ...run(TODAY, 1)], {}, morning));
    // Today is done and yesterday can still be made up.
    expect(doneToday.streak.makeUpPending).toBe(true);
    const model = homeCard(doneToday, "en", { now: morning }).model;
    expect(model.offApp!.today).toBeNull();
    expect(model.offApp!.yesterday?.text).toMatch(/^I did my wird away from Hafiz: for yesterday \(until .+\)$/);
    const open = planned(overview(twelve));
    expect(homeCard(open, "en", { offAppStaged: TODAY }).model.offApp).toBeNull();
    // No plan, nothing to enter.
    expect(homeCard(overview(twelve), "en").model.offApp).toBeNull();
    // A done day offers nothing.
    expect(homeCard(planned(overview(run(TODAY, 4))), "en").model.offApp).toBeNull();
  });

  it("puts the entries in the card menu, never Later's place, and passes the target", async () => {
    const onOffApp = jest.fn();
    const view = renderCard(planned(overview(twelve)), "en", { onOffApp }, { context: { listener: "Mom" } });
    expect(items(view).map((item) => item.key)).toEqual(["offapp", "listener", "info"]);
    await act(async () => items(view)[0].onPress());
    await act(async () => items(view)[1].onPress());
    expect(onOffApp.mock.calls).toEqual([
      ["today", false],
      ["today", true],
    ]);
    // Without the handler (a screen that cannot stage) the menu has no entry.
    expect(items(renderCard(planned(overview(twelve)))).map((item) => item.key)).toEqual(["info"]);
  });

  it("with Show streak off the card uses plain forms and drops the streak goal", () => {
    const hidden = planned(overview(twelve, { goal: { target: 30, done: 12, reached: false } as HabitOverview["goal"] }), {
      showStreak: false,
    });
    const view = renderCard(hidden);
    expect(view.getByText("12 wird days")).toBeTruthy();
    expect(view.queryByText(/Streak: /)).toBeNull();
    expect(view.queryByText(/12 of 30/)).toBeNull();
    const ar = renderCard(hidden, "ar");
    expect(ar.getByText("أيام الوِرد: ١٢")).toBeTruthy();
  });

  it("lists rules.offapp and rules.hide under More", async () => {
    const view = renderCard(planned(overview(twelve)));
    await act(async () => items(view).at(-1)!.onPress());
    fireEvent.press(await view.findByText(strings.en["rules.more"]));
    expect(view.getByText(strings.en["rules.offapp"])).toBeTruthy();
    expect(view.getByText(strings.en["rules.hide"])).toBeTruthy();
  });
});

describe("links on the Home card (6.9, 3.17, WP-21)", () => {
  const links = {
    links: [],
    homeBuddies: ["Maryam", "Ali", "Huda", "Omar"],
    cheers: [
      { linkId: "l1", kind: "wave" as const, from: "Maryam", at: "2026-11-12T09:00:00Z" },
      { linkId: "l1", kind: "cheer" as const, from: "Maryam", at: "2026-11-12T10:00:00Z" },
      { linkId: "l2", kind: "heard" as const, from: "Ustadha Huda", at: "2026-11-12T11:00:00Z" },
    ],
  };

  it("shows up to 3 buddies who kept today, then 'and n more', and today's cheers", () => {
    const model = homeCard(overview(run(addDays(TODAY, -1), 12)), "en", { context: { links } }).model;
    expect(model.buddies.map((line) => line.text)).toEqual([
      "\u2068Maryam\u2069: kept today",
      "\u2068Ali\u2069: kept today",
      "\u2068Huda\u2069: kept today",
      "and 1 more",
    ]);
    // One line per sender: the latest cheer, and the teacher's "Heard you today".
    expect(model.cheers.map((line) => line.text)).toEqual([
      "A cheer from \u2068Maryam\u2069.",
      "\u2068Ustadha Huda\u2069: \"Heard you today.\"",
    ]);
    const ar = homeCard(overview(run(addDays(TODAY, -1), 12)), "ar", { context: { links } }).model;
    expect(ar.cheers.map((line) => line.text)).toEqual(["تحية من \u2068Maryam\u2069.", "\u2068Ustadha Huda\u2069: «سمعتُ منك اليوم.»"]);
  });

  it("explains days kept together in the rules only while a buddy link exists", () => {
    const keys = (together: boolean) =>
      streakRuleLines({ language: "en", minimum: { unit: "pages", pages: 1 }, cutoff: "12:30 PM", together }, true).map((line) => line.key);
    expect(keys(false)).not.toContain("rules.together");
    expect(keys(true)).toContain("rules.together");
    const withBuddy = homeCard(overview(run(addDays(TODAY, -1), 12)), "en", {
      context: { links: { ...links, links: [{ kind: "buddy" } as never] } },
    }).model;
    expect(withBuddy.hasBuddyLink).toBe(true);
  });

  it("has Zayt wave for today's cheer in place of its warm still, keeping the day's line slot (GR1-06, 5.3)", () => {
    const open = run(addDays(TODAY, -1), 12);
    const plain = homeCard(overview(open), "en", { showZayt: true }).model.zayt!;
    expect(plain.pose).toBe("warm");
    const cheered = homeCard(overview(open), "en", { showZayt: true, context: { links } }).model.zayt!;
    expect(cheered).toMatchObject({ pose: "wave", art: "wave", mood: "warm", slot: plain.slot });
    // A done day keeps its celebration still; the cheer is said on the row.
    expect(homeCard(overview(run(TODAY, 12)), "en", { showZayt: true, context: { links } }).model.zayt!.pose).toBe("done");
  });

  it("says a shared milestone of days kept together once on the buddy row, in both languages (GR1-06)", () => {
    const togetherMilestones = [{ linkId: "l1", name: "Sara", days: 30, key: "habit_celebrated_linkl1_30" }];
    const model = homeCard(overview(run(addDays(TODAY, -1), 12)), "en", { context: { links: { ...links, togetherMilestones } } }).model;
    expect(model.together.map((line) => line.text)).toEqual(["You and \u2068Sara\u2069: 30 days kept together."]);
    expect(model.togetherKeys).toEqual(["habit_celebrated_linkl1_30"]);
    const ar = homeCard(overview(run(addDays(TODAY, -1), 12)), "ar", { context: { links: { ...links, togetherMilestones } } }).model;
    expect(ar.together[0].text).toMatch(/^أنت و\u2068Sara\u2069: ٣٠ يومًا معًا\.$/);
    expect(homeCard(overview(run(addDays(TODAY, -1), 12))).model.together).toEqual([]);
  });

  it("renders the rows on the card, and nothing without links", () => {
    const view = renderCard(overview(run(addDays(TODAY, -1), 12)), "en", {}, { context: { links } });
    expect(view.getByText("A cheer from \u2068Maryam\u2069.")).toBeTruthy();
    const bare = homeCard(overview(run(addDays(TODAY, -1), 12))).model;
    expect([bare.buddies, bare.cheers, bare.hasBuddyLink]).toEqual([[], [], false]);
  });
});

describe("OffAppToast (D-16)", () => {
  afterEach(async () => {
    await offAppQueue.flush();
  });

  it("shows Added with Undo while the entry waits, and Undo drops it before it is written", async () => {
    const commit = jest.fn(async () => undefined);
    const view = render(<OffAppToast language="en" />);
    expect(view.queryByText(strings.en["home.offapp.done"])).toBeNull();
    act(() => offAppQueue.stage({ id: "toast-a", date: TODAY, target: "today", commit }));
    expect(view.getByText(strings.en["home.offapp.done"])).toBeTruthy();
    fireEvent.press(view.getByLabelText(strings.en["home.offapp.undo"]));
    expect(view.queryByText(strings.en["home.offapp.done"])).toBeNull();
    await offAppQueue.flush();
    expect(commit).not.toHaveBeenCalled();
  });

  it("writes the entry when the toast's time is up", async () => {
    jest.useFakeTimers();
    try {
      const commit = jest.fn(async () => undefined);
      const view = render(<OffAppToast language="ar" />);
      act(() => offAppQueue.stage({ id: "toast-b", date: TODAY, target: "today", commit }));
      expect(view.getByText(strings.ar["home.offapp.done"])).toBeTruthy();
      await act(async () => {
        jest.advanceTimersByTime(8_000);
      });
      expect(commit).toHaveBeenCalledTimes(1);
      expect(view.queryByText(strings.ar["home.offapp.done"])).toBeNull();
    } finally {
      jest.useRealTimers();
    }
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

  it("offers the off-app entry for each open date and closes on a tap (D-16)", () => {
    const onPress = jest.fn();
    const onClose = jest.fn();
    const view = render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir="ltr">
          <HabitBreakSheet
            open
            onClose={onClose}
            db={store.db}
            pause={null}
            language="en"
            isDark={false}
            s={s}
            offApp={{ today: s["home.offapp"], yesterday: "For yesterday (until 12:30 PM)", onPress }}
          />
        </DirectionProvider>
      </SafeAreaProvider>,
    );
    fireEvent.press(view.getByText("For yesterday (until 12:30 PM)"));
    expect(onPress).toHaveBeenCalledWith("yesterday");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(renderSheet().queryByText(s["home.offapp"])).toBeNull();
  });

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

  it("chooses the month goal and its months, and Off hides the ring (D-36, WIRD-17)", async () => {
    const view = renderSettings("ar");
    const ar = strings.ar;
    expect(await view.findByText(ar["set.month"])).toBeTruthy();
    fireEvent.press(view.getByText("٧٠٪"));
    await waitFor(async () => expect((await readHabitSettings(store.db)).monthGoal).toBe(70));
    fireEvent.press(await view.findByText(ar["set.monthCalendar.gregorian"]));
    await waitFor(async () => expect((await readHabitSettings(store.db)).monthCalendar).toBe("gregorian"));
    fireEvent.press(view.getByText(ar["set.monthOff"]));
    await waitFor(async () => expect((await readHabitSettings(store.db)).monthGoal).toBeNull());
    await waitFor(() => expect(view.queryByText(ar["set.monthCalendar"])).toBeNull());
  });

  it("sets the Hijri date adjustment from 2 days earlier to 2 days later as a synced setting (D-32, WIRD-20)", async () => {
    const view = renderSettings("ar");
    const ar = strings.ar;
    expect(await view.findByText(ar["set.hijriOffset"])).toBeTruthy();
    expect(view.getByText(ar["set.hijriOffsetHint"])).toBeTruthy();
    for (const label of ["\u2212٢", "\u2212١", "٠", "+١", "+٢"]) expect(view.getByText(label)).toBeTruthy();
    fireEvent.press(view.getByText("+١"));
    await waitFor(async () => expect((await readHabitSettings(store.db)).hijriOffset).toBe(1));
    const queued = await store.db.getAllAsync<{ row_id: string }>("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings'");
    expect(queued.map((row) => row.row_id)).toContain("habit_hijri_offset");
    fireEvent.press(view.getByText("\u2212٢"));
    await waitFor(async () => expect((await readHabitSettings(store.db)).hijriOffset).toBe(-2));
  });

  it("turns Show my streak off as a synced setting, logs the opt-out and turns it back on (6.10)", async () => {
    const s = strings.en;
    const view = renderSettings();
    expect(await view.findByText(s["set.showStreakHint"])).toBeTruthy();
    fireEvent(view.getByLabelText(s["set.showStreak"]), "valueChange", false);
    await waitFor(async () => expect((await readHabitSettings(store.db)).showStreak).toBe(false));
    const queued = await store.db.getFirstAsync<{ row_id: string }>(
      "SELECT row_id FROM sync_queue WHERE table_name = 'user_settings' AND row_id = 'habit_show_streak'",
    );
    expect(queued).toEqual({ row_id: "habit_show_streak" });
    expect((await readEngagementLog(store.db, { kinds: ["opt_out"] })).map((event) => event.key)).toEqual(["show_streak"]);
    fireEvent(view.getByLabelText(s["set.showStreak"]), "valueChange", true);
    await waitFor(async () => expect((await readHabitSettings(store.db)).showStreak).toBe(true));
  });

  it("keeps the listener's name on this device only, and Clear removes it (6.9, P-02)", async () => {
    const ar = strings.ar;
    const view = renderSettings("ar");
    const field = await view.findByLabelText(ar["set.listener"]);
    fireEvent.changeText(field, "  الأستاذ أحمد ");
    fireEvent(field, "blur");
    await waitFor(async () =>
      expect(
        await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = 'device_engagement_listener'"),
      ).toEqual({ value: "الأستاذ أحمد" }),
    );
    expect(
      await store.db.getFirstAsync("SELECT row_id FROM sync_queue WHERE row_id = 'device_engagement_listener'"),
    ).toBeNull();
    fireEvent.press(view.getByLabelText(ar["set.clear"]));
    await waitFor(() => expect(view.getAllByText(ar["set.clearHint"])).toHaveLength(2));
    fireEvent.press(view.getAllByText(ar["set.clearConfirm"]).at(-1)!);
    await waitFor(async () =>
      expect(await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = 'device_engagement_listener'")).toBeNull(),
    );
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

describe("welcome back on Home for every plan (engagement 7.4, WP-05)", () => {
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

  it("tiers by the gap: 7 to 13, 14 to 29, then 30 and over", () => {
    expect([6, 7, 13, 14, 29, 30, 120, null].map(welcomeBackTier)).toEqual([null, 7, 7, 14, 14, 30, 30, null]);
  });

  it("places one welcome back for every plan, a page plan's welcome-back review included (LR-8 fallback)", () => {
    const review = { kind: "review", href: "/flashcards/session" } as const;
    const place = (extra: Partial<Parameters<typeof welcomeBackPlacement>[0]>) =>
      welcomeBackPlacement({
        headline: "fresh_start",
        gap: 10,
        hasPlan: true,
        step: review,
        elsewhere: false,
        ...extra,
      });
    expect(place({})).toBe("engagement");
    // A page plan with pages due: the card's start opens the welcome-back review.
    expect(place({ step: { kind: "welcome_back", href: "/hifz/review" } })).toBe("engagement");
    expect(place({ step: { kind: "memorize", href: "/hifz/memorize" } })).toBe("engagement");
    expect(place({ gap: 6 })).toBeNull();
    expect(place({ headline: "at_risk" })).toBeNull();
    expect(place({ hasPlan: false })).toBeNull();
    expect(place({ step: { kind: "home", reason: "failed" } })).toBeNull();
    expect(place({ step: null })).toBeNull();
    // LS-E (2.6): normal Home while the wird is kept elsewhere.
    expect(place({ elsewhere: true })).toBeNull();
    expect(place({ elsewhere: true, gap: 45 })).toBeNull();
    expect(place({ elsewhere: true, step: { kind: "welcome_back", href: "/hifz/review" } })).toBeNull();
  });

  it("names the step the tap opens: new lines, the minimum's minutes for cards, or the minimum", () => {
    const amount = (kind: "welcome_back" | "review" | "memorize" | "cards", unit: "page" | "half" | "ayah", newLinesLeft = 0) =>
      welcomeBackStep({ step: { kind, href: "/" }, minimum: DEFAULT_WIRD_MINIMUM, unit, newLinesLeft });
    expect(amount("review", "page")).toEqual({ unit: "pages", pages: 1 });
    expect(amount("welcome_back", "page")).toEqual({ unit: "pages", pages: 1 });
    expect(amount("memorize", "page", 3)).toEqual({ unit: "newLines", lines: 3 });
    expect(amount("memorize", "page", 0)).toEqual({ unit: "pages", pages: 1 });
    expect(amount("cards", "page")).toEqual({ unit: "minutes", minutes: 5 });
    expect(amount("cards", "ayah")).toEqual({ unit: "minutes", minutes: 5 });
    expect(amount("review", "ayah")).toEqual({ unit: "minutes", minutes: 5 });
    const label = (step: ReturnType<typeof welcomeBackStep>, language: "en" | "ar") =>
      welcomeBackModel({ ...base, gap: 9, step, language })!.options[0].label;
    expect(label(amount("memorize", "page", 3), "en")).toBe("Start with 3 new lines");
    expect(label(amount("memorize", "page", 3), "ar")).not.toMatch(/\{\{|صفح/);
  });

  it("promises a strong page only with the `wb` predicate, and names the wird days", () => {
    for (const language of ["en", "ar"] as const) {
      const s = strings[language];
      const wb = welcomeBackModel({ ...base, language, gap: 9, wbMode: true })!;
      const plain = welcomeBackModel({ ...base, language, gap: 9 })!;
      expect(wb.keys).toContain("wb.body7");
      expect(plain.keys).toContain("wb.body7.plain");
      expect(plain.keys).not.toContain("wb.body7");
      expect(plain.title).toBe(s["wb.title"]);
      expect(plain.body).not.toMatch(/\{\{/);
    }
    expect(welcomeBackModel({ ...base, gap: 9 })!.body).toBe("Wird days so far: 40. A short review is a good start.");
    expect(welcomeBackModel({ ...base, gap: 6 })).toBeNull();
  });

  it("offers each tier's options, no lighter week where it would ask the same, and reminders only when stopped", () => {
    const options = (gap: number, extra: Partial<typeof base> = {}) =>
      welcomeBackModel({ ...base, gap, ...extra })!.options.map((option) => [option.kind, option.label]);
    expect(options(8)).toEqual([["start", "Start with 5 minutes"]]);
    expect(options(20)).toEqual([["start", "Start with 5 minutes"]]);
    // wb.body14 promises a light start; with the smallest minimum there is none, so the plain body stands in.
    expect(welcomeBackModel({ ...base, gap: 20 })!.keys).not.toContain("wb.body14");
    expect(welcomeBackModel({ ...base, gap: 20 })!.body).toBe("Wird days so far: 40. A short review is a good start.");
    expect(options(45)).toEqual([["usual", strings.en["wb.usual"]]]);
    expect(options(45, { remindersStopped: true }).map(([kind]) => kind)).toEqual(["usual", "reminders"]);
    // wb.body30 names a lighter week, which the smallest minimum cannot give.
    expect(welcomeBackModel({ ...base, gap: 45 })!.keys).not.toContain("wb.body30");
    for (const gap of [8, 20, 45]) {
      const model = welcomeBackModel({ ...base, gap })!;
      expect(model.keys.some((key) => key === "wb.lighter" || key === "wb.lighterWeek")).toBe(false);
      expect(model.skip).toBe(strings.en["wb.skip"]);
    }
  });

  it("offers a lighter week on the 14 and 30 tiers that names what counts, and the start names it once it is on (LR-6)", () => {
    const options = (gap: number, extra: Partial<typeof base> = {}) =>
      welcomeBackModel({ ...base, gap, lighter: "offer", ...extra })!.options.map((option) => [option.kind, option.label]);
    // A week away starts at the usual size.
    expect(options(8)).toEqual([["start", "Start with 5 minutes"]]);
    expect(options(20)).toEqual([
      ["lighter", "Lighter start: a day counts with 3 minutes, for 7 days"],
      ["start", "Start with 5 minutes"],
    ]);
    expect(welcomeBackModel({ ...base, gap: 20, lighter: "offer" })!.keys).toContain("wb.body14");
    expect(options(45)).toEqual([
      ["lighterWeek", "Lighter week: each day counts with 3 minutes, for 7 days"],
      ["usual", strings.en["wb.usual"]],
    ]);
    // Chosen: the step is already the lighter minimum, so the start names it and nothing else is offered.
    const on = { step: lighter, lighter: "on" } as const;
    expect(options(20, on)).toEqual([["start", "Start with 3 minutes"]]);
    expect(options(45, on)).toEqual([["start", "Start with 3 minutes"]]);
    expect(welcomeBackModel({ ...base, gap: 45, ...on })!.keys).toContain("wb.body30");
    for (const gap of [20, 45]) {
      const ar = welcomeBackModel({ ...base, gap, lighter: "offer", language: "ar" })!;
      expect(ar.options[0].label).toMatch(/٣ دقائق.*سبعة أيام/);
    }
  });

  it("builds the lighter week from the saved minimum, for 7 dates, and only where it asks less", () => {
    expect(lighterWeek({ pages: 1, minutes: 5 }, TODAY)).toEqual({
      minimum: { pages: 0.5, minutes: 3 },
      until: addDays(TODAY, 6),
      previous: { pages: 1, minutes: 5 },
    });
    expect(lighterWeek({ pages: 0.5, minutes: 3 }, TODAY)).toBeNull();
    const choice = (stored: WirdMinimum, unit: "page" | "ayah", lighterStart: LighterStart | null = null) =>
      lighterChoice({ stored, lighter: lighterStart, today: TODAY, unit, stepKind: "review" });
    expect(choice({ pages: 1, minutes: 5 }, "page")).toBe("offer");
    // Half a page is already the smallest page option; an ayah plan counts minutes, which can still drop.
    expect(choice({ pages: 0.5, minutes: 5 }, "page")).toBe("none");
    expect(choice({ pages: 0.5, minutes: 5 }, "ayah")).toBe("offer");
    expect(choice({ pages: 1, minutes: 3 }, "ayah")).toBe("none");
    const week = lighterWeek({ pages: 1, minutes: 5 }, addDays(TODAY, -2))!;
    expect(choice({ pages: 1, minutes: 5 }, "page", week)).toBe("on");
    // A week that ended, or a minimum changed in Settings since, no longer holds.
    expect(choice({ pages: 1, minutes: 5 }, "page", lighterWeek({ pages: 1, minutes: 5 }, addDays(TODAY, -7)))).toBe("offer");
    expect(choice({ pages: 2, minutes: 5 }, "page", week)).toBe("offer");
    // New lines to memorize keep the day at any size, so the start names them and no lighter size is offered.
    const memorize = { stored: { pages: 1, minutes: 5 }, today: TODAY, unit: "page" as const, stepKind: "memorize" as const };
    expect(lighterChoice({ ...memorize, lighter: null })).toBe("none");
    expect(lighterChoice({ ...memorize, lighter: week })).toBe("on");
    expect(lighterChoice({ ...memorize, stepKind: "welcome_back", lighter: null })).toBe("offer");
  });

  it("asks what got in the way until answered, speaks as Zayt only with Show Zayt, and has no adult line for a child", () => {
    const asked = welcomeBackModel({ ...base, gap: 10 })!;
    expect(asked.ask?.answers.map((item) => item.answer)).toEqual([...WB_ANSWERS]);
    expect(asked.zaytLine).toBe(strings.en["wb.z"]);
    expect(welcomeBackModel({ ...base, gap: 10, answered: true })!.ask).toBeNull();
    expect(welcomeBackModel({ ...base, gap: 10, showZayt: false })!.zaytLine).toBeNull();
    for (const gap of [10, 20, 45]) {
      for (const key of welcomeBackModel({ ...base, gap, remindersStopped: true })!.keys) {
        expect([key, (COPY_META as Readonly<Record<string, CopyMeta>>)[key]?.adult === true]).toEqual([key, false]);
      }
    }
    expect(WB_ANSWERS.map(wbFollowUp)).toEqual(["excuse", "excuse", null, "move", "elsewhere", null]);
  });

  it("reads the gap and wird days without excused, paused or rest days", () => {
    const history: HabitDay[] = [...run("2026-11-01", 5), { localDate: "2026-11-05", status: "excused", fullMet: false }];
    expect(welcomeBackFacts(history, TODAY)).toEqual({ gap: 11, lifetime: 5, lastWirdDay: "2026-11-01" });
    expect(welcomeBackFacts(history, TODAY, (date) => date === "2026-11-10").gap).toBe(10);
  });

  it("gives Home one Zayt: the welcome back, then a juz notice, then the streak card", () => {
    expect(homeZaytHolder({ showZayt: true, welcomeBack: true, juzNotice: true })).toBe("welcome");
    expect(homeZaytHolder({ showZayt: true, welcomeBack: false, juzNotice: true })).toBe("juz");
    expect(homeZaytHolder({ showZayt: true, welcomeBack: false, juzNotice: false })).toBe("streak");
    expect(homeZaytHolder({ showZayt: false, welcomeBack: true, juzNotice: true })).toBeNull();
    // 5.7, D-56: never beside the reliability card.
    expect(homeZaytHolder({ showZayt: true, welcomeBack: false, juzNotice: false, reliabilityCard: true })).toBeNull();
    expect(homeZaytHolder({ showZayt: true, welcomeBack: true, juzNotice: false, reliabilityCard: true })).toBeNull();
  });

  it("shows home.elsewhere.back on a wird day after the elsewhere choice, until closed for it", () => {
    const shows = (extra: Partial<Parameters<typeof elsewhereBackShows>[0]>) =>
      elsewhereBackShows({ elsewhere: "2026-11-01", today: TODAY, doneToday: true, closedFor: null, ...extra });
    expect(shows({})).toBe(true);
    expect(shows({ elsewhere: null })).toBe(false);
    expect(shows({ elsewhere: TODAY })).toBe(false);
    expect(shows({ doneToday: false })).toBe(false);
    expect(shows({ closedFor: "2026-11-01" })).toBe(false);
    expect(shows({ closedFor: "2026-10-01" })).toBe(true);
  });
});

describe("WelcomeBackHomeCard (WP-05)", () => {
  let store: OutboxDatabase;
  const s = strings.en;
  const EPISODE = "2026-11-01";

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  function renderWelcome(props: Partial<React.ComponentProps<typeof WelcomeBackHomeCard>> = {}, language: "en" | "ar" = "en") {
    const handlers = { onStart: jest.fn(), onOpenExcuse: jest.fn(), onOpenReminderSettings: jest.fn(), onToast: jest.fn() };
    const view = render(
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
          step={{ unit: "minutes", minutes: 5 }}
          lighterStep={{ unit: "minutes", minutes: 3 }}
          lighter="none"
          lighterWeek={null}
          showZayt={false}
          elsewhereAvailable
          zaytEventId={null}
          {...handlers}
          {...props}
        />
      </DirectionProvider>,
    );
    return { view, ...handlers };
  }

  it("writes the lighter week before it opens the step, and a locked child device is not offered it (LR-6)", async () => {
    const week = { minimum: { pages: 0.5, minutes: 3 }, until: addDays(TODAY, 6), previous: { pages: 1, minutes: 5 } };
    const { view, onStart } = renderWelcome({ gap: 20, lighter: "offer", lighterWeek: week });
    fireEvent.press(await view.findByText("Lighter start: a day counts with 3 minutes, for 7 days"));
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    const settings = await readHabitSettings(store.db);
    expect(settings.lighter).toEqual(week);
    expect(minimumFor(settings, TODAY)).toEqual({ pages: 0.5, minutes: 3 });
    expect(settings.storedMinimum).toEqual({ pages: 1, minutes: 5 });
    view.unmount();
    const locked = renderWelcome({ gap: 20, lighter: "offer", lighterWeek: week, reminderChangesAllowed: false });
    expect(await locked.view.findByText("Start with 5 minutes")).toBeTruthy();
    expect(locked.view.queryByText(/Lighter start/)).toBeNull();
  });

  it("opens today's step from its start and from Skip to my wird, in both locales", async () => {
    const { view, onStart } = renderWelcome();
    fireEvent.press(await view.findByText("Start with 5 minutes"));
    fireEvent.press(view.getByText(s["wb.skip"]));
    expect(onStart).toHaveBeenCalledTimes(2);
    view.unmount();
    const ar = renderWelcome({}, "ar");
    expect(await ar.view.findByText(strings.ar["wb.title"])).toBeTruthy();
    expect(ar.view.getByText(strings.ar["wb.skip"])).toBeTruthy();
  });

  it("stores the answer on this device for the episode and offers the excuse sheet for travel", async () => {
    const { view, onOpenExcuse } = renderWelcome();
    fireEvent.press(await view.findByText(s["wb.ask.travel"]));
    fireEvent.press(await view.findByText(s["wb.ask.excuse"]));
    expect(onOpenExcuse).toHaveBeenCalledWith("travel");
    await waitFor(async () =>
      expect((await readEngagementLog(store.db, { kinds: ["return_answer"] })).map((event) => [event.key, event.data])).toEqual([
        ["travel", { episode: EPISODE, tier: 7 }],
      ]),
    );
    const queued = await store.db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM sync_queue");
    expect(queued?.n).toBe(0);
    view.unmount();
    // Once per return episode: answered here, the question does not come back.
    const again = renderWelcome();
    await again.view.findByText(s["wb.title"]);
    expect(again.view.queryByText(s["wb.ask"])).toBeNull();
    // A new episode asks again.
    again.view.unmount();
    const next = renderWelcome({ episode: "2026-11-02" });
    expect(await next.view.findByText(s["wb.ask"])).toBeTruthy();
  });

  it("opens the reminder time for work, and keeps the wird elsewhere on every device", async () => {
    const { view, onOpenReminderSettings, onToast } = renderWelcome();
    fireEvent.press(await view.findByText(s["wb.ask.work"]));
    fireEvent.press(await view.findByText(s["wb.ask.move"]));
    expect(onOpenReminderSettings).toHaveBeenCalledTimes(1);
    view.unmount();

    const elsewhere = renderWelcome({ episode: "2026-10-20" });
    fireEvent.press(await elsewhere.view.findByText(s["wb.ask.elsewhere"]));
    expect(await elsewhere.view.findByText(s["wb.elsewhere.body"])).toBeTruthy();
    fireEvent.press(elsewhere.view.getByText(s["wb.elsewhere.keep"]));
    await waitFor(() => expect(elsewhere.onToast).toHaveBeenCalledWith(s["toast.elsewhere"]));
    expect((await readHabitSettings(store.db)).elsewhere).toBe(TODAY);
    const queued = await store.db.getFirstAsync<{ row_id: string }>("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings'");
    expect(queued).toEqual({ row_id: "habit_elsewhere" });
    expect(onToast).not.toHaveBeenCalled();
  });

  it("leaves the elsewhere choice out where an older app on the account would not honor it", async () => {
    const { view } = renderWelcome({ elsewhereAvailable: false });
    fireEvent.press(await view.findByText(s["wb.ask.elsewhere"]));
    expect(await view.findByText(s["wb.elsewhere.back"])).toBeTruthy();
    expect(view.queryByText(s["wb.elsewhere.keep"])).toBeNull();
  });

  it("turns reminders back on from the 30-day card, ending the elsewhere choice", async () => {
    await store.db.runAsync("INSERT INTO user_settings (key, value, updated_at) VALUES ('notif_pref_enabled', 'off', '2026-11-01T00:00:00Z')");
    await store.db.runAsync("INSERT INTO user_settings (key, value, updated_at) VALUES ('habit_elsewhere', '2026-10-01', '2026-11-01T00:00:00Z')");
    const { view, onOpenReminderSettings } = renderWelcome({ gap: 40 });
    expect(await view.findByText(s["wb.usual"])).toBeTruthy();
    fireEvent.press(view.getByText(s["wb.reminders"]));
    await waitFor(() => expect(view.queryByText(s["wb.reminders"])).toBeNull());
    // Without permission on this device, the reminder settings open where it is asked.
    expect(onOpenReminderSettings).toHaveBeenCalledTimes(1);
    expect((await readReminderPrefs(store.db)).enabled).toBe(true);
    expect((await readHabitSettings(store.db)).elsewhere).toBeNull();
  });

  it("reads the reminder prefs again when Home reloads, as after a change in Settings", async () => {
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    const { view } = renderWelcome({ gap: 40, refreshKey: 0 });
    expect(await view.findByText(s["wb.reminders"])).toBeTruthy();
    // Reminders turned on in Settings > Reminders while Home stays mounted behind it.
    await writeReminderPref(store.db, { kind: "enabled", value: true });
    view.rerender(
      <DirectionProvider dir="ltr">
        <WelcomeBackHomeCard
          db={store.db}
          language="en"
          s={s}
          today={TODAY}
          episode={EPISODE}
          gap={40}
          lifetime={30}
          wbMode={false}
          step={{ unit: "minutes", minutes: 5 }}
          lighterStep={{ unit: "minutes", minutes: 3 }}
          lighter="none"
          lighterWeek={null}
          showZayt={false}
          elsewhereAvailable
          zaytEventId={null}
          onStart={jest.fn()}
          onOpenExcuse={jest.fn()}
          onOpenReminderSettings={jest.fn()}
          onToast={jest.fn()}
          refreshKey={1}
        />
      </DirectionProvider>,
    );
    await waitFor(() => expect(view.queryByText(s["wb.reminders"])).toBeNull(), { timeout: 5000 });
    expect(view.getByText(s["wb.usual"])).toBeTruthy();
  });
});

describe("HabitBreakSheet from the welcome back (WP-05)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
  });

  it("opens with the answer's reason chosen", async () => {
    const s = strings.en;
    const view = render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir="ltr">
          <HabitBreakSheet open onClose={jest.fn()} db={store.db} pause={null} language="en" isDark={false} s={s} initialReason="travel" />
        </DirectionProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() =>
      expect(view.getByRole("button", { name: s.habitExcuseTravel }).props.accessibilityState).toMatchObject({ selected: true }),
    );
  });
});

describe("Home's live Zayt (INT-02: v5 Rive playback, PHONE-1 held card)", () => {
  const twelve = run(addDays(TODAY, -1), 12);
  const at = (minutes: number) => atLocalTime(TODAY, minutes);
  const measureInWindow = jest.requireActual<{ default: { measureInWindow: jest.Mock } }>("react-native/jest/MockNativeMethods")
    .default.measureInWindow;
  const opacity = (view: ReturnType<typeof render>, layer: string) =>
    StyleSheet.flatten(view.getByTestId(layer, { includeHiddenElements: true }).props.style).opacity;

  beforeEach(() => {
    mockLiveZayt = true;
    mockRig.mounts = 0;
    mockRig.unmounts = 0;
    mockRig.scenes = [];
    measureInWindow.mockImplementation((callback: (x: number, y: number, w: number, h: number) => void) =>
      callback(20, 100, 32, 40),
    );
  });
  afterEach(() => {
    mockLiveZayt = false;
    measureInWindow.mockReset();
  });

  it("idles in the pose each Home state selects, from that pose's own Rive file", async () => {
    const { files, performances } = jest.requireActual<typeof import("@/lib/zayt/performances")>("@/lib/zayt/performances");
    const states = [
      { name: "an open day", days: twelve, minutes: 15 * 60, context: {}, art: "warm" },
      { name: "a grace-stake evening", days: twelve, minutes: 21 * 60 + 30, context: { storedEvening: "graceStake" as const }, art: "eager" },
      { name: "bedtime", days: twelve, minutes: 23 * 60 + 30, context: {}, art: "sit" },
      { name: "a done day", days: [...twelve, { localDate: TODAY, status: "done" as const, fullMet: false }], minutes: 15 * 60, context: {}, art: "shimmer" },
      { name: "a milestone", days: [...run(addDays(TODAY, -1), 13), { localDate: TODAY, status: "done" as const, fullMet: false }], minutes: 15 * 60, context: {}, art: "milestone" },
    ];
    for (const state of states) {
      mockRig.scenes = [];
      const now = at(state.minutes);
      const view = renderCard(overview(state.days, {}, now), "en", {}, { now, showZayt: true, context: state.context }, now);
      await act(async () => undefined);
      expect([state.name, mockRig.scenes.at(-1)]).toEqual([
        state.name,
        expect.objectContaining({ source: files[performances.S[state.art].light], idle: true, fps: 12, timeline: "Zayt" }),
      ]);
      expect([state.name, opacity(view, "zayt-poster-layer"), opacity(view, "zayt-surface-layer")]).toEqual([state.name, 0, 1]);
      view.unmount();
    }
  });

  it("keeps the same Rive surface through a warm return's reload and the rebuilt card", async () => {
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
    const wrap = (snapshot: HabitOverview) => (
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir="ltr">
          <Home snapshot={snapshot} />
        </DirectionProvider>
      </SafeAreaProvider>
    );
    try {
      const view = render(wrap(overview(twelve)));
      await act(async () => undefined);
      expect(mockRig.mounts).toBe(1);
      const idle = mockRig.scenes.at(-1);
      expect(idle).toMatchObject({ idle: true });

      // A return to Home loads a new overview of the same day; its context is still loading.
      view.rerender(wrap(overview(twelve)));
      await act(async () => undefined);
      expect(view.queryByTestId("streak-skeleton")).toBeNull();
      expect([mockRig.mounts, mockRig.unmounts]).toEqual([1, 0]);

      // The context lands and the card is rebuilt for the new overview, with the same pose.
      await act(async () => reloaded.resolve?.(CONTEXT));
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
  });
});
