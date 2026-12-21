import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { AudioLines, BookOpen, BookOpenText, Play, Square } from "lucide-react-native";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { LazyAyahDetailModal } from "@/components/mushaf/LazyAyahDetailModal";
import { useDatabase } from "@/lib/database/provider";
import { useOptionalAyahAudio } from "@/lib/audio/ayah-audio";
import { audioFailureMessage } from "@/lib/audio/labels";
import { useOpenMushaf } from "@/lib/navigation/open-mushaf";
import { TAFSIR_SOURCES } from "@/lib/tafsir/sources";
import { strings } from "@/lib/i18n/strings";
import {
  isQuranPageFontLoaded,
  loadQuranPageFont,
  quranPageFontName,
  quranPageMarkerFontPaletteStyle,
  quranPageFontPaletteStyle,
} from "@/lib/fonts/loader";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { readActiveTranslations } from "@/lib/translations/active";
import { DEFAULT_LANGUAGE, getLanguageByCode } from "@/lib/translations/languages";
import { localizeReflectionJourneyText } from "@/lib/reflection-journey/schema";
import type {
  ReflectionJourneyAyahRangeBlock,
  ReflectionJourneyRecitationPlaceholderBlock,
  ReflectionJourneyTafseerBlock,
  ReflectionJourneyTranslationBlock,
} from "@/lib/reflection-journey/types";
import { useSettings } from "@/lib/settings/context";
import { manropeStyle, mirroredRowStyle } from "@/lib/ui/direction";
import { loadFailed, loadedValue, useKeyedLoad } from "@/lib/ui/use-async-load";
import { accentIconColor, errorIconColor, mutedIconColor } from "@/lib/ui/theme-icons";

type Props = {
  block:
    | ReflectionJourneyAyahRangeBlock
    | ReflectionJourneyTranslationBlock
    | ReflectionJourneyTafseerBlock
    | ReflectionJourneyRecitationPlaceholderBlock;
};

type QuranRow = {
  surah: number;
  ayah: number;
  text_qcf2: string;
  v2_page: number;
};

type TextRow = {
  surah: number;
  ayah: number;
  text: string;
};

type BlockData = { quranRows: QuranRow[]; textRows: TextRow[] };
const EMPTY_BLOCK: BlockData = { quranRows: [], textRows: [] };

const BLOCK_TITLE_KEYS = {
  ayah_range: "reflectionJourneyAyahBlock",
  translation: "reflectionJourneyTranslationBlock",
  tafseer: "reflectionJourneyTafseerBlock",
  recitation_placeholder: "reflectionJourneyRecitationBlock",
} as const;

