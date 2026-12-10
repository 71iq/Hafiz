import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, View, Text, Pressable, TextInput } from "react-native";
import { BookmarkPlus, Check, Pencil, Save, Trash2 } from "lucide-react-native";
import { useDatabase } from "@/lib/database/provider";
import {
  deleteUserWordMeaning,
  fetchWordTranslation,
  fetchWordMeaningAr,
  upsertUserWordMeaning,
  type WordMeaningArRow,
} from "@/lib/word/queries";
import { useSettings } from "@/lib/settings/context";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DiscardChangesDialog, isEditableTextDirty, useDiscardGuard } from "@/components/ui/DiscardChangesDialog";
import { addMeaningCard, fetchMeaningCardDue, isMeaningCardSaved } from "@/lib/fsrs/queries";
import { isAchievementUnlocked } from "@/lib/achievements/queries";
import { formatDays } from "@/lib/i18n/count";
import { manropeStyle } from "@/lib/ui/direction";
import { useDelayedLoading } from "./use-delayed-loading";
import { WordTabEmpty, WordTabLoading } from "./word-tab-state";

const DAY_MS = 24 * 60 * 60 * 1000;

type Props = {
  surah: number;
  ayah: number;
  wordPos: number;
  arMeaning: WordMeaningArRow | null | undefined;
  onMeaningChange: (row: WordMeaningArRow) => void;
};

type EnglishMeaning = {
  wordArabic: string | null;
  translationEn: string | null;
  transliteration: string | null;
};

