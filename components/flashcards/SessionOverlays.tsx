import type React from "react";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import { BookOpen, CalendarDays, Clock3, EllipsisVertical, PauseCircle, Pencil, RotateCcw, Star, Trash2, Trophy, X } from "lucide-react-native";
import { CardStateBadge } from "@/components/flashcards/SessionCardViews";
import { LazySessionHabitCards } from "@/components/habit/LazySessionHabitCards";
import { showsCommitment, type SessionHabitInput } from "@/components/habit/session-habit-helpers";
import { SessionNextStep } from "@/components/habit/SessionNextStep";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DiscardChangesDialog, isEditableTextDirty, useDiscardGuard } from "@/components/ui/DiscardChangesDialog";
import { FieldMessage } from "@/components/ui/Field";
import { OverlayBody, OverlayFooter, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { Skeleton, SkeletonText } from "@/components/ui/Skeleton";
import { useAuthStore } from "@/lib/auth/store";
import { getPendingSyncCount } from "@/lib/database/sync-queue";
import type { AppDatabase } from "@/lib/database/types";
import { cardStateColor } from "@/lib/fsrs/review-colors";
import { State } from "@/lib/fsrs/scheduler";
import { formatNumber } from "@/lib/i18n/count";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import type { StudyState, StudyStep } from "@/lib/study/resolve";
import { containsArabic, deckTitleFor, formatNextReviewDate, type CardData } from "@/lib/study/session-cards";
import { subscribeSyncCompleted } from "@/lib/sync/events";
import { manropeStyle, mirroredRowStyle, rtlTextStyle } from "@/lib/ui/direction";

export type SessionSummary = {
  /** The queue was empty when the session opened: there was nothing to review. */
  emptyQueue?: boolean;
  total: number;
  newCount: number;
  reviewCount: number;
  relearningCount: number;
  durationMs: number;
  nextReviewDate: string | null;
  habit: SessionHabitInput;
};

const NO_HABIT_RESULT: SessionHabitInput = { event: null, overview: null, againCount: 0, total: 0, durationMs: 0 };

export function emptySummary(): SessionSummary {
  return { total: 0, newCount: 0, reviewCount: 0, relearningCount: 0, durationMs: 0, nextReviewDate: null, habit: NO_HABIT_RESULT };
}

export function SessionHeader({
  maxWidth,
  normalizedDeckId,
  card,
  currentProgress,
  sessionTotal,
  progressPercent,
  leavePending,
  cardActionBusy,
  mutationBusy,
  retentionNotCounted,
  onEndSession,
  onOpenCardMenu,
}: {
  maxWidth: number;
  normalizedDeckId?: string;
  card: CardData;
  currentProgress: number;
  sessionTotal: number;
  progressPercent: number;
  leavePending: boolean;
  cardActionBusy: boolean;
  mutationBusy: boolean;
  retentionNotCounted: boolean;
  onEndSession: () => void;
  onOpenCardMenu: () => void;
}) {
  const { isDark, isRTL, uiLanguage } = useSettings();
  const s = useStrings();
  return (
    <View className="px-6 pt-3 pb-2 items-center">
      <View style={{ width: "100%", maxWidth }}>
        <View className="items-center justify-between" style={{ flexDirection: isRTL ? "row-reverse" : "row" }}>
          <Pressable
            onPress={onEndSession}
            disabled={leavePending}
            accessibilityRole="button"
            accessibilityLabel={s.sessionEndReview}
            accessibilityState={{ disabled: leavePending }}
            // Dimmed while Close waits for the grade or card action it was pressed during.
            className={`w-11 h-11 rounded-full bg-surface-low dark:bg-surface-dark-low items-center justify-center ${leavePending ? "opacity-50" : ""}`}
          >
            <X size={18} color={isDark ? "#d4d4d4" : "#6e5a47"} />
          </Pressable>

          <View className="min-w-0 flex-1 items-center px-2">
            {/* Review all mixes decks, so the current card's deck is named above the counter. */}
            {!normalizedDeckId ? (
              <Text
                className="text-warm-500 dark:text-neutral-400"
                numberOfLines={1}
                style={{ fontFamily: "Manrope_600SemiBold", fontSize: 11, writingDirection: isRTL ? "rtl" : "ltr" }}
              >
                {deckTitleFor(card.card.deck_id, s)}
              </Text>
            ) : null}
            <Text
              className="text-warm-500 dark:text-neutral-400"
              style={{ fontFamily: "Manrope_600SemiBold", fontSize: 12, writingDirection: "ltr" }}
            >
              {formatNumber(currentProgress, uiLanguage)} / {formatNumber(sessionTotal, uiLanguage)}
            </Text>
          </View>

          <View className="items-center gap-2" style={{ flexDirection: isRTL ? "row-reverse" : "row" }}>
            <CardStateBadge state={card.card.state} isDark={isDark} s={s} />
            <Pressable
              onPress={onOpenCardMenu}
              // Disabled while any change to the card saves; dimmed only for a card action, so it does
              // not blink on every grade.
              className={`w-11 h-11 rounded-full bg-surface-low dark:bg-surface-dark-low items-center justify-center ${cardActionBusy ? "opacity-50" : ""}`}
              accessibilityRole="button"
              accessibilityLabel={s.cardActionsTitle}
              accessibilityState={{ disabled: mutationBusy }}
              disabled={mutationBusy}
            >
              <EllipsisVertical size={18} color={isDark ? "#d4d4d4" : "#6e5a47"} />
            </Pressable>
          </View>
        </View>
        <View className="mt-2 h-[2px] rounded-full bg-surface-high dark:bg-surface-dark-high overflow-hidden">
          <View
            className="h-full rounded-full bg-primary-accent dark:bg-primary-bright"
            style={{ width: `${progressPercent}%` }}
          />
        </View>
        {retentionNotCounted ? (
          <Text
            className="mt-2 text-center text-warm-600 dark:text-neutral-400"
            style={{ fontFamily: "Manrope_500Medium", fontSize: 12, lineHeight: 18, writingDirection: isRTL ? "rtl" : "ltr" }}
          >
            {s.studyRetentionNotCounted}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function SessionLoadingView({ isDark }: { isDark: boolean }) {
  return (
    <View className="px-6 pt-6" style={{ gap: 16 }}>
      <Skeleton isDark={isDark} width="100%" height={8} borderRadius={4} />
      <View style={{ height: 24 }} />
      <Skeleton isDark={isDark} width="40%" height={12} borderRadius={6} style={{ alignSelf: "center" }} />
      <Skeleton isDark={isDark} width="100%" height={200} borderRadius={24} />
      <View style={{ height: 8 }} />
      <SkeletonText isDark={isDark} width="80%" lineHeight={14} style={{ alignSelf: "center" }} />
      <SkeletonText isDark={isDark} width="60%" lineHeight={14} style={{ alignSelf: "center" }} />
    </View>
  );
}

export function SessionErrorView({
  message,
  isRTL,
  tryAgainLabel,
  endReviewLabel,
  onTryAgain,
  onEndSession,
}: {
  message: string;
  isRTL: boolean;
  tryAgainLabel: string;
  endReviewLabel: string;
  onTryAgain: () => void;
  onEndSession: () => void;
}) {
  return (
    <View className="flex-1 items-center justify-center px-6" style={{ gap: 16 }}>
      <Text
        accessibilityRole="alert"
        className="text-center text-red-600 dark:text-red-400"
        style={manropeStyle(16, "semibold", { dir: isRTL, align: "center", lineHeight: 24 })}
      >
        {message}
      </Text>
      <Button onPress={onTryAgain} className="w-full max-w-sm" label={tryAgainLabel} />
      <Button variant="outline" onPress={onEndSession} className="w-full max-w-sm" label={endReviewLabel} />
    </View>
  );
}

/** Card-list order (Mark, Suspend, Bury, Set Due Date), then this session's extras, then Reset and Delete after a divider. */
export function CardActionsSheet(props: {
  visible: boolean;
  card: CardData | null;
  busy: boolean;
  /** A failed action keeps the sheet open with its error above the rows. */
  error: string | null;
  onClose: () => void;
  onOpenInReader: () => void;
  onDelete: () => void;
  onSuspend: () => void;
  onBury: () => void;
  onToggleMark: () => void;
  onEditAnswer: () => void;
  canEditAnswer: boolean;
  onReset: () => void;
  onSetDueDate: () => void;
}) {
  const { isDark, isRTL } = useSettings();
  const s = useStrings();
  const { visible, card, busy, error, onClose } = props;
  const marked = !!card?.card.marked_at;
  const mutedColor = isDark ? "#a3a3a3" : "#8B8178";
  const rows: Array<
    "divider" | { key: string; icon: React.ReactNode; label: string; onPress: () => void; disabled?: boolean; destructive?: boolean }
  > = [
    {
      key: "mark",
      icon: <Star size={18} color={isDark ? "#facc15" : "#ca8a04"} fill={marked ? (isDark ? "#facc15" : "#ca8a04") : "transparent"} />,
      label: marked ? s.cardUnmark : s.cardMark,
      onPress: props.onToggleMark,
    },
    { key: "suspend", icon: <PauseCircle size={18} color={mutedColor} />, label: s.cardSuspend, onPress: props.onSuspend },
    { key: "bury", icon: <Clock3 size={18} color={isDark ? "#fbbf24" : "#d97706"} />, label: s.cardBury, onPress: props.onBury },
    { key: "due", icon: <CalendarDays size={18} color={mutedColor} />, label: s.cardSetDueDate, onPress: props.onSetDueDate },
    {
      key: "edit",
      icon: <Pencil size={18} color={isDark ? "#5eead4" : "#0d9488"} />,
      label: s.cardEditAnswer,
      disabled: !props.canEditAnswer,
      onPress: props.onEditAnswer,
    },
    { key: "reader", icon: <BookOpen size={18} color={mutedColor} />, label: s.cardOpenInReader, onPress: props.onOpenInReader },
    "divider",
    { key: "reset", icon: <RotateCcw size={18} color={mutedColor} />, label: s.cardResetProgress, onPress: props.onReset },
    {
      key: "delete",
      icon: <Trash2 size={18} color={isDark ? "#f87171" : "#dc2626"} />,
      label: s.cardDelete,
      destructive: true,
      onPress: props.onDelete,
    },
  ];
  return (
    <ResponsiveSheet open={visible} onClose={onClose} maxWidth={420} maxHeight="80%">
      <OverlayHeader title={s.cardActionsTitle} onClose={onClose} isRTL={isRTL} />
      <OverlayBody contentContainerClassName="px-4 py-3">
        {error ? (
          <FieldMessage
            dir={isRTL ? "rtl" : "ltr"}
            className="mb-3 w-full self-stretch text-red-600 dark:text-red-400"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
          >
            {error}
          </FieldMessage>
        ) : null}
        <View className="gap-2">
          {rows.map((row, idx) =>
            row === "divider" ? (
              <View key={`divider-${idx}`} className="my-1 h-px bg-surface-high dark:bg-surface-dark-high" />
            ) : (
              <Pressable
                key={row.key}
                onPress={row.onPress}
                disabled={busy || row.disabled}
                accessibilityRole="button"
                className="rounded-2xl bg-surface-low dark:bg-surface-dark-low px-4 py-3"
                style={({ pressed }) => ({ opacity: busy || row.disabled ? 0.5 : pressed ? 0.78 : 1 })}
              >
                <View className="items-center gap-3" style={{ flexDirection: isRTL ? "row-reverse" : "row" }}>
                  <View className="h-9 w-9 items-center justify-center rounded-full bg-surface dark:bg-surface-dark-high">
                    {row.icon}
                  </View>
                  <Text
                    className={row.destructive ? "text-red-600 dark:text-red-400" : "text-charcoal dark:text-neutral-100"}
                    style={[manropeStyle(14, "semibold", { dir: isRTL }), { flex: 1 }]}
                  >
                    {row.label}
                  </Text>
                </View>
              </Pressable>
            ),
          )}
        </View>
      </OverlayBody>
    </ResponsiveSheet>
  );
}

export function AnswerEditSheet({
  visible,
  value,
  defaultValue,
  baseline,
  error,
  busy,
  onChange,
  onClose,
  onSave,
}: {
  visible: boolean;
  value: string;
  /** The standard answer, shown for reference; a personal answer never replaces it in the data. */
  defaultValue: string;
  /** What the field held when it opened, for the discard check. */
  baseline: string;
  error: string | null;
  busy: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const { isDark, isRTL } = useSettings();
  const s = useStrings();
  const answerIsRTL = isRTL || containsArabic(value);
  const { guard, dialogProps } = useDiscardGuard(visible && isEditableTextDirty(value, baseline));
  // Close, Cancel, Back, Escape and the backdrop all ask before dropping an edit.
  const requestClose = () => {
    if (!busy) guard(onClose);
  };
  return (
    <>
      <ResponsiveSheet open={visible} onClose={requestClose} maxWidth={520} maxHeight="80%" avoidKeyboard>
        <OverlayHeader title={s.cardEditAnswerTitle} subtitle={s.cardEditAnswerHint} onClose={requestClose} isRTL={isRTL} />
        <OverlayBody contentContainerClassName="px-5 py-5">
          <TextInput
            value={value}
            onChangeText={onChange}
            accessibilityLabel={s.cardEditAnswerTitle}
            placeholder={s.cardEditAnswerPlaceholder}
            placeholderTextColor={isDark ? "#737373" : "#8B8178"}
            multiline
            textAlignVertical="top"
            className="min-h-[160px] rounded-2xl bg-surface-low dark:bg-surface-dark-low px-4 py-3 text-charcoal dark:text-neutral-100"
            style={manropeStyle(16, "medium", { dir: answerIsRTL, input: true, lineHeight: 25 })}
          />
          <View className="mt-2 items-center" style={mirroredRowStyle(isRTL)}>
            <Pressable
              onPress={() => onChange("")}
              disabled={busy || value.length === 0}
              accessibilityRole="button"
              accessibilityLabel={s.cardAnswerUseDefault}
              className="min-h-11 justify-center"
              style={({ pressed }) => ({ opacity: busy || value.length === 0 ? 0.45 : pressed ? 0.7 : 1 })}
            >
              <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(13, "semibold")}>
                {s.cardAnswerUseDefault}
              </Text>
            </Pressable>
          </View>
          {defaultValue ? (
            <View className="mt-2" style={{ gap: 4 }}>
              <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(11, "semibold", { dir: isRTL })}>
                {s.cardAnswerDefaultLabel}
              </Text>
              <Text
                className="text-warm-500 dark:text-neutral-400"
                style={{ fontSize: 14, lineHeight: 22, ...rtlTextStyle(containsArabic(defaultValue)) }}
              >
                {defaultValue}
              </Text>
            </View>
          ) : null}
          {error ? (
            <FieldMessage
              dir={isRTL ? "rtl" : "ltr"}
              className="mt-3 w-full self-stretch text-red-600 dark:text-red-400"
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
            >
              {error}
            </FieldMessage>
          ) : null}
        </OverlayBody>
        <OverlayFooter isRTL={isRTL}>
          <Button variant="outline" onPress={requestClose} disabled={busy} className="flex-1" label={s.flashcardsCancel} />
          <Button onPress={onSave} disabled={busy} className="flex-1" label={s.cardSaveAnswer} />
        </OverlayFooter>
      </ResponsiveSheet>
      <DiscardChangesDialog {...dialogProps} />
    </>
  );
}

export function SessionSummaryView({
  summary,
  onDone,
  error,
  db,
  commitLabel,
  ownerId,
  nextStep,
  onContinue,
  onStudyMore,
}: {
  summary: SessionSummary;
  onDone: () => void;
  error?: string | null;
  db: AppDatabase;
  /** STR-20's commitment, read when the session opened (useCommitmentLabel). */
  commitLabel: string;
  /** The signed-in account, if any: only its confirmed sync may say Synced. */
  ownerId: string | null;
  /** What the resolver says comes next (SPEC 3.1), null while it loads. */
  nextStep: StudyState | null;
  onContinue: (step: Exclude<StudyStep, { kind: "home" }>) => void;
  onStudyMore: () => Promise<void>;
}) {
  const { isDark, uiLanguage: language } = useSettings();
  const s = useStrings();
  const { width, height } = useWindowDimensions();
  const compact = width < 430 || height < 760;
  const synced = useConfirmedSync(db, ownerId, summary.total > 0);
  const n = (value: number) => formatNumber(value, language);
  const seconds = Math.round(summary.durationMs / 1000);
  // Under a minute reads in seconds instead of rounding up to 1 min.
  const duration =
    seconds < 60
      ? interpolate(s.sessionSeconds, { n: n(Math.max(seconds, summary.total > 0 ? 1 : 0)) })
      : interpolate(s.flashcardsSummaryMinutes, { n: n(Math.round(summary.durationMs / 60000)) });
  const nextReview = formatNextReviewDate(summary.nextReviewDate, s, language);

  if (summary.emptyQueue) {
    return (
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 20, paddingVertical: 32 }}
      >
        <Text
          className="text-center text-charcoal dark:text-neutral-100"
          style={{ fontFamily: "NotoSerif_700Bold", fontSize: compact ? 21 : 24, marginBottom: 12 }}
        >
          {/* Cards exist but none were due: say so with the next due time. No cards at all: nothing to review. */}
          {nextReview ? s.sessionNothingWasDue : s.sessionNothingToReview}
        </Text>
        {nextReview ? (
          <Text
            className="text-center text-warm-500 dark:text-neutral-400"
            style={manropeStyle(14, "medium", { dir: language === "ar", align: "center", lineHeight: 21 })}
          >
            {interpolate(s.sessionNextDue, { when: nextReview })}
          </Text>
        ) : null}
        <View className="w-full max-w-sm" style={{ marginTop: 28 }}>
          <SessionNextStep
            state={nextStep}
            commitment={null}
            onContinue={onContinue}
            onStudyMore={onStudyMore}
            onDone={onDone}
            language={language}
            s={s}
          />
        </View>
      </ScrollView>
    );
  }

  const states = { new: cardStateColor(State.New, isDark), review: cardStateColor(State.Review, isDark), relearning: cardStateColor(State.Relearning, isDark) };

  // Scrolls so the habit cards never push the Done button off a small screen.
  return (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 20,
        paddingTop: compact ? 12 : 32,
        paddingBottom: compact ? 16 : 40,
      }}
    >
      {error && (
        <Text
          className="text-center text-red-600 dark:text-red-400"
          style={[manropeStyle(compact ? 12 : 13, "medium"), { marginBottom: compact ? 8 : 14 }]}
        >
          {error}
        </Text>
      )}
      <View
        className="rounded-full items-center justify-center"
        style={{
          width: compact ? 58 : 72,
          height: compact ? 58 : 72,
          marginBottom: compact ? 14 : 20,
          backgroundColor: isDark ? "#1B4D4F" : "#f0fdfa",
        }}
      >
        <Trophy size={compact ? 28 : 34} color={isDark ? "#FDDC91" : "#0d9488"} />
      </View>

      <Text
        className="text-charcoal dark:text-neutral-100"
        style={{ fontFamily: "NotoSerif_700Bold", fontSize: compact ? 21 : 24, marginBottom: compact ? 18 : 26 }}
      >
        {s.flashcardsSummaryTitle}
      </Text>

      <View className="w-full max-w-sm" style={{ gap: compact ? 10 : 14 }}>
        <SummaryRow label={s.flashcardsSummaryReviewed} value={n(summary.total)} compact={compact} />
        <View className="flex-row" style={{ gap: compact ? 8 : 12 }}>
          <SummaryCard label={s.flashcardsSummaryNew} value={n(summary.newCount)} color={states.new.text} compact={compact} />
          <SummaryCard label={s.flashcardsSummaryReview} value={n(summary.reviewCount)} color={states.review.text} compact={compact} />
          <SummaryCard label={s.flashcardsSummaryRelearning} value={n(summary.relearningCount)} color={states.relearning.text} compact={compact} />
        </View>
        <SummaryRow label={s.flashcardsSummaryDuration} value={duration} compact={compact} />
        {/* No date (none scheduled, or it could not load) leaves the row out rather than a lone dash. */}
        {nextReview ? <SummaryRow label={s.flashcardsSummaryNextReview} value={nextReview} compact={compact} /> : null}
      </View>

      {summary.total > 0 ? (
        <View className="w-full items-center" style={{ marginTop: compact ? 10 : 14 }}>
          <LazySessionHabitCards input={summary.habit} db={db} language={language} isDark={isDark} s={s} />
        </View>
      ) : null}

      {/* Done never waits for the network or the resolver: grades are already saved here. */}
      <View className="w-full max-w-sm" style={{ marginTop: compact ? 18 : 28 }}>
        <SessionNextStep
          state={nextStep}
          commitment={showsCommitment(summary.habit) ? commitLabel : null}
          onContinue={onContinue}
          onStudyMore={onStudyMore}
          onDone={onDone}
          language={language}
          s={s}
        />
      </View>
      {summary.total > 0 ? (
        <Text
          accessibilityLiveRegion="polite"
          className="mt-2 text-center text-warm-500 dark:text-neutral-400"
          style={manropeStyle(12, "medium")}
        >
          {synced ? s.sessionSynced : s.sessionSavedOnDevice}
        </Text>
      ) : null}
    </ScrollView>
  );
}

