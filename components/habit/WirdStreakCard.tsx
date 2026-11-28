import { Pressable, View } from "react-native";
import { CalendarCheck2, CalendarClock, Moon, PauseCircle, RotateCcw, Sprout, X as XIcon } from "lucide-react-native";
import { Text } from "@/components/ui/Text";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Progress } from "@/components/ui/Progress";
import { renderCopy } from "@/lib/engagement/copy";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import type { HabitOverview } from "@/lib/habit/queries";
import { isEveOfStreakTier } from "@/lib/habit/milestones";
import { addDays, weekdayOf } from "@/lib/habit/dates";
import { formatDays, formatMinutes, formatNumber, formatPages } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { mutedIconColor } from "@/lib/ui/theme-icons";

/** Card notes at 13 px in a darker warm tone, readable on the tinted card. */
const CAPTION_CLASS = "text-warm-600 dark:text-neutral-400";
const CAPTION_STYLE = { fontSize: 13, lineHeight: 18 } as const;

type Props = {
  overview: HabitOverview;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
  /** Hide the grace note after the user has seen it. */
  graceNoteDismissed: boolean;
  onDismissGraceNote: () => void;
  /** Today's plan still has pages or lines left, so a met minimum is "safe", not "done". */
  wirdLeft?: boolean;
  onOpenBreak: () => void;
};

/** Arabic dates and times use Arabic-Indic digits throughout, never a mix with Latin digits. */
function dateLocale(language: "en" | "ar"): string {
  return language === "ar" ? "ar-u-nu-arab" : "en";
}

function formatClockTime(at: Date, language: "en" | "ar"): string {
  return at.toLocaleTimeString(dateLocale(language), { hour: "numeric", minute: "2-digit" });
}

export function formatShortDate(localDate: string, language: "en" | "ar"): string {
  const [year, month, day] = localDate.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(dateLocale(language), {
    month: "short",
    day: "numeric",
  });
}

/** The card's one line for today's state. Exported for the engagement lifecycle suite (WP-00). */
export function headlineMessage(overview: HabitOverview, language: "en" | "ar", s: UIStrings, wirdLeft: boolean): string {
  const { headline } = overview;
  switch (headline.kind) {
    case "done_today":
      // The minimum keeps the streak; while the day's plan still has work, the wird is not "done".
      return wirdLeft ? s.habitMinimumMet : s.habitDoneToday;
    case "excused_today":
      return s.habitExcusedToday;
    case "kept_today":
      return s.habitKeptToday;
    case "rest_day":
      // "Your streak is safe" only when a run goes into the rest day.
      return headline.length > 0 ? s.habitRestDayToday : s.habitRestDayPlain;
    case "paused":
      return interpolate(s.habitPausedUntil, { date: formatShortDate(headline.until, language) });
    case "make_up_open":
      return interpolate(s.habitMakeUpOpen, { time: formatClockTime(headline.cutoff, language) });
    case "earn_back": {
      // 8.3 home.earnback: the way back names only a path the window still allows (8.2.9).
      const todayFull = overview.days.some((day) => day.localDate === overview.today && day.fullMet);
      const path = earnBackPath(headline.earnBack, overview.today, overview.streak.doneToday, todayFull);
      const pathText = path ? (renderCopy(path.key, { weekday: weekdayText(path.weekdayDate, language, s) }, { language }) ?? "") : "";
      const key = overview.settings.showStreak === false ? "home.earnback.plain" : "home.earnback";
      return (renderCopy(key, { days: headline.earnBack.brokenLength, path: pathText }, { language }) ?? "").trim();
    }
    case "fresh_start": {
      const template = weekdayOf(overview.today) === 1 ? s.habitFreshStartMonday : s.habitFreshStart;
      return interpolate(template, { longestDays: formatDays(headline.longest, language) });
    }
    case "at_risk":
      return s.habitAtRisk;
    case "start":
    case "empty":
      return s.habitBeginToday;
  }
}

