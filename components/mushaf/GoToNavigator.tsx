import { useState, useEffect, useCallback, useMemo, type ReactNode } from "react";
import { ActivityIndicator, View, Text, Pressable, TextInput, useWindowDimensions } from "react-native";
import { X, Search, CornerDownLeft } from "lucide-react-native";
import { useDatabase } from "@/lib/database/provider";
import { loadSurahNames } from "@/lib/database/quran-metadata";
import { formatAyahRef, toArabicNumber } from "@/lib/arabic";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { parseReference } from "@/lib/search/reference";
import { useSettings } from "@/lib/settings/context";
import { ResponsiveOverlay, OverlayHeader, OverlayBody } from "@/components/ui/ResponsiveOverlay";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { matchesSurahQuery } from "@/lib/search/surah-match";
import { webTextStyle } from "@/lib/ui/web-style";
import { manropeStyle } from "@/lib/ui/direction";
import { loadFailed, loadedValue, useKeyedLoad } from "@/lib/ui/use-async-load";

type SurahRow = {
  number: number;
  name_arabic: string;
  name_english: string;
};

type JuzInfo = {
  juz: number;
  startSurah: number;
  startAyah: number;
  surahNameArabic: string;
  surahNameEnglish: string;
  page: number;
};

export type GoToTab = "surah" | "juz";

/** Where Go to sends the reader: an ayah (surah and juz rows, typed references) or a page. */
export type GoToTarget = { kind: "ayah"; surah: number; ayah: number } | { kind: "page"; page: number };

type Props = {
  visible: boolean;
  onClose: () => void;
  /** Called once per choice; the reader closes this sheet before it moves. */
  onSelectTarget: (target: GoToTarget) => void;
  initialTab?: GoToTab;
};

