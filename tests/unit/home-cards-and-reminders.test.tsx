import React from "react";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import { ReliabilityCard, useReliabilityIssue } from "@/components/habit/ReliabilityCard";
import { TimingOfferCard } from "@/components/habit/TimingOfferCard";
import { WirdPlanCard } from "@/components/hifz/WirdPlanCard";
import { WirdReminderBanner } from "@/components/notifications/WirdReminderBanner";
import type { AppDatabase } from "@/lib/database/types";
import { buildHomeCard, loadHomeCardContext } from "@/lib/engagement/home-load";
import { emitLinksChanged } from "@/lib/engagement/links-read";
import { dismissReliabilityCard, loadReliabilityIssue, openReliabilityFix } from "@/lib/engagement/reliability-load";
import { answerTimingOffer, loadTimingOffer, markTimingOfferShown, type TimingCardLoad } from "@/lib/engagement/timing-load";
import { useHomeCard, type HomeCardInputs } from "@/lib/engagement/use-home-card";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { parseHabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { TodayWird } from "@/lib/hifz/pages";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { openEntryRoute } from "@/lib/navigation/entry-route";
import { dismissReminderBanner, loadReminderBanner, type ReminderBanner } from "@/lib/notifications/banner";
import { deviceClock, formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import type { ReminderResponse } from "@/lib/notifications/platform-types";
import { resolveReminderHref } from "@/lib/notifications/reminder-route";
import { recordReminderOpened, requestRemindLater, rescheduleReminders } from "@/lib/notifications/schedule";
import { useReminderResponses } from "@/lib/notifications/use-reminder-scheduling";
import type { TodayPart } from "@/lib/study/today";
import { DirectionProvider } from "@/lib/ui/direction";
import { deferred } from "@/tests/jest/async";

const mockDb = { name: "isolated-home-fixture" } as unknown as AppDatabase;
let mockLaunch: ReminderResponse | null = null;
let mockLive: ((response: ReminderResponse) => void) | null = null;

jest.mock("expo-router", () => ({
  router: { push: jest.fn() },
  usePathname: () => "/(tabs)/home",
  useRootNavigationState: () => ({ key: "root" }),
  useNavigationContainerRef: () => ({ getRootState: () => undefined }),
}));
jest.mock("@/lib/database/provider", () => ({
  useDatabase: () => mockDb,
  useDatabaseStatus: () => ({ db: mockDb, isReady: true }),
}));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: () => null }));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => jest.requireActual<typeof import("@/tests/jest/settings")>("@/tests/jest/settings").makeSettings({ isDark: false, uiLanguage: "en", isLoaded: true }),
}));
jest.mock("@/lib/i18n/useStrings", () => ({
  ...jest.requireActual<typeof import("@/lib/i18n/useStrings")>("@/lib/i18n/useStrings"),
  useStrings: () => jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings").strings.en,
}));
jest.mock("@/lib/fsrs/review-events", () => ({ subscribeReviewActivity: () => () => {} }));
jest.mock("@/lib/notifications/banner", () => ({
  loadReminderBanner: jest.fn(),
  dismissReminderBanner: jest.fn(async () => undefined),
  answerRamadanOffer: jest.fn(),
}));
jest.mock("@/lib/notifications/reminder-route", () => ({ resolveReminderHref: jest.fn() }));
jest.mock("@/lib/engagement/reliability-load", () => ({
  loadReliabilityIssue: jest.fn(),
  dismissReliabilityCard: jest.fn(async () => undefined),
  openReliabilityFix: jest.fn(async () => undefined),
}));
jest.mock("@/lib/engagement/timing-load", () => ({
  loadTimingOffer: jest.fn(),
  markTimingOfferShown: jest.fn(async () => {}),
  answerTimingOffer: jest.fn(async () => {}),
}));
jest.mock("@/lib/engagement/home-load", () => ({
  HOME_LATER_AVAILABLE: false,
  buildHomeCard: jest.fn(),
  homeNextChange: jest.fn(() => null),
  loadHomeCardContext: jest.fn(),
  markHomeLaterUsed: jest.fn(),
  rememberHomeNotes: jest.fn(async () => {}),
  rememberHomeSpeech: jest.fn(async () => {}),
  saveFinishStrong: jest.fn(),
}));
jest.mock("@/lib/notifications/platform", () => ({
  reminderPlatform: {
    takeLaunchResponse: async () => mockLaunch,
    subscribeResponses: (listener: (response: ReminderResponse) => void) => {
      mockLive = listener;
      return () => { if (mockLive === listener) mockLive = null; };
    },
  },
}));
jest.mock("@/lib/navigation/entry-route", () => ({ openEntryRoute: jest.fn(async () => undefined) }));
jest.mock("@/lib/notifications/schedule", () => ({
  ...jest.requireActual<object>("@/lib/notifications/schedule"),
  rescheduleReminders: jest.fn(async () => ({})),
  requestHomeLater: jest.fn(),
  requestRemindLater: jest.fn(async () => true),
  recordReminderOpened: jest.fn(async () => undefined),
}));
jest.mock("@/lib/habit/queries", () => ({ recordOffAppDay: jest.fn() }));
jest.mock("@/lib/habit/use-habit-overview", () => ({ emitHabitChanged: jest.fn(), subscribeHabitChanged: () => () => {} }));
jest.mock("@/lib/database/user-settings", () => ({ writeUserSetting: jest.fn() }));

