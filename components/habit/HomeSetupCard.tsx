import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { AddressFormChoice } from "@/components/habit/AddressFormChoice";
import { StreakRulesSheet } from "@/components/habit/StreakRulesSheet";
import { BackupTimePicker } from "@/components/notifications/BackupTimePicker";
import { subscribeRemindersRescheduled } from "@/lib/notifications/events";
import { writeReminderPref } from "@/lib/notifications/settings";
import { rescheduleReminders } from "@/lib/notifications/schedule";
import { ReminderPromptCard } from "@/components/notifications/ReminderPromptCard";
import { ChoiceChip, ReminderTimeStepper } from "@/components/notifications/SittingChips";
import type { AppDatabase } from "@/lib/database/types";
import { putUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { writeAddressForm, type AddressForm } from "@/lib/engagement/address";
import { SLEEP_RANGE, sleepMinutesFor } from "@/lib/engagement/clock";
import type { StepAmount } from "@/lib/engagement/step";
import { writeSleepTime } from "@/lib/engagement/timing-load";
import { dismissUpgrade, loadHomeSetupOffer, type HomeSetupOffer } from "@/lib/engagement/upgrade";
import { setRestWeekdays, type HabitOverview } from "@/lib/habit/queries";
import { MAX_REST_WEEKDAYS, type Weekday } from "@/lib/habit/rest-days";
import { rulesOfRun } from "@/lib/habit/rules-date";
import {
  accountHonorsEngagementSettings,
  HABIT_SETTING_KEYS,
  MONTH_GOAL_OPTIONS,
  PROFILE_KEY,
  ZAYT_TALKS_KEY,
} from "@/lib/habit/settings";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { eveningMinutes } from "@/lib/notifications/day-times";
import { prayerLabel, WEEKDAY_KEYS } from "@/lib/notifications/templates";

type Props = {
  db: AppDatabase;
  overview: HabitOverview;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
  minimum: StepAmount;
  cutoff: string;
  /** Whether a setup offer is on screen, so Home's first-week invite waits (D-55, GR1-03). */
  onOfferShown?: (shown: boolean) => void;
};

export function HomeSetupCard(props: Props) {
  const { db, overview, language } = props;
  const [offer, setOffer] = useState<HomeSetupOffer | null>(null);
  const [closedStep, setClosedStep] = useState<HomeSetupOffer["step"] | null>(null);
  useFocusEffect(
    useCallback(() => {
      let generation = 0;
      const load = () => {
        const request = ++generation;
        void loadHomeSetupOffer(db, overview, language, Platform.OS === "web")
          .then((result) => {
            if (request === generation) setOffer(result);
          })
          .catch((error: unknown) => {
            if (request === generation) setOffer(null);
            console.warn("[Engagement] Could not load a Home setup offer:", error);
          });
      };
      load();
      const unsubscribe = subscribeRemindersRescheduled(load);
      return () => {
        generation++;
        unsubscribe();
      };
    }, [db, language, overview]),
  );
  const shown = offer !== null && offer.step !== closedStep;
  const onOfferShown = props.onOfferShown;
  useEffect(() => {
    onOfferShown?.(shown);
  }, [onOfferShown, shown]);
  return offer && offer.step !== closedStep ? (
    <SetupChoice key={offer.step} {...props} offer={offer} close={() => setClosedStep(offer.step)} />
  ) : null;
}

function SetupChoice({
  db,
  overview,
  language,
  isDark,
  s,
  minimum,
  cutoff,
  offer,
  close,
}: Props & {
  offer: HomeSetupOffer;
  close: () => void;
}) {
  const { settings } = overview;
  const dir = language === "ar" ? "rtl" : "ltr";
  const [sleep, setSleep] = useState(() => eveningMinutes(sleepMinutesFor(settings.profile, settings.sleepTime)));
  const [rest, setRest] = useState<Weekday[]>([]);
  const [address, setAddress] = useState<AddressForm | null>(null);
  const [rules, setRules] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const step = offer.step;
  const apply = async (write?: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      await write?.();
      if (step !== "gracePermission" && step !== "backup") await dismissUpgrade(db, step);
      close();
      if (write) emitHabitChanged();
    } catch (cause) {
      console.warn("[Engagement] Could not finish the Home setup offer:", cause);
      setError(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  if (offer.step === "backup") {
    return (
      <Card elevation="low" className="mt-4 p-5" testID="later-backup">
        <BackupTimePicker
          language={language}
          isDark={isDark}
          s={s}
          initialMinutes={18 * 60}
          onSave={async (value) => {
            await writeReminderPref(db, { kind: "backup", value });
            await rescheduleReminders(db);
            close();
          }}
        />
      </Card>
    );
  }
  if (offer.step === "permission" || offer.step === "gracePermission") {
    const { anchor, prompt } = offer;
    const key = offer.step === "permission" ? "up.permission" : "home.permission.grace";
    const body =
      anchor.kind === "clock"
        ? interpolate(s[`${key}.clock`], { time: formatClockMinutesForDisplay(anchor.minutes, language) })
        : interpolate(s[key], { prayer: prayerLabel(anchor.prayer, language) });
    return (
      <View className="mt-4">
        <ReminderPromptCard
          db={db}
          prompt={prompt}
          anchor={anchor}
          body={body}
          language={language}
          isDark={isDark}
          s={s}
          onAnswered={async () => {
            if (offer.step === "permission") await dismissUpgrade(db, "permission");
            close();
          }}
        />
      </View>
    );
  }
  const button = (label: string, onPress: () => void) => (
    <Button
      key={label}
      variant="outline"
      dir={dir}
      disabled={busy}
      label={label}
      onPress={onPress}
      className="h-auto min-h-[44px] border border-warm-300 py-2 dark:border-neutral-700"
    />
  );
  const set = (key: string, value: string) => void apply(() => writeUserSetting(db, key, value));
  const oldRun = overview.streak.startDay !== null && rulesOfRun(overview.streak.startDay, settings.rules) === "old";
  const title = offer.step === "rules" && !oldRun ? s["rules.title"] : s[`up.${offer.step}`];
  const range = SLEEP_RANGE[settings.profile];
  const saveProfile = (profile: "self" | "child") =>
    void apply(() =>
      db.withTransactionAsync(async (tx) => {
        await putUserSetting(tx, PROFILE_KEY, profile);
        if (address) await writeAddressForm(tx, address);
      }),
    );
  return (
    <Card elevation="low" className="mt-4 gap-3 p-5" testID={`upgrade-${step}`}>
      <Text dir={dir} variant="title-sm">
        {title}
      </Text>
      {step === "zayt" && (
        <>
          {button(s["up.zayt.keep"], () => set(ZAYT_TALKS_KEY, "true"))}
          {button(s["up.zayt.off"], () => set(ZAYT_TALKS_KEY, "false"))}
        </>
      )}
      {step === "rules" && (
        <>
          {button(oldRun ? s["rules.title"] : s["rules.more"], () => setRules(true))}
          <StreakRulesSheet
            open={rules}
            onClose={() => {
              setRules(false);
              void apply();
            }}
            language={language}
            s={s}
            minimum={minimum}
            cutoff={cutoff}
            oldRun={oldRun}
            hideAvailable={Platform.OS !== "web" || accountHonorsEngagementSettings(settings)}
          />
        </>
      )}
      {step === "sleep" && (
        <>
          <ReminderTimeStepper
            value={formatClockMinutesForDisplay(sleep % 1440, language)}
            decreaseLabel={s.notifClockEarlier}
            increaseLabel={s.notifClockLater}
            onDecrease={() => setSleep(Math.max(range.from, sleep - 15))}
            onIncrease={() => setSleep(Math.min(range.to, sleep + 15))}
            canDecrease={!busy && sleep > range.from}
            canIncrease={!busy && sleep < range.to}
            iconColor={isDark ? "#2dd4bf" : "#0d9488"}
          />
          {button(s.notifDone, () => void apply(() => writeSleepTime(db, sleep % 1440)))}
        </>
      )}
      {step === "month" && (
        <MirroredRow dir={dir} className="flex-wrap gap-2">
          {MONTH_GOAL_OPTIONS.map((percent) =>
            button(`${formatNumber(percent, language)}${language === "ar" ? "٪" : "%"}`, () =>
              set(HABIT_SETTING_KEYS.monthGoal, String(percent)),
            ),
          )}
          {button(s["set.monthOff"], () => set(HABIT_SETTING_KEYS.monthGoal, "off"))}
        </MirroredRow>
      )}
      {step === "profile" && (
        <>
          {language === "ar" && <AddressFormChoice value={address} onChange={setAddress} s={s} />}
          {button(s["ob.child"], () => saveProfile("child"))}
          {button(s["up.self"], () => saveProfile("self"))}
        </>
      )}
      {step === "restDays" && (
        <>
          <MirroredRow dir={dir} className="flex-wrap gap-2">
            {WEEKDAY_KEYS.map((key, index) => {
              const day = index as Weekday;
              const selected = rest.includes(day);
              return (
                <ChoiceChip
                  key={key}
                  label={s[key]}
                  selected={selected}
                  role="checkbox"
                  disabled={busy || (!selected && rest.length >= MAX_REST_WEEKDAYS)}
                  onPress={() => setRest(selected ? rest.filter((item) => item !== day) : [...rest, day])}
                />
              );
            })}
          </MirroredRow>
          {button(s.notifDone, () => void apply(() => setRestWeekdays(db, { weekdays: rest })))}
        </>
      )}
      {step === "monthCalendar" && (
        <>
          {button(s["set.monthCalendar.hijri"], () => set(HABIT_SETTING_KEYS.monthCalendar, "hijri"))}
          {button(s["set.monthCalendar.gregorian"], () => set(HABIT_SETTING_KEYS.monthCalendar, "gregorian"))}
        </>
      )}
      <Button variant="ghost" dir={dir} label={s["up.notNow"]} disabled={busy} onPress={() => void apply()} />
      {error && (
        <Text dir={dir} accessibilityRole="alert">
          {s.onboardingSaveFailed}
        </Text>
      )}
    </Card>
  );
}
