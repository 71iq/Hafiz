import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  Animated as RNAnimated,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove, type NavigationAction } from "@react-navigation/native";
import { ChevronLeft, ChevronRight, NotebookPen } from "lucide-react-native";
import { useDatabase, useDatabaseStatus } from "@/lib/database/provider";
import { useSettings, withThemeOpacity } from "@/lib/settings/context";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { DatabaseErrorState } from "@/components/ui/DatabaseErrorState";
import { LoadingScreen } from "@/components/LoadingScreen";
import { Rating, State } from "@/lib/fsrs/scheduler";
import type { Grade } from "@/lib/fsrs/scheduler";
import { calculateReviewTransition } from "@/lib/fsrs/review-transition";
import { persistReviewTransition, readCurrentCard } from "@/lib/fsrs/persist-review";
import {
  MEANINGS_DECK_ID,
  loadReviewQueue,
  deleteStudyCard,
  getNextEligibleReviewDate,
  resetStudyCardProgress,
  setStudyCardBuried,
  setStudyCardDueDate,
  setStudyCardMarked,
  setStudyCardSuspended,
} from "@/lib/fsrs/queries";
import { StudyCardDeletedError } from "@/lib/fsrs/card-errors";
import type { StudyCardRow } from "@/lib/fsrs/types";
import { addStudyMore, DAILY_SESSION_DECK_ID, loadDailyReviewQueue, readDailySessionDeckIds } from "@/lib/study/daily-queue";
import { DAILY_SESSION_HREF, opensDailySession, type StudyStep } from "@/lib/study/resolve";
import { useNextStudyStep } from "@/components/habit/SessionNextStep";
import { useSessionLeaveState } from "@/lib/navigation/entry-route";
import { readMeaningsSettings } from "@/lib/meanings/settings";
import {
  acceptLevelOffer,
  declineLevelOffer,
  loadMeaningsReviewQueue,
  recordFirstReview,
  type LevelOffer,
} from "@/lib/meanings/session";
import type { MeaningLanguage } from "@/lib/meanings/lemma-index";
import { hapticMedium, hapticSuccess } from "@/lib/haptics";
import { returnToTabs } from "@/lib/navigation/return-to-tabs";
import { formatLocalDateInput, parseDueDateInput } from "@/lib/date";
import { formatShortCardDate } from "@/lib/fsrs/card-dates";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { useOpenMushaf } from "@/lib/navigation/open-mushaf";
import { subscribeSyncCompleted } from "@/lib/sync/events";
import { useAuthStore } from "@/lib/auth/store";
import { DueDateSheet } from "@/components/flashcards/DueDateSheet";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { recordAchievementEvent } from "@/lib/achievements/queries";
import { deleteUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { endReviewSession, startReviewSession, type ReviewSessionRef } from "@/lib/fsrs/review-sessions";
import { loadHabitOverview } from "@/lib/habit/queries";
import { readHabitSettings } from "@/lib/habit/settings";
import { useActiveClock } from "@/lib/habit/use-active-clock";
import {
  useCommitmentLabel,
  strongerWirdEvent,
  type SessionHabitInput,
} from "@/components/habit/session-habit-helpers";
import { Toast } from "@/components/ui/Toast";
import { getGradeSchedulePreviews, GradingButtons } from "@/components/flashcards/GradingButtons";
import { LazyPrivateNoteSheet } from "@/components/notes/LazyPrivateNoteSheet";
import { formatDays, formatNumber } from "@/lib/i18n/count";
import { formatAyahRef } from "@/lib/arabic";
import {
  cardAnswerSettingKey,
  getCardAnswerOverride,
  getDefaultAnswerText,
  loadSessionCards,
  resolveActiveReviewModes,
  sessionCardName,
  tafseerSourceLabel,
  type CardData,
  type ReviewMode,
  type SessionPhase,
} from "@/lib/study/session-cards";
import {
  CardFrontView,
  ModeTagsRow,
  QuranCardText,
  TestModeAnswer,
  TestModePrompt,
} from "@/components/flashcards/SessionCardViews";
import {
  AnswerEditSheet,
  CardActionsSheet,
  emptySummary,
  SessionErrorView,
  SessionHeader,
  SessionLoadingView,
  SessionSummaryView,
  type SessionSummary,
} from "@/components/flashcards/SessionOverlays";
import { useSessionInputShortcuts } from "@/components/flashcards/useSessionInputShortcuts";

/** What follows a saved grade or card action. The change is committed by then, so neither part can report it unsaved. */
type SavedChange = {
  /** Bookkeeping for the saved change. It runs even when a held leave goes ahead. */
  record?: () => void;
  /** Show what follows: the next card, the updated card or the summary. A held leave skips it. */
  advance: () => Promise<void> | void;
};

// ─── Main Component ──────────────────────────────────────────

/** Session cards are loaded as live rows, so an action must not recreate or revive a deleted one. */
const LIVE_CARD = { requireLive: true } as const;

export default function FlashcardSessionScreenWrapper() {
  const { isReady, progress, error } = useDatabaseStatus();
  const s = useStrings();

  if (error) {
    return <DatabaseErrorState title={s.databaseError} message={error} />;
  }

  if (!isReady) {
    return <LoadingScreen progress={progress} />;
  }

  return <FlashcardSessionScreen />;
}

function FlashcardSessionScreen() {
  const db = useDatabase();
  const { isDark, isRTL, fontSize, lineHeight, tafseerSource, themeSurface, uiLanguage, isLoaded: settingsLoaded } = useSettings();
  const s = useStrings();
  const NextIcon = isRTL ? ChevronLeft : ChevronRight;
  const navigation = useNavigation();
  const openMushaf = useOpenMushaf();
  const reduceMotion = useReducedMotionPreference();
  const authUserId = useAuthStore((state) => state.user?.id ?? null);
  // SPEC 3.2: `scope=daily`, or no deck at all, is today's daily study; `deckId` is one deck from All decks.
  const { deckId, scope } = useLocalSearchParams<{ deckId?: string; scope?: string }>();
  const { width } = useWindowDimensions();
  const maxWidth = Math.min(width, 600);

  const [phase, setPhase] = useState<SessionPhase>("loading");
  const [cards, setCards] = useState<CardData[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [sessionCardTotal, setSessionCardTotal] = useState(0);
  const [currentSideIndex, setCurrentSideIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  // W03 note entry point: the card back offers Add note for the ayah under review.
  const [noteOpen, setNoteOpen] = useState(false);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  // Read again once the session ends, so a finished review is reflected (STR-20, REMIND-07).
  const commitLabel = useCommitmentLabel(db, s, uiLanguage, summary?.habit ?? null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  /** The queue could not load: an error with Try again, never an empty completion. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // The queue and what each card shows (its related ayat follow the known surahs) belong to the account
  // they were loaded for. Another account (authUserId in the load effect deps), or this one's data
  // restored or replaced on the device, loads the session again; cleanup drops a load still running.
  useEffect(
    () =>
      subscribeSyncCompleted((summary) => {
        if (summary.accountRestored || summary.localDataReplaced) setLoadAttempt((attempt) => attempt + 1);
      }),
    [],
  );
  /** The grade whose save failed, repeated as is by Try again. */
  const [failedGrade, setFailedGrade] = useState<Grade | null>(null);
  /** A short confirmation such as "Card moved to 19 Nov". */
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  /** The rendered copy of mutationLockRef: grades, card actions and the card menu are disabled while it is held. */
  const [mutationBusy, setMutationBusy] = useState(false);
  /** A card action (not a grade) is saving: only then does the card menu dim, so it does not blink on every grade. */
  const [cardActionBusy, setCardActionBusy] = useState(false);
  // Session and card times count only while the session is on screen with the app active.
  const sessionClock = useActiveClock();
  // The review session row is written on the first grade, so an empty session leaves nothing behind.
  const sessionRef = useRef<ReviewSessionRef | null>(null);
  const cardClock = useActiveClock();
  const wirdEventRef = useRef<SessionHabitInput["event"]>(null);
  const againCountRef = useRef(0);
  const [wirdNotice, setWirdNotice] = useState<string | null>(null);
  /** SPEC 3.4: Retention opened alone under a plan that reviews by page does not count toward the streak. */
  const [retentionNotCounted, setRetentionNotCounted] = useState(false);
  /** SPEC 3.6: word cards answer in the meaning language while the deck keeps its default answer sides. */
  const [meaningLanguage, setMeaningLanguage] = useState<MeaningLanguage | null>(null);
  /** "I know this" was pressed for the card being graded, so its Easy grade counts as known. */
  const knownPressRef = useRef(false);
  /** A level offer earned by first reviews of new word cards, shown as a dialog. */
  const [levelOffer, setLevelOffer] = useState<LevelOffer | null>(null);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const reviewedCountsRef = useRef({ total: 0, newCount: 0, reviewCount: 0, relearningCount: 0 });
  // A learning card can come back several times in one session; the summary counts each card once, by
  // the state it had when first graded, so "cards reviewed" is not the number of grades.
  const reviewedCardIdsRef = useRef(new Set<string>());
  /** The rendered copy of a non-empty reviewedCardIdsRef, so the remove guard below updates with it. */
  const [hasReviewed, setHasReviewed] = useState(false);
  /**
   * One lock for every change to the current card, a grade or a card action, taken synchronously on the
   * press. Two changes that each advance from the same card would otherwise skip a card or step past the list.
   */
  const mutationLockRef = useRef(false);
  /**
   * Close, a back press or a gesture came while a grade or card action was unresolved. The screen leaves
   * once it is saved, or stays on the card to show a failed save, which would otherwise reach a departed screen.
   */
  const leaveWhenSettledRef = useRef(false);
  /** Set once the screen leaves on purpose, so the remove guard below lets that navigation through. */
  const exitingRef = useRef(false);
  /** A back press or gesture held for the leave confirmation or a grade; leaving carries it out. */
  const pendingBackRef = useRef<NavigationAction | null>(null);
  /** The rendered copy of leaveWhenSettledRef, so Close shows that its press is waiting for the change. */
  const [leavePending, setLeavePending] = useState(false);
  const flipAnim = useRef(new RNAnimated.Value(0)).current;
  const normalizedDeckId = Array.isArray(deckId) ? deckId[0] : deckId;
  const normalizedScope = Array.isArray(scope) ? scope[0] : scope;
  const dailyScope = normalizedScope === "daily" || !normalizedDeckId;
  const [cardMenuOpen, setCardMenuOpen] = useState(false);
  const [confirmCardAction, setConfirmCardAction] = useState<"delete" | "reset" | null>(null);
  const [dueDateOpen, setDueDateOpen] = useState(false);
  const [dueDateText, setDueDateText] = useState("");
  const [dueDateError, setDueDateError] = useState<string | null>(null);
  const [answerEditOpen, setAnswerEditOpen] = useState(false);
  const [answerEditMode, setAnswerEditMode] = useState<ReviewMode | null>(null);
  const [answerEditText, setAnswerEditText] = useState("");

  const resetSessionProgress = useCallback(() => {
    mutationLockRef.current = false;
    setMutationBusy(false);
    setSessionError(null);
    setLoadError(null);
    setFailedGrade(null);
    wirdEventRef.current = null;
    againCountRef.current = 0;
    setWirdNotice(null);
    setExitConfirmOpen(false);
    reviewedCountsRef.current = { total: 0, newCount: 0, reviewCount: 0, relearningCount: 0 };
    reviewedCardIdsRef.current = new Set();
    setHasReviewed(false);
    setCards([]);
    setSessionCardTotal(0);
    setCurrentIndex(0);
    setCurrentSideIndex(0);
    setRevealed(false);
    setCardMenuOpen(false);
    setConfirmCardAction(null);
    setDueDateOpen(false);
    setDueDateError(null);
    setAnswerEditOpen(false);
    setAnswerEditMode(null);
    setAnswerEditText("");
  }, []);

  // Load due cards and pre-fetch all card data
  useEffect(() => {
    if (!settingsLoaded) return;

    let cancelled = false;

    async function load() {
      // A reload in place (Continue, Study more, or new params on this screen) is a new session that
      // the remove guard covers again.
      exitingRef.current = false;
      resetSessionProgress();
      setSummary(null);
      setPhase("loading");
      try {
        sessionRef.current = startReviewSession("cards", { deckId: dailyScope ? DAILY_SESSION_DECK_ID : normalizedDeckId ?? null });
        const queue = dailyScope
          ? await loadDailyReviewQueue(db)
          : normalizedDeckId === MEANINGS_DECK_ID
            ? await loadMeaningsReviewQueue(db)
            : await loadReviewQueue(db, normalizedDeckId);
        // A settings read that fails leaves word cards on their deck's answer sides.
        const language = await readMeaningsSettings(db).then(
          (settings) => settings.language,
          () => null,
        );
        if (cancelled) return;
        setMeaningLanguage(language);
        if (cancelled) return;
        if (queue.length === 0) {
          // Nothing to review: say when the next card is due instead of a summary of zeros.
          const sessionDecks = dailyScope ? await readDailySessionDeckIds(db).catch(() => undefined) : [normalizedDeckId!];
          const nextReviewDate = await getNextEligibleReviewDate(db, sessionDecks).catch(() => null);
          if (cancelled) return;
          resetSessionProgress();
          setSummary({ ...emptySummary(), emptyQueue: true, nextReviewDate });
          setPhase("summary");
          return;
        }

        const loaded = await loadSessionCards(db, queue, tafseerSource, s, () => cancelled);
        if (!loaded || cancelled) return;
        if (loaded.length === 0) {
          resetSessionProgress();
          setSummary(emptySummary());
          setPhase("summary");
          return;
        }

        // The note is a courtesy: a settings read that fails leaves it out rather than failing the session.
        const notCounted =
          !dailyScope &&
          normalizedDeckId === SMART_DECK_IDS.retention &&
          (await readHabitSettings(db).then(
            (settings) => !settings.retentionCounts,
            () => false,
          ));
        if (cancelled) return;
        setRetentionNotCounted(notCounted);
        sessionClock.reset();
        setCurrentIndex(0);
        setSessionCardTotal(loaded.length);
        setCurrentSideIndex(0);
        setRevealed(false);
        setCards(loaded);
        setPhase("front");
      } catch (e) {
        if (cancelled) return;
        console.warn("[FlashcardSession] Failed to load session:", e);
        resetSessionProgress();
        // A failed load is an error with Try again, never a completed session.
        setLoadError(s.sessionLoadFailed);
        setPhase("error");
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [
    db,
    normalizedDeckId,
    dailyScope,
    tafseerSource,
    settingsLoaded,
    resetSessionProgress,
    sessionClock,
    s,
    authUserId,
    loadAttempt,
  ]);

  const currentCard = cards[currentIndex] ?? null;
  // Time on a card runs from when its front is shown to its grade (study_log.duration_ms), counting
  // only while it is on screen. A card removed unrevealed (buried, suspended) leaves the index where
  // it was, so the next card's id starts its own time too.
  const currentCardId = currentCard?.card.id ?? null;
  useEffect(() => {
    if (phase === "front") cardClock.reset();
  }, [cardClock, phase, currentIndex, currentCardId]);
  const gradePreviews = useMemo(
    () => currentCard ? getGradeSchedulePreviews(currentCard.card, currentCard.settings, isRTL) : {},
    [currentCard, isRTL]
  );
  const activeModes = useMemo<ReviewMode[]>(
    () => resolveActiveReviewModes(currentCard, meaningLanguage),
    [currentCard, meaningLanguage],
  );

  const currentMode = activeModes[currentSideIndex] ?? null;
  const isLastSide = currentSideIndex >= activeModes.length - 1;

  const animateFlip = useCallback(() => {
    // With reduced motion the answer shows at once, without the spring.
    if (reduceMotion) {
      flipAnim.setValue(1);
      return;
    }
    flipAnim.setValue(0);
    RNAnimated.spring(flipAnim, {
      toValue: 1,
      damping: 15,
      stiffness: 200,
      useNativeDriver: true,
    }).start();
  }, [flipAnim, reduceMotion]);

  const revealFirstSide = () => {
    if (activeModes.length === 0) {
      setPhase("grading");
      return;
    }
    setCurrentSideIndex(0);
    setRevealed(true);
    setPhase("side");
    animateFlip();
  };

  const handleNext = () => {
    setCurrentSideIndex((i) => i + 1);
    setRevealed(true);
    animateFlip();
  };

  /**
   * The summary follows saved grades, so it must not fail: a part that cannot be loaded is left out.
   * A failure here once reported the last, already saved, grade as unsaved and offered it again.
   */
  const buildSummary = useCallback(async (): Promise<SessionSummary> => {
    const session = sessionRef.current;
    const [nextReviewDate, overview] = await Promise.all([
      (dailyScope ? readDailySessionDeckIds(db) : Promise.resolve([normalizedDeckId!]))
        .then((decks) => getNextEligibleReviewDate(db, decks))
        .catch((error) => {
          console.warn("[FlashcardSession] Next review date failed:", error);
          return null;
        }),
      loadHabitOverview(db).catch((error) => {
        console.warn("[FlashcardSession] Habit overview failed:", error);
        return null;
      }),
      session ? endReviewSession(db, { session }).catch((error) => console.warn("[FlashcardSession] Session end failed:", error)) : null,
    ]);
    const counts = reviewedCountsRef.current;
    const durationMs = sessionClock.elapsedMs();
    return {
      total: counts.total,
      newCount: counts.newCount,
      reviewCount: counts.reviewCount,
      relearningCount: counts.relearningCount,
      durationMs,
      nextReviewDate,
      habit: { event: wirdEventRef.current, overview, againCount: againCountRef.current, total: counts.total, durationMs },
    };
  }, [db, sessionClock, dailyScope, normalizedDeckId]);

  const finishSessionWithSummary = useCallback(async () => {
    setSummary(await buildSummary());
    setPhase("summary");
  }, [buildSummary]);

  const advanceAfterRemovingCurrentCard = useCallback(async () => {
    setSessionError(null);
    // Graded cards stay in the list before currentIndex, so removing the last card ends the session
    // instead of stepping back onto a card that was already reviewed. The card stays in the list
    // until the summary replaces it, so the index never points past the list meanwhile.
    if (currentIndex >= cards.length - 1) {
      await finishSessionWithSummary();
      return;
    }
    setCurrentSideIndex(0);
    setRevealed(false);
    setCards((prev) => prev.filter((_, index) => index !== currentIndex));
    setPhase("front");
  }, [cards.length, currentIndex, finishSessionWithSummary]);

  const updateCurrentCardRow = useCallback((updatedRow: StudyCardRow) => {
    setCards((prev) => prev.map((item, index) => (
      index === currentIndex ? { ...item, card: updatedRow } : item
    )));
  }, [currentIndex]);

  const recordReviewedCard = useCallback((cardId: string, state: number) => {
    if (reviewedCardIdsRef.current.has(cardId)) return;
    reviewedCardIdsRef.current.add(cardId);
    setHasReviewed(true);
    const next = { ...reviewedCountsRef.current, total: reviewedCountsRef.current.total + 1 };
    if (state === State.New) next.newCount += 1;
    else if (state === State.Relearning) next.relearningCount += 1;
    else next.reviewCount += 1;
    reviewedCountsRef.current = next;
  }, []);

  /** The current card was deleted elsewhere after the session loaded it: move past it and say so. */
  const skipDeletedCurrentCard = useCallback(async () => {
    setConfirmCardAction(null);
    setDueDateOpen(false);
    await advanceAfterRemovingCurrentCard();
    // Set after advancing, which clears the error; the summary also shows it when this was the last card.
    setSessionError(s.cardDeletedSkipped);
  }, [advanceAfterRemovingCurrentCard, s.cardDeletedSkipped]);

  /**
   * Run one change to the current card, a grade or a card action, under mutationLockRef. Only a failed
   * `save` is reported, and it keeps the card open for a retry. Once `save` resolves the change is
   * committed and the card consumed, so what follows (bookkeeping, the next card or the summary) can
   * neither present it as unsaved nor offer it again. Close or a back press during the change waits
   * for it: the screen leaves once it is saved, or stays to show its failure.
   */
  const runCardMutation = async (
    failureLog: string,
    failureMessage: string,
    save: () => Promise<SavedChange>,
    onFailure?: () => void,
  ) => {
    if (mutationLockRef.current || !currentCard) return;
    mutationLockRef.current = true;
    setMutationBusy(true);
    setSessionError(null);
    setFailedGrade(null);
    try {
      let change: SavedChange;
      try {
        change = await save();
      } catch (e) {
        console.warn(failureLog, e);
        // The held leave is dropped: the card stays open with its error, and a retry does not leave.
        leaveWhenSettledRef.current = false;
        pendingBackRef.current = null;
        setLeavePending(false);
        if (e instanceof StudyCardDeletedError) await skipDeletedCurrentCard();
        else {
          setSessionError(failureMessage);
          onFailure?.();
        }
        return;
      }
      try {
        change.record?.();
      } catch (e) {
        console.warn("[FlashcardSession] Failed to record a saved change:", e);
      }
      // A leave held for this change goes ahead now that it is saved, without showing the next card.
      if (!leaveWhenSettledRef.current) await change.advance();
      // Also covers a leave that came while the summary was being prepared.
      if (leaveWhenSettledRef.current) {
        leaveWhenSettledRef.current = false;
        leaveSession();
      }
    } finally {
      mutationLockRef.current = false;
      setMutationBusy(false);
    }
  };

  const runCardAction = async (save: () => Promise<SavedChange>) => {
    // A refused second press must not clear the dim of the action still saving.
    if (mutationLockRef.current) return;
    setCardActionBusy(true);
    try {
      await runCardMutation("[FlashcardSession] Card action failed:", s.cardActionFailed, save);
    } finally {
      setCardActionBusy(false);
    }
  };

  // Direct actions keep the sheet open until they are saved, so a failure shows above its rows.
  const runRemovingCardAction = (mutate: (card: StudyCardRow) => Promise<unknown>) => {
    if (!currentCard) return;
    const { card } = currentCard;
    void runCardAction(async () => {
      hapticMedium();
      await mutate(card);
      return {
        advance: async () => {
          setCardMenuOpen(false);
          await advanceAfterRemovingCurrentCard();
        },
      };
    });
  };
  const handleSuspendCard = () => runRemovingCardAction((card) => setStudyCardSuspended(db, card.deck_id, card.id, true, LIVE_CARD));
  // Buried until the scheduler's next-day cutoff, as setStudyCardBuried defines it.
  const handleBuryCard = () => runRemovingCardAction((card) => setStudyCardBuried(db, card.deck_id, card.id, true, LIVE_CARD));

  const handleToggleMarkCard = () => {
    if (!currentCard) return;
    const { card } = currentCard;
    void runCardAction(async () => {
      hapticMedium();
      const updated = await setStudyCardMarked(db, card.deck_id, card.id, !card.marked_at, LIVE_CARD);
      return {
        advance: () => {
          setCardMenuOpen(false);
          updateCurrentCardRow(updated);
        },
      };
    });
  };

  /** Opens the Mushaf at this card's ayah. Every grade is already saved, so the session ends here. */
  const handleOpenInReader = () => {
    if (!currentCard || mutationLockRef.current) return;
    const target = { surah: currentCard.surah, ayah: currentCard.ayah, ...(currentCard.wordPos ? { wordPos: currentCard.wordPos } : {}) };
    setCardMenuOpen(false);
    exitingRef.current = true;
    const session = sessionRef.current;
    if (session && phase !== "summary") endReviewSession(db, { session }).catch(console.warn);
    openMushaf(target);
  };

  const handleConfirmCardAction = () => {
    if (!currentCard || !confirmCardAction) return;
    const { card } = currentCard;
    const action = confirmCardAction;
    void runCardAction(async () => {
      hapticMedium();
      if (action === "delete") {
        await deleteStudyCard(db, card.deck_id, card.id);
        return {
          advance: async () => {
            setConfirmCardAction(null);
            await advanceAfterRemovingCurrentCard();
          },
        };
      }
      const updated = await resetStudyCardProgress(db, card.deck_id, card.id, LIVE_CARD);
      return {
        advance: () => {
          updateCurrentCardRow(updated);
          setCurrentSideIndex(0);
          setRevealed(false);
          setPhase("front");
          setConfirmCardAction(null);
        },
      };
    });
  };

  const openDueDateSheet = useCallback(() => {
    if (!currentCard) return;
    setCardMenuOpen(false);
    setDueDateText(formatLocalDateInput(new Date(currentCard.card.due)));
    setDueDateError(null);
    setSessionError(null);
    setDueDateOpen(true);
  }, [currentCard]);

  const handleSaveDueDate = () => {
    if (!currentCard) return;
    const { card } = currentCard;
    const parsed = parseDueDateInput(dueDateText);
    if (!parsed.ok) {
      setDueDateError(parsed.reason === "past" ? s.cardDueDatePast : s.cardDueDateInvalid);
      return;
    }
    setDueDateError(null);
    void runCardAction(async () => {
      hapticMedium();
      await setStudyCardDueDate(db, card.deck_id, card.id, parsed.date, LIVE_CARD);
      return {
        record: () => setActionNotice(interpolate(s.sessionCardMoved, { date: formatShortCardDate(parsed.date, uiLanguage) })),
        advance: async () => {
          setDueDateOpen(false);
          setDueDateError(null);
          await advanceAfterRemovingCurrentCard();
        },
      };
    });
  };

  const openAnswerEditSheet = useCallback(() => {
    if (!currentCard) return;
    const mode = currentMode ?? activeModes[currentSideIndex] ?? activeModes[0] ?? null;
    if (!mode) return;
    setSessionError(null);
    setCardMenuOpen(false);
    setAnswerEditMode(mode);
    setAnswerEditText(getCardAnswerOverride(currentCard, mode) ?? getDefaultAnswerText(currentCard, mode, s, isRTL));
    setAnswerEditOpen(true);
  }, [activeModes, currentCard, currentMode, currentSideIndex, s, isRTL]);

  const handleSaveAnswerEdit = () => {
    if (!currentCard || !answerEditMode) return;
    const mode = answerEditMode;
    const value = answerEditText.trim();
    const key = cardAnswerSettingKey(currentCard.card.id, mode);
    void runCardAction(async () => {
      if (value.length > 0) {
        await writeUserSetting(db, key, value);
      } else {
        await deleteUserSetting(db, key);
      }
      return {
        advance: () => {
          setCards((prev) => prev.map((item, index) => {
            if (index !== currentIndex) return item;
            const customAnswers = { ...(item.customAnswers ?? {}) };
            if (value.length > 0) customAnswers[mode] = value;
            else delete customAnswers[mode];
            return { ...item, customAnswers };
          }));
          setAnswerEditOpen(false);
          setAnswerEditMode(null);
          setAnswerEditText("");
        },
      };
    });
  };

  const leaveSession = () => {
    exitingRef.current = true;
    const session = sessionRef.current;
    if (session && phase !== "summary") endReviewSession(db, { session }).catch(console.warn);
    // A held back press goes where it was going; Close returns to the tabs.
    const back = pendingBackRef.current;
    pendingBackRef.current = null;
    resetSessionProgress();
    setSummary(null);
    setPhase("loading");
    if (back) navigation.dispatch(back);
    else returnToTabs(navigation.getState(), "/(tabs)/home");
  };

  /** Leave now, or once the grade or card action being saved settles (see leaveWhenSettledRef). */
  const leave = () => {
    if (mutationLockRef.current) {
      leaveWhenSettledRef.current = true;
      setLeavePending(true);
    } else leaveSession();
  };

  /** A saved grade would be left behind mid-session. Read from the ref, which a saved grade updates at once. */
  const hasReviewedProgress = () => phase !== "summary" && reviewedCardIdsRef.current.size > 0;

  const handleGrade = (rating: Grade) => {
    const item = currentCard;
    if (!item) return;
    // "I know this" grades Easy; any other grade path is not a known word.
    const knownPressed = knownPressRef.current;
    knownPressRef.current = false;
    void runCardMutation("[FlashcardSession] Failed to grade card:", s.flashcardsReviewSaveFailed, async () => {
      hapticMedium();
      const firstGrade = !reviewedCardIdsRef.current.has(item.card.id);
      const reviewedAt = new Date();
      const saved = await persistReviewTransition({
        db,
        cardId: item.card.id,
        // The queued row can be older than the card: sync may have applied another device's review
        // since the queue loaded. Calculate from the card as it is inside the grade's transaction.
        transition: async (tx) =>
          calculateReviewTransition({
            card: (await readCurrentCard(tx, item.card.id)) ?? item.card,
            rating,
            reviewedAt,
            reviewPolicy: item.settings,
          }),
        context: {
          session: sessionRef.current,
          firstGradeInSession: !reviewedCardIdsRef.current.has(item.card.id),
          durationMs: cardClock.elapsedMs(reviewedAt.getTime()),
          supportLevel: null,
          proposedRating: null,
          grader: "self",
          errors: [],
        },
      });
      // The grade is saved. The same-day requeue carries the row that was saved, not one calculated
      // from the queued copy.
      const { transition } = saved;
      const requeuedCard = transition.shouldRequeueInSession ? { ...item, card: transition.updatedCard } : null;
      return {
        record: () => {
          recordReviewedCard(item.card.id, item.card.state);
          if (rating === Rating.Again) againCountRef.current += 1;
          wirdEventRef.current = strongerWirdEvent(wirdEventRef.current, saved.wird);
          if (saved.wird.kind === "minimum_met") setWirdNotice(s.habitMinimumMet);
          else if (saved.wird.kind === "made_up") {
            setWirdNotice(interpolate(s.habitMadeUp, { n: formatNumber(saved.wird.length, uiLanguage), days: formatDays(saved.wird.length, uiLanguage) }));
          } else if (saved.wird.kind === "earned_back") {
            setWirdNotice(interpolate(s.habitEarnedBack, { days: formatDays(saved.wird.length, uiLanguage) }));
          }
          // SPEC 3.6: a new word card's first review moves the runs that offer a level change.
          if (item.isWordCard && item.card.state === State.New && firstGrade) {
            const outcome = knownPressed && rating === Rating.Easy ? "known" : rating === Rating.Again ? "failed" : "other";
            recordFirstReview(db, outcome)
              .then((offer) => {
                if (offer) setLevelOffer(offer);
              })
              .catch((error: unknown) => console.warn("[FlashcardSession] Could not record a first word review:", error));
          }
          if (item.card.id.startsWith("mutashabihat:") || item.card.id.startsWith("similar-tail:")) {
            recordAchievementEvent(db, {
              type: "mutashabih_pair_reviewed",
              pairId: item.card.id,
              reviewedAt: transition.reviewRecord.reviewedAt,
            }).catch(console.warn);
          }
        },
        advance: async () => {
          if (requeuedCard) setCards((prev) => [...prev, requeuedCard]);
          if (currentIndex < cards.length - 1 || requeuedCard) {
            setCurrentIndex((i) => i + 1);
            setCurrentSideIndex(0);
            setRevealed(false);
            setPhase("front");
          } else {
            await finishSessionWithSummary();
            hapticSuccess();
          }
        },
      };
    }, () => setFailedGrade(rating));
  };

  // SPEC 3.1: the end screen asks the resolver what comes next.
  const nextStep = useNextStudyStep(db, phase === "summary");

  /** Continue: the daily session reloads in place; any other step replaces this screen, so Back lands on Home. */
  const continueTo = (step: Exclude<StudyStep, { kind: "home" }>) => {
    if (dailyScope && opensDailySession(step)) {
      setLoadAttempt((n) => n + 1);
      return;
    }
    exitingRef.current = true;
    router.replace(step.href);
  };

  /** Study more: one more budget for today, then the daily cards it opened. */
  const studyMore = async () => {
    await addStudyMore(db);
    if (dailyScope) setLoadAttempt((n) => n + 1);
    else {
      exitingRef.current = true;
      router.replace(DAILY_SESSION_HREF);
    }
  };

  // SES-02: leaving mid-session asks once. Every grade is already saved, so this only confirms.
  const handleEndSession = () => {
    if (hasReviewedProgress()) {
      setExitConfirmOpen(true);
      return;
    }
    leave();
  };

  // Leaving by any route that ends the screen without leaveSession still ends the session.
  useEffect(
    () => () => {
      const session = sessionRef.current;
      if (session) endReviewSession(db, { session }).catch(console.warn);
    },
    [db],
  );

  // Back presses, gestures and the iOS swipe behave like Close: with saved grades they ask first, and
  // during an unresolved grade or card action they wait for it. usePreventRemove, unlike a bare
  // beforeRemove listener, also tells native-stack to block the native dismissal. `mutationBusy` is the
  // rendered copy of the lock.
  // SPEC 3.9: a widget or notification tap keeps this screen while its guard holds, and may replace
  // it once the session has ended.
  useSessionLeaveState(
    mutationBusy || (phase !== "summary" && hasReviewed) ? "working" : phase === "summary" || phase === "error" ? "ended" : "fresh",
  );
  usePreventRemove(mutationBusy || (phase !== "summary" && hasReviewed), ({ data }) => {
    // The screen's own leave goes on, as does a back press this render has not caught up with; React
    // Navigation marks the action as already checked for this screen.
    if (exitingRef.current) navigation.dispatch(data.action);
    else if (hasReviewedProgress()) {
      pendingBackRef.current = data.action;
      setExitConfirmOpen(true);
    } else if (mutationLockRef.current) {
      pendingBackRef.current = data.action;
      leaveWhenSettledRef.current = true;
      setLeavePending(true);
    } else navigation.dispatch(data.action);
  });

  // No path should leave the index past the cards, but if one does the session finishes to the summary
  // instead of rendering nothing: a blank screen has no Close. Every card change is saved by then.
  const cardMissing = phase !== "loading" && phase !== "summary" && phase !== "error" && !currentCard;
  useEffect(() => {
    if (!cardMissing || mutationBusy) return;
    let cancelled = false;
    buildSummary().then((next) => {
      if (cancelled) return;
      setSummary(next);
      setPhase("summary");
    });
    return () => {
      cancelled = true;
    };
  }, [buildSummary, cardMissing, mutationBusy]);

  const overlayOpen =
    cardMenuOpen || !!confirmCardAction || dueDateOpen || answerEditOpen || exitConfirmOpen || noteOpen || !!levelOffer;
  const gradingVisible = (phase === "side" && revealed && isLastSide) || phase === "grading";

  useSessionInputShortcuts({
    phase,
    revealed,
    isLastSide,
    gradingVisible,
    overlayOpen,
    mutationLockRef,
    revealFirstSide,
    handleNext,
    handleGrade,
    handleEndSession,
  });

  // ─── Render ────────────────────────────────────────────────

  if (phase === "summary") {
    return (
      <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
        <SessionSummaryView
          summary={summary!}
          onDone={handleEndSession}
          error={sessionError}
          db={db}
          commitLabel={commitLabel}
          ownerId={authUserId}
          nextStep={nextStep}
          onContinue={continueTo}
          onStudyMore={studyMore}
        />
      </SafeAreaView>
    );
  }

  if (phase === "error") {
    return (
      <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
        <SessionErrorView
          message={loadError ?? s.sessionLoadFailed}
          isRTL={isRTL}
          tryAgainLabel={s.decksTryAgain}
          endReviewLabel={s.sessionEndReview}
          onTryAgain={() => setLoadAttempt((n) => n + 1)}
          onEndSession={handleEndSession}
        />
      </SafeAreaView>
    );
  }

  if (phase === "loading" || !currentCard) {
    return (
      <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
        <SessionLoadingView isDark={isDark} />
      </SafeAreaView>
    );
  }

  const sessionTotal = sessionCardTotal || cards.length;
  const currentProgress = Math.min(currentIndex + 1, sessionTotal);
  const progressPercent = sessionTotal > 0 ? (currentProgress / sessionTotal) * 100 : 0;
  const translateY = flipAnim.interpolate({ inputRange: [0, 1], outputRange: [30, 0] });
  const opacity = flipAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  const showModeTags = (phase === "front" || phase === "side") && activeModes.length > 0;
  const editableAnswerMode = currentMode ?? activeModes[currentSideIndex] ?? activeModes[0] ?? null;

  return (
    <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
      <SessionHeader
        maxWidth={maxWidth}
        normalizedDeckId={normalizedDeckId}
        card={currentCard}
        currentProgress={currentProgress}
        sessionTotal={sessionTotal}
        progressPercent={progressPercent}
        leavePending={leavePending}
        cardActionBusy={cardActionBusy}
        mutationBusy={mutationBusy}
        retentionNotCounted={retentionNotCounted}
        onEndSession={handleEndSession}
        onOpenCardMenu={() => setCardMenuOpen(true)}
      />

      {showModeTags && <ModeTagsRow activeModes={activeModes} currentSideIndex={currentSideIndex} maxWidth={maxWidth} />}

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ alignItems: "center", paddingHorizontal: 24, paddingBottom: 140 }}
      >
        <View style={{ width: "100%", maxWidth }}>
          {/* Front of card */}
          {phase === "front" && (
            <Card elevation="low" className="p-6 mb-6 rounded-3xl bg-surface-low dark:bg-surface-dark-low">
              <CardFrontView
                card={currentCard}
                fontSize={fontSize}
                lineHeight={lineHeight}
                uiLanguage={uiLanguage}
                s={s}
              />
            </Card>
          )}

          {/* Side (test mode) */}
          {phase === "side" && currentMode && (
            <View>
              <Card elevation="low" className="p-5 mb-4 rounded-3xl bg-surface-low dark:bg-surface-dark-low">
                <TestModePrompt mode={currentMode} card={currentCard} fontSize={fontSize * 0.85} lineHeight={lineHeight * 0.85} />
              </Card>

              {revealed && (
                <RNAnimated.View style={{ transform: [{ translateY }], opacity }}>
                  <Card elevation="mid" className="p-6 rounded-3xl bg-surface-bright dark:bg-surface-dark-mid">
                    <TestModeAnswer
                      mode={currentMode}
                      card={currentCard}
                      fontSize={fontSize}
                      lineHeight={lineHeight}
                      tafseerSourceLabel={tafseerSourceLabel(tafseerSource, s)}
                    />
                  </Card>
                </RNAnimated.View>
              )}
            </View>
          )}

          {/* Grading phase */}
          {phase === "grading" && (
            <Card elevation="low" className="p-6 mb-4 rounded-3xl bg-surface-low dark:bg-surface-dark-low">
              <QuranCardText
                textQcf2={currentCard.textQcf2}
                textUthmani={currentCard.textUthmani}
                v2Page={currentCard.v2Page}
                fontSize={fontSize * 0.8}
                lineHeight={lineHeight * 0.8}
                ayah={currentCard.ayah}
              />
              {currentCard.surah > 0 && currentCard.ayah > 0 ? (
                <Pressable
                  onPress={() => setNoteOpen(true)}
                  accessibilityRole="button"
                  accessibilityLabel={s.noteAdd}
                  className="mt-4 min-h-11 self-center flex-row items-center justify-center gap-2 rounded-full px-4"
                  style={{ direction: isRTL ? "rtl" : "ltr" }}
                >
                  <NotebookPen size={16} color={isDark ? "#5eead4" : "#0d9488"} />
                  <Text className="text-primary-accent dark:text-primary-bright" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}>
                    {s.noteAdd}
                  </Text>
                </Pressable>
              ) : null}
            </Card>
          )}
        </View>
      </ScrollView>
      {currentCard.surah > 0 && currentCard.ayah > 0 ? (
        <LazyPrivateNoteSheet
          open={noteOpen}
          onClose={() => setNoteOpen(false)}
          surah={currentCard.surah}
          ayahStart={currentCard.ayah}
          ayahEnd={currentCard.ayah}
        />
      ) : null}

      {/* Bottom action area */}
      <View
        className="px-6 pb-6 pt-4 items-center"
        style={{ backgroundColor: withThemeOpacity(themeSurface, 0.95) }}
      >
        <View style={{ width: "100%", maxWidth }}>
          {sessionError && !overlayOpen && (
            <View className="mb-3 items-center" style={{ gap: 4 }} accessibilityRole="alert">
              <Text
                className="text-red-600 dark:text-red-400"
                style={{ fontFamily: "Manrope_500Medium", fontSize: 13, textAlign: "center", writingDirection: isRTL ? "rtl" : "ltr" }}
              >
                {sessionError}
              </Text>
              {/* The same grade again, through the same atomic save: one attempt, one review log. */}
              {failedGrade !== null ? (
                <Pressable
                  onPress={() => handleGrade(failedGrade)}
                  disabled={mutationBusy}
                  accessibilityRole="button"
                  className="min-h-11 justify-center px-4"
                >
                  <Text className="text-primary-accent dark:text-primary-bright" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}>
                    {s.decksTryAgain}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}

          {phase === "front" && <Button onPress={revealFirstSide} className="w-full" label={s.flashcardsReveal} />}

          {/* SPEC 3.6: a word met for the first time can be marked known; it grades Easy. */}
          {currentCard.isWordCard &&
          currentCard.card.state === State.New &&
          (phase === "front" || (phase === "side" && revealed && isLastSide) || phase === "grading") ? (
            <Button
              variant="outline"
              className="w-full border border-warm-300 dark:border-neutral-700"
              label={s.meaningsKnowThis}
              disabled={mutationBusy}
              onPress={() => {
                knownPressRef.current = true;
                handleGrade(Rating.Easy);
              }}
            />
          ) : null}

          {phase === "side" && revealed && !isLastSide && (
            <Button onPress={handleNext} className="w-full">
              <View
                className="items-center gap-2"
                style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}
              >
                <Text style={{ fontFamily: "Manrope_600SemiBold", fontSize: 16, color: "#fff" }}>
                  {interpolate(s.sessionNextSide, {
                    current: formatNumber(currentSideIndex + 2, uiLanguage),
                    total: formatNumber(activeModes.length, uiLanguage),
                  })}
                </Text>
                <NextIcon size={18} color="#fff" />
              </View>
            </Button>
          )}

          {/* Grading: show directly after last side is revealed, or in grading phase */}
          {((phase === "side" && revealed && isLastSide) || phase === "grading") && (
            <GradingButtons
              onGrade={handleGrade}
              previews={gradePreviews}
              isDark={isDark}
              s={s}
              disabled={mutationBusy}
              dir={isRTL ? "rtl" : "ltr"}
              mirrorInRTL
            />
          )}
        </View>
      </View>

      {cardMenuOpen ? (
        <CardActionsSheet
          visible={cardMenuOpen}
          card={currentCard}
          busy={mutationBusy}
          error={sessionError}
          onClose={() => {
            if (!mutationBusy) setCardMenuOpen(false);
          }}
          onOpenInReader={handleOpenInReader}
          onDelete={() => {
            setCardMenuOpen(false);
            setSessionError(null);
            setConfirmCardAction("delete");
          }}
          onSuspend={handleSuspendCard}
          onBury={handleBuryCard}
          onToggleMark={handleToggleMarkCard}
          onEditAnswer={openAnswerEditSheet}
          canEditAnswer={!!editableAnswerMode}
          onReset={() => {
            setCardMenuOpen(false);
            setSessionError(null);
            setConfirmCardAction("reset");
          }}
          onSetDueDate={openDueDateSheet}
        />
      ) : null}
      {answerEditOpen ? (
        <AnswerEditSheet
          visible={answerEditOpen}
          value={answerEditText}
          defaultValue={currentCard && answerEditMode ? getDefaultAnswerText(currentCard, answerEditMode, s, isRTL) : ""}
          baseline={currentCard && answerEditMode ? (getCardAnswerOverride(currentCard, answerEditMode) ?? getDefaultAnswerText(currentCard, answerEditMode, s, isRTL)) : ""}
          error={sessionError}
          busy={mutationBusy}
          onChange={setAnswerEditText}
          onClose={() => {
            if (!mutationBusy) setAnswerEditOpen(false);
          }}
          onSave={handleSaveAnswerEdit}
        />
      ) : null}
      {dueDateOpen ? (
        <DueDateSheet
          visible={dueDateOpen}
          value={dueDateText}
          error={dueDateError ?? sessionError}
          busy={mutationBusy}
          isDark={isDark}
          isRTL={isRTL}
          s={s}
          onChange={setDueDateText}
          onClose={() => {
            if (!mutationBusy) setDueDateOpen(false);
          }}
          onSave={handleSaveDueDate}
          autoCapitalize="none"
          autoCorrect={false}
        />
      ) : null}
      <ConfirmDialog
        visible={!!confirmCardAction}
        title={interpolate(confirmCardAction === "delete" ? s.cardDeleteNamed : s.cardResetNamed, {
          card: sessionCardName(currentCard, uiLanguage),
        })}
        message={confirmCardAction === "delete" ? s.cardDeleteConfirm : s.cardResetConfirm}
        cancelLabel={s.flashcardsCancel}
        confirmLabel={confirmCardAction === "delete" ? s.flashcardsDelete : s.cardResetProgress}
        destructive
        itemName={currentCard ? `${currentCard.surahName} ${formatAyahRef(isRTL, currentCard.surah, currentCard.ayah)}` : undefined}
        confirmLoading={mutationBusy}
        error={sessionError}
        isDark={isDark}
        isRTL={isRTL}
        onCancel={() => {
          if (!mutationBusy) setConfirmCardAction(null);
        }}
        onConfirm={handleConfirmCardAction}
      />
      {exitConfirmOpen ? (
        <ConfirmDialog
          visible={exitConfirmOpen}
          title={s.habitExitTitle}
          message={s.habitExitBody}
          tone="neutral"
          cancelLabel={s.habitExitStay}
          confirmLabel={s.habitExitLeave}
          isDark={isDark}
          isRTL={isRTL}
          onCancel={() => {
            setExitConfirmOpen(false);
            pendingBackRef.current = null;
          }}
          onConfirm={() => {
            setExitConfirmOpen(false);
            leave();
          }}
        />
      ) : null}
      {levelOffer ? (
        <ConfirmDialog
          visible={!!levelOffer}
          title={levelOffer === "lower" ? s.meaningsLowerTitle : s.meaningsRaiseTitle}
          message={levelOffer === "lower" ? s.meaningsLowerBody : s.meaningsRaiseBody}
          tone="neutral"
          cancelLabel={s.meaningsOfferNotNow}
          confirmLabel={levelOffer === "lower" ? s.meaningsLowerConfirm : s.meaningsRaiseConfirm}
          isDark={isDark}
          isRTL={isRTL}
          onCancel={() => {
            if (levelOffer) declineLevelOffer(db, levelOffer).catch(console.warn);
            setLevelOffer(null);
          }}
          onConfirm={() => {
            if (levelOffer) acceptLevelOffer(db, levelOffer).catch(console.warn);
            setLevelOffer(null);
          }}
        />
      ) : null}
      {wirdNotice ? <Toast message={wirdNotice} onDismiss={() => setWirdNotice(null)} duration={3500} announce /> : null}
      {actionNotice && !wirdNotice ? <Toast message={actionNotice} onDismiss={() => setActionNotice(null)} announce /> : null}
    </SafeAreaView>
  );
}