const en = strings.en;
const TODAY = localDateOf(new Date());

beforeEach(() => {
  jest.clearAllMocks();
  mockLaunch = null;
  mockLive = null;
});

describe("WirdPlanCard (SPEC 3.3, SBQ-03)", () => {
  const makeWird = (o: { backlog?: boolean; newLines?: number; linesToday?: number; todo?: number; unit?: "page" | "ayah" } = {}): TodayWird => {
    const page = { cardId: "page:madani15:1", tier: "recent" } as TodayWird["todo"][number];
    return {
      plan: { unit: o.unit ?? "page" },
      daily: { backlog: o.backlog ?? false },
      todo: Array.from({ length: o.todo ?? 0 }, () => page),
      done: [page],
      total: 1 + (o.todo ?? 0),
      newLines: o.newLines ?? 0,
      memorizeLinesToday: o.linesToday ?? 0,
      memorizeDoneToday: (o.linesToday ?? 0) >= (o.newLines ?? 0) && (o.linesToday ?? 0) > 0,
      remainingMinutes: 3,
      memorizedPages: 1,
    } as unknown as TodayWird;
  };
  const renderCard = (props: { wird: TodayWird | null; parts?: readonly TodayPart[] | null; secondLooksDue?: number; nextLookAt?: Date | null; language?: "en" | "ar" }) => {
    const onStartMemorize = jest.fn();
    const view = render(
      <WirdPlanCard
        wird={props.wird}
        parts={props.parts ?? null}
        deckTitle={(id) => `deck ${id}`}
        secondLooksDue={props.secondLooksDue}
        nextLookAt={props.nextLookAt}
        language={props.language ?? "en"}
        isDark={false}
        s={props.language === "ar" ? strings.ar : en}
        onStartMemorize={onStartMemorize}
      />,
    );
    return { view, onStartMemorize };
  };
  const parts: TodayPart[] = [
    { kind: "review", count: 2, unit: "pages", done: false },
    { kind: "memorize", count: 3, done: false },
    { kind: "deck", deckId: "mut", count: 0, done: true },
    { kind: "deck", deckId: "tails", count: 4, done: false },
  ];

  it("renders parts, ayah review counts in en/ar, no inline Start buttons, and no-plan copy", () => {
    const { view } = renderCard({ wird: makeWird({ newLines: 7, linesToday: 4, todo: 2 }), parts });
    for (const label of [`${en.studyStepReview}, 2`, `${en.studyPartNewLines}, 3 lines`, `deck mut, ${en.flashcardsSummaryDone}`, "deck tails, 4 cards"]) {
      expect(view.getByLabelText(label)).toBeTruthy();
    }
    expect(view.queryByText(en.hifzWirdStart)).toBeNull();
    expect(view.queryByText(en.hifzMemorizeStart)).toBeNull();
    view.unmount();

    const ayahWird = { ...makeWird({ unit: "ayah" }), done: [], total: 0 } as unknown as TodayWird;
    const ayahParts: TodayPart[] = [{ kind: "review", count: 12, unit: "ayahs", done: false }];
    const enAyah = renderCard({ wird: ayahWird, parts: ayahParts }).view;
    expect(enAyah.getByLabelText(`${en.studyStepReview}, 12 ayahs`)).toBeTruthy();
    enAyah.unmount();
    const arAyah = renderCard({ wird: ayahWird, parts: ayahParts, language: "ar" }).view;
    expect(arAyah.getByLabelText(`${strings.ar.studyStepReview}, ١٢ آية`)).toBeTruthy();
    arAyah.unmount();

    const empty = renderCard({ wird: null }).view;
    expect(empty.getByText(en.hifzSetupTitle)).toBeTruthy();
    expect(empty.queryByText(en.hifzSetupAction)).toBeNull();
  });

  it("handles second-look cues, pluralization, nextLookAt, learning-step totals, and memorize-more", () => {
    const none = renderCard({ wird: makeWird() }).view;
    expect(none.queryByText(en.hifzSecondLookReady)).toBeNull();
    none.unmount();

    for (const today of [makeWird(), makeWird({ backlog: true, newLines: 5, todo: 2 })]) {
      const { view, onStartMemorize } = renderCard({ wird: today, secondLooksDue: 1 });
      expect(view.queryByText(en.hifzMemorizeStart)).toBeNull();
      fireEvent.press(view.getByRole("button", { name: `${en.hifzSecondLookReady}, ${en.hifzSecondLookAction}` }));
      expect(onStartMemorize).toHaveBeenCalledTimes(1);
      view.unmount();
    }

    const enTwo = renderCard({ wird: makeWird(), secondLooksDue: 2 }).view;
    expect(enTwo.getByText("2 second looks ready")).toBeTruthy();
    enTwo.unmount();
    const arTwo = renderCard({ wird: makeWird(), secondLooksDue: 2, language: "ar" }).view;
    expect(arTwo.getByText(interpolate(strings.ar.hifzSecondLooksReady, { n: "٢" }))).toBeTruthy();
    expect(arTwo.getByText(strings.ar.hifzSecondLookAction)).toBeTruthy();
    arTwo.unmount();

    const nextLookAt = new Date(2026, 10, 14, 10, 0);
    const soon = renderCard({ wird: makeWird(), nextLookAt }).view;
    expect(soon.getByText("Second look at 10:00 AM")).toBeTruthy();
    soon.unmount();
    const due = renderCard({ wird: makeWird(), secondLooksDue: 1, nextLookAt }).view;
    expect(due.queryByText("Second look at 10:00 AM")).toBeNull();
    expect(due.getByText(en.hifzSecondLookReady)).toBeTruthy();
    due.unmount();

    const page = { cardId: "page:madani15:1", tier: "long_term" } as TodayWird["todo"][number];
    const learning = renderCard({ wird: { ...makeWird(), todo: [page], done: [page], total: 1 } as unknown as TodayWird }).view;
    expect(learning.getByText("1 / 1")).toBeTruthy();
    learning.unmount();

    const { view: done, onStartMemorize } = renderCard({ wird: makeWird({ newLines: 7, linesToday: 12, todo: 2 }) });
    fireEvent.press(done.getByText(en.hifzMemorizeMore));
    expect(onStartMemorize).toHaveBeenCalledTimes(1);
    done.unmount();
    expect(renderCard({ wird: makeWird({ newLines: 7, todo: 2 }) }).view.queryByText(en.hifzMemorizeMore)).toBeNull();
  });
});