const WEEKDAY_KEYS = [
  "habitWeekdaySunday",
  "habitWeekdayMonday",
  "habitWeekdayTuesday",
  "habitWeekdayWednesday",
  "habitWeekdayThursday",
  "habitWeekdayFriday",
  "habitWeekdaySaturday",
] as const;

function weekdayText(date: string | null, _language: "en" | "ar", s: UIStrings): string | undefined {
  return date ? s[WEEKDAY_KEYS[weekdayOf(date)]] : undefined;
}

function HeadlineIcon({ kind, color }: { kind: HabitOverview["headline"]["kind"]; color: string }) {
  switch (kind) {
    case "paused":
      return <PauseCircle size={15} color={color} />;
    case "excused_today":
      return <Moon size={15} color={color} />;
    case "make_up_open":
      return <CalendarClock size={15} color={color} />;
    case "earn_back":
      return <RotateCcw size={15} color={color} />;
    case "fresh_start":
    case "start":
    case "empty":
      return <Sprout size={15} color={color} />;
    default:
      return <CalendarCheck2 size={15} color={color} />;
  }
}

/**
 * The Home streak card (5.3). The count shows the alive streak even before today's wird (STR-03),
 * with one calm message for today's state, progress toward the minimum, the streak goal, held grace
 * days and a way to mark an excuse or pause. No sad states, no fear.
 */
