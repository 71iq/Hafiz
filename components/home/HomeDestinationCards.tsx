import type React from "react";
import { Pressable, Text, View } from "react-native";
import { BookMarked, BookOpen } from "lucide-react-native";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatAyahRef, toArabicNumber } from "@/lib/arabic";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { manropeStyle, mirroredRowStyle as mirroredFlexRow } from "@/lib/ui/direction";

/**
 * A header line that keeps its laid-out size while its value loads (B3-FIX H2): the line renders with
 * a stand-in value, transparent and hidden from screen readers, under a skeleton of the same box, or
 * under nothing when `bare`. Scaled system text scales the reserved line with it.
 */
export function ReservedLine({
  loaded,
  isDark,
  radius,
  bare = false,
  children,
}: {
  loaded: boolean;
  isDark: boolean;
  radius: number;
  bare?: boolean;
  children: React.ReactElement;
}) {
  if (loaded) return children;
  return (
    <View testID="home-header-reserved" pointerEvents="none">
      <View style={{ opacity: 0 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        {children}
      </View>
      {bare ? null : (
        <Skeleton
          isDark={isDark}
          borderRadius={radius}
          accessibilityElementsHidden
          style={{ position: "absolute", top: 2, bottom: 2, left: 0, right: 0 }}
        />
      )}
    </View>
  );
}

/** The header's one action: Study, Set up your plan, Study more or All decks. */
export function HeaderAction({
  label,
  icon,
  onPress,
  stacked,
}: {
  label: string;
  icon?: React.ReactNode;
  onPress: () => void;
  stacked: boolean;
}) {
  const { isRTL } = useSettings();
  return (
    <Pressable
      onPress={onPress}
      className={`min-h-[44px] rounded-full bg-primary-accent px-4 py-3 flex-row items-center gap-2 ${stacked ? "justify-center" : ""} ${isRTL ? "flex-row-reverse" : ""}`}
      accessibilityRole="button"
      style={({ pressed }) => ({ ...(isRTL ? { direction: "ltr" as const } : {}), transform: [{ scale: pressed ? 0.97 : 1 }] })}
    >
      {icon}
      <Text className="text-white" style={manropeStyle(12, "bold")} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Continue reading opens the saved ayah as one explicit target; a new reader gets a start card. */
export function ContinueReadingCard({
  resume,
  surahNames,
  onPress,
}: {
  resume: { surah: number; ayah: number; page: number } | null;
  surahNames: Readonly<Record<number, string>>;
  onPress: () => void;
}) {
  const { isDark, isRTL } = useSettings();
  const s = useStrings();
  const localNumber = (value: number) => (isRTL ? toArabicNumber(value) : value.toLocaleString());

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
      className="mb-6"
    >
      <Card elevation="low" className="p-4 rounded-3xl">
        <View className="items-center gap-3" style={mirroredFlexRow(isRTL)}>
          <View className="w-11 h-11 rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 items-center justify-center">
            <BookOpen size={18} color={isDark ? "#2dd4bf" : "#0d9488"} />
          </View>
          <View className={`flex-1 ${isRTL ? "items-end" : "items-start"}`}>
            <Text
              className="text-warm-400 dark:text-neutral-400 uppercase"
              // Letter spacing would break the joins between Arabic letters.
              style={[manropeStyle(10, "semibold"), { letterSpacing: isRTL ? 0 : 1.5 }]}
            >
              {s.continueReading}
            </Text>
            {resume ? (
              <>
                <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(15, "semibold", { dir: isRTL })}>
                  {`${surahNames[resume.surah] ? interpolate(s.surahNamed, { name: surahNames[resume.surah] }) : localNumber(resume.surah)}${isRTL ? "، " : " · "}${formatAyahRef(isRTL, resume.surah, resume.ayah)}`}
                </Text>
                <Text className="text-warm-400 dark:text-neutral-400" style={manropeStyle(12, "medium", { dir: isRTL })}>
                  {interpolate(s.pageN, { n: localNumber(resume.page) })}
                </Text>
              </>
            ) : (
              <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(15, "semibold", { dir: isRTL })}>
                {s.homeStartReading}
              </Text>
            )}
          </View>
        </View>
      </Card>
    </Pressable>
  );
}

export function ReflectionJourneyCard({
  summary,
  onPress,
}: {
  summary: { totalLevels: number; completedLevels: number; currentLevelTitle: string | null };
  onPress: () => void;
}) {
  const { isDark, isRTL } = useSettings();
  const s = useStrings();
  const localNumber = (value: number) => (isRTL ? toArabicNumber(value) : value.toLocaleString());
  const journeyComplete = summary.totalLevels > 0 && summary.completedLevels >= summary.totalLevels;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
      className="mt-3 mb-6"
    >
      <Card elevation="low" className="p-4 rounded-3xl">
        <View className="items-center gap-3" style={mirroredFlexRow(isRTL)}>
          <View className="w-11 h-11 rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 items-center justify-center">
            <BookMarked size={18} color={isDark ? "#2dd4bf" : "#0d9488"} />
          </View>
          <View className={`flex-1 ${isRTL ? "items-end" : "items-start"}`}>
            <Text
              className="text-warm-400 dark:text-neutral-400 uppercase"
              style={[manropeStyle(10, "semibold"), { letterSpacing: isRTL ? 0 : 1.5 }]}
            >
              {journeyComplete
                ? s.homeJourneyComplete
                : interpolate(s.reflectionJourneyProgress, {
                    completed: localNumber(summary.completedLevels),
                    total: localNumber(summary.totalLevels),
                  })}
            </Text>
            <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(15, "semibold", { dir: isRTL })}>
              {s.reflectionJourneyTitle}
            </Text>
            <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(13, "regular", { dir: isRTL, lineHeight: 20 })}>
              {s.reflectionJourneySubtitle}
            </Text>
            {summary.currentLevelTitle && !journeyComplete ? (
              <Text className="text-charcoal dark:text-neutral-200" style={manropeStyle(13, "semibold", { dir: isRTL, lineHeight: 20 })}>
                {interpolate(s.reflectionJourneyCurrentLevel, { title: summary.currentLevelTitle })}
              </Text>
            ) : null}
          </View>
        </View>
      </Card>
    </Pressable>
  );
}
