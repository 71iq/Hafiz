import { Pressable, Text, View } from "react-native";
import { BarChart3, ChevronLeft, ChevronRight } from "lucide-react-native";
import { Card } from "@/components/ui/Card";
import { useSettings } from "@/lib/settings/context";
import { formatNumber } from "@/lib/i18n/count";
import { interpolate } from "@/lib/i18n/useStrings";
import { mutedIconColor } from "@/lib/ui/theme-icons";
import type { UIStrings } from "@/lib/i18n/strings";
import type { DefaultDeckProgressItem, DefaultDeckProgressKey } from "@/lib/profile/progress";
import { manropeStyle } from "@/lib/ui/direction";

type DefaultDeckProgressStrings = Pick<
  UIStrings,
  | "smartDeckRetentionTitle"
  | "smartDeckMutashabihatTitle"
  | "smartDeckSimilarTailsTitle"
  | "smartDeckQiraatTitle"
  | "smartDeckReasonsTitle"
  | "achievementCategory.vocab"
  | "vocabDeckTitle"
  | "progressDefaultDecks"
  | "flashcardsTotalCards"
  | "progressDeckStarted"
  | "flashcardsNewCards"
  | "progressDefaultDecksEmpty"
  | "deckCardsFilterDue"
  | "progressDeckNotDaily"
> &
  Partial<Pick<UIStrings, "progressOpenDeckCards">>;

type Props = {
  items: DefaultDeckProgressItem[];
  isDark: boolean;
  isRTL: boolean;
  s: DefaultDeckProgressStrings;
  className?: string;
  /** Opens a deck's card list. Without it the rows are read-only, as on a profile. */
  onOpenDeck?: (item: DefaultDeckProgressItem, title: string) => void;
};

export function DefaultDeckProgressChart({
  items,
  isDark,
  isRTL,
  s,
  className = "p-5 mb-6",
  onOpenDeck,
}: Props) {
  const titles: Record<DefaultDeckProgressKey, string> = {
    retention: s.smartDeckRetentionTitle,
    mutashabihat: s.smartDeckMutashabihatTitle,
    similarTails: s.smartDeckSimilarTailsTitle,
    qiraat: s.smartDeckQiraatTitle,
    reasonsOfRevelation: s.smartDeckReasonsTitle,
    vocabulary: s["achievementCategory.vocab"] ?? s.vocabDeckTitle,
  };
  // Digits follow the interface language; toLocaleString would follow the device locale.
  const { uiLanguage } = useSettings();
  const totalCards = items.reduce((sum, item) => sum + item.total, 0);
  const rowFlexStyle = {
    direction: "ltr" as const,
    flexDirection: isRTL ? "row-reverse" as const : "row" as const,
  };

  return (
    <Card elevation="low" className={className}>
      <View className={`flex-row items-center gap-3 ${isRTL ? "flex-row-reverse" : ""}`} style={rowFlexStyle}>
        <View
          className="h-11 w-11 items-center justify-center rounded-full"
          style={{ backgroundColor: isDark ? "rgba(45,212,191,0.12)" : "rgba(13,148,136,0.10)" }}
        >
          <BarChart3 size={20} color={isDark ? "#2dd4bf" : "#0d9488"} />
        </View>
        <View className={`min-w-0 flex-1 ${isRTL ? "items-end" : "items-start"}`}>
          <Text className="text-charcoal dark:text-neutral-200" style={manropeStyle(16, "bold", { dir: isRTL })}>
            {s.progressDefaultDecks}
          </Text>
          <Text className="mt-1 text-warm-400 dark:text-neutral-400" style={manropeStyle(12, "medium", { dir: isRTL })}>
            {`${s.flashcardsTotalCards}: ${formatNumber(totalCards, uiLanguage)}`}
          </Text>
        </View>
      </View>
      {totalCards > 0 ? (
        <View className="mt-5 gap-4">
          {items.map((item) => (
            <DefaultDeckProgressRow
              key={item.key}
              title={titles[item.key]}
              item={item}
              isRTL={isRTL}
              s={s}
              onPress={onOpenDeck ? () => onOpenDeck(item, titles[item.key]) : undefined}
            />
          ))}
        </View>
      ) : (
        <Text className="mt-5 text-warm-500 dark:text-neutral-400" style={manropeStyle(13, "medium", { dir: isRTL })}>
          {s.progressDefaultDecksEmpty}
        </Text>
      )}
    </Card>
  );
}