/**
 * True once a sync for the current account has finished with nothing left to upload. It never
 * blocks Done, and an account change or a pending upload keeps it at "Saved on this device".
 */
function useConfirmedSync(db: AppDatabase, ownerId: string | null, enabled: boolean): boolean {
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    setSynced(false);
    if (!ownerId || !enabled) return;
    let active = true;
    const check = () => {
      getPendingSyncCount(db)
        .then((pending) => {
          if (active && pending === 0 && useAuthStore.getState().user?.id === ownerId) setSynced(true);
        })
        .catch(() => undefined);
    };
    const unsubscribe = subscribeSyncCompleted(check);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [db, enabled, ownerId]);
  return synced;
}

function SummaryRow({ label, value, compact = false }: { label: string; value: string; compact?: boolean }) {
  return (
    <Card
      elevation="low"
      className="flex-row items-center justify-between"
      style={{ minHeight: compact ? 48 : 62, paddingHorizontal: compact ? 16 : 20, paddingVertical: compact ? 12 : 16 }}
    >
      <Text className="text-warm-400 dark:text-neutral-500" style={manropeStyle(compact ? 12 : 14, "medium")}>{label}</Text>
      <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(compact ? 16 : 18, "bold")}>{value}</Text>
    </Card>
  );
}

function SummaryCard({ label, value, color, compact = false }: { label: string; value: string; color: string; compact?: boolean }) {
  return (
    <Card
      elevation="low"
      className="flex-1 items-center"
      style={{ minHeight: compact ? 78 : 96, paddingHorizontal: compact ? 8 : 12, paddingVertical: compact ? 12 : 16 }}
    >
      <View className="w-2 h-2 rounded-full" style={{ marginBottom: compact ? 8 : 10, backgroundColor: color }} />
      <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(compact ? 18 : 20, "bold")}>{value}</Text>
      <Text className="text-warm-400 dark:text-neutral-500 text-center" style={[manropeStyle(compact ? 10 : 11, "medium"), { marginTop: 2 }]}>{label}</Text>
    </Card>
  );
}
