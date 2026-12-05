import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { X } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import { ChoiceChip } from "@/components/notifications/SittingChips";
import { RecapSheet } from "@/components/habit/RecapSheet";
import { ShareCardSheet } from "@/components/habit/ShareCardSheet";
import type { AppDatabase } from "@/lib/database/types";
import { formatCopyValue, renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { lifetimeThrough, setupDateOf } from "@/lib/engagement/facts";
import type { LifecycleState } from "@/lib/engagement/lifecycle";
import { logEngagement } from "@/lib/engagement/log";
import { motivationCheckToday, readMotivationEvents } from "@/lib/engagement/motivation";
import {
  answerShawwal,
  RAMADAN_PAGE_CHOICES,
  reasonEchoDue,
  recentAnniversary,
  seasonCardOf,
  shareWeekStart,
  weekRowOf,
  weeklyNoteOf,
  type ShareCard,
  type WeeklyNote,
} from "@/lib/engagement/long-term";
import {
  closeRecap,
  closeWeeklyNote,
  readLongTermState,
  readSessionTotals,
  saveRamadanPlan,
  saveReasonEcho,
  type LongTermDeviceState,
} from "@/lib/engagement/long-term-load";
import { endedMonthOf, recordEndedMonth } from "@/lib/engagement/records";
import { loadLongTermProgress, type Roadmap } from "@/lib/engagement/roadmap";
import type { DayState } from "@/lib/engagement/describe";
import { addDays, weekdayOf } from "@/lib/habit/dates";
import type { HabitOverview } from "@/lib/habit/queries";
import { effectiveWeekStart } from "@/lib/habit/settings";
import { toDayMap } from "@/lib/habit/streak";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { readHifzPlan } from "@/lib/hifz/plan";
import type { UIStrings } from "@/lib/i18n/strings";
import { hijriDateOf } from "@/lib/notifications/ramadan";
import { mutedIconColor } from "@/lib/ui/theme-icons";
import { useSettings } from "@/lib/settings/context";

type Props = {
  db: AppDatabase;
  overview: HabitOverview;
  lifecycle: LifecycleState;
  dayState: DayState;
  /** WP-25: a parent locked practice settings; the Ramadan plan is one. */
  practiceLocked: boolean;
  showZayt: boolean;
  language: "en" | "ar";
  s: UIStrings;
  onToast: (message: string) => void;
};

type Loaded = Readonly<{
  date: string;
  state: LongTermDeviceState;
  week: Readonly<{ pages: number; lines: number }> | null;
  roadmap: Roadmap | null;
  /** The 90-day check is on Home today, so its answer owns the reason (one reason card a day). */
  motivationDay: boolean;
}>;

const OUTLINE_BORDER = "border border-warm-300 dark:border-neutral-700";

/**
 * Engagement 6.6, 6.8 and 6.9 on Home: at most one long-term card a day, in this order: the Shawwal
 * step-down, the Ramadan plan offer, the yearly recap on the setup anniversary, the weekly note on the
 * week-start day (with the roadmap row and, when due, the reason echo) and, on a DAY-DONE Home, the
 * reason echo alone. Sharing starts only from the user's tap, never for a child (P-14).
 */
export function LongTermCard({
  db,
  overview,
  lifecycle,
  dayState,
  practiceLocked,
  showZayt,
  language,
  s,
  onToast,
}: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const { effectiveTheme } = useSettings();
  const today = overview.today;
  const settings = overview.settings;
  const child = settings.profile === "child";
  const weekStart = effectiveWeekStart(settings, language);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [share, setShare] = useState<ShareCard | null>(null);
  const [recapOpen, setRecapOpen] = useState(false);
  const line = (key: string, values: CopyValues = {}) => renderCopy(key, values, { language }) ?? "";

  const doneToday = overview.streak.doneToday;
  const load = useCallback(async () => {
    const state = await readLongTermState(db);
    const motivationDay = await readMotivationEvents(db, today)
      .then((events) =>
        motivationCheckToday({
          today,
          lifetime: lifetimeThrough(toDayMap(overview.days), today),
          doneToday,
          settings,
          events,
        }),
      )
      .catch(() => false);
    const weekly = weeklyNoteOf({
      days: overview.days,
      today,
      weekStart,
      lifecycle,
      dismissedWeek: state.weeklyClosed,
    });
    let week: Loaded["week"] = null;
    let roadmap: Roadmap | null = null;
    if (weekly) {
      week = await readSessionTotals(db, weekly.week, addDays(weekly.week, 6)).catch(() => null);
      roadmap = await readHifzPlan(db)
        .then((plan) => loadLongTermProgress(db, { plan, hafiz: false, weekStart, language }))
        .then((progress) => progress?.roadmap ?? null)
        .catch(() => null);
    }
    // M-20: the month that just ended, once (9.1).
    await recordEndedMonth(db, endedMonthOf({ days: overview.days, today, settings, language }), today).catch(
      console.warn,
    );
    return { date: today, state, week, roadmap, motivationDay };
  }, [db, overview.days, today, doneToday, weekStart, lifecycle, settings, language]);

  useEffect(() => {
    let live = true;
    load()
      .then((next) => {
        if (live) setLoaded(next);
      })
      .catch((error) => console.warn("[LongTerm] The long-term card failed to load:", error));
    return () => {
      live = false;
    };
  }, [load]);

  const state = loaded?.date === today ? loaded.state : null;
  const hijri = hijriDateOf(addDays(today, settings.hijriOffset));
  const season = state && !practiceLocked ? seasonCardOf(hijri, state.ramadanPlan, lifecycle) : null;
  const anniversary = state ? recentAnniversary(today, setupDateOf(settings.setupDate, overview.days)) : null;
  const recap = anniversary && state && !state.recapClosed.includes(anniversary.n) ? anniversary : null;
  const weekly: WeeklyNote | null = state
    ? weeklyNoteOf({ days: overview.days, today, weekStart, lifecycle, dismissedWeek: state.weeklyClosed })
    : null;
  const roadmap = loaded?.date === today ? loaded.roadmap : null;
  const weeklyShows = !!weekly && (weekly.lines || roadmap !== null);
  const reasonDue =
    !!state &&
    !loaded?.motivationDay &&
    reasonEchoDue({ reason: state.reason, state: state.reasonEcho, today, lifecycle, days: overview.days, child });
  const kind = season
    ? season.kind
    : recap
      ? "recap"
      : weeklyShows
        ? "weekly"
        : // The week-start day's echo belongs to the weekly note; closing the note closes it too.
          reasonDue && (dayState === "DAY-DONE" || dayState === "DAY-KEPT") && weekdayOf(today) !== weekStart
          ? "reason"
          : null;
  const reasonShows = kind === "reason" || (kind === "weekly" && reasonDue);

  // 6.6: the echo waits 30 days from the day it shows.
  useEffect(() => {
    if (!reasonShows || !state || state.reasonEcho.shownOn === today) return;
    const next = { hidden: false, shownOn: today };
    setLoaded((current) => (current ? { ...current, state: { ...current.state, reasonEcho: next } } : current));
    saveReasonEcho(db, next).catch(console.warn);
  }, [reasonShows, state, today, db]);

  if (!state || !kind) return null;

  const update = (next: Partial<LongTermDeviceState>) =>
    setLoaded((current) => (current ? { ...current, state: { ...current.state, ...next } } : current));
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      console.warn("[LongTerm] The answer failed to save:", error);
    } finally {
      setBusy(false);
    }
  };
  const streakLine = () =>
    settings.showStreak && !child && overview.streak.length >= 1
      ? line("share.card.streak", { n: overview.streak.length })
      : null;
  const close = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={s.habitDismiss}
      onPress={() => {
        if (kind === "weekly" && weekly) {
          update({ weeklyClosed: weekly.week });
          void closeWeeklyNote(db, weekly.week).catch(console.warn);
        } else if (kind === "recap" && recap) {
          update({ recapClosed: [...state.recapClosed, recap.n] });
          void closeRecap(db, recap.n, state.recapClosed).catch(console.warn);
        } else if (kind === "reason") {
          // Closed for the rest of today, so a Home reload does not bring it back; the shown date
          // already makes it wait 30 days.
          const next = { ...state.reasonEcho, shownOn: today, closedOn: today };
          update({ reasonEcho: next });
          void saveReasonEcho(db, next).catch(console.warn);
        }
      }}
      hitSlop={8}
      style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
    >
      <X size={18} color={mutedIconColor(effectiveTheme)} />
    </Pressable>
  );
  const body = (text: string, strong = false) =>
    text ? (
      <Text
        dir={dir}
        style={{
          fontFamily: strong ? "Manrope_600SemiBold" : "Manrope_500Medium",
          fontSize: strong ? 15 : 14,
          lineHeight: 22,
        }}
        className="text-charcoal dark:text-neutral-200"
      >
        {text}
      </Text>
    ) : null;
  const reasonBlock =
    reasonShows && state.reason ? (
      <View style={{ gap: 4 }}>
        {body(line("home.reason", { reason: state.reason }))}
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            const next = { hidden: true, shownOn: today };
            update({ reasonEcho: next });
            void saveReasonEcho(db, next).catch(console.warn);
          }}
          style={{ minHeight: 44, justifyContent: "center", alignSelf: dir === "rtl" ? "flex-end" : "flex-start" }}
        >
          <Text
            dir={dir}
            style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}
            className="text-primary dark:text-primary-bright"
          >
            {line("home.reason.hide")}
          </Text>
        </Pressable>
      </View>
    ) : null;

  let content: React.ReactNode = null;
  if (kind === "ramadanOffer" && season?.kind === "ramadanOffer") {
    const year = season.year;
    const choose = (pages: number) =>
      void run(async () => {
        await saveRamadanPlan(db, { year, pages });
        await logEngagement(db, {
          kind: "offer",
          key: "ramadanPlan",
          data: { choice: pages > 0 ? "yes" : "no", pages, source: "season" },
        });
        update({ ramadanPlan: { year, pages } });
        emitHabitChanged();
      });
    content = (
      <View style={{ gap: 12 }}>
        {body(line("home.season.ramadanOffer"), true)}
        <MirroredRow dir={dir} className="flex-wrap gap-2">
          {RAMADAN_PAGE_CHOICES.map((pages) => (
            <ChoiceChip
              key={pages}
              label={formatCopyValue("pages", { unit: "pages", pages }, language) ?? String(pages)}
              selected={false}
              disabled={busy}
              onPress={() => choose(pages)}
            />
          ))}
        </MirroredRow>
        {/* GR2-01: what the largest choice means, so it is picked for the busiest day, not the best. */}
        {body(line("home.season.ramadanCapacity"))}
        <Button
          dir={dir}
          variant="outline"
          className={OUTLINE_BORDER}
          disabled={busy}
          onPress={() => choose(0)}
          label={line("up.notNow")}
        />
      </View>
    );
  } else if (kind === "shawwalAsk" && season?.kind === "shawwalAsk") {
    const answer = (choice: "keep" | "usual") =>
      void run(async () => {
        const next = answerShawwal(season.plan, choice, today);
        await saveRamadanPlan(db, next);
        await logEngagement(db, { kind: "offer", key: "shawwal", data: { choice, source: "season" } });
        update({ ramadanPlan: next });
        emitHabitChanged();
      });
    content = (
      <View style={{ gap: 12 }}>
        {body(line("home.season.shawwal"), true)}
        <Button
          dir={dir}
          variant="outline"
          className={OUTLINE_BORDER}
          disabled={busy}
          onPress={() => answer("keep")}
          label={line("home.season.shawwalKeep")}
        />
        <Button
          dir={dir}
          variant="outline"
          className={OUTLINE_BORDER}
          disabled={busy}
          onPress={() => answer("usual")}
          label={line("home.season.shawwalUsual")}
        />
      </View>
    );
  } else if (kind === "recap" && recap) {
    content = (
      <View style={{ gap: 12 }}>
        <MirroredRow dir={dir} className="items-start gap-2">
          <View style={{ flex: 1 }}>{body(line(recap.n === 1 ? "home.recap" : "home.recap.more"), true)}</View>
          {close}
        </MirroredRow>
        <Button dir={dir} onPress={() => setRecapOpen(true)} label={line("recap.open")} testID="recap-open" />
      </View>
    );
  } else if (kind === "weekly" && weekly) {
    const headline = weekly.full ? line("home.weekly.full") : line("home.weekly", { n: weekly.wirdDays });
    const totals = loaded?.week;
    const pagesLine =
      totals && (totals.pages > 0 || totals.lines > 0)
        ? line("home.weekly.pages", { pages: { unit: "pages", pages: totals.pages }, lines: totals.lines })
        : "";
    const roadmapLine = roadmap
      ? line("pr.roadmap", { juz: roadmap.juz, doneN: roadmap.done, total: { unit: "pages", pages: roadmap.total } })
      : "";
    content = (
      <View style={{ gap: 8 }}>
        <MirroredRow dir={dir} className="items-start gap-2">
          <View style={{ flex: 1, gap: 4 }}>
            {weekly.lines ? body(headline, true) : body(roadmapLine, true)}
            {weekly.lines ? body(pagesLine) : null}
            {weekly.lines && roadmapLine ? body(roadmapLine) : null}
          </View>
          {close}
        </MirroredRow>
        {reasonBlock}
        {weekly.lines && !child ? (
          <Button
            dir={dir}
            variant="outline"
            className={OUTLINE_BORDER}
            onPress={() =>
              // GR2-01: a week's note is shared without the streak unless the user adds it.
              setShare({
                headline,
                streak: streakLine(),
                streakHiddenAtStart: true,
                weekLabel: line("share.card.week"),
                row: weekly.row,
              })
            }
            label={line("home.weekly.share")}
            testID="weekly-share"
          />
        ) : null}
      </View>
    );
  } else if (kind === "reason") {
    content = (
      <MirroredRow dir={dir} className="items-start gap-2">
        <View style={{ flex: 1 }}>{reasonBlock}</View>
        {close}
      </MirroredRow>
    );
  }

  return (
    <>
      <Card elevation="low" className="mt-4 p-5" accessibilityLiveRegion="polite" testID={`long-term-${kind}`}>
        {content}
      </Card>
      {recap ? (
        <RecapSheet
          db={db}
          open={recapOpen}
          onClose={() => setRecapOpen(false)}
          overview={overview}
          anniversary={recap.on}
          showZayt={showZayt}
          canShare={!child}
          language={language}
          s={s}
          onShare={({ headline, streak }) => {
            setRecapOpen(false);
            setShare({
              headline,
              // The recap's own "Longest streak in your year", not today's streak (one year, one count).
              streak: child ? null : streak,
              weekLabel: line("share.card.week"),
              row: weekRowOf(overview.days, shareWeekStart(today, weekStart)),
            });
          }}
        />
      ) : null}
      <ShareCardSheet
        card={share}
        onClose={() => setShare(null)}
        showZayt={showZayt}
        language={language}
        s={s}
        onToast={onToast}
      />
    </>
  );
}
