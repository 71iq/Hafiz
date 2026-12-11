import { useMemo, useState } from "react";
import { ActivityIndicator, Linking, Pressable, Text, View } from "react-native";
import { toArabicNumber } from "@/lib/arabic";
import { findJuzForAyah, loadMushafIndex } from "@/lib/mushaf/position";
import { useDatabase } from "@/lib/database/provider";
import { useSettings } from "@/lib/settings/context";
import { useStrings } from "@/lib/i18n/useStrings";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { isSafeExternalUrl } from "@/lib/safe-url";
import { manropeStyle } from "@/lib/ui/direction";
import { loadFailed, loadedValue, useAsyncValue, useKeyedLoad } from "@/lib/ui/use-async-load";

export type SurahInfoTarget = {
  surahNumber: number;
  nameArabic: string;
  nameEnglish: string;
  ayahCount?: number;
  revelationType?: string;
};

type SurahInfoRow = {
  surah: number;
  language: "en" | "ar";
  summary: string;
  sections_json: string;
  source_name: string;
  source_url: string | null;
};

type SurahInfoSection = {
  title?: string | null;
  body: string;
};

type LoadedSurahInfo = {
  language: "en" | "ar";
  summary: string;
  sections: SurahInfoSection[];
  sourceName: string;
  sourceUrl: string | null;
};

