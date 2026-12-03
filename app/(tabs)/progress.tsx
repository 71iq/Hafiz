import { isFullDay } from "@/lib/engagement/facts";
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { View, Text, ScrollView, Pressable } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { router, useLocalSearchParams, type Href } from "expo-router";
import { AlertCircle, BarChart3, BookOpen, ChevronLeft, ChevronRight, Trophy } from "lucide-react-native";
import { AccountPromoCard } from "@/components/auth/AccountPromoCard";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  Screen,
  ScreenScrollView,
  TAB_SCREEN_BOTTOM_INSET,
  useScreenContentLayout,
} from "@/components/ui/ScreenContent";
import { OverlayBody, OverlayHeader, ResponsiveModal } from "@/components/ui/ResponsiveOverlay";
import { ActivityHeatmap } from "@/components/progress/ActivityHeatmap";
import { DefaultDeckProgressChart } from "@/components/progress/DefaultDeckProgressChart";
import { ProgressStats, type ProgressStatItem } from "@/components/progress/ProgressStats";
import { SurahProgressBrowser, SurahProgressList } from "@/components/progress/SurahProgressList";
import { AchievementBadge } from "@/components/achievements/AchievementBadge";
import { AchievementGrid } from "@/components/achievements/AchievementGrid";
import { DeckCardsSheet } from "@/components/flashcards/DeckCardsSheet";
import { useStrings, interpolate } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { useDatabase } from "@/lib/database/provider";
import { useAccountPromo } from "@/lib/auth/account-promo";
import { consistencyFromHabit, loadStudyMetrics, type StudyMetrics } from "@/lib/progress/metrics";
import { useHabitOverview } from "@/lib/habit/use-habit-overview";
import { readSelfReportedDates } from "@/lib/habit/queries";
import { lifetimeWirdDays, toDayMap } from "@/lib/habit/streak";
import { nextLocalMidnight, useDayBoundaryRefresh } from "@/lib/habit/use-day-boundary";
import { HifzProgressCard } from "@/components/hifz/HifzProgressCard";
import { loadHifzProgress, type HifzProgress } from "@/lib/hifz/progress";
import { effectiveWeekStart } from "@/lib/habit/settings";
import { formatNumber } from "@/lib/i18n/count";
import type { DayStatus } from "@/lib/habit/types";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { getAchievementDashboard, type AchievementDashboard } from "@/lib/achievements/queries";
import { getAchievementDefinition } from "@/lib/achievements/catalog";
import { getReflectionJourneySummary } from "@/lib/reflection-journey/queries";
import type { ReflectionJourneySummary } from "@/lib/reflection-journey/types";
import { DESKTOP_CONTENT_MAX_WIDTH } from "@/lib/ui/viewport";
import {
  getDefaultDeckProgress,
  getLocalSurahProgress,
  type DefaultDeckProgressItem,
  type ProfileSurahProgress,
} from "@/lib/profile/progress";
import { subscribeSyncCompleted } from "@/lib/sync/events";
import { resolveStudy } from "@/lib/study/resolve";
import { textStartStyle } from "@/lib/ui/direction";
import { errorIconColor } from "@/lib/ui/theme-icons";
import { isBoardEnabled } from "@/lib/board/config";
import { SecondaryDestinations } from "@/components/ui/SecondaryDestinations";
import { LongTermRows } from "@/components/progress/LongTermRows";
import { readCelebrated } from "@/lib/habit/settings";
import { monthGoalForSettings } from "@/lib/engagement/month";
import { progressRecordsOf } from "@/lib/engagement/records";
import { renderCopy } from "@/lib/engagement/copy";
import { loadLongTermProgress, type LongTermProgress } from "@/lib/engagement/roadmap";
import { readHifzPlan } from "@/lib/hifz/plan";
import { hijriDateOf } from "@/lib/notifications/ramadan";
import { addDays } from "@/lib/habit/dates";