export function JourneyAyahCard({ block }: Props) {
  const db = useDatabase();
  const s = useStrings();
  const {
    isDark,
    isRTL,
    uiLanguage,
    translationLanguage,
    isTranslationLoading,
    tafseerSource,
    quranRenderFontStyle: quranFontStyle,
    quranMarkerStyle,
    effectiveTheme,
    recitationId,
    themeColors,
  } = useSettings();
  const openMushaf = useOpenMushaf();
  const audio = useOptionalAyahAudio();
  const [attempt, setAttempt] = useState(0);
  const [detailTarget, setDetailTarget] = useState<{ surah: number; ayah: number } | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);

  const translationDirection = getLanguageByCode(translationLanguage)?.direction === "rtl" ? "rtl" : "ltr";
  const resolvedTitle = localizeReflectionJourneyText(block.title, uiLanguage) || s[BLOCK_TITLE_KEYS[block.type]];
  const referenceLabel =
    block.ayahStart === block.ayahEnd
      ? `${block.surah}:${block.ayahStart}`
      : `${block.surah}:${block.ayahStart}-${block.ayahEnd}`;

  const tafseerId = block.type === "tafseer" ? (block.source === "settings" ? tafseerSource : block.source) : tafseerSource;
  const blockKey =
    block.type === "recitation_placeholder"
      ? null
      : `${block.type}:${block.surah}:${block.ayahStart}:${block.ayahEnd}:${translationLanguage}:${isTranslationLoading}:${tafseerId}:${attempt}`;
  const blockLoad = useKeyedLoad<BlockData>(
    blockKey,
    async () => {
      if (block.type === "ayah_range") {
        const quranRows = await db.getAllAsync<QuranRow>(
          "SELECT surah, ayah, text_qcf2, v2_page FROM quran_text WHERE surah = ? AND ayah BETWEEN ? AND ? ORDER BY ayah ASC",
          [block.surah, block.ayahStart, block.ayahEnd],
        );
        return { quranRows, textRows: [] };
      }
      if (block.type === "translation") {
        const rows =
          translationLanguage === DEFAULT_LANGUAGE
            ? await db.getAllAsync<{ surah: number; ayah: number; text_en: string }>(
                "SELECT surah, ayah, text_en FROM translations WHERE surah = ? AND ayah BETWEEN ? AND ? ORDER BY ayah ASC",
                [block.surah, block.ayahStart, block.ayahEnd],
              )
            : await readActiveTranslations(db, translationLanguage, block.surah, block.ayahStart, block.ayahEnd);
        return {
          quranRows: [],
          textRows: rows.map((row) => ({ surah: row.surah, ayah: row.ayah, text: "text_en" in row ? row.text_en : row.text })),
        };
      }
      const textRows = await db.getAllAsync<TextRow>(
        "SELECT surah, ayah, text FROM tafseer WHERE surah = ? AND ayah BETWEEN ? AND ? AND source = ? ORDER BY ayah ASC",
        [block.surah, block.ayahStart, block.ayahEnd, tafseerId],
      );
      return { quranRows: [], textRows };
    },
    "[JourneyAyahCard] Failed to load block:",
    db,
  );
  const loading = blockKey !== null && blockLoad?.key !== blockKey;
  const failed = loadFailed(blockLoad, blockKey);
  const { quranRows, textRows } = loadedValue(blockLoad, blockKey) ?? EMPTY_BLOCK;

  const fontPages = useMemo(
    () => (block.type === "ayah_range" ? Array.from(new Set(quranRows.map((row) => row.v2_page))) : []),
    [block.type, quranRows],
  );
  const fontKey = fontPages.length > 0 ? `${quranFontStyle}:${fontPages.join(",")}` : null;
  const [readyFontKey, setReadyFontKey] = useState<string | null>(null);
  useEffect(() => {
    if (!fontKey) return;
    let cancelled = false;
    Promise.all(
      fontPages.map(async (page) => {
        if (!isQuranPageFontLoaded(quranFontStyle, page)) await loadQuranPageFont(quranFontStyle, page);
      }),
    )
      .then(() => {
        if (!cancelled) requestAnimationFrame(() => !cancelled && setReadyFontKey(fontKey));
      })
      .catch((error) => {
        console.warn("[JourneyAyahCard] Failed to load Quran fonts:", error);
        if (!cancelled) setReadyFontKey(fontKey);
      });
    return () => {
      cancelled = true;
    };
  }, [fontKey, fontPages, quranFontStyle]);
  const fontsReady = fontKey === null || readyFontKey === fontKey;

  const placeholderBody = useMemo(() => {
    if (block.type !== "recitation_placeholder") return "";
    return (
      localizeReflectionJourneyText(block.body, uiLanguage) ||
      s.reflectionJourneyRecitationPlaceholder
    );
  }, [block, s.reflectionJourneyRecitationPlaceholder, uiLanguage]);

  const accent = accentIconColor(effectiveTheme);
  const muted = mutedIconColor(effectiveTheme);
  // The source is named in its own language and direction: the translation's attribution or name,
  // and the tafsir's Arabic title.
  const source = useMemo(() => {
    if (block.type === "translation") {
      const language = getLanguageByCode(translationLanguage);
      return language
        ? { name: language.attribution ?? language.nameNative, direction: language.direction }
        : null;
    }
    if (block.type === "tafseer") {
      const id = block.source === "settings" ? tafseerSource : block.source;
      const config = TAFSIR_SOURCES.find((item) => item.id === id);
      const name = config ? (strings.ar as Record<string, string>)[config.labelKey] : undefined;
      return name ? { name, direction: "rtl" as const } : null;
    }
    return null;
  }, [block, tafseerSource, translationLanguage]);

  // Play belongs to this block while the shared range player is on one of its ayahs.
  const session = audio?.session ?? null;
  const playingHere =
    block.type === "recitation_placeholder" &&
    session?.kind === "range" &&
    session.target.surah === block.surah &&
    session.target.ayah >= block.ayahStart &&
    session.target.ayah <= block.ayahEnd;

  const handlePlay = async () => {
    if (!audio || block.type !== "recitation_placeholder") return;
    if (playingHere) {
      audio.stop();
      return;
    }
    setPlayError(null);
    const ayahs = [];
    for (let ayah = block.ayahStart; ayah <= block.ayahEnd; ayah += 1) ayahs.push({ surah: block.surah, ayah });
    try {
      const result = await audio.playRange({ ayahs, recitationId });
      if (!result.ok) {
        setPlayError(
          result.failure && result.failure !== "busy" ? audioFailureMessage(result.failure, s) : s.journeyPlayFailed
        );
      }
    } catch (error) {
      console.warn("[JourneyAyahCard] Failed to play range:", error);
      setPlayError(s.journeyPlayFailed);
    }
  };

  // The book action sits beside the row, not inside it, so the two targets never overlap.
  const renderRow = (row: { surah: number; ayah: number }, key: string, content: ReactNode) => (
    <View key={key} className="rounded-3xl bg-surface dark:bg-surface-dark" style={{ ...mirroredRowStyle(isRTL), alignItems: "flex-start" }}>
      <Pressable
        onPress={() => setDetailTarget({ surah: row.surah, ayah: row.ayah })}
        className="rounded-3xl px-4 py-4"
        style={({ pressed }) => ({ flex: 1, minWidth: 0, transform: [{ scale: pressed ? 0.99 : 1 }] })}
      >
        <Text className="text-warm-400 dark:text-neutral-500 mb-2" style={manropeStyle(11, "semibold")}>
          {`${row.surah}:${row.ayah}`}
        </Text>
        {content}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={interpolate(s.journeyOpenInMushaf, { ref: `${row.surah}:${row.ayah}` })}
        onPress={() => openMushaf({ surah: row.surah, ayah: row.ayah })}
        className="items-center justify-center rounded-full"
        style={({ pressed }) => ({ width: 44, height: 44, marginTop: 4, opacity: pressed ? 0.7 : 1 })}
      >
        <BookOpen size={16} color={accent} />
      </Pressable>
    </View>
  );

  return (
    <>
      <Card elevation="low" className="p-5 rounded-3xl">
        <View className={`mb-3 ${isRTL ? "items-end" : "items-start"}`}>
          <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(15, "semibold", { dir: isRTL })}>
            {resolvedTitle}
          </Text>
          <Text className="text-warm-400 dark:text-neutral-500 mt-1" style={manropeStyle(12, "medium", { dir: isRTL })}>
            {referenceLabel}
          </Text>
        </View>

        {loading ? (
          <View className="py-6 items-center">
            <ActivityIndicator size="small" color={isDark ? "#2dd4bf" : "#0d9488"} />
          </View>
        ) : null}

        {!loading && failed ? (
          <View className="rounded-3xl bg-surface dark:bg-surface-dark px-4 py-4 gap-3" accessibilityRole="alert">
            <Text style={manropeStyle(13, "medium", { dir: isRTL, color: errorIconColor(effectiveTheme) })}>
              {s.journeySectionLoadFailed}
            </Text>
            <Button
              variant="outline"
              onPress={() => setAttempt((value) => value + 1)}
              className={`border border-warm-200 dark:border-neutral-700 ${isRTL ? "self-end" : "self-start"}`}
              label={s.reflectionJourneyRetry}
            />
          </View>
        ) : null}

        {!loading && !failed && block.type === "ayah_range" && (
          <View className="gap-3">
            {quranRows.map((row) =>
              renderRow(
                row,
                `${row.surah}:${row.ayah}`,
                !fontsReady ? (
                  // One line of Quran text, so the card keeps its height when the glyphs arrive.
                  <View
                    testID="journey-quran-line-placeholder"
                    accessibilityLabel={s.loading}
                    style={{ height: 54, borderRadius: 12, backgroundColor: themeColors.surfaceHigh }}
                  />
                ) : (
                  <View
                    className="items-end"
                    style={{
                      direction: "ltr",
                    }}
                  >
                    <View
                      className="self-end"
                      style={{
                        direction: "ltr",
                        flexDirection: "row-reverse",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 2,
                      }}
                    >
                      {row.text_qcf2.split(" ").filter(Boolean).map((glyph, index, tokens) => {
                        const isMarker = index === tokens.length - 1;
                        return (
                          <Text
                            key={`${row.surah}:${row.ayah}:${index}`}
                            className="text-charcoal dark:text-neutral-100"
                            style={{
                              fontFamily: quranPageFontName(quranFontStyle, row.v2_page),
                              ...(isMarker
                                ? quranPageMarkerFontPaletteStyle(quranFontStyle, row.v2_page, effectiveTheme, quranMarkerStyle)
                                : quranPageFontPaletteStyle(quranFontStyle, row.v2_page, effectiveTheme)),
                              fontSize: 28,
                              lineHeight: 54,
                              paddingHorizontal: 2,
                              writingDirection: isMarker ? "rtl" : undefined,
                            }}
                          >
                            {glyph}
                          </Text>
                        );
                      })}
                    </View>
                  </View>
                )
              )
            )}
          </View>
        )}

        {!loading && !failed && (block.type === "translation" || block.type === "tafseer") && (
          <View className="gap-3">
            {block.type === "translation" && textRows.length < block.ayahEnd - block.ayahStart + 1 && (
              <Text style={manropeStyle(15, "regular", { dir: isRTL, color: muted })}>
                {s.reflectionJourneyTranslationMissing}
              </Text>
            )}
            {textRows.map((row) =>
              renderRow(
                row,
                `${row.surah}:${row.ayah}:${block.type}`,
                <>
                  <Text
                    className="text-charcoal dark:text-neutral-100"
                    style={manropeStyle(15, "regular", { dir: block.type === "tafseer" ? "rtl" : translationDirection, lineHeight: 26 })}
                  >
                    {row.text}
                  </Text>
                  {source ? (
                    <Text style={[manropeStyle(12, "medium", { dir: source.direction, color: muted }), { marginTop: 6 }]}>
                      {source.name}
                    </Text>
                  ) : null}
                </>
              )
            )}
          </View>
        )}

        {!loading && block.type === "recitation_placeholder" && (
          <View className="rounded-3xl bg-surface dark:bg-surface-dark px-4 py-5">
            <View className={`mb-3 ${isRTL ? "flex-row-reverse" : "flex-row"} items-center gap-2`}>
              <View className="h-9 w-9 rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 items-center justify-center">
                <AudioLines size={16} color={isDark ? "#2dd4bf" : "#0d9488"} />
              </View>
              <View className="flex-1">
                <Text className="text-warm-400 dark:text-neutral-500" style={manropeStyle(12, "medium", { dir: isRTL })}>
                  {referenceLabel}
                </Text>
              </View>
            </View>
            <Text
              className="text-charcoal dark:text-neutral-100"
              style={manropeStyle(14, "regular", { dir: isRTL, lineHeight: 24 })}
            >
              {placeholderBody}
            </Text>
            {audio ? (
              <Button
                variant={playingHere ? "outline" : "default"}
                onPress={() => void handlePlay()}
                accessibilityLabel={`${playingHere ? s.journeyStop : s.journeyPlay} ${referenceLabel}`}
                className={`mt-4 ${playingHere ? "border border-warm-200 dark:border-neutral-700 " : ""}${isRTL ? "self-end" : "self-start"}`}
              >
                <View className={`items-center gap-2 ${isRTL ? "flex-row-reverse" : "flex-row"}`}>
                  {playingHere ? (
                    <Square size={14} color={accent} />
                  ) : (
                    <Play size={14} color="#ffffff" />
                  )}
                  <Text
                    className={playingHere ? "text-charcoal dark:text-neutral-100" : "text-white"}
                    style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}
                  >
                    {playingHere ? s.journeyStop : s.journeyPlay}
                  </Text>
                </View>
              </Button>
            ) : null}
            {playError ? (
              <Text accessibilityRole="alert" style={[manropeStyle(12, "medium", { dir: isRTL, color: errorIconColor(effectiveTheme) }), { marginTop: 8 }]}>
                {playError}
              </Text>
            ) : null}
          </View>
        )}

        {!loading && !failed && block.type !== "recitation_placeholder" && (
          <View className={`mt-3 ${isRTL ? "flex-row-reverse" : "flex-row"} items-center gap-2`}>
            <BookOpenText size={14} color={isDark ? "#2dd4bf" : "#0d9488"} />
            <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(12, "medium")}>
              {s.reflectionJourneyBlockHint}
            </Text>
          </View>
        )}
      </Card>

      <LazyAyahDetailModal
        target={detailTarget}
        onClose={() => setDetailTarget(null)}
        initialTab={block.type === "translation" ? "translation" : "tafsir"}
      />
    </>
  );
}
