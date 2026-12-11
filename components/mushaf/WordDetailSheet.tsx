import { resolvePageFontStyle } from "@/lib/fonts/page-style";
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { View, Text, Pressable, ScrollView, Platform, useWindowDimensions } from "react-native";
import * as Clipboard from "@/lib/clipboard";
import { formatAyahRef } from "@/lib/arabic";
import { BookOpen, ChevronLeft, ChevronRight } from "lucide-react-native";
import { useWordInteraction, type WordRef } from "@/lib/word/context";
import { useSettings } from "@/lib/settings/context";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { formatNumber } from "@/lib/i18n/count";
import { useDatabase } from "@/lib/database/provider";
import { systemConfirmsCopy } from "@/lib/clipboard-feedback";
import { useOperationNotice } from "@/components/ui/OperationNoticeProvider";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { quranPageFontName, quranPageFontPaletteStyle } from "@/lib/fonts/loader";
import { useQuranPageFontReady } from "@/lib/fonts/use-quran-page-font";
import { useArabicWordMeaning } from "./word-tabs/use-arabic-word-meaning";
import { MeaningTab } from "./word-tabs/MeaningTab";
import { IrabTab } from "./word-tabs/IrabTab";
import { TasreefTab } from "./word-tabs/TasreefTab";
import { TajweedTab } from "./word-tabs/TajweedTab";
import { OccurrencesTab } from "./word-tabs/OccurrencesTab";
import { LazyAyahDetailModal } from "./LazyAyahDetailModal";
import { DetailTabRow } from "./DetailTabRow";
import { useDetailArrowKeys } from "./use-detail-arrow-keys";
import {
  fetchWordNeighbors,
  fetchWordQcf2Glyph,
  fetchReaderWordPositions,
  fetchWordRoot,
  fetchWordText,
  fetchWordTranslation,
} from "@/lib/word/queries";
import { manropeStyle, textStartStyle } from "@/lib/ui/direction";
import { useAsyncValue } from "@/lib/ui/use-async-load";

type TabKey = "meaning" | "irab" | "tajweed" | "tasreef" | "occurrences";
const WORD_HEADER_FONT_STYLE = "v4-tajweed";

type WordHeaderMeta = {
  wordText: string | null;
  qcf2Glyph: string | null;
  root: string | null;
  lemma: string | null;
  rootCount: number | null;
  translationEn: string | null;
  surahNameArabic: string | null;
  surahNameEnglish: string | null;
};

const EMPTY_META: WordHeaderMeta = {
  wordText: null,
  qcf2Glyph: null,
  root: null,
  lemma: null,
  rootCount: null,
  translationEn: null,
  surahNameArabic: null,
  surahNameEnglish: null,
};

