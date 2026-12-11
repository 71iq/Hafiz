import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Undo2 } from "lucide-react-native";
import { WEAK_SPOT_DARK, WEAK_SPOT_LIGHT } from "@/components/mushaf/WordToken";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatAyahRef, toArabicNumber } from "@/lib/arabic";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { useSettings, withThemeOpacity } from "@/lib/settings/context";
import { manropeStyle, mirroredRowStyle } from "@/lib/ui/direction";

export function MushafLoadingSkeleton() {
  const s = useStrings();
  return (
    <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark" edges={["top"]}>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={s.loadingQuran}
        className="w-full self-center gap-5 px-4 pt-10"
        style={{ maxWidth: 840 }}
      >
        <Skeleton height={148} borderRadius={24} />
        <Skeleton height={112} borderRadius={16} />
        <Skeleton height={112} borderRadius={16} />
      </View>
    </SafeAreaView>
  );
}

/** With the controls hidden, a thin band keeps the surah and juz in view, in both views. */
export function MushafHiddenChromeBand({
  topInset,
  isPageMode,
  indicator,
}: {
  topInset: number;
  isPageMode: boolean;
  indicator: { name: string | null; juz: number | null; hizb: number | null };
}) {
  const { isRTL, themeSurface } = useSettings();
  const s = useStrings();
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: Platform.OS === "web" ? 0 : topInset,
        left: 0,
        right: 0,
        paddingHorizontal: 12,
        paddingVertical: 8,
        backgroundColor: withThemeOpacity(themeSurface, 0.95),
        ...mirroredRowStyle(isRTL),
        justifyContent: "space-between",
        alignItems: "center",
      }}
    >
      <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(12, "medium", { dir: isRTL, align: "none" })} numberOfLines={1}>
        {indicator.name ? `${s.tabSurah} ${indicator.name}` : ""}
      </Text>
      <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(12, "medium", { dir: isRTL, align: "none" })} numberOfLines={1}>
        {indicator.juz
          ? isPageMode && indicator.hizb
            ? `${s.tabJuz} ${isRTL ? toArabicNumber(indicator.juz) : indicator.juz} • ${s.readerHizb} ${isRTL ? toArabicNumber(indicator.hizb) : indicator.hizb}`
            : `${s.tabJuz} ${isRTL ? toArabicNumber(indicator.juz) : indicator.juz}`
          : ""}
      </Text>
    </View>
  );
}

/** One-time weak-spot explanation, above the page rail. */
export function MushafWeakSpotBanner({
  floatingPosition,
  bottom,
  isPhone,
  floatingRailSurface,
  onDismiss,
}: {
  floatingPosition: ViewStyle["position"];
  bottom: number;
  isPhone: boolean;
  floatingRailSurface: ViewStyle;
  onDismiss: () => void;
}) {
  const { isDark, isRTL } = useSettings();
  const s = useStrings();
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: floatingPosition,
        left: 0,
        right: 0,
        bottom,
        zIndex: 72,
        alignItems: "center",
        paddingHorizontal: isPhone ? 12 : 16,
      }}
    >
      <View
        accessibilityLiveRegion="polite"
        style={[
          {
            width: "100%",
            maxWidth: 520,
            ...mirroredRowStyle(isRTL),
            alignItems: "center",
            gap: 10,
            borderRadius: 18,
            paddingVertical: 8,
            paddingHorizontal: 14,
          },
          floatingRailSurface,
        ]}
      >
        <View style={{ width: 16, height: 2, borderRadius: 1, backgroundColor: isDark ? WEAK_SPOT_DARK : WEAK_SPOT_LIGHT }} />
        <Text
          className="text-charcoal dark:text-neutral-100"
          style={[manropeStyle(13, "medium", { dir: isRTL, lineHeight: 18 }), { flex: 1 }]}
        >
          {s.habitWeakSpotNote}
        </Text>
        <Pressable onPress={onDismiss} accessibilityRole="button" className="min-h-[44px] justify-center px-2">
          <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(13, "semibold")}>
            {s.habitWeakSpotNoteDismiss}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

/** C06 "Back to where I was": one captured position, for five seconds after an explicit jump. */
export function MushafReturnPill({
  floatingPosition,
  bottom,
  floatingRailSurface,
  onPress,
}: {
  floatingPosition: ViewStyle["position"];
  bottom: number;
  floatingRailSurface: ViewStyle;
  onPress: () => void;
}) {
  const { isDark, isRTL } = useSettings();
  const s = useStrings();
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: floatingPosition,
        left: 0,
        right: 0,
        bottom,
        zIndex: 73,
        alignItems: "center",
        paddingHorizontal: 16,
      }}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLiveRegion="polite"
        accessibilityLabel={s.readerBackToWhereIWas}
        className="min-h-[44px] items-center gap-2 rounded-full px-4"
        style={({ pressed }) => [
          floatingRailSurface,
          { ...mirroredRowStyle(isRTL), opacity: pressed ? 0.85 : 1 },
        ]}
      >
        <Undo2 size={16} color={isDark ? "#2dd4bf" : "#0d9488"} />
        <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(14, "semibold", { dir: isRTL, align: "none" })}>
          {s.readerBackToWhereIWas}
        </Text>
      </Pressable>
    </View>
  );
}

export function MushafRetryJumpPill({
  floatingPosition,
  top,
  floatingRailSurface,
  target,
  onPress,
}: {
  floatingPosition: ViewStyle["position"];
  top: number;
  floatingRailSurface: ViewStyle;
  target: { surah: number; ayah: number };
  onPress: () => void;
}) {
  const { isRTL } = useSettings();
  const s = useStrings();
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: floatingPosition,
        left: 0,
        right: 0,
        top,
        zIndex: 73,
        alignItems: "center",
        paddingHorizontal: 16,
      }}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLiveRegion="polite"
        className="min-h-[44px] justify-center rounded-full px-4"
        style={floatingRailSurface}
      >
        <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(14, "semibold", { dir: isRTL, align: "none" })}>
          {interpolate(s.readerRetryJump, { ref: formatAyahRef(isRTL, target.surah, target.ayah) })}
        </Text>
      </Pressable>
    </View>
  );
}
