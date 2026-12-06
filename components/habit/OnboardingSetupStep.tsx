import { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BellRing, Gauge, Moon } from "lucide-react-native";
import { ReasonCard } from "@/components/habit/SessionHabitCards";
import { ReminderTimeStepper } from "@/components/notifications/SittingChips";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import type { AddressForm } from "@/lib/engagement/address";
import { renderCopy } from "@/lib/engagement/copy";
import {
  isHighSetupPace,
  lighterSetupPlan,
  loadSetupStep,
  recordSetupOffer,
  saveSetupPace,
  saveSetupReason,
  skipSetupSleep,
  type SetupStepFacts,
} from "@/lib/engagement/setup-step";
import { SLEEP_RANGE, sleepMinutesFor } from "@/lib/engagement/clock";
import { writeSleepTime } from "@/lib/engagement/timing-load";
import type { HabitProfile } from "@/lib/habit/settings";
import type { HifzPlan } from "@/lib/hifz/plan";
import { formatMinutes } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { eveningMinutes } from "@/lib/notifications/day-times";
import { anchorFromPlan } from "@/lib/notifications/settings";
import { answerPermissionPrompt, type PermissionPrompt } from "@/lib/notifications/permission";
import { prayerLabel } from "@/lib/notifications/templates";
import { useSettings } from "@/lib/settings/context";
import type { ReminderAnchor } from "@/lib/notifications/types";

type RowProps = Readonly<{ language: "en" | "ar"; isDark: boolean; s: UIStrings }>;
const dirOf = (language: "en" | "ar") => (language === "ar" ? "rtl" : "ltr");
const accentOf = (isDark: boolean) => (isDark ? "#2dd4bf" : "#0d9488");
const OUTLINE = "h-auto min-h-[44px] border border-warm-300 py-2 dark:border-neutral-700";
const TITLE = { fontFamily: "Manrope_700Bold", fontSize: 15 } as const;

/** The anchor read back as the setup chose it: "after Fajr", "at 9:00 PM". */
export function anchorReadBack(anchor: ReminderAnchor, language: "en" | "ar", s: UIStrings): string {
  return anchor.kind === "prayer"
    ? interpolate(s.hifzAfterPrayerInline, { prayer: prayerLabel(anchor.prayer, language) })
    : interpolate(s.hifzWhenAtTime, { time: formatClockMinutesForDisplay(anchor.minutes, language) });
}

function RowTitle({ icon, title, dir }: { icon: React.ReactNode; title: string; dir: "ltr" | "rtl" }) {
  return (
    <MirroredRow dir={dir} className="items-center gap-2">
      {icon}
      <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-100" style={TITLE}>
        {title}
      </Text>
    </MirroredRow>
  );
}

function NotNow({
  label,
  onPress,
  dir,
  disabled,
}: {
  label: string;
  onPress: () => void;
  dir: "ltr" | "rtl";
  disabled?: boolean;
}) {
  return <Button variant="ghost" dir={dir} label={label} disabled={disabled} onPress={onPress} />;
}

/**
 * LR-7: D-13 ask 1, under the time the setup chose. It names the real time and cadence (ob.permission.*),
 * in the plain voice (D-56). Allow shows the system dialog; Not now counts as an in-app decline,
 * which starts no gap (D-13). The caller hides the row once it answers.
 */