describe("WirdReminderBanner (REMIND-06)", () => {
  const wirdBanner: Extract<ReminderBanner, { kind: "reminder" }> = {
    kind: "reminder",
    type: "wird_reminder",
    localDate: "2026-11-25",
    title: "Time for your wird",
    body: "Your review is ready.",
    route: "wird",
  };
  const renderBanner = async (props: React.ComponentProps<typeof WirdReminderBanner> = {}) => {
    const view = render(<WirdReminderBanner {...props} />);
    await waitFor(() => expect(view.getByText(wirdBanner.title)).toBeTruthy());
    return view;
  };
  beforeEach(() => jest.mocked(loadReminderBanner).mockResolvedValue(wirdBanner));

  it("opens resolved step once and dismisses, stays when home-only, and hides Start when unstartable", async () => {
    jest.mocked(resolveReminderHref).mockResolvedValue("/hifz/review");
    const view = await renderBanner();
    await act(async () => {
      fireEvent.press(view.getByText(en.notifBannerStart));
      fireEvent.press(view.getByText(en.notifBannerStart));
    });
    expect(resolveReminderHref).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/hifz/review");
    expect(dismissReminderBanner).toHaveBeenCalledTimes(1);
    view.unmount();

    jest.clearAllMocks();
    jest.mocked(loadReminderBanner).mockResolvedValue(wirdBanner);
    jest.mocked(resolveReminderHref).mockResolvedValue("/(tabs)/home");
    const stay = await renderBanner();
    await act(async () => { fireEvent.press(stay.getByText(en.notifBannerStart)); });
    expect(dismissReminderBanner).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(stay.getByText(wirdBanner.title)).toBeTruthy();
    stay.unmount();

    const noStart = await renderBanner({ wirdStartable: false });
    expect(noStart.queryByText(en.notifBannerStart)).toBeNull();
  });

  it("defers wird banner to Home streak card while keeping review_reminder and friday_kahf banners", async () => {
    const hidden = render(<WirdReminderBanner streakCardShown />);
    await waitFor(() => expect(loadReminderBanner).toHaveBeenCalled());
    await act(async () => {});
    expect(hidden.queryByText(wirdBanner.title)).toBeNull();
    expect(loadReminderBanner).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ streakCardShown: true }));
    hidden.unmount();

    for (const other of [
      { ...wirdBanner, type: "review_reminder" as const, title: "Second sitting" },
      { ...wirdBanner, type: "friday_kahf" as const, title: "Friday al-Kahf", route: "kahf" as const },
    ]) {
      jest.mocked(loadReminderBanner).mockResolvedValue(other);
      const shown = render(<WirdReminderBanner streakCardShown />);
      await waitFor(() => expect(shown.getByText(other.title)).toBeTruthy());
      shown.unmount();
    }
  });
});

