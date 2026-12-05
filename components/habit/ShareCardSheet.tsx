import { useRef, useState } from "react";
import { Platform, Pressable, Share, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { OverlayBody, OverlayFooter, OverlayHeader, ResponsiveModal } from "@/components/ui/ResponsiveOverlay";
import { Switch } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import { ZaytStill } from "@/components/habit/ZaytAnimation";
import { systemConfirmsCopy } from "@/lib/clipboard-feedback";
import { renderCopy } from "@/lib/engagement/copy";
import { shareText, type ShareCard } from "@/lib/engagement/long-term";
import { shareCardImage } from "@/lib/engagement/share-image";
import type { UIStrings } from "@/lib/i18n/strings";
import { useSettings } from "@/lib/settings/context";
import { accentIconColor } from "@/lib/ui/theme-icons";

/** The address under the card, so whoever sees it can find the app. */
export const SHARE_LINK = "hafizquran.app";
/** The optional line stays one short sentence. */
const LINE_MAX = 80;

type Props = {
  card: ShareCard | null;
  onClose: () => void;
  /** Zayt is shown on the card unless the user turned Zayt off. */
  showZayt: boolean;
  language: "en" | "ar";
  s: UIStrings;
  onToast: (message: string) => void;
};

/**
 * Engagement 6.9 share card: rendered here from the user's tap on a weekly note or a recap card,
 * never offered by Hafiz. Zayt, the line it came from, the streak (which the user can hide), the
 * week row and an optional line. Android and iOS share the card as an image when the capture module
 * is in the build, and as text otherwise; web shares text (Web Share, else a copy).
 */
export function ShareCardSheet({ card, onClose, showZayt, language, s, onToast }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const { effectiveTheme, isDark } = useSettings();
  const accent = accentIconColor(effectiveTheme);
  const preview = useRef<View>(null);
  // The user's choice in this sheet; until they choose, the card's own start (GR2-01).
  const [hideChoice, setHideStreak] = useState<boolean | null>(null);
  const hideStreak = hideChoice ?? card?.streakHiddenAtStart ?? false;
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const label = (key: string) => renderCopy(key, {}, { language }) ?? key;
  const webCanShare =
    Platform.OS === "web" && typeof navigator !== "undefined" && typeof navigator.share === "function";
  const close = () => {
    setHideStreak(null);
    setLine("");
    onClose();
  };

  const share = async () => {
    if (!card || busy) return;
    setBusy(true);
    const text = shareText(card, { showStreak: !hideStreak, line, link: SHARE_LINK });
    try {
      if (Platform.OS !== "web") {
        const sent = await shareCardImage(preview, label("home.weekly.share"));
        if (!sent) await Share.share({ message: text });
      } else if (webCanShare) {
        try {
          await navigator.share({ text });
        } catch (error) {
          if ((error as { name?: string })?.name === "AbortError") return;
          throw error;
        }
      } else {
        await Clipboard.setStringAsync(text);
        if (!systemConfirmsCopy()) onToast(s.copied);
      }
      close();
    } catch (error) {
      console.warn("[Share] The card could not be shared:", error);
      onToast(Platform.OS !== "web" || webCanShare ? s.readerShareFailed : s.copyFailed);
    } finally {
      setBusy(false);
    }
  };

  const streak = card?.streak && !hideStreak ? card.streak : null;
  const dua = label("share.dua");
  return (
    <ResponsiveModal open={card !== null} onClose={close} maxWidth={480}>
      <OverlayHeader title={label("home.weekly.share")} onClose={close} dir={dir} />
      <OverlayBody contentContainerClassName="px-5 py-5">
        {card ? (
          <View style={{ gap: 16 }}>
            {/* The card itself: what an image share sends. */}
            <View ref={preview} collapsable={false}>
              <Card elevation="low" className="p-5" testID="share-card-preview">
                <MirroredRow dir={dir} className="items-center gap-3">
                  {showZayt ? <ZaytStill tier="S" height={64} pose="warm" /> : null}
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text
                      dir={dir}
                      style={{ fontFamily: "Manrope_700Bold", fontSize: 16 }}
                      className="text-charcoal dark:text-neutral-100"
                    >
                      {card.headline}
                    </Text>
                    {streak ? (
                      <Text
                        dir={dir}
                        style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}
                        className="text-charcoal dark:text-neutral-200"
                      >
                        {streak}
                      </Text>
                    ) : null}
                  </View>
                </MirroredRow>
                <MirroredRow dir={dir} className="mt-4 items-center gap-3">
                  <Text dir={dir} variant="caption">
                    {card.weekLabel}
                  </Text>
                  <View
                    accessibilityLabel={`${card.weekLabel}: ${card.row.filter(Boolean).length}/7`}
                    style={{ flexDirection: dir === "rtl" ? "row-reverse" : "row", direction: "ltr", gap: 6 }}
                  >
                    {card.row.map((kept, index) => (
                      <View
                        key={index}
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 7,
                          backgroundColor: kept ? accent : "transparent",
                          borderWidth: 2,
                          borderColor: kept ? accent : isDark ? "#52525b" : "#d6d3d1",
                        }}
                      />
                    ))}
                  </View>
                </MirroredRow>
                {line.trim() ? (
                  <Text
                    dir={dir}
                    className="mt-3 text-charcoal dark:text-neutral-200"
                    style={{ fontFamily: "Manrope_500Medium", fontSize: 14 }}
                  >
                    {line.trim()}
                  </Text>
                ) : null}
                <Text
                  dir="ltr"
                  variant="caption"
                  className="mt-3"
                  style={{ textAlign: dir === "rtl" ? "left" : "right" }}
                >
                  {SHARE_LINK}
                </Text>
              </Card>
            </View>
            {card.streak ? (
              <MirroredRow dir={dir} className="items-center justify-between gap-3">
                <Text
                  dir={dir}
                  style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14, flex: 1 }}
                  className="text-charcoal dark:text-neutral-200"
                >
                  {label("share.card.removeStreak")}
                </Text>
                <Switch
                  accessibilityLabel={label("share.card.removeStreak")}
                  value={hideStreak}
                  onValueChange={setHideStreak}
                />
              </MirroredRow>
            ) : null}
            <Input
              dir={dir}
              value={line}
              onChangeText={(text) => setLine(text.slice(0, LINE_MAX))}
              placeholder={label("share.card.optional")}
              accessibilityLabel={label("share.card.optional")}
              maxLength={LINE_MAX}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() => setLine(dua)}
              className="self-start rounded-full border border-warm-300 px-3 dark:border-neutral-700"
              style={({ pressed }) => ({
                minHeight: 44,
                justifyContent: "center",
                opacity: pressed ? 0.7 : 1,
                alignSelf: dir === "rtl" ? "flex-end" : "flex-start",
              })}
            >
              <Text
                dir={dir}
                style={{ fontFamily: "Manrope_500Medium", fontSize: 13 }}
                className="text-charcoal dark:text-neutral-200"
              >
                {dua}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </OverlayBody>
      <OverlayFooter dir={dir}>
        <Button
          dir={dir}
          disabled={busy || !card}
          onPress={() => void share()}
          label={label("home.weekly.share")}
          testID="share-card-send"
        />
      </OverlayFooter>
    </ResponsiveModal>
  );
}
