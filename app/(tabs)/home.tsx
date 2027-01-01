import type { StepAmount } from "@/lib/engagement/step";
import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  View,
  Text,
  Pressable,
  Platform,
  useWindowDimensions,
  type LayoutChangeEvent,
  type ScrollView,
} from "react-native";
import { toArabicNumber } from "@/lib/arabic";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import {
  Play,
  Layers,
  Search,
  BookMarked,
  CheckCircle2,
  Sparkles,
  BookOpenText,
  ListEnd,
} from "lucide-react-native";
import { useAccountPromo } from "@/lib/auth/account-promo";
import { AccountPromoCard } from "@/components/auth/AccountPromoCard";
import { useDatabase } from "@/lib/database/provider";
import { loadSurahNames } from "@/lib/database/quran-metadata";
import { parseSavedPosition } from "@/lib/navigation/reader-session";
import { useSettings } from "@/lib/settings/context";
import { isBoardEnabled } from "@/lib/board/config";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { Card } from "@/components/ui/Card";
import { COMPACT_SCREEN_BOTTOM_INSET, Screen, ScreenScrollView } from "@/components/ui/ScreenContent";
import { Skeleton } from "@/components/ui/Skeleton";
import { AchievementNotice } from "@/components/achievements/AchievementNotice";
import { useAppActive } from "@/lib/ui/use-app-active";
import { celebrationTier, JUZ_UNLOCK, nextCelebration } from "@/lib/achievements/celebration";
import { KHATM_KEY } from "@/lib/engagement/missed-moments";
import { CELEBRATED_PREFIX } from "@/lib/habit/settings";
import {
  getDeckTodayStats,
  getMemorizedAyahCardCount,
  readDeckReviewSettings,
  MEANINGS_DECK_ID,
} from "@/lib/fsrs/queries";
import { WirdStreakCard } from "@/components/habit/WirdStreakCard";
import { HomeCardSignal } from "@/components/habit/HomeCardSignal";
import { useHomeCard } from "@/lib/engagement/use-home-card";
import { formatClockTime } from "@/lib/engagement/home-card";
import { useReliabilityIssue } from "@/components/habit/ReliabilityCard";
import { logEngagement } from "@/lib/engagement/log";
import { WirdReminderBanner } from "@/components/notifications/WirdReminderBanner";
import { useHabitOverview } from "@/lib/habit/use-habit-overview";
import { markFullWirdIfComplete } from "@/lib/habit/queries";
import { WirdPlanCard } from "@/components/hifz/WirdPlanCard";
import { ELSEWHERE_BACK_SEEN_KEY } from "@/lib/engagement/return";
import { fullMinimum } from "@/lib/engagement/step";
import {
  elsewhereBackShows,
  welcomeBackFacts,
  welcomeBackPlacement,
} from "@/lib/engagement/welcome-back";
import { lifetimeTier } from "@/lib/engagement/facts";
import { isRestDay } from "@/lib/habit/rest-days";
import type { ExcuseReason } from "@/lib/habit/types";
import { WirdExtras } from "@/components/habit/WirdExtras";
import { MonthlyCheckCard } from "@/components/hifz/MonthlyCheckCard";
import { reviewLeftToday } from "@/lib/hifz/pages";
import { markMonthlyCheck } from "@/lib/hifz/progress";
import { useTodayWird } from "@/lib/hifz/use-today-wird";
import { readDailyDeckIds, settleAutomaticDecks } from "@/lib/study/daily-decks";
import { getMeaningsTodayStats } from "@/lib/meanings/candidates";
import { openReminderRoute } from "@/lib/notifications/reminder-route";
import { addStudyMore } from "@/lib/study/daily-queue";
import { DAILY_SESSION_HREF, loadStudyState, studyMoreCount, type StudyState } from "@/lib/study/resolve";
import { queueCardCounts, shortfallCards, todayParts } from "@/lib/study/today";
import { putUserSetting } from "@/lib/database/user-settings";
import { readUserSetting } from "@/lib/database/setting-reads";
import {
  migrateLegacyRetentionDecks,
  readSmartDeckFilter,
  SMART_DECK_IDS,
  type SmartDeckId,
} from "@/lib/fsrs/smart-decks";
import { subscribeReviewActivity } from "@/lib/fsrs/review-events";
import { subscribeSyncCompleted, syncChangedLocalData } from "@/lib/sync/events";
import { settledFreshness, subscribeSessionSettled } from "@/lib/engagement/session-end-hold";
import { getUnseenUnlocks, markAchievementsSeen, subscribeAchievementUnlocks } from "@/lib/achievements/queries";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import { homeZaytHolder, isZaytLiveEvent, markZaytLiveEvent, markZaytPresented } from "@/lib/zayt/presentation";
import type { AchievementUnlock } from "@/lib/achievements/types";
import { getAchievementDefinition, streakAchievementTarget } from "@/lib/achievements/catalog";
import { getReflectionJourneySummary } from "@/lib/reflection-journey/queries";
import { localizeReflectionJourneyText } from "@/lib/reflection-journey/schema";
import { DESKTOP_CONTENT_MAX_WIDTH, VIEWPORT_BREAKPOINTS } from "@/lib/ui/viewport";
import { AppReleaseCard } from "@/components/app-update/AppReleaseCard";
import { manropeStyle } from "@/lib/ui/direction";
import { SecondaryDestinations } from "@/components/ui/SecondaryDestinations";
import { consumeSearchRequest, usePendingSearchRequest } from "@/lib/navigation/search-launcher";
import { useOpenMushaf } from "@/lib/navigation/open-mushaf";
import { useDayBoundaryRefresh, nextLocalMidnight } from "@/lib/habit/use-day-boundary";
import { localDateOf } from "@/lib/habit/dates";
import { formatCards } from "@/lib/i18n/count";
import { surahTransliteration } from "@/lib/search/surah-match";
import { HomeDecksSection, type DeckTodayCounts, type SmartDeckDisplay } from "@/components/home/HomeDecksSection";
import {
  ContinueReadingCard,
  HeaderAction,
  ReflectionJourneyCard,
  ReservedLine,
} from "@/components/home/HomeDestinationCards";
import { LazyHomeHabitSignals, LazyHomeReturnCards } from "@/components/home/LazyHomeHabitSignals";
import { HomeModals } from "@/components/home/HomeModals";

const noop = () => {};

type DeckReviewSettingsTarget = {
  id: string;
  title: string;
};

type DeckCardsTarget = {
  id: string;
  title: string;
};

const GRACE_NOTE_SEEN_KEY = "device_habit_grace_note_seen";
/** The last wird day of the return episode whose welcome wave already played on this device. */
const ZAYT_RETURN_SEEN_KEY = "device_zayt_return_seen";
/** B3-FIX C: the header's count width (0: under 100, 1: three digits, 2: four) at the last load. */
const HEADER_DIGITS_KEY = "device_home_header_digits";
const HEADER_NEEDS = [330, 370, 420] as const;

function juzZaytEventId(unlock: { achievementId: string; unlockedAt: string }): string {
  return `juz:${unlock.achievementId}:${unlock.unlockedAt}`;
}

/** Keep the front of the queue stable when a background read returns the same badges. */
export function mergeUnlockQueue(current: readonly AchievementUnlock[], unseen: readonly AchievementUnlock[]): AchievementUnlock[] {
  const visible = current[0];
  const keepVisible = visible && unseen.some((unlock) => unlock.achievementId === visible.achievementId);
  return keepVisible ? [visible, ...unseen.filter((unlock) => unlock.achievementId !== visible.achievementId)] : [...unseen];
}