export function WordDetailSheet() {
  const { detailWord, openDetail, closeDetail } = useWordInteraction();
  const { effectiveTheme, isDark, isRTL, uiLanguage, themeSurface } = useSettings();
  const { width, height } = useWindowDimensions();
  const s = useStrings();
  const db = useDatabase();
  const showNotice = useOperationNotice();
  const reduceMotion = useReducedMotionPreference();

  const [activeTab, setActiveTab] = useState<TabKey>("meaning");
  const [ayahModalOpen, setAyahModalOpen] = useState(false);
  const wordKey = detailWord ? `${detailWord.surah}:${detailWord.ayah}:${detailWord.wordPos}` : null;
  // SPEC 3.10: the reader names a word by its glyph; the word tables and saved cards by the word's
  // table position, which differs in the ayat that carry a mark glyph. Lookups and saves wait for it.
  const tableWord = useAsyncValue<{ word: WordRef; pos: number; unicodePos: number } | null>(
    wordKey,
    async () => {
      const positions = await fetchReaderWordPositions(
        db,
        detailWord!.surah,
        detailWord!.ayah,
        detailWord!.wordPos,
      ).catch(() => ({ table: detailWord!.wordPos, unicode: detailWord!.wordPos }));
      return { word: detailWord!, pos: positions.table, unicodePos: positions.unicode };
    },
    null,
  );
  const tablePos = tableWord && tableWord.word === detailWord ? tableWord.pos : null;
  const { meaning, updateMeaning } = useArabicWordMeaning(
    db,
    uiLanguage === "ar" && detailWord && tablePos !== null
      ? { surah: detailWord.surah, ayah: detailWord.ayah, wordPos: tablePos }
      : null,
  );
  const headerFontStyle = resolvePageFontStyle(WORD_HEADER_FONT_STYLE, isDark);
  const wordHeaderFontReady = useQuranPageFontReady(headerFontStyle, detailWord?.v2Page);
  const headerMeta = useAsyncValue<WordHeaderMeta>(
    detailWord && tablePos !== null ? `${wordKey}#${tablePos}` : null,
    async () => {
      const [wordText, qcf2Glyph, rootMeta, wordTranslation, surahRow] = await Promise.all([
        fetchWordText(db, detailWord!.surah, detailWord!.ayah, tablePos!),
        // The glyph keeps the reader's number: it draws what was tapped.
        fetchWordQcf2Glyph(db, detailWord!.surah, detailWord!.ayah, detailWord!.wordPos),
        fetchWordRoot(db, detailWord!.surah, detailWord!.ayah, tablePos!),
        fetchWordTranslation(db, detailWord!.surah, detailWord!.ayah, tablePos!),
        db.getFirstAsync<{ name_arabic: string; name_english: string }>(
          "SELECT name_arabic, name_english FROM surahs WHERE number = ?",
          [detailWord!.surah],
        ),
      ]);
      const rootCount = rootMeta?.root
        ? ((
            await db.getFirstAsync<{ count: number }>(
              "SELECT COUNT(*) as count FROM word_roots WHERE root = ?",
              [rootMeta.root],
            )
          )?.count ?? 0)
        : null;
      return {
        wordText,
        qcf2Glyph,
        root: rootMeta?.root ?? null,
        lemma: rootMeta?.lemma ?? null,
        rootCount,
        translationEn: wordTranslation?.translation_en ?? null,
        surahNameArabic: surahRow?.name_arabic ?? null,
        surahNameEnglish: surahRow?.name_english ?? null,
      };
    },
    EMPTY_META,
  );
  const neighbors = useAsyncValue<{ word: WordRef; previous: WordRef | null; next: WordRef | null } | null>(
    wordKey,
    async () => {
      const { previous, next } = await fetchWordNeighbors(db, detailWord!);
      return { word: detailWord!, previous, next };
    },
    null,
  );
  const adjacentWords = neighbors?.word === detailWord ? neighbors : null;
  const contentScrollRef = useRef<ScrollView>(null);
  const keyScopeRef = useRef<View>(null);

  // Every close path (close button, Back, Escape, backdrop, an occurrence or ayah jump that closes
  // the sheet from the reader) leaves no word open, so the next word always starts on Meaning.
  if (!detailWord && (activeTab !== "meaning" || ayahModalOpen)) {
    setActiveTab("meaning");
    setAyahModalOpen(false);
  }

  const isPhone = width < SIDEBAR_BREAKPOINT;
  const maxModalHeight = Math.min(height - (isPhone ? 12 : 48), isPhone ? height * 0.94 : 720);
  const headerFontFamily = detailWord ? quranPageFontName(headerFontStyle, detailWord.v2Page) : undefined;
  const headerFontPaletteStyle = detailWord
    ? quranPageFontPaletteStyle(headerFontStyle, detailWord.v2Page, effectiveTheme)
    : null;

  const tabs = useMemo(
    () => [
      { key: "meaning" as TabKey, label: s.wordTabMeaning },
      { key: "irab" as TabKey, label: s.wordTabIrab },
      { key: "tajweed" as TabKey, label: s.wordTabTajweed },
      { key: "tasreef" as TabKey, label: s.wordTabTasreef },
      { key: "occurrences" as TabKey, label: s.wordTabOccurrences },
    ],
    [s]
  );

  const handleClose = useCallback(() => {
    closeDetail();
    setActiveTab("meaning");
    setAyahModalOpen(false);
  }, [closeDetail]);

  const handleNavigateWord = useCallback((direction: "previous" | "next") => {
    const targetWord = adjacentWords?.[direction];
    if (!targetWord) return;
    setAyahModalOpen(false);
    openDetail(targetWord);
  }, [adjacentWords, openDetail]);

  useDetailArrowKeys(keyScopeRef, {
    enabled: !!detailWord && !ayahModalOpen,
    isRTL,
    onPrevious: () => handleNavigateWord("previous"),
    onNext: () => handleNavigateWord("next"),
  });

  useEffect(() => {
    if (activeTab === "irab") return;
    const frame = requestAnimationFrame(() => {
      contentScrollRef.current?.scrollTo({ y: 0, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab, detailWord?.surah, detailWord?.ayah, detailWord?.wordPos]);

  // Copies the Unicode Uthmani word, never the page-font glyph code points shown above.
  const copyWord = useCallback(async () => {
    const text = headerMeta.wordText?.trim();
    if (!text) return;
    try {
      await Clipboard.setStringAsync(text);
      if (!systemConfirmsCopy()) showNotice(s.wordCopied);
    } catch (error) {
      console.warn("[WordDetailSheet] Failed to copy word:", error);
      showNotice(s.copyFailed);
    }
  }, [headerMeta.wordText, showNotice, s.wordCopied, s.copyFailed]);

  if (!detailWord) return null;

  const { surah, ayah } = detailWord;
  // Shown and looked up by table position; the tabs wait for it (a local read of one ayah).
  const wordPos = tablePos ?? detailWord.wordPos;
  const isArabicMode = uiLanguage === "ar";
  const panelIconColor = isDark ? "#a3a3a3" : effectiveTheme === "white" ? "#71717A" : "#7A634D";
  const accentColor = isDark ? "#2dd4bf" : "#0f766e";
  const surahName = isArabicMode ? headerMeta.surahNameArabic : headerMeta.surahNameEnglish;
  const reference = formatAyahRef(isRTL, surah, ayah, wordPos);
  const referenceLabel = surahName ? `${surahName} ${reference}` : reference;
  const gloss = isArabicMode ? meaning?.meaning?.trim().split(/\r?\n/)[0]?.trim() : headerMeta.translationEn;

  return (
    <>
      <ResponsiveSheet
        open={!!detailWord}
        onClose={handleClose}
        maxWidth={760}
        maxHeight={maxModalHeight}
        phoneSheetHeight="max"
        dir="ltr"
      >
        <View ref={keyScopeRef} className="flex-1 min-h-0">
          <OverlayHeader
            isRTL={isRTL}
            onClose={handleClose}
            showHandle={isPhone}
            actions={
              <View className={isRTL ? "flex-row-reverse items-center gap-1" : "flex-row items-center gap-1"}>
                {([
                  ["previous", isRTL ? ChevronRight : ChevronLeft, !adjacentWords?.previous, s.previousWord],
                  ["next", isRTL ? ChevronLeft : ChevronRight, !adjacentWords?.next, s.nextWord],
                ] as const).map(([direction, Icon, disabled, a11y]) => (
                  <Pressable
                    key={direction}
                    onPress={() => handleNavigateWord(direction)}
                    disabled={disabled}
                    accessibilityRole="button"
                    accessibilityLabel={a11y}
                    accessibilityState={{ disabled }}
                    className="h-11 w-11 items-center justify-center rounded-full bg-surface-low dark:bg-surface-dark-low"
                    style={{ opacity: disabled ? 0.45 : 1, cursor: Platform.OS === "web" ? (disabled ? "auto" : "pointer") : undefined }}
                  >
                    <Icon size={18} color={panelIconColor} />
                  </Pressable>
                ))}
              </View>
            }
            leading={
              <View className={`flex-wrap items-center gap-2 ${isRTL ? "flex-row-reverse" : "flex-row"}`}>
                <View className="rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 px-3 py-1.5">
                  <Text className="text-primary-muted dark:text-primary-bright" style={manropeStyle(12, "semibold", { dir: isRTL, align: "none" })}>
                    {referenceLabel}
                  </Text>
                </View>
                <Pressable
                  onPress={() => setAyahModalOpen(true)}
                  accessibilityRole="button"
                  className={`items-center gap-1.5 rounded-full bg-surface-low dark:bg-surface-dark-low px-3 ${
                    isRTL ? "flex-row-reverse" : "flex-row"
                  }`}
                  style={({ pressed }) => ({
                    minHeight: 44,
                    transform: [{ scale: pressed ? 0.98 : 1 }],
                    cursor: Platform.OS === "web" ? "pointer" : undefined,
                  })}
                >
                  <BookOpen size={14} color={accentColor} />
                  <Text className="text-charcoal dark:text-neutral-200" style={manropeStyle(12, "semibold")}>
                    {s.viewFullAyah}
                  </Text>
                </Pressable>
              </View>
            }
          />

          <View className="flex-1 min-h-0">
            <View className={`px-4 py-3 flex-shrink-0 ${isRTL ? "items-end" : "items-start"}`}>
              {/* Glyphs mounted before their page font exists render and measure in the system font. */}
              {wordHeaderFontReady ? (
                <Pressable
                  onLongPress={copyWord}
                  delayLongPress={450}
                  accessibilityRole="text"
                  accessibilityLabel={headerMeta.wordText ?? undefined}
                  accessibilityHint={s.copy}
                >
                  <Text
                    className="text-charcoal dark:text-neutral-100"
                    style={{
                      fontFamily: headerFontFamily,
                      ...headerFontPaletteStyle,
                      fontSize: 38,
                      lineHeight: 58,
                      writingDirection: "ltr",
                    }}
                  >
                    {headerMeta.qcf2Glyph?.trim() || headerMeta.wordText?.trim() || "—"}
                  </Text>
                </Pressable>
              ) : (
                <View style={{ height: 58 }} />
              )}
              {!!gloss && (
                <Text
                  className="mt-1 text-warm-600 dark:text-neutral-300"
                  style={{
                    ...manropeStyle(14, "medium", { lineHeight: 22 }),
                    // The gloss follows its own language, English in English and Arabic in Arabic.
                    writingDirection: isArabicMode ? "rtl" : "ltr",
                    ...textStartStyle(isRTL),
                  }}
                >
                  {gloss}
                </Text>
              )}

              <View className={`mt-2 flex-row flex-wrap gap-2 ${isRTL ? "flex-row-reverse" : ""}`}>
                {headerMeta.root ? (
                  <MetaPill
                    label={s.rootLabel}
                    value={headerMeta.root}
                    onPress={() => setActiveTab("occurrences")}
                    accessibilityLabel={interpolate(s.wordRootOpenOccurrences, { root: headerMeta.root })}
                  />
                ) : null}
                {isArabicMode && headerMeta.lemma ? <MetaPill label={s.lemmaLabel} value={headerMeta.lemma} /> : null}
                {headerMeta.rootCount != null && headerMeta.rootCount > 0 ? (
                  <MetaPill
                    label={s.wordTabOccurrences}
                    value={formatNumber(headerMeta.rootCount, uiLanguage)}
                    onPress={() => setActiveTab("occurrences")}
                  />
                ) : null}
              </View>
            </View>

            <View className="px-4 pb-2">
              <DetailTabRow
                tabs={tabs}
                activeKey={activeTab}
                onChange={setActiveTab}
                isRTL={isRTL}
                backgroundColor={themeSurface}
              />
            </View>

            <OverlayBody scrollRef={contentScrollRef} contentContainerClassName="px-5">
              {tablePos === null ? null : activeTab === "meaning" && <MeaningTab surah={surah} ayah={ayah} wordPos={wordPos} arMeaning={meaning} onMeaningChange={updateMeaning} />}
              {tablePos !== null && activeTab === "irab" && (
                <IrabTab
                  surah={surah}
                  ayah={ayah}
                  wordPos={wordPos}
                  onScrollToMatch={(y) => contentScrollRef.current?.scrollTo({ y, animated: !reduceMotion })}
                />
              )}
              {tablePos !== null && activeTab === "tajweed" && <TajweedTab surah={surah} ayah={ayah} wordPos={tableWord?.unicodePos ?? wordPos} />}
              {tablePos !== null && activeTab === "tasreef" && (
                <TasreefTab surah={surah} ayah={ayah} wordPos={wordPos} onRootPress={() => setActiveTab("occurrences")} />
              )}
              {tablePos !== null && activeTab === "occurrences" && <OccurrencesTab surah={surah} ayah={ayah} wordPos={wordPos} />}
            </OverlayBody>
          </View>
        </View>
      </ResponsiveSheet>
      <LazyAyahDetailModal
        target={ayahModalOpen ? { surah, ayah } : null}
        onClose={() => setAyahModalOpen(false)}
        onNavigate={handleClose}
        initialTab={activeTab === "meaning" ? "translation" : "tafsir"}
      />
    </>
  );
}

function MetaPill({
  label,
  value,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  value: string;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const content = (
    <View className="flex-row items-center gap-1 rounded-full bg-surface-low dark:bg-surface-dark px-3 py-1.5">
      <Text className="text-warm-600 dark:text-neutral-400" style={manropeStyle(12, "semibold")}>
        {label}
      </Text>
      <Text
        className={onPress ? "text-primary-muted dark:text-primary-bright" : "text-charcoal dark:text-neutral-200"}
        style={manropeStyle(13, "semibold")}
      >
        {value}
      </Text>
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${label} ${value}`}
      className="justify-center"
      style={{ minHeight: 44, cursor: Platform.OS === "web" ? "pointer" : undefined }}
    >
      {content}
    </Pressable>
  );
}
