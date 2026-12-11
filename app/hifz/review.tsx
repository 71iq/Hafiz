import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, ScrollView, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove, type NavigationAction } from "@react-navigation/native";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { Skeleton } from "@/components/ui/Skeleton";
import { getGradeSchedulePreviews } from "@/components/flashcards/GradingButtons";
import {
  useCommitmentLabel,
  strongerWirdEvent,
  type SessionHabitInput,
} from "@/components/habit/session-habit-helpers";
import { DriftPairPrompt } from "@/components/hifz/DriftPairPrompt";
import {
  HifzDatabaseGate,
  HifzLoadingSkeleton,
  HifzSessionHeaderRow,
  useEndHifzSessionOnUnmount,
} from "@/components/hifz/session-chrome";
import { MistakeTypeSheet } from "@/components/hifz/MistakeTypeSheet";
import {
  ReviewClozeDrillView,
  ReviewEmptyErrorView,
  ReviewMistakeDrillView,
  ReviewPageActionBar,
  ReviewReciteLevelControls,
  ReviewSeamCheckCard,
  ReviewSeamDrillView,
  ReviewSummaryView,
  ayahOnPage,
  nextQueue,
  NO_TOTALS,
  reviewItemKey,
  tierLabel,
  type AyahText,
  type ItemOutcome,
  type Phase,
  type QueueItem,
  type Totals,
} from "@/components/hifz/ReviewPhaseViews";
import {
  HIDDEN,
  RecitationPage,
  orderedTokens,
  visibleLines,
  type RevealState,
} from "@/components/hifz/RecitationPage";
import { loadPageWordsData } from "@/lib/mushaf/page-words";
import { useDatabase } from "@/lib/database/provider";
import { loadSurahNames } from "@/lib/database/quran-metadata";
import { readDeckReviewSettings } from "@/lib/fsrs/queries";
import { endReviewSession, startReviewSession, type ReviewSessionRef } from "@/lib/fsrs/review-sessions";
import { Rating, type Grade } from "@/lib/fsrs/scheduler";
import type { DeckReviewSettings } from "@/lib/fsrs/types";
import { localDateOf } from "@/lib/habit/dates";
import { loadHabitOverview, type WirdProgressEvent } from "@/lib/habit/queries";
import { useActiveClock } from "@/lib/habit/use-active-clock";
import {
  dismissInboxItem,
  INBOX_ITEMS_PER_REVIEW,
  loadDriftDrills,
  readMistakeInbox,
  recordDrillResult,
  type RecitationErrorType,
} from "@/lib/hifz/errors";
import {
  loadInterleaveCandidates,
  pickInterleavePair,
  type InterleaveCandidates,
} from "@/lib/hifz/interleave";
import { pairKey, similarPair } from "@/lib/hifz/similar";
import { useVerseMeanings } from "@/lib/hifz/use-verse-meanings";
import { GRADE_CAP, defaultSupportLevel, isGradable, type SupportLevel } from "@/lib/hifz/grading";
import { loadRecitationPage, type PageToken, type RecitationPage as PageData } from "@/lib/hifz/page-data";
import { loadPageCards, loadTodayWird, toPlanPage, type PageCard } from "@/lib/hifz/pages";
import {
  halfLineNumbers,
  hasSeamAfter,
  loadDueRemediation,
  remediationPolicy,
  type Half,
} from "@/lib/hifz/remediation";
import { markMonthlyCheck, monthlyCheckCandidates, pickMonthlyCheck } from "@/lib/hifz/progress";
import type { HifzPlan } from "@/lib/hifz/plan";
import {
  combineHalves,
  emptyAttempt,
  endOfLineAt,
  nextHiddenWord,
  proposedHalvesRating,
  proposedRating,
  recordReviewPace,
  savePageGrade,
  saveRemediationGrade,
  type Attempt,
  type HalfAttempts,
} from "@/lib/hifz/review";
import { pagePolicy } from "@/lib/hifz/tiers";
import { refreshWeakSpots } from "@/lib/hifz/use-weak-spots";
import { HIFZ_PAGES_DECK_ID, juzOfPage } from "@/lib/hifz/units";
import { formatAyahRef } from "@/lib/arabic";
import { formatDays, formatNumber } from "@/lib/i18n/count";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { returnToTabs } from "@/lib/navigation/return-to-tabs";
import { addStudyMore } from "@/lib/study/daily-queue";
import { DAILY_SESSION_HREF, type StudyStep } from "@/lib/study/resolve";
import { useNextStudyStep } from "@/components/habit/SessionNextStep";
import { useSessionLeaveState } from "@/lib/navigation/entry-route";
import { useSettings } from "@/lib/settings/context";
import { hapticMedium } from "@/lib/haptics";

/**
 * The wird review (4.4.2): today's planned pages in order, recent then long-term, each recited at a
 * support level, checked word by word, and graded with the rubric's proposal (4.2), followed by up
 * to 6 drills from the mistake inbox (ERR-04). Progress saves after every page (REV-01). With the
 * half-page unit (UNIT-02) each page is recited and checked as its first half, then its second, and
 * graded once as the page. A reviewed page with a memorized similar verse brings an ungraded "Which
 * one" prompt two pages later (MUT-03).
 */
