import { readPlannedCues } from "@/lib/engagement/intention";
import { practiceRoutine, type RoutineFor } from "@/lib/engagement/routine";
import { z } from "zod";
import {
  sleepMinutesFor,
  engagementTimes,
  type EngagementClockInput,
  type EngagementProfile,
} from "@/lib/engagement/clock";
import { lifetimeThrough } from "@/lib/engagement/facts";
import { taperHolds } from "@/lib/engagement/lifecycle";
import { readEngagementLog, ROUTINE_OFF_KEY, type EngagementEvent } from "@/lib/engagement/log";
import { recordOffer, type OfferChoice } from "@/lib/engagement/motivation";
import {
  anchorFingerprint,
  chosenAnchorAt,
  DEFAULT_TIMING_STATE,
  eveningOnlyHolds,
  fadeConditionHolds,
  learnTiming,
  nightSittingStart,
  NO_LEARNED_TIMING,
  OFFER_COOLDOWN_DAYS,
  timingOffer,
  timingStarts,
  timingSuggestion,
  TIMING_OFFER_KEYS,
  usualEveningStart,
  withLearnedTiming,
  type FadeReason,
  type LearnedTiming,
  type MorningCue,
  type TimingOffer,
  type TimingStart,
  type TimingState,
} from "@/lib/engagement/timing";
import { writeUserSetting } from "@/lib/database/user-settings";
import { parseSettingJson, readUserSettings } from "@/lib/database/setting-reads";
import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { addDays, deviceTimeZone, type LocalDate } from "@/lib/habit/dates";
import type { HabitOverview } from "@/lib/habit/queries";
import { HABIT_SETTING_KEYS } from "@/lib/habit/settings";
import { isRestDay } from "@/lib/habit/rest-days";
import { toDayMap } from "@/lib/habit/streak";
import { deviceClock, formatClockMinutes, type DayClock } from "@/lib/notifications/clock";
import { eveningSlotAt, fallbackSlotAt } from "@/lib/notifications/day-times";
import { studyArmsOn, studyLimitsOf, type StudyState } from "@/lib/engagement/experiments";
import { isFired, readLogSince, readSessionStartsSince, responseWindowOf } from "@/lib/notifications/log";
import { ramadanOn } from "@/lib/notifications/ramadan";
import {
  MAIN_ANCHOR_KEY,
  parseSavedAnchor,
  readLocalSetting,
  readReminderPrefs,
  writeLocalSetting,
  writeReminderPref,
} from "@/lib/notifications/settings";
import type { ReminderAnchor, ReminderPrefs } from "@/lib/notifications/types";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { createPrayerTimesLookup, type DayPrayerTimes } from "@/lib/prayer/times";

/**
 * 3.8 on the device. The offsets and the fallback slot are device_ keys (step 9), which never sync and
 * leave with "Clear my engagement data" (set.clearHint names the learned times):
 *
 * - device_engagement_timing: the user's answers (TimingState), written only from Home and Settings;
 * - device_engagement_timing_anchor: the anchor the learning counts from and since when, written only
 *   by the reminder run, so the two writers never overwrite each other's record.
 */
const TIMING_KEY = "device_engagement_timing";
export const TIMING_ANCHOR_KEY = "device_engagement_timing_anchor";

/** Counted starts are read this far back: the 60-day evening lookback plus the fade's 21 days. */
const STARTS_LOOKBACK_DAYS = 90;
const DAY_MS = 86_400_000;

