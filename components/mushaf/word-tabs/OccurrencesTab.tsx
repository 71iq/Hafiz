import { useCallback, useEffect, useState } from "react";
import { View, Text, Pressable, Platform } from "react-native";
import { Button } from "@/components/ui/Button";
import { useDatabase } from "@/lib/database/provider";
import { useWordInteraction } from "@/lib/word/context";
import {
  countRootOccurrences,
  fetchWordRoot,
  fetchRootOccurrences,
  type RootOccurrence,
} from "@/lib/word/queries";
import { useStrings, interpolate } from "@/lib/i18n/useStrings";
import { formatOccurrences } from "@/lib/i18n/count";
import { useSettings } from "@/lib/settings/context";
import { formatAyahRef } from "@/lib/arabic";
import { useWordTabLoad, WordTabEmpty, WordTabLoading } from "./word-tab-state";
import { mirroredRowStyle } from "@/lib/ui/direction";

// Common roots occur thousands of times, so rows load a page at a time.
const OCCURRENCES_PAGE = 50;

type Props = {
  surah: number;
  ayah: number;
  wordPos: number;
};

type Loaded = { root: string | null; total: number; rows: RootOccurrence[] };
type SurahNames = Map<number, { ar: string; en: string }>;

export function OccurrencesTab({ surah, ayah, wordPos }: Props) {
  const db = useDatabase();
  const s = useStrings();
  const { isRTL, uiLanguage } = useSettings();
  const { navigateToAyah } = useWordInteraction();
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const [surahNames, setSurahNames] = useState<SurahNames>(new Map());

  useEffect(() => {
    let cancelled = false;
    db.getAllAsync<{ number: number; name_arabic: string; name_english: string }>(
      "SELECT number, name_arabic, name_english FROM surahs"
    )
      .then((rows) => {
        if (!cancelled) setSurahNames(new Map(rows.map((row) => [row.number, { ar: row.name_arabic, en: row.name_english }])));
      })
      // Names only decorate the references; rows still show surah:ayah without them.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [db]);

  const load = useWordTabLoad<Loaded>(
    `${surah}:${ayah}:${wordPos}`,
    async () => {
      setLoadMoreFailed(false);
      const rootRow = await fetchWordRoot(db, surah, ayah, wordPos);
      const root = rootRow?.root ?? null;
      if (!root) return { root: null, total: 0, rows: [] };
      const [total, rows] = await Promise.all([
        countRootOccurrences(db, root),
        fetchRootOccurrences(db, root, OCCURRENCES_PAGE),
      ]);
      return { root, total, rows };
    },
    "[OccurrencesTab] Failed to load occurrences:",
  );

  const current = load.status === "ready" ? load.data : null;
  const setData = load.status === "ready" ? load.setData : null;
  const root = current?.root ?? null;
  const occurrences = current?.rows ?? [];
  const remaining = current ? current.total - current.rows.length : 0;

  const showMore = useCallback(async () => {
    if (!current?.root || !setData || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const next = await fetchRootOccurrences(db, current.root, OCCURRENCES_PAGE, current.rows.length);
      setData((prev) => ({ ...prev, rows: [...prev.rows, ...next] }));
    } catch (error) {
      console.warn("[OccurrencesTab] Failed to load more occurrences:", error);
      setLoadMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }, [current, db, loadingMore, setData]);

  if (load.status === "loading") return <WordTabLoading show={load.showLoading} label={s.loading} />;

  if (load.status === "error") {
    return (
      <View className="py-6 items-center gap-3">
        <Text className="text-red-600 dark:text-red-400 text-sm">{s.genericActionFailed}</Text>
        <Button variant="ghost" size="sm" label={s.detailRetry} onPress={load.retry} />
      </View>
    );
  }

  // A word without a root in the dataset may still have one linguistically; say only that data is missing.
  if (!root || !current) return <WordTabEmpty label={s.noRootData} />;

  return (
    <View className="py-4 px-1">
      {/* Root + count */}
      <View
        className="items-center justify-between mb-3"
        style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}
      >
        <Text
          className="text-xl text-charcoal dark:text-neutral-100 font-semibold"
          style={{ writingDirection: "rtl" }}
        >
          {root}
        </Text>
        <View className="bg-primary-accent/10 dark:bg-primary-bright/10 rounded-full px-3 py-1">
          <Text className="text-primary-muted dark:text-primary-bright text-xs font-semibold">
            {formatOccurrences(current.total, uiLanguage)}
          </Text>
        </View>
      </View>

      {/* Occurrence list. It scrolls with the sheet body: a nested vertical ScrollView does not scroll on Android. */}
      <View>
        {occurrences.map((occ) => {
          const isCurrent =
            occ.surah === surah &&
            occ.ayah === ayah &&
            occ.word_pos === wordPos;
          const names = surahNames.get(occ.surah);
          const name = names ? (uiLanguage === "ar" ? names.ar : names.en) : null;
          const reference = formatAyahRef(isRTL, occ.surah, occ.ayah);
          return (
            <Pressable
              key={`${occ.surah}-${occ.ayah}-${occ.word_pos}`}
              onPress={() => navigateToAyah(occ.surah, occ.ayah, occ.word_pos)}
              accessibilityRole="link"
              className={`items-center justify-between gap-3 py-2 mb-1 rounded-xl px-2 ${
                isCurrent ? "bg-primary-accent/10 dark:bg-primary-bright/10" : ""
              }`}
              style={{ ...mirroredRowStyle(isRTL), minHeight: 44, cursor: Platform.OS === "web" ? "pointer" : undefined }}
            >
              <Text
                className="text-sm text-primary-muted dark:text-primary-bright font-medium underline"
                style={{ writingDirection: isRTL ? "rtl" : "ltr", flexShrink: 0 }}
              >
                {name ? `${name} ${reference}` : reference}
              </Text>
              <Text
                className={`text-base text-charcoal dark:text-neutral-100 flex-1 ${isRTL ? "text-left" : "text-right"}`}
                style={{ writingDirection: "rtl" }}
                numberOfLines={1}
              >
                {occ.word_text}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {loadMoreFailed ? (
        <View className="mt-1 items-center gap-1">
          <Text className="text-red-600 dark:text-red-400 text-sm">{s.occurrencesLoadMoreFailed}</Text>
          <Button variant="ghost" size="sm" label={s.detailRetry} onPress={showMore} disabled={loadingMore} />
        </View>
      ) : remaining > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          label={interpolate(s.listShowMore, { count: remaining })}
          onPress={showMore}
          disabled={loadingMore}
          className="mt-1 self-center"
        />
      ) : null}
    </View>
  );
}
