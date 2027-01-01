import { useEffect, useRef } from "react";
import { Animated, Easing, Platform, Share, useWindowDimensions, View } from "react-native";
import * as Clipboard from "@/lib/clipboard";
import { Sparkles } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { OverlayBody, OverlayFooter, OverlayHeader, ResponsiveOverlay } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import { SHARE_LINK } from "@/components/habit/ShareCardSheet";
import { renderCopy } from "@/lib/engagement/copy";
import { useSettings } from "@/lib/settings/context";
import { accentIconColor } from "@/lib/ui/theme-icons";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";

/** The rays open once behind the khatm, independently of the optional Zayt animation. */
function KhatmLight() {
  const { isDark } = useSettings();
  const gold = isDark ? "#FDDC91" : "#B37B1C";
  const reduced = useReducedMotionPreference();
  const scale = useRef(new Animated.Value(0.6)).current;
  useEffect(() => {
    if (reduced) {
      return;
    }
    const reveal = Animated.timing(scale, {
      toValue: 1,
      duration: 1100,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    reveal.start();
    return () => reveal.stop();
  }, [reduced, scale]);
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        alignItems: "center",
        justifyContent: "center",
        width: 210,
        height: 210,
        transform: [{ scale: reduced ? 1 : scale }],
      }}
    >
      <View
        style={{
          width: 170,
          height: 170,
          borderRadius: 85,
          borderWidth: 1,
          borderColor: gold + "55",
          backgroundColor: gold + "10",
        }}
      />
      {Array.from({ length: 24 }, (_, index) => (
        <View key={index} style={{ position: "absolute", height: 206, transform: [{ rotate: `${index * 15}deg` }] }}>
          <View style={{ width: 2, height: index % 2 ? 5 : 12, backgroundColor: gold, borderRadius: 1 }} />
        </View>
      ))}
    </Animated.View>
  );
}

/** The header and footer heights the phone body leaves room for, so the moment fills the screen. */
const PHONE_CHROME = 240;

type Props = {
  open: boolean;
  onClose: () => void;
  /** se.khatm.memorized, as the session end or Home rendered it. */
  title: string;
  /** se.khatm.dua, in a card of its own (D-23). */
  dua: string | null;
  language: "en" | "ar";
  showZayt: boolean;
  zaytSounds: boolean;
  /** 5.9: the lifetime tier whose trick A07 plays. */
  lifetimeTier: number;
  /** The Zayt presentation id, so a reopen of the same moment does not replay the glint. */
  presentationId: string;
  /** P-14: a child sees the moment without Share. */
  canShare: boolean;
  /** A copy on web without Web Share: the caller's toast, when it has one. */
  onCopied?: () => void;
};

/**
 * 6.5 khatm (GR2-02): the whole Quran memorized gets a screen of its own, opened over the session
 * end (or Home, when no session end showed it). Zayt plays A07 with the glint, the title says it once,
 * the du'a sits in its own card, never beside Zayt (D-23), and the user may share the line. Done
 * returns to the session end, whose card says the day as usual.
 */
export function KhatmMoment({
  open,
  onClose,
  title,
  dua,
  language,
  showZayt,
  zaytSounds,
  lifetimeTier,
  presentationId,
  canShare,
  onCopied,
}: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const { effectiveTheme } = useSettings();
  const accent = accentIconColor(effectiveTheme);
  const label = (key: string) => renderCopy(key, {}, { language }) ?? key;
  const { width, height } = useWindowDimensions();
  // ResponsiveOverlay's fullscreen sizes to its content; on a phone the body fills the screen and
  // centers the moment, so it reads as a screen of its own rather than a dialog.
  const phoneBody =
    width < SIDEBAR_BREAKPOINT
      ? { minHeight: Math.max(0, height - PHONE_CHROME), justifyContent: "center" as const }
      : undefined;

  const share = async () => {
    const text = `${title}\n${SHARE_LINK}`;
    try {
      if (Platform.OS !== "web") {
        await Share.share({ message: text });
      } else if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ text });
      } else {
        await Clipboard.setStringAsync(text);
        onCopied?.();
      }
    } catch (error) {
      if ((error as { name?: string })?.name !== "AbortError")
        console.warn("[Habit] The khatm could not be shared:", error);
    }
  };

  return (
    <ResponsiveOverlay
      open={open}
      onClose={onClose}
      phonePresentation="fullscreen"
      desktopPresentation="dialog"
      maxWidth={560}
      dir={dir}
    >
      <OverlayHeader onClose={onClose} dir={dir} />
      <OverlayBody contentContainerClassName="px-5 py-8" contentContainerStyle={phoneBody}>
        <View style={{ alignItems: "center", gap: 20 }} testID="khatm-moment">
          <View style={{ height: 212, width: "100%", justifyContent: "center", alignItems: "center" }}>
            {open && <KhatmLight />}
            {showZayt ? (
              <ZaytAnimation
                tier="S"
                animation="A07"
                lifetimeTier={lifetimeTier}
                height={150}
                presentationId={presentationId}
                reward={{ kind: "glint", enabled: zaytSounds }}
              />
            ) : (
              <Sparkles size={40} color={accent} />
            )}
          </View>
          <Text
            dir={dir}
            accessibilityRole="header"
            className="text-charcoal dark:text-neutral-100"
            style={{ fontFamily: "Manrope_700Bold", fontSize: 24, lineHeight: 34, textAlign: "center" }}
          >
            {title}
          </Text>
          {dua ? (
            <Card elevation="low" className="w-full px-5 py-4" testID="session-khatm-dua">
              <Text
                dir={dir}
                className="text-charcoal dark:text-neutral-200"
                style={{ fontFamily: "Manrope_500Medium", fontSize: 16, lineHeight: 26, textAlign: "center" }}
              >
                {dua}
              </Text>
            </Card>
          ) : null}
        </View>
      </OverlayBody>
      <OverlayFooter dir={dir}>
        {/* Two full-width actions, Done first: it is the way back to the session end. */}
        <View style={{ flex: 1, gap: 10 }}>
          <Button dir={dir} label={label("se.khatm.done")} onPress={onClose} />
          {canShare ? (
            <Button
              variant="outline"
              dir={dir}
              className="border border-warm-300 dark:border-neutral-700"
              label={label("se.khatm.share")}
              onPress={() => void share()}
            />
          ) : null}
        </View>
      </OverlayFooter>
    </ResponsiveOverlay>
  );
}