describe("ReliabilityCard (3.13, REMIND-09)", () => {
  const REL_TODAY = "2026-11-29";
  function HomeSlot({ language }: { language: "en" | "ar" }) {
    const { issue, dismiss } = useReliabilityIssue(mockDb, REL_TODAY);
    return <ReliabilityCard issue={issue} onDismiss={dismiss} language={language} s={strings[language]} />;
  }
  const renderCard = async (language: "en" | "ar") => {
    const view = render(
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        <HomeSlot language={language} />
      </DirectionProvider>,
    );
    await act(async () => {});
    return view;
  };

  it("renders exact/blocked/battery/null issues in en/ar, opens fix without hiding, and dismisses", async () => {
    jest.mocked(loadReliabilityIssue).mockResolvedValue("exact");
    const exact = await renderCard("en");
    expect(exact.getByText("Reminders may not arrive")).toBeTruthy();
    expect(exact.getByText("Your last reminders arrived late. Allowing exact times lets each one arrive at its time.")).toBeTruthy();
    await act(async () => { fireEvent.press(exact.getByText("Open settings")); });
    expect(openReliabilityFix).toHaveBeenCalledWith("exact");
    expect(exact.getByTestId("reliability-card")).toBeTruthy();
    exact.unmount();

    jest.mocked(loadReliabilityIssue).mockResolvedValue("blocked");
    const blocked = await renderCard("ar");
    expect(blocked.getByText("قد لا تصل التذكيرات")).toBeTruthy();
    expect(blocked.getByText("الإشعارات متوقفة لحافظ على هذا الهاتف، وبتفعيلها يصلك تذكير الوِرد.")).toBeTruthy();
    expect(blocked.getByText("فتح الإعدادات")).toBeTruthy();
    await act(async () => { fireEvent.press(blocked.getByText(strings.ar.habitDismiss)); });
    expect(dismissReliabilityCard).toHaveBeenCalledWith(mockDb, REL_TODAY);
    expect(blocked.queryByTestId("reliability-card")).toBeNull();
    blocked.unmount();

    jest.mocked(loadReliabilityIssue).mockResolvedValue("battery");
    const battery = await renderCard("en");
    expect(battery.getByText(en["home.reliable.battery"])).toBeTruthy();
    battery.unmount();

    jest.mocked(loadReliabilityIssue).mockResolvedValue(null);
    const none = await renderCard("en");
    expect(none.queryByTestId("reliability-card")).toBeNull();
  });
});