export default function ProgressScreen() {
  const s = useStrings();
  const { isDark, isRTL, uiLanguage, effectiveTheme } = useSettings();
  const db = useDatabase();
  const { isLaptop } = useScreenContentLayout({ maxWidth: DESKTOP_CONTENT_MAX_WIDTH });

  const { overview: habit, failed: habitFailed } = useHabitOverview(db);
  // 6.2: wird days entered away from Hafiz with no review here, outlined on the heatmap.
  const [selfReported, setSelfReported] = useState<ReadonlySet<string>>(() => new Set());
  const [metrics, setMetrics] = useState<StudyMetrics | null>(null);
  const [metricsStatus, setMetricsStatus] = useState<"loading" | "ready" | "error">("loading");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [surahProgress, setSurahProgress] = useState<ProfileSurahProgress[]>([]);
  const [defaultDeckProgress, setDefaultDeckProgress] = useState<DefaultDeckProgressItem[]>([]);
  const [achievementDashboard, setAchievementDashboard] = useState<AchievementDashboard | null>(null);
  const [journeySummary, setJourneySummary] = useState<ReflectionJourneySummary | null>(null);
  // Only a successful null result means there is no plan and setup can be offered.
  const [hifzProgress, setHifzProgress] = useState<HifzProgress | null>();
  const [surahProgressModalOpen, setSurahProgressModalOpen] = useState(false);
  const [achievementsModalOpen, setAchievementsModalOpen] = useState(false);
  const [deckCardsTarget, setDeckCardsTarget] = useState<{ id: string; title: string } | null>(null);
  const [boundary, setBoundary] = useState<number | null>(null);
  // 6.6: the celebration keys behind "Months with the goal met", and the roadmap, pace, cycle and
  // prayer-ready rows. Each keeps its last value when a later read fails.
  const [celebrated, setCelebrated] = useState<ReadonlySet<string>>(() => new Set());
  const [longTerm, setLongTerm] = useState<LongTermProgress | null>(null);
  const latestLoad = useRef(0);
  const focused = useRef(false);
  /**
   * The empty state's start: the resolver's next step (SPEC 3.1), or Home when nothing is left. A
   * second press while it resolves opens nothing more; leaving and returning to Progress allows another.
   */
  const starting = useRef(false);
  const startStudy = useCallback(() => {
    if (starting.current) return;
    starting.current = true;
    resolveStudy(db)
      .then((step) => (step.kind === "home" ? router.navigate("/(tabs)/home") : router.push(step.href)))
      .catch((error: unknown) => {
        console.warn("[Progress] Could not open the next step:", error);
        starting.current = false;
      });
  }, [db]);
  // Home's achievement notice opens this list once through ?achievements=1.
  const { achievements: openAchievements } = useLocalSearchParams<{ achievements?: string }>();
  useEffect(() => {
    if (openAchievements !== "1") return;
    setAchievementsModalOpen(true);
    router.setParams({ achievements: undefined });
  }, [openAchievements]);

  // Each section keeps its last valid value when its query fails; the figures never fall to zero
  // for a failure. Only the latest load may publish.
  const loadData = useCallback(async () => {
    const request = ++latestLoad.current;
    const [metricsResult, achievements, decks, surahs, hifz, journey] = await Promise.allSettled([
      loadStudyMetrics(db),
      getAchievementDashboard(db),
      getDefaultDeckProgress(db),
      getLocalSurahProgress(db),
      loadHifzProgress(db),
      getReflectionJourneySummary(db),
    ]);
    // 6.2: the outline is a detail of the calendar, so a failed read keeps the last outline and
    // raises no refresh warning.
    const offApp = await readSelfReportedDates(db).catch((error: unknown) => {
      console.warn("[Progress] Failed to load off-app days:", error);
      return null;
    });
    const celebrations = await readCelebrated(db).catch((error: unknown) => {
      console.warn("[Progress] Failed to load celebrations:", error);
      return null;
    });
    if (request !== latestLoad.current) return;
    if (offApp) setSelfReported(offApp);
    if (celebrations) setCelebrated(celebrations);
    setBoundary(nextLocalMidnight(new Date()).getTime());

    let failed = false;
    const apply = <T,>(result: PromiseSettledResult<T>, label: string, set: (value: T) => void) => {
      if (result.status === "fulfilled") set(result.value);
      else {
        failed = true;
        console.warn(`[Progress] Failed to load ${label}:`, result.reason);
      }
    };
    apply(metricsResult, "study metrics", (value) => {
      setMetrics(value);
      setMetricsStatus("ready");
    });
    if (metricsResult.status === "rejected") {
      setMetricsStatus((current) => (current === "ready" ? current : "error"));
    }
    apply(achievements, "achievements", setAchievementDashboard);
    apply(decks, "default deck progress", setDefaultDeckProgress);
    apply(surahs, "surah progress", setSurahProgress);
    apply(hifz, "hifz progress", setHifzProgress);
    apply(journey, "journey summary", setJourneySummary);
    setRefreshFailed(failed);
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      starting.current = false;
      void loadData();
      return () => {
        focused.current = false;
      };
    }, [loadData]),
  );
  // Focus always reloads, so events that arrive while another screen is in front can wait for it.
  const reloadIfFocused = useCallback(() => {
    if (focused.current) void loadData();
  }, [loadData]);
  useEffect(() => subscribeReviewActivity(reloadIfFocused), [reloadIfFocused]);
  useEffect(
    () =>
      subscribeSyncCompleted(({ pulled }) => {
        if (pulled > 0) reloadIfFocused();
      }),
    [reloadIfFocused],
  );
  // A return to the foreground and local midnight reload, so the day rolls over while Progress is open.
  useDayBoundaryRefresh(boundary, reloadIfFocused);

  // 6.6: the roadmap, pace, revision cycle and prayer-ready rows, reloaded with the habit overview
  // (which changes after reviews, sync and a new day) and the language of the surah names.
  const hafiz = habit?.settings.hafiz ?? false;
  const habitWeekStart = habit ? effectiveWeekStart(habit.settings, uiLanguage) : null;
  useEffect(() => {
    if (habitWeekStart === null) return;
    let live = true;
    readHifzPlan(db)
      .then((plan) => loadLongTermProgress(db, { plan, hafiz, weekStart: habitWeekStart, language: uiLanguage }))
      .then((next) => {
        if (live) setLongTerm(next);
      })
      .catch((error: unknown) => console.warn("[Progress] Failed to load the long-term rows:", error));
    return () => {
      live = false;
    };
  }, [db, habit, hafiz, habitWeekStart, uiLanguage]);

  // One 14-day dismissal shared with Home; Progress also waits for the first completed review.
  const accountPromo = useAccountPromo("progress", metrics?.totalReviews ?? 0);
  // The interface language picks the digits; toLocaleString would follow the device locale.
  const formatStat = (val: number) => formatNumber(val, uiLanguage);
  const percent = (val: number) => `${formatStat(val)}${uiLanguage === "ar" ? "٪" : "%"}`;
  const dayStatuses = useMemo(() => {
    const map = new Map<string, DayStatus>();
    for (const day of habit?.days ?? []) map.set(day.localDate, day.status);
    return map;
  }, [habit?.days]);
  // STR-28: the heatmap columns and full weeks both follow the week start chosen in Settings.
  const weekStart = effectiveWeekStart(habit?.settings ?? { weekStart: null }, uiLanguage);
  const consistency = useMemo(() => consistencyFromHabit(habit, weekStart), [habit, weekStart]);
  const unknown = "—";
  const streakHidden = habit?.settings.showStreak === false;
  const primaryStats: ProgressStatItem[] = [
    ...(habit?.settings.hafiz ? [{
      key: "fullDays" as const, value: formatStat(habit.days.filter(day => day.localDate <= habit.today && isFullDay(day)).length),
      label: s["pr.fullDays"], help: s["pr.fullDaysHelp"],
    }] : []),
    {
      key: "memorizedShare",
      value: metrics ? percent(metrics.memorizedSharePercent) : unknown,
      label: s.progressRetention,
      help: s.progressHelpMemorizedShare,
    },
    {
      key: "totalMemorized",
      value: metrics ? formatStat(metrics.memorizedAyahCards) : unknown,
      label: s.progressTotalMemorized,
      help: s.progressHelpTotalMemorized,
    },
    // 6.10: with the streak hidden the tile counts wird days instead.
    streakHidden
      ? {
          key: "currentConsistency",
          value: habit ? formatStat(lifetimeWirdDays(toDayMap(habit.days), habit.today)) : unknown,
          label: s["pr.lifetime"],
          help: s["rules.lifetime"],
        }
      : {
          key: "currentConsistency",
          value: consistency ? formatStat(consistency.current) : unknown,
          label: s.progressCurrentConsistency,
          help: s.progressHelpCurrentConsistency,
        },
    {
      key: "totalReviews",
      value: metrics ? formatStat(metrics.totalReviews) : unknown,
      label: s.heatmapTotalReviews,
      help: s.progressHelpTotalReviews,
    },
  ];
  // 6.10: the longest streak is a streak count, so it leaves with the streak.
  const longestStats: ProgressStatItem[] = streakHidden
    ? []
    : [
        {
          key: "longestConsistency",
          value: consistency ? formatStat(consistency.longest) : unknown,
          label: s.progressLongestStreak,
          help: s.progressHelpLongestConsistency,
        },
      ];
  // 6.6 records: months with the goal met (D-36) and this Hijri year's wird days, on the adjusted date.
  const records = useMemo(() => {
    if (!habit) return null;
    const hijri = (date: string) => hijriDateOf(addDays(date, habit.settings.hijriOffset));
    const month = monthGoalForSettings({ days: habit.days, date: habit.today, settings: habit.settings, language: uiLanguage });
    return progressRecordsOf({ days: habit.days, today: habit.today, weekStart, celebrated, month, hijri });
  }, [habit, weekStart, celebrated, uiLanguage]);
  const recordStats: ProgressStatItem[] = [];
  if (habit && records && (habit.settings.monthGoal !== null || records.monthsMet > 0)) {
    recordStats.push({ key: "monthsMet", value: formatStat(records.monthsMet), label: s["pr.months"], help: s["pr.monthsHelp"] });
  }
  if (records?.hijriYear) {
    recordStats.push({
      key: "hijriYear",
      value: formatStat(records.hijriYear.count),
      label: renderCopy("pr.hijri", { year: records.hijriYear.year }, { language: uiLanguage }) ?? s["pr.lifetime"],
      help: s["pr.hijriHelp"],
    });
  }
  const moreStats: ProgressStatItem[] = [
    ...longestStats,
    {
      key: "averageReviewsPerActiveDay",
      value: metrics ? formatStat(metrics.averageReviewsPerActiveDay) : unknown,
      label: s.progressAvgDaily,
      help: s.progressHelpAverage,
    },
    {
      key: "fullWeeks",
      value: consistency ? formatStat(consistency.fullWeeks) : unknown,
      label: s["pr.fullWeeks"],
      help: s.progressHelpSteadyWeeks,
    },
    ...recordStats,
    {
      key: "activeDays",
      value: metrics ? formatStat(metrics.activeDays) : unknown,
      label: s.heatmapActiveDays,
      help: s.progressHelpActiveDays,
    },
  ];
  const noReviewsYet = metricsStatus === "ready" && metrics !== null && metrics.totalReviews === 0;
  const showRefreshWarning = (refreshFailed && metrics !== null) || (habitFailed && habit !== null);
  const mirroredRowStyle = {
    direction: "ltr" as const,
    flexDirection: isRTL ? ("row-reverse" as const) : ("row" as const),
  };
  const ReadingEndChevron = isRTL ? ChevronLeft : ChevronRight;
  // A bidi isolate keeps Arabic "٥ / ٥٣" in order instead of "٥٣ / ٥".
  const achievementCount = achievementDashboard
    ? `⁦${formatStat(achievementDashboard.unlockedCount)} / ${formatStat(achievementDashboard.totalCount)}⁩`
    : "";
  const recentAchievementItems: AchievementDashboard["items"] = [];
  if (achievementDashboard) {
    for (const unlock of achievementDashboard.recentUnlocks) {
      const definition = getAchievementDefinition(unlock.achievementId);
      if (!definition) continue;
      recentAchievementItems.push({
        ...definition,
        unlockedAt: unlock.unlockedAt,
        seenAt: unlock.seenAt,
        localPayload: unlock.localPayload,
        publicPayload: unlock.publicPayload,
        progress: { achievementId: definition.id, currentValue: definition.target, targetValue: definition.target },
      });
      if (recentAchievementItems.length === 3) break;
    }
  }
  const journeyDetail =
    journeySummary && journeySummary.totalLevels > 0
      ? interpolate(s.reflectionJourneyProgress, {
          completed: formatStat(journeySummary.completedLevels),
          total: formatStat(journeySummary.totalLevels),
        })
      : undefined;

  return (
    <Screen>
      <ScreenScrollView maxWidth={DESKTOP_CONTENT_MAX_WIDTH} bottomInset={TAB_SCREEN_BOTTOM_INSET}>
        {/* Activity and stats come first: the figures people open Progress for. */}
        <Card elevation="low" className="mt-8 p-5 mb-6">
          {metricsStatus === "error" && metrics === null ? (
            <EmptyState
              icon={AlertCircle}
              title={s.progressLoadFailed}
              actionLabel={s.progressRetry}
              onAction={() => void loadData()}
              isDark={isDark}
              tone="error"
            />
          ) : (
            <View
              className="gap-5"
              style={{
                flexDirection: isLaptop ? (isRTL ? "row-reverse" : "row") : "column",
                direction: "ltr",
                alignItems: "stretch",
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text
                  accessibilityRole="header"
                  className="mb-4 text-charcoal dark:text-neutral-200"
                  style={{
                    fontFamily: "Manrope_700Bold",
                    fontSize: 16,
                    ...textStartStyle(isRTL),
                    writingDirection: isRTL ? "rtl" : "ltr",
                  }}
                >
                  {s.progressActivity}
                </Text>
                <ActivityHeatmap
                  data={metrics?.activity ?? []}
                  isDark={isDark}
                  s={s}
                  isRTL={isRTL}
                  activeDays={metrics?.activeDays ?? 0}
                  totalReviews={metrics?.totalReviews ?? 0}
                  showSummaryStats={false}
                  size="expanded"
                  dayStatuses={dayStatuses}
                  weekStart={weekStart}
                  selfReported={selfReported}
                />
              </View>
              {noReviewsYet ? (
                <View
                  className="items-center justify-center gap-3 rounded-2xl bg-surface-bright px-4 py-5 dark:bg-surface-dark-low"
                  style={{ width: isLaptop ? 360 : "100%" }}
                >
                  <BarChart3 size={22} color={isDark ? "#2dd4bf" : "#0d9488"} />
                  <Text
                    className="text-charcoal dark:text-neutral-100"
                    style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14, lineHeight: 21, textAlign: "center" }}
                  >
                    {s.progressEmptyTitle}
                  </Text>
                  <Button onPress={startStudy}>
                    <Text className="text-white" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}>
                      {s.progressStartReviewing}
                    </Text>
                  </Button>
                </View>
              ) : (
                <ProgressStats primary={primaryStats} more={moreStats} isLaptop={isLaptop} />
              )}
            </View>
          )}
          {showRefreshWarning ? (
            <View className="mt-3 items-center gap-1.5" style={mirroredRowStyle} accessibilityRole="alert">
              <AlertCircle size={13} color={errorIconColor(effectiveTheme)} />
              <Text
                style={{ fontFamily: "Manrope_500Medium", fontSize: 12, color: errorIconColor(effectiveTheme) }}
              >
                {s.progressRefreshFailed}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => void loadData()}
                className="rounded-full px-3"
                style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
              >
                <Text className="text-primary dark:text-primary-bright" style={{ fontFamily: "Manrope_700Bold", fontSize: 12 }}>
                  {s.progressRetry}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </Card>

        {accountPromo.visible && (
          <AccountPromoCard
            surface="progress"
            message={s.progressSignInPrompt}
            logInLabel={s.authLogin}
            onDismiss={accountPromo.dismiss}
          />
        )}

        {hifzProgress && hifzProgress.memorizedPages > 0 ? (
          <HifzProgressCard progress={hifzProgress} language={uiLanguage} isDark={isDark} s={s} />
        ) : null}

        {longTerm ? <LongTermRows progress={longTerm} language={uiLanguage} /> : null}

        <DefaultDeckProgressChart
          items={defaultDeckProgress}
          isDark={isDark}
          isRTL={isRTL}
          s={s}
          onOpenDeck={(item, title) => setDeckCardsTarget({ id: item.deckId, title })}
        />

        {isBoardEnabled() ? <SecondaryDestinations destinations={["leaderboard"]} /> : null}

        {/* Surah progress */}
        <Text
          accessibilityRole="header"
          className="text-charcoal dark:text-neutral-200 mb-4"
          style={{ fontFamily: "Manrope_600SemiBold", fontSize: 16, ...textStartStyle(isRTL) }}
        >
          {s.progressSurahProgress}
        </Text>
        <SurahProgressList
          data={surahProgress}
          isDark={isDark}
          isRTL={isRTL}
          previewLimit={10}
          onViewAll={() => setSurahProgressModalOpen(true)}
          onSetUpPlan={hifzProgress === null ? () => router.push("/hifz/setup" as Href) : undefined}
          s={s}
        />

        {/* Achievements */}
        {achievementDashboard && (
          <Card elevation="low" className="p-5 mt-6 mb-6">
            <View
              className={`flex-row items-center justify-between gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
              style={mirroredRowStyle}
            >
              <View
                className={`min-w-0 flex-1 flex-row items-center gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
                style={mirroredRowStyle}
              >
                <View
                  className="h-11 w-11 items-center justify-center rounded-full"
                  style={{ backgroundColor: isDark ? "rgba(45,212,191,0.12)" : "rgba(13,148,136,0.10)" }}
                >
                  <Trophy size={20} color={isDark ? "#2dd4bf" : "#0d9488"} />
                </View>
                <View className={`min-w-0 flex-1 ${isRTL ? "items-end" : "items-start"}`}>
                  <Text
                    accessibilityRole="header"
                    className="text-charcoal dark:text-neutral-200"
                    style={{ fontFamily: "Manrope_700Bold", fontSize: 16, ...textStartStyle(isRTL)}}
                  >
                    {s.achievementsTitle}
                  </Text>
                  <Text
                    className="mt-1 text-warm-400 dark:text-neutral-400"
                    style={{ fontFamily: "Manrope_500Medium", fontSize: 12, ...textStartStyle(isRTL)}}
                  >
                    {achievementCount}
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={s.achievementsViewAll}
                onPress={() => setAchievementsModalOpen(true)}
                className="rounded-full px-3 py-2"
                style={({ pressed }) => ({
                  minHeight: 44,
                  justifyContent: "center",
                  backgroundColor: isDark ? "rgba(45,212,191,0.12)" : "rgba(13,148,136,0.10)",
                  opacity: pressed ? 0.72 : 1,
                })}
              >
                <View
                  className={`flex-row items-center gap-1.5 ${isRTL ? "flex-row-reverse" : ""}`}
                  style={mirroredRowStyle}
                >
                  <Text
                    className="text-primary dark:text-primary-bright"
                    style={{ fontFamily: "Manrope_700Bold", fontSize: 12 }}
                  >
                    {s.achievementsViewAll}
                  </Text>
                  <ReadingEndChevron size={15} color={isDark ? "#2dd4bf" : "#0d9488"} />
                </View>
              </Pressable>
            </View>

            {recentAchievementItems.length > 0 && (
              <View className="mt-4">
                <Text
                  className="mb-2 text-warm-500 dark:text-neutral-400"
                  style={{ fontFamily: "Manrope_700Bold", fontSize: 12, ...textStartStyle(isRTL)}}
                >
                  {s.achievementRecentUnlocks}
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{
                    gap: 8,
                    direction: "ltr",
                    flexDirection: isRTL ? "row-reverse" : "row",
                    paddingHorizontal: 1,
                  }}
                >
                  {recentAchievementItems.map((item) => (
                    <AchievementBadge key={item.id} compact item={item} />
                  ))}
                </ScrollView>
              </View>
            )}
          </Card>
        )}

        {/* The Journey row sits under Achievements with its completed count. */}
        <SecondaryDestinations
          destinations={["reflection-journey"]}
          details={journeyDetail ? { "reflection-journey": journeyDetail } : undefined}
          className={achievementDashboard ? "mb-6" : "mt-6 mb-6"}
        />

        {/* Hadith banner, after the figures. Arabic shows the hadith once; English adds its translation. */}
        <Card elevation="low" className="mb-6 bg-primary-soft dark:bg-primary-soft px-6 py-7">
          <View style={{ alignSelf: "center", maxWidth: isLaptop ? 720 : "100%", width: "100%" }}>
            <Text
              className="text-neutral-200"
              style={{
                fontFamily: "Manrope_400Regular",
                fontSize: isLaptop ? 22 : 16,
                lineHeight: isLaptop ? 38 : 26,
                writingDirection: "rtl",
                textAlign: "center",
              }}
            >
              {s.progressHadith}
            </Text>
            {!isRTL && (
              <Text
                className="text-neutral-200 mt-2"
                style={{
                  fontFamily: "Manrope_400Regular",
                  fontSize: isLaptop ? 15 : 14,
                  lineHeight: isLaptop ? 24 : 22,
                  textAlign: "center",
                }}
              >
                {s.progressHadithTranslation}
              </Text>
            )}
          </View>
        </Card>
      </ScreenScrollView>

      {achievementDashboard && (
        <ResponsiveModal open={achievementsModalOpen} onClose={() => setAchievementsModalOpen(false)} maxWidth={760}>
          <OverlayHeader
            title={s.achievementsTitle}
            subtitle={achievementCount}
            isRTL={isRTL}
            onClose={() => setAchievementsModalOpen(false)}
            leading={
              <View
                className="h-11 w-11 items-center justify-center rounded-full"
                style={{ backgroundColor: isDark ? "rgba(45,212,191,0.12)" : "rgba(13,148,136,0.10)" }}
              >
                <Trophy size={20} color={isDark ? "#2dd4bf" : "#0d9488"} />
              </View>
            }
          />
          <OverlayBody contentContainerClassName="px-5 py-5">
            <AchievementGrid items={achievementDashboard.items} />
          </OverlayBody>
        </ResponsiveModal>
      )}

      <ResponsiveModal open={surahProgressModalOpen} onClose={() => setSurahProgressModalOpen(false)} maxWidth={760}>
        <OverlayHeader
          title={s.progressSurahProgress}
          isRTL={isRTL}
          onClose={() => setSurahProgressModalOpen(false)}
          leading={
            <View
              className="h-11 w-11 items-center justify-center rounded-full"
              style={{ backgroundColor: isDark ? "rgba(45,212,191,0.12)" : "rgba(13,148,136,0.10)" }}
            >
              <BookOpen size={20} color={isDark ? "#2dd4bf" : "#0d9488"} />
            </View>
          }
        />
        <OverlayBody contentContainerClassName="px-5 py-5">
          <SurahProgressBrowser
            data={surahProgress}
            isDark={isDark}
            isRTL={isRTL}
            isCompact={isLaptop}
            onItemPress={() => setSurahProgressModalOpen(false)}
            s={s}
          />
        </OverlayBody>
      </ResponsiveModal>

      <DeckCardsSheet
        visible={!!deckCardsTarget}
        deckId={deckCardsTarget?.id ?? null}
        deckTitle={deckCardsTarget?.title ?? ""}
        onClose={() => setDeckCardsTarget(null)}
        onChanged={() => void loadData()}
      />
    </Screen>
  );
}