function HifzReviewScreen() {
  const db = useDatabase();
  const s = useStrings();
  const { isDark, isRTL, uiLanguage, fontSize, lineHeight } = useSettings();
  // An Arabic comma in Arabic: beside Arabic-Indic digits a middle dot reads as a zero.
  const headerJoin = uiLanguage === "ar" ? "، " : " · ";
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ mode?: string; level?: string }>();
  const mode = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const drillsOnly = mode === "mistakes";
  // 6.4: a returning user starts with their strongest pages at the support level they chose.
  const welcomeBack = mode === "welcome_back";
  // MST-05: the monthly check reviews 5 random pages not seen in two weeks and reports honestly.
  const monthlyCheck = mode === "monthly_check";
  const welcomeLevel = ((): SupportLevel | null => {
    const raw = Number(Array.isArray(params.level) ? params.level[0] : params.level);
    return raw === 2 || raw === 3 || raw === 4 ? raw : null;
  })();
  const { width } = useWindowDimensions();
  const pageWidth = Math.min(width, 640);
  const dir = isRTL ? "rtl" : "ltr";

  const [phase, setPhase] = useState<Phase>("loading");
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [plan, setPlan] = useState<HifzPlan | null>(null);
  const [baseSettings, setBaseSettings] = useState<DeckReviewSettings | null>(null);
  const [pageData, setPageData] = useState<PageData | null>(null);
  const [surahNames, setSurahNames] = useState<Map<number, string>>(new Map());
  const [attempt, setAttempt] = useState<Attempt>(emptyAttempt(4));
  /** Half-page review (UNIT-02): the half of the current page on screen. */
  const [part, setPart] = useState<Half>("a");
  /** Half-page review: the first half's attempt, kept once its check is done, for the page's grade. */
  const [firstHalf, setFirstHalf] = useState<Attempt | null>(null);
  const [reveal, setReveal] = useState<RevealState>(HIDDEN);
  const [markingKey, setMarkingKey] = useState<string | null>(null);
  const [markingToken, setMarkingToken] = useState<PageToken | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exitOpen, setExitOpen] = useState(false);
  const [drillShownIndex, setDrillShownIndex] = useState<number | null>(null);
  const [listener, setListener] = useState(false);
  const [totals, setTotals] = useState<Totals>(NO_TOTALS);
  /** The totals including every finished save, updated in the same tick so finalization never reads a stale render. */
  const totalsRef = useRef<Totals>(NO_TOTALS);
  /**
   * One action at a time. Taken synchronously on the tap, before React renders `busy`, and held through
   * the save, the advance and any finalization, so a second tap cannot save the same item twice.
   */
  const actionLock = useRef(false);
  /** The queue index actions may act on. It moves past an item once its save succeeds, so a stale handler for that item does nothing. */
  const actionIndex = useRef(0);
  /** Where to go after the active save succeeds. A failure keeps the item open to retry. */
  const leaveWhenSettled = useRef<"exit" | "summary" | null>(null);
  /** Set once the screen leaves on purpose, so the remove guard below lets that navigation through. */
  const exiting = useRef(false);
  /** A back press or gesture held for the leave confirmation or a save; leaving carries it out. */
  const pendingBack = useRef<NavigationAction | null>(null);
  /** The rendered copy of leaveWhenSettled, so Close shows that its press is waiting for the save. */
  const [leavePending, setLeavePending] = useState(false);
  // Pages the user holds, declared or reviewed: a seam leads only into one of them.
  const [heldPages, setHeldPages] = useState<ReadonlySet<number>>(new Set());
  const [seamText, setSeamText] = useState<AyahText | null>(null);
  const [seamShown, setSeamShown] = useState(false);
  const [planProgress, setPlanProgress] = useState<{ done: number; total: number } | null>(null);
  const [habitResult, setHabitResult] = useState<SessionHabitInput | null>(null);
  // Read again once the session ends, so a finished review is reflected (STR-20, REMIND-07).
  const commitLabel = useCommitmentLabel(db, s, uiLanguage, habitResult);
  const sessionRef = useRef<ReviewSessionRef | null>(null);
  // Session and item times count only while the review is on screen with the app active.
  const sessionClock = useActiveClock();
  const itemClock = useActiveClock();
  const wirdEvent = useRef<SessionHabitInput["event"]>(null);
  const againCount = useRef(0);
  /** Pages graded in this session, so a page a learning step brings back is a later grade, not a new page. */
  const gradedPages = useRef<Set<string>>(new Set());
  const minutesPerPage = useRef(3);
  const pageScrollRef = useRef<ScrollView>(null);
  /** The queue index whose seam check was already scrolled into view. */
  const seamScrolledFor = useRef<number | null>(null);
  /** MUT-03: the similar-verse groups on each page of the session, read once when it loads. */
  const interleaveCandidates = useRef<InterleaveCandidates>(new Map());
  /** MUT-03: the groups and verse pairs the session asks about, drift prompts included, and the prompts it added. */
  const asked = useRef({ groups: new Set<string>(), pairs: new Set<string>(), prompts: 0 });

  const current = queue[index] ?? null;
  // UNIT-02: with the half-page unit, a page is recited in two halves; remediation items stay as they are.
  const inHalves = current?.kind === "page" && plan?.unit === "half";
  /** Both halves of the page, once the second is on screen: what the page's grade is built from. */
  const halves: HalfAttempts | null = inHalves && part === "b" && firstHalf ? { a: firstHalf, b: attempt } : null;
  /** What the check grades: the page's whole attempt, from both halves once the second is checked. */
  const gradedAttempt = halves ? combineHalves(halves) : attempt;

  const latestLoadRef = useRef(0);
  useEffect(
    () => () => {
      latestLoadRef.current += 1;
    },
    [],
  );

  const load = useCallback(async () => {
    const request = ++latestLoadRef.current;
    const isCurrent = () => request === latestLoadRef.current;
    // Loading again (new params on this screen) starts a session the remove guard covers again.
    exiting.current = false;
    setPhase("loading");
    try {
      const now = new Date();
      const today = localDateOf(now);
      const [wird, inbox, names, base] = await Promise.all([
        loadTodayWird(db, now),
        readMistakeInbox(db, today, INBOX_ITEMS_PER_REVIEW),
        loadSurahNames(db),
        readDeckReviewSettings(db, HIFZ_PAGES_DECK_ID),
      ]);
      if (!isCurrent()) return;
      setSurahNames(new Map(names.map((row) => [row.number, row.name_arabic])));
      setBaseSettings(base);
      const items: QueueItem[] = [];
      /** The page cards, read for the plan or, in a mistakes session, once a drift's sibling page needs one. */
      let pageCards: PageCard[] | null = null;
      if (wird && !drillsOnly) {
        setPlan(wird.plan);
        minutesPerPage.current = wird.minutesPerReviewPage;
        setPlanProgress({ done: wird.done.length, total: wird.total });
        const cards = await loadPageCards(db, { today, plan: wird.plan });
        if (!isCurrent()) return;
        pageCards = cards;
        const byId = new Map(cards.map((card) => [card.row.id, card]));
        setHeldPages(new Set(cards.filter((card) => card.tier !== "new").map((card) => card.page)));
        let todo = monthlyCheck
          ? pickMonthlyCheck(monthlyCheckCandidates(cards, today)).map((card) => toPlanPage(card, today, now))
          : [...wird.todo];
        if (welcomeBack) {
          // Three warm-up pages with the highest recall first, then the weakest (6.4 step 3).
          const byRecall = [...todo].sort((a, b) => (b.retrievability ?? 0) - (a.retrievability ?? 0));
          const warmUp = byRecall.slice(0, 3);
          const rest = byRecall.slice(3).reverse();
          todo = [...warmUp, ...rest];
        }
        for (const page of todo) {
          const card = byId.get(page.cardId);
          if (card) items.push({ kind: "page", card, retrievability: page.retrievability });
        }
      } else if (wird) {
        setPlan(wird.plan);
      }
      // SCH-06, SCH-08, ERR-06: relearning half pages and seams, and due weak-spot cloze cards, come
      // after the pages and before drills.
      if (!welcomeBack && !monthlyCheck) {
        for (const unit of await loadDueRemediation(db, now)) {
          if (!isCurrent()) return;
          if (unit.kind === "half") {
            items.push({ kind: "half", card: unit.row, page: unit.page, half: unit.half });
          } else if (unit.kind === "cloze") {
            const row = await db.getFirstAsync<{ v2_page: number }>(
              "SELECT v2_page FROM quran_text WHERE surah = ? AND ayah = ?",
              [unit.surah, unit.ayah],
            );
            if (!isCurrent()) return;
            if (row) items.push({ kind: "cloze", card: unit.row, surah: unit.surah, ayah: unit.ayah, word: unit.word, page: row.v2_page });
          } else {
            const [prompt, answer] = await Promise.all([
              ayahOnPage(db, unit.page, "last"),
              ayahOnPage(db, unit.page + 1, "first"),
            ]);
            if (!isCurrent()) return;
            items.push({ kind: "seam", card: unit.row, page: unit.page, prompt, answer });
          }
        }
      }
      for (const item of monthlyCheck ? [] : inbox) {
        if (item.ayah === null) continue;
        const row = await db.getFirstAsync<{ text_qcf2: string; text_uthmani: string; v2_page: number }>(
          "SELECT text_qcf2, text_uthmani, v2_page FROM quran_text WHERE surah = ? AND ayah = ?",
          [item.surah, item.ayah],
        );
        if (!isCurrent()) return;
        items.push({ kind: "drill", item, text: row ? { qcf2: row.text_qcf2, uthmani: row.text_uthmani, page: row.v2_page } : null });
      }
      // SCH-07, MUT-04: after a drift into a known sibling, the next session recites the sibling's page,
      // and the next three ask which verse of the pair is which. The ayah's own drill stays above.
      for (const drill of monthlyCheck ? [] : await loadDriftDrills(db, today)) {
        if (!isCurrent()) return;
        const page = drill.siblingPage;
        const queued = page === null ? -1 : items.findIndex((item) => item.kind === "page" && item.card.page === page);
        const shared = queued < 0 ? null : items[queued];
        if (shared?.kind === "page") {
          // Another drift's page: it stays while either drift does. A planned page has no drift and stays anyway.
          if (shared.drift) items[queued] = { ...shared, drift: [...shared.drift, { errorIds: drill.errorIds, pair: drill.pair }] };
        } else if (page !== null && wird) {
          pageCards ??= await loadPageCards(db, { today, plan: wird.plan });
          if (!isCurrent()) return;
          const card = pageCards.find((candidate) => candidate.page === page);
          if (card) {
            items.push({
              kind: "page",
              card,
              retrievability: toPlanPage(card, today, now).retrievability,
              drift: [{ errorIds: drill.errorIds, pair: drill.pair }],
            });
          }
        }
        // The prompt alternates between the two verses across its sessions.
        items.push({ kind: "pair", errorIds: drill.errorIds, pair: drill.pair, target: drill.sessionsSince % 2 === 0 ? "self" : "sibling" });
      }
      // MUT-03: a regular wird review asks "Which one" after a page with a similar verse whose sibling is
      // memorized. A drift's prompt already covers its group and pair. The candidates are read once; a
      // failed read leaves the review without these prompts.
      const pairs = items.flatMap((item) => (item.kind === "pair" ? [item.pair] : []));
      const nextInterleaveCandidates =
        wird && !drillsOnly && !welcomeBack && !monthlyCheck
          ? await loadInterleaveCandidates(
              db,
              items.flatMap((item) => (item.kind === "page" ? [item.card.page] : [])),
            ).catch((interleaveError: unknown) => {
              console.warn("[HifzReview] Similar-verse prompts failed to load:", interleaveError);
              return new Map();
            })
          : new Map();
      if (!isCurrent()) return;
      asked.current = {
        groups: new Set(pairs.map((pair) => pair.groupId)),
        pairs: new Set(pairs.map((pair) => pairKey(pair.self, pair.sibling))),
        prompts: 0,
      };
      interleaveCandidates.current = nextInterleaveCandidates;
      sessionRef.current = startReviewSession(
        drillsOnly ? "mistakes" : welcomeBack ? "welcome_back" : monthlyCheck ? "portion_check" : "wird",
      );
      sessionClock.reset();
      actionIndex.current = 0;
      gradedPages.current = new Set();
      totalsRef.current = NO_TOTALS;
      setTotals(NO_TOTALS);
      setQueue(items);
      setIndex(0);
      setPhase(items.length === 0 ? "empty" : "recite");
    } catch (loadError) {
      console.warn("[HifzReview] Failed to load:", loadError);
      if (isCurrent()) setPhase("error");
    }
  }, [db, drillsOnly, monthlyCheck, sessionClock, welcomeBack]);

  useEffect(() => {
    load();
  }, [load]);

  // Load the page for the current item and reset the attempt at its default support level (MOD-01).
  useEffect(() => {
    setSeamText(null);
    setSeamShown(false);
    setPart("a");
    setFirstHalf(null);
    if (!current || (current.kind !== "page" && current.kind !== "half" && current.kind !== "cloze")) {
      setPageData(null);
      if (current) {
        setAttempt(emptyAttempt(4));
        itemClock.reset();
      }
      return;
    }
    let cancelled = false;
    const level =
      current.kind === "half" || current.kind === "cloze"
        ? 4
        : (welcomeLevel ??
          defaultSupportLevel(current.card.tier === "recent" ? "recent" : "long_term", current.retrievability));
    const pageNumber = current.kind === "page" ? current.card.page : current.page;
    setAttempt(emptyAttempt(level));
    setReveal(HIDDEN);
    setError(null);
    setPageData(null);
    itemClock.reset();
    loadPageWordsData()
      .catch(() => null)
      .then((words) => loadRecitationPage(db, pageNumber, words?.[pageNumber - 1] ?? null))
      .then((data) => {
        if (!cancelled) setPageData(data);
      })
      .catch((pageError) => {
        console.warn("[HifzReview] Page failed to load:", pageError);
        if (!cancelled) setError(s.hifzLoadFailed);
      });
    return () => {
      cancelled = true;
    };
  }, [current, db, itemClock, s.hifzLoadFailed, welcomeLevel]);

  const drillShown = drillShownIndex === index;

  const lineNumbers = useMemo(() => {
    if (!pageData) return null;
    if (current?.kind === "half") return halfLineNumbers(pageData, current.half);
    if (inHalves) return halfLineNumbers(pageData, part);
    // A cloze shows only the lines that hold its ayah.
    if (current?.kind === "cloze") {
      return new Set(
        pageData.lines
          .filter((line) => line.tokens.some((token) => token.surah === current.surah && token.ayah === current.ayah))
          .map((line) => line.lineNumber),
      );
    }
    return null;
  }, [current, inHalves, pageData, part]);
  const clozeWord = useMemo(
    () => (current?.kind === "cloze" ? { surah: current.surah, ayah: current.ayah, wordPos: current.word } : null),
    [current],
  );
  const lines = useMemo(() => (pageData ? visibleLines(pageData, lineNumbers) : []), [lineNumbers, pageData]);
  // SCH-06: after a page whose next page the user also holds, the check offers its seam; in halves,
  // the second half's check, where the page ends.
  const seamPage =
    current?.kind === "page" &&
    (!inHalves || part === "b") &&
    hasSeamAfter(current.card.page) &&
    heldPages.has(current.card.page + 1)
      ? current.card.page + 1
      : null;

  useEffect(() => {
    if (phase !== "check" || seamPage === null) return;
    let cancelled = false;
    ayahOnPage(db, seamPage, "first")
      .then((text) => {
        if (!cancelled) setSeamText(text);
      })
      .catch((seamError) => console.warn("[HifzReview] Seam text failed to load:", seamError));
    return () => {
      cancelled = true;
    };
  }, [db, phase, seamPage]);
  const tokens = useMemo(() => orderedTokens(lines), [lines]);

  /** End the session with the totals that include the last save, passed in rather than read from a render. */
  const finish = useCallback(
    async (final: Totals, queueFinished: boolean) => {
      const session = sessionRef.current;
      const durationMs = sessionClock.elapsedMs();
      const [overview] = await Promise.all([
        loadHabitOverview(db).catch(() => null),
        session ? endReviewSession(db, { session }).catch(console.warn) : null,
        final.pages > 0
          ? recordReviewPace(db, {
              minutes: durationMs / 60_000,
              pages: final.pages,
              current: minutesPerPage.current,
            }).catch(console.warn)
          : null,
      ]);
      if (queueFinished && monthlyCheck && final.pages > 0) await markMonthlyCheck(db).catch(console.warn);
      setHabitResult({
        event: wirdEvent.current,
        overview,
        againCount: againCount.current,
        total: final.pages + final.extra,
        durationMs,
      });
      setPhase("summary");
    },
    [db, monthlyCheck, sessionClock],
  );

  /**
   * Move past the item at `from`, or finish after the last one. Resolves once the summary is ready. A
   * page whose learning step is due within the learn-ahead window goes to the end of the queue and
   * comes back after the other items, as in the flashcard session. The queue changes only here, under
   * the action lock, so the rendered queue is the current one (see nextQueue).
   */
  const advance = useCallback(
    async (from: number, outcome: ItemOutcome) => {
      setMarkingKey(null);
      actionIndex.current = from + 1;
      const next = nextQueue(queue, from, outcome);
      if (next !== queue) setQueue([...next]);
      const queueFinished = from + 1 >= next.length;
      if (queueFinished || leaveWhenSettled.current === "summary") {
        await finish(outcome.totals, queueFinished);
        return;
      }
      setIndex(from + 1);
      setPhase("recite");
    },
    [finish, queue],
  );

  /** Record a finished save in the totals now, so the advance and finalization see it. */
  const addTotals = (delta: Partial<Totals>): Totals => {
    const value = totalsRef.current;
    const next: Totals = {
      pages: value.pages + (delta.pages ?? 0),
      clean: value.clean + (delta.clean ?? 0),
      marked: value.marked + (delta.marked ?? 0),
      extra: value.extra + (delta.extra ?? 0),
      cleanDrills: value.cleanDrills + (delta.cleanDrills ?? 0),
      repeatDrills: value.repeatDrills + (delta.repeatDrills ?? 0),
      dismissedDrills: value.dismissedDrills + (delta.dismissedDrills ?? 0),
    };
    totalsRef.current = next;
    setTotals(next);
    return next;
  };

  /**
   * Run one action on the current item under the action lock: the save, then the advance and, after
   * the last item, the finalization. A failed save releases the lock and keeps the item open.
   */
  const runItemAction = async (label: string, save: () => Promise<ItemOutcome>) => {
    const from = index;
    if (actionLock.current || actionIndex.current !== from) return;
    actionLock.current = true;
    setBusy(true);
    setError(null);
    try {
      let outcome: ItemOutcome;
      try {
        outcome = await save();
      } catch (saveError) {
        console.warn(`[HifzReview] ${label} failed:`, saveError);
        leaveWhenSettled.current = null;
        pendingBack.current = null;
        setLeavePending(false);
        setExitOpen(false);
        setError(s.hifzSaveFailed);
        return;
      }
      if (leaveWhenSettled.current !== "exit") await advance(from, outcome);
      if (leaveWhenSettled.current) {
        if (leaveWhenSettled.current === "exit") exit();
        leaveWhenSettled.current = null;
        setLeavePending(false);
        setExitOpen(false);
      }
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  };

  /**
   * Half-page review: the first half is checked, so the second half is recited next, starting at the
   * level the first half used. Nothing is saved until the page is graded after the second half.
   */
  const nextHalf = () => {
    if (!inHalves || part !== "a" || actionLock.current) return;
    setFirstHalf(attempt);
    setAttempt(emptyAttempt(attempt.level));
    setReveal(HIDDEN);
    setMarkingKey(null);
    setError(null);
    setPart("b");
    setPhase("recite");
    AccessibilityInfo.announceForAccessibility(s.hifzHalfB);
    requestAnimationFrame(() => pageScrollRef.current?.scrollTo({ y: 0, animated: false }));
  };

  /**
   * Next at an ungraded support level: nothing is saved, but it still advances only once. Reading the
   * first half of a page in halves goes on to the second half.
   */
  const skip = () => {
    if (inHalves && part === "a") nextHalf();
    else runItemAction("Skip", async () => ({ totals: totalsRef.current }));
  };

  const setLevel = (level: SupportLevel) => {
    setAttempt((value) => ({ ...value, level }));
    setReveal(HIDDEN);
  };

  const peek = () => {
    const target = nextHiddenWord(tokens, reveal.count);
    if (target < 0) return;
    hapticMedium();
    setReveal((value) => ({ ...value, count: target + 1 }));
    setAttempt((value) => ({ ...value, peeked: [...value.peeked, tokens[target]] }));
  };

  const showMe = () => {
    const target = nextHiddenWord(tokens, reveal.count);
    if (target < 0) return;
    hapticMedium();
    setReveal((value) => ({ ...value, count: endOfLineAt(lines, target) }));
    setAttempt((value) => ({ ...value, shown: [...value.shown, tokens[target]] }));
  };

  const nextLine = () => {
    const target = nextHiddenWord(tokens, reveal.count);
    if (target < 0) return;
    setReveal((value) => ({ ...value, count: endOfLineAt(lines, target) }));
  };

  const done = () => {
    setReveal((value) => ({ ...value, all: true }));
    setPhase("check");
  };

  const showWirdNotice = (wird: WirdProgressEvent): boolean => {
    wirdEvent.current = strongerWirdEvent(wirdEvent.current, wird);
    if (wird.kind === "minimum_met") setNotice(s.habitMinimumMet);
    else if (wird.kind === "made_up") {
      setNotice(
        interpolate(s.habitMadeUp, {
          n: formatNumber(wird.length, uiLanguage),
          days: formatDays(wird.length, uiLanguage),
        }),
      );
    } else if (wird.kind === "earned_back") {
      setNotice(interpolate(s.habitEarnedBack, { days: formatDays(wird.length, uiLanguage) }));
    } else return false;
    return true;
  };

  /** A half page, seam or weak-spot cloze reviewed on its own (SCH-06, SCH-08, ERR-06). */
  const gradeRemediation = async (rating: Grade, attemptOverride?: Attempt) => {
    if (!current || (current.kind !== "half" && current.kind !== "seam" && current.kind !== "cloze")) return;
    const card = current.card;
    const usedAttempt = attemptOverride ?? attempt;
    const firstToken = current.kind === "half" ? (tokens.find((token) => !token.isMarker) ?? null) : null;
    if (current.kind === "half" && !firstToken) return;
    await runItemAction("Grade", async () => {
      const result = await saveRemediationGrade(db, {
        card,
        rating,
        attempt: usedAttempt,
        firstToken,
        session: sessionRef.current,
        durationMs: itemClock.elapsedMs(),
        grader: listener ? "teacher" : "self",
      });
      if (rating === Rating.Again) againCount.current += 1;
      showWirdNotice(result.wird);
      return { totals: addTotals({ extra: 1 }) };
    });
  };

  const seamResult = (clean: boolean) => {
    if (!current || current.kind !== "seam") return;
    const answer = current.answer;
    const seam = answer ? { clean, surah: answer.surah, ayah: answer.ayah } : null;
    gradeRemediation(clean ? Rating.Good : Rating.Again, { ...emptyAttempt(4), seam });
  };

  /**
   * MUT-03: the "Which one" prompt a reviewed page brings, for the first of its groups the session does
   * not ask about yet, within the session's cap. It asks for the page's own verse. A pair that cannot be
   * read leaves the page without one; the grade is already saved.
   */
  const interleavePrompt = async (page: number): Promise<ItemOutcome["interleave"]> => {
    const pick = pickInterleavePair(interleaveCandidates.current.get(page) ?? [], asked.current, asked.current.prompts);
    if (!pick) return null;
    const pair = await similarPair(db, pick.self, pick.sibling).catch((pairError: unknown) => {
      console.warn("[HifzReview] Similar-verse prompt failed to load:", pairError);
      return null;
    });
    if (!pair) return null;
    asked.current.groups.add(pick.groupId).add(pair.groupId);
    asked.current.pairs.add(pairKey(pair.self, pair.sibling));
    asked.current.prompts += 1;
    return { item: { kind: "pair", errorIds: null, pair, target: "self" }, page };
  };

  const grade = async (rating: Grade, source: "recited" | "salah" = "recited") => {
    if (current?.kind === "half" && source === "recited") {
      await gradeRemediation(rating);
      return;
    }
    const grader = source === "salah" ? "salah" : listener ? "teacher" : "self";
    if (!current || current.kind !== "page" || !plan) return;
    // In halves, a recited page is graded once, after its second half's check.
    const recitedHalves = grader !== "salah" && inHalves ? halves : null;
    if (grader !== "salah" && inHalves && !recitedHalves) return;
    const card = current.card;
    // Slips are logged at the page's first word, which in halves is on the first half.
    const pageTokens = recitedHalves && pageData ? orderedTokens(visibleLines(pageData, null)) : tokens;
    const firstToken = pageTokens.find((token) => !token.isMarker) ?? pageTokens[0];
    if (!firstToken && grader !== "salah") return;
    const usedAttempt = grader === "salah" ? emptyAttempt(4) : gradedAttempt;
    const firstInSession = !gradedPages.current.has(card.row.id);
    await runItemAction("Grade", async () => {
      const reviewedOn = localDateOf(new Date());
      const result = await savePageGrade(db, {
        card: card.row,
        history: card.history,
        plan,
        ...(recitedHalves ? { halves: recitedHalves } : { attempt: usedAttempt }),
        rating,
        firstToken: firstToken ?? { glyph: "", surah: 1, ayah: 1, wordPos: null, isMarker: true, firstLetter: null },
        session: sessionRef.current,
        firstGradeInSession: firstInSession,
        durationMs: itemClock.elapsedMs(),
        grader,
        page: pageData,
      });
      gradedPages.current.add(card.row.id);
      if (rating === Rating.Again) againCount.current += 1;
      const markedCount = grader === "salah" ? 0 : usedAttempt.marks.size + usedAttempt.peeked.length + usedAttempt.shown.length;
      // A page counts once toward today's plan, however often a learning step brings it back.
      const coveredBefore = card.history.grades.some((grade) => grade.date === reviewedOn);
      // A drift's sibling page is drilled outside today's plan, so it does not advance the plan.
      if (!coveredBefore && !current.drift) setPlanProgress((value) => (value ? { ...value, done: value.done + 1 } : value));
      // A wird milestone is the bigger news; the half page shows up in the queue either way.
      const wirdShown = showWirdNotice(result.wird);
      if (!wirdShown && result.remediation.half) {
        setNotice(result.remediation.half === "a" ? s.hifzHalfScheduledA : s.hifzHalfScheduledB);
      }
      // The page itself follows FSRS (SCH-08): a relearning step due within the learn-ahead window
      // brings it back in this session, graded from the row this grade saved.
      const { transition } = result;
      const requeue: QueueItem | null = transition.shouldRequeueInSession
        ? {
            kind: "page",
            card: {
              row: transition.updatedCard,
              page: card.page,
              tier: result.tier,
              history: { ...card.history, grades: [...card.history.grades, { date: reviewedOn, rating: transition.reviewRecord.rating }] },
            },
            retrievability: current.retrievability,
            // Shown with "Once more", so the page coming back does not read as a grade that failed to save.
            again: true,
          }
        : null;
      if (requeue && !wirdShown && !result.remediation.half) setNotice(s.hifzPageComesBack);
      const totals = addTotals({
        pages: firstInSession ? 1 : 0,
        clean: firstInSession && rating >= Rating.Good && markedCount === 0 ? 1 : 0,
        marked: markedCount,
      });
      const interleave = firstInSession ? await interleavePrompt(card.page) : null;
      return { totals, requeue, interleave };
    });
  };

  /** MUT-03, MUT-04: a pair prompt saves nothing and counts toward no total, but still advances only once. */
  const pairDone = () => runItemAction("Pair", async () => ({ totals: totalsRef.current }));

  const drillResult = async (result: "clean" | "again" | "not_a_mistake") => {
    if (!current || current.kind !== "drill") return;
    const { id } = current.item;
    await runItemAction("Drill", async () => {
      // An error logged by mistake leaves the inbox instead of waiting for two clean days.
      if (result === "not_a_mistake") {
        await dismissInboxItem(db, { id });
        // ERR-06: the dismissal can end a weak spot, so the reader's markers reload.
        refreshWeakSpots(db).catch((refreshError) => console.warn("[HifzReview] Weak spots failed to refresh:", refreshError));
        // A drift that was not a mistake no longer needs its sibling page or pair prompt (SCH-07, MUT-04).
        return { totals: addTotals({ dismissedDrills: 1 }), dismissed: id };
      }
      await recordDrillResult(db, { id, clean: result === "clean" });
      return { totals: addTotals(result === "clean" ? { cleanDrills: 1 } : { repeatDrills: 1 }) };
    });
  };

  const toggleMark = (token: PageToken, key: string) => {
    setMarkingToken(token);
    setMarkingKey(key);
  };

  const chooseMark = (type: RecitationErrorType) => {
    if (!markingKey || !markingToken) return;
    setAttempt((value) => {
      const marks = new Map(value.marks);
      marks.set(markingKey, { token: markingToken, type });
      return { ...value, marks };
    });
    setMarkingKey(null);
  };

  const removeMark = () => {
    if (!markingKey) return;
    setAttempt((value) => {
      const marks = new Map(value.marks);
      marks.delete(markingKey);
      return { ...value, marks };
    });
    setMarkingKey(null);
  };

  const exit = () => {
    exiting.current = true;
    const session = sessionRef.current;
    if (session && phase !== "summary") endReviewSession(db, { session }).catch(console.warn);
    // A held back press goes where it was going; Close returns to the tabs.
    const back = pendingBack.current;
    pendingBack.current = null;
    if (back) navigation.dispatch(back);
    else returnToTabs(navigation.getState(), "/(tabs)/home");
  };

  useEndHifzSessionOnUnmount(db, sessionRef);

  /** Graded work would be left behind, so leaving asks first (the same check as Close). */
  const hasProgress = phase !== "summary" && totals.pages + totals.extra > 0;

  // Back presses, gestures and the iOS swipe behave like Close: with progress they ask first, and
  // during an unresolved save they wait for it. usePreventRemove, unlike a bare beforeRemove listener,
  // also tells native-stack to block the native dismissal. `busy` is the rendered copy of the lock.
  // SPEC 3.9: a widget or notification tap keeps this screen while its guard holds.
  useSessionLeaveState(
    busy || hasProgress ? "working" : phase === "summary" || phase === "empty" || phase === "error" ? "ended" : "fresh",
  );
  usePreventRemove(busy || hasProgress, ({ data }) => {
    // The screen's own exit goes on, as does a back press this render has not caught up with; React
    // Navigation marks the action as already checked for this screen.
    if (exiting.current) navigation.dispatch(data.action);
    else if (hasProgress) {
      pendingBack.current = data.action;
      setExitOpen(true);
    } else if (actionLock.current) {
      pendingBack.current = data.action;
      leaveWhenSettled.current = "exit";
      setLeavePending(true);
    } else navigation.dispatch(data.action);
  });

  /** Leave now, or once the action holding the lock settles (see leaveWhenSettled). */
  const leave = () => {
    if (actionLock.current) {
      leaveWhenSettled.current = "exit";
      setLeavePending(true);
    } else exit();
  };

  // SPEC 3.1: the end screen asks the resolver what comes next.
  const nextStep = useNextStudyStep(db, phase === "summary" || phase === "empty");

  /** Continue replaces this screen, so Back from the next step lands on Home. */
  const continueTo = (step: Exclude<StudyStep, { kind: "home" }>) => {
    exiting.current = true;
    router.replace(step.href);
  };

  const studyMore = async () => {
    await addStudyMore(db);
    exiting.current = true;
    router.replace(DAILY_SESSION_HREF);
  };

  const close = () => {
    if (hasProgress) setExitOpen(true);
    else leave();
  };

  const confirmLeave = async () => {
    if (pendingBack.current) {
      setExitOpen(false);
      leave();
      return;
    }
    if (actionLock.current) {
      leaveWhenSettled.current = "summary";
      setLeavePending(true);
      return;
    }
    if (actionIndex.current !== index) return;
    // Close ends the review at its saved totals. Retire the open item before preparing the summary.
    actionIndex.current = -1;
    setLeavePending(true);
    await finish(totalsRef.current, false);
    setLeavePending(false);
    setExitOpen(false);
  };

  // A page in halves proposes the lower of its halves' grades, capped by the lower of their levels.
  const proposal = halves ? proposedHalvesRating(halves) : proposedRating(attempt);
  // Reciting the second half, the page's cap is the lower of the two halves' levels.
  const firstHalfUngraded = inHalves && part === "b" && firstHalf !== null && !isGradable(firstHalf.level);
  const capLevel: SupportLevel =
    inHalves && part === "b" && firstHalf ? (Math.min(firstHalf.level, attempt.level) as SupportLevel) : attempt.level;
  const cap = GRADE_CAP[capLevel];
  const gradeCap = GRADE_CAP[gradedAttempt.level];
  const policyPreviews = useMemo(() => {
    if (!current || !baseSettings) return {};
    if (current.kind === "half") return getGradeSchedulePreviews(current.card, remediationPolicy(baseSettings), isRTL);
    if (current.kind !== "page" || !plan) return {};
    return getGradeSchedulePreviews(current.card.row, pagePolicy(current.card.tier, plan, baseSettings), isRTL);
  }, [baseSettings, current, isRTL, plan]);
  // While the mistake sheet is open, the tapped word stays highlighted so the user sees which one it is.
  const markedKeys = useMemo(() => {
    const keys = new Set(attempt.marks.keys());
    if (markingKey) keys.add(markingKey);
    return keys;
  }, [attempt.marks, markingKey]);
  const wordLabel = useCallback(
    (token: PageToken) =>
      token.wordPos
        ? formatAyahRef(isRTL, token.surah, token.ayah, token.wordPos)
        : formatAyahRef(isRTL, token.surah, token.ayah),
    [isRTL],
  );
  // MUT-05: the pair prompts' meanings, read for the session's pairs rather than on each render.
  const pairVerses = useMemo(
    () => queue.flatMap((item) => (item.kind === "pair" ? [item.pair.self, item.pair.sibling] : [])),
    [queue],
  );
  const meanings = useVerseMeanings(db, pairVerses, uiLanguage);

  if (phase === "loading") return <HifzLoadingSkeleton isDark={isDark} titleWidth="40%" bodyHeight={420} />;

  if (phase === "empty" || phase === "error") {
    return (
      <ReviewEmptyErrorView
        phase={phase}
        drillsOnly={drillsOnly}
        isDark={isDark}
        uiLanguage={uiLanguage}
        s={s}
        nextStep={nextStep}
        onRetry={load}
        onContinue={continueTo}
        onStudyMore={studyMore}
        onDone={leave}
      />
    );
  }

  if (phase === "summary") {
    return (
      <ReviewSummaryView
        db={db}
        drillsOnly={drillsOnly}
        monthlyCheck={monthlyCheck}
        totals={totals}
        habitResult={habitResult}
        planProgress={planProgress}
        nextStep={nextStep}
        commitLabel={commitLabel}
        dir={dir}
        isDark={isDark}
        uiLanguage={uiLanguage}
        s={s}
        onContinue={continueTo}
        onStudyMore={studyMore}
        onDone={leave}
      />
    );
  }

  // "Which one" prompts are not counted: an interleaved one joins mid-session (MUT-03), and the count
  // would jump from "1 / 4" to "2 / 5" under the person.
  const counted = (items: readonly QueueItem[]) => new Set(items.filter((item) => item.kind !== "pair").map(reviewItemKey)).size;
  const progressLabel = `${formatNumber(Math.max(1, counted(queue.slice(0, index + 1))), uiLanguage)} / ${formatNumber(Math.max(1, counted(queue)), uiLanguage)}`;
  const accent = isDark ? "#2dd4bf" : "#0d9488";
  // Teal text under 14 px uses the darker token in light mode to stay readable on tinted chips.
  const accentText = isDark ? "#2dd4bf" : "#0f766e";
  const muted = isDark ? "#d4d4d4" : "#6e5a47";
  const marking = markingToken && markingKey !== null ? markingToken : null;
  const markingSubtitle = marking
    ? marking.wordPos
      ? interpolate(s.hifzMistakeWordRef, {
          ref: formatAyahRef(isRTL, marking.surah, marking.ayah),
          n: formatNumber(marking.wordPos, uiLanguage),
        })
      : interpolate(s.hifzMistakeAyahRef, { ref: formatAyahRef(isRTL, marking.surah, marking.ayah) })
    : undefined;

  return (
    <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
      {/* The header shares the page column, so the close button sits beside the page on wide screens. */}
      <View className="items-center">
        <HifzSessionHeaderRow
          dir={dir}
          title={progressLabel}
          onClose={close}
          closePending={leavePending}
          closeLabel={s.genericClose}
          iconColor={muted}
          className="items-center justify-between px-2 pt-3 pb-2"
          maxWidth={pageWidth}
        />
      </View>

      {current?.kind === "seam" ? (
        <ReviewSeamDrillView
          item={current}
          drillShown={drillShown}
          busy={busy}
          error={error}
          dir={dir}
          accentText={accentText}
          uiLanguage={uiLanguage}
          fontSize={fontSize}
          lineHeight={lineHeight}
          s={s}
          onShow={() => setDrillShownIndex(index)}
          onResult={seamResult}
        />
      ) : current?.kind === "pair" ? (
        <DriftPairPrompt
          // A fresh prompt per item, so a choice never carries into the next pair.
          key={`${reviewItemKey(current)}:${index}`}
          pair={current.pair}
          target={current.target}
          dir={dir}
          s={s}
          accent={accent}
          accentText={accentText}
          busy={busy}
          error={error}
          meanings={meanings}
          onNext={pairDone}
        />
      ) : current?.kind === "drill" ? (
        <ReviewMistakeDrillView
          item={current}
          drillShown={drillShown}
          busy={busy}
          error={error}
          dir={dir}
          isRTL={isRTL}
          fontSize={fontSize}
          lineHeight={lineHeight}
          s={s}
          onShow={() => setDrillShownIndex(index)}
          onResult={drillResult}
        />
      ) : current?.kind === "cloze" ? (
        <ReviewClozeDrillView
          item={current}
          pageData={pageData}
          reveal={reveal}
          lineNumbers={lineNumbers}
          clozeWord={clozeWord}
          surahNames={surahNames}
          pageWidth={pageWidth}
          wordLabel={wordLabel}
          busy={busy}
          error={error}
          dir={dir}
          isRTL={isRTL}
          isDark={isDark}
          accentText={accentText}
          s={s}
          onShowAll={() => setReveal((value) => ({ ...value, all: true }))}
          onClean={() => gradeRemediation(Rating.Good, emptyAttempt(4))}
          onAgain={() => gradeRemediation(Rating.Again, emptyAttempt(4))}
        />
      ) : current?.kind === "page" || current?.kind === "half" ? (
        <>
          <ScrollView ref={pageScrollRef} contentContainerStyle={{ paddingBottom: 24, alignItems: "center" }}>
            <View style={{ width: "100%", maxWidth: pageWidth, paddingHorizontal: 8, gap: 10 }}>
              <MirroredRow dir={dir} className="items-center justify-between gap-2">
                <Text
                  dir={dir}
                  style={{ fontFamily: "Manrope_700Bold", fontSize: 16 }}
                  className="flex-1 text-charcoal dark:text-neutral-100"
                >
                  {current.kind === "half"
                    ? `${interpolate(s.hifzPageN, { n: formatNumber(current.page, uiLanguage) })}${headerJoin}${current.half === "a" ? s.hifzHalfA : s.hifzHalfB}`
                    : current.kind === "page" && inHalves
                      ? `${interpolate(s.hifzPageN, { n: formatNumber(current.card.page, uiLanguage) })}${headerJoin}${part === "a" ? s.hifzHalfA : s.hifzHalfB}`
                    : `${interpolate(s.hifzPageN, { n: formatNumber(current.card.page, uiLanguage) })}${headerJoin}${interpolate(s.hifzJuzN, { n: formatNumber(juzOfPage(current.card.page), uiLanguage) })}`}
                </Text>
                <View className="rounded-full px-3 py-1 bg-primary-accent/10 dark:bg-primary-bright/15">
                  <Text style={{ fontFamily: "Manrope_600SemiBold", fontSize: 11, color: accentText }}>
                    {current.kind === "half"
                      ? s.hifzStrengthenChip
                      : current.kind === "page" && current.again
                        ? s.hifzOnceMore
                        : current.kind === "page" && current.drift
                          ? s.hifzSimilarTitle
                          : tierLabel(current.card.tier, s)}
                  </Text>
                </View>
              </MirroredRow>
              {current.kind === "page" && current.drift ? (
                <Text dir={dir} variant="body-sm">
                  {interpolate(s.hifzDriftPage, {
                    sibling: formatAyahRef(isRTL, current.drift[0].pair.sibling.surah, current.drift[0].pair.sibling.ayah),
                    ref: formatAyahRef(isRTL, current.drift[0].pair.self.surah, current.drift[0].pair.self.ayah),
                  })}
                </Text>
              ) : null}

              {phase === "recite" ? (
                <ReviewReciteLevelControls
                  level={attempt.level}
                  listener={listener}
                  firstHalfUngraded={firstHalfUngraded}
                  cap={cap}
                  inHalves={inHalves}
                  dir={dir}
                  s={s}
                  onSelectLevel={setLevel}
                  onToggleListener={setListener}
                />
              ) : (
                <View style={{ gap: 2 }}>
                  <Text dir={dir} variant="title-sm">
                    {s.hifzCheckTitle}
                  </Text>
                  <Text dir={dir} variant="caption">
                    {inHalves && part === "a" ? s.hifzMarkMistakesHalf : s.hifzMarkMistakes}
                  </Text>
                </View>
              )}
            </View>

            <Card elevation="low" className="mt-3 py-4 rounded-3xl" style={{ width: pageWidth - 16 }}>
              {pageData ? (
                <RecitationPage
                  page={pageData}
                  level={attempt.level}
                  reveal={reveal}
                  lineNumbers={lineNumbers}
                  surahNames={surahNames}
                  marked={markedKeys}
                  onWordPress={toggleMark}
                  onTouchLine={(lineNumber) =>
                    setReveal((value) =>
                      value.touchedLines.has(lineNumber)
                        ? value
                        : { ...value, touchedLines: new Set([...value.touchedLines, lineNumber]) },
                    )
                  }
                  isDark={isDark}
                  width={pageWidth - 16}
                  wordLabel={wordLabel}
                />
              ) : (
                <Skeleton isDark={isDark} width="100%" height={420} borderRadius={16} />
              )}
            </Card>
            {phase === "check" && seamPage !== null ? (
              <ReviewSeamCheckCard
                seamPage={seamPage}
                seamShown={seamShown}
                seamText={seamText}
                selectedClean={attempt.seam?.clean ?? null}
                pageWidth={pageWidth}
                dir={dir}
                uiLanguage={uiLanguage}
                fontSize={fontSize}
                lineHeight={lineHeight}
                s={s}
                onLayout={() => {
                  if (seamScrolledFor.current === index) return;
                  seamScrolledFor.current = index;
                  requestAnimationFrame(() => pageScrollRef.current?.scrollToEnd({ animated: true }));
                }}
                onShowSeam={() => setSeamShown(true)}
                onSelectClean={(clean) =>
                  setAttempt((value) => ({
                    ...value,
                    seam: value.seam?.clean === clean || !seamText ? null : { clean, surah: seamText.surah, ayah: seamText.ayah },
                  }))
                }
              />
            ) : null}
          </ScrollView>

          <ReviewPageActionBar
            phase={phase === "check" ? "check" : "recite"}
            itemKind={current.kind}
            level={attempt.level}
            slips={attempt.slips}
            marksCount={gradedAttempt.marks.size}
            inHalves={inHalves}
            part={part}
            hasHalves={halves !== null}
            gradeCap={gradeCap}
            proposal={proposal}
            policyPreviews={policyPreviews}
            hasPageData={pageData !== null}
            busy={busy}
            error={error}
            pageWidth={pageWidth}
            dir={dir}
            isDark={isDark}
            uiLanguage={uiLanguage}
            accent={accent}
            accentText={accentText}
            muted={muted}
            s={s}
            onPeek={peek}
            onShowMe={showMe}
            onAddSlip={() => setAttempt((value) => ({ ...value, slips: value.slips + 1 }))}
            onNextLine={nextLine}
            onDone={done}
            onSkip={skip}
            onSalah={() => grade(Rating.Good, "salah")}
            onNextHalf={nextHalf}
            onGrade={(rating) => grade(rating)}
          />
        </>
      ) : null}

      <MistakeTypeSheet
        open={markingKey !== null}
        current={markingKey ? (attempt.marks.get(markingKey)?.type ?? null) : null}
        subtitle={markingSubtitle}
        dir={dir}
        s={s}
        onChoose={chooseMark}
        onRemove={removeMark}
        onClose={() => setMarkingKey(null)}
      />
      <ConfirmDialog
        visible={exitOpen}
        title={s.habitExitTitle}
        tone="neutral"
        // In halves, leaving before the second half's grade leaves the page ungraded.
        message={inHalves && current?.kind === "page" ? s.habitExitBodyHalf : s.habitExitBody}
        cancelLabel={s.habitExitStay}
        confirmLabel={s.habitExitLeave}
        confirmLoading={leavePending}
        isDark={isDark}
        isRTL={isRTL}
        onCancel={() => {
          setExitOpen(false);
          pendingBack.current = null;
        }}
        onConfirm={confirmLeave}
      />
      {notice ? <Toast message={notice} onDismiss={() => setNotice(null)} duration={3500} announce /> : null}
    </SafeAreaView>
  );
}

export default function HifzReviewScreenRoute() {
  return (
    <HifzDatabaseGate>
      <HifzReviewScreen />
    </HifzDatabaseGate>
  );
}
