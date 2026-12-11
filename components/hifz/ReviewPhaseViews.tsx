import { Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BookOpenCheck, Eye, Moon, PenLine, Plus, RotateCcw, ScanText } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import { GradingButtons } from "@/components/flashcards/GradingButtons";
import { Qcf2AyahText } from "@/components/flashcards/Qcf2AyahText";
import { LazySessionHabitCards } from "@/components/habit/LazySessionHabitCards";
import { showsCommitment, type SessionHabitInput } from "@/components/habit/session-habit-helpers";
import { SessionNextStep } from "@/components/habit/SessionNextStep";
import { errorTypeLabel } from "@/components/hifz/MistakeTypeSheet";
import { RecitationPage, type RevealState } from "@/components/hifz/RecitationPage";
import { HIFZ_OUTLINE_BORDER, HifzAlertText, HifzRetryDoneActions } from "@/components/hifz/session-chrome";
import type { AppDatabase } from "@/lib/database/types";
import { Rating, type Grade } from "@/lib/fsrs/scheduler";
import type { StudyCardRow } from "@/lib/fsrs/types";
import type { InboxItem } from "@/lib/hifz/errors";
import { isGradable, SUPPORT_LEVELS, type SupportLevel } from "@/lib/hifz/grading";
import { interleaveIndex } from "@/lib/hifz/interleave";
import type { PageToken, RecitationPage as PageData } from "@/lib/hifz/page-data";
import type { PageCard } from "@/lib/hifz/pages";
import type { Half } from "@/lib/hifz/remediation";
import type { SimilarPair } from "@/lib/hifz/similar";
import type { Tier } from "@/lib/hifz/tiers";
import type { StudyState, StudyStep } from "@/lib/study/resolve";
import { formatAyahRef } from "@/lib/arabic";
import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import type { UILanguage } from "@/lib/settings/context";
import { manropeStyle } from "@/lib/ui/direction";

const HELPER_BUTTON = "flex-1 h-11 px-2 bg-surface-low dark:bg-surface-dark-low";

export type AyahText = { qcf2: string; uthmani: string; page: number; surah: number; ayah: number };

/** The logged drifts into a pair (their error ids, the latest last) and the pair they drifted between. */
type DriftSource = Readonly<{ errorIds: readonly string[]; pair: SimilarPair }>;

export type QueueItem =
  | {
      kind: "page";
      card: PageCard;
      retrievability: number | null;
      again?: boolean;
      drift?: readonly DriftSource[];
    }
  | { kind: "half"; card: StudyCardRow; page: number; half: Half }
  | { kind: "seam"; card: StudyCardRow; page: number; prompt: AyahText | null; answer: AyahText | null }
  | { kind: "cloze"; card: StudyCardRow; surah: number; ayah: number; word: number; page: number }
  | { kind: "drill"; item: InboxItem; text: Pick<AyahText, "qcf2" | "uthmani" | "page"> | null }
  | { kind: "pair"; errorIds: readonly string[] | null; pair: SimilarPair; target: "self" | "sibling" };

export type Phase = "loading" | "recite" | "check" | "summary" | "empty" | "error";

export type Totals = {
  pages: number;
  clean: number;
  marked: number;
  extra: number;
  cleanDrills: number;
  repeatDrills: number;
  dismissedDrills: number;
};

export const NO_TOTALS: Totals = {
  pages: 0,
  clean: 0,
  marked: 0,
  extra: 0,
  cleanDrills: 0,
  repeatDrills: 0,
  dismissedDrills: 0,
};

export type ItemOutcome = Readonly<{
  totals: Totals;
  requeue?: QueueItem | null;
  interleave?: Readonly<{ item: QueueItem; page: number }> | null;
  dismissed?: string | null;
}>;