/**
 * GR3: a new major badge gets its own screen in place of the matching inline milestone.
 * The card covers small badges, and a milestone already shown at session end stays quiet.
 */
export function unlocksBesideMoment(
  queue: readonly AchievementUnlock[],
  streakDays: number | null,
  celebrated?: ReadonlySet<string>,
  khatm = false,
): Readonly<{ shown: readonly AchievementUnlock[]; covered: readonly string[] }> {
  const alreadyComplete = (khatm || celebrated?.has(KHATM_KEY)) && queue.some((entry) => entry.achievementId === "quran_complete");
  const covers = (unlock: AchievementUnlock) => {
    const target = streakAchievementTarget(unlock.achievementId);
    if (alreadyComplete && getAchievementDefinition(unlock.achievementId)?.category === "completion") return true;
    if (target === null) return false;
    if (streakDays !== null && target <= streakDays) {
      return target < streakDays || celebrationTier(unlock.achievementId) === "toast";
    }
    // Achievements are lifetime records. A milestone of any run already shown counts.
    if (!celebrated) return false;
    for (const key of celebrated) {
      if (key.startsWith(CELEBRATED_PREFIX) && /^\d{4}-\d{2}-\d{2}_\d+$/.test(key.slice(CELEBRATED_PREFIX.length)) && key.endsWith(`_${target}`)) return true;
    }
    return false;
  };
  return { shown: queue.filter((unlock) => !covers(unlock)), covered: queue.filter(covers).map((unlock) => unlock.achievementId) };
}

function formatArabicDate(date: Date): string {
  return [date.getDate(), date.getMonth() + 1, date.getFullYear()].map(toArabicNumber).join("/");
}

