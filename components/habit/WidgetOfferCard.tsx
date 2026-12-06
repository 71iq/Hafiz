import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Smartphone } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import type { UIStrings } from "@/lib/i18n/strings";
import { widgetPinAvailable } from "@/lib/widget/offer";
import { widgetPlatform } from "@/lib/widget/platform";
import type { LocalDate } from "@/lib/habit/dates";
import { endWidgetOffers, markWidgetOfferShown, type WidgetOfferRung } from "@/lib/widget/settings";

/** widgetPinAvailable as a hook, false until it answers. */
export function useWidgetOffer(): boolean {
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    let active = true;
    widgetPinAvailable()
      .then((available) => {
        if (active && available) setOffer(true);
      })
      .catch((error: unknown) => console.warn("[Widget] Could not check the widget offer:", error));
    return () => {
      active = false;
    };
  }, []);
  return offer;
}

/**
 * The session-end widget offer (4.9), in the same slot and look as the reminder offer. Its rung of
 * the ladder counts as shown once it appears; Not now ends the ladder (No thanks), and Add widget
 * leaves the later rungs to the placement check.
 */
export function WidgetOfferCard({
  db,
  rung,
  today,
  language,
  isDark,
  s,
}: {
  db: AppDatabase;
  rung: WidgetOfferRung;
  today: LocalDate;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
}) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const accent = isDark ? "#2dd4bf" : "#0d9488";
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    markWidgetOfferShown(db, rung, today).catch((error: unknown) =>
      console.warn("[Widget] Could not record the widget offer:", error),
    );
  }, [db, rung, today]);

  if (answered) return null;

  const add = () => {
    setAnswered(true);
    widgetPlatform.requestPin("small").catch((error: unknown) => console.warn("[Widget] Pin request failed:", error));
  };

  return (
    <Card elevation="low" className="px-5 py-4">
      <MirroredRow dir={dir} className="items-center gap-2">
        <Smartphone size={16} color={accent} />
        <Text
          dir={dir}
          className="text-charcoal dark:text-neutral-100"
          style={{ fontFamily: "Manrope_700Bold", fontSize: 15 }}
        >
          {s.widgetOfferTitle}
        </Text>
      </MirroredRow>
      <Text dir={dir} variant="body-sm" className="mt-1.5 text-warm-700 dark:text-neutral-300">
        {s.widgetOfferBody}
      </Text>
      {/* Outline, so the session's own filled commit button stays the one primary action on screen. */}
      <View className="mt-3" style={{ gap: 6 }}>
        <Button
          variant="outline"
          dir={dir}
          className="border border-warm-300 dark:border-neutral-700"
          label={s.widgetOfferAdd}
          onPress={add}
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setAnswered(true);
            endWidgetOffers(db).catch((error: unknown) =>
              console.warn("[Widget] Could not end the widget offer:", error),
            );
          }}
          className="min-h-[44px] items-center justify-center"
        >
          <Text
            className="text-warm-500 dark:text-neutral-400"
            style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}
          >
            {s.notifSkip}
          </Text>
        </Pressable>
      </View>
    </Card>
  );
}