/**
 * The queue after the item at `from` is saved. Only items still ahead change: the requeued page goes to
 * the end, an interleaved prompt after two other pages or at the end (MUT-03), and the follow-ups of a
 * dismissed drift leave, apart from a page another drift of the session still needs. A page of today's
 * plan carries no drift, so it always stays.
 */
export function nextQueue(queue: readonly QueueItem[], from: number, outcome: ItemOutcome): readonly QueueItem[] {
  const { requeue, interleave, dismissed } = outcome;
  if (!requeue && !interleave && !dismissed) return queue;
  const next = requeue ? [...queue, requeue] : [...queue];
  if (interleave) {
    const at = interleaveIndex(next, from, (item) => item.kind === "page" && item.card.page !== interleave.page);
    next.splice(at, 0, interleave.item);
  }
  if (!dismissed) return next;
  const ahead = next.slice(from + 1).flatMap((item): QueueItem[] => {
    const without = (ids: readonly string[]) => ids.filter((id) => id !== dismissed);
    if (item.kind === "pair") {
      if (!item.errorIds) return [item];
      const errorIds = without(item.errorIds);
      return errorIds.length === 0 ? [] : [{ ...item, errorIds }];
    }
    if (item.kind !== "page" || !item.drift) return [item];
    const drift = item.drift.flatMap((source) => {
      const errorIds = without(source.errorIds);
      return errorIds.length === 0 ? [] : [{ ...source, errorIds }];
    });
    return drift.length === 0 ? [] : [{ ...item, drift }];
  });
  return [...next.slice(0, from + 1), ...ahead];
}

/** The first or last ayah that starts on a page, in the page font. */
export async function ayahOnPage(db: AppDatabase, page: number, which: "first" | "last"): Promise<AyahText | null> {
  const order = which === "first" ? "surah ASC, ayah ASC" : "surah DESC, ayah DESC";
  const row = await db.getFirstAsync<{ surah: number; ayah: number; text_qcf2: string; text_uthmani: string; v2_page: number }>(
    `SELECT surah, ayah, text_qcf2, text_uthmani, v2_page FROM quran_text WHERE v2_page = ? ORDER BY ${order} LIMIT 1`,
    [page],
  );
  return row ? { qcf2: row.text_qcf2, uthmani: row.text_uthmani, page: row.v2_page, surah: row.surah, ayah: row.ayah } : null;
}

const TIER_LABEL_KEYS: Record<Tier, keyof UIStrings> = {
  new: "hifzTierNew",
  recent: "hifzTierRecent",
  long_term: "hifzTierLongTerm",
  "long_term.needs_work": "hifzTierNeedsWork",
  "long_term.unverified": "hifzTierUnverified",
};

export function tierLabel(tier: Tier, s: UIStrings): string {
  return s[TIER_LABEL_KEYS[tier]];
}

function levelLabel(level: SupportLevel, s: UIStrings): string {
  return [s.hifzLevelFull, s.hifzLevelFirstLetters, s.hifzLevelLines, s.hifzLevelSwipe, s.hifzLevelHidden][level];
}

function gradeLabel(rating: number, s: UIStrings): string {
  return (
    [s.flashcardsAgain, s.flashcardsAgain, s.flashcardsHard, s.flashcardsGood, s.flashcardsEasy][rating] ??
    s.flashcardsGood
  );
}

/** Items, not queue entries: a page back for its learning step keeps its place ("1 / 1", "Once more"). */
export function reviewItemKey(item: QueueItem): string {
  switch (item.kind) {
    case "drill":
      return `drill:${item.item.id}`;
    case "pair":
      return `pair:${item.errorIds?.[0] ?? `group:${item.pair.groupId}`}`;
    case "page":
      return `page:${item.card.row.id}`;
    case "half":
    case "seam":
    case "cloze":
      return `${item.kind}:${item.card.id}`;
  }
}

