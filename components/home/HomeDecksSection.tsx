import type React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Languages,
  List,
  PenLine,
  Settings2,
  type LucideIcon,
} from "lucide-react-native";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { toArabicNumber } from "@/lib/arabic";
import { MEANINGS_DECK_ID, type getDeckTodayStats } from "@/lib/fsrs/queries";
import { SMART_DECK_IDS, type BuiltInDeckFilter, type SmartDeckId } from "@/lib/fsrs/smart-decks";
import { formatNumber, formatSurahs } from "@/lib/i18n/count";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { manropeStyle, mirroredRowStyle as mirroredFlexRow } from "@/lib/ui/direction";
import { mutedIconColor } from "@/lib/ui/theme-icons";

/** A deck's queue for the rest of today; `total` is the deck's size, kept for the empty-deck checks. */
export type DeckTodayCounts = Awaited<ReturnType<typeof getDeckTodayStats>>;

export type SmartDeckDisplay = {
  id: SmartDeckId;
  title: string;
  subtitle: string;
  icon: LucideIcon;
  filter: BuiltInDeckFilter;
} & DeckTodayCounts;

/** Decks a setting can leave out of daily study (SPEC 3.6, 3.7); the others are always in it or never. */
const SWITCHABLE_DECKS: readonly string[] = [MEANINGS_DECK_ID, SMART_DECK_IDS.qiraat, SMART_DECK_IDS.reasonsOfRevelation];

