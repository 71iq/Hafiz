import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Sparkles } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { OverlayBody, OverlayFooter, ResponsiveOverlay } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { useNoticeBlocked } from "@/components/ui/OperationNoticeProvider";
import { offAppQueue } from "@/lib/habit/off-app-queue";
import { Toast } from "@/components/ui/Toast";
import { useSettings } from "@/lib/settings/context";
import { interpolate, stringByKey, useStrings } from "@/lib/i18n/useStrings";
import { formatNumber } from "@/lib/i18n/count";
import { getAchievementDefinition } from "@/lib/achievements/catalog";
import { celebrationTier } from "@/lib/achievements/celebration";
import { accentIconColor } from "@/lib/ui/theme-icons";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { achievementIcons, achievementNumber } from "./AchievementBadge";

type Props = {
  id: string;
  moreCount: number;
  onDismiss: () => void;
  onOpen: () => void;
  zayt?: ReactNode;
};

export function AchievementNotice({ id, moreCount, onDismiss, onOpen, zayt }: Props) {
  const { isRTL, effectiveTheme, uiLanguage, isDark } = useSettings();
  const s = useStrings();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const noticeBlocked = useNoticeBlocked();
  const undo = useSyncExternalStore(offAppQueue.subscribe, offAppQueue.pending, offAppQueue.pending);
  const button = useRef<View>(null);
  const badge = getAchievementDefinition(id);
  if (!badge) return null;
  const dir = isRTL ? "rtl" : "ltr";
  const values = { n: formatNumber(achievementNumber(badge), uiLanguage) };
  const title = interpolate(stringByKey(s, badge.titleKey, badge.id), values);
  const tier = celebrationTier(id);
  const open = () => {
    onDismiss();
    onOpen();
  };
  if (tier === "toast") {
    if (noticeBlocked || undo) return null;
    const extra = moreCount ? " " + interpolate(s.homeAchievementMore, { n: formatNumber(moreCount, uiLanguage) }) : "";
    return (
      <Toast
        message={title + extra}
        duration={4000}
        top={insets.top + 68}
        onDismiss={onDismiss}
        dir={dir}
        action={{ label: s.achievementsViewAll, onPress: open }}
      />
    );
  }

  const special = tier === "special";
  const Icon = achievementIcons[badge.icon];
  const color = special ? (isDark ? "#FDDC91" : "#956213") : accentIconColor(effectiveTheme);
  return (
    <ResponsiveOverlay
      open
      onClose={onDismiss}
      phonePresentation={special ? "fullscreen" : "dialog"}
      desktopPresentation="dialog"
      initialFocusRef={button}
      maxWidth={special ? 540 : 420}
      dir={dir}
    >
      <OverlayBody
        contentContainerClassName="px-6 py-8"
        contentContainerStyle={{
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          minHeight: special && width < SIDEBAR_BREAKPOINT ? Math.max(0, height - 136) : undefined,
        }}
      >
        <View
          accessible={false}
          style={{
            alignItems: "center",
            justifyContent: "center",
            width: special ? 176 : 128,
            height: special ? 176 : 128,
          }}
        >
          <View
            style={{
              position: "absolute",
              width: "100%",
              height: "100%",
              borderRadius: 100,
              borderWidth: 1,
              borderColor: color + "44",
              backgroundColor: color + "0D",
            }}
          />
          <View
            style={{
              alignItems: "center",
              justifyContent: "center",
              width: "80%",
              height: "80%",
              borderRadius: 100,
              backgroundColor: color + "18",
            }}
          >
            {zayt ?? <Icon size={special ? 70 : 48} color={color} strokeWidth={1.65} />}
          </View>
          {special && (
            <>
              <Sparkles color={color} size={28} style={{ position: "absolute", end: 2, top: 6 }} />
              <Sparkles color={color} size={19} style={{ position: "absolute", start: 8, bottom: 8 }} />
            </>
          )}
        </View>
        <Text
          dir={dir}
          align="center"
          variant="label-lg"
          style={special ? { color } : undefined}
          className="text-primary-muted dark:text-primary-bright"
        >
          {s.achievementUnlocked}
        </Text>
        <Text
          dir={dir}
          align="center"
          accessibilityRole="header"
          variant="title-lg"
          style={{ fontFamily: "Manrope_700Bold", fontSize: special ? 30 : 24, lineHeight: special ? 42 : 34 }}
        >
          {title}
        </Text>
        <Text dir={dir} align="center" className="text-warm-700 dark:text-neutral-300">
          {interpolate(stringByKey(s, badge.descriptionKey), values)}
        </Text>
      </OverlayBody>
      <OverlayFooter dir={dir}>
        <View style={{ flex: 1, gap: 6 }}>
          <Button ref={button} dir={dir} label={s.studyContinue} onPress={onDismiss} />
          <Button variant="ghost" dir={dir} label={s.achievementsViewAll} onPress={open} />
        </View>
      </OverlayFooter>
    </ResponsiveOverlay>
  );
}