export function ReviewEmptyErrorView({
  phase,
  drillsOnly,
  isDark,
  uiLanguage,
  s,
  nextStep,
  onRetry,
  onContinue,
  onStudyMore,
  onDone,
}: {
  phase: "empty" | "error";
  drillsOnly: boolean;
  isDark: boolean;
  uiLanguage: UILanguage;
  s: UIStrings;
  nextStep: StudyState | null;
  onRetry: () => void;
  onContinue: (step: Exclude<StudyStep, { kind: "home" }>) => void;
  onStudyMore: () => Promise<void>;
  onDone: () => void;
}) {
  return (
    <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark items-center justify-center px-6">
      <EmptyState
        icon={phase === "error" ? RotateCcw : drillsOnly ? PenLine : BookOpenCheck}
        title={phase === "error" ? s.hifzLoadFailed : drillsOnly ? s.hifzInboxEmpty : s.hifzNothingDue}
        isDark={isDark}
      />
      {phase === "error" ? (
        <HifzRetryDoneActions onRetry={onRetry} onDone={onDone} s={s} />
      ) : (
        <SessionNextStep
          state={nextStep}
          commitment={null}
          onContinue={onContinue}
          onStudyMore={onStudyMore}
          onDone={onDone}
          language={uiLanguage}
          s={s}
        />
      )}
    </SafeAreaView>
  );
}

export function ReviewSummaryView({
  db,
  drillsOnly,
  monthlyCheck,
  totals,
  habitResult,
  planProgress,
  nextStep,
  commitLabel,
  dir,
  isDark,
  uiLanguage,
  s,
  onContinue,
  onStudyMore,
  onDone,
}: {
  db: AppDatabase;
  drillsOnly: boolean;
  monthlyCheck: boolean;
  totals: Totals;
  habitResult: SessionHabitInput | null;
  planProgress: { done: number; total: number } | null;
  nextStep: StudyState | null;
  commitLabel: string | null;
  dir: "ltr" | "rtl";
  isDark: boolean;
  uiLanguage: UILanguage;
  s: UIStrings;
  onContinue: (step: Exclude<StudyStep, { kind: "home" }>) => void;
  onStudyMore: () => Promise<void>;
  onDone: () => void;
}) {
  const minutes = Math.max(1, Math.round((habitResult?.durationMs ?? 0) / 60_000));
  const summaryRows: [string, number][] = [];
  if (drillsOnly && totals.cleanDrills + totals.repeatDrills + totals.dismissedDrills > 0) {
    summaryRows.push(
      [s.hifzDrillClean, totals.cleanDrills],
      [s.hifzDrillAgain, totals.repeatDrills],
      [s.hifzSummaryDismissed, totals.dismissedDrills],
    );
  }
  if (!drillsOnly || totals.pages > 0) {
    summaryRows.push(
      [s.hifzSummaryPages, totals.pages],
      [s.hifzSummaryClean, totals.clean],
      [s.hifzSummaryMarked, totals.marked],
    );
  }
  if (totals.extra > 0) summaryRows.push([s.hifzSummaryStrengthened, totals.extra]);
  summaryRows.push([s.hifzSummaryMinutes, minutes]);

  return (
    <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 14 }}
      >
        <Text
          dir={dir}
          align="center"
          style={{ fontFamily: "NotoSerif_700Bold", fontSize: 24 }}
          className="text-charcoal dark:text-neutral-100"
        >
          {drillsOnly ? s.hifzDrillSummaryTitle : s.hifzSummaryTitle}
        </Text>
        <Card elevation="low" className="w-full max-w-sm px-5 py-4" style={{ gap: 10 }}>
          {summaryRows.map(([label, value]) => (
            <MirroredRow key={label} dir={dir} className="items-center justify-between">
              <Text dir={dir} variant="muted">
                {label}
              </Text>
              <Text
                dir={dir}
                style={{ fontFamily: value === 0 ? "Manrope_400Regular" : "Manrope_700Bold", fontSize: 17 }}
                className={value === 0 ? "text-warm-600 dark:text-neutral-400" : "text-charcoal dark:text-neutral-100"}
              >
                {formatNumber(value, uiLanguage)}
              </Text>
            </MirroredRow>
          ))}
          {monthlyCheck && totals.pages > 0 ? (
            <Text dir={dir} variant="body-sm">
              {interpolate(s.hifzMonthlyResult, {
                clean: formatNumber(totals.clean, uiLanguage),
                total: formatNumber(totals.pages, uiLanguage),
              })}
            </Text>
          ) : null}
          {!monthlyCheck && planProgress && planProgress.total > 0 ? (
            <Text dir={dir} variant="caption">
              {interpolate(s.hifzSummaryPlan, {
                done: formatNumber(planProgress.done, uiLanguage),
                total: formatNumber(planProgress.total, uiLanguage),
              })}
            </Text>
          ) : null}
        </Card>
        {habitResult && totals.pages + totals.extra > 0 ? (
          <LazySessionHabitCards input={habitResult} db={db} language={uiLanguage} isDark={isDark} s={s} />
        ) : null}
        <SessionNextStep
          state={nextStep}
          commitment={habitResult && showsCommitment(habitResult) ? commitLabel : null}
          onContinue={onContinue}
          onStudyMore={onStudyMore}
          onDone={onDone}
          language={uiLanguage}
          s={s}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