function DefaultDeckProgressRow({
  title,
  item,
  isRTL,
  s,
  onPress,
}: {
  title: string;
  item: DefaultDeckProgressItem;
  isRTL: boolean;
  s: DefaultDeckProgressStrings;
  onPress?: () => void;
}) {
  const { themeColors, uiLanguage, effectiveTheme } = useSettings();
  const Chevron = isRTL ? ChevronLeft : ChevronRight;
  const startedPct = item.total > 0 ? Math.round((item.startedCount / item.total) * 100) : 0;
  const barWidth = `${startedPct}%` as `${number}%`;
  const rowFlexStyle = {
    direction: "ltr" as const,
    flexDirection: isRTL ? "row-reverse" as const : "row" as const,
  };
  const metric = (label: string, value: number) => (
    <View
      key={label}
      className={`flex-row items-center gap-1.5 rounded-full px-2.5 py-1 ${isRTL ? "flex-row-reverse" : ""}`}
      style={{ ...rowFlexStyle, backgroundColor: themeColors.surfaceLow }}
    >
      <Text className="text-charcoal dark:text-neutral-200" style={[manropeStyle(11, "bold"), { fontVariant: ["tabular-nums"] }]}>
        {formatNumber(value, uiLanguage)}
      </Text>
      <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(10, "medium", { dir: isRTL })}>
        {label}
      </Text>
    </View>
  );
  const content = (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View className={`mb-2 flex-row items-center justify-between gap-3 ${isRTL ? "flex-row-reverse" : ""}`} style={rowFlexStyle}>
        <Text className="min-w-0 flex-1 text-charcoal dark:text-neutral-200" style={manropeStyle(13, "bold", { dir: isRTL })} numberOfLines={1}>
          {title}
        </Text>
        <Text className="text-warm-500 dark:text-neutral-400" style={[manropeStyle(12, "bold"), { fontVariant: ["tabular-nums"] }]}>
          {/* A bidi isolate keeps Arabic "٥ / ٥٣" in order, as on the achievements count. */}
          {`\u2066${formatNumber(item.startedCount, uiLanguage)} / ${formatNumber(item.total, uiLanguage)}\u2069`}
        </Text>
      </View>
      <View
        className="h-3 overflow-hidden rounded-full"
        // The track is pinned to ltr so flex-end is the right side; under an inherited rtl direction
        // it meant the left and Arabic bars filled from the wrong end.
        style={{ backgroundColor: themeColors.surfaceHigh, direction: "ltr" }}
      >
        <View className="h-full rounded-full" style={{ width: barWidth, alignSelf: isRTL ? "flex-end" : "flex-start", backgroundColor: item.color }} />
      </View>
      <View className={`mt-2 flex-row flex-wrap gap-2 ${isRTL ? "flex-row-reverse" : ""}`} style={rowFlexStyle}>
        {metric(s.progressDeckStarted, item.startedCount)}
        {metric(s.flashcardsNewCards, item.newCount)}
        {/* A deck outside daily study is not work waiting, so it shows no due count (SPEC 3.3). */}
        {item.daily ? (
          metric(s.deckCardsFilterDue, item.dueCount)
        ) : (
          <Text className="self-center text-warm-500 dark:text-neutral-400" style={manropeStyle(11, "medium", { dir: isRTL, align: "none" })}>
            {s.progressDeckNotDaily}
          </Text>
        )}
      </View>
    </View>
  );
  if (!onPress) return content;
  // Each row opens its deck's card list; the chevron points toward the reading end.
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={s.progressOpenDeckCards ? interpolate(s.progressOpenDeckCards, { deck: title }) : title}
      onPress={onPress}
      className={`flex-row items-center gap-2 rounded-2xl ${isRTL ? "flex-row-reverse" : ""}`}
      style={({ pressed }) => ({ ...rowFlexStyle, minHeight: 44, opacity: pressed ? 0.75 : 1 })}
    >
      {content}
      <Chevron size={18} color={mutedIconColor(effectiveTheme)} />
    </Pressable>
  );
}