const stateSchema = z.object({
  exact: z.boolean().catch(false),
  flexible: z.boolean().optional().catch(false),
  routineSince: z.string().datetime().optional().catch(undefined),
  moved: z
    .object({ anchor: z.string(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
    .nullable()
    .catch(null),
  fade: z
    .object({ usual: z.number().int().min(0).max(1439) })
    .nullable()
    .catch(null),
  night: z
    .object({ start: z.number().int().min(0).max(239) })
    .nullable()
    .catch(null),
  eveningOnly: z.boolean().catch(false),
  taper: z.boolean().catch(false),
});
/**
 * `since`: when this anchor was first planned, for the morning offset (reset on an anchor change).
 * `from`: when learning began on this device, for the evening start, which no anchor change resets.
 */
const anchorRecordSchema = z.object({
  zone: z.string().optional(),
  routineFrom: z.string().datetime().optional(),
  anchor: z.string(),
  since: z.string().datetime(),
  from: z.string().datetime(),
});
export type TimingAnchorRecord = z.infer<typeof anchorRecordSchema>;

export async function readTimingState(db: DatabaseExecutor): Promise<TimingState> {
  const stored = await readLocalSetting(db, TIMING_KEY, stateSchema);
  return stored ? { ...DEFAULT_TIMING_STATE, ...stored } : DEFAULT_TIMING_STATE;
}

/** One read-modify-write of the answers record. */
export async function updateTimingState(
  db: DatabaseExecutor,
  change: (state: TimingState) => TimingState,
): Promise<TimingState> {
  const next = change(await readTimingState(db));
  await writeLocalSetting(db, TIMING_KEY, next);
  return next;
}

/**
 * When the learning for this anchor starts (3.8 step 9): the recorded date for the same anchor, else
 * now. No record means the first run of this version or "Clear my engagement data", so learning
 * starts from there and a cleared device never gets its learned times straight back.
 */
export function learningSince(
  record: TimingAnchorRecord | null,
  anchorKey: string,
  now: Date,
): Readonly<{ morning: Date; evening: Date }> {
  if (record === null) return { morning: now, evening: now };
  return { morning: record.anchor === anchorKey ? new Date(record.since) : now, evening: new Date(record.from) };
}

/** The run records the anchor the first time and every time it changes, here or on another device. */
export async function noteTimingAnchor(db: DatabaseExecutor, anchor: ReminderAnchor, now: Date): Promise<void> {
  const key = anchorFingerprint(anchor);
  const record = await readLocalSetting(db, TIMING_ANCHOR_KEY, anchorRecordSchema);
  const zone = deviceTimeZone(now);
  if (record?.anchor === key && record.zone === zone) return;
  const at = now.toISOString();
  await writeLocalSetting(db, TIMING_ANCHOR_KEY, {
    zone,
    anchor: key,
    since: record?.anchor === key ? record.since : at,
    from: record?.from ?? at,
    routineFrom: record?.zone && record.zone !== zone ? at : record?.routineFrom,
  });
}

/**
 * The start times of the sessions that counted (3.8 step 1): the session behind each habit day that
 * met the minimum, was made up or was earned back. Off-app days have no session row, so they never join.
 */
export async function readCountedStarts(db: DatabaseExecutor, since: Date): Promise<string[]> {
  const rows = await db.getAllAsync<{ started_at: string }>(
    `SELECT DISTINCT s.started_at AS started_at FROM habit_days d
     JOIN review_sessions s ON s.id = d.source_session_id
     WHERE d.status IN ('done', 'made_up', 'earned_back') AND s.deleted_at IS NULL AND s.started_at >= ?
     ORDER BY s.started_at`,
    [since.toISOString()],
  );
  return rows.map((row) => row.started_at);
}

export type TimingContext = Readonly<{
  state: TimingState;
  anchorKey: string;
  since: Readonly<{ morning: Date; evening: Date }>;
  starts: readonly TimingStart[];
  learned: LearnedTiming;
  routineFor?: RoutineFor;
  flexible?: boolean;
}>;

export type TimingLoadInput = Readonly<{
  plannedCues?: ReadonlyMap<LocalDate, unknown>;
  now: Date;
  clock?: DayClock;
  prefs: Pick<ReminderPrefs, "anchor" | "ramadanAnchor">;
  prayers: (date: LocalDate) => DayPrayerTimes | null;
  profile: EngagementProfile;
  /** D-32: the Hijri adjustment, so the Ramadan anchor starts on the adjusted date. */
  hijriOffset?: number;
}>;

export async function loadTimingContext(
  db: DatabaseExecutor,
  { now, clock = deviceClock, prefs, prayers, plannedCues, profile, hijriOffset = 0 }: TimingLoadInput,
): Promise<TimingContext> {
  const anchorKey = anchorFingerprint(prefs.anchor);
  const [settingsMap, instants] = await Promise.all([
    readUserSettings(db, [TIMING_KEY, TIMING_ANCHOR_KEY, ROUTINE_OFF_KEY, MAIN_ANCHOR_KEY]),
    readCountedStarts(db, new Date(now.getTime() - STARTS_LOOKBACK_DAYS * DAY_MS)),
  ]);
  const storedState = parseSettingJson(settingsMap.get(TIMING_KEY), stateSchema);
  const state = storedState ? { ...DEFAULT_TIMING_STATE, ...storedState } : DEFAULT_TIMING_STATE;
  const record = parseSettingJson(settingsMap.get(TIMING_ANCHOR_KEY), anchorRecordSchema);
  const starts = timingStarts(instants, clock);
  const since = learningSince(record, anchorKey, now);
  const anchorAt = chosenAnchorAt({
    clock,
    prayers,
    anchor: prefs.anchor,
    ramadanAnchor: prefs.ramadanAnchor,
    isRamadan: ramadanOn(hijriOffset),
  });
  const learned = learnTiming({ starts, now, state, anchorAt, since, child: profile === "child" });
  const context = { state, anchorKey, since, starts, learned };
  if (
    profile === "child" ||
    state.exact ||
    settingsMap.get(ROUTINE_OFF_KEY) === "true" ||
    !record ||
    record.anchor !== anchorKey ||
    (record.zone && record.zone !== deviceTimeZone(now))
  )
    return context;
  const floor = Math.max(
    +since.morning,
    +since.evening,
    record.routineFrom ? Date.parse(record.routineFrom) : 0,
    state.routineSince ? Date.parse(state.routineSince) : 0,
  );
  const usable = starts.filter((s) => +s.at >= floor && s.at < now);
  const ramadan = ramadanOn(hijriOffset);
  const prayer =
    prefs.anchor.kind === "prayer"
      ? (date: LocalDate) => {
          if (!prayers(date)) return null;
          const at = anchorAt(date);
          return at && clock.dateOf(at) === date ? clock.minutesOf(at) : null;
        }
      : undefined;
  const cues = plannedCues ?? (await readPlannedCues(db, clock.dateOf(now)).catch(() => null));
  if (!cues) return context;
  // An actual saved choice may guide one gentle cue even before enough practice.
  // A default, stale or substituted time is never evidence of a routine.
  const saved = parseSavedAnchor(settingsMap.get(MAIN_ANCHOR_KEY));
  const explicit = saved && anchorFingerprint(saved) === anchorKey;
  const cache = new Map<LocalDate, ReturnType<RoutineFor>>();
  const routineFor: RoutineFor = (date) => {
    if (cues.has(date)) return null;
    if (!cache.has(date)) {
      const seasonal = prefs.ramadanAnchor && ramadan(date);
      const forecast = seasonal ? null : practiceRoutine(usable, clock, date, prayer);
      const chosen = !forecast && !seasonal && explicit && (!prayer || prayer(date) !== null) ? anchorAt(date) : null;
      cache.set(date, chosen && clock.dateOf(chosen) === date
        ? { center: chosen, from: chosen, until: new Date(chosen.getTime() + 30 * 60_000), strong: false }
        : forecast);
    }
    return cache.get(date) ?? null;
  };
  return {
    ...context,
    routineFor,
    flexible: state.flexible === true && !state.fade && !state.night && !state.eveningOnly,
  };
}

/** The learned timing, or none when it cannot be read: reminders then keep the chosen times. */
export async function readPracticeTiming(
  db: DatabaseExecutor,
  input: TimingLoadInput,
): Promise<Pick<TimingContext, "learned" | "routineFor" | "flexible">> {
  return loadTimingContext(db, input).catch((error: unknown) => {
    console.warn("[Timing] Could not read the learned times:", error);
    return { learned: NO_LEARNED_TIMING };
  });
}

// ---------------------------------------------------------------------------------------------
// Home's timing card.

export type TimingCardLoad = Readonly<{ offer: TimingOffer; anchorKey: string; anchor: ReminderAnchor }>;

function choiceOf(event: EngagementEvent): string | null {
  return typeof event.data.choice === "string" ? event.data.choice : null;
}

/** D-49, D-53: the latest 90-day check said "The app reminds me" or an automaticity of 6 or 7. */
function motivationAsksFade(events: readonly EngagementEvent[]): boolean {
  const latest = events.filter((event) => event.kind === "motivation").at(-1);
  if (!latest) return false;
  const automaticity = latest.data.automaticity;
  return latest.data.answer === "a3" || (typeof automaticity === "number" && automaticity >= 6);
}

export async function loadTimingOffer(
  db: DatabaseExecutor,
  overview: Pick<HabitOverview, "today" | "days" | "settings" | "streak">,
  { now = new Date(), clock = deviceClock }: { now?: Date; clock?: DayClock } = {},
): Promise<TimingCardLoad | null> {
  const today = clock.dateOf(now);
  const [prefs, location] = await Promise.all([readReminderPrefs(db), readPrayerLocation(db)]);
  const prayers = createPrayerTimesLookup(location);
  const profile = overview.settings.profile;
  const since = new Date(now.getTime() - 60 * DAY_MS);
  const [context, events, log, sessionStarts] = await Promise.all([
    loadTimingContext(db, { now, clock, prefs, prayers, profile, hijriOffset: overview.settings.hijriOffset }),
    readEngagementLog(db, {
      kinds: ["offer", "motivation"],
      since: addDays(today, -Math.max(...Object.values(OFFER_COOLDOWN_DAYS))),
    }),
    readLogSince(db, since),
    readSessionStartsSince(db, since),
  ]);
  const base: EngagementClockInput = {
    clock,
    prayers,
    anchor: prefs.anchor,
    reviewAnchor: prefs.reviewAnchor,
    ramadanAnchor: prefs.ramadanAnchor,
    isRamadan: ramadanOn(overview.settings.hijriOffset),
    sleepMinutes: sleepMinutesFor(profile, overview.settings.sleepTime),
  };
  const { learned, starts, state } = context;
  const clockInput = withLearnedTiming(base, learned);
  const times = engagementTimes(clockInput, today);
  const chosen = chosenAnchorAt(base)(today);
  const movedAt = !context.flexible && chosen && times.anchorAt.getTime() !== chosen.getTime() ? times.anchorAt : null;
  // D-63: wird reminders that went out and whose 2-hour window has closed.
  const sessions = sessionStarts.map((start) => Date.parse(start)).filter(Number.isFinite);
  const cues: MorningCue[] = log
    .filter((row) => row.type === "wird_reminder" && isFired(row, now) && responseWindowOf(row).end <= now.getTime())
    .map((row) => {
      const window = responseWindowOf(row);
      return {
        at: new Date(row.scheduled_for),
        converted: sessions.some((at) => at >= window.start && at <= window.end),
      };
    });
  const usual = usualEveningStart(starts, now);
  const selfStarted = fadeConditionHolds({
    starts,
    now,
    clock,
    eveningAt: (date) =>
      eveningSlotAt(clockInput, date, {
        learnedStart: learned.eveningStart !== null ? clock.at(date, learned.eveningStart) : null,
      }),
  });
  const fadeDue = fadeDueFor({
    study: overview.settings.study ?? null,
    today,
    selfStarted,
    answerAsks: motivationAsksFade(events),
  });
  const offer = timingOffer({
    today,
    child: profile === "child",
    doneToday: overview.streak.doneToday,
    lifetime: lifetimeThrough(toDayMap(overview.days), today),
    prefs: { enabled: prefs.enabled, wird: prefs.types.wird_reminder, evening: prefs.types.streak_at_risk },
    anchorKey: context.anchorKey,
    state,
    learned,
    movedAt,
    nightStart: nightSittingStart(starts, now),
    eveningOnly: eveningOnlyHolds(cues, starts),
    suggestion: timingSuggestion({
      starts,
      now,
      clock,
      anchor: prefs.anchor,
      prayers,
      anchorAt: chosenAnchorAt(base),
      since: context.since.morning,
    }),
    fadeDue,
    fade: usual === null ? null : { at: fallbackSlotAt(clockInput, today, clock.at(today, usual)), usual },
    events: events.filter((event) => event.kind === "offer"),
    // 3.10: rest weekdays count as kept and as neither a wird day nor a miss.
    taperDue: taperHolds(toDayMap(overview.days), today, (date) => isRestDay(overview.settings.restWeekdays, date)),
  });
  return offer ? { offer, anchorKey: context.anchorKey, anchor: prefs.anchor } : null;
}

const OFFER_KEY: Readonly<Record<TimingOffer["kind"], string>> = {
  moved: TIMING_OFFER_KEYS.moved,
  night: TIMING_OFFER_KEYS.night,
  eveningOnly: TIMING_OFFER_KEYS.eveningOnly,
  suggest: TIMING_OFFER_KEYS.suggest,
  fade: TIMING_OFFER_KEYS.fade,
  taper: TIMING_OFFER_KEYS.taper,
};

/** M-24: the card is on screen. The moved note also remembers the anchor it was shown for. */
export async function markTimingOfferShown(
  db: AppDatabase,
  load: TimingCardLoad,
  now: Date = new Date(),
): Promise<void> {
  const today = deviceClock.dateOf(now);
  const events = await readEngagementLog(db, { kinds: ["offer"], since: today });
  const key = OFFER_KEY[load.offer.kind];
  if (events.some((event) => event.key === key && choiceOf(event) === null)) return;
  await db.withTransactionAsync(async (tx) => {
    await recordOffer(tx, { key, choice: null, source: "home", now });
    if (load.offer.kind === "moved") {
      await updateTimingState(tx, (state) => ({ ...state, moved: { anchor: load.anchorKey, date: today } }));
    }
  });
}

/**
 * A choice on the card. "accept" applies the offer: the moved note keeps the learned time, the night
 * plan and the fade are recorded on this device, the evening-only plan is recorded on this device
 * and turns the synced morning reminder switch off (which older apps honor too), and a suggestion
 * moves the reminder time. "keep"
 * changes nothing, except on the moved note, where "Keep my time" turns the learned shift off.
 */
export async function answerTimingOffer(
  db: AppDatabase,
  load: TimingCardLoad,
  choice: Extract<OfferChoice, "accept" | "keep">,
  now: Date = new Date(),
): Promise<void> {
  const { offer } = load;
  await db.withTransactionAsync(async (tx) => {
    await recordOffer(tx, { key: OFFER_KEY[offer.kind], choice, source: "home", now });
    if (offer.kind === "moved" && choice === "keep") {
      await updateTimingState(tx, (state) => ({ ...state, exact: true }));
    } else if (offer.kind === "night" && choice === "accept") {
      await updateTimingState(tx, (state) => ({ ...state, night: { start: offer.start } }));
    } else if (offer.kind === "fade" && choice === "accept") {
      await updateTimingState(tx, (state) => ({ ...state, fade: { usual: offer.usual } }));
    } else if (offer.kind === "eveningOnly" && choice === "accept") {
      await updateTimingState(tx, (state) => ({ ...state, eveningOnly: true }));
    } else if (offer.kind === "taper") {
      // 3.10: one offer ever on this device, whichever answer.
      await updateTimingState(tx, (state) => ({ ...state, taper: true }));
    }
  });
  if (choice !== "accept") return;
  if (offer.kind === "eveningOnly") await writeReminderPref(db, { kind: "type", type: "wird_reminder", value: false });
  if (offer.kind === "suggest") await writeReminderPref(db, { kind: "anchor", value: offer.suggestion.anchor });
  // "One is enough" keeps the reminder at the chosen time and turns the evening reminder off.
  if (offer.kind === "taper") await writeReminderPref(db, { kind: "type", type: "streak_at_risk", value: false });
}

// ---------------------------------------------------------------------------------------------
// Settings.

/** set.learned.off: "Use the exact time I chose". */
export async function setExactReminderTime(db: DatabaseExecutor, exact: boolean): Promise<void> {
  await updateTimingState(db, (state) => ({ ...state, exact, flexible: false }));
}
export async function setRoutineEnabled(db: AppDatabase, enabled: boolean) {
  await db.withTransactionAsync(async (tx) => {
    await writeLocalSetting(tx, ROUTINE_OFF_KEY, !enabled);
    await updateTimingState(tx, (state) => ({ ...state, flexible: false, routineSince: new Date().toISOString() }));
  });
}

/**
 * Why the fade offer is due, or null. Only the user's own starts let Home say they start on their
 * own; the 90-day answer alone does not. A study participant in the "lead" arm (D-49), or in the
 * baseline weeks, is never offered the slot, so the arm decides who gets the offer, not behavior.
 */
export function fadeDueFor({
  study,
  today,
  selfStarted,
  answerAsks,
}: {
  study: StudyState | null;
  today: LocalDate;
  selfStarted: boolean;
  answerAsks: boolean;
}): FadeReason | null {
  if (studyLimitsOf(studyArmsOn(study, today)).noFadeOffer) return null;
  return selfStarted ? "starts" : answerAsks ? "answer" : null;
}

/** set.fade off: the evening reminder goes back to V. */
export async function turnFadeOff(db: DatabaseExecutor): Promise<void> {
  await updateTimingState(db, (state) => ({ ...state, fade: null }));
}

/**
 * set.sleep: the synced habit_sleep_time as "HH:MM" (2.3). Choosing a sleep time ends the night plan,
 * which had set R from the night sittings instead.
 */
export async function writeSleepTime(db: AppDatabase, minutes: number): Promise<void> {
  await writeUserSetting(db, HABIT_SETTING_KEYS.sleepTime, formatClockMinutes(minutes));
  await updateTimingState(db, (state) => (state.night ? { ...state, night: null } : state));
}