export function ReviewSeamDrillView({
  item,
  drillShown,
  busy,
  error,
  dir,
  accentText,
  uiLanguage,
  fontSize,
  lineHeight,
  s,
  onShow,
  onResult,
}: {
  item: Extract<QueueItem, { kind: "seam" }>;
  drillShown: boolean;
  busy: boolean;
  error: string | null;
  dir: "ltr" | "rtl";
  accentText: string;
  uiLanguage: UILanguage;
  fontSize: number;
  lineHeight: number;
  s: UIStrings;
  onShow: () => void;
  onResult: (clean: boolean) => void;
}) {
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 16, alignItems: "center" }}>
      <View className="rounded-full px-3 py-1 bg-primary-accent/10 dark:bg-primary-bright/15">
        <Text style={{ fontFamily: "Manrope_600SemiBold", fontSize: 11, color: accentText }}>
          {s.hifzStrengthenChip}
        </Text>
      </View>
      <Text dir={dir} align="center" variant="title-md">
        {interpolate(s.hifzSeamDrillTitle, { n: formatNumber(item.page + 1, uiLanguage) })}
      </Text>
      <Text dir={dir} align="center" variant="body">
        {interpolate(s.hifzSeamDrillPrompt, {
          page: formatNumber(item.page, uiLanguage),
          next: formatNumber(item.page + 1, uiLanguage),
        })}
      </Text>
      {item.prompt ? (
        <Card elevation="low" className="w-full p-5">
          <Qcf2AyahText
            textQcf2={item.prompt.qcf2}
            textUthmani={item.prompt.uthmani}
            v2Page={item.prompt.page}
            fontSize={fontSize}
            lineHeight={lineHeight}
          />
        </Card>
      ) : null}
      {drillShown && item.answer ? (
        <Card elevation="low" className="w-full p-5 border border-primary-accent/30 dark:border-primary-bright/30">
          <Qcf2AyahText
            textQcf2={item.answer.qcf2}
            textUthmani={item.answer.uthmani}
            v2Page={item.answer.page}
            fontSize={fontSize}
            lineHeight={lineHeight}
          />
        </Card>
      ) : null}
      <HifzAlertText message={error} dir={dir} />
      {!drillShown ? (
        <Button className="w-full max-w-sm" label={s.hifzSeamShow} onPress={onShow} />
      ) : (
        <View className="w-full max-w-sm" style={{ gap: 10 }}>
          <Button label={s.hifzSeamClean} onPress={() => onResult(true)} disabled={busy} />
          <Button
            variant="outline"
            className={HIFZ_OUTLINE_BORDER}
            label={s.hifzSeamStumbled}
            onPress={() => onResult(false)}
            disabled={busy}
          />
        </View>
      )}
    </ScrollView>
  );
}

