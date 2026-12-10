import { View, Text, Platform } from "react-native";
import { useDatabase } from "@/lib/database/provider";
import { useSettings } from "@/lib/settings/context";
import { useStrings } from "@/lib/i18n/useStrings";
import {
  fetchWordTajweed,
  fetchTextUthmani,
  fetchTajweedRuleAr,
  fetchTajweedRuleEn,
} from "@/lib/word/queries";
import { mapTajweedToWord } from "@/lib/word/tajweed-mapping";
import { getTajweedRule } from "@/lib/word/tajweed-labels";
import { useWordTabLoad, WordTabEmpty, WordTabError, WordTabLoading } from "./word-tab-state";

type Props = {
  surah: number;
  ayah: number;
  wordPos: number;
};

type ResolvedRule = {
  ruleId: string;
  color: string;
  name: string;
  /** The Arabic term, shown under the English name in the English interface. */
  arabicTerm: string | null;
  short: string;
  description: string;
};

export function TajweedTab({ surah, ayah, wordPos }: Props) {
  const db = useDatabase();
  const s = useStrings();
  const { uiLanguage, effectiveTheme, isRTL } = useSettings();
  const isArabicMode = uiLanguage === "ar";
  // Web draws the active page palette; native keeps the Classic colours its fallback font uses.
  const tajweedColorTheme = Platform.OS === "web" ? effectiveTheme : "white";
  const load = useWordTabLoad<ResolvedRule[]>(
    `${surah}:${ayah}:${wordPos}:${isArabicMode ? "ar" : "en"}:${tajweedColorTheme}`,
    async () => {
      const [annotations, textUthmani] = await Promise.all([
        fetchWordTajweed(db, surah, ayah),
        fetchTextUthmani(db, surah, ayah),
      ]);
      if (!textUthmani || annotations.length === 0) return [];
      const wordRules = mapTajweedToWord(textUthmani, annotations, wordPos);
      const uniqueKeys = [...new Set(wordRules.map((rule) => rule.rule))];
      if (isArabicMode) {
        const fetched = await Promise.all(uniqueKeys.map((k) => fetchTajweedRuleAr(db, k)));
        return uniqueKeys.map((ruleKey, i) => {
          const row = fetched[i];
          const fallback = getTajweedRule(ruleKey, tajweedColorTheme);
          return {
            ruleId: ruleKey,
            color: fallback.color,
            name: row?.name_ar ?? fallback.arabic,
            arabicTerm: null,
            short: row?.short_ar ?? "",
            description: row?.description_ar ?? fallback.description,
          };
        });
      }
      const fetched = await Promise.all(uniqueKeys.map((k) => fetchTajweedRuleEn(db, k)));
      return uniqueKeys.map((ruleKey, i) => {
        const row = fetched[i];
        const fallback = getTajweedRule(ruleKey, tajweedColorTheme);
        return {
          ruleId: ruleKey,
          color: fallback.color,
          name: row?.name ?? fallback.english,
          arabicTerm: row?.name_ar?.trim() || fallback.arabic || null,
          short: row?.short ?? "",
          description: row?.description ?? fallback.description,
        };
      });
    },
    "[TajweedTab] Failed to load tajweed:",
  );

  if (load.status === "loading") return <WordTabLoading show={load.showLoading} label={s.loading} />;
  if (load.status === "error") {
    return <WordTabError message={s.genericActionFailed} retryLabel={s.detailRetry} onRetry={load.retry} isRTL={isRTL} />;
  }

  // Missing annotations say only that none are recorded, never that no rule applies.
  if (load.data.length === 0) {
    return <WordTabEmpty label={s.noTajweedRules} rtl={isRTL} textClassName="text-warm-500 dark:text-neutral-400 text-sm text-center" />;
  }

  return (
    <View className="py-4 px-1">
      {load.data.map((rule) => (
        <View key={rule.ruleId} className="mb-3 p-3 rounded-2xl bg-surface-high dark:bg-surface-dark-high">
          <View
            className="items-center gap-2 mb-1"
            style={{ direction: "ltr", flexDirection: isArabicMode ? "row-reverse" : "row" }}
          >
            <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: rule.color }} />
            <Text
              className="text-base font-semibold text-charcoal dark:text-neutral-100"
              style={{ writingDirection: isArabicMode ? "rtl" : "ltr" }}
            >
              {rule.name}
            </Text>
          </View>
          {rule.arabicTerm ? (
            <Text
              className="mb-1 text-sm text-warm-600 dark:text-neutral-300"
              style={{ writingDirection: "rtl", textAlign: "left" }}
            >
              {rule.arabicTerm}
            </Text>
          ) : null}
          {rule.short ? (
            <Text
              className="text-sm text-warm-600 dark:text-neutral-400 leading-6"
              style={{ writingDirection: isArabicMode ? "rtl" : "ltr", textAlign: isArabicMode ? "right" : "left" }}
            >
              {rule.short}
            </Text>
          ) : null}
          {rule.description ? (
            <Text
              className="text-sm text-charcoal dark:text-neutral-200 leading-7 mt-2"
              style={{ writingDirection: isArabicMode ? "rtl" : "ltr", textAlign: isArabicMode ? "right" : "left" }}
            >
              {rule.description}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}