export function SurahInfoModal({
  target,
  onClose,
}: {
  target: SurahInfoTarget | null;
  onClose: () => void;
}) {
  const db = useDatabase();
  const { uiLanguage, isRTL, isDark } = useSettings();
  const s = useStrings();
  const [attempt, setAttempt] = useState(0);

  // Revelation place, ayah count and juz come from local data, so they show even without info text.
  const juzRange = useAsyncValue<{ first: number; last: number } | null>(
    target ? `${target.surahNumber}:${target.ayahCount ?? 0}` : null,
    async () => {
      const index = await loadMushafIndex(db);
      const first = findJuzForAyah(index, target!.surahNumber, 1);
      const last = target!.ayahCount ? findJuzForAyah(index, target!.surahNumber, target!.ayahCount) : first;
      return { first, last };
    },
    null,
  );

  const infoKey = target ? `${target.surahNumber}:${uiLanguage}:${attempt}` : null;
  const infoLoad = useKeyedLoad<LoadedSurahInfo | null>(infoKey, async () => {
    const rows = await db.getAllAsync<SurahInfoRow>(
      "SELECT surah, language, summary, sections_json, source_name, source_url FROM surah_info WHERE surah = ?",
      [target!.surahNumber],
    );
    const selected =
      rows.find((row) => row.language === uiLanguage) ?? rows.find((row) => row.language === "en") ?? rows[0];
    return selected ? normalizeInfo(selected) : null;
  });
  // A failed query is not the same as a surah with no information text.
  const failed = infoKey !== null && loadFailed(infoLoad, infoKey);
  const loaded = infoKey !== null ? loadedValue(infoLoad, infoKey) : null;
  const loading = infoKey !== null && !failed && loaded === undefined;
  const info = loaded ?? null;

  const contentIsRTL = info?.language === "ar";
  const title = target ? (uiLanguage === "ar" ? target.nameArabic : target.nameEnglish) : s.surahInfoTitle;
  const subtitle = target
    ? `${s.surahInfoTitle}${uiLanguage === "ar" ? "، " : " · "}${uiLanguage === "ar" ? toArabicNumber(target.surahNumber) : target.surahNumber}`
    : s.surahInfoTitle;
  const sections = useMemo(() => info?.sections.filter((section) => section.body.trim().length > 0) ?? [], [info]);
  const digits = (value: number) => (uiLanguage === "ar" ? toArabicNumber(value) : String(value));
  const shownInEnglish = !!info && uiLanguage !== info.language && info.language === "en";
  const facts = target
    ? [
        target.revelationType ? (target.revelationType === "Makkiyah" ? s.meccan : s.medinan) : null,
        target.ayahCount ? `${digits(target.ayahCount)} ${s.ayahs}` : null,
        juzRange
          ? juzRange.first === juzRange.last
            ? `${s.tabJuz} ${digits(juzRange.first)}`
            : `${s.tabJuz} ${digits(juzRange.first)}-${digits(juzRange.last)}`
          : null,
      ].filter((fact): fact is string => !!fact)
    : [];
  const writingDirection = isRTL ? "rtl" : "ltr";

  return (
    <ResponsiveSheet
      open={!!target}
      onClose={onClose}
      dismissOnBackdrop
      maxWidth={760}
      maxHeight="86%"
    >
      <OverlayHeader
        title={title}
        subtitle={subtitle}
        onClose={onClose}
        showHandle
        isRTL={isRTL}
      />
      <OverlayBody contentContainerClassName="px-5 pt-4 pb-6">
        {shownInEnglish ? (
          <Text className="mb-3 text-warm-500 dark:text-neutral-400" style={manropeStyle(12, "medium", { dir: isRTL })}>
            {s.surahInfoShownInEnglish}
          </Text>
        ) : null}
        {facts.length > 0 ? (
          <View className="mb-4 flex-row flex-wrap gap-2" style={{ direction: writingDirection }}>
            {facts.map((fact) => (
              <View key={fact} className="rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 px-3 py-1.5">
                <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(12, "medium")}>
                  {fact}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {loading ? (
          <View className="min-h-[160px] items-center justify-center">
            <ActivityIndicator size="small" color={isDark ? "#2dd4bf" : "#0d9488"} />
            <Text className="mt-3 text-warm-500 dark:text-neutral-400" style={manropeStyle(13, "medium")}>
              {s.surahInfoLoading}
            </Text>
          </View>
        ) : failed ? (
          <View className="min-h-[160px] items-center justify-center gap-3 rounded-2xl bg-surface-low dark:bg-surface-dark-low px-4 py-4">
            <Text className="text-warm-600 dark:text-neutral-300 text-center" style={manropeStyle(14, "medium", { dir: isRTL, align: "center", lineHeight: 22 })}>
              {s.surahInfoLoadFailed}
            </Text>
            <Pressable
              onPress={() => setAttempt((value) => value + 1)}
              accessibilityRole="button"
              className="min-h-[44px] justify-center rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 px-5"
            >
              <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(14, "semibold")}>
                {s.errorTryAgain}
              </Text>
            </Pressable>
          </View>
        ) : !info ? (
          <View className="min-h-[160px] justify-center rounded-2xl bg-surface-low dark:bg-surface-dark-low px-4 py-4">
            <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(14, "medium", { dir: isRTL, lineHeight: 22 })}>
              {s.surahInfoUnavailable}
            </Text>
          </View>
        ) : (
          <View className="gap-5">
            {sections.map((section, index) => (
              <View key={`${section.title ?? "section"}-${index}`} className="gap-2">
                {!!section.title && (
                  <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(16, "bold", { dir: contentIsRTL, lineHeight: 24 })}>
                    {section.title}
                  </Text>
                )}
                <Text className="text-warm-700 dark:text-neutral-300" style={manropeStyle(15, "regular", { dir: contentIsRTL, lineHeight: 27 })}>
                  {section.body}
                </Text>
              </View>
            ))}

            {info.sourceName ? (
              <View className="flex-row flex-wrap items-center gap-1" style={{ direction: writingDirection }}>
                <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(12, "medium", { dir: isRTL, align: "none" })}>
                  {s.surahInfoSourcePrefix}
                </Text>
                {info.sourceUrl ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => void Linking.openURL(info.sourceUrl!).catch(() => {})}
                    className="min-h-[44px] justify-center"
                  >
                    <Text className="text-primary-accent dark:text-primary-bright underline" style={manropeStyle(12, "semibold")}>
                      {info.sourceName}
                    </Text>
                  </Pressable>
                ) : (
                  <Text className="text-warm-600 dark:text-neutral-300" style={manropeStyle(12, "semibold")}>
                    {info.sourceName}
                  </Text>
                )}
              </View>
            ) : null}
          </View>
        )}
      </OverlayBody>
    </ResponsiveSheet>
  );
}

function normalizeInfo(row: SurahInfoRow): LoadedSurahInfo {
  const sourceUrl = isSafeExternalUrl(row.source_url) ? row.source_url.trim() : null;
  return {
    language: row.language,
    summary: row.summary,
    sections: parseSections(row.sections_json, row.summary),
    sourceName: row.source_name,
    sourceUrl,
  };
}

function parseSections(value: string, fallback: string): SurahInfoSection[] {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      const sections = parsed
        .map((section) => ({
          title: typeof section?.title === "string" ? section.title : null,
          body: typeof section?.body === "string" ? section.body : "",
        }))
        .filter((section) => section.body.trim().length > 0);
      if (sections.length > 0) return sections;
    }
  } catch {}
  return fallback.trim() ? [{ title: null, body: fallback }] : [];
}
