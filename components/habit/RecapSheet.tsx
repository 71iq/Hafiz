import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { OverlayBody, OverlayHeader, ResponsiveModal } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { ZaytStill } from "@/components/habit/ZaytAnimation";
import type { AppDatabase } from "@/lib/database/types";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import type { RecapFigures } from "@/lib/engagement/long-term";
import { loadRecap } from "@/lib/engagement/long-term-load";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitOverview } from "@/lib/habit/queries";
import { effectiveMonthCalendar } from "@/lib/habit/settings";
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
  onShare: (headline: string) => void;
};

/** One recap card's line, or null when it has nothing to say (a zero count, or the streak hidden). */
export function recapLines(
  figures: RecapFigures,
  options: Readonly<{ showStreak: boolean; language: "en" | "ar" }>,
): { key: string; text: string }[] {
  const line = (key: string, values: CopyValues) => {
    const text = renderCopy(key, values, { language: options.language });
    return text ? [{ key, text }] : [];
  };
  return [
    ...line("recap.days", { lifetimeN: figures.wirdDays }),
    ...(options.showStreak && figures.longest > 0 ? line("recap.longest", { longestDays: figures.longest }) : []),
    ...(figures.bestMonth
      ? line("recap.bestMonth", { month: figures.bestMonth.month, count: figures.bestMonth.count })
      : []),
    ...(figures.pagesReviewed > 0 ? line("recap.pages", { n: figures.pagesReviewed }) : []),
    ...(figures.juzCompleted > 0 ? line("recap.juz", { n: figures.juzCompleted }) : []),
  ];
}

/**
 * Engagement 6.6 yearly recap: the 12 months before the setup anniversary, full screen with Zayt
 * still. Private: nothing leaves the device unless the user taps Share on a card.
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
    const calendar = effectiveMonthCalendar(settings, language, hijri(anniversary) !== null);
    const monthOf = (date: LocalDate) => {
      const h = calendar === "hijri" ? hijri(date) : null;
      if (h) return { id: `h:${h.year}-${h.month}`, value: h.month };
      const [year, month] = date.split("-").map(Number);
      const name = new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString(language === "ar" ? "ar" : "en", {
        month: "long",
        timeZone: "UTC",
      });
      return { id: `g:${date.slice(0, 7)}`, value: name };
    };
    readHifzPlan(db)
      .then((plan) =>
        loadRecap(db, {
          days: overview.days,
          anniversary,
          today: overview.today,
          rules: settings.rules,
          plan,
          monthOf,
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
              <ZaytStill tier="M" height={120} pose="milestone" />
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
                {canShare ? (
                  <Button
                    dir={dir}
                    variant="outline"
                    className="border border-warm-300 dark:border-neutral-700"
                    onPress={() => onShare(item.text)}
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