export function ReviewMistakeDrillView({
  item,
  drillShown,
  busy,
  error,
  dir,
  isRTL,
  fontSize,
  lineHeight,
  s,
  onShow,
  onResult,
}: {
  item: Extract<QueueItem, { kind: "drill" }>;
  drillShown: boolean;
  busy: boolean;
  error: string | null;
  dir: "ltr" | "rtl";
  isRTL: boolean;
  fontSize: number;
  lineHeight: number;
  s: UIStrings;
  onShow: () => void;
  onResult: (outcome: "clean" | "again" | "not_a_mistake") => void;
}) {
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 16, alignItems: "center" }}>
      <Text dir={dir} variant="title-md">
        {s.hifzDrillTitle}
      </Text>
      <Text dir={dir} align="center" variant="body">
        {interpolate(s.hifzDrillPrompt, { ref: formatAyahRef(isRTL, item.item.surah, item.item.ayah ?? 1) })}
      </Text>
      <Text dir={dir} align="center" variant="caption">
        {errorTypeLabel(item.item.type, s)}
      </Text>
      {drillShown && item.text ? (
        <Card elevation="low" className="w-full p-5">
          <Qcf2AyahText
            textQcf2={item.text.qcf2}
            textUthmani={item.text.uthmani}
            v2Page={item.text.page}
            fontSize={fontSize}
            lineHeight={lineHeight}
          />
        </Card>
      ) : null}
      <HifzAlertText message={error} dir={dir} />
      {!drillShown ? (
        <Button className="w-full max-w-sm" label={s.hifzDrillShow} onPress={onShow} />
      ) : (
        <View className="w-full max-w-sm" style={{ gap: 10 }}>
          <Button label={s.hifzDrillClean} onPress={() => onResult("clean")} disabled={busy} />
          <Button
            variant="outline"
            className={HIFZ_OUTLINE_BORDER}
            label={s.hifzDrillAgain}
            onPress={() => onResult("again")}
            disabled={busy}
          />
          <Button variant="ghost" label={s.hifzDrillDismiss} onPress={() => onResult("not_a_mistake")} disabled={busy} />
        </View>
      )}
    </ScrollView>
  );
}

export function ReviewClozeDrillView({
  item,
  pageData,
  reveal,
  lineNumbers,
  clozeWord,
  surahNames,
  pageWidth,
  wordLabel,
  busy,
  error,
  dir,
  isRTL,
  isDark,
  accentText,
  s,
  onShowAll,
  onClean,
  onAgain,
}: {
  item: Extract<QueueItem, { kind: "cloze" }>;
  pageData: PageData | null;
  reveal: RevealState;
  lineNumbers: ReadonlySet<number> | null;
  clozeWord: Readonly<{ surah: number; ayah: number; wordPos: number }> | null;
  surahNames: ReadonlyMap<number, string>;
  pageWidth: number;
  wordLabel: (token: PageToken) => string;
  busy: boolean;
  error: string | null;
  dir: "ltr" | "rtl";
  isRTL: boolean;
  isDark: boolean;
  accentText: string;
  s: UIStrings;
  onShowAll: () => void;
  onClean: () => void;
  onAgain: () => void;
}) {
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 16, alignItems: "center" }}>
      <View className="rounded-full px-3 py-1 bg-primary-accent/10 dark:bg-primary-bright/15">
        <Text style={{ fontFamily: "Manrope_600SemiBold", fontSize: 11, color: accentText }}>
          {s.hifzStrengthenChip}
        </Text>
      </View>
      <Text dir={dir} align="center" variant="title-md">
        {s.hifzClozeTitle}
      </Text>
      <Text dir={dir} align="center" variant="body">
        {interpolate(s.hifzClozePrompt, { ref: formatAyahRef(isRTL, item.surah, item.ayah) })}
      </Text>
      <Card elevation="low" className="py-4 rounded-3xl" style={{ width: pageWidth - 16 }}>
        {pageData ? (
          <RecitationPage
            page={pageData}
            level={0}
            reveal={reveal}
            lineNumbers={lineNumbers}
            cloze={clozeWord}
            surahNames={surahNames}
            isDark={isDark}
            width={pageWidth - 16}
            wordLabel={wordLabel}
          />
        ) : (
          <Skeleton isDark={isDark} width="100%" height={120} borderRadius={16} />
        )}
      </Card>
      <HifzAlertText message={error} dir={dir} />
      {!reveal.all ? (
        <Button className="w-full max-w-sm" label={s.hifzDrillShow} onPress={onShowAll} disabled={!pageData} />
      ) : (
        <View className="w-full max-w-sm" style={{ gap: 10 }}>
          <Button label={s.hifzDrillClean} onPress={onClean} disabled={busy} />
          <Button variant="outline" className={HIFZ_OUTLINE_BORDER} label={s.hifzDrillAgain} onPress={onAgain} disabled={busy} />
        </View>
      )}
    </ScrollView>
  );
}