export function WirdStreakCard({
  overview,
  language,
  isDark,
  s,
  graceNoteDismissed,
  onDismissGraceNote,
  onOpenBreak,
  wirdLeft = false,
}: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const accent = isDark ? "#2dd4bf" : "#0d9488";
  // Muted icons take the theme's secondary text colour, so they match the text beside them.
  const muted = mutedIconColor(useSettings().effectiveTheme);
  const { streak, headline, settings, goal } = overview;
  const showMinimum =
    headline.kind === "at_risk" ||
    headline.kind === "empty" ||
    headline.kind === "start" ||
    headline.kind === "make_up_open" ||
    (headline.kind === "earn_back" && !streak.doneToday);
  // 8.3 home.grace.used says "yesterday", so it shows on the day after the grace day only.
  const showGraceNote = overview.recentGraceDay === addDays(overview.today, -1) && !graceNoteDismissed;
  const tomorrowTier = streak.doneToday && isEveOfStreakTier(streak.length);
  // With no goal, grace or tier line, the break link sits under the message instead of alone in a row.
  const hasFooterNotes = goal !== null || overview.graceHeld > 0 || tomorrowTier;
  // The link keeps a 44 pt target around its 18 px line. Negative margins take the extra 13 px above
  // and below out of the layout, so the card's padding holds whether the link or a wrapped note is
  // the tallest item in the last row. Under the message it keeps a 6 px gap above its text.
  const renderBreakLink = (margins: string) => (
    <Pressable onPress={onOpenBreak} accessibilityRole="button" className={`min-h-[44px] justify-center ${margins}`}>
      <Text
        dir={dir}
        className="text-primary-muted dark:text-primary-bright"
        style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13, lineHeight: 18 }}
      >
        {s.habitTakeBreak}
      </Text>
    </Pressable>
  );

  return (
    <View
      className="mt-4 rounded-3xl bg-surface-low dark:bg-surface-dark-low px-4 pt-3 pb-3"
      accessibilityRole="summary"
      accessibilityLabel={`${s.habitStreakLabel}: ${formatDays(streak.length, language)}. ${headlineMessage(overview, language, s, wirdLeft)}`}
    >
      <MirroredRow dir={dir} className="items-start justify-between gap-3">
        <MirroredRow dir={dir} className="min-h-[24px] items-center gap-1.5 flex-shrink-0">
          <HeadlineIcon kind={headline.kind} color={accent} />
          <Text dir={dir} className="text-charcoal dark:text-neutral-100" style={{ fontFamily: "Manrope_700Bold", fontSize: 15 }}>
            {interpolate(s.habitStreakCount, { days: formatDays(streak.length, language) })}
          </Text>
        </MirroredRow>
        {/* Start-aligned beside the count. The MirroredRow pins LTR, so the hand-mirrored items-end is the right side in Arabic. */}
        <View className={`min-w-0 flex-1 ${dir === "rtl" ? "items-end" : "items-start"}`}>
          <Text
            dir={dir}
            className="text-warm-600 dark:text-neutral-400"
            style={{ fontFamily: "Manrope_500Medium", fontSize: 13, lineHeight: 18 }}
          >
            {headlineMessage(overview, language, s, wirdLeft)}
          </Text>
          {hasFooterNotes ? null : renderBreakLink("-mt-[7px] -mb-[13px]")}
        </View>
      </MirroredRow>

      {headline.kind === "earn_back" ? (
        <MirroredRow dir={dir} className="mt-2.5 items-center gap-2">
          {[0, 1, 2].map((index) => (
            <View
              key={index}
              className={index < headline.earnBack.daysDone ? "bg-primary-accent dark:bg-primary-bright" : "bg-surface-high dark:bg-surface-dark-high"}
              style={{ width: 10, height: 10, borderRadius: 5 }}
            />
          ))}
          <Text dir={dir} variant="caption" className={CAPTION_CLASS} style={CAPTION_STYLE}>
            {interpolate(s.habitEarnBackProgress, { done: formatNumber(headline.earnBack.daysDone, language) })}
          </Text>
        </MirroredRow>
      ) : null}

      {showMinimum ? (
        <View className="mt-3" style={{ gap: 6 }}>
          <Progress value={overview.minimumProgressToday * 100} dir={dir} className="h-1" />
          <Text dir={dir} variant="caption" className={CAPTION_CLASS} style={CAPTION_STYLE}>
            {interpolate(s.habitMinimumHint, {
              pages: formatPages(settings.minimum.pages, language),
              minutes: formatMinutes(settings.minimum.minutes, language),
            })}
          </Text>
        </View>
      ) : null}

      {showGraceNote ? (
        <MirroredRow dir={dir} className="mt-3 items-start gap-2 rounded-2xl bg-surface-high dark:bg-surface-dark-high px-3 py-2">
          <Text dir={dir} className="flex-1 self-center text-charcoal dark:text-neutral-200" style={{ fontFamily: "Manrope_500Medium", fontSize: 13, lineHeight: 18 }}>
            {interpolate(s.habitGraceUsed, { g: formatNumber(overview.graceHeld, language) })}
          </Text>
          <Pressable
            onPress={onDismissGraceNote}
            accessibilityRole="button"
            accessibilityLabel={s.habitDismiss}
            className="w-11 h-11 -my-1.5 items-center justify-center"
          >
            <XIcon size={14} color={muted} />
          </Pressable>
        </MirroredRow>
      ) : null}

      {hasFooterNotes ? (
      // 12 px above, like the blocks above it: the link's 44 px target adds no height, and this
      // keeps its target clear of the grace note's dismiss button.
      <MirroredRow dir={dir} className="mt-3 items-center justify-between gap-3">
        <MirroredRow dir={dir} className="flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          {goal ? (
            <Text dir={dir} variant="caption" className={CAPTION_CLASS} style={CAPTION_STYLE}>
              {goal.reached
                ? interpolate(s.habitGoalReached, { days: formatDays(goal.target, language) })
                : interpolate(s.habitGoalProgress, {
                    done: formatNumber(goal.done, language),
                    target: formatNumber(goal.target, language),
                  })}
            </Text>
          ) : null}
          {overview.graceHeld > 0 ? (
            <Text dir={dir} variant="caption" className={CAPTION_CLASS} style={CAPTION_STYLE}>
              {interpolate(s.habitGraceHeld, { n: formatNumber(overview.graceHeld, language) })}
            </Text>
          ) : null}
          {tomorrowTier ? (
            <Text dir={dir} variant="caption" className={CAPTION_CLASS} style={CAPTION_STYLE}>
              {interpolate(s.habitTomorrowTier, { days: formatDays(streak.length + 1, language) })}
            </Text>
          ) : null}
        </MirroredRow>
        {renderBreakLink("-my-[13px]")}
      </MirroredRow>
      ) : null}
    </View>
  );
}
