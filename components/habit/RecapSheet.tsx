import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { OverlayBody, OverlayHeader, ResponsiveModal } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import type { AppDatabase } from "@/lib/database/types";
import { renderCopy } from "@/lib/engagement/copy";
import { recapLines, recapShareParts, type RecapFigures } from "@/lib/engagement/long-term";
import { loadRecap } from "@/lib/engagement/long-term-load";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitOverview } from "@/lib/habit/queries";
import { effectiveMonthCalendar, settleMonthCalendar, type MonthCalendar } from "@/lib/habit/settings";
import { readHifzPlan } from "@/lib/hifz/plan";
import type { UIStrings } from "@/lib/i18n/strings";
import { hijriDateOf } from "@/lib/notifications/ramadan";

type Props = {
  db: AppDatabase;
  open: boolean;
  onClose: () => void;
  overview: HabitOverview;
  anniversary: LocalDate;
  showZayt: boolean;
  /** P-14: a child sees the recap without share. */
  canShare: boolean;
  language: "en" | "ar";
  s: UIStrings;
  /** The card's line and the recap's own longest-streak line, so the share card counts the same year. */
  onShare: (parts: Readonly<{ headline: string; streak: string | null }>) => void;
};

/**
 * Engagement 6.6 yearly recap: the 12 months before the setup anniversary, full screen with Zayt.
 * GR1-06 (5.3): Zayt plays A21's return joy once per anniversary, then holds its wave. Private:
 * nothing leaves the device unless the user taps Share on a card.
 */
export function RecapSheet({
  db,
  open,
  onClose,
  overview,
  anniversary,
  showZayt,
  canShare,
  language,
  s,
  onShare,
}: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const [figures, setFigures] = useState<RecapFigures | null>(null);
  const settings = overview.settings;

  useEffect(() => {
    if (!open) return;
    let live = true;
    const hijri = (date: LocalDate) => hijriDateOf(addDays(date, settings.hijriOffset));
    const monthOf = (calendar: MonthCalendar) => (date: LocalDate) => {
      const h = calendar === "hijri" ? hijri(date) : null;
      if (h) return { id: `h:${h.year}-${h.month}`, value: h.month, calendar: "hijri" as const };
      const [year, month] = date.split("-").map(Number);
      const name = new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString(language === "ar" ? "ar" : "en", {
        month: "long",
        timeZone: "UTC",
      });
      return { id: `g:${date.slice(0, 7)}`, value: name, calendar: "gregorian" as const };
    };
    // GR2-01: the recap counts in the settled calendar, so both languages name the same best month.
    Promise.all([readHifzPlan(db), settleMonthCalendar(db, settings, language)])
      .then(([plan, stored]) =>
        loadRecap(db, {
          days: overview.days,
          anniversary,
          today: overview.today,
          rules: settings.rules,
          plan,
          monthOf: monthOf(effectiveMonthCalendar({ monthCalendar: stored }, language, hijri(anniversary) !== null)),
        }),
      )
      .then((next) => {
        if (live) setFigures(next);
      })
      .catch((error) => console.warn("[Recap] The recap failed to load:", error));
    return () => {
      live = false;
    };
  }, [open, db, overview.days, overview.today, anniversary, settings, language]);

  const title = renderCopy("recap.title", {}, { language }) ?? "";
  const zayt = showZayt && settings.zaytTalks ? renderCopy("recap.z", {}, { language }) : null;
  const lines = figures ? recapLines(figures, { showStreak: settings.showStreak, language }) : [];
  return (
    <ResponsiveModal open={open} onClose={onClose} maxWidth={560}>
      <OverlayHeader title={title} onClose={onClose} dir={dir} />
      <OverlayBody contentContainerClassName="px-5 py-5">
        <View style={{ gap: 12 }} testID="recap-cards">
          {showZayt ? (
            <View style={{ alignItems: "center", gap: 8 }}>
              <ZaytAnimation tier="S" animation="A21" height={112} presentationId={`recap:${anniversary}`} />
              {zayt ? (
                <Text
                  dir={dir}
                  style={{ fontFamily: "Manrope_600SemiBold", fontSize: 15, textAlign: "center" }}
                  className="text-charcoal dark:text-neutral-200"
                >
                  {zayt}
                </Text>
              ) : null}
            </View>
          ) : null}
          {lines.map((item) => (
            <Card key={item.key} elevation="low" className="p-5">
              <View style={{ gap: 10 }}>
                <Text
                  dir={dir}
                  style={{ fontFamily: "Manrope_700Bold", fontSize: 17, lineHeight: 26 }}
                  className="text-charcoal dark:text-neutral-100"
                >
                  {item.text}
                </Text>
                {item.note ? (
                  <Text dir={dir} variant="caption">
                    {item.note}
                  </Text>
                ) : null}
                {canShare ? (
                  <Button
                    dir={dir}
                    variant="outline"
                    className="border border-warm-300 dark:border-neutral-700"
                    onPress={() => onShare(recapShareParts(lines, item))}
                    label={renderCopy("recap.share", {}, { language }) ?? s.readerShare}
                  />
                ) : null}
              </View>
            </Card>
          ))}
        </View>
      </OverlayBody>
    </ResponsiveModal>
  );
}