describe("TimingOfferCard (REMIND-08)", () => {
  const ANCHOR = { kind: "prayer" as const, prayer: "fajr" as const, offsetMinutes: 35 };
  const makeOverview = (): HabitOverview => {
    const days = [{ localDate: addDays(TODAY, -1), status: "done" as const, fullMet: false }];
    const snapshot = buildHabitSnapshot({
      days,
      today: TODAY,
      now: deviceClock.at(TODAY, 15 * 60),
      makeUpCutoff: deviceClock.at(TODAY, 12 * 60 + 30),
      pause: null,
      goal: null,
    });
    return { ...snapshot, settings: { ...parseHabitSettings(new Map()), minimum: DEFAULT_WIRD_MINIMUM, rules: DEFAULT_HABIT_RULES }, days, minimumProgressToday: 1 };
  };
  const renderCard = (language: "en" | "ar") =>
    render(
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        <TimingOfferCard db={mockDb} overview={makeOverview()} language={language} s={strings[language]} />
      </DirectionProvider>,
    );
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  it("renders starts-fade and 90-day-answer fade (D-53) in en/ar, records answers, and handles suggest & empty", async () => {
    const at = deviceClock.at(TODAY, 21 * 60);
    const startsLoad: TimingCardLoad = { offer: { kind: "fade", at, usual: 20 * 60, because: "starts" }, anchorKey: "prayer:fajr:35", anchor: ANCHOR };
    for (const language of ["en", "ar"] as const) {
      jest.mocked(loadTimingOffer).mockResolvedValue(startsLoad);
      const s = strings[language];
      const view = renderCard(language);
      await settle();
      expect(view.getByText(interpolate(s["home.fade.offer"], { time: formatClockMinutesForDisplay(21 * 60, language) }))).toBeTruthy();
      expect(markTimingOfferShown).toHaveBeenCalledWith(mockDb, startsLoad);
      fireEvent.press(view.getByText(s["home.fade.yes"]));
      await settle();
      expect(answerTimingOffer).toHaveBeenLastCalledWith(mockDb, startsLoad, "accept");
      expect(rescheduleReminders).toHaveBeenCalled();
      expect(view.queryByText(s["home.fade.no"])).toBeNull();
      view.unmount();
    }

    jest.mocked(loadTimingOffer).mockResolvedValue({ offer: { kind: "fade", at, usual: 20 * 60, because: "answer" }, anchorKey: "prayer:fajr:35", anchor: ANCHOR });
    for (const language of ["en", "ar"] as const) {
      const s = strings[language];
      const view = renderCard(language);
      await settle();
      expect(view.getByText(s["home.motivation.fadeOffer"])).toBeTruthy();
      expect(view.queryByText(interpolate(s["home.fade.offer"], { time: formatClockMinutesForDisplay(21 * 60, language) }))).toBeNull();
      expect(view.getByText(s["home.fade.yes"])).toBeTruthy();
      view.unmount();
    }

    jest.mocked(loadTimingOffer).mockResolvedValue({
      offer: { kind: "suggest", suggestion: { kind: "prayer", prayer: "maghrib", anchor: { kind: "prayer", prayer: "maghrib", offsetMinutes: 25 } } },
      anchorKey: "prayer:fajr:35",
      anchor: ANCHOR,
    });
    const arSuggest = renderCard("ar");
    await settle();
    expect(arSuggest.getByText("بدايتك في الغالب بعد المغرب. هل ننقل التذكير إلى ما بعد المغرب؟")).toBeTruthy();
    fireEvent.press(arSuggest.getByText("الإبقاء على بعد الفجر"));
    await settle();
    expect(answerTimingOffer).toHaveBeenLastCalledWith(mockDb, expect.anything(), "keep");
    arSuggest.unmount();

    jest.clearAllMocks();
    jest.mocked(loadTimingOffer).mockResolvedValue(null);
    const empty = renderCard("en");
    await settle();
    expect(empty.toJSON()).toBeNull();
    expect(markTimingOfferShown).not.toHaveBeenCalled();
  });
});

