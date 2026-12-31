import { ROUTINE_OFF_KEY } from "@/lib/engagement/log";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { useCallback, useEffect, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { z } from "zod";
import { LazyPrayerTimesSetup } from "@/components/notifications/LazyPrayerTimesSetup";
import { CALCULATION_METHOD_LABEL_KEYS } from "@/lib/prayer/labels";
import { BackupTimePicker } from "@/components/notifications/BackupTimePicker";
import { ReminderTimeStepper, SittingChips } from "@/components/notifications/SittingChips";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { SwitchRow, SwitchTrack } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { useDatabase } from "@/lib/database/provider";
import { SLEEP_RANGE } from "@/lib/engagement/clock";
import {
  readTimingState,
  setExactReminderTime,
  setRoutineEnabled,
  updateTimingState,
  turnFadeOff,
  writeSleepTime,
} from "@/lib/engagement/timing-load";
import type { TimingState } from "@/lib/engagement/timing";
import { accountHonorsEngagementSettings, readHabitSettings, type HabitSettings } from "@/lib/habit/settings";
import { useAuthStore } from "@/lib/auth/store";
import {
  BROWSER_REMINDER_DEVICE,
  browserMayRemind,
  isReminderDeviceOf,
  otherReminderDevices,
  phoneOrTabletActive,
  readDeviceKeyId,
  readHeartbeats,
  setRemindOnThisDevice,
  subscribeDeviceChanged,
  type Heartbeat,
} from "@/lib/engagement/devices";
import { canAskExact, type ReliabilitySignals } from "@/lib/engagement/reliability";
import { openExactAlarmSettings, readReliability } from "@/lib/notifications/reliability-platform";
import { addDays } from "@/lib/habit/dates";
import type { UIStringKey } from "@/lib/i18n/strings";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { exportWirdCalendar } from "@/lib/notifications/calendar";
import { deviceClock, formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import {
  getNotificationPermission,
  openNotificationSystemSettings,
  requestNotificationPermission,
} from "@/lib/notifications/permission";
import type { PermissionState } from "@/lib/notifications/platform-types";
import { ramadanOn } from "@/lib/notifications/ramadan";
import { previewReminders, rescheduleReminders, type ReminderPreview } from "@/lib/notifications/schedule";
import { chipAnchor, chipOf, defaultReviewChip, reviewChipAllowed, type SittingDay } from "@/lib/notifications/review-sitting";
import {
  LOCAL_KEYS,
  readLocalSetting,
  readReminderPrefs,
  writeLocalSetting,
  writeReminderPref,
  type ReminderPrefChange,
} from "@/lib/notifications/settings";
import { localizeDigits, prayerLabel } from "@/lib/notifications/templates";
import type { WebPushState } from "@/lib/notifications/web-push";
import {
  disableWebPush,
  enableWebPush,
  readWebPushState,
  subscribeWebPushChanged,
  webPushAvailable,
} from "@/lib/notifications/web-push-load";
import { webPushPlatform } from "@/lib/notifications/web-push-platform";
import {
  DEFAULT_ANCHOR,
  MAX_PRAYER_OFFSET_MINUTES,
  TOGGLEABLE_NOTIFICATION_TYPES,
  type RamadanAnchor,
  type ReminderAnchor,
  type ReminderPrefs,
  type ToggleableNotificationType,
} from "@/lib/notifications/types";
import { readPrayerLocation } from "@/lib/prayer/settings";
import { createPrayerTimesLookup, PRAYERS, type PrayerLocation, type PrayerName } from "@/lib/prayer/times";
import { useSettings } from "@/lib/settings/context";

/** How long after the named reminder is due the screen reads the next one again (B4R H5-a). */
export const NEXT_REMINDER_RECHECK_MS = 30_000;
/** setTimeout's largest delay; a reminder further away is read again on the next refresh. */
const MAX_TIMER_MS = 2_147_483_647;

/** L for the default sleep time, 23:00, until the preview has read the stored one. */
const DEFAULT_BEDTIME_MINUTES = 22 * 60 + 30;

/** The review reminder has no row here: the second sitting's own switch turns it on and off (REMIND-07). */
const TYPE_LABELS: Readonly<Record<ToggleableNotificationType, readonly [UIStringKey, UIStringKey]>> = {
  wird_reminder: ["notifTypeWird", "notifTypeWirdHint"],
  streak_at_risk: ["notifTypeStreak", "notifTypeStreakHint"],
  remind_later: ["notifTypeRemindLater", "notifTypeRemindLaterHint"],
  late_reminder: ["notifTypeLate", "notifTypeLateHint"],
  makeup_window: ["notifTypeMakeUp", "notifTypeMakeUpHint"],
  grace_used: ["notifTypeGrace", "notifTypeGraceHint"],
  earnback_open: ["notifTypeEarnBack", "notifTypeEarnBackHint"],
  friday_kahf: ["notifTypeKahf", "notifTypeKahfHint"],
  comeback: ["notifTypeComeback", "notifTypeComebackHint"],
};

const OFFSET_STEP = 5;
const CLOCK_STEP = 15;
/** set.sleep moves in quarter hours, like the clock anchor. */
const SLEEP_STEP = 15;
/** "Morning" in the plan anchor list (3.3). */
const DEFAULT_CLOCK_MINUTES = 6 * 60;
const KIND_DEFAULTS: Readonly<Record<ReminderAnchor["kind"], ReminderAnchor>> = {
  prayer: DEFAULT_ANCHOR,
  clock: { kind: "clock", minutes: DEFAULT_CLOCK_MINUTES },
};
type RamadanChoice = RamadanAnchor | "usual";
/** Outline buttons need a visible edge; the shared outline variant is transparent only. */
const OUTLINE_BORDER = "border border-warm-300 dark:border-neutral-700";

type ReminderSwitchRowProps = {
  label: string;
  hint?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
};

/** The whole row is the 44 pt target and the accessible switch; the visual switch is decorative. */
function ReminderSwitchRow({ label, hint, value, onValueChange, disabled }: ReminderSwitchRowProps) {
  return (
    <SwitchRow
      label={label}
      hint={hint}
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      style={{ minHeight: 44, justifyContent: "center", paddingVertical: 6 }}
    >
      <MirroredRow className="items-center gap-3">
        <View style={{ flex: 1 }}>
          <Text variant="title-md">{label}</Text>
          {hint ? <Text variant="caption">{hint}</Text> : null}
        </View>
        <SwitchTrack value={value} disabled={disabled} />
      </MirroredRow>
    </SwitchRow>
  );
}

/** The main sitting: a time after a prayer with its offset, or a clock time, each with the shared stepper. */
function AnchorEditor({
  anchor,
  onChange,
  iconColor,
}: {
  anchor: ReminderAnchor;
  onChange: (value: ReminderAnchor) => void;
  iconColor: string;
}) {
  const s = useStrings();
  const { uiLanguage } = useSettings();
  return (
    <>
      <ToggleGroup<ReminderAnchor["kind"]>
        value={anchor.kind}
        onValueChange={(kind) => {
          if (kind !== anchor.kind) onChange(KIND_DEFAULTS[kind]);
        }}
        items={[
          { value: "prayer", label: s.notifAnchorAfterPrayer },
          { value: "clock", label: s.notifAnchorClock },
        ]}
      />
      {anchor.kind === "prayer" ? (
        <>
          <ToggleGroup<PrayerName>
            value={anchor.prayer}
            onValueChange={(prayer) => onChange({ ...anchor, prayer })}
            itemClassName="flex-auto px-2"
            accessibilityLabel={s.notifAnchorPrayerLabel}
            items={PRAYERS.map((prayer) => ({ value: prayer, label: prayerLabel(prayer, uiLanguage) }))}
          />
          <ReminderTimeStepper
            value={interpolate(s.notifAnchorOffset, {
              prayer: prayerLabel(anchor.prayer, uiLanguage),
              minutes: localizeDigits(anchor.offsetMinutes, uiLanguage),
            })}
            decreaseLabel={s.notifOffsetEarlier}
            increaseLabel={s.notifOffsetLater}
            canDecrease={anchor.offsetMinutes > 0}
            canIncrease={anchor.offsetMinutes < MAX_PRAYER_OFFSET_MINUTES}
            onDecrease={() => onChange({ ...anchor, offsetMinutes: Math.max(0, anchor.offsetMinutes - OFFSET_STEP) })}
            onIncrease={() => onChange({ ...anchor, offsetMinutes: Math.min(MAX_PRAYER_OFFSET_MINUTES, anchor.offsetMinutes + OFFSET_STEP) })}
            iconColor={iconColor}
          />
        </>
      ) : (
        <ReminderTimeStepper
          value={interpolate(s.notifClockValue, { time: formatClockMinutesForDisplay(anchor.minutes, uiLanguage) })}
          decreaseLabel={s.notifClockEarlier}
          increaseLabel={s.notifClockLater}
          canDecrease
          canIncrease
          onDecrease={() => onChange({ kind: "clock", minutes: (anchor.minutes - CLOCK_STEP + 1440) % 1440 })}
          onIncrease={() => onChange({ kind: "clock", minutes: (anchor.minutes + CLOCK_STEP) % 1440 })}
          iconColor={iconColor}
        />
      )}
    </>
  );
}

/**
 * Reminder settings (5.8, NOT-11): a master switch, a switch per type that never touches the
 * others, the reminder time after a prayer or at a clock time, the Ramadan time, prayer-time
 * location, the second sitting for review (REMIND-07), the app-icon badge and the calendar file. Every change replans reminders (NOT-04).
 * The screen supplies the section heading (notifSettingsTitle).
 */
type ReminderSectionState = {
  prefs: ReminderPrefs;
  permission: PermissionState | null;
  location: PrayerLocation | null;
  preview: ReminderPreview | null;
  habitSettings: HabitSettings | null;
  timing: TimingState | null;
  routineOff: boolean;
  signals: ReliabilitySignals | null;
  devices: { ownKeyId: string; beats: Heartbeat[] } | null;
  lockText: boolean | null;
  webPush: WebPushState | null;
};

export function ReminderSettingsSection() {
  const db = useDatabase();
  const s = useStrings();
  const { isRTL, isDark, uiLanguage } = useSettings();
  const [state, setState] = useState<ReminderSectionState | null>(null);
  const [webPushBlocked, setWebPushBlocked] = useState(false);
  const userId = useAuthStore((store) => store.user?.id ?? null);
  const [prayerSheetOpen, setPrayerSheetOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isWeb = Platform.OS === "web";
  const iconColor = isDark ? "#E5E5E5" : "#3F3F46";

  const refresh = useCallback(async () => {
    const [
      prefs,
      permission,
      location,
      preview,
      habitSettings,
      timing,
      signals,
      devices,
      lockText,
      webPush,
      routineOff,
    ] = await Promise.all([
      readReminderPrefs(db),
      getNotificationPermission(),
      readPrayerLocation(db),
      previewReminders(db, { language: uiLanguage }),
      // The sleep, learned-time and fade rows are extra: a failed read hides them, never the section.
      readHabitSettings(db).catch(() => null),
      readTimingState(db).catch(() => null),
      // 3.13: the exact-time and device rows are extra too, and Android only.
      readReliability().catch(() => null),
      // Reads only: the heartbeat on app start makes the key ID (D-59).
      Promise.all([readDeviceKeyId(db), readHeartbeats(db)])
        .then(([ownKeyId, beats]) => (ownKeyId ? { ownKeyId, beats } : null))
        .catch(() => null),
      // 3.18: this phone's lock screen, Android only; a failed read hides the row.
      Platform.OS === "android"
        ? readLocalSetting(db, LOCAL_KEYS.lockText, z.boolean())
            .then((value) => value === true)
            .catch(() => null)
        : Promise.resolve(null),
      // 3.15 (WP-29): this browser's web push state, web only.
      Platform.OS === "web" ? readWebPushState(db) : Promise.resolve(null),
      readLocalSetting(db, ROUTINE_OFF_KEY, z.boolean()).catch(() => true),
    ]);
    setState({
      prefs,
      permission,
      location,
      preview,
      habitSettings,
      timing,
      signals,
      devices,
      lockText,
      webPush,
      routineOff: routineOff === true,
    });
    setWebPushBlocked(Platform.OS === "web" && webPushPlatform.permission() === "denied");
  }, [db, uiLanguage]);

  useEffect(() => {
    refresh().catch(() => setError(s.notifSaveFailed));
    // Permission can change in system settings while Hafiz is in the background.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh().catch(() => {});
    });
    // WP-29: an upload the server accepted, or a release on sign-out, changes the web push row.
    const unsubscribeWebPush = subscribeWebPushChanged(() => void refresh().catch(() => {}));
    // GR1-02: a browser's first start writes its key ID and heartbeat after this screen may have read
    // them, so the web push switch shows once they exist.
    const unsubscribeDevice = subscribeDeviceChanged(() => void refresh().catch(() => {}));
    return () => {
      subscription.remove();
      unsubscribeWebPush();
      unsubscribeDevice();
    };
  }, [refresh, s.notifSaveFailed]);

  // B4R H5-a: the screen can stay open while the reminder it names posts, so read again once that
  // reminder is due. A due reminder Android still holds keeps its name (B3-FIX H5), so the read repeats
  // every 30 s until it posts and the line moves to the following one.
  const nextAt = state?.preview?.next?.at.getTime() ?? null;
  useEffect(() => {
    if (nextAt === null) return;
    const delay = Math.min(Math.max(nextAt - Date.now(), 0) + NEXT_REMINDER_RECHECK_MS, MAX_TIMER_MS);
    const timer = setTimeout(() => void refresh().catch(() => {}), delay);
    return () => clearTimeout(timer);
  }, [nextAt, state?.preview, refresh]);

  /** Every change replans the reminders (NOT-04), then reads the settings back. */
  const apply = async (write: () => Promise<void>) => {
    setError(null);
    try {
      await write();
      await rescheduleReminders(db, { language: uiLanguage });
    } catch {
      setError(s.notifSaveFailed);
    }
    await refresh().catch(() => {});
  };
  const update = (change: ReminderPrefChange) => apply(() => writeReminderPref(db, change));
  // 3.13: Android's "Alarms and reminders" page; the grant is read again on return (AppState above).
  const allowExact = () => {
    openExactAlarmSettings().catch(() => setError(s.notifSaveFailed));
  };

  const allowNotifications = async () => {
    if (state?.permission && state.permission.status !== "granted" && !state.permission.canAskAgain) {
      await openNotificationSystemSettings();
      return;
    }
    const nextPermission = await requestNotificationPermission(db);
    setState((prev) => (prev ? { ...prev, permission: nextPermission } : prev));
    await refresh().catch(() => {});
  };

  // 3.15 (WP-29): on asks the browser and names it the account's reminder device; the replan in
  // apply() uploads the plan. Off deletes the plan and gives the reminders back to the phones.
  const setWebPushOn = (on: boolean) => {
    if (!userId) return;
    void apply(async () => {
      if (!on) {
        await disableWebPush(db, userId);
        return;
      }
      const result = await enableWebPush(db, userId);
      setWebPushBlocked(result === "denied");
      if (result === "failed") throw new Error("Web push could not start");
    });
  };

  const addToCalendar = async () => {
    setError(null);
    try {
      await exportWirdCalendar(db, { language: uiLanguage });
    } catch {
      setError(s.notifCalendarFailed);
    }
  };

  if (!state) return null;
  const { prefs, permission, location, preview, habitSettings, timing, signals, devices, lockText, webPush } = state;

  const setAnchor = (value: ReminderAnchor) => void update({ kind: "anchor", value });
  const review = prefs.reviewAnchor;
  const setReview = (value: ReminderAnchor | null) => void update({ kind: "reviewAnchor", value });
  const today = deviceClock.dateOf(new Date());
  // REMIND-07: the second sitting is picked from the setup chips, and only chips later than the main
  // sitting today can be chosen. With none, the switch stays off and says why; a saved second sitting
  // stays shown and can always be turned off.
  const sittingDay: SittingDay = { clock: deviceClock, prayers: createPrayerTimesLookup(location), date: today };
  const reviewDefault = defaultReviewChip(sittingDay, prefs.anchor);
  const reviewSwitchDisabled = review === null && reviewDefault === null;
  // D-32: Ramadan on the adjusted date, the day the Ramadan anchor and the plan start.
  const showRamadan = prefs.ramadanAnchor !== null || ramadanOn(habitSettings?.hijriOffset ?? 0)(today);
  const nativeBlocked = !isWeb && permission !== null && permission.status !== "granted";

  // 2.3 set.sleep: the stored sleep time in quarter hours within the profile's range, or the night
  // plan's R while it is on (D-31); a change ends the night plan. Ramadan's later R after Taraweeh
  // lasts one month, so it shows as a hint and never becomes the stored time. Web shows the row once
  // an Android app that honors it has run on the account (P-13).
  const showSleep = habitSettings !== null && (!isWeb || accountHonorsEngagementSettings(habitSettings));
  const sleepRange = SLEEP_RANGE[habitSettings?.profile ?? "self"];
  const sleepChosen = preview ? (preview.nightPlan ? preview.sleepMinutes : preview.chosenSleepMinutes) : null;
  const sleepNow = sleepChosen !== null && Number.isFinite(sleepChosen) ? sleepChosen : null;
  const sleepEvening = sleepNow === null ? null : sleepNow < 12 * 60 ? sleepNow + 1440 : sleepNow;
  const sleepHint =
    preview && !preview.nightPlan && sleepNow !== null && preview.sleepMinutes !== sleepNow
      ? interpolate(s["set.sleep.ramadan"], { time: formatClockMinutesForDisplay(preview.sleepMinutes, uiLanguage) })
      : null;
  const sleepBase = sleepEvening === null ? null : Math.min(sleepRange.to, Math.max(sleepRange.from, sleepEvening));
  const stepSleep = (by: number) => {
    if (sleepBase === null) return;
    const next = Math.min(sleepRange.to, Math.max(sleepRange.from, sleepBase + by));
    void apply(() => writeSleepTime(db, next % 1440));
  };
  // 3.8 set.learned: the time the learned offset moves the reminder to, and "Use the exact time I chose".
  const showLearned =
    timing !== null && preview !== null && (preview.learnedOffset > 0 || timing.exact || timing.flexible === true);
  const learnedTime =
    preview?.learnedAnchorAt && !timing?.exact
      ? formatClockMinutesForDisplay(deviceClock.minutesOf(preview.learnedAnchorAt), uiLanguage)
      : null;
  // D-49 set.fade: shown while the fallback slot is on; turning it off sends the evening reminder at V again.
  const fadeTime =
    timing?.fade && preview?.fadeAt ? formatClockMinutesForDisplay(deviceClock.minutesOf(preview.fadeAt), uiLanguage) : null;
  // 3.13: exact times. Granted, all reminders are exact; not granted on Android 12+, a reminder can
  // come up to about 10 minutes late, or later in deep Doze, and the row offers the system page.
  const exactAsk = canAskExact(signals);
  // D-59: "Remind me on this device", shown once another phone or tablet is on the account. On web
  // there is nothing to schedule until web push (release D).
  const otherDevices = devices ? otherReminderDevices(devices.beats, devices.ownKeyId, today) : [];
  // WP-29: a phone also shows it while the browser holds the reminders, so the phone can take them back.
  const showDevice =
    !isWeb &&
    devices !== null &&
    habitSettings !== null &&
    (otherDevices.length > 0 || habitSettings.reminderDevice === BROWSER_REMINDER_DEVICE);
  const remindHere =
    devices !== null && habitSettings !== null
      ? isReminderDeviceOf({ setting: habitSettings.reminderDevice, beats: devices.beats, ownKeyId: devices.ownKeyId, today })
      : true;

  // 3.15, D-41 (WP-29): web push, signed in, in a browser with the Push API and a server key in the
  // build. With no phone or tablet open in the last 7 days it is "Get reminders in this browser";
  // with one, it is "Remind me on this device", which takes the reminders from the phone.
  const showWebPush = isWeb && userId !== null && devices !== null && habitSettings !== null && webPushAvailable();
  const phoneActive = devices !== null && phoneOrTabletActive(devices.beats, today);
  const webPushOn =
    webPush !== null &&
    webPush.userId === userId &&
    habitSettings !== null &&
    devices !== null &&
    browserMayRemind({ setting: habitSettings.reminderDevice, beats: devices.beats, today });
  const webPushPending = webPushOn && (webPush?.sent ?? null) === null;

  const whenText = (() => {
    if (!preview?.next) return null;
    const time = formatClockMinutesForDisplay(deviceClock.minutesOf(preview.next.at), uiLanguage);
    if (preview.next.localDate === today) return interpolate(s.notifWhenToday, { time });
    if (preview.next.localDate === addDays(today, 1)) return interpolate(s.notifWhenTomorrow, { time });
    const date = new Intl.DateTimeFormat(uiLanguage, { weekday: "long" }).format(preview.next.at);
    return interpolate(s.notifWhenLater, { date, time });
  })();

  return (
    <View className="gap-4">
      <Card elevation="low" className="p-5 gap-3">
        <ReminderSwitchRow
          label={s.notifMasterLabel}
          // "Nothing is sent from a server" stops being true once this browser gets web push (WP-29).
          hint={webPushOn ? undefined : s.notifMasterHint}
          value={prefs.enabled}
          onValueChange={(value) => void update({ kind: "enabled", value })}
        />
        {habitSettings?.profile === "self" && timing && !timing.exact && (
          <>
            <ReminderSwitchRow
              label={s.routineUse}
              hint={s.routineHint}
              value={!state.routineOff}
              onValueChange={(value) =>
                void apply(async () => {
                  await setRoutineEnabled(db, value);
                  emitHabitChanged();
                })
              }
            />
            {!isWeb && prefs.enabled && !state.routineOff && (
              <ReminderSwitchRow
                label={s.routineMove}
                hint={s.routineMoveHint}
                value={timing.flexible === true}
                onValueChange={(value) =>
                  void apply(async () => {
                    await updateTimingState(db, (old) => ({ ...old, flexible: value }));
                  })
                }
              />
            )}
          </>
        )}
        {nativeBlocked && prefs.enabled && (
          <View className="gap-2">
            <Text variant="body-sm">{s.notifPermissionOff}</Text>
            <Button
              variant="outline"
              className={OUTLINE_BORDER}
              onPress={() => void allowNotifications()}
              label={permission?.canAskAgain ? s.notifAllowButton : s.notifOpenSystemSettings}
            />
          </View>
        )}
        {/* "Reminders show as a banner when you open Hafiz" stops being true once web push is on. */}
        {isWeb && !webPushOn && <Text variant="body-sm">{s.notifWebNote}</Text>}
        <Text variant="caption">{s.notifLimitsNote}</Text>
        {prefs.enabled && signals !== null && (
          <View className="gap-2" testID="reminder-exact">
            {signals.exactAlarms ? (
              <Text variant="caption">{s["set.exact.note"]}</Text>
            ) : exactAsk ? (
              <>
                <Text variant="body-sm">{s["set.exact.off"]}</Text>
                <Button variant="outline" className={OUTLINE_BORDER} onPress={allowExact} label={s["set.exact.allow"]} />
              </>
            ) : null}
            <Text variant="caption">{s["set.reminderSound"]}</Text>
          </View>
        )}
        {/* 3.18: Android only. On, every reminder stays off a secure lock screen until unlock. */}
        {prefs.enabled && Platform.OS === "android" && lockText !== null && (
          <ReminderSwitchRow
            label={s["set.lockText"]}
            hint={s["set.lockTextHint"]}
            value={lockText}
            onValueChange={(on) => void apply(() => writeLocalSetting(db, LOCAL_KEYS.lockText, on ? true : null))}
          />
        )}
        {prefs.enabled && showWebPush && (
          <View className="gap-2" testID="reminder-web-push">
            <ReminderSwitchRow
              label={phoneActive ? s["set.reminderDevice"] : s["set.webPush"]}
              hint={phoneActive ? `${s["set.webPushHint"]} ${s["set.multiDevice"]}` : s["set.webPushHint"]}
              value={webPushOn}
              onValueChange={setWebPushOn}
            />
            {webPushBlocked && !webPushOn ? <Text variant="caption">{s["set.webPush.blocked"]}</Text> : null}
            {webPushPending ? <Text variant="caption">{s["set.webPush.pending"]}</Text> : null}
          </View>
        )}
        {prefs.enabled && showDevice && (
          <ReminderSwitchRow
            label={s["set.reminderDevice"]}
            hint={s["set.multiDevice"]}
            value={remindHere}
            onValueChange={(on) => void apply(() => setRemindOnThisDevice(db, on, today))}
          />
        )}
      </Card>

      {prefs.enabled && (
        <Card elevation="low" className="p-5 gap-3">
          <Text variant="title-md">{s.notifAnchorTitle}</Text>
          <AnchorEditor anchor={prefs.anchor} onChange={setAnchor} iconColor={iconColor} />
          {whenText && <Text variant="body-sm">{interpolate(s.notifNextReminder, { when: whenText })}</Text>}
          {showLearned && (
            <ReminderSwitchRow
              label={s["set.learned.off"]}
              hint={learnedTime ? interpolate(s["set.learned"], { time: learnedTime }) : undefined}
              value={timing?.exact ?? false}
              onValueChange={(exact) =>
                void apply(async () => {
                  await setExactReminderTime(db, exact);
                  emitHabitChanged();
                })
              }
            />
          )}

          {showRamadan && (
            <View className="gap-2">
              <Text variant="title-sm">{s.notifRamadanTitle}</Text>
              <ToggleGroup<RamadanChoice>
                value={prefs.ramadanAnchor ?? "usual"}
                onValueChange={(choice) => void update({ kind: "ramadanAnchor", value: choice === "usual" ? null : choice })}
                itemClassName="flex-auto px-2"
                items={[
                  { value: "usual", label: s.notifRamadanUsual },
                  { value: "after_taraweeh", label: s.notifRamadanAfterTaraweeh },
                  { value: "before_suhoor", label: s.notifRamadanBeforeSuhoor },
                ]}
              />
            </View>
          )}

          <MirroredRow className="items-center gap-3" style={{ minHeight: 44 }}>
            <View style={{ flex: 1 }}>
              <Text variant="title-sm">{s.notifPrayerTimesTitle}</Text>
              <Text variant="caption">
                {location ? s[CALCULATION_METHOD_LABEL_KEYS[location.method]] : s.notifPrayerTimesNotSet}
              </Text>
            </View>
            <Button
              variant="outline"
              size="sm"
              className={`h-11 ${OUTLINE_BORDER}`}
              onPress={() => setPrayerSheetOpen(true)}
              label={location ? s.notifPrayerTimesEdit : s.notifPrayerTimesSetup}
            />
          </MirroredRow>

          {showSleep && sleepBase !== null && (
            <View className="gap-2">
              <Text variant="title-sm">{s["set.sleep"]}</Text>
              <ReminderTimeStepper
                value={formatClockMinutesForDisplay(sleepEvening ?? sleepBase, uiLanguage)}
                decreaseLabel={s.notifClockEarlier}
                increaseLabel={s.notifClockLater}
                canDecrease={sleepBase > sleepRange.from}
                canIncrease={sleepBase < sleepRange.to}
                onDecrease={() => stepSleep(-SLEEP_STEP)}
                onIncrease={() => stepSleep(SLEEP_STEP)}
                iconColor={iconColor}
              />
              {sleepHint ? <Text variant="caption">{sleepHint}</Text> : null}
            </View>
          )}
        </Card>
      )}

      {prefs.enabled && (
        <Card elevation="low" className="p-5 gap-3">
          <ReminderSwitchRow
            label={s.notifReviewTitle}
            hint={reviewSwitchDisabled ? s.notifReviewNeedsEarlier : s.notifReviewHint}
            value={review !== null}
            disabled={reviewSwitchDisabled}
            onValueChange={(on) => {
              if (!on) setReview(null);
              else if (reviewDefault) setReview(chipAnchor(reviewDefault));
            }}
          />
          {review && (
            <>
              <SittingChips
                label={s.notifReviewTitle}
                selected={chipOf(review)}
                onSelect={(chip) => setReview(chipAnchor(chip))}
                allowed={(chip) => reviewChipAllowed(sittingDay, prefs.anchor, chip)}
                dir={isRTL ? "rtl" : "ltr"}
                language={uiLanguage}
                s={s}
              />
              {/* A saved clock time that no chip names stays visible, so it can be kept or replaced. */}
              {review.kind === "clock" && chipOf(review) === null ? (
                <Text variant="body-sm">
                  {interpolate(s.notifClockValue, { time: formatClockMinutesForDisplay(review.minutes, uiLanguage) })}
                </Text>
              ) : null}
              <Text variant="caption">{s.notifReviewSkipNote}</Text>
            </>
          )}
        </Card>
      )}

      {prefs.enabled && (
        <Card elevation="low" className="p-5 gap-1">
          <Text variant="title-md" className="mb-2">
            {s.notifTypesTitle}
          </Text>
          {TOGGLEABLE_NOTIFICATION_TYPES.map((type) => {
            if (isWeb && type === "remind_later") return null;
            if (habitSettings?.profile === "child" && type === "late_reminder") return null;
            const [labelKey, hintKey] = TYPE_LABELS[type];
            // The bedtime reminder's hint names L, 30 minutes before the sleep time (2.3).
            const hint =
              type === "late_reminder"
                ? interpolate(s[hintKey], {
                    time: formatClockMinutesForDisplay(preview?.bedtimeMinutes ?? DEFAULT_BEDTIME_MINUTES, uiLanguage),
                  })
                : s[hintKey];
            return (
              <View key={type}>
                <ReminderSwitchRow
                  label={s[labelKey]}
                  hint={hint}
                  value={prefs.types[type]}
                  onValueChange={(value) => {
                    void update({ kind: "type", type, value });
                    // D-19: turning the bedtime reminder on asks for exact times where they are not allowed.
                    if (type === "late_reminder" && value && exactAsk) allowExact();
                  }}
                />
                {type === "remind_later" && prefs.types.remind_later && prefs.backup !== null && (
                  <BackupTimePicker key={String(prefs.backup)} off={prefs.backup === "off"} s={s} language={uiLanguage} isDark={isDark}
                    initialMinutes={typeof prefs.backup === "number" ? prefs.backup : 18 * 60}
                    onSave={value => update({ kind: "backup", value })} />
                )}
                {type === "late_reminder" && prefs.types.late_reminder && exactAsk ? (
                  <View className="gap-2" testID="bedtime-exact">
                    <Text variant="caption">{`${s["set.exact.reason"]} ${s["set.exact.denied"]}`}</Text>
                    <Button
                      variant="outline"
                      size="sm"
                      className={`h-11 ${OUTLINE_BORDER}`}
                      onPress={allowExact}
                      label={s["set.exact.allow"]}
                    />
                  </View>
                ) : null}
                {type === "streak_at_risk" && prefs.types.streak_at_risk && fadeTime ? (
                  <ReminderSwitchRow
                    label={interpolate(s["set.fade"], { time: fadeTime })}
                    value
                    onValueChange={(on) => {
                      if (!on) void apply(() => turnFadeOff(db));
                    }}
                  />
                ) : null}
              </View>
            );
          })}
          {!isWeb && (
            <ReminderSwitchRow
              label={s.notifBadgeLabel}
              hint={s.notifBadgeHint}
              value={prefs.badge}
              onValueChange={(value) => void update({ kind: "badge", value })}
            />
          )}
        </Card>
      )}

      <View className="gap-2">
        <Button variant="outline" className={OUTLINE_BORDER} onPress={() => void addToCalendar()} label={s.notifCalendarButton} />
        <Text variant="caption">{s.notifCalendarExportNote}</Text>
      </View>
      {error && (
        <Text variant="body-sm" accessibilityLiveRegion="polite" className="text-red-600 dark:text-red-400">
          {error}
        </Text>
      )}

      <ResponsiveSheet open={prayerSheetOpen} onClose={() => setPrayerSheetOpen(false)} maxWidth={560} maxHeight="92%">
        <OverlayHeader title={s.notifPrayerTimesTitle} onClose={() => setPrayerSheetOpen(false)} isRTL={isRTL} />
        <OverlayBody contentContainerClassName="px-5 pb-8">
          <LazyPrayerTimesSetup
            onChange={(next) => {
              setState((prev) => (prev ? { ...prev, location: next } : prev));
              refresh().catch(() => {});
            }}
            onDone={() => setPrayerSheetOpen(false)}
          />
        </OverlayBody>
      </ResponsiveSheet>
    </View>
  );
}
