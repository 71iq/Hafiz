import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Switch } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { HabitBreakSheet } from "@/components/habit/HabitBreakSheet";
import { RhythmSheet } from "@/components/habit/RhythmSheet";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { AddressFormChoice } from "@/components/habit/AddressFormChoice";
import { readAddressForm, writeAddressForm, type AddressForm } from "@/lib/engagement/address";
import { ChoiceChip } from "@/components/notifications/SittingChips";
import { useSettings } from "@/lib/settings/context";
import { useAuthStore } from "@/lib/auth/store";
import { clearEngagementData, logEngagement } from "@/lib/engagement/log";
import { removeAccountExcuseReasons } from "@/lib/habit/excuse-account";
import { mutedIconColor } from "@/lib/ui/theme-icons";
import type { AppDatabase } from "@/lib/database/types";
import { deleteUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { readUserSetting } from "@/lib/database/setting-reads";
import { dismissUpgrade } from "@/lib/engagement/upgrade";
import { STREAK_GOAL_OPTIONS } from "@/lib/habit/milestones";
import { WIRD_MINIMUM_MINUTE_OPTIONS, WIRD_MINIMUM_PAGE_OPTIONS } from "@/lib/habit/minimum";
import { setRestWeekdays, setStreakGoal } from "@/lib/habit/queries";
import { MAX_REST_WEEKDAYS, type Weekday } from "@/lib/habit/rest-days";
import {
  accountHonorsEngagementSettings,
  effectiveMonthCalendar,
  effectiveWeekStart,
  ENGAGEMENT_LISTENER_KEY,
  HABIT_SETTING_KEYS,
  LISTENER_MAX_LENGTH,
  MAX_HIJRI_OFFSET,
  MONTH_GOAL_OPTIONS,
  ownChoicesOf,
  studyNarrowedToday,
  PROFILE_KEY,
  readHabitSettings,
  type HabitSettings,
} from "@/lib/habit/settings";
import { addDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { hijriDateOf, RAMADAN_MONTH } from "@/lib/notifications/ramadan";
import { RAMADAN_PAGE_CHOICES, type RamadanPlan } from "@/lib/engagement/long-term";
import { readRamadanPlan, saveRamadanPlan } from "@/lib/engagement/long-term-load";
import { emitHabitChanged, subscribeHabitChanged } from "@/lib/habit/use-habit-overview";
import { subscribeSyncCompleted, syncChangedLocalData } from "@/lib/sync/events";
import { formatMinutesShort, formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { manropeStyle } from "@/lib/ui/direction";

type Props = {
  db: AppDatabase;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
  /** Opens the hifz plan and memorized portion setup. */
  onOpenPlan: () => void;
};

const WEEKDAY_NAME_KEYS = [
  "habitWeekdaySunday",
  "habitWeekdayMonday",
  "habitWeekdayTuesday",
  "habitWeekdayWednesday",
  "habitWeekdayThursday",
  "habitWeekdayFriday",
  "habitWeekdaySaturday",
] as const satisfies readonly (keyof UIStrings)[];

/** D-32: the Hijri adjustment's choices, 2 days earlier to 2 days later. */
const HIJRI_OFFSETS = Array.from({ length: 2 * MAX_HIJRI_OFFSET + 1 }, (_, index) => index - MAX_HIJRI_OFFSET);

/** "+1", "0" or "−2", with Arabic-Indic digits in Arabic; the sign stays before the digit. */
function signedNumber(value: number, language: "en" | "ar"): string {
  const digits = formatNumber(Math.abs(value), language);
  return value > 0 ? `+${digits}` : value < 0 ? `\u2212${digits}` : digits;
}

/** A short page count for a segmented chip: "½", "1" or "١", under a "Pages" caption. */
function shortPages(pages: number, language: "en" | "ar"): string {
  return pages === 0.5 ? "½" : formatNumber(pages, language);
}

function ToggleRow({
  label,
  hint,
  hintVariant = "caption",
  note,
  noteTestID,
  value,
  onValueChange,
  dir,
}: {
  label: string;
  hint?: string;
  hintVariant?: "caption" | "body-sm";
  note?: string | null;
  noteTestID?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  dir: "ltr" | "rtl";
}) {
  return (
    <MirroredRow dir={dir} className="items-center justify-between gap-3">
      <View className="flex-1">
        <Text dir={dir} style={manropeStyle(14, "semibold")} className="text-charcoal dark:text-neutral-200">
          {label}
        </Text>
        {hint ? <Text dir={dir} variant={hintVariant}>{hint}</Text> : null}
        {note ? <Text dir={dir} variant="caption" testID={noteTestID}>{note}</Text> : null}
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onValueChange} />
    </MirroredRow>
  );
}

function Row({ label, hint, dir, children }: { label: string; hint?: string; dir: "ltr" | "rtl"; children: React.ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Text dir={dir} style={manropeStyle(14, "semibold")} className="text-charcoal dark:text-neutral-200">
        {label}
      </Text>
      {hint ? <Text dir={dir} variant="caption" style={{ lineHeight: 18 }}>{hint}</Text> : null}
      {children}
    </View>
  );
}

/**
 * Wird settings (spec 7.6): the minimum wird, calmer evenings (D-53), the week start for steady weeks
 * (STR-28), rest days (WIRD-12), the streak goal (STR-19) and the excused days and pause sheet. These
 * are synced settings, so a change follows the account. Your rhythm (WIRD-13) and Clear my engagement
 * data are this device's own; Remove excuse reasons from my account (WIRD-15) shows while signed in. Web shows rest days only once an Android app that honors them has
 * run on the account (P-13), because older APKs would still remind on those days.
 */
export function WirdSettingsSection({ db, language, isDark, s, onOpenPlan }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const mutedIcon = mutedIconColor(useSettings().effectiveTheme);
  const [settings, setSettings] = useState<HabitSettings | null>(null);
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [breakOpen, setBreakOpen] = useState(false);
  const [rhythmOpen, setRhythmOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // 6.9: "Someone I recite to", kept on this device only. The draft saves when the field is left.
  const [address, setAddress] = useState<AddressForm | null>(null);
  const [listener, setListener] = useState("");
  const [listenerDraft, setListenerDraft] = useState("");
  /** 6.8: the private Ramadan plan, changeable any day while it applies. */
  const [ramadanPlan, setRamadanPlan] = useState<RamadanPlan | null>(null);
  const latestLoadRef = useRef(0);
  const mountedRef = useRef(true);
  const clearingRef = useRef(false);
  const removingRef = useRef(false);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      latestLoadRef.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    const request = ++latestLoadRef.current;
    const isCurrent = () => mountedRef.current && request === latestLoadRef.current;
    try {
      const [nextSettings, nextRamadan, saved, savedListener] = await Promise.all([
        readHabitSettings(db),
        readRamadanPlan(db).catch(() => null),
        readAddressForm(db),
        readUserSetting(db, ENGAGEMENT_LISTENER_KEY),
      ]);
      if (!isCurrent()) return;
      const listenerValue = savedListener ?? "";
      setSettings(nextSettings);
      setRamadanPlan(nextRamadan);
      setAddress(saved.chosen ? saved.form : null);
      setListener(listenerValue);
      setListenerDraft(listenerValue);
    } catch (error) {
      console.warn("[Habit] Settings failed to load:", error);
    }
  }, [db]);

  const saveListener = () => {
    const name = listenerDraft.trim();
    if (name === listener) return;
    void save(() =>
      name ? writeUserSetting(db, ENGAGEMENT_LISTENER_KEY, name) : deleteUserSetting(db, ENGAGEMENT_LISTENER_KEY),
    );
  };

  useEffect(() => {
    void load();
    const unsubHabit = subscribeHabitChanged(() => void load());
    const unsubSync = subscribeSyncCompleted((summary) => {
      if (syncChangedLocalData(summary)) void load();
    });
    return () => {
      unsubHabit();
      unsubSync();
    };
  }, [load]);

  const save = useCallback(
    async (work: () => Promise<void>) => {
      setFailed(false);
      try {
        await work();
        emitHabitChanged();
      } catch (error) {
        console.warn("[Habit] Setting failed to save:", error);
        if (mountedRef.current) setFailed(true);
        await load();
      }
    },
    [load],
  );

  const clearData = async () => {
    if (clearingRef.current) return;
    clearingRef.current = true;
    setClearing(true);
    try {
      await clearEngagementData(db);
      emitHabitChanged();
      if (mountedRef.current) setNotice(s["set.clearDone"]);
    } catch (error) {
      console.warn("[Habit] Engagement data failed to clear:", error);
      if (mountedRef.current) setFailed(true);
    } finally {
      clearingRef.current = false;
      if (mountedRef.current) {
        setClearing(false);
        setClearOpen(false);
      }
    }
  };

  const removeReasons = async () => {
    if (!userId || removingRef.current) return;
    const targetUserId = userId;
    removingRef.current = true;
    setRemoving(true);
    setNotice(null);
    try {
      await removeAccountExcuseReasons(targetUserId);
      if (mountedRef.current && userIdRef.current === targetUserId) setNotice(s["set.removeReasonsDone"]);
    } catch (error) {
      console.warn("[Habit] Excuse reasons failed to leave the account:", error);
      if (mountedRef.current && userIdRef.current === targetUserId) setNotice(s["set.removeReasonsFailed"]);
    } finally {
      removingRef.current = false;
      if (mountedRef.current) {
        setRemoving(false);
        setRemoveOpen(false);
      }
    }
  };

  if (!settings) return null;
  const weekStart = effectiveWeekStart(settings, language);
  // 6.8: where the device has no Hijri calendar, the ring uses calendar months and says so.
  const hijriAvailable = hijriDateOf(localDateOf(new Date())) !== null;
  const ramadanRow = ramadanPlanRow(ramadanPlan, settings.hijriOffset, localDateOf(new Date()));
  const showRestDays = Platform.OS !== "web" || accountHonorsEngagementSettings(settings);
  // The weekdays chosen, which apply from the record's date (tomorrow after a change).
  const restDays: readonly Weekday[] = settings.restWeekdays?.weekdays ?? [];
  const toggleRestDay = (weekday: Weekday) => {
    const next = restDays.includes(weekday) ? restDays.filter((day) => day !== weekday) : [...restDays, weekday];
    return save(() => setRestWeekdays(db, { weekdays: next }));
  };
  const saveOrDelete = (key: string, writeValue: string | null) =>
    save(() => (writeValue !== null ? writeUserSetting(db, key, writeValue) : deleteUserSetting(db, key)));
  const Chevron = dir === "rtl" ? ChevronLeft : ChevronRight;
  const navRows = [
    [s.hifzPlanTitle, onOpenPlan],
    [s.habitSettingsBreak, () => setBreakOpen(true)],
    [s["set.rhythm"], () => setRhythmOpen(true)],
  ] as const;
  const dialogs = [
    {
      key: "clear",
      visible: clearOpen,
      title: s["set.clear"],
      message: s["set.clearHint"],
      confirmLabel: s["set.clearConfirm"],
      loading: clearing,
      onCancel: () => !clearing && setClearOpen(false),
      onConfirm: () => void clearData(),
    },
    {
      key: "remove",
      visible: removeOpen,
      title: s["set.removeReasons"],
      message: s["set.removeReasonsHint"],
      confirmLabel: s["set.removeReasonsConfirm"],
      loading: removing,
      onCancel: () => !removing && setRemoveOpen(false),
      onConfirm: () => void removeReasons(),
    },
  ];

  return (
    <Card elevation="low" className="p-5 mb-8">
      <View style={{ gap: 20 }}>
        <Row label={s.habitSettingsMinimum} hint={s.habitSettingsMinimumHint} dir={dir}>
          <Text dir={dir} variant="caption" className="text-warm-600 dark:text-neutral-400" style={{ fontSize: 13 }}>
            {s.habitSettingsPages}
          </Text>
          <ToggleGroup<string>
            dir={dir}
            value={String(settings.storedMinimum.pages)}
            onValueChange={(value) =>
              save(() =>
                writeUserSetting(db, HABIT_SETTING_KEYS.minimum, JSON.stringify({ ...settings.storedMinimum, pages: Number(value) })),
              )
            }
            items={WIRD_MINIMUM_PAGE_OPTIONS.map((pages) => ({ value: String(pages), label: shortPages(pages, language) }))}
            itemClassName="flex-auto px-2"
            accessibilityLabel={s.habitSettingsPages}
          />
          <Text dir={dir} variant="caption" className="text-warm-600 dark:text-neutral-400" style={{ fontSize: 13 }}>
            {s.habitSettingsOr}
          </Text>
          <ToggleGroup<string>
            dir={dir}
            value={String(settings.storedMinimum.minutes)}
            onValueChange={(value) =>
              save(() =>
                writeUserSetting(db, HABIT_SETTING_KEYS.minimum, JSON.stringify({ ...settings.storedMinimum, minutes: Number(value) })),
              )
            }
            items={WIRD_MINIMUM_MINUTE_OPTIONS.map((minutes) => ({
              value: String(minutes),
              label: formatMinutesShort(minutes, language),
            }))}
            itemClassName="flex-auto px-2"
            accessibilityLabel={s.habitSettingsMinutes}
          />
        </Row>

        {/* D-27: the profile stays on this device, so web needs no compatible Android client for it. */}
        <ToggleRow
          dir={dir}
          label={s["set.profile"]}
          hint={s["set.profileNote"]}
          hintVariant="body-sm"
          value={settings.profile === "child"}
          onValueChange={(value) => save(() => writeUserSetting(db, PROFILE_KEY, value ? "child" : "self"))}
        />
        {language === "ar" && <AddressFormChoice value={address} s={s} onChange={value => {
          setAddress(value);
          void save(() => writeAddressForm(db, value));
        }} />}

        <ToggleRow
          dir={dir}
          label={s.habitSettingsWeakSpots}
          hint={s.habitSettingsWeakSpotsHint}
          value={settings.showWeakSpots}
          onValueChange={(value) => saveOrDelete(HABIT_SETTING_KEYS.hideWeakSpots, value ? null : "true")}
        />

        {/* Web shows it once an Android app that honors it has run on the account (P-13), as with rest days. */}
        {showRestDays ? (
          <ToggleRow
            dir={dir}
            label={s["set.calmEvenings"]}
            hint={s["set.calmEveningsHint"]}
            // WP-23: today's study arm keeps evenings calm though the switch is off (GR1-01).
            note={studyNarrowedToday(settings).calmEvenings ? s["set.studyToday"] : null}
            noteTestID="study-today-calm"
            value={ownChoicesOf(settings).calmEvenings}
            onValueChange={(value) => saveOrDelete(HABIT_SETTING_KEYS.calmEvenings, value ? "true" : null)}
          />
        ) : null}

        {/* 6.10, D-17: plain forms and no stakes anywhere while it is off. Web shows it once an Android app
            that honors it has run on the account (P-13), since older APKs keep naming the streak. */}
        {showRestDays ? (
          <ToggleRow
            dir={dir}
            label={s["set.showStreak"]}
            hint={s["set.showStreakHint"]}
            value={settings.showStreak}
            onValueChange={(value) =>
              save(async () => {
                if (value) await deleteUserSetting(db, HABIT_SETTING_KEYS.showStreak);
                else {
                  await writeUserSetting(db, HABIT_SETTING_KEYS.showStreak, "false");
                  // M-09: an opt-out signal, kept on this device.
                  await logEngagement(db, { kind: "opt_out", key: "show_streak" });
                }
              })
            }
          />
        ) : null}

        {/* LS-E (2.6): on every device; the welcome back sets it, and this is where it is turned off. */}
        {showRestDays ? (
          <ToggleRow
            dir={dir}
            label={s["set.elsewhere"]}
            value={settings.elsewhere !== null}
            onValueChange={(value) => saveOrDelete(HABIT_SETTING_KEYS.elsewhere, value ? localDateOf(new Date()) : null)}
          />
        ) : null}

        {/* 6.9: the listener entry on the Home card names this person. A child profile has no free text (2.1). */}
        {settings.profile !== "child" ? (
          <Row label={s["set.listener"]} hint={s["set.listenerHint"]} dir={dir}>
            <Input
              dir={dir}
              accessibilityLabel={s["set.listener"]}
              value={listenerDraft}
              maxLength={LISTENER_MAX_LENGTH}
              onChangeText={setListenerDraft}
              onBlur={saveListener}
              onSubmitEditing={saveListener}
              returnKeyType="done"
              autoCapitalize="words"
              className="bg-surface-low"
            />
          </Row>
        ) : null}

        <Row label={s.habitSettingsWeekStart} dir={dir}>
          <ToggleGroup<string>
            dir={dir}
            value={String(weekStart)}
            onValueChange={(value) => save(() => writeUserSetting(db, HABIT_SETTING_KEYS.weekStart, value))}
            items={[
              { value: "6", label: s.habitWeekdaySaturday },
              { value: "0", label: s.habitWeekdaySunday },
              { value: "1", label: s.habitWeekdayMonday },
            ]}
          />
        </Row>

        {showRestDays ? (
          <Row label={s.habitSettingsRestDays} hint={s.habitSettingsRestDaysHint} dir={dir}>
            <MirroredRow dir={dir} className="flex-wrap gap-2" accessibilityLabel={s.habitSettingsRestDays}>
              {Array.from({ length: 7 }, (_, index) => ((weekStart + index) % 7) as Weekday).map((weekday) => {
                const selected = restDays.includes(weekday);
                return (
                  <ChoiceChip
                    key={weekday}
                    role="checkbox"
                    label={s[WEEKDAY_NAME_KEYS[weekday]]}
                    selected={selected}
                    disabled={!selected && restDays.length >= MAX_REST_WEEKDAYS}
                    onPress={() => toggleRestDay(weekday)}
                  />
                );
              })}
            </MirroredRow>
          </Row>
        ) : null}

        {/* D-36, WIRD-17: the month ring. It is drawn on this device only, so every client can show it. */}
        <Row
          label={s["set.month"]}
          hint={hijriAvailable ? s["set.monthHint"] : `${s["set.monthHint"]} ${s["set.monthGregorian"]}`}
          dir={dir}
        >
          <ToggleGroup<string>
            dir={dir}
            value={settings.monthGoal === null ? "off" : String(settings.monthGoal)}
            onValueChange={(value) => save(() => writeUserSetting(db, HABIT_SETTING_KEYS.monthGoal, value))}
            items={[
              ...MONTH_GOAL_OPTIONS.map((percent) => ({
                value: String(percent),
                label: language === "ar" ? `${formatNumber(percent, "ar")}٪` : `${percent}%`,
              })),
              { value: "off", label: s["set.monthOff"] },
            ]}
            itemClassName="flex-auto px-2"
          />
        </Row>
        {settings.monthGoal !== null && hijriAvailable ? (
          <Row label={s["set.monthCalendar"]} dir={dir}>
            <ToggleGroup<string>
              dir={dir}
              value={effectiveMonthCalendar(settings, language, true)}
              onValueChange={(value) =>
                save(async () => {
                  await writeUserSetting(db, HABIT_SETTING_KEYS.monthCalendar, value);
                  // A choice made here answers the upgrade's calendar question too (GR2-01).
                  await dismissUpgrade(db, "monthCalendar");
                })
              }
              items={[
                { value: "hijri", label: s["set.monthCalendar.hijri"] },
                { value: "gregorian", label: s["set.monthCalendar.gregorian"] },
              ]}
            />
          </Row>
        ) : null}

        {/* 6.8, WIRD-21: the Ramadan plan, during Ramadan and the 30 days a Shawwal "keep" adds. */}
        {ramadanRow ? (
          <Row label={s["set.ramadanPlan"]} hint={s["set.ramadanPlanHint"]} dir={dir}>
            <ToggleGroup<string>
              dir={dir}
              value={String(ramadanRow.pages)}
              onValueChange={(value) =>
                save(() => saveRamadanPlan(db, { ...ramadanRow.plan, pages: Number(value) }))
              }
              items={[
                ...RAMADAN_PAGE_CHOICES.map((pages) => ({ value: String(pages), label: formatNumber(pages, language) })),
                { value: "0", label: s["set.monthOff"] },
              ]}
              itemClassName="flex-auto px-2"
            />
          </Row>
        ) : null}

        {/* D-32, WIRD-20: the Hijri date adjustment, where the device has a Hijri calendar. */}
        {hijriAvailable ? (
          <Row label={s["set.hijriOffset"]} hint={s["set.hijriOffsetHint"]} dir={dir}>
            <ToggleGroup<string>
              dir={dir}
              value={String(settings.hijriOffset)}
              onValueChange={(value) => save(() => writeUserSetting(db, HABIT_SETTING_KEYS.hijriOffset, value))}
              items={HIJRI_OFFSETS.map((offset) => ({ value: String(offset), label: signedNumber(offset, language) }))}
              itemClassName="flex-auto px-2"
            />
          </Row>
        ) : null}

        {/* 6.10: the streak goal counts streak days, so it leaves with the streak; a goal set stays stored. */}
        {settings.showStreak ? (
          <Row label={s.habitSettingsGoal} dir={dir}>
            <ToggleGroup<string>
              dir={dir}
              value={settings.goal ? String(settings.goal.target) : "none"}
              onValueChange={(value) => save(() => setStreakGoal(db, { target: value === "none" ? null : Number(value) }))}
              items={[
                { value: "none", label: s.habitSettingsGoalNone },
                ...STREAK_GOAL_OPTIONS.map((target) => ({ value: String(target), label: formatNumber(target, language) })),
              ]}
              itemClassName="flex-auto px-2"
            />
          </Row>
        ) : null}

        {navRows.map(([label, onPress]) => (
          <Pressable
            key={label}
            accessibilityRole="button"
            onPress={onPress}
            className="min-h-[44px] justify-center rounded-2xl bg-surface-high dark:bg-surface-dark-high px-4"
          >
            <MirroredRow dir={dir} className="items-center justify-between">
              <Text dir={dir} style={manropeStyle(14, "semibold")} className="text-charcoal dark:text-neutral-200">
                {label}
              </Text>
              <Chevron size={16} color={mutedIcon} />
            </MirroredRow>
          </Pressable>
        ))}

        <Row label={s["set.clear"]} hint={s["set.clearHint"]} dir={dir}>
          <Button
            variant="outline"
            size="sm"
            dir={dir}
            className="self-start border border-warm-300 dark:border-neutral-700"
            onPress={() => setClearOpen(true)}
            label={s["set.clearConfirm"]}
            accessibilityLabel={s["set.clear"]}
          />
        </Row>

        {userId ? (
          <Row label={s["set.removeReasons"]} hint={s["set.removeReasonsHint"]} dir={dir}>
            <Button
              variant="outline"
              size="sm"
              dir={dir}
              className="self-start border border-warm-300 dark:border-neutral-700"
              disabled={removing}
              // The server rewrite cannot be undone, so it asks first, as Clear does.
              onPress={() => setRemoveOpen(true)}
              label={s["set.removeReasons"]}
            />
          </Row>
        ) : null}

        {notice ? (
          <Text dir={dir} variant="caption" accessibilityLiveRegion="polite">
            {notice}
          </Text>
        ) : null}

        {failed ? (
          <Text dir={dir} variant="caption" accessibilityLiveRegion="polite" className="text-red-600 dark:text-red-400">
            {s.habitBreakFailed}
          </Text>
        ) : null}
      </View>
      <RhythmSheet open={rhythmOpen} onClose={() => setRhythmOpen(false)} db={db} language={language} s={s} />
      {dialogs.map(({ key, loading, ...dialog }) => (
        <ConfirmDialog
          key={key}
          {...dialog}
          cancelLabel={s.flashcardsCancel}
          destructive
          confirmLoading={loading}
          isDark={isDark}
          isRTL={dir === "rtl"}
        />
      ))}
      <HabitBreakSheet
        open={breakOpen}
        onClose={() => setBreakOpen(false)}
        db={db}
        pause={settings.pause}
        language={language}
        isDark={isDark}
        s={s}
      />
    </Card>
  );
}

/**
 * 6.8 "change it any day": the row shows in Ramadan (a plan for this year, set or declined) and while
 * a Shawwal "keep" lasts. Outside those days there is nothing to change.
 */
function ramadanPlanRow(
  plan: RamadanPlan | null,
  hijriOffset: number,
  today: LocalDate,
): { plan: RamadanPlan; pages: number } | null {
  const hijri = hijriDateOf(addDays(today, hijriOffset));
  if (!hijri) return null;
  if (hijri.month === RAMADAN_MONTH) {
    const current = plan && plan.year === hijri.year ? plan : { year: hijri.year, pages: 0 };
    return { plan: current, pages: current.pages };
  }
  if (plan?.after?.choice === "keep" && today <= plan.after.until) return { plan, pages: plan.pages };
  return null;
}