export function ReminderPermissionRow({
  db,
  prompt,
  anchor,
  child,
  onAnswered,
  language,
  isDark,
  s,
}: RowProps & {
  db: AppDatabase;
  prompt: PermissionPrompt;
  anchor: ReminderAnchor;
  child: boolean;
  onAnswered: (allowed: boolean) => void;
}) {
  const dir = dirOf(language);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const base = child ? "ob.permission.bodyChild" : "ob.permission.body";
  const body =
    anchor.kind === "prayer"
      ? interpolate(s[base], { prayer: prayerLabel(anchor.prayer, language) })
      : interpolate(s[`${base}.clock`], { time: formatClockMinutesForDisplay(anchor.minutes, language) });
  const answer = async (allow: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      await answerPermissionPrompt(db, prompt, allow);
      onAnswered(allow);
    } catch (error) {
      console.warn("[Onboarding] Could not finish the reminder permission:", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card elevation="low" className="gap-2 px-5 py-4" testID="setup-permission">
      <RowTitle dir={dir} title={s["ob.permission.title"]} icon={<BellRing size={16} color={accentOf(isDark)} />} />
      <Text dir={dir} variant="body-sm" className="text-warm-700 dark:text-neutral-300">
        {body}
      </Text>
      {failed && (
        <Text dir={dir} accessibilityRole="alert">
          {s.onboardingSaveFailed}
        </Text>
      )}
      <Button
        variant="outline"
        dir={dir}
        className={OUTLINE}
        disabled={busy}
        label={s["ob.permission.allow"]}
        onPress={() => void answer(true)}
      />
      <NotNow dir={dir} label={s["ob.permission.later"]} disabled={busy} onPress={() => void answer(false)} />
    </Card>
  );
}

/** LR-7: the usual bedtime (ob.sleep), with the profile's range; reminders stop then. */
export function SleepTimeRow({
  db,
  profile,
  stored,
  onDone,
  language,
  isDark,
  s,
}: RowProps & {
  db: AppDatabase;
  profile: HabitProfile;
  stored: number | null;
  /** The saved minutes, or null after Not now. */
  onDone: (minutes: number | null) => void;
}) {
  const dir = dirOf(language);
  const range = SLEEP_RANGE[profile];
  const [sleep, setSleep] = useState(() => eveningMinutes(sleepMinutesFor(profile, stored)));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = async (write: () => Promise<void>, result: number | null) => {
    setBusy(true);
    setFailed(false);
    try {
      await write();
      onDone(result);
    } catch (error) {
      console.warn("[Onboarding] Could not save the bedtime:", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card elevation="low" className="gap-3 px-5 py-4" testID="setup-sleep">
      <RowTitle
        dir={dir}
        title={profile === "child" ? s["ob.sleep.child"] : s["ob.sleep"]}
        icon={<Moon size={16} color={accentOf(isDark)} />}
      />
      <Text dir={dir} variant="caption">
        {s["ob.sleep.hint"]}
      </Text>
      <ReminderTimeStepper
        value={formatClockMinutesForDisplay(sleep % 1440, language)}
        decreaseLabel={s.notifClockEarlier}
        increaseLabel={s.notifClockLater}
        onDecrease={() => setSleep(Math.max(range.from, sleep - 15))}
        onIncrease={() => setSleep(Math.min(range.to, sleep + 15))}
        canDecrease={!busy && sleep > range.from}
        canIncrease={!busy && sleep < range.to}
        iconColor={accentOf(isDark)}
      />
      {failed && (
        <Text dir={dir} accessibilityRole="alert">
          {s.onboardingSaveFailed}
        </Text>
      )}
      <Button
        variant="outline"
        dir={dir}
        className={OUTLINE}
        disabled={busy}
        label={s["ob.sleep.save"]}
        onPress={() => void run(() => writeSleepTime(db, sleep % 1440), sleep % 1440)}
      />
      <NotNow
        dir={dir}
        label={s["ob.notNow"]}
        disabled={busy}
        onPress={() => void run(() => skipSetupSleep(db), null)}
      />
    </Card>
  );
}

/**
 * LR-7: the capacity note on a high pace (ob.pace.guard, 6.11). "Start with a lighter pace" saves the
 * part-time pace on the plan just saved; Not now keeps the plan as chosen.
 */
export function PaceCapacityNote({
  db,
  plan,
  onDone,
  language,
  isDark,
  s,
}: RowProps & {
  db: AppDatabase;
  plan: HifzPlan;
  /** The plan now saved, after either answer. */
  onDone: (plan: HifzPlan, lighter: boolean) => void;
}) {
  const dir = dirOf(language);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lighter = lighterSetupPlan(plan);
  const choose = async (useLighter: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      const saved = useLighter ? await saveSetupPace(db, plan, lighter) : plan;
      onDone(saved, useLighter && saved !== plan);
    } catch (error) {
      console.warn("[Onboarding] Could not save the lighter pace:", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card elevation="low" className="gap-2 px-5 py-4" testID="setup-pace">
      <RowTitle dir={dir} title={s["ob.pace.guard"]} icon={<Gauge size={16} color={accentOf(isDark)} />} />
      <Text dir={dir} variant="caption">
        {interpolate(s.hifzPresetSummary, { minutes: formatMinutes(lighter.dailyBudgetMin, language) })}
      </Text>
      {failed && (
        <Text dir={dir} accessibilityRole="alert">
          {s.onboardingSaveFailed}
        </Text>
      )}
      <Button
        variant="outline"
        dir={dir}
        className={OUTLINE}
        disabled={busy}
        label={s["ob.pace.lighter"]}
        onPress={() => void choose(true)}
      />
      <NotNow dir={dir} label={s["ob.notNow"]} disabled={busy} onPress={() => void choose(false)} />
    </Card>
  );
}

function Confirmation({ text, dir }: { text: string; dir: "ltr" | "rtl" }) {
  return (
    <Text
      dir={dir}
      variant="body-sm"
      className="px-1 text-warm-700 dark:text-neutral-300"
      accessibilityLiveRegion="polite"
    >
      {text}
    </Text>
  );
}

type Answers = Readonly<{
  permission?: "on" | "later";
  sleep?: number | null;
  pace?: Readonly<{ lighter: boolean; minutes: number }>;
  reason?: "saved" | "later";
}>;

/**
 * GR1-05, the LR-7 fallback: one engagement step after the plan is saved and before the first
 * session (7.1). It reads back the chosen time and offers the reminder ask, the bedtime, the pace
 * note when the pace is high and the reason question. Every row is optional and has Not now, and the
 * primary button starts the first session at once, so ONB-01's 90-second start holds.
 */
export function OnboardingSetupStep({
  db,
  plan,
  profile,
  address,
  language,
  isDark,
  s,
  onStart,
}: RowProps & {
  db: AppDatabase;
  plan: HifzPlan;
  profile: HabitProfile;
  address: AddressForm | null;
  onStart: () => void;
}) {
  const dir = dirOf(language);
  const { themeColors } = useSettings();
  const [facts, setFacts] = useState<SetupStepFacts | null>(null);
  const [current, setCurrent] = useState(plan);
  const [answers, setAnswers] = useState<Answers>({});
  const logged = useRef(false);
  useEffect(() => {
    let live = true;
    void loadSetupStep(db, { profile, web: Platform.OS === "web" }).then((value) => {
      if (live) setFacts(value);
    });
    return () => {
      live = false;
    };
  }, [db, profile]);
  // M-24: the rows shown, once; the first session end reads it so it does not ask for reminders again.
  useEffect(() => {
    if (!facts || logged.current) return;
    logged.current = true;
    recordSetupOffer(db, {
      permission: facts.prompt !== null,
      sleep: facts.sleep,
      pace: isHighSetupPace(plan),
      reason: facts.reason,
    }).catch((error: unknown) => console.warn("[Onboarding] Could not record the setup step:", error));
  }, [db, facts, plan]);

  const set = (next: Answers) => setAnswers((value) => ({ ...value, ...next }));
  const readBack = interpolate(s["ob.setup.title"], {
    current: anchorReadBack(facts?.anchor ?? anchorFromPlan(plan.anchor), language, s),
  });
  const reasonLines = (() => {
    const options = { language, address: address ?? undefined } as const;
    const line = (key: string) => {
      const text = renderCopy(key, {}, options);
      return text ? { key, text } : null;
    };
    const title = line("se.reason.title");
    const hint = line("se.reason.hint");
    const skip = line("se.reason.skip");
    const starters = ["s1", "s2", "s3", "s4"].flatMap((id) => line(`se.reason.${id}`) ?? []);
    return title && hint && skip ? { title, hint, starters, skip } : null;
  })();

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: themeColors.surface }} testID="onboarding-setup-step">
      <ScrollView contentContainerStyle={{ flexGrow: 1, alignItems: "center" }} keyboardShouldPersistTaps="handled">
        <View
          style={{ width: "100%", maxWidth: 560, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 16, gap: 14 }}
        >
          <Text dir={dir} variant="headline" accessibilityRole="header">
            {readBack}
          </Text>
          <Text dir={dir} variant="muted">
            {s["ob.setup.body"]}
          </Text>

          {facts?.granted || answers.permission === "on" ? (
            <Confirmation dir={dir} text={s["ob.permission.on"]} />
          ) : null}
          {facts?.prompt && facts.anchor && answers.permission === undefined ? (
            <ReminderPermissionRow
              db={db}
              prompt={facts.prompt}
              anchor={facts.anchor}
              child={profile === "child"}
              language={language}
              isDark={isDark}
              s={s}
              onAnswered={(allowed) => set({ permission: allowed ? "on" : "later" })}
            />
          ) : null}
          {facts?.webNote ? <Confirmation dir={dir} text={s["ob.permission.web"]} /> : null}

          {facts?.sleep && answers.sleep === undefined ? (
            <SleepTimeRow
              db={db}
              profile={profile}
              stored={facts.storedSleep}
              language={language}
              isDark={isDark}
              s={s}
              onDone={(minutes) => set({ sleep: minutes })}
            />
          ) : null}
          {typeof answers.sleep === "number" ? (
            <Confirmation
              dir={dir}
              text={interpolate(s["ob.sleep.saved"], { time: formatClockMinutesForDisplay(answers.sleep, language) })}
            />
          ) : null}

          {facts && isHighSetupPace(plan) && answers.pace === undefined ? (
            <PaceCapacityNote
              db={db}
              plan={current}
              language={language}
              isDark={isDark}
              s={s}
              onDone={(saved, lighter) => {
                setCurrent(saved);
                set({ pace: { lighter, minutes: saved.dailyBudgetMin } });
              }}
            />
          ) : null}
          {answers.pace?.lighter ? (
            <Confirmation
              dir={dir}
              text={interpolate(s["ob.pace.lighterDone"], { minutes: formatMinutes(answers.pace.minutes, language) })}
            />
          ) : null}

          {facts?.reason && reasonLines && answers.reason === undefined ? (
            <ReasonCard
              reason={reasonLines}
              dir={dir}
              accent={accentOf(isDark)}
              saveLabel={s.reasonSave}
              onSave={(text) => {
                set({ reason: "saved" });
                saveSetupReason(db, text).catch((error: unknown) =>
                  console.warn("[Onboarding] Could not keep the reason:", error),
                );
              }}
              onSkip={() => set({ reason: "later" })}
            />
          ) : null}
          {answers.reason === "saved" ? <Confirmation dir={dir} text={s["ob.reason.saved"]} /> : null}
        </View>
      </ScrollView>
      <View
        style={{
          width: "100%",
          maxWidth: 560,
          alignSelf: "center",
          paddingHorizontal: 20,
          paddingBottom: 12,
          paddingTop: 8,
        }}
      >
        <Button
          dir={dir}
          label={s["ob.setup.start"]}
          accessibilityLabel={s["ob.setup.start"]}
          onPress={onStart}
          className="h-auto min-h-[54px] rounded-full px-6 py-3"
          testID="setup-start"
        />
      </View>
    </SafeAreaView>
  );
}