export function ReviewSeamCheckCard({
  seamPage,
  seamShown,
  seamText,
  selectedClean,
  pageWidth,
  dir,
  uiLanguage,
  fontSize,
  lineHeight,
  s,
  onLayout,
  onShowSeam,
  onSelectClean,
}: {
  seamPage: number;
  seamShown: boolean;
  seamText: AyahText | null;
  selectedClean: boolean | null;
  pageWidth: number;
  dir: "ltr" | "rtl";
  uiLanguage: UILanguage;
  fontSize: number;
  lineHeight: number;
  s: UIStrings;
  onLayout: () => void;
  onShowSeam: () => void;
  onSelectClean: (clean: boolean) => void;
}) {
  return (
    <Card elevation="low" className="mt-3 px-5 py-4 rounded-3xl" style={{ width: pageWidth - 16, gap: 10 }} onLayout={onLayout}>
      <View style={{ gap: 2 }}>
        <Text dir={dir} variant="title-sm">
          {interpolate(s.hifzSeamTitle, { n: formatNumber(seamPage, uiLanguage) })}
        </Text>
        <Text dir={dir} variant="caption">
          {s.hifzSeamPrompt}
        </Text>
      </View>
      {seamShown && seamText ? (
        <Qcf2AyahText
          textQcf2={seamText.qcf2}
          textUthmani={seamText.uthmani}
          v2Page={seamText.page}
          fontSize={fontSize}
          lineHeight={lineHeight}
        />
      ) : (
        <Button
          variant="outline"
          className="h-11 bg-surface-high dark:bg-surface-dark-high"
          label={s.hifzSeamShow}
          onPress={onShowSeam}
          disabled={!seamText}
        />
      )}
      <MirroredRow dir={dir} className="gap-2">
        {([true, false] as const).map((clean) => {
          const selected = selectedClean === clean;
          return (
            <Pressable
              key={String(clean)}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled: !seamText }}
              disabled={!seamText}
              onPress={() => onSelectClean(clean)}
              className={`flex-1 min-h-[44px] items-center justify-center rounded-full px-3 ${selected ? "bg-primary-accent/15 dark:bg-primary-bright/15" : "bg-surface-high dark:bg-surface-dark-high"}`}
            >
              <Text
                style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}
                className={selected ? "text-primary-muted dark:text-primary-bright" : "text-charcoal dark:text-neutral-300"}
              >
                {clean ? s.hifzSeamClean : s.hifzSeamStumbled}
              </Text>
            </Pressable>
          );
        })}
      </MirroredRow>
    </Card>
  );
}