export function GoToNavigator({
  visible,
  onClose,
  onSelectTarget,
  initialTab = "surah",
}: Props) {
  const db = useDatabase();
  const s = useStrings();
  const { isDark, isRTL } = useSettings();
  const { width, height } = useWindowDimensions();
  const isPhone = width < SIDEBAR_BREAKPOINT;
  const overlayMaxHeight = isPhone ? "88%" : Math.min(Math.floor(height * 0.88), 820);
  const [searchText, setSearchText] = useState("");
  const [tab, setTab] = useState<GoToTab>(initialTab);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const isArabicUI = isRTL;
  const digits = (value: number) => (isArabicUI ? toArabicNumber(value) : String(value));

  useEffect(() => {
    setSearchText("");
    setTab(initialTab);
  }, [initialTab, visible]);

  const loadKey = visible ? String(loadAttempt) : null;
  const listsLoad = useKeyedLoad<{ surahs: SurahRow[]; juzList: JuzInfo[] }>(
    loadKey,
    async () => {
      const [surahRows, juzRows] = await Promise.all([
        loadSurahNames(db),
        db.getAllAsync<{
          juz: number;
          start_surah: number;
          start_ayah: number;
          surah_name_arabic: string;
          surah_name_english: string;
          page: number;
        }>(
          `SELECT
             j_start.juz,
             CAST(j_start.sk / 10000 AS INTEGER) as start_surah,
             (j_start.sk % 10000) as start_ayah,
             s.name_arabic as surah_name_arabic,
             s.name_english as surah_name_english,
             qt.v2_page as page
           FROM (SELECT juz, MIN(surah * 10000 + ayah_start) as sk FROM juz_map GROUP BY juz) j_start
           JOIN surahs s ON s.number = CAST(j_start.sk / 10000 AS INTEGER)
           JOIN quran_text qt ON qt.surah = CAST(j_start.sk / 10000 AS INTEGER) AND qt.ayah = (j_start.sk % 10000)
           ORDER BY j_start.juz`,
        ),
      ]);
      return {
        surahs: surahRows as SurahRow[],
        juzList: juzRows.map((r) => ({
          juz: r.juz,
          startSurah: r.start_surah,
          startAyah: r.start_ayah,
          surahNameArabic: r.surah_name_arabic,
          surahNameEnglish: r.surah_name_english,
          page: r.page,
        })),
      };
    },
    "[GoToNavigator] Failed to load data:",
    db,
  );
  const lists = loadKey !== null ? (loadedValue(listsLoad, loadKey) ?? null) : null;
  const loadError = loadKey !== null && loadFailed(listsLoad, loadKey) ? s.goToLoadFailed : null;
  const { surahs = [], juzList = [] } = lists ?? {};

  const handleTabChange = useCallback((newTab: GoToTab) => {
    setTab(newTab);
    setSearchText("");
  }, []);

  // C06: the shared strict parser turns "2:255" / "٢:٢٥٥" or "p 300" / "ص ٣٠٠" into a top row.
  // Invalid references (2:999, page 700) offer nothing rather than a nearby ayah or page.
  const reference = useMemo(() => {
    const parsed = parseReference(searchText, { context: "goto" });
    if (parsed.kind === "ayah") {
      return {
        target: { kind: "ayah", surah: parsed.surah, ayah: parsed.ayah } as GoToTarget,
        label: interpolate(s.goToAyahRow, { ref: formatAyahRef(isArabicUI, parsed.surah, parsed.ayah) }),
      };
    }
    if (parsed.kind === "page") {
      return {
        target: { kind: "page", page: parsed.page } as GoToTarget,
        label: interpolate(s.goToPageRow, { page: digits(parsed.page) }),
      };
    }
    return null;
    // digits depends only on the UI locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isArabicUI, s.goToAyahRow, s.goToPageRow, searchText]);

  const filteredSurahs = searchText ? surahs.filter((surah) => matchesSurahQuery(surah, searchText)) : surahs;

  // A juz matches its own number, or the name of the surah it starts in.
  const juzNumberQuery = /^[\d٠-٩]+$/.test(searchText.trim());
  const filteredJuz = searchText
    ? juzList.filter((juz) =>
        juzNumberQuery
          ? matchesSurahQuery({ number: juz.juz, name_arabic: "", name_english: "" }, searchText)
          : matchesSurahQuery(
              { number: juz.startSurah, name_arabic: juz.surahNameArabic, name_english: juz.surahNameEnglish },
              searchText,
            ),
      )
    : juzList;

  const searchPlaceholder = tab === "surah" ? s.searchByName : s.searchByJuz;
  const tabItems = [
    { value: "surah" as GoToTab, label: s.tabSurah },
    { value: "juz" as GoToTab, label: s.tabJuz },
  ];

  const pressedRowBg = isDark ? "rgba(45,212,191,0.08)" : "rgba(13,148,136,0.06)";
  const renderRow = (key: number, badge: string, accessibilityLabel: string, onPress: () => void, content: ReactNode) => (
    <Pressable
      key={key}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      className={`min-h-[44px] items-center gap-3.5 py-3 px-3 rounded-2xl ${isRTL ? "flex-row-reverse" : "flex-row"}`}
      style={({ pressed }) => ({ backgroundColor: pressed ? pressedRowBg : "transparent" })}
    >
      <View className="w-10 h-10 rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 items-center justify-center">
        <Text className="text-primary-accent dark:text-primary-bright" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 11 }}>
          {badge}
        </Text>
      </View>
      <View className="flex-1">{content}</View>
    </Pressable>
  );

  const renderReferenceRow = () =>
    reference ? (
      <Pressable
        onPress={() => onSelectTarget(reference.target)}
        accessibilityRole="button"
        accessibilityLabel={reference.label}
        className={`mb-2 min-h-[44px] items-center gap-3 rounded-2xl bg-primary-accent/10 dark:bg-primary-bright/10 px-4 py-3 ${isRTL ? "flex-row-reverse" : "flex-row"}`}
      >
        <CornerDownLeft size={16} color={isDark ? "#2dd4bf" : "#0d9488"} />
        <Text className="flex-1 text-primary-accent dark:text-primary-bright" style={manropeStyle(15, "semibold", { dir: isRTL })}>
          {reference.label}
        </Text>
      </Pressable>
    ) : null;

  const renderSurahList = () => (
    <>
      {filteredSurahs.length === 0 && !reference && (
        <View className="items-center gap-1 py-8">
          <Text className="text-warm-500 dark:text-neutral-400 text-center" style={{ fontFamily: "Manrope_500Medium" }}>
            {s.noSurahsFound}
          </Text>
          <Text className="text-warm-500 dark:text-neutral-400 text-center" style={manropeStyle(13, "regular", { dir: isRTL, align: "none" })}>
            {s.goToNoSurahsHint}
          </Text>
        </View>
      )}
      <View className="gap-1.5">
        {filteredSurahs.map((surah) => {
          const name = isArabicUI ? surah.name_arabic : surah.name_english;
          return renderRow(
            surah.number,
            digits(surah.number),
            `${digits(surah.number)} ${name}`,
            () => onSelectTarget({ kind: "ayah", surah: surah.number, ayah: 1 }),
            // Sized by its own text with an explicit family: Android cut the last letter of
            // content-sized Arabic names measured with the default family ("الكه" for "الكهف").
            <Text
              className="text-charcoal dark:text-neutral-100"
              style={[
                manropeStyle(isArabicUI ? 18 : 15, "medium", { dir: isRTL, lineHeight: isArabicUI ? 32 : 22 }),
                { paddingHorizontal: isArabicUI ? 4 : 0 },
              ]}
            >
              {name}
            </Text>,
          );
        })}
      </View>
    </>
  );

  const renderJuzList = () => (
    <>
      {filteredJuz.length === 0 && !reference && (
        <Text className="text-warm-400 dark:text-neutral-500 text-center py-8" style={{ fontFamily: "Manrope_400Regular" }}>
          {s.noJuzFound}
        </Text>
      )}
      <View className="gap-1.5">
        {filteredJuz.map((juz) => {
          const label = `${s.tabJuz} ${digits(juz.juz)}`;
          return renderRow(
            juz.juz,
            digits(juz.juz),
            label,
            () => onSelectTarget({ kind: "ayah", surah: juz.startSurah, ayah: juz.startAyah }),
            <>
              <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(15, "medium", { dir: isRTL })}>
                {label}
              </Text>
              <Text className="text-warm-400 dark:text-neutral-500 mt-0.5" style={manropeStyle(12, "regular", { dir: isRTL })}>
                {isArabicUI ? juz.surahNameArabic : juz.surahNameEnglish} {formatAyahRef(isArabicUI, juz.startSurah, juz.startAyah)}
              </Text>
            </>,
          );
        })}
      </View>
    </>
  );

  return (
    <ResponsiveOverlay
      open={visible}
      onClose={onClose}
      phonePresentation="sheet"
      desktopPresentation="dialog"
      maxWidth={560}
      maxHeight={overlayMaxHeight}
      dismissOnBackdrop
      dismissOnEscape
    >
      <OverlayHeader title={s.goToTitle} onClose={onClose} showHandle={isPhone} isRTL={isRTL} />

      <View className="bg-surface dark:bg-surface-dark px-5 pt-4">
        <View
          className={`items-center gap-2.5 bg-surface-low dark:bg-surface-dark-mid rounded-2xl px-4 py-3 ${isRTL ? "flex-row-reverse" : "flex-row"}`}
        >
          <Search size={16} color={isDark ? "#525252" : "#DFD9D1"} />
          <TextInput
            className="flex-1 text-charcoal dark:text-neutral-100"
            style={[
              manropeStyle(15, "regular", { dir: isRTL, input: true }),
              webTextStyle({ outlineStyle: "none" }),
            ]}
            placeholder={searchPlaceholder}
            placeholderTextColor={isDark ? "#525252" : "#b9a085"}
            value={searchText}
            onChangeText={setSearchText}
            returnKeyType="go"
            onSubmitEditing={() => {
              if (reference) onSelectTarget(reference.target);
            }}
            accessibilityLabel={searchPlaceholder}
            autoCorrect={false}
          />
          {searchText.length > 0 && (
            <Pressable
              onPress={() => setSearchText("")}
              accessibilityRole="button"
              accessibilityLabel={s.readerClearSearch}
              className="h-11 w-11 items-center justify-center"
            >
              <X size={14} color={isDark ? "#a3a3a3" : "#8B7563"} />
            </Pressable>
          )}
        </View>

        <View className={`mt-4 mb-3 bg-surface-high dark:bg-surface-dark-high rounded-full p-1 ${isRTL ? "flex-row-reverse" : "flex-row"}`}>
          {tabItems.map((item) => {
            const active = tab === item.value;
            return (
              <Pressable
                key={item.value}
                onPress={() => handleTabChange(item.value)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                className={`flex-1 min-h-[44px] justify-center py-2.5 rounded-full items-center ${
                  active ? "bg-surface-bright dark:bg-surface-dark-bright" : ""
                }`}
                style={({ pressed }) => ({
                  transform: [{ scale: pressed ? 0.98 : 1 }],
                })}
              >
                <Text
                  className={active
                    ? "text-primary-accent dark:text-primary-bright"
                    : "text-warm-400 dark:text-neutral-500"
                  }
                  style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <OverlayBody
        className="bg-surface dark:bg-surface-dark px-5"
        contentContainerClassName="bg-surface dark:bg-surface-dark pb-6"
      >
        <View className="bg-surface dark:bg-surface-dark">
          {!loadError && renderReferenceRow()}
          {loadError ? (
            <View className="items-center gap-3 py-8">
              <Text
                className="text-center text-red-600 dark:text-red-400"
                style={manropeStyle(13, "medium", { dir: isRTL, align: "none" })}
              >
                {loadError}
              </Text>
              <Pressable
                onPress={() => setLoadAttempt((attempt) => attempt + 1)}
                accessibilityRole="button"
                className="min-h-[44px] justify-center rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 px-5"
              >
                <Text className="text-primary-accent dark:text-primary-bright" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}>
                  {s.errorTryAgain}
                </Text>
              </Pressable>
            </View>
          ) : lists === null ? (
            <ActivityIndicator
              accessibilityLabel={s.loading}
              size="small"
              color={isDark ? "#2dd4bf" : "#0d9488"}
              className="my-8"
            />
          ) : tab === "surah" ? renderSurahList() : renderJuzList()}
        </View>
      </OverlayBody>
    </ResponsiveOverlay>
  );
}