export function HomeDecksSection({
  decksOpen,
  decksLoaded,
  dailyDeckIds,
  smartDecks,
  vocabStats,
  inboxCount,
  surahNames,
  compactDeckCards,
  showDeckLabels,
  onToggleOpen,
  onLayoutY,
  onOpenStudySettings,
  onStartReview,
  onConfigureFilter,
  onConfigureReviewSettings,
  onShowDeckCards,
  onOpenMistakes,
}: {
  decksOpen: boolean;
  decksLoaded: boolean;
  dailyDeckIds: readonly string[];
  smartDecks: readonly SmartDeckDisplay[];
  vocabStats: DeckTodayCounts;
  inboxCount: number;
  surahNames: Readonly<Record<number, string>>;
  compactDeckCards: boolean;
  showDeckLabels: boolean;
  onToggleOpen: () => void;
  onLayoutY: (y: number) => void;
  onOpenStudySettings: () => void;
  onStartReview: (deckId: string) => void;
  onConfigureFilter: (deckId: SmartDeckId) => void;
  onConfigureReviewSettings: (target: { id: string; title: string }) => void;
  onShowDeckCards: (target: { id: string; title: string }) => void;
  onOpenMistakes: () => void;
}) {
  const { isDark, isRTL, uiLanguage, effectiveTheme } = useSettings();
  const s = useStrings();
  const localNumber = (value: number) => (isRTL ? toArabicNumber(value) : value.toLocaleString());

  const getSmartFilterLabel = (filter: BuiltInDeckFilter): string => {
    if (filter.type === "surah") {
      const ranges = filter.ranges ?? [];
      if (ranges.length === 1 && filter.surahs.length === 1) {
        const range = ranges[0];
        return `${surahNames[range.surah] ?? localNumber(range.surah)} ${localNumber(range.ayahStart)}-${localNumber(range.ayahEnd)}`;
      }
      if (filter.surahs.length === 1 && ranges.length === 0) {
        const n = filter.surahs[0];
        return surahNames[n] ?? localNumber(n);
      }
      return formatSurahs(filter.surahs.length, uiLanguage);
    }
    if (filter.type === "juz") {
      return interpolate(s.homeScopeJuz, { list: filter.juzNumbers.map(localNumber).join(isRTL ? "، " : ", ") });
    }
    return s.smartDeckFilterAll;
  };

  // SPEC 3.3: the daily decks first, then Retention, then the decks a setting left out.
  const deckOrder = [...dailyDeckIds, SMART_DECK_IDS.retention, ...SWITCHABLE_DECKS.filter((id) => !dailyDeckIds.includes(id))];
  const deckIsOff = (deckId: string) => SWITCHABLE_DECKS.includes(deckId) && !dailyDeckIds.includes(deckId);
  const orderedDecks = deckOrder.flatMap((deckId) =>
    deckId === MEANINGS_DECK_ID ? [{ id: deckId, total: vocabStats.total }] : smartDecks.filter((deck) => deck.id === deckId),
  );
  const decksWithCards = orderedDecks.filter((deck) => deck.total > 0);
  const emptyDecks = orderedDecks.filter((deck) => deck.total === 0 && deck.id !== MEANINGS_DECK_ID);

  const renderSmartDeck = (deck: SmartDeckDisplay) => (
    <DeckCard
      key={deck.id}
      icon={deck.icon}
      title={deck.title}
      subtitle={`${deck.subtitle} · ${getSmartFilterLabel(deck.filter)}`}
      stats={deck}
      off={deckIsOff(deck.id)}
      onOpenSetting={onOpenStudySettings}
      onStartReview={() =>
        // Only future cards: open the card list to inspect them instead of an empty session.
        deck.dueCount + deck.newCount > 0
          ? onStartReview(deck.id)
          : onShowDeckCards({ id: deck.id, title: deck.title })
      }
      onConfigure={() => onConfigureFilter(deck.id)}
      onShowCards={() => onShowDeckCards({ id: deck.id, title: deck.title })}
      settingsLabel={s.homeDeckFilterLabel}
      settingsAccessibilityLabel={interpolate(s.homeDeckFilterSettings, { deck: deck.title })}
      compact={compactDeckCards}
      showLabels={showDeckLabels}
    />
  );

  return (
    <>
      {/* SPEC 3.3: every deck, collapsed by default. Study above covers the daily ones. */}
      <View onLayout={(event) => onLayoutY(event.nativeEvent.layout.y)} className="mb-3">
        <Pressable
          onPress={onToggleOpen}
          accessibilityRole="button"
          accessibilityState={{ expanded: decksOpen }}
          className="min-h-[44px] items-center gap-2"
          style={({ pressed }) => ({ ...mirroredFlexRow(isRTL), opacity: pressed ? 0.7 : 1 })}
        >
          <Text className="text-charcoal dark:text-neutral-100" accessibilityRole="header" style={manropeStyle(16, "semibold", { dir: isRTL })}>
            {s.studyAllDecks}
          </Text>
          {decksOpen ? (
            <ChevronDown size={18} color={mutedIconColor(effectiveTheme)} />
          ) : isRTL ? (
            <ChevronLeft size={18} color={mutedIconColor(effectiveTheme)} />
          ) : (
            <ChevronRight size={18} color={mutedIconColor(effectiveTheme)} />
          )}
        </Pressable>
      </View>

      {!decksOpen ? null : decksLoaded ? (
        <>
          <View className="gap-2 mb-3">
            {decksWithCards.map((deck) =>
              deck.id === MEANINGS_DECK_ID ? (
                <DeckCard
                  key={deck.id}
                  icon={Languages}
                  title={s.vocabDeckTitle}
                  subtitle={s.vocabDeckSubtitle}
                  stats={vocabStats}
                  off={deckIsOff(MEANINGS_DECK_ID)}
                  onOpenSetting={onOpenStudySettings}
                  onStartReview={() =>
                    vocabStats.dueCount + vocabStats.newCount > 0
                      ? onStartReview(MEANINGS_DECK_ID)
                      : onShowDeckCards({ id: MEANINGS_DECK_ID, title: s.vocabDeckTitle })
                  }
                  onConfigure={() => onConfigureReviewSettings({ id: MEANINGS_DECK_ID, title: s.vocabDeckTitle })}
                  onShowCards={() => onShowDeckCards({ id: MEANINGS_DECK_ID, title: s.vocabDeckTitle })}
                  settingsLabel={s.homeDeckSettingsLabel}
                  settingsAccessibilityLabel={interpolate(s.homeDeckSettingsFor, { deck: s.vocabDeckTitle })}
                  compact={compactDeckCards}
                  showLabels={showDeckLabels}
                />
              ) : (
                renderSmartDeck(deck as SmartDeckDisplay)
              ),
            )}
            {/* Mistakes marked in review wait here; remediation due today is plan work under Study. */}
            {inboxCount > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={onOpenMistakes}
                style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
              >
                <Card elevation="low" className="px-4 py-3 rounded-3xl">
                  <View className="items-center gap-3 min-h-[40px]" style={mirroredFlexRow(isRTL)}>
                    <View className="w-10 h-10 rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 items-center justify-center">
                      <PenLine size={18} color={isDark ? "#2dd4bf" : "#0d9488"} />
                    </View>
                    <Text className="flex-1 text-charcoal dark:text-neutral-200" style={manropeStyle(14, "semibold", { dir: isRTL })}>
                      {interpolate(s.hifzInboxCount, { n: formatNumber(inboxCount, uiLanguage) })}
                    </Text>
                    <Text className="text-primary-muted dark:text-primary-bright" style={manropeStyle(13, "bold")}>
                      {s.hifzInboxAction}
                    </Text>
                  </View>
                </Card>
              </Pressable>
            ) : null}
          </View>
          {emptyDecks.length > 0 ? (
            <>
              <View className={`mt-3 mb-2 ${isRTL ? "items-end" : "items-start"}`} style={{ direction: "ltr" }}>
                <Text className="text-warm-600 dark:text-neutral-400" accessibilityRole="header" style={manropeStyle(13, "semibold", { dir: isRTL })}>
                  {s.homeMoreDecks}
                </Text>
              </View>
              <View className="gap-2 mb-3">{emptyDecks.map((deck) => renderSmartDeck(deck as SmartDeckDisplay))}</View>
            </>
          ) : null}
        </>
      ) : (
        <View className="gap-2 mb-3" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} isDark={isDark} height={72} borderRadius={24} />
          ))}
        </View>
      )}
    </>
  );
}