export function MeaningTab({ surah, ayah, wordPos, arMeaning, onMeaningChange }: Props) {
  const db = useDatabase();
  const s = useStrings();
  const { uiLanguage, isRTL, isDark, themeColors } = useSettings();
  const isArabicMode = uiLanguage === "ar";

  const [enData, setEnData] = useState<EnglishMeaning | null>(null);
  const wordArabic = arMeaning?.word ?? enData?.wordArabic ?? null;
  const [customMeaningDraft, setCustomMeaningDraft] = useState("");
  const [customMeaningSaving, setCustomMeaningSaving] = useState(false);
  const [customMeaningError, setCustomMeaningError] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  // Each loaded word is one generation; a save or delete that settles after a switch is ignored.
  const generation = useRef(0);
  const [loading, setLoading] = useState(true);
  const [savedToVocab, setSavedToVocab] = useState(false);
  const [savingToVocab, setSavingToVocab] = useState(false);
  const [saveError, setSaveError] = useState(false);
  // Read only: shows when the saved word comes up next, without creating or rescheduling a card.
  const [reviewDue, setReviewDue] = useState<string | null>(null);
  // The first saved word also makes the Vocabulary Review deck appear on Home; say where it went.
  const [firstVocabWord, setFirstVocabWord] = useState(false);
  const pending = loading || (isArabicMode && arMeaning === undefined);
  const showLoading = useDelayedLoading(pending);

  useEffect(() => {
    let cancelled = false;
    setSaveError(false);
    setSavingToVocab(false);
    setReviewDue(null);
    setFirstVocabWord(false);
    isMeaningCardSaved(db, surah, ayah, wordPos)
      .then(async (saved) => {
        if (cancelled) return;
        setSavedToVocab(saved);
        if (!saved) return;
        const due = await fetchMeaningCardDue(db, surah, ayah, wordPos);
        if (!cancelled) setReviewDue(due);
      })
      .catch(() => {
        if (!cancelled) setSavedToVocab(false);
      });
    return () => {
      cancelled = true;
    };
  }, [db, surah, ayah, wordPos]);

  const saveToVocab = async () => {
    if (savedToVocab || savingToVocab) return;
    setSavingToVocab(true);
    setSaveError(false);
    try {
      // The first saved word is told apart by its badge, not by an empty deck: daily study fills the
      // deck with generated words (SPEC 3.6).
      let firstSave = false;
      try {
        firstSave = !(await isAchievementUnlocked(db, "first_vocab_saved"));
      } catch {
        // Only the notice depends on this read; the save goes ahead without it.
      }
      const { created } = await addMeaningCard(db, surah, ayah, wordPos);
      setSavedToVocab(true);
      setFirstVocabWord(created && firstSave);
      fetchMeaningCardDue(db, surah, ayah, wordPos)
        .then(setReviewDue)
        .catch(() => undefined);
    } catch (e) {
      console.warn("[MeaningTab] saveToVocab failed:", e);
      setSaveError(true);
    } finally {
      setSavingToVocab(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    generation.current += 1;
    setLoading(true);
    setCustomMeaningDraft("");
    setCustomMeaningSaving(false);
    setCustomMeaningError(false);
    setEditingCustom(false);
    setDeleteOpen(false);
    setDeleting(false);
    setDeleteError(false);
    setEnData(null);
    fetchWordTranslation(db, surah, ayah, wordPos)
      .then((wt) => {
        if (cancelled) return;
        setEnData({
          wordArabic: wt?.word_arabic ?? null,
          translationEn: wt?.translation_en ?? null,
          transliteration: wt?.transliteration ?? null,
        });
      })
      .catch((error) => console.warn("[MeaningTab] Could not read the word translation:", error))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      generation.current += 1;
    };
  }, [db, surah, ayah, wordPos, isArabicMode]);

  const saveCustomMeaning = async () => {
    const meaning = customMeaningDraft.trim();
    if (!meaning || customMeaningSaving) return;
    const own = generation.current;
    setCustomMeaningSaving(true);
    setCustomMeaningError(false);
    try {
      await upsertUserWordMeaning(db, {
        surah,
        ayah,
        wordPos,
        word: wordArabic,
        meaning,
      });
      // Reload so the shown row carries its real provenance and original created_at.
      const saved = await fetchWordMeaningAr(db, surah, ayah, wordPos).catch(() => null);
      onMeaningChange(
        saved?.meaning
          ? saved
          : { surah, ayah, word_pos: wordPos, word: wordArabic, meaning, source: "custom", custom_created_at: null },
      );
      if (generation.current !== own) return;
      setCustomMeaningDraft("");
      setEditingCustom(false);
    } catch (e) {
      if (generation.current !== own) return;
      console.warn("[MeaningTab] saveCustomMeaning failed:", e);
      setCustomMeaningError(true);
    } finally {
      if (generation.current === own) setCustomMeaningSaving(false);
    }
  };

  const customShown = arMeaning?.source === "custom" ? arMeaning : null;
  const editDirty = editingCustom && isEditableTextDirty(customMeaningDraft, customShown?.meaning);
  const discardGuard = useDiscardGuard(editDirty);

  const startEditingCustom = () => {
    if (!customShown?.meaning) return;
    setCustomMeaningDraft(customShown.meaning);
    setCustomMeaningError(false);
    setEditingCustom(true);
  };

  const cancelEditingCustom = () =>
    discardGuard.guard(() => {
      setEditingCustom(false);
      setCustomMeaningDraft("");
      setCustomMeaningError(false);
    });

  const confirmDeleteCustom = async () => {
    const shown = customShown;
    if (!shown?.meaning || !shown.custom_created_at || deleting) return;
    const own = generation.current;
    setDeleting(true);
    setDeleteError(false);
    try {
      const outcome = await deleteUserWordMeaning(db, {
        surah,
        ayah,
        wordPos,
        meaning: shown.meaning,
        createdAt: shown.custom_created_at,
      });
      if (outcome === "deleted") {
        onMeaningChange({ ...shown, meaning: null, source: null, custom_created_at: null });
        if (generation.current === own) setDeleteOpen(false);
        return;
      }
      // The row changed since it was shown: keep the dialog's error and show the current meaning.
      if (generation.current === own) setDeleteError(true);
      const current = await fetchWordMeaningAr(db, surah, ayah, wordPos).catch(() => null);
      if (current) onMeaningChange(current);
    } catch (e) {
      if (generation.current !== own) return;
      console.warn("[MeaningTab] deleteCustomMeaning failed:", e);
      setDeleteError(true);
    } finally {
      if (generation.current === own) setDeleting(false);
    }
  };

  if (pending) return <WordTabLoading show={showLoading} label={s.loading} />;

  const reviewNote = (() => {
    if (!savedToVocab || !reviewDue) return null;
    const dueAt = Date.parse(reviewDue);
    if (!Number.isFinite(dueAt)) return null;
    const days = Math.ceil((dueAt - Date.now()) / DAY_MS);
    return days <= 0
      ? s.wordMeaningDueNow
      : interpolate(s.wordMeaningNextReview, { duration: formatDays(days, isArabicMode ? "ar" : "en") });
  })();

  const vocabFooter = (
    <>
      <MeaningPillButton
        onPress={saveToVocab}
        disabled={savedToVocab || savingToVocab}
        busy={savingToVocab}
        label={savedToVocab ? s.addedToVocab : savingToVocab ? s.addingToVocab : s.addToVocab}
        alignSelf
        className={`mt-4 px-4 py-2 ${savedToVocab ? "bg-primary-accent/10 dark:bg-primary-bright/10" : "bg-surface-high dark:bg-surface-dark-high"}`}
        textClassName="text-primary-accent dark:text-primary-bright"
        opacity={savedToVocab ? 0.8 : savingToVocab ? 0.7 : 1}
        icon={
          savingToVocab ? (
            <ActivityIndicator size="small" color="#0d9488" />
          ) : savedToVocab ? (
            <Check size={14} color="#0d9488" />
          ) : (
            <BookmarkPlus size={14} color="#0d9488" />
          )
        }
      />
      {saveError && <StatusLine tone="error" label={s.addToVocabFailed} />}
      {firstVocabWord ? <StatusLine label={s.homeVocabAdded} /> : null}
      {reviewNote ? <StatusLine label={reviewNote} /> : null}
    </>
  );

  const renderMeaningInput = (extraClassName: string, opts?: { accessibilityLabel?: string; autoFocus?: boolean }) => (
    <TextInput
      value={customMeaningDraft}
      onChangeText={setCustomMeaningDraft}
      placeholder={s.customWordMeaningPlaceholder}
      placeholderTextColor={isDark ? "#737373" : themeColors.surfaceDim}
      accessibilityLabel={opts?.accessibilityLabel}
      multiline
      autoFocus={opts?.autoFocus}
      className={`${extraClassName} min-h-[92px] rounded-2xl bg-surface dark:bg-surface-dark px-4 py-3 text-charcoal dark:text-neutral-100`}
      style={[manropeStyle(15, "regular", { dir: "rtl", lineHeight: 24 }), { textAlignVertical: "top" }]}
    />
  );

  const renderSaveButton = (disabled: boolean, label: string) => (
    <MeaningPillButton
      busy={customMeaningSaving}
      disabled={disabled || customMeaningSaving}
      onPress={saveCustomMeaning}
      label={customMeaningSaving ? s.customWordMeaningSaving : label}
      alignSelf
      className="mt-3 px-4 py-2 bg-primary-accent dark:bg-primary-bright"
      textClassName="text-white"
      opacity={disabled ? 0.45 : customMeaningSaving ? 0.7 : 1}
      icon={customMeaningSaving ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Save size={14} color="#FFFFFF" />}
    />
  );

  if (isArabicMode) {
    const arWord = arMeaning?.meaning ? arMeaning.word : wordArabic;
    return (
      <View className="py-4 px-1">
        {arWord ? (
          <Text
            className="text-2xl text-charcoal dark:text-neutral-100 mb-3"
            style={{ writingDirection: "rtl", textAlign: "right", fontWeight: "600" }}
          >
            {arWord}
          </Text>
        ) : null}
        {!arMeaning?.meaning ? (
          <>
            <Text
              className="text-warm-500 dark:text-neutral-400 text-sm"
              style={manropeStyle(14, "medium", { dir: "rtl", lineHeight: 22 })}
            >
              {s.noWordMeaningFallback}
            </Text>
            {renderMeaningInput("mt-4")}
            <StatusLine dir="rtl" label={s.wordMeaningPrivate} />
            {renderSaveButton(!customMeaningDraft.trim(), customMeaningError ? s.wordMeaningRetry : s.saveCustomWordMeaning)}
            {customMeaningError && <StatusLine tone="error" label={s.customWordMeaningFailed} />}
          </>
        ) : (
          <>
            {customShown ? (
              <Text className="mb-1 text-xs text-warm-500 dark:text-neutral-400" style={manropeStyle(12, "semibold", { dir: "rtl" })}>
                {s.customWordMeaningYours}
              </Text>
            ) : null}
            {customShown && editingCustom ? (
              <>
                {renderMeaningInput("", { accessibilityLabel: s.customWordMeaningEditLabel, autoFocus: true })}
                <View className={`mt-1 flex-wrap items-center gap-2 ${isRTL ? "self-end flex-row-reverse" : "self-start flex-row"}`}>
                  {renderSaveButton(!customMeaningDraft.trim() || !editDirty, s.saveCustomWordMeaning)}
                  <MeaningPillButton
                    label={s.customWordMeaningCancelEdit}
                    onPress={cancelEditingCustom}
                    disabled={customMeaningSaving}
                    className="mt-3 min-h-11 bg-surface-high px-4 dark:bg-surface-dark-high"
                    textClassName="text-charcoal dark:text-neutral-200"
                    opacity={customMeaningSaving ? 0.45 : 1}
                  />
                </View>
                {customMeaningError && <StatusLine tone="error" label={s.customWordMeaningFailed} />}
                <DiscardChangesDialog {...discardGuard.dialogProps} />
              </>
            ) : (
              <Text className="text-base text-charcoal dark:text-neutral-200 leading-8" style={{ writingDirection: "rtl", textAlign: "right" }}>
                {arMeaning.meaning}
              </Text>
            )}
            {customShown && !editingCustom ? (
              <View className={`mt-2 flex-wrap items-center gap-2 ${isRTL ? "self-end flex-row-reverse" : "self-start flex-row"}`}>
                <MeaningPillButton
                  label={s.customWordMeaningEdit}
                  accessibilityLabel={s.customWordMeaningEditLabel}
                  icon={<Pencil size={14} color={isDark ? "#d4d4d4" : "#5c4a3a"} />}
                  onPress={startEditingCustom}
                  className="mt-3 min-h-11 bg-surface-high px-4 dark:bg-surface-dark-high"
                  textClassName="text-charcoal dark:text-neutral-200"
                />
                {customShown.custom_created_at ? (
                  <MeaningPillButton
                    label={s.customWordMeaningDelete}
                    accessibilityLabel={s.customWordMeaningDeleteLabel}
                    icon={<Trash2 size={14} color={isDark ? "#f87171" : "#dc2626"} />}
                    onPress={() => {
                      setDeleteError(false);
                      setDeleteOpen(true);
                    }}
                    className="mt-3 min-h-11 bg-surface-high px-4 dark:bg-surface-dark-high"
                    textClassName="text-red-600 dark:text-red-400"
                  />
                ) : null}
              </View>
            ) : null}
            <ConfirmDialog
              visible={deleteOpen && !!customShown}
              title={s.customWordMeaningDeleteTitle}
              message={
                arMeaning.word
                  ? interpolate(s.customWordMeaningDeleteMessage, { word: arMeaning.word })
                  : s.customWordMeaningDeleteMessageNoWord
              }
              cancelLabel={s.customWordMeaningCancelEdit}
              confirmLabel={deleting ? s.customWordMeaningDeleting : s.customWordMeaningDelete}
              destructive
              confirmLoading={deleting}
              error={deleteError ? s.customWordMeaningDeleteFailed : null}
              isDark={isDark}
              isRTL={isRTL}
              onCancel={() => setDeleteOpen(false)}
              onConfirm={confirmDeleteCustom}
            />
            {arMeaning.source === "bundled" ? <StatusLine dir="rtl" label={s.wordMeaningSource} /> : null}
            {vocabFooter}
          </>
        )}
      </View>
    );
  }

  if (!enData || (!enData.wordArabic && !enData.translationEn)) {
    return <WordTabEmpty label={s.noMeaningData} />;
  }

  return (
    <View className="py-4 px-1">
      {enData.wordArabic && (
        <View className="mb-4 items-center">
          <Text className="text-3xl text-charcoal dark:text-neutral-100 font-semibold" style={{ writingDirection: "rtl" }}>
            {enData.wordArabic}
          </Text>
          {enData.transliteration && (
            <Text className="text-sm text-warm-400 dark:text-neutral-500 mt-1 italic">{enData.transliteration}</Text>
          )}
        </View>
      )}
      {enData.translationEn && (
        <Text className="text-lg text-charcoal dark:text-neutral-100" style={manropeStyle(18, "semibold", { lineHeight: 28 })}>
          {enData.translationEn}
        </Text>
      )}
      {vocabFooter}
    </View>
  );
}