export function ReviewPageActionBar({
  phase,
  itemKind,
  level,
  slips,
  marksCount,
  inHalves,
  part,
  hasHalves,
  gradeCap,
  proposal,
  policyPreviews,
  hasPageData,
  busy,
  error,
  pageWidth,
  dir,
  isDark,
  uiLanguage,
  accent,
  accentText,
  muted,
  s,
  onPeek,
  onShowMe,
  onAddSlip,
  onNextLine,
  onDone,
  onSkip,
  onSalah,
  onNextHalf,
  onGrade,
}: {
  phase: "recite" | "check";
  itemKind: "page" | "half";
  level: SupportLevel;
  slips: number;
  marksCount: number;
  inHalves: boolean;
  part: Half;
  hasHalves: boolean;
  gradeCap: number;
  proposal: Grade | 0;
  policyPreviews: Record<number, string>;
  hasPageData: boolean;
  busy: boolean;
  error: string | null;
  pageWidth: number;
  dir: "ltr" | "rtl";
  isDark: boolean;
  uiLanguage: UILanguage;
  accent: string;
  accentText: string;
  muted: string;
  s: UIStrings;
  onPeek: () => void;
  onShowMe: () => void;
  onAddSlip: () => void;
  onNextLine: () => void;
  onDone: () => void;
  onSkip: () => void;
  onSalah: () => void;
  onNextHalf: () => void;
  onGrade: (rating: Grade) => void;
}) {
  return (
    <View className="px-2 pt-3 pb-4 border-t border-surface-high dark:border-surface-dark-high items-center">
      <View style={{ width: "100%", maxWidth: pageWidth - 16, gap: 10 }}>
        <HifzAlertText message={error} dir={dir} />
        {phase === "recite" ? (
          <>
            {isGradable(level) ? (
              <MirroredRow dir={dir} className="gap-2">
                {(
                  [
                    {
                      key: "peek",
                      Icon: Eye,
                      onPress: onPeek,
                      label: s.hifzPeek,
                      accessibilityHint: s.hifzPeekHint,
                    },
                    {
                      key: "showMe",
                      Icon: ScanText,
                      onPress: onShowMe,
                      label: s.hifzShowMe,
                      accessibilityHint: s.hifzShowMeHint,
                    },
                    {
                      key: "slip",
                      Icon: Plus,
                      onPress: onAddSlip,
                      label: slips > 0 ? `${s.hifzSlip} (${formatNumber(slips, uiLanguage)})` : s.hifzSlip,
                      accessibilityLabel: `${s.hifzSlipHint}. ${interpolate(s.hifzSlipCount, { n: slips })}`,
                    },
                  ] as const
                ).map(({ key, Icon, onPress, label, ...a11y }) => (
                  <Button key={key} className={HELPER_BUTTON} variant="outline" size="sm" onPress={onPress} {...a11y}>
                    <Icon size={15} color={muted} />
                    <Text
                      style={manropeStyle(13, "semibold")}
                      className="flex-shrink text-charcoal dark:text-neutral-200"
                      numberOfLines={1}
                    >
                      {label}
                    </Text>
                  </Button>
                ))}
              </MirroredRow>
            ) : null}
            {isGradable(level) && level === 2 ? (
              <>
                <Button label={s.hifzNextLine} onPress={onNextLine} disabled={!hasPageData} />
                <Button
                  variant="outline"
                  className={HIFZ_OUTLINE_BORDER}
                  label={s.hifzDone}
                  onPress={onDone}
                  disabled={!hasPageData}
                />
              </>
            ) : isGradable(level) ? (
              <Button label={s.hifzDone} onPress={onDone} disabled={!hasPageData} />
            ) : (
              <Button label={inHalves && part === "a" ? s.hifzNextHalf : s.hifzMemorizeNext} onPress={onSkip} disabled={busy} />
            )}
            {itemKind === "page" && (!inHalves || part === "a") ? (
              <Pressable
                accessibilityRole="button"
                accessibilityHint={s.hifzReciteInSalahHint}
                onPress={onSalah}
                disabled={busy}
                className="min-h-[44px] items-center justify-center"
              >
                <MirroredRow dir={dir} className="items-center gap-1.5">
                  <Moon size={14} color={accent} />
                  <Text style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13, color: accentText }}>
                    {s.hifzReciteInSalah}
                  </Text>
                </MirroredRow>
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            {marksCount > 0 ? (
              <Text dir={dir} variant="caption">
                {interpolate(s.hifzErrorsCount, { n: formatNumber(marksCount, uiLanguage) })}
              </Text>
            ) : null}
            {inHalves && part === "a" ? (
              <Button label={s.hifzNextHalf} onPress={onNextHalf} disabled={busy} />
            ) : hasHalves && gradeCap === 0 ? (
              <>
                <Text dir={dir} variant="caption">
                  {s.hifzHalfNotGraded}
                </Text>
                <Button label={s.hifzMemorizeNext} onPress={onSkip} disabled={busy} />
              </>
            ) : (
              <GradingButtons
                onGrade={onGrade}
                previews={policyPreviews}
                isDark={isDark}
                s={s}
                disabled={busy}
                proposed={proposal === 0 ? null : proposal}
                maxRating={(gradeCap === 0 ? Rating.Easy : gradeCap) as Grade}
                dir={dir}
              />
            )}
          </>
        )}
      </View>
    </View>
  );
}