export default function HomeScreen() {
  const db = useDatabase();
  const { isDark, isRTL, uiLanguage, viewMode } = useSettings();
  // Arabic uses Arabic-Indic digits, matching the reader.
  const localNumber = (value: number) => (isRTL ? toArabicNumber(value) : value.toLocaleString());
  const s = useStrings();
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const mirroredRowStyle = isRTL ? ({ direction: "ltr" } as const) : undefined;
  const compactDeckCards = width <= VIEWPORT_BREAKPOINTS.phoneLarge;
  const [smartDecks, setSmartDecks] = useState<SmartDeckDisplay[]>([]);
  /** The header row's width, measured, so Start Review can take its own full-width line when needed. */
  const [headerWidth, setHeaderWidth] = useState(0);
  /** B3-FIX C: the header's height while its counts and Study row load, for its width and layout. */
  const [headerHold, setHeaderHold] = useState<{ width: number; stacked: boolean; height: number } | null>(null);
  const [vocabStats, setVocabStats] = useState<DeckTodayCounts>({
    total: 0,
    dueCount: 0,
    newCount: 0,
    learningCount: 0,
    reviewCount: 0,
    heldBack: 0,
  });
  const accountPromo = useAccountPromo("home");
  const openMushaf = useOpenMushaf();
  const [decksLoaded, setDecksLoaded] = useState(false);
  // SPEC 3.1 to 3.3: what the resolver saw. The counter is the daily list cut at today's budget, the
  // same list the Today card's parts and the daily session use.
  const [study, setStudy] = useState<StudyState | null>(null);
  const [dailyDeckIds, setDailyDeckIds] = useState<readonly string[]>([]);
  const queue = study?.queue ?? null;
  /** Each read of the study state, from the dashboard or a plan timer; only the latest is applied. */
  const latestStudyLoad = useRef(0);
  // A plan timer (a half page or seam, a page's learning step or a second look coming due) changes
  // what the resolver answers, so the header and Study button read it again then. Only the resolver
  // is read: the rest of the dashboard does not depend on those timers.
  const refreshStudy = useCallback(() => {
    const load = ++latestStudyLoad.current;
    loadStudyState(db).then((next) => {
      if (load === latestStudyLoad.current) setStudy(next);
    });
  }, [db]);
  // Retention's ayah reviews due now, without new cards, under its own limit: an ayah plan's review
  // (UNIT-02, SPEC 3.5). The same deck queue as countAyahReviewsDue, which the wird-left line, the
  // reminders and the widget read. Zero for other plans.
  const ayahReviewsDue = queue?.planCards.filter((item) => !item.virtual && item.card.state !== 0).length ?? 0;
  const cardCounts = queue ? queueCardCounts(queue) : { total: 0, due: 0, fresh: 0 };
  const [dueLoaded, setDueLoaded] = useState(false);
  // The counts and the Study button need about 330 px at standard text size; each further digit of the
  // counter widens the big number by about 38 px, and larger system text widens everything. Until the
  // counts load, the width from the last load decides (B3-FIX C), so a narrow header with 100 or more
  // cards does not switch to stacked when they arrive. undefined until read, null when none is stored.
  const [storedHeaderDigits, setStoredHeaderDigits] = useState<number | null | undefined>(undefined);
  const savedHeaderDigitsRef = useRef<number | null | undefined>(undefined);
  const countDigits = cardCounts.total >= 1000 ? 2 : cardCounts.total >= 100 ? 1 : 0;
  const headerDigits = dueLoaded ? countDigits : (storedHeaderDigits ?? 0);
  const headerNeeds = HEADER_NEEDS[headerDigits] * Math.max(1, fontScale);
  const stackedAt = (measured: number) => measured > 0 && measured < headerNeeds;
  const headerStacked = stackedAt(headerWidth);
  useEffect(() => {
    let current = true;
    readUserSetting(db, HEADER_DIGITS_KEY)
      .then((value) => {
        const digits = Number(value);
        const resolved = digits === 1 || digits === 2 ? digits : null;
        if (current) {
          savedHeaderDigitsRef.current = resolved;
          setStoredHeaderDigits(resolved);
        }
      })
      .catch(() => {
        if (current) {
          savedHeaderDigitsRef.current = null;
          setStoredHeaderDigits(null);
        }
      });
    return () => {
      current = false;
    };
  }, [db]);
  const storedDigitsLoaded = storedHeaderDigits !== undefined;
  useEffect(() => {
    if (!dueLoaded || !storedDigitsLoaded || countDigits === (savedHeaderDigitsRef.current ?? 0)) return;
    savedHeaderDigitsRef.current = countDigits;
    putUserSetting(db, HEADER_DIGITS_KEY, String(countDigits)).catch(console.warn);
  }, [db, dueLoaded, storedDigitsLoaded, countDigits]);
  /** All decks starts collapsed; the legacy /flashcards link opens it. */
  const [decksOpen, setDecksOpen] = useState(false);
  // GR1-03: the first-week invite opens the link sheet with its choice; a setup offer on screen holds it.
  const [linksStart, setLinksStart] = useState<"buddy" | "teacher" | null>(null);
  const [setupOfferShown, setSetupOfferShown] = useState(false);
  const [memorizedCards, setMemorizedCards] = useState(0);
  const { overview: habit, failed: habitFailed } = useHabitOverview(db);
  // M-10: each Home visit is logged on this device with whether today's wird was still open then. A
  // visit before the habit card has loaded is logged once it loads, with the visit's own time.
  const pendingOpen = useRef<Date | null>(null);
  const openToday = useRef<boolean | null>(null);
  openToday.current = habit ? !habit.streak.doneToday : null;
  const logOpen = useCallback(() => {
    const at = pendingOpen.current;
    if (!at || openToday.current === null) return;
    pendingOpen.current = null;
    logEngagement(db, { kind: "open", data: { open: openToday.current }, now: at }).catch(console.warn);
  }, [db]);
  useEffect(logOpen, [logOpen, habit]);
  const { wird, inboxCount, remediationDue, monthlyCheckDue, secondLooksDue, nextLookAt, refresh: refreshWird } = useTodayWird(db, {
    // On a new day Home's own day-boundary reload reads the study state with the rest of the
    // dashboard, so the timer read is skipped then rather than run twice.
    onBoundary: () => {
      if (loadedDay.current === localDateOf(new Date())) refreshStudy();
    },
  });
  const [habitBreakOpen, setHabitBreakOpen] = useState(false);
  /** The excuse reason the break sheet opens with, from the welcome back's answer (7.4). */
  const [breakReason, setBreakReason] = useState<ExcuseReason | undefined>(undefined);
  /** The LS-E date whose home.elsewhere.back note was closed on this device. */
  const [elsewhereClosed, setElsewhereClosed] = useState<string | null>(null);
  /** Counts Home's loads (focus, sync, new day), so the welcome back re-reads reminder prefs changed elsewhere. */
  const [loadVersion, setLoadVersion] = useState(0);
  const [graceNoteSeen, setGraceNoteSeen] = useState<string | null>(null);
  /** Whether the played return episode was read, so the wave never starts before it is known. */
  const [zaytReturnLoaded, setZaytReturnLoaded] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // Search opened from the sidebar, Ctrl/Cmd+K or the legacy /search?q= link (search-launcher).
  const searchRequest = usePendingSearchRequest();
  useEffect(() => {
    if (!searchRequest) return;
    const request = consumeSearchRequest(searchRequest.id);
    if (!request) return;
    setSearchQuery(request.query);
    setShowSearch(true);
  }, [searchRequest]);
  // The legacy /flashcards link lands here with section=decks and scrolls to the deck cards once.
  const { section } = useLocalSearchParams<{ section?: string }>();
  const scrollRef = useRef<ScrollView>(null);
  const [decksY, setDecksY] = useState<number | null>(null);
  useEffect(() => {
    if (section !== "decks") return;
    setDecksOpen(true);
    if (decksY === null) return;
    scrollRef.current?.scrollTo({ y: Math.max(0, decksY - 16), animated: false });
    router.setParams({ section: undefined });
  }, [section, decksY, router]);
  const [toast, setToast] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [filterDeckId, setFilterDeckId] = useState<SmartDeckId | null>(null);
  const [reviewSettingsTarget, setReviewSettingsTarget] = useState<DeckReviewSettingsTarget | null>(null);
  const [deckCardsTarget, setDeckCardsTarget] = useState<DeckCardsTarget | null>(null);
  const [surahNames, setSurahNames] = useState<Record<number, string>>({});
  // undefined while loading; null when no reading position is saved yet.
  const [resume, setResume] = useState<{ surah: number; ayah: number; page: number } | null | undefined>(undefined);
  // Warm the actual tab, including the first screen of glyphs, only for
  // returning page readers. Preloading leaves focus and navigation on Home.
  const focused = useRef(false);
  const resumePage = resume?.page;
  const preloadedReader = useRef(false);
  useEffect(() => {
    if (viewMode !== "page" || !resumePage || !focused.current || preloadedReader.current) return;
    if (Platform.OS === "web" && typeof navigator !== "undefined") {
      const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
      if (connection?.saveData) return;
    }
    const prepare = () => {
      if (!focused.current) return;
      preloadedReader.current = true;
      router.prefetch("/(tabs)/mushaf");
    };
    if (typeof requestIdleCallback === "function" && typeof cancelIdleCallback === "function") {
      const idle = requestIdleCallback(prepare, { timeout: 1000 });
      return () => cancelIdleCallback(idle);
    }
    const timer = setTimeout(prepare, 50);
    return () => clearTimeout(timer);
  }, [resumePage, router, viewMode]);

  const [unlockQueue, setUnlockQueue] = useState<AchievementUnlock[]>([]);
  const screenFocused = useIsFocused();
  const active = useAppActive();
  const acknowledging = useRef(new Set<string>());
  const [retrying, setRetrying] = useState(false);
  // The local day the dashboard was loaded for, and when the next one starts.
  const loadedDay = useRef<string | null>(null);
  const [dayBoundary, setDayBoundary] = useState<number | null>(null);
  const [journeySummary, setJourneySummary] = useState<{
    totalLevels: number;
    completedLevels: number;
    currentLevelTitle: string | null;
  }>({
    totalLevels: 0,
    completedLevels: 0,
    currentLevelTitle: null,
  });

  const latestUnlocksLoad = useRef(0);
  const retryingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      latestStudyLoad.current += 1;
      latestDeckLoad.current += 1;
      latestLoad.current += 1;
      latestUnlocksLoad.current += 1;
    };
  }, []);

  const loadUnlocks = useCallback(async () => {
    const load = ++latestUnlocksLoad.current;
    try {
      const unseen = await getUnseenUnlocks(db);
      if (mountedRef.current && load === latestUnlocksLoad.current) {
        const pending = unseen.filter((entry) => !acknowledging.current.has(entry.achievementId));
        setUnlockQueue((current) => mergeUnlockQueue(current, pending));
      }
    } catch (e) {
      console.warn(e);
    }
  }, [db]);

  const loadDashboard = useCallback(
    async (isCurrent: () => boolean) => {
      const loadResumePosition = async (): Promise<{ surah: number; ayah: number; page: number } | null> => {
        const row = await db.getFirstAsync<{ value: string }>(
          "SELECT value FROM user_settings WHERE key = 'last_mushaf_position'",
        );
        if (!row?.value) return null;
        const parsed = parseSavedPosition(row.value);
        if (!parsed) return null;
        if (parsed.mode === "page") {
          // Some page headers refer to a verse that started on the previous page.
          // Continue reading must resolve back to the saved page in the page font.
          const pageMeta = await db.getFirstAsync<{ surah: number; ayah: number }>(
            "SELECT surah, ayah FROM quran_text WHERE v2_page = ? ORDER BY surah, ayah LIMIT 1",
            [parsed.page],
          );
          return pageMeta ? { surah: pageMeta.surah, ayah: pageMeta.ayah, page: parsed.page } : null;
        }
        const page = await db.getFirstAsync<{ v2_page: number }>(
          "SELECT v2_page FROM quran_text WHERE surah = ? AND ayah = ?",
          [parsed.surah, parsed.ayah],
        );
        return { surah: parsed.surah, ayah: parsed.ayah, page: page?.v2_page ?? 1 };
      };

      const deckDependentReads = (async () => {
        await migrateLegacyRetentionDecks(db);
        // A user who becomes a full hafiz turns automatic Qira'at and Reasons of revelation on (SPEC 3.7).
        // It never blocks the dashboard; the next load tries again.
        await settleAutomaticDecks(db).catch((error: unknown) => console.warn("[Home] Could not settle the study decks:", error));

        // The resolver's answer is applied as soon as it is read, apart from the rest of the dashboard:
        // the streak card waits for its step, so an unrelated read that fails must not hold it. It never
        // throws (a failed read resolves to Home with no step). A plan-timer read started later is newer.
        const studyLoad = ++latestStudyLoad.current;
        const studyRead = loadStudyState(db).then((studyState) => {
          if (isCurrent() && studyLoad === latestStudyLoad.current) setStudy(studyState);
        });
        const [memorizedTotal, deckIds] = await Promise.all([
          getMemorizedAyahCardCount(db),
          readDailyDeckIds(db),
          studyRead,
        ]);
        return { memorizedTotal, deckIds };
      })();

      const [
        surahRows,
        { memorizedTotal, deckIds },
        reflectionJourneySummary,
        graceSeen,
        zaytReturnSeen,
        elsewhereSeen,
        resumePosition,
      ] = await Promise.all([
        loadSurahNames(db),
        deckDependentReads,
        getReflectionJourneySummary(db),
        readUserSetting(db, GRACE_NOTE_SEEN_KEY),
        readUserSetting(db, ZAYT_RETURN_SEEN_KEY),
        readUserSetting(db, ELSEWHERE_BACK_SEEN_KEY),
        loadResumePosition().catch(() => null),
      ]);
      const nameMap: Record<number, string> = {};
      for (const row of surahRows) {
        // English uses the transliterated name people know ("Al-Kahf"), as Search does.
        nameMap[row.number] =
          uiLanguage === "ar" ? row.name_arabic : (surahTransliteration(row.number) ?? row.name_english);
      }
      const currentLevelTitle = reflectionJourneySummary.currentLevelTitle
        ? localizeReflectionJourneyText(reflectionJourneySummary.currentLevelTitle, uiLanguage)
        : null;
      // Apply the dashboard only once every query succeeded, so a failure keeps the last good values,
      // and only for the latest load, so an older overlapping load cannot overwrite a newer one.
      if (!isCurrent()) return;
      const loadedAt = new Date();
      loadedDay.current = localDateOf(loadedAt);
      setDayBoundary(nextLocalMidnight(loadedAt).getTime());
      setSurahNames(nameMap);
      setMemorizedCards(memorizedTotal);
      setGraceNoteSeen(graceSeen);
      setElsewhereClosed(elsewhereSeen);
      if (zaytReturnSeen) markZaytPresented(`return:${zaytReturnSeen}`);
      setZaytReturnLoaded(true);
      setDailyDeckIds(deckIds);
      setDueLoaded(true);
      setLoadVersion((version) => version + 1);
      loadUnlocks();
      setJourneySummary({
        totalLevels: reflectionJourneySummary.totalLevels,
        completedLevels: reflectionJourneySummary.completedLevels,
        currentLevelTitle,
      });
      setResume(resumePosition);
    },
    [db, loadUnlocks, uiLanguage],
  );

  /**
   * Every deck's counts for today, for All decks. Read only while All decks is open: it is closed by
   * default, and the Study button and the counter need only the daily queue.
   */
  const loadDecks = useCallback(
    async (isCurrent: () => boolean) => {
      await migrateLegacyRetentionDecks(db);
      const smartDefinitions = [
        { id: SMART_DECK_IDS.retention, title: s.smartDeckRetentionTitle, subtitle: s.smartDeckRetentionSubtitle, icon: Layers },
        { id: SMART_DECK_IDS.mutashabihat, title: s.smartDeckMutashabihatTitle, subtitle: s.smartDeckMutashabihatSubtitle, icon: Sparkles },
        { id: SMART_DECK_IDS.similarTails, title: s.smartDeckSimilarTailsTitle, subtitle: s.smartDeckSimilarTailsSubtitle, icon: ListEnd },
        { id: SMART_DECK_IDS.qiraat, title: s.smartDeckQiraatTitle, subtitle: s.smartDeckQiraatSubtitle, icon: BookOpenText },
        { id: SMART_DECK_IDS.reasonsOfRevelation, title: s.smartDeckReasonsTitle, subtitle: s.smartDeckReasonsSubtitle, icon: BookMarked },
      ] as const;
      const [smartDisplays, vocabTodayStats] = await Promise.all([
        Promise.all(
          smartDefinitions.map(async (definition) => {
            const [settings, filter] = await Promise.all([readDeckReviewSettings(db, definition.id), readSmartDeckFilter(db, definition.id)]);
            const stats = await getDeckTodayStats(db, definition.id, settings);
            return { ...definition, filter, ...stats };
          }),
        ),
        // Generated word candidates count as the deck's new cards (SPEC 3.6).
        readDeckReviewSettings(db, MEANINGS_DECK_ID).then((settings) => getMeaningsTodayStats(db, settings)),
      ]);
      // Applied only once every deck read, and only for the latest load, as the dashboard is.
      if (!isCurrent()) return;
      setSmartDecks(smartDisplays);
      setVocabStats(vocabTodayStats);
      setDecksLoaded(true);
    },
    [
      db,
      s.smartDeckRetentionTitle,
      s.smartDeckRetentionSubtitle,
      s.smartDeckMutashabihatTitle,
      s.smartDeckMutashabihatSubtitle,
      s.smartDeckSimilarTailsTitle,
      s.smartDeckSimilarTailsSubtitle,
      s.smartDeckQiraatTitle,
      s.smartDeckQiraatSubtitle,
      s.smartDeckReasonsTitle,
      s.smartDeckReasonsSubtitle,
    ],
  );

  const latestDeckLoad = useRef(0);
  const refreshDecks = useCallback(async () => {
    const load = ++latestDeckLoad.current;
    await loadDecks(() => load === latestDeckLoad.current);
  }, [loadDecks]);
  const decksOpenRef = useRef(decksOpen);
  decksOpenRef.current = decksOpen;

  const latestLoad = useRef(0);
  /** Resolves true when this load applied in full and no newer one started. */
  const loadData = useCallback(async (): Promise<boolean> => {
    const load = ++latestLoad.current;
    const isCurrent = () => load === latestLoad.current;
    try {
      await loadDashboard(isCurrent);
      if (decksOpenRef.current) await refreshDecks();
      if (isCurrent()) setLoadFailed(false);
      return isCurrent();
    } catch (e) {
      console.warn(e);
      if (!isCurrent()) return false;
      setLoadFailed(true);
      // A read before the resolver's (the surah names, the deck migration) failed: read the step on
      // its own, so the streak card and the Study button are not held by it.
      refreshStudy();
      return false;
    }
  }, [loadDashboard, refreshDecks, refreshStudy]);

  // Opening All decks reads the decks; the dashboard's own reloads keep them current while open.
  useEffect(() => {
    if (!decksOpen) return;
    refreshDecks().catch((error: unknown) => {
      console.warn(error);
      setLoadFailed(true);
    });
  }, [decksOpen, refreshDecks]);

  /** The Study button or Study more already opened a step during this visit to Home. */
  const studyPending = useRef(false);
  // B3-FIX D: Done after a session focuses Home just after its refresh behind the session end.
  const [fresh] = useState(settledFreshness);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      studyPending.current = false;
      if (!fresh.take()) loadData();
      pendingOpen.current = new Date();
      logOpen();
      return () => {
        focused.current = false;
        fresh.clear();
      };
    }, [fresh, loadData, logOpen]),
  );
  // Due counts roll over with the local day: reload at midnight, or on resume once the date changed.
  // The wird and habit cards follow their own day boundaries and make-up cutoff.
  const reloadForNewDay = useCallback(() => {
    if (!focused.current) fresh.clear();
    else if (loadedDay.current !== localDateOf(new Date())) loadData();
  }, [fresh, loadData]);
  useDayBoundaryRefresh(dayBoundary, reloadForNewDay);

  const retryLoad = useCallback(async () => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    try {
      await loadData();
    } finally {
      retryingRef.current = false;
      if (mountedRef.current) setRetrying(false);
    }
  }, [loadData]);

  // Home behind a session skips each grade's reload: on web every read shares one database worker, so
  // reloads queued behind a session delay its own end screen. Returning to Home reloads anyway.
  useEffect(
    () =>
      subscribeReviewActivity(() => {
        if (focused.current) loadData();
        else fresh.clear();
      }),
    [fresh, loadData],
  );
  useEffect(
    () =>
      subscribeSyncCompleted((summary) => {
        if (!syncChangedLocalData(summary)) return;
        fresh.clear();
        loadData();
      }),
    [fresh, loadData],
  );
  // B3-FIX H1: one reload when a session reaches its end, even behind it, so Done or Back shows
  // today's counts at once instead of the counts from before the session. B3-FIX D: one that
  // finished behind it stands in for the focus reload that follows.
  useEffect(
    () =>
      subscribeSessionSettled(() => {
        fresh.clear();
        void loadData().then((applied) => {
          if (applied && !focused.current) fresh.mark();
        });
      }),
    [fresh, loadData],
  );

  // Publishing happens after commit. Group overlapping badges from that transaction.
  useEffect(
    () =>
      subscribeAchievementUnlocks((unlock) => {
        // Only an unlock published live on this device is new; restored or synced ones are not.
        if (JUZ_UNLOCK.test(unlock.achievementId)) markZaytLiveEvent(juzZaytEventId(unlock));
        setUnlockQueue((current) =>
          current.some((entry) => entry.achievementId === unlock.achievementId) ? current : [...current, unlock],
        );
      }),
    [],
  );

  /** One deck from All decks: a single-deck session, which never spends the daily budget. */
  const handleStartReview = (deckId: string) => {
    router.push({ pathname: "/flashcards/session", params: { deckId } });
  };

  // The Study button opens the step Home last resolved (SPEC 3.1). Home resolves again on focus, after
  // review activity, after a sync that pulled records and at the day boundary, so the step is current
  // and the press opens at once instead of waiting for another read, which takes seconds on web. One
  // open per visit: a second tap before Home loses focus is ignored.
  const startStudy = useCallback(() => {
    const step = study?.step;
    if (studyPending.current || !step || step.kind === "home") return;
    studyPending.current = true;
    router.push(step.href);
  }, [router, study]);

  /** Study more: one more budget for today, then the cards it opened. A failed write can be pressed again. */
  const studyMore = useCallback(() => {
    if (studyPending.current) return;
    studyPending.current = true;
    addStudyMore(db)
      .then(() => router.push(DAILY_SESSION_HREF))
      .catch((error: unknown) => {
        console.warn("[Home] Study more failed:", error);
        studyPending.current = false;
      });
  }, [db, router]);

  const openDecks = useCallback(() => {
    setDecksOpen(true);
    if (decksY !== null) scrollRef.current?.scrollTo({ y: Math.max(0, decksY - 16), animated: true });
  }, [decksY]);

  const openStudySettings = useCallback(() => {
    router.push({ pathname: "/(tabs)/settings", params: { category: "general", section: "daily-study" } } as Href);
  }, [router]);

  // GOAL-04, SPEC 3.5: once the minimum is met, today's plan work is done and the daily list cut at
  // the base budget is empty, the full wird is complete. Study more and cards in other decks never
  // hold it back. Unknown while the wird or the daily queue loads.
  // All from the resolver's one read (planLeft and the queue), so a value Home's other hooks have not
  // refreshed yet, such as a second look that came due while Home was behind a session, cannot mark
  // the day early. A failed read leaves it unknown.
  const remainingToday = study && queue ? study.planLeft + queue.leftAtBase : 1;
  // MST-01: with page or half-page review, Home counts memorized pages instead of ayah cards.
  const pageMode = !!wird && wird.plan.unit !== "ayah";
  const step = study?.step ?? null;
  // Engagement 7.4, LR-8 fallback: one welcome back for every plan on a fresh start after 7 or more
  // days. For a page plan with pages due its start opens the welcome-back review (study.step).
  const rest = habit?.settings.restWeekdays ?? null;
  const returnFacts = habit ? welcomeBackFacts(habit.days, habit.today, (date) => isRestDay(rest, date)) : null;
  const welcomeBack =
    habit && returnFacts
      ? welcomeBackPlacement({
          headline: habit.headline.kind,
          gap: returnFacts.gap,
          hasPlan: !!wird,
          step,
          elsewhere: habit.settings.elsewhere !== null,
        })
      : null;
  // ZAY-02: no Zayt until the setting is known to be on. The return episode is the gap since the
  // last wird day, so the wave plays once per episode, on this device, across launches.
  const practiceSettingsLocked = Platform.OS !== "web" && habit?.settings.settingsLocked === true;
  const showZayt = habit?.settings.showZayt === true;
  const lastWirdDay = returnFacts?.lastWirdDay;
  const returnZaytEventId = welcomeBack !== null && zaytReturnLoaded && lastWirdDay ? `return:${lastWirdDay}` : null;
  const rememberZaytReturn = useCallback(() => {
    if (lastWirdDay) putUserSetting(db, ZAYT_RETURN_SEEN_KEY, lastWirdDay).catch(console.warn);
  }, [db, lastWirdDay]);
  // 2.6 LS-E exit: a wird day in Hafiz after choosing to keep the wird elsewhere.
  const elsewhereBack =
    !!habit &&
    elsewhereBackShows({
      elsewhere: habit.settings.elsewhere,
      today: habit.today,
      doneToday: habit.streak.doneToday,
      closedFor: elsewhereClosed,
    });
  const openReminderSettings = useCallback(() => {
    router.push({ pathname: "/(tabs)/settings", params: { category: "general", section: "reminders" } } as Href);
  }, [router]);
  const closeElsewhereBack = useCallback(() => {
    const elsewhere = habit?.settings.elsewhere;
    if (!elsewhere) return;
    setElsewhereClosed(elsewhere);
    putUserSetting(db, ELSEWHERE_BACK_SEEN_KEY, elsewhere).catch(console.warn);
  }, [db, habit?.settings.elsewhere]);
  useEffect(() => {
    if (!dueLoaded || !habit?.streak.doneToday || remainingToday > 0) return;
    markFullWirdIfComplete(db, { now: new Date(), remaining: remainingToday }).catch(console.warn);
  }, [db, dueLoaded, habit?.streak.doneToday, remainingToday]);

  // 8.3: the streak card's model, from the engagement view of today.
  const planUnit = wird?.plan.unit ?? null;
  const pagesLeftToday = wird && wird.plan.unit !== "ayah" ? wird.todo.length : 0;
  const homeCardPlanLeft = useMemo(
    (): StepAmount | null => {
      if (pagesLeftToday > 0) return { unit: "pages", pages: pagesLeftToday };
      if (habit?.settings.hafiz && planUnit === "ayah" && ayahReviewsDue > 0) return { unit: "ayahs", ayahs: ayahReviewsDue };
      return null;
    },
    [pagesLeftToday, habit?.settings.hafiz, planUnit, ayahReviewsDue],
  );
  const {
    card: homeCard,
    failed: homeCardFailed,
    pending: homeCardPending,
    celebrated,
    refreshing: cardRefreshing,
    actions: homeCardActions,
  } = useHomeCard(
    db,
    habit,
    {
      language: uiLanguage,
      step,
      planUnit,
      // Unknown while the wird loads; without a plan there is no wird review to wait for.
      wirdLeft: wird === undefined || (wird !== null && reviewLeftToday(wird, { remediationDue, ayahReviewsDue })),
      planLeft: homeCardPlanLeft,
      newLinesLeft: wird ? Math.max(0, wird.newLines - wird.memorizeLinesToday) : 0,
      hasMemorized: memorizedCards > 0 || (wird?.memorizedPages ?? 0) > 0,
      showZayt,
      graceNoteDismissed: !!habit && habit.recentGraceDay !== null && graceNoteSeen === habit.recentGraceDay,
      welcomeBack: welcomeBack === "engagement",
    },
    { focused },
  );

  // Wait for this visit's celebration keys. The session end may have shown a milestone
  // while Home was mounted behind it, and the khatm has its own screen and du'a.
  const moment = homeCard?.model.moment;
  const eligible = unlockQueue.filter(({ achievementId }) =>
    habit?.settings.showStreak !== false || streakAchievementTarget(achievementId) === null,
  );
  const { shown, covered } = unlocksBesideMoment(eligible, moment?.streakDays ?? null, celebrated, !!moment?.khatm);
  const notice = nextCelebration(shown);
  const visible = screenFocused && active && (!!habit || habitFailed) && !cardRefreshing && !homeCardPending &&
    !showSearch && !filterDeckId && !reviewSettingsTarget && !deckCardsTarget && !habitBreakOpen && !linksStart && !toast;
  const acknowledge = useCallback((key: string) => {
    const ids = key.split("|").filter((id) => id && !acknowledging.current.has(id));
    if (!ids.length) return;
    latestUnlocksLoad.current += 1;
    for (const id of ids) acknowledging.current.add(id);
    setUnlockQueue((current) => current.filter((entry) => !ids.includes(entry.achievementId)));
    void markAchievementsSeen(db, ids).catch((error) => {
      console.warn(error);
      if (mountedRef.current) setToast(s.achievementSaveFailed);
    }).finally(() => {
      for (const id of ids) acknowledging.current.delete(id);
    });
  }, [db, s.achievementSaveFailed]);
  const coveredKey = covered.join("|");
  useEffect(() => {
    if (visible && coveredKey) acknowledge(coveredKey);
  }, [visible, coveredKey, acknowledge]);
  const noticeKey = notice?.ids.join("|") ?? "";
  // An owed streak heads the inline card. Keep its other lines (e.g. a full week)
  // after Continue, without repeating the same milestone underneath the dialog.
  const [dismissedMoment, setDismissedMoment] = useState<string | null>(null);
  const momentKey = moment?.streakDays ? moment.keys.join("|") : null;
  const replacesTitle = !!momentKey && notice?.unlock.achievementId === `streak_${moment?.streakDays}`;
  const dismissNotice = useCallback(() => {
    if (replacesTitle) setDismissedMoment(momentKey);
    acknowledge(noticeKey);
  }, [acknowledge, noticeKey, replacesTitle, momentKey]);
  let inlineMoment = moment;
  if (moment?.card && momentKey && (replacesTitle || dismissedMoment === momentKey)) {
    const [title, ...lines] = moment.card.lines;
    inlineMoment = { ...moment, card: title ? { title, lines } : null };
  }
  // 3.13: the reliability card's reason, owned here so Zayt stays away while it shows (5.7).
  const reliability = useReliabilityIssue(db, habit?.today ?? null);
  // 5.2, one Zayt per screen: the welcome-back card, then a juz notice, then the streak card's still.
  const zaytHolder = homeZaytHolder({
    showZayt,
    welcomeBack: welcomeBack !== null,
    juzNotice: !!notice?.juz && visible,
    reliabilityCard: reliability.issue !== null,
  });
  const juzZaytId = notice?.juz && zaytHolder === "juz" ? juzZaytEventId(notice.juz) : null;

  const dismissGraceNote = useCallback(() => {
    const seen = habit?.recentGraceDay;
    if (!seen) return;
    setGraceNoteSeen(seen);
    putUserSetting(db, GRACE_NOTE_SEEN_KEY, seen).catch(console.warn);
  }, [db, habit?.recentGraceDay]);

  // Start until anything was graded today, Continue after.
  const startedToday =
    (habit?.minimumProgressToday ?? 0) > 0 || (wird?.done.length ?? 0) > 0 || (queue?.studiedToday ?? 0) > 0 || !!wird?.memorizeDoneToday;
  const nothingLeft = step?.kind === "home" && step.reason === "done";
  // B3-FIX C: the header's lines and Study row are known once the counts, the wird and (with a plan)
  // the habit are. Until then the header keeps the largest height it was laid out at for its width
  // and layout, and holds it after, so neither a wird with no plan (no count block) nor a day with no
  // Study button pulls the streak card up. Only a taller header than the reserved one still moves it.
  const headerSettled = dueLoaded && wird !== undefined && (wird === null || !!habit || habitFailed);
  const holdsHeader = !!headerHold && headerHold.width === headerWidth && headerHold.stacked === headerStacked;
  const onHeaderLayout = (event: LayoutChangeEvent) => {
    const measuredWidth = Math.round(event.nativeEvent.layout.width);
    const measuredHeight = event.nativeEvent.layout.height;
    setHeaderWidth(measuredWidth);
    if (headerSettled) return;
    const stacked = stackedAt(measuredWidth);
    setHeaderHold((current) =>
      current && current.width === measuredWidth && current.stacked === stacked
        ? current.height >= measuredHeight
          ? current
          : { ...current, height: measuredHeight }
        : { width: measuredWidth, stacked, height: measuredHeight },
    );
  };
  const heldBack = studyMoreCount(queue);
  const deckTitles: Record<string, string> = {
    [SMART_DECK_IDS.retention]: s.smartDeckRetentionTitle,
    [SMART_DECK_IDS.mutashabihat]: s.smartDeckMutashabihatTitle,
    [SMART_DECK_IDS.similarTails]: s.smartDeckSimilarTailsTitle,
    [SMART_DECK_IDS.qiraat]: s.smartDeckQiraatTitle,
    [SMART_DECK_IDS.reasonsOfRevelation]: s.smartDeckReasonsTitle,
    [MEANINGS_DECK_ID]: s.vocabDeckTitle,
  };
  const deckTitle = (deckId: string) => deckTitles[deckId] ?? deckId;
  const parts = wird && queue && study ? todayParts(wird, { remediationDue, memorizeOpen: study.memorizeOpen }, queue) : null;

  const showDeckLabels = width >= VIEWPORT_BREAKPOINTS.sidebar;

  return (
    <Screen>
      {/* The content ends at the floating tab bar's top, so no card rests under the bar (PHONE-2 G5). */}
      <ScreenScrollView
        ref={scrollRef}
        maxWidth={DESKTOP_CONTENT_MAX_WIDTH}
        bottomInset={COMPACT_SCREEN_BOTTOM_INSET}
        clearTabBar
      >
        <View className="pt-6 pb-3">
          <View
            className={`flex-row items-center justify-between ${isRTL ? "flex-row-reverse" : ""}`}
            style={mirroredRowStyle}
          >
            <Text
              className="text-warm-400 dark:text-neutral-400 uppercase"
              style={{ fontFamily: "Manrope_600SemiBold", fontSize: 10, letterSpacing: 1.8 }}
            >
              {isRTL ? formatArabicDate(new Date()) : new Date().toLocaleDateString()}
            </Text>
            <Pressable
              onPress={() => setShowSearch(true)}
              accessibilityRole="button"
              accessibilityLabel={s.searchTitle}
              className="w-11 h-11 items-center justify-center rounded-full"
              style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
            >
              <Search size={22} color={isDark ? "#d4d4d4" : "#5C554E"} />
            </Pressable>
          </View>
        </View>

        {loadFailed && (
          <Card elevation="low" className="p-4 mb-6">
            <View className={`items-center gap-3 ${isRTL ? "flex-row-reverse" : "flex-row"}`} style={mirroredRowStyle}>
              <Text
                className="flex-1 text-charcoal dark:text-neutral-200"
                style={manropeStyle(13, "medium", { dir: isRTL, lineHeight: 19 })}
                accessibilityRole="alert"
              >
                {s.homeLoadFailed}
              </Text>
              <Pressable
                onPress={retryLoad}
                disabled={retrying}
                accessibilityRole="button"
                accessibilityLabel={s.homeLoadRetry}
                accessibilityState={{ busy: retrying, disabled: retrying }}
                className="rounded-full bg-primary-accent px-4 min-h-[44px] flex-row items-center justify-center gap-2"
                style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.97 : 1 }] })}
              >
                {retrying ? <ActivityIndicator size="small" color="#fff" /> : null}
                <Text className="text-white" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 12 }}>
                  {s.homeLoadRetry}
                </Text>
              </Pressable>
            </View>
          </Card>
        )}

        <View className="mb-6">
          {/* The counts and Start Review share a row when there is room (about 330 px, 370 px with a
              three-digit due count). Otherwise Start Review takes its own full-width line below the
              counts, the same in both languages, instead of wrapping as a stray pill. */}
          <View
            testID="home-header"
            onLayout={onHeaderLayout}
            className={headerStacked ? "gap-3" : `flex-row items-end justify-between gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
            style={[headerStacked ? undefined : mirroredRowStyle, holdsHeader ? { minHeight: headerHold.height } : undefined]}
          >
            {/* Stacked, the counts may still need more than one line at very large text sizes. */}
            <View
              className={`${headerStacked ? "flex-wrap" : "grow shrink-0"} flex-row items-end gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
              style={mirroredRowStyle}
            >
              {/* SPEC 3.2: today's daily cards, cut at the budget. Hidden without a plan. */}
              {wird === null ? null : (
                <View className={isRTL ? "items-end" : "items-start"}>
                  {/* B3-FIX H2: before the counts load, each line is laid out with a stand-in number and
                      hidden under its skeleton, so the header already has its final height and the
                      streak card below it never moves when the counts arrive. */}
                  <ReservedLine loaded={dueLoaded} isDark={isDark} radius={16}>
                    <Text
                      className="text-charcoal dark:text-neutral-100"
                      // Already display size; larger system text grows it only a little more.
                      maxFontSizeMultiplier={1.3}
                      style={{ fontFamily: "NotoSerif_700Bold", fontSize: 68, lineHeight: 68 }}
                    >
                      {localNumber(dueLoaded ? cardCounts.total : 0)}
                    </Text>
                  </ReservedLine>
                  <Text className="text-warm-400 dark:text-neutral-400" style={manropeStyle(12, "medium", { dir: isRTL })}>
                    {s.flashcardsDueToday}
                  </Text>
                  {/* Cards only: the plan's pages are counted on the Today card, never added in here. */}
                  <ReservedLine loaded={dueLoaded} isDark={isDark} radius={6} bare>
                    <Text className="text-warm-600 dark:text-neutral-400" style={manropeStyle(12, "semibold", { dir: isRTL })}>
                      {dueLoaded
                        ? interpolate(s.homeDueNew, { due: localNumber(cardCounts.due), new: localNumber(cardCounts.fresh) })
                        : interpolate(s.homeDueNew, { due: localNumber(0), new: localNumber(0) })}
                    </Text>
                  </ReservedLine>
                </View>
              )}
              <View className={`pb-1 ${isRTL ? "items-end" : "items-start"}`}>
                <ReservedLine loaded={dueLoaded} isDark={isDark} radius={10}>
                  <Text
                    className="text-warm-500 dark:text-neutral-400"
                    style={[manropeStyle(24, "semibold", { lineHeight: 28 }), { fontVariant: ["tabular-nums"] }]}
                  >
                    {localNumber(dueLoaded ? (pageMode ? wird!.memorizedPages : memorizedCards) : 0)}
                  </Text>
                </ReservedLine>
                <Text className="text-warm-400 dark:text-neutral-400" style={manropeStyle(11, "medium", { dir: isRTL })}>
                  {pageMode ? s.hifzHomeMemorizedPages : s.homeMemorized}
                </Text>
              </View>
            </View>
            {!headerSettled ? (
              // Stacked, the Study button (or Set up a plan) takes its own row: hold that row too (B3-FIX H2).
              headerStacked ? (
                // The row's own button as the stand-in, so scaled system text sizes the hold (A54 b5).
                <ReservedLine loaded={false} isDark={isDark} radius={22}>
                  <HeaderAction label={s.studyStart} icon={<Play size={15} color="#fff" />} onPress={noop} stacked />
                </ReservedLine>
              ) : null
            ) : wird === null ? (
              <HeaderAction label={s.studySetUpPlan} onPress={() => router.push("/hifz/setup" as Href)} stacked={headerStacked} />
            ) : step && step.kind !== "home" && welcomeBack === null ? (
              // SPEC 3.1: one Study button. A welcome-back card below takes its place that day.
              <HeaderAction
                label={startedToday ? s.studyContinue : s.studyStart}
                icon={<Play size={15} color="#fff" />}
                onPress={startStudy}
                stacked={headerStacked}
              />
            ) : nothingLeft && habit?.streak.doneToday ? (
              <View
                className={`min-h-[44px] items-center gap-2 ${isRTL ? "flex-row-reverse" : "flex-row"}`}
                style={mirroredRowStyle}
                accessibilityRole="text"
              >
                <CheckCircle2 size={16} color={isDark ? "#2dd4bf" : "#0d9488"} />
                <Text className="text-primary-muted dark:text-primary-bright" style={manropeStyle(13, "bold")}>
                  {s.studyAllDone}
                </Text>
              </View>
            ) : nothingLeft && habit && queue ? (
              // Nothing left and the minimum not met: name the shortfall and offer a way to meet it.
              <View className={`gap-2 ${headerStacked ? "" : isRTL ? "items-start" : "items-end"}`} style={{ flexShrink: 1 }}>
                <Text className="text-warm-600 dark:text-neutral-400" style={manropeStyle(12, "semibold", { dir: isRTL })}>
                  {interpolate(habit.settings.showStreak === false ? s.studyShortfallPlain : s.studyShortfall, {
                    cards: formatCards(shortfallCards(queue, habit.minimumProgressToday), uiLanguage),
                  })}
                </Text>
                <HeaderAction
                  label={heldBack > 0 ? s.studyMore : s.studyAllDecks}
                  onPress={heldBack > 0 ? studyMore : openDecks}
                  stacked={headerStacked}
                />
                {heldBack > 0 ? (
                  // What one press adds, as on the session end screens (SPEC 3.2).
                  <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(11, "medium", { dir: isRTL })}>
                    {interpolate(s.studyMoreAdds, { cards: formatCards(heldBack, uiLanguage) })}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {habit && homeCard ? (
            <HomeCardSignal db={db} card="streak">
            <WirdStreakCard
              model={inlineMoment === moment ? homeCard.model : { ...homeCard.model, moment: inlineMoment ?? null }}
              overview={habit}
              language={uiLanguage}
              isDark={isDark}
              s={s}
              zaytHere={zaytHolder === "streak"}
              onDismissGraceNote={dismissGraceNote}
              onOpenBreak={() => {
                setBreakReason(undefined);
                setHabitBreakOpen(true);
              }}
              onLater={homeCardActions.later}
              onDeclineEarnBack={homeCardActions.declineEarnBack}
              onFinishStrong={homeCardActions.finishStrong}
              onOffApp={(target, listener) => homeCardActions.offApp(target, { surface: "home", listener })}
              onToast={setToast}
              rulesMinimum={fullMinimum(habit.settings.minimum, wird?.plan.unit ?? null)}
              rulesCutoff={formatClockTime(homeCard.times.cutoffTomorrow, uiLanguage)}
            />
            </HomeCardSignal>
          ) : habitFailed || homeCardFailed ? null : (
            // Hold the card's place while it loads, so the content below does not jump down.
            <Skeleton testID="home-streak-card-pending" isDark={isDark} height={64} borderRadius={24} className="mt-4" accessibilityElementsHidden />
          )}
          {/* NOT-03: the in-app reminder, on web and while native notifications are off. Its Start opens
              the same plan-aware route as a notification tap (lib/notifications/reminder-route). */}
          <WirdReminderBanner
            wirdStartable={!step || step.kind !== "home"}
            // A card still loading counts as shown: its line would replace the banner's wird line.
            streakCardShown={!!habit && (!!homeCard || homeCardPending)}
            // A wird reminder opens the same step as the Study button, at once and under its guard, so
            // the two can never stack two sessions. Other reminders open their own route.
            onStart={(route) => {
              if (route === "wird" && step && step.kind !== "home") startStudy();
              else openReminderRoute(db, route).catch(console.warn);
            }}
          />
          <LazyHomeHabitSignals
            db={db}
            habit={habit}
            homeCard={homeCard}
            wird={wird}
            step={step}
            welcomeBack={welcomeBack}
            elsewhereBack={elsewhereBack}
            setupOfferShown={setupOfferShown}
            onOfferShown={setSetupOfferShown}
            practiceSettingsLocked={practiceSettingsLocked}
            showZayt={showZayt}
            uiLanguage={uiLanguage}
            isDark={isDark}
            s={s}
            reliability={reliability}
            onInvite={setLinksStart}
            onToast={setToast}
          />
        </View>

        <LazyHomeReturnCards
          db={db}
          habit={habit}
          wird={wird}
          step={step}
          welcomeBack={welcomeBack}
          elsewhereBack={elsewhereBack}
          returnFacts={returnFacts}
          practiceSettingsLocked={practiceSettingsLocked}
          showZayt={showZayt}
          returnZaytEventId={returnZaytEventId}
          uiLanguage={uiLanguage}
          s={s}
          loadVersion={loadVersion}
          onZaytPresented={rememberZaytReturn}
          onStart={startStudy}
          onOpenExcuse={(reason) => {
            setBreakReason(reason);
            setHabitBreakOpen(true);
          }}
          onOpenReminderSettings={openReminderSettings}
          onCloseElsewhereBack={closeElsewhereBack}
          onToast={setToast}
        />


        {wird !== undefined ? (
          <WirdPlanCard
            wird={wird}
            parts={parts}
            deckTitle={deckTitle}
            secondLooksDue={secondLooksDue}
            nextLookAt={nextLookAt}
            language={uiLanguage}
            isDark={isDark}
            s={s}
            onStartMemorize={() => router.push("/hifz/memorize" as Href)}
          />
        ) : (
          <Skeleton isDark={isDark} height={160} borderRadius={32} className="mb-6" accessibilityElementsHidden />
        )}

        {monthlyCheckDue && welcomeBack === null ? (
          <MonthlyCheckCard
            language={uiLanguage}
            s={s}
            onStart={() => router.push({ pathname: "/hifz/review", params: { mode: "monthly_check" } } as Href)}
            onDecline={() => {
              markMonthlyCheck(db).then(refreshWird).catch(console.warn);
            }}
          />
        ) : null}

        {wird ? (
          <WirdExtras
            db={db}
            inboxCount={inboxCount}
            hasMemorizedPages={wird.memorizedPages > 0}
            memorizeToday={wird.memorizeDoneToday}
            language={uiLanguage}
            isDark={isDark}
            s={s}
            onStrengthen={() => router.push({ pathname: "/hifz/review", params: { mode: "mistakes" } } as Href)}
          />
        ) : null}

        {/* Continue reading opens the saved ayah as one explicit target; a new reader gets a start card. */}
        {resume !== undefined ? (
          <ContinueReadingCard
            resume={resume}
            surahNames={surahNames}
            onPress={() => openMushaf(resume ? { surah: resume.surah, ayah: resume.ayah } : { surah: 1, ayah: 1 })}
          />
        ) : null}

        <HomeDecksSection
          decksOpen={decksOpen}
          decksLoaded={decksLoaded}
          dailyDeckIds={dailyDeckIds}
          smartDecks={smartDecks}
          vocabStats={vocabStats}
          inboxCount={inboxCount}
          surahNames={surahNames}
          compactDeckCards={compactDeckCards}
          showDeckLabels={showDeckLabels}
          onToggleOpen={() => setDecksOpen((open) => !open)}
          onLayoutY={setDecksY}
          onOpenStudySettings={openStudySettings}
          onStartReview={handleStartReview}
          onConfigureFilter={setFilterDeckId}
          onConfigureReviewSettings={setReviewSettingsTarget}
          onShowDeckCards={setDeckCardsTarget}
          onOpenMistakes={() => router.push({ pathname: "/hifz/review", params: { mode: "mistakes" } } as Href)}
        />

        {journeySummary.totalLevels > 0 && (
          <ReflectionJourneyCard
            summary={journeySummary}
            onPress={() => router.push("/reflection-journey" as Href)}
          />
        )}

        {isBoardEnabled() ? <SecondaryDestinations destinations={["leaderboard"]} /> : null}

        {/* The web download offer lives in Settings > About; the app keeps its in-app update notice. */}
        {Platform.OS !== "web" ? <AppReleaseCard /> : null}

        {/* Optional sync comes last so it never pushes study down; hidden when accounts are not configured. */}
        {accountPromo.visible ? (
          <AccountPromoCard
            surface="home"
            title={s.homeAuthCardTitle}
            message={s.homeAuthCardSubtitle}
            logInLabel={s.homeAuthCardSignIn}
            signUpLabel={s.homeAuthCardSignUp}
            onDismiss={accountPromo.dismiss}
          />
        ) : null}
      </ScreenScrollView>

      {visible && notice && (
        <AchievementNotice
          key={notice.unlock.achievementId}
          id={notice.unlock.achievementId}
          zayt={
            juzZaytId ? (
              <ZaytAnimation
                tier="M"
                animation="A15"
                reward={{ kind: "glint", enabled: habit?.settings.zaytSounds === true }}
                height={112}
                presentationId={isZaytLiveEvent(juzZaytId) ? juzZaytId : null}
                lifetimeTier={returnFacts ? lifetimeTier(returnFacts.lifetime) : undefined}
              />
            ) : null
          }
          moreCount={notice.moreCount}
          onDismiss={dismissNotice}
          onOpen={() => router.navigate({ pathname: "/(tabs)/progress", params: { achievements: "1" } } as Href)}
        />
      )}
      <HomeModals
        db={db}
        uiLanguage={uiLanguage}
        isDark={isDark}
        s={s}
        showSearch={showSearch}
        searchQuery={searchQuery}
        onCloseSearch={() => {
          setShowSearch(false);
          setSearchQuery("");
        }}
        filterDeckId={filterDeckId}
        onCloseFilter={() => setFilterDeckId(null)}
        reviewSettingsTarget={reviewSettingsTarget}
        onCloseReviewSettings={() => setReviewSettingsTarget(null)}
        deckCardsTarget={deckCardsTarget}
        onCloseDeckCards={() => setDeckCardsTarget(null)}
        habitBreakOpen={habitBreakOpen}
        onCloseHabitBreak={() => setHabitBreakOpen(false)}
        pause={habit?.settings.pause ?? null}
        breakReason={breakReason}
        offApp={
          homeCard?.model.offApp
            ? {
                today: homeCard.model.offApp.today?.text ?? null,
                yesterday: homeCard.model.offApp.yesterday?.text ?? null,
                onPress: (target) => homeCardActions.offApp(target, { surface: "break" }),
              }
            : null
        }
        linksStart={linksStart}
        onCloseLinks={() => setLinksStart(null)}
        onSignIn={() => {
          setLinksStart(null);
          router.push("/auth/login" as Href);
        }}
        toast={toast}
        onDismissToast={() => setToast(null)}
        onSavedWithNotice={(notice) => {
          setToast(notice);
          loadData();
        }}
        onReloadData={loadData}
      />
    </Screen>
  );
}
