import { Minus, Plus } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { z } from "zod";
import { PrayerTimesSetup, CALCULATION_METHOD_LABEL_KEYS } from "@/components/notifications/PrayerTimesSetup";
import { SittingChips } from "@/components/notifications/SittingChips";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { SwitchRow, SwitchTrack } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { useDatabase } from "@/lib/database/provider";
import { SLEEP_RANGE } from "@/lib/engagement/clock";
import { readTimingState, setExactReminderTime, turnFadeOff, writeSleepTime } from "@/lib/engagement/timing-load";
import type { TimingState } from "@/lib/engagement/timing";
import { accountHonorsEngagementSettings, readHabitSettings, type HabitSettings } from "@/lib/habit/settings";
import {
  isReminderDeviceOf,
  otherReminderDevices,
  readDeviceKeyId,
  readHeartbeats,
  setRemindOnThisDevice,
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
import { isRamadan } from "@/lib/notifications/ramadan";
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

type StepperProps = {
  value: string;
  decreaseLabel: string;
  increaseLabel: string;
  onDecrease: () => void;
  onIncrease: () => void;
  canDecrease: boolean;
  canIncrease: boolean;
  iconColor: string;
};

/** Minus stays on the left and plus on the right in both languages, like a number line. */
function Stepper({ value, decreaseLabel, increaseLabel, onDecrease, onIncrease, canDecrease, canIncrease, iconColor }: StepperProps) {
  return (
    <View style={{ direction: "ltr", flexDirection: "row", alignItems: "center", gap: 12 }}>
      <Button
        variant="outline"
        size="icon"
        className={`h-11 w-11 ${OUTLINE_BORDER}`}
        onPress={onDecrease}
        disabled={!canDecrease}
        accessibilityLabel={decreaseLabel}
      >
        <Minus size={18} color={iconColor} />
      </Button>
      <Text variant="title-md" style={{ flex: 1 }} align="center" accessibilityLiveRegion="polite">
        {value}
      </Text>
      <Button
        variant="outline"
        size="icon"
        className={`h-11 w-11 ${OUTLINE_BORDER}`}
        onPress={onIncrease}
        disabled={!canIncrease}
        accessibilityLabel={increaseLabel}
      >
        <Plus size={18} color={iconColor} />
      </Button>
    </View>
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
          <Stepper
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
        <Stepper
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
export function ReminderSettingsSection() {
  const db = useDatabase();
  const s = useStrings();
  const { isRTL, isDark, uiLanguage } = useSettings();
  const [prefs, setPrefs] = useState<ReminderPrefs | null>(null);
  const [permission, setPermission] = useState<PermissionState | null>(null);
  const [location, setLocation] = useState<PrayerLocation | null>(null);
  const [preview, setPreview] = useState<ReminderPreview | null>(null);
  const [habitSettings, setHabitSettings] = useState<HabitSettings | null>(null);
  const [timing, setTiming] = useState<TimingState | null>(null);
  const [signals, setSignals] = useState<ReliabilitySignals | null>(null);
  const [devices, setDevices] = useState<{ ownKeyId: string; beats: Heartbeat[] } | null>(null);
  const [lockText, setLockText] = useState<boolean | null>(null);
  const [prayerSheetOpen, setPrayerSheetOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isWeb = Platform.OS === "web";
  const iconColor = isDark ? "#E5E5E5" : "#3F3F46";

  const refresh = useCallback(async () => {
    const [nextPrefs, nextPermission, nextLocation, nextPreview, nextHabit, nextTiming, nextSignals, nextDevices, nextLockText] = await Promise.all([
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
    ]);
    setPrefs(nextPrefs);
    setPermission(nextPermission);
    setLocation(nextLocation);
    setPreview(nextPreview);
    setHabitSettings(nextHabit);
    setTiming(nextTiming);
    setSignals(nextSignals);
    setDevices(nextDevices);
    setLockText(nextLockText);
  }, [db, uiLanguage]);

  useEffect(() => {
    refresh().catch(() => setError(s.notifSaveFailed));
    // Permission can change in system settings while Hafiz is in the background.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh().catch(() => {});
    });
    return () => subscription.remove();
  }, [refresh, s.notifSaveFailed]);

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
    if (permission && permission.status !== "granted" && !permission.canAskAgain) {
      await openNotificationSystemSettings();
      return;
    }
    setPermission(await requestNotificationPermission(db));
    await refresh().catch(() => {});
  };

  const addToCalendar = async () => {
    setError(null);
    try {
      await exportWirdCalendar(db, { language: uiLanguage });
    } catch {
      setError(s.notifCalendarFailed);
    }
  };

  if (!prefs) return null;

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
  const showRamadan = prefs.ramadanAnchor !== null || isRamadan(today);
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
  const showLearned = timing !== null && preview !== null && (preview.learnedOffset > 0 || timing.exact);
  const learnedTime =
    preview?.learnedAnchorAt && !timing?.exact
      ? formatClockMinutesForDisplay(deviceClock.minutesOf(preview.learnedAnchorAt), uiLanguage)
      : null;
  // D-49 set.fade: shown while the fallback slot is on; turning it off sends the evening reminder at V again.
  const fadeTime =
    timing?.fade && preview?.fadeAt ? formatClockMinutesForDisplay(deviceClock.minutesOf(preview.fadeAt), uiLanguage) : null;
  // 3.13: exact times. Granted, all reminders are exact; not granted on Android 12+, a reminder can
  // come about an hour late, and the row offers the system page.
  const exactAsk = canAskExact(signals);
  // D-59: "Remind me on this device", shown once another phone or tablet is on the account. On web
  // there is nothing to schedule until web push (release D).
  const otherDevices = devices ? otherReminderDevices(devices.beats, devices.ownKeyId, today) : [];
  const showDevice = !isWeb && devices !== null && habitSettings !== null && otherDevices.length > 0;
  const remindHere =
    devices !== null && habitSettings !== null
      ? isReminderDeviceOf({ setting: habitSettings.reminderDevice, beats: devices.beats, ownKeyId: devices.ownKeyId, today })
      : true;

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
          hint={s.notifMasterHint}
          value={prefs.enabled}
          onValueChange={(value) => void update({ kind: "enabled", value })}
        />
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
        {isWeb && <Text variant="body-sm">{s.notifWebNote}</Text>}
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
        {/* 3.18: Android only; a sensitive family is already private on a secure lock screen. */}
        {prefs.enabled && Platform.OS === "android" && lockText !== null && (
          <ReminderSwitchRow
            label={s["set.lockText"]}
            value={lockText}
            onValueChange={(on) => void apply(() => writeLocalSetting(db, LOCAL_KEYS.lockText, on ? true : null))}
          />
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
              onValueChange={(exact) => void apply(() => setExactReminderTime(db, exact))}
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
              <Stepper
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
          <PrayerTimesSetup
            onChange={(next) => {
              setLocation(next);
              refresh().catch(() => {});
            }}
            onDone={() => setPrayerSheetOpen(false)}
          />
        </OverlayBody>
      </ResponsiveSheet>
    </View>
  );
}
