import { useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { Download, X as XIcon } from "lucide-react-native";
import { Card } from "@/components/ui/Card";
import { useSettings } from "@/lib/settings/context";
import { useStrings } from "@/lib/i18n/useStrings";
import { textStartStyle } from "@/lib/ui/direction";

const ANDROID_LATEST_APK_URL = "https://hafizquran.app/downloads/android/hafiz.apk";

/**
 * Web Home card offering the Android APK download without bundling Android's in-app downloader.
 */
export function AppReleaseCard() {
  const s = useStrings();
  const { isDark, isRTL } = useSettings();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  const accent = isDark ? "#2dd4bf" : "#0d9488";

  return (
    <Card elevation="low" className="p-4 mb-6">
      <View className="items-start gap-3" style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}>
        <View className="w-10 h-10 rounded-full bg-primary-accent/10 dark:bg-primary-bright/15 items-center justify-center">
          <Download size={18} color={accent} />
        </View>
        <View className="flex-1" style={{ alignItems: isRTL ? "flex-end" : "flex-start" }}>
          <Text
            className="text-charcoal dark:text-neutral-200"
            style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14, ...textStartStyle(isRTL) }}
            numberOfLines={1}
          >
            {s.appDownloadTitle}
          </Text>
          <Text
            className="text-warm-400 dark:text-neutral-500 mt-0.5 mb-3"
            style={{
              fontFamily: "Manrope_400Regular",
              fontSize: 12,
              lineHeight: 18,
              ...textStartStyle(isRTL),
            }}
          >
            {s.appDownloadSubtitle}
          </Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`${s.appDownloadButton}, ${s.appDownloadTitle}`}
            onPress={() => void Linking.openURL(ANDROID_LATEST_APK_URL)}
            className="rounded-full bg-primary-accent px-4 py-1.5"
            style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.97 : 1 }] })}
          >
            <Text className="text-white" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 12 }}>
              {s.appDownloadButton}
            </Text>
          </Pressable>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={s.genericClose}
          onPress={() => setDismissed(true)}
          hitSlop={8}
          className="w-7 h-7 items-center justify-center"
        >
          <XIcon size={14} color={isDark ? "#737373" : "#8B8178"} />
        </Pressable>
      </View>
    </Card>
  );
}
