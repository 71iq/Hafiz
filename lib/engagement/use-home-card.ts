/**
 * Engagement spec v4, 8.3: the Home streak card's state. Reads the device context when the overview
 * loads, rebuilds the model at each instant the card can change (a phase, noon, the cutoff), and
 * stores what it showed: today's Zayt line for its slot (D-10) and the once-notes seen for the first
 * time. The model itself is buildHomeCard, the pure function the lifecycle suite renders.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { AppDatabase } from "@/lib/database/types";
import { writeUserSetting } from "@/lib/database/user-settings";
import {
  buildHomeCard,
  HOME_LATER_AVAILABLE,
  homeNextChange,
  loadHomeCardContext,
  markHomeLaterUsed,
  rememberHomeNotes,
  rememberHomeSpeech,
  saveFinishStrong,
  type HomeCard,
  type HomeCardBuild,
  type HomeCardContext,
} from "@/lib/engagement/home-load";
import type { OffAppTarget } from "@/lib/habit/off-app";
import { markTogetherMilestone, subscribeLinksChanged } from "@/lib/engagement/links-read";
import type { HomeMoment } from "@/lib/engagement/missed-moments";
import { offAppQueue } from "@/lib/habit/off-app-queue";
import { recordOffAppDay, type HabitOverview } from "@/lib/habit/queries";
import { createId } from "@/lib/id";
import { HABIT_SETTING_KEYS, markCelebrated, settleMonthCalendar } from "@/lib/habit/settings";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { addDays } from "@/lib/habit/dates";
import { requestHomeLater } from "@/lib/notifications/schedule";

export type HomeCardInputs = Omit<
  HomeCardBuild,
  "snapshot" | "days" | "settings" | "context" | "now" | "laterAvailable" | "offAppStaged"
>;

export type HomeCardActions = Readonly<{
  /** 2.8.1: move the cue to the Later point. Resolves to whether a Later was set. */
  later: () => Promise<boolean>;
  /** 6.2 "Start a new streak instead": end this earn-back window on every device. */
  declineEarnBack: () => Promise<void>;
  /** D-54: answer the finish-strong question for this month. */
  finishStrong: (accepted: boolean) => Promise<void>;
  /**
   * D-16: stage "I did my wird away from Hafiz" for today or yesterday from `surface`. It is written
   * when its undo toast ends or the app leaves the foreground. Returns whether it was staged.
   */
  offApp: (target: OffAppTarget, options: { surface: "home" | "break"; listener?: boolean }) => boolean;
}>;

