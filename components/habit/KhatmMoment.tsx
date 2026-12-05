import { Platform, Share, View } from "react-native";
import * as Clipboard from "expo-clipboard";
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
      <OverlayBody contentContainerClassName="px-5 py-8">
        <View style={{ alignItems: "center", gap: 20 }} testID="khatm-moment">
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
        {canShare ? (
          <Button
            variant="outline"
            dir={dir}
            className="border border-warm-300 dark:border-neutral-700"
            label={label("se.khatm.share")}
            onPress={() => void share()}
          />
        ) : null}
        <Button dir={dir} label={label("se.khatm.done")} onPress={onClose} />
      </OverlayFooter>
    </ResponsiveOverlay>
  );
}