export function ReviewReciteLevelControls({
  level,
  listener,
  firstHalfUngraded,
  cap,
  inHalves,
  dir,
  s,
  onSelectLevel,
  onToggleListener,
}: {
  level: SupportLevel;
  listener: boolean;
  firstHalfUngraded: boolean;
  cap: number;
  inHalves: boolean;
  dir: "ltr" | "rtl";
  s: UIStrings;
  onSelectLevel: (level: SupportLevel) => void;
  onToggleListener: (value: boolean) => void;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text dir={dir} variant="label-md">
        {s.hifzLevelLabel}
      </Text>
      <MirroredRow dir={dir} className="flex-wrap gap-1.5" accessibilityRole="radiogroup">
        {SUPPORT_LEVELS.slice()
          .reverse()
          .map((item) => {
            const selected = level === item;
            return (
              <Pressable
                key={item}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                onPress={() => onSelectLevel(item)}
                className={`min-h-[44px] justify-center rounded-full px-3.5 ${selected ? "bg-primary-accent/15 dark:bg-primary-bright/15" : "bg-surface-low dark:bg-surface-dark-low"}`}
              >
                <Text
                  style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}
                  className={selected ? "text-primary-muted dark:text-primary-bright" : "text-charcoal dark:text-neutral-300"}
                >
                  {levelLabel(item, s)}
                </Text>
              </Pressable>
            );
          })}
      </MirroredRow>
      <MirroredRow dir={dir} className="mt-1 items-center justify-between gap-3">
        <View className="flex-1">
          <Text
            dir={dir}
            style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}
            className="text-charcoal dark:text-neutral-200"
          >
            {s.hifzListenerMode}
          </Text>
          {listener ? (
            <Text dir={dir} variant="caption">
              {s.hifzListenerModeHint}
            </Text>
          ) : null}
        </View>
        <Switch accessibilityLabel={s.hifzListenerMode} value={listener} onValueChange={onToggleListener} />
      </MirroredRow>
      <Text dir={dir} variant="caption">
        {firstHalfUngraded
          ? s.hifzHalfNotGraded
          : !isGradable(level)
            ? s.hifzLevelNotGraded
            : level === 3
              ? s.hifzSwipeHint
              : cap < Rating.Easy
                ? interpolate(s.hifzLevelCap, { grade: gradeLabel(cap, s) })
                : inHalves
                  ? s.hifzRecitePromptHalf
                  : s.hifzRecitePrompt}
      </Text>
    </View>
  );
}