export function useHomeCard(
  db: AppDatabase,
  overview: HabitOverview | null,
  inputs: HomeCardInputs,
  options: Readonly<{
    /** Whether Home is the screen in front. Left out, it always is. */
    focused?: Readonly<{ current: boolean }>;
  }> = {},
): { card: HomeCard | null; failed: boolean; pending: boolean; celebrated?: ReadonlySet<string>; refreshing: boolean; actions: HomeCardActions } {
  const [context, setContext] = useState<Readonly<{ for: HabitOverview; value: HomeCardContext }> | null>(null);
  // The overview whose context failed to load, so the held card does not stand in for it.
  const [loadFailedFor, setLoadFailedFor] = useState<HabitOverview | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [reload, setReload] = useState(0);
  const staged = useSyncExternalStore(offAppQueue.subscribe, offAppQueue.pending, offAppQueue.pending);
  const offAppStaged = staged?.date ?? null;

  // The device records the card reads, again whenever the overview reloads (focus, sync, a new day).
  useEffect(() => {
    if (!overview) return;
    let live = true;
    // GR2-01: the ring's calendar is settled from the language at the first read, then kept.
    settleMonthCalendar(db, overview.settings, inputs.language).catch((error: unknown) =>
      console.warn("[Habit] Could not settle the month calendar:", error),
    );
    loadHomeCardContext(db, overview)
      .then((value) => {
        if (!live) return;
        setNow(new Date());
        setContext({ for: overview, value });
      })
      .catch((error) => {
        console.warn("[Habit] The streak card's context failed to load:", error);
        if (live) setLoadFailedFor(overview);
      });
    return () => {
      live = false;
    };
    // The language only seeds an unset calendar once; a language change alone need not reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, overview, reload]);

  // 6.9, 3.17: a link pull that changed the buddy row or brought a cheer reloads the card. Behind
  // another screen it waits: a reload would read moments owed now (a khatm a running session is about
  // to show) and record them unseen. Focus brings a new overview, which reloads the card anyway.
  const focusRef = options.focused;
  useEffect(
    () =>
      subscribeLinksChanged(() => {
        if (!focusRef || focusRef.current) setReload((value) => value + 1);
      }),
    [focusRef],
  );

  const ready = overview && context?.for === overview ? context.value : null;
  // GR2-02: an owed moment shows once (see below); while one is held today the counts stay quiet.
  const [momentHeld, setMomentHeld] = useState<Readonly<{ today: string; moment: HomeMoment }> | null>(null);
  const momentOnScreen = !!overview && momentHeld?.today === overview.today && momentHeld.moment.card !== null;
  // A model that cannot be built leaves Home without the card rather than without Home.
  const built = useMemo((): Readonly<{ card: HomeCard | null; failed: boolean }> => {
    // GR3: the card does not wait for the resolver's step. Until it comes (a null step) its lines name
    // no amount, never the minimum as today's step, and the step fills in on the same card.
    if (!overview || !ready) return { card: null, failed: false };
    try {
      return {
        card: buildHomeCard({
          ...inputs,
          snapshot: overview,
          days: overview.days,
          settings: overview.settings,
          context: ready,
          now,
          laterAvailable: HOME_LATER_AVAILABLE,
          offAppStaged,
          momentOnScreen,
        }),
        failed: false,
      };
    } catch (error) {
      console.warn("[Habit] The streak card could not be built:", error);
      return { card: null, failed: true };
    }
  },
    // The inputs are spread field by field so a new object with the same values keeps the model.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      overview,
      ready,
      now,
      offAppStaged,
      momentOnScreen,
      inputs.language,
      inputs.step,
      inputs.planUnit,
      inputs.wirdLeft,
      inputs.planLeft,
      inputs.newLinesLeft,
      inputs.hasMemorized,
      inputs.showZayt,
      inputs.graceNoteDismissed,
      inputs.welcomeBack,
      inputs.hijri,
    ],
  );
  const fresh = built.card;
  const loadFailed = !!overview && !ready && loadFailedFor === overview;
  const failed = built.failed || loadFailed;

  // A reload (focus, a review, a sync) brings a new overview before its context is read. Until it
  // is, the card last built for the same day stays, so a return to Home does not blank the card to
  // its skeleton. A new day waits for its own context: yesterday's card would be wrong. A context
  // that failed to load drops the held card too, since nothing would rebuild it at the next phase.
  const [held, setHeld] = useState<Readonly<{ today: string; card: HomeCard }> | null>(null);
  if (fresh && overview && (held?.card !== fresh || held.today !== overview.today)) {
    setHeld({ today: overview.today, card: fresh });
  }
  const shown = fresh ?? (overview && !ready && !loadFailed && held?.today === overview.today ? held.card : null);
  // GR2-02: an owed moment shows once. Its keys are recorded once it has rendered, and a later read
  // (a sync, a review) no longer owes it, so this mount keeps showing it for the rest of the day
  // instead of taking it away mid-view. The next open does not show it.
  const freshMoment = fresh?.model.moment ?? null;
  if (freshMoment && overview && (momentHeld?.moment !== freshMoment || momentHeld.today !== overview.today)) {
    setMomentHeld({ today: overview.today, moment: freshMoment });
  }
  const keptMoment = !freshMoment && momentHeld && overview && momentHeld.today === overview.today ? momentHeld.moment : null;
  const card = useMemo(
    () => (shown && keptMoment ? { ...shown, model: { ...shown.model, moment: keptMoment } } : shown),
    [shown, keptMoment],
  );
  // The card is on its way: the skeleton holds its place, so a surface that defers to the card (the
  // wird reminder banner) does not show a line the card then replaces.
  const pending = !!overview && !card && !failed;

  // Rebuild at the next instant the card can change without new data.
  const nextChange = fresh
    ? homeNextChange({ now, times: fresh.times, eagerStartsAt: fresh.view.deadline.eagerStartsAt })
    : null;
  useEffect(() => {
    if (!nextChange) return;
    const timer = setTimeout(() => setNow(new Date()), Math.max(0, nextChange.getTime() - Date.now()) + 1000);
    return () => clearTimeout(timer);
  }, [nextChange?.getTime()]); // eslint-disable-line react-hooks/exhaustive-deps

  // D-10 and the once-notes: remember what this open showed, from the card built for it.
  const today = overview?.today ?? null;
  const zayt = fresh?.model.zayt ?? null;
  const speechKey = zayt?.speech?.key ?? null;
  const slot = zayt?.slot ?? null;
  const storedKey = slot && ready ? (ready.todaySpeech[slot] ?? null) : null;
  useEffect(() => {
    if (!today || !slot || !speechKey || speechKey === storedKey) return;
    rememberHomeSpeech(db, { date: today, slot, key: speechKey }).catch(console.warn);
  }, [db, today, slot, speechKey, storedKey]);
  // GR1-06: a shared milestone of days kept together is recorded on the account the first time it shows.
  const togetherKeys = fresh?.model.togetherKeys.join("|") ?? "";
  useEffect(() => {
    if (!togetherKeys) return;
    for (const key of togetherKeys.split("|")) void markTogetherMilestone(db, key).catch(console.warn);
  }, [db, togetherKeys]);
  // GR2-02: record the owed moment's keys after the commit that rendered it.
  const momentKeys = freshMoment?.keys.join("|") ?? "";
  useEffect(() => {
    if (!momentKeys) return;
    void (async () => {
      for (const key of momentKeys.split("|")) await markCelebrated(db, key);
    })().catch(console.warn);
  }, [db, momentKeys]);
  const firstShown = fresh?.model.firstShown.join("|") ?? "";
  useEffect(() => {
    if (!today || !firstShown) return;
    rememberHomeNotes(db, firstShown.split("|"), today).catch(console.warn);
  }, [db, today, firstShown]);

  const laterAt = card?.model.later?.at ?? null;
  const laterPrayer = card?.model.later?.prayerName ?? null;
  const later = useCallback(async () => {
    if (!laterAt || !today) return false;
    const set = await requestHomeLater(db, laterAt, { prayer: laterPrayer });
    if (set) await markHomeLaterUsed(db, today);
    setReload((value) => value + 1);
    return set;
  }, [db, laterAt, laterPrayer, today]);

  const windowStart = card?.model.earnBack?.windowStart ?? null;
  const declineEarnBack = useCallback(async () => {
    if (!windowStart) return;
    await writeUserSetting(db, HABIT_SETTING_KEYS.earnBackDeclined, windowStart);
    emitHabitChanged();
  }, [db, windowStart]);

  const month = card?.model.month?.finish ?? null;
  const monthId = card?.model.month?.id ?? null;
  const finishStrong = useCallback(
    async (accepted: boolean) => {
      if (!month || !monthId || !today) return;
      await saveFinishStrong(db, { month: monthId, from: today, k: month.k, m: month.m, accepted });
      setReload((value) => value + 1);
    },
    [db, month, monthId, today],
  );

  const offAppCard = card?.model.offApp ? card : null;
  const offApp = useCallback(
    (target: OffAppTarget, options: { surface: "home" | "break"; listener?: boolean }) => {
      const offered = offAppCard?.model.offApp;
      if (!offAppCard || !offered || !overview || !(target === "today" ? offered.today : offered.yesterday)) return false;
      const date = target === "today" ? overview.today : addDays(overview.today, -1);
      const { facts, deadline } = offAppCard.view;
      const context = {
        surface: options.surface,
        listener: options.listener,
        stakeDay: facts.stake !== "none",
        phase: deadline.phase,
      };
      const id = createId("offapp");
      const enteredAt = new Date();
      offAppQueue.stage({
        id,
        date,
        target,
        commit: async () => {
          const changed = await recordOffAppDay(db, { id, date, target, enteredAt, context });
          // 2.9.2: the same sequence as a session that meets the minimum (tray, plan, gate, widget, Home).
          if (changed) emitHabitChanged();
        },
      });
      return true;
    },
    [db, offAppCard, overview],
  );

  return { card, failed, pending, celebrated: ready?.owed?.celebrated, refreshing: !!overview && !ready && !failed, actions: { later, declineEarnBack, finishStrong, offApp } };
}