describe("useHomeCard (F3, GR3, GR2-02)", () => {
  type Props = { overview: HabitOverview };
  const inputs = { language: "en" } as unknown as HomeCardInputs;
  const overviewOn = (today: string, label: string) => ({ today, days: [], settings: {}, label } as unknown as HabitOverview);
  const cardFor = (o: HabitOverview) => ({
    from: (o as unknown as { label: string }).label,
    times: {},
    view: { deadline: { eagerStartsAt: null } },
    model: { zayt: null, firstShown: [], togetherKeys: [], later: null, earnBack: null, month: null, offApp: null },
  });
  const shownFrom = (card: unknown) => (card ? (card as { from: string }).from : null);

  beforeEach(() => {
    jest.mocked(buildHomeCard).mockImplementation(((build: { snapshot: HabitOverview }) => cardFor(build.snapshot)) as never);
  });

  it("keeps same-day card during reload, clears on day rollover, and surfaces context or build failures", async () => {
    const first = deferred<object>(), second = deferred<object>();
    jest.mocked(loadHomeCardContext).mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);
    const hook = renderHook(({ overview }: Props) => useHomeCard(mockDb, overview, inputs), { initialProps: { overview: overviewOn("2026-11-29", "first") } });
    expect(hook.result.current.card).toBeNull();
    await act(async () => { first.resolve({ todaySpeech: {} }); });
    expect(shownFrom(hook.result.current.card)).toBe("first");

    hook.rerender({ overview: overviewOn("2026-11-29", "second") });
    expect(shownFrom(hook.result.current.card)).toBe("first");
    expect(hook.result.current.failed).toBe(false);
    await act(async () => { second.resolve({ todaySpeech: {} }); });
    expect(shownFrom(hook.result.current.card)).toBe("second");

    const nextDay = deferred<object>();
    jest.mocked(loadHomeCardContext).mockReturnValueOnce(nextDay.promise as never);
    hook.rerender({ overview: overviewOn("2026-11-30", "today") });
    expect(hook.result.current.card).toBeNull();
    await act(async () => { nextDay.resolve({ todaySpeech: {} }); });
    expect(shownFrom(hook.result.current.card)).toBe("today");

    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.mocked(loadHomeCardContext).mockRejectedValueOnce(new Error("database is locked") as never);
    await act(async () => { hook.rerender({ overview: overviewOn("2026-11-30", "fail-load") }); });
    expect(hook.result.current.card).toBeNull();
    expect(hook.result.current.failed).toBe(true);
    expect(hook.result.current.pending).toBe(false);

    jest.mocked(loadHomeCardContext).mockResolvedValueOnce({ todaySpeech: {} } as never);
    await act(async () => { hook.rerender({ overview: overviewOn("2026-11-30", "recovered") }); });
    expect(shownFrom(hook.result.current.card)).toBe("recovered");

    jest.mocked(loadHomeCardContext).mockResolvedValueOnce({ todaySpeech: {} } as never);
    jest.mocked(buildHomeCard).mockImplementation(() => { throw new Error("broken"); });
    await act(async () => { hook.rerender({ overview: overviewOn("2026-11-30", "fail-build") }); });
    expect(hook.result.current.card).toBeNull();
    expect(hook.result.current.failed).toBe(true);
    warn.mockRestore();
  });

  it("shows card before resolver finishes (GR3) and defers links-change reload until focused (GR2-02)", async () => {
    jest.mocked(loadHomeCardContext).mockResolvedValue({ todaySpeech: {} } as never);
    const today = overviewOn("2026-12-04", "today");
    const stepHook = renderHook(({ step }: { step: HomeCardInputs }) => useHomeCard(mockDb, today, step), {
      initialProps: { step: { language: "en", step: null } as unknown as HomeCardInputs },
    });
    await act(async () => {});
    expect(shownFrom(stepHook.result.current.card)).toBe("today");
    expect(stepHook.result.current.pending).toBe(false);
    expect(jest.mocked(buildHomeCard).mock.calls.at(-1)?.[0]).toMatchObject({ step: null });
    const memorize = { kind: "memorize", href: "/hifz/memorize" };
    stepHook.rerender({ step: { language: "en", step: memorize } as unknown as HomeCardInputs });
    expect(jest.mocked(buildHomeCard).mock.calls.at(-1)?.[0]).toMatchObject({ step: memorize });
    expect(shownFrom(stepHook.result.current.card)).toBe("today");
    stepHook.unmount();

    jest.mocked(loadHomeCardContext).mockReset().mockResolvedValue({ todaySpeech: {} } as never);
    const focused = { current: true };
    const focusedOverview = overviewOn("2026-12-05", "today");
    renderHook(() => useHomeCard(mockDb, focusedOverview, inputs, { focused }));
    await act(async () => {});
    expect(loadHomeCardContext).toHaveBeenCalledTimes(1);
    focused.current = false;
    await act(async () => { emitLinksChanged(); });
    expect(loadHomeCardContext).toHaveBeenCalledTimes(1);
    focused.current = true;
    await act(async () => { emitLinksChanged(); });
    expect(loadHomeCardContext).toHaveBeenCalledTimes(2);
  });
});