/** A deck's card-list or settings control: 40 px, a 44 px target, and a visible label from 768 px. */
function DeckActionButton({
  icon,
  label,
  accessibilityLabel,
  showLabel,
  isRTL,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  accessibilityLabel: string;
  showLabel: boolean;
  isRTL: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={(event) => {
        event.stopPropagation?.();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      className={`h-10 min-w-10 rounded-full bg-surface-low dark:bg-surface-dark-low items-center justify-center gap-1.5 ${showLabel ? "px-3" : ""}`}
      style={mirroredFlexRow(isRTL)}
      hitSlop={2}
    >
      {icon}
      {showLabel ? <Text className="text-warm-700 dark:text-neutral-300" style={manropeStyle(12, "semibold")}>{label}</Text> : null}
    </Pressable>
  );
}

/**
 * A deck card whose body starts its review. The start target sits behind the content instead of
 * wrapping it, so the card-list and settings buttons are siblings rather than buttons nested inside
 * a button (invalid on web and read as one control by screen readers). Content ignores touches so
 * taps on the text reach the start target.
 */
function DeckCard({
  icon: Icon,
  title,
  subtitle,
  stats,
  off,
  onOpenSetting,
  onStartReview,
  onConfigure,
  onShowCards,
  settingsLabel,
  settingsAccessibilityLabel,
  compact,
  showLabels,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  stats: DeckTodayCounts;
  off: boolean;
  onOpenSetting: () => void;
  onStartReview: () => void;
  onConfigure: () => void;
  onShowCards: () => void;
  settingsLabel: string;
  settingsAccessibilityLabel: string;
  compact: boolean;
  showLabels: boolean;
}) {
  const { isDark, isRTL, effectiveTheme } = useSettings();
  const s = useStrings();
  const mutedIcon = mutedIconColor(effectiveTheme);
  const canStart = stats.total > 0;
  const row = mirroredFlexRow(isRTL);
  const passiveIcon = (
    <View style={{ pointerEvents: "none" }}>
      <View className="w-10 h-10 rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 items-center justify-center">
        <Icon size={18} color={isDark ? "#2dd4bf" : "#0d9488"} />
      </View>
    </View>
  );
  const passiveText = (
    <View style={{ flex: 1, minWidth: 0, pointerEvents: "none" }}>
      <View className={`flex-1 ${isRTL ? "items-end" : "items-start"}`} style={{ minWidth: 0 }}>
        <Text className="text-charcoal dark:text-neutral-200" style={manropeStyle(14, "semibold", { dir: isRTL })} numberOfLines={compact ? undefined : 1}>
          {title}
        </Text>
        <Text className="text-warm-400 dark:text-neutral-400 mt-0.5" style={manropeStyle(11, "regular", { dir: isRTL, lineHeight: 16 })} numberOfLines={compact ? undefined : 1}>
          {subtitle}
        </Text>
      </View>
    </View>
  );
  const actionNodes = (
    <View className="flex-row items-center gap-1" style={row}>
      <DeckActionButton
        icon={<List size={14} color={mutedIcon} />}
        label={s.homeDeckCardsLabel}
        accessibilityLabel={interpolate(s.progressOpenDeckCards, { deck: title })}
        showLabel={showLabels}
        isRTL={isRTL}
        onPress={onShowCards}
      />
      <DeckActionButton
        icon={<Settings2 size={14} color={mutedIcon} />}
        label={settingsLabel}
        accessibilityLabel={settingsAccessibilityLabel}
        showLabel={showLabels}
        isRTL={isRTL}
        onPress={onConfigure}
      />
    </View>
  );
  const trailingNode = off ? (
    <Pressable
      onPress={(event) => {
        event.stopPropagation?.();
        onOpenSetting();
      }}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${s.studyDeckOff}. ${s.studyDeckOffHint}`}
      className="h-10 px-3 rounded-full border border-warm-300 dark:border-neutral-700 items-center justify-center"
      style={row}
      hitSlop={2}
    >
      <Text className="text-warm-700 dark:text-neutral-300" style={manropeStyle(12, "semibold")}>
        {s.studyDeckOff}
      </Text>
    </Pressable>
  ) : (
    <View style={{ pointerEvents: "none" }}>
      <DeckStats stats={stats} isDark={isDark} isRTL={isRTL} />
    </View>
  );

  return (
    <Card elevation="low" className="px-4 py-3 rounded-3xl" style={{ opacity: canStart ? 1 : 0.55 }}>
      <Pressable
        onPress={canStart ? onStartReview : undefined}
        disabled={!canStart}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: !canStart }}
        style={({ pressed }) => [
          StyleSheet.absoluteFill,
          { backgroundColor: pressed && canStart ? "rgba(13, 148, 136, 0.08)" : "transparent" },
        ]}
      />
      {compact ? (
        <View className="gap-3" pointerEvents="box-none">
          <View className="items-center gap-3" style={row} pointerEvents="box-none">
            {passiveIcon}
            {passiveText}
          </View>
          <View className="items-center justify-between gap-2" style={row} pointerEvents="box-none">
            {actionNodes}
            {trailingNode}
          </View>
        </View>
      ) : (
        <View className="items-center gap-3" style={row} pointerEvents="box-none">
          {passiveIcon}
          {passiveText}
          {actionNodes}
          {trailingNode}
        </View>
      )}
    </Card>
  );
}

function DeckStats({ stats: counts, isDark, isRTL }: { stats: DeckTodayCounts; isDark: boolean; isRTL: boolean }) {
  const s = useStrings();
  const stats = [
    { value: counts.newCount, label: s.deckCardsFilterNew, color: counts.newCount > 0 ? (isDark ? "#4ade80" : "#16a34a") : undefined },
    {
      value: counts.learningCount,
      label: s.deckCardsFilterLearning,
      color: counts.learningCount > 0 ? (isDark ? "#fbbf24" : "#d97706") : undefined,
    },
    { value: counts.reviewCount, label: s.deckCardsFilterReview, color: counts.reviewCount > 0 ? (isDark ? "#f87171" : "#dc2626") : undefined },
  ];
  const queued = counts.newCount + counts.dueCount;
  const availability =
    counts.heldBack > 0
      ? interpolate(s.deckHeldBackToday, { n: isRTL ? toArabicNumber(counts.heldBack) : String(counts.heldBack) })
      : counts.total === 0
        ? s.homeDeckNoCards
        : queued === 0
          ? s.homeDeckNothingDue
          : null;
  return (
    <View className={isRTL ? "items-end" : "items-start"} style={{ gap: 2 }}>
      <View
        accessible
        accessibilityLabel={[...stats.map((stat) => `${stat.value} ${stat.label}`), ...(availability ? [availability] : [])].join(", ")}
        className={`flex-row items-center gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
        style={{ direction: "ltr" }}
      >
        {stats.map((stat) => (
          <View key={stat.label} className="items-center min-w-[32px]">
            <Text
              className={stat.color ? "text-center" : "text-warm-500 dark:text-neutral-400 text-center"}
              style={[manropeStyle(14, "bold", { color: stat.color }), { fontVariant: ["tabular-nums"] }]}
            >
              {isRTL ? toArabicNumber(stat.value) : stat.value}
            </Text>
            <Text className="text-warm-500 dark:text-neutral-400 text-center" style={[manropeStyle(10, "medium"), { marginTop: 1 }]}>
              {stat.label}
            </Text>
          </View>
        ))}
      </View>
      {availability ? (
        <Text
          importantForAccessibility="no"
          accessibilityElementsHidden
          className="text-warm-500 dark:text-neutral-400"
          style={manropeStyle(11, "medium", { dir: isRTL, align: "none" })}
        >
          {availability}
        </Text>
      ) : null}
    </View>
  );
}