function MeaningPillButton({
  label,
  accessibilityLabel,
  icon,
  onPress,
  disabled = false,
  busy = false,
  alignSelf = false,
  className,
  textClassName,
  opacity = 1,
}: {
  label: string;
  accessibilityLabel?: string;
  icon?: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  alignSelf?: boolean;
  className: string;
  textClassName: string;
  opacity?: number;
}) {
  const { isRTL } = useSettings();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={busy ? undefined : { disabled }}
      aria-busy={busy || undefined}
      className={`items-center gap-2 rounded-full ${alignSelf ? (isRTL ? "self-end " : "self-start ") : ""}${
        isRTL ? "flex-row-reverse" : "flex-row"
      } ${className}`}
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }], opacity })}
    >
      {icon}
      <Text className={textClassName} style={manropeStyle(13, "semibold")}>
        {label}
      </Text>
    </Pressable>
  );
}

function StatusLine({ label, tone = "muted", dir }: { label: string; tone?: "muted" | "error"; dir?: "rtl" | "ltr" }) {
  const { isRTL } = useSettings();
  const rtl = dir ? dir === "rtl" : isRTL;
  return (
    <Text
      className={`mt-2 ${tone === "error" ? "text-xs text-red-600 dark:text-red-400" : "text-warm-500 dark:text-neutral-400"} ${
        rtl ? "self-end text-right" : "self-start text-left"
      }`}
      style={manropeStyle(12, "medium", tone === "muted" ? { dir: rtl, lineHeight: 18 } : undefined)}
    >
      {label}
    </Text>
  );
}
