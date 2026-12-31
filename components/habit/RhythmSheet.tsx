import { View } from "react-native";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { StudySection, SummarySection } from "@/components/habit/RhythmReports";
import type { AppDatabase } from "@/lib/database/types";
import { renderCopy } from "@/lib/engagement/copy";
import { loadRhythm, type Rhythm } from "@/lib/engagement/rhythm";
import { strings, type UIStrings } from "@/lib/i18n/strings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { prayerLabel } from "@/lib/notifications/templates";
import { manropeStyle } from "@/lib/ui/direction";
import { useAsyncValue } from "@/lib/ui/use-async-load";

type Props = {
  open: boolean;
  readOnly?: boolean;
  onClose: () => void;
  db: AppDatabase;
  language: "en" | "ar";
  s: UIStrings;
};

/** The lines Your rhythm shows, in order. A line whose figure is unknown is left out. */
export function rhythmLines(rhythm: Rhythm, language: "en" | "ar"): string[] {
  const options = { language } as const;
  const lines: (string | null)[] = [
    renderCopy("rh.kept", { n: rhythm.kept }, options),
    rhythm.usualStart === null
      ? null
      : rhythm.usualStart.kind === "prayer"
        ? renderCopy("rh.time", { prayer: prayerLabel(rhythm.usualStart.prayer, language) }, options)
        : renderCopy(
            "rh.time.clock",
            { time: formatClockMinutesForDisplay(rhythm.usualStart.minutes, language) },
            options,
          ),
    rhythm.practiceMinute !== undefined
      ? strings[language].routinePattern.replace(
          "{{time}}",
          formatClockMinutesForDisplay(rhythm.practiceMinute, language),
        )
      : null,
    // 8.0 reads `total` as a page amount, so the bank line counts reminders with {{count}}.
    rhythm.reminders.total > 0
      ? renderCopy("rh.reminders", { n: rhythm.reminders.followed, count: rhythm.reminders.total }, options)
      : null,
    renderCopy("rh.returns", { n: rhythm.returns }, options),
    rhythm.monthsMet === null || rhythm.monthsMet === undefined ? null : renderCopy("rh.months", { n: rhythm.monthsMet }, options),
    // The rule behind the count, so a 0 is never shown without its reason (GR1-01).
    rhythm.monthsMet === null || rhythm.monthsMet === undefined || rhythm.monthsPercent == null
      ? null
      : renderCopy("rh.months.rule", { percent: rhythm.monthsPercent }, options),
  ];
  return lines.filter((line): line is string => line !== null);
}

/**
 * 9.2 Settings > Wird > Your rhythm: the user's own figures, read on this device each time the sheet
 * opens. No comparison with others and no score. Below them, the opt-in summary (9.5) and, on Android,
 * the study (9.4).
 */
export function RhythmSheet({ open, onClose, db, language, s, readOnly }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const rhythm = useAsyncValue<Rhythm | null>(
    open ? language : null,
    () => loadRhythm(db, { language }),
    null,
    "[Habit] Your rhythm failed to load:",
    db,
  );

  return (
    <ResponsiveSheet open={open} onClose={onClose} maxWidth={480} maxHeight={720}>
      <OverlayHeader title={s["rh.title"]} onClose={onClose} isRTL={dir === "rtl"} showHandle />
      <OverlayBody contentContainerClassName="px-5 py-4" contentContainerStyle={{ gap: 12 }}>
        {rhythm ? (
          rhythmLines(rhythm, language).map((line) => (
            <View key={line} className="rounded-2xl bg-surface-low dark:bg-surface-dark-low px-4 py-3">
              <Text dir={dir} style={manropeStyle(14, "semibold", { lineHeight: 20 })} className="text-charcoal dark:text-neutral-200">
                {line}
              </Text>
            </View>
          ))
        ) : (
          <View style={{ minHeight: 120 }} accessibilityElementsHidden />
        )}
        {/* 9.5 and 9.4: only what the person chooses to send, after reading it. */}
        {open && !readOnly ? <SummarySection db={db} language={language} s={s} /> : null}
        {open && !readOnly ? <StudySection db={db} language={language} s={s} /> : null}
      </OverlayBody>
    </ResponsiveSheet>
  );
}