describe("useReminderResponses (NOT-05b, 7.4)", () => {
  const data: ReminderResponse["data"] = {
    source: "hafiz-reminder",
    logId: "notif-1",
    type: "wird_reminder",
    localDate: "2026-11-14",
    route: "wird",
    at: Date.UTC(2026, 10, 14, 5, 0),
    contentKey: "synthetic",
  };

  it("handles remind_later and open launch actions without cross-firing", async () => {
    mockLaunch = { data, action: "remind_later" };
    const r1 = renderHook(() => useReminderResponses());
    await waitFor(() => expect(requestRemindLater).toHaveBeenCalledWith(mockDb, mockLaunch));
    expect(recordReminderOpened).not.toHaveBeenCalled();
    r1.unmount();

    jest.clearAllMocks();
    mockLaunch = { data: { ...data, logId: "notif-open-1" }, action: "open" } as ReminderResponse;
    renderHook(() => useReminderResponses());
    await waitFor(() => expect(recordReminderOpened).toHaveBeenCalledWith(mockDb, mockLaunch));
    expect(requestRemindLater).not.toHaveBeenCalled();
  });

  it("deduplicates live + launch remind_later and double-delivered plain taps", async () => {
    const live: ReminderResponse = { data: { ...data, logId: "notif-live" }, action: "remind_later" };
    const first = renderHook(() => useReminderResponses());
    await waitFor(() => expect(mockLive).not.toBeNull());
    act(() => { mockLive!(live); });
    expect(requestRemindLater).toHaveBeenCalledTimes(1);

    mockLaunch = live;
    first.unmount();
    const second = renderHook(() => useReminderResponses());
    await waitFor(() => expect(mockLive).not.toBeNull());
    act(() => { mockLive!(live); });
    await act(async () => {});
    expect(requestRemindLater).toHaveBeenCalledTimes(1);
    second.unmount();

    const tap: ReminderResponse = { data: { ...data, logId: "notif-tap" }, action: "open" };
    mockLaunch = tap;
    renderHook(() => useReminderResponses());
    await waitFor(() => expect(mockLive).not.toBeNull());
    act(() => { mockLive!(tap); });
    await act(async () => {});
    expect(recordReminderOpened).toHaveBeenCalledTimes(1);
    expect(openEntryRoute).toHaveBeenCalledTimes(1);
    expect(openEntryRoute).toHaveBeenCalledWith(mockDb, data.route, { pathname: "/(tabs)/home", getRootState: expect.any(Function) });
  });

  it("opens Home for comeback notifications from both cold and warm starts", async () => {
    const comeback: ReminderResponse["data"] = { ...data, logId: "notif-back", type: "comeback", route: "home" };
    mockLaunch = { data: comeback, action: "open" } as ReminderResponse;
    const cold = renderHook(() => useReminderResponses());
    await waitFor(() => expect(openEntryRoute).toHaveBeenCalledTimes(1));
    expect(openEntryRoute).toHaveBeenCalledWith(mockDb, "home", { pathname: "/(tabs)/home", getRootState: expect.any(Function) });
    cold.unmount();

    jest.clearAllMocks();
    mockLaunch = null;
    renderHook(() => useReminderResponses());
    await waitFor(() => expect(mockLive).not.toBeNull());
    act(() => { mockLive!({ data: { ...comeback, logId: "notif-back-warm" }, action: "open" } as ReminderResponse); });
    await waitFor(() => expect(openEntryRoute).toHaveBeenCalledTimes(1));
    expect(jest.mocked(openEntryRoute).mock.calls[0][1]).toBe("home");
  });
});
