import { useCallback, useState } from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { GradingButtons } from "@/components/flashcards/GradingButtons";
import { HIDDEN, RecitationPage } from "@/components/hifz/RecitationPage";
import { HIFZ_OUTLINE_BORDER, HifzAlertText, HifzSessionHeaderRow } from "@/components/hifz/session-chrome";
import { formatAyahRef } from "@/lib/arabic";
import type { Grade } from "@/lib/fsrs/scheduler";
import type { PageToken } from "@/lib/hifz/page-data";
import type { SecondLook } from "@/lib/hifz/memorize";
import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { mutedIconColor } from "@/lib/ui/theme-icons";

const OUTLINE_BORDER = HIFZ_OUTLINE_BORDER;

type Props = {
  look: SecondLook;
  /** The look's place among today's due looks, from 0. */
  index: number;
  total: number;
  /** A grade is saving: the grade and skip actions wait for it. */
  busy: boolean;
  error: string | null;
  /** Close was pressed during a save and waits for it. */
  closePending: boolean;
  surahNames: ReadonlyMap<number, string>;
  isDark: boolean;
  isRTL: boolean;
  language: "en" | "ar";
  s: UIStrings;
  onClose: () => void;
  onGrade: (rating: Grade) => void;
  /** Go on to new lines. Nothing is saved, so the look stays due for the rest of the day. */
  onSkip: () => void;
  /** A new lesson follows when the look is skipped, so the skip says where it goes. */
  continuesToNewLines: boolean;
};

/**
 * SBQ-03, the second look: recite lines memorized earlier today from memory, check them against the
 * page and grade the recall, before any new lines. Laid out like the new memorization lesson it precedes. Give
 * it a key per look, so the check starts hidden for each one.
 */
export function MemorizeSecondLook({
  look,
  index,
  total,
  busy,
  error,
  closePending,
  surahNames,
  isDark,
  isRTL,
  language,
  s,
  onClose,
  onGrade,
  onSkip,
  continuesToNewLines,
}: Props) {
  const { width } = useWindowDimensions();
  const pageWidth = Math.min(width, 640);
  const dir = isRTL ? "rtl" : "ltr";
  const [shown, setShown] = useState(false);
  // Teal text under 14 px uses the darker token in light mode.
  const accent = isDark ? "#2dd4bf" : "#0f766e";
  const { effectiveTheme } = useSettings();
  const muted = mutedIconColor(effectiveTheme);
  const ayahLabel = useCallback((token: PageToken) => formatAyahRef(isRTL, token.surah, token.ayah), [isRTL]);
  // An Arabic comma in Arabic: beside Arabic-Indic digits a middle dot reads as a zero.
  const portion = `${interpolate(s.hifzPageN, { n: formatNumber(look.page, language) })}${language === "ar" ? "، " : " · "}${interpolate(
    s.hifzMemorizeLines,
    {
      from: formatNumber(look.fromLine, language),
      to: formatNumber(look.toLine, language),
    },
  )}`;

  return (
    <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
      <View className="items-center">
        <View style={{ width: "100%", maxWidth: pageWidth }}>
          <HifzSessionHeaderRow
            dir={dir}
            title={portion}
            onClose={onClose}
            closePending={closePending}
            closeLabel={s.genericClose}
            iconColor={muted}
            className="items-center justify-between px-2 pt-3 pb-2"
          />
        </View>
      </View>

      {/* Title, page card and actions all start 8 px inside the page column, as in the hifz review. */}
      <ScrollView contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: 8, gap: 14, alignItems: "center" }}>
        <View style={{ width: "100%", maxWidth: pageWidth - 16, gap: 6 }}>
          <Text
            dir={dir}
            style={{ fontFamily: "NotoSerif_700Bold", fontSize: 21, lineHeight: 30 }}
            className="text-charcoal dark:text-neutral-100"
          >
            {s.hifzSecondLookTitle}
          </Text>
          {/* Readable at 4.5:1 in both themes; the shared muted tone is lighter. */}
          <Text dir={dir} variant="muted" className="text-warm-700 dark:text-neutral-400" style={{ lineHeight: 20 }}>
            {s.hifzSecondLookHint}
          </Text>
          {total > 1 ? (
            <Text dir={dir} variant="caption" style={{ color: accent }}>
              {interpolate(s.hifzSecondLookCount, {
                n: formatNumber(index + 1, language),
                total: formatNumber(total, language),
              })}
            </Text>
          ) : null}
        </View>

        <Card elevation="low" className="py-4 rounded-3xl" style={{ width: pageWidth - 16 }}>
          <RecitationPage
            page={look.pageData}
            level={4}
            reveal={shown ? { ...HIDDEN, all: true } : HIDDEN}
            lineNumbers={look.lineNumbers}
            surahNames={surahNames}
            isDark={isDark}
            width={pageWidth - 16}
            wordLabel={ayahLabel}
          />
        </Card>

      </ScrollView>

      <View className="px-2 pt-3 pb-4 border-t border-surface-high dark:border-surface-dark-high items-center">
        <View style={{ width: "100%", maxWidth: pageWidth - 16, gap: 10 }}>
          {/* A failed save shows here, by the grade the person just pressed. */}
          <HifzAlertText message={error} dir={dir} />
          {shown ? (
            <GradingButtons onGrade={onGrade} previews={{}} isDark={isDark} s={s} disabled={busy} />
          ) : (
            <Button label={s.hifzDrillShow} onPress={() => setShown(true)} />
          )}
          <Button variant="outline" className={OUTLINE_BORDER} label={continuesToNewLines ? s.hifzSecondLookSkipToNew : s.hifzSecondLookSkipForNow} onPress={onSkip} disabled={busy} />
          <Text dir={dir} align="center" variant="caption" className="text-warm-700 dark:text-neutral-400" style={{ lineHeight: 18 }}>
            {/* Skipping skips every look still to come, so the hint counts them. */}
            {total - index > 1 ? s.hifzSecondLooksSkipHint : s.hifzSecondLookSkipHint}
          </Text>
        </View>
      </View>
    </SafeAreaView>
  );
}
