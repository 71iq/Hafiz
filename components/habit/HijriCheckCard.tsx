import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import { readAddressForm, type AddressForm } from "@/lib/engagement/address";
import { renderCopy } from "@/lib/engagement/copy";
import { answerHijriCheck, loadHijriCheck, type HijriCheck, type HijriCheckAnswer } from "@/lib/engagement/hijri-check";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import type { UIStrings } from "@/lib/i18n/strings";

type Props = {
  db: AppDatabase;
  /** Today's local date, so the card looks again on a new day. */
  today: string;
  language: "en" | "ar";
  s: UIStrings;
};

/** Outline buttons need a visible edge; the shared outline variant is transparent only. */
const OUTLINE_BORDER = "border border-warm-300 dark:border-neutral-700";

/**
 * 6.8, D-32 (WIRD-20): on the evening of 29 Sha'ban or 29 Ramadan, a Moonsighting Committee user is
 * asked whether the month has begun where they live. Yes and Not yet set the Hijri adjustment,
 * which replans the reminders; Not sure leaves it. The card closes after any answer and asks once a month.
 */
export function HijriCheckCard({ db, today, language, s }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const [check, setCheck] = useState<HijriCheck | null>(null);
  const [address, setAddress] = useState<AddressForm>("m");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([loadHijriCheck(db), readAddressForm(db).catch(() => ({ form: "m" as const }))])
      .then(([next, form]) => {
        if (!live) return;
        setAddress(form.form);
        // A card already on screen stays until it is answered.
        setCheck((shown) => shown ?? next);
      })
      .catch((error) => console.warn("[Hijri] The Hijri check failed to load:", error));
    return () => {
      live = false;
    };
  }, [db, today]);

  if (!check) return null;
  const question = renderCopy("home.hijri.check", { month: check.month.month }, { language }) ?? s["home.hijri.check"];
  const unsure = renderCopy("home.hijri.unsure", {}, { language, address }) ?? s["home.hijri.unsure"];

  const answer = async (choice: HijriCheckAnswer) => {
    setBusy(true);
    try {
      // A changed offset reloads Home and replans the reminders through the habit event.
      const offset = await answerHijriCheck(db, check, choice);
      if (offset !== check.offset) emitHabitChanged();
    } catch (error) {
      console.warn("[Hijri] The Hijri check answer failed to save:", error);
    } finally {
      setBusy(false);
      setCheck(null);
    }
  };

  return (
    <Card elevation="low" className="mt-4 p-5" accessibilityLiveRegion="polite" testID="hijri-check">
      <View style={{ gap: 12 }}>
        <Text
          dir={dir}
          style={{ fontFamily: "Manrope_600SemiBold", fontSize: 15, lineHeight: 22 }}
          className="text-charcoal dark:text-neutral-200"
        >
          {question}
        </Text>
        <View style={{ gap: 8 }}>
          <Button
            dir={dir}
            variant="outline"
            className={OUTLINE_BORDER}
            disabled={busy}
            onPress={() => void answer("yes")}
            label={s["home.hijri.yes"]}
          />
          <Button
            dir={dir}
            variant="outline"
            className={OUTLINE_BORDER}
            disabled={busy}
            onPress={() => void answer("no")}
            label={s["home.hijri.no"]}
          />
          <Button
            dir={dir}
            variant="outline"
            className={OUTLINE_BORDER}
            disabled={busy}
            onPress={() => void answer("unsure")}
            label={unsure}
          />
        </View>
      </View>
    </Card>
  );
}
