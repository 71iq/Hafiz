import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import {
  answerTimingOffer,
  loadTimingOffer,
  markTimingOfferShown,
  type TimingCardLoad,
} from "@/lib/engagement/timing-load";
import type { TimingOffer } from "@/lib/engagement/timing";
import type { HabitOverview } from "@/lib/habit/queries";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import type { UIStrings, UIStringKey } from "@/lib/i18n/strings";
import { renderCopy } from "@/lib/engagement/copy";
import { deviceClock, formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { rescheduleReminders } from "@/lib/notifications/schedule";
import { prayerLabel } from "@/lib/notifications/templates";
import type { ReminderAnchor } from "@/lib/notifications/types";

type Props = {
  db: AppDatabase;
  overview: HabitOverview;
  language: "en" | "ar";
  s: UIStrings;
};

/** Outline buttons need a visible edge; the shared outline variant is transparent only. */
const OUTLINE_BORDER = "border border-warm-300 dark:border-neutral-700";

/** A bank line with its values, through the copy renderer that fills every placeholder (8.0). */
function line(key: UIStringKey, language: "en" | "ar", s: UIStrings, values: Record<string, string>): string {
  return renderCopy(key, values, { language }) ?? s[key];
}

function timeOf(at: Date, language: "en" | "ar"): string {
  return formatClockMinutesForDisplay(deviceClock.minutesOf(at), language);
}

/** {{current}}: the reminder time now, "after Fajr" or "6:00 AM". */
function currentLabel(anchor: ReminderAnchor, language: "en" | "ar", s: UIStrings): string {
  return anchor.kind === "prayer"
    ? line("home.timing.current.prayer", language, s, { prayer: prayerLabel(anchor.prayer, language) })
    : line("home.timing.current.clock", language, s, { time: formatClockMinutesForDisplay(anchor.minutes, language) });
}

type Copy = Readonly<{ text: string; accept: string; keep: string }>;

function copyOf(offer: TimingOffer, anchor: ReminderAnchor, language: "en" | "ar", s: UIStrings): Copy {
  switch (offer.kind) {
    case "moved":
      return {
        text: line("home.timing.moved", language, s, { time: timeOf(offer.at, language) }),
        accept: s["home.timing.ok"],
        keep: s["home.timing.keep"],
      };
    case "suggest": {
      const { suggestion } = offer;
      const text =
        suggestion.kind === "prayer"
          ? line("home.timing.suggest", language, s, { prayer: prayerLabel(suggestion.prayer, language) })
          : line("home.timing.suggest.clock", language, s, {
              time: formatClockMinutesForDisplay(suggestion.minutes, language),
            });
      return {
        text,
        accept: s["home.timing.move"],
        keep: line("home.timing.stay", language, s, { current: currentLabel(anchor, language, s) }),
      };
    }
    case "night":
      return { text: s["home.night.offer"], accept: s["home.night.yes"], keep: s["home.night.no"] };
    case "eveningOnly":
      return { text: s["home.eveningOnly.offer"], accept: s["home.eveningOnly.yes"], keep: s["home.eveningOnly.no"] };
    case "fade":
      return {
        // "You often start on your own" only when the starts show it; after the 90-day answer alone
        // (D-53) the offer says nothing about when the user starts.
        text:
          offer.because === "starts"
            ? line("home.fade.offer", language, s, { time: timeOf(offer.at, language) })
            : s["home.motivation.fadeOffer"],
        accept: s["home.fade.yes"],
        keep: s["home.fade.no"],
      };
    case "taper":
      // 3.10: "One is enough" keeps the reminder time and turns the evening reminder off.
      return { text: s["home.taper"], accept: s["home.taper.one"], keep: s["home.taper.both"] };
  }
}

/**
 * 3.8 on Home (REMIND-08): the one timing note or offer due, after the wird is done except for the
 * note that the reminder moved. Both buttons have the same weight ("Keep as is" equal, D-49, D-63),
 * the card closes after a choice, and every answer replans the reminders.
 */
export function TimingOfferCard({ db, overview, language, s }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const [load, setLoad] = useState<TimingCardLoad | null>(null);
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { today } = overview;
  const doneToday = overview.streak.doneToday;

  useEffect(() => {
    let live = true;
    loadTimingOffer(db, overview)
      .then(async (next) => {
        if (!live) return;
        // A card already on screen stays until its choice, even when Home reloads.
        setLoad((shown) => shown ?? next);
        if (next) await markTimingOfferShown(db, next);
      })
      .catch((error) => console.warn("[Timing] The timing card failed to load:", error));
    return () => {
      live = false;
    };
    // The overview object changes on every reload; these are the facts the card depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, today, doneToday, overview.days.length, overview.settings]);

  if (closed || !load) return null;
  const copy = copyOf(load.offer, load.anchor, language, s);

  const choose = async (choice: "accept" | "keep") => {
    setBusy(true);
    try {
      await answerTimingOffer(db, load, choice);
      await rescheduleReminders(db, { language });
      emitHabitChanged();
    } catch (error) {
      console.warn("[Timing] The timing choice failed to save:", error);
    } finally {
      setBusy(false);
      setClosed(true);
    }
  };

  return (
    <Card elevation="low" className="mt-4 p-5" accessibilityLiveRegion="polite">
      <View style={{ gap: 12 }}>
        <Text
          dir={dir}
          style={{ fontFamily: "Manrope_600SemiBold", fontSize: 15, lineHeight: 22 }}
          className="text-charcoal dark:text-neutral-200"
        >
          {copy.text}
        </Text>
        <View style={{ gap: 8 }}>
          <Button
            dir={dir}
            variant="outline"
            className={OUTLINE_BORDER}
            disabled={busy}
            onPress={() => void choose("accept")}
            label={copy.accept}
          />
          <Button
            dir={dir}
            variant="outline"
            className={OUTLINE_BORDER}
            disabled={busy}
            onPress={() => void choose("keep")}
            label={copy.keep}
          />
        </View>
      </View>
    </Card>
  );
}
