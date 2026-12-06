import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import { ChoiceChip } from "@/components/notifications/SittingChips";
import type { AppDatabase } from "@/lib/database/types";
import { lifetimeThrough } from "@/lib/engagement/facts";
import { MOTIVATION_ANSWERS, type MotivationAnswer } from "@/lib/engagement/metrics";
import {
  chooseCalmOffer,
  motivationCheckDue,
  motivationOffer,
  motivationOfferCopyKey,
  readMotivationEvents,
  recordMotivationAnswer,
  recordOffer,
  skipMotivationCheck,
  type MotivationOffer,
  type OfferChoice,
} from "@/lib/engagement/motivation";
import type { HabitOverview } from "@/lib/habit/queries";
import { renderCopy } from "@/lib/engagement/copy";
import { readLongTermState, saveReasonEcho } from "@/lib/engagement/long-term-load";
import { accountHonorsEngagementSettings, ownChoicesOf } from "@/lib/habit/settings";
import { toDayMap } from "@/lib/habit/streak";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";

type Props = {
  db: AppDatabase;
  overview: HabitOverview;
  language: "en" | "ar";
  s: UIStrings;
};

type Step =
  | Readonly<{ kind: "ask" }>
  | Readonly<{ kind: "offer"; offer: MotivationOffer }>
  | Readonly<{ kind: "closed" }>;

const ANSWER_KEYS = {
  a1: "home.motivation.a1",
  a2: "home.motivation.a2",
  a3: "home.motivation.a3",
  a4: "home.motivation.a4",
  a5: "home.motivation.a5",
} as const satisfies Record<MotivationAnswer, keyof UIStrings>;

const SCALE = [1, 2, 3, 4, 5, 6, 7] as const;

/**
 * 9.3 the 90-day check on Home (WIRD-14): what keeps the wird going and the optional automaticity
 * item, private and skippable. "I'd feel bad if I didn't" then offers calmer evenings or hiding the
 * streak number once, with "Keep as is" as an equal button (D-53). Everything stays on this device.
 */
export function MotivationCheckCard({ db, overview, language, s }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const [due, setDue] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "ask" });
  const [answer, setAnswer] = useState<MotivationAnswer | null>(null);
  const [automaticity, setAutomaticity] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const { today, settings } = overview;
  const doneToday = overview.streak.doneToday;
  const lifetime = lifetimeThrough(toDayMap(overview.days), today);

  useEffect(() => {
    let live = true;
    readMotivationEvents(db, today)
      .then((events) => {
        if (live) setDue(motivationCheckDue({ today, lifetime, doneToday, settings, events }));
      })
      .catch((error) => console.warn("[Habit] The motivation check failed to load:", error));
    return () => {
      live = false;
    };
  }, [db, today, lifetime, doneToday, settings]);

  // The offer stays once shown: the answer it follows makes `due` false on the next overview reload
  // (focus, sync, resume), and the offer is logged once and cannot come back for 90 days.
  if (step.kind === "closed" || (step.kind === "ask" && !due)) return null;

  const run = async (work: () => Promise<Step>) => {
    setBusy(true);
    try {
      setStep(await work());
    } catch (error) {
      console.warn("[Habit] The motivation check failed to save:", error);
      setStep({ kind: "closed" });
    } finally {
      setBusy(false);
    }
  };

  const submit = () =>
    run(async () => {
      await recordMotivationAnswer(db, { answer, automaticity });
      // P-13: on web, calm evenings take effect only once an Android app that reads them has run on
      // the account, the same gate that shows their switch in Settings > Wird.
      const calmAvailable = Platform.OS !== "web" || accountHonorsEngagementSettings(settings);
      // 6.6, D-53: "Others expect it of me" shows the user's own reason, unless its echo is hidden or
      // Home's long-term card already showed it today (one reason card a day).
      const longTerm = answer === "a4" ? await readLongTermState(db).catch(() => null) : null;
      const reason =
        longTerm && !longTerm.reasonEcho.hidden && longTerm.reasonEcho.shownOn !== today ? longTerm.reason : null;
      // WP-23: the person's own calm evenings choice, not a study arm's calm day.
      const offer = motivationOffer(
        answer,
        { ...settings, calmEvenings: ownChoicesOf(settings).calmEvenings },
        calmAvailable,
        reason,
      );
      if (offer?.key === "reason") await saveReasonEcho(db, { hidden: false, shownOn: today });
      if (!offer) return { kind: "closed" };
      await recordOffer(db, { key: offer.key, choice: null, source: "motivation" });
      return { kind: "offer", offer };
    });

  const choose = (choice: OfferChoice) =>
    run(async () => {
      await chooseCalmOffer(db, choice);
      if (choice !== "keep") emitHabitChanged();
      return { kind: "closed" };
    });

  const heading = (text: string) => (
    <Text
      dir={dir}
      style={{ fontFamily: "Manrope_600SemiBold", fontSize: 15, lineHeight: 22 }}
      className="text-charcoal dark:text-neutral-200"
    >
      {text}
    </Text>
  );

  if (step.kind === "offer" && step.offer.key === "reason") {
    const echo = renderCopy("home.reason", { reason: step.offer.reason }, { language }) ?? "";
    const close = (hide: boolean) =>
      run(async () => {
        if (hide) await saveReasonEcho(db, { hidden: true, shownOn: today });
        await recordOffer(db, { key: "reason", choice: "keep", source: "motivation" });
        // Home's long-term card reloads the echo state it holds.
        if (hide) emitHabitChanged();
        return { kind: "closed" };
      });
    return (
      <Card elevation="low" className="mt-4 p-5" accessibilityLiveRegion="polite" testID="motivation-reason">
        <View style={{ gap: 12 }}>
          {heading(echo)}
          <View style={{ gap: 8 }}>
            <Button
              dir={dir}
              variant="outline"
              className="border border-warm-300 dark:border-neutral-700"
              disabled={busy}
              onPress={() => void close(false)}
              label={s.habitDismiss}
            />
            <Button
              dir={dir}
              variant="outline"
              className="border border-warm-300 dark:border-neutral-700"
              disabled={busy}
              onPress={() => void close(true)}
              label={s["home.reason.hide"]}
            />
          </View>
        </View>
      </Card>
    );
  }

  if (step.kind === "offer" && step.offer.key === "calm") {
    return (
      <Card elevation="low" className="mt-4 p-5" accessibilityLiveRegion="polite">
        <View style={{ gap: 12 }}>
          {heading(s[motivationOfferCopyKey(step.offer)])}
          <View style={{ gap: 8 }}>
            {/* D-53: "Keep as is" is an equal button, so every choice has the same weight. */}
            {step.offer.calm ? (
              <Button
                dir={dir}
                variant="outline"
                className="border border-warm-300 dark:border-neutral-700"
                disabled={busy}
                onPress={() => void choose("accept")}
                label={s["home.motivation.calmYes"]}
              />
            ) : null}
            {step.offer.hideStreak ? (
              <Button
                dir={dir}
                variant="outline"
                className="border border-warm-300 dark:border-neutral-700"
                disabled={busy}
                onPress={() => void choose("hideStreak")}
                label={s["home.motivation.hideStreak"]}
              />
            ) : null}
            <Button
              dir={dir}
              variant="outline"
              className="border border-warm-300 dark:border-neutral-700"
              disabled={busy}
              onPress={() => void choose("keep")}
              label={s["home.motivation.keep"]}
            />
          </View>
        </View>
      </Card>
    );
  }

  return (
    <Card elevation="low" className="mt-4 p-5">
      <View style={{ gap: 12 }}>
        {heading(s["home.motivation.q"])}
        <MirroredRow
          dir={dir}
          className="flex-wrap gap-2"
          accessibilityRole="radiogroup"
          accessibilityLabel={s["home.motivation.q"]}
        >
          {MOTIVATION_ANSWERS.map((value) => (
            <ChoiceChip
              key={value}
              label={s[ANSWER_KEYS[value]]}
              selected={answer === value}
              onPress={() => setAnswer(answer === value ? null : value)}
            />
          ))}
        </MirroredRow>
        <Text
          dir={dir}
          style={{ fontFamily: "Manrope_500Medium", fontSize: 14, lineHeight: 20 }}
          className="text-charcoal dark:text-neutral-200"
        >
          {s["home.motivation.m16"]}
        </Text>
        <MirroredRow
          dir={dir}
          className="flex-wrap gap-2"
          accessibilityRole="radiogroup"
          accessibilityLabel={s["home.motivation.m16"]}
        >
          {SCALE.map((value) => (
            <ChoiceChip
              key={value}
              label={formatNumber(value, language)}
              accessibilityLabel={
                value === 1
                  ? `${formatNumber(value, language)}, ${s["home.motivation.m16Low"]}`
                  : value === 7
                    ? `${formatNumber(value, language)}, ${s["home.motivation.m16High"]}`
                    : undefined
              }
              selected={automaticity === value}
              onPress={() => setAutomaticity(automaticity === value ? null : value)}
            />
          ))}
        </MirroredRow>
        <MirroredRow dir={dir} className="justify-between gap-3">
          <Text dir={dir} variant="caption">
            {s["home.motivation.m16Low"]}
          </Text>
          <Text dir={dir} variant="caption">
            {s["home.motivation.m16High"]}
          </Text>
        </MirroredRow>
        <Text dir={dir} variant="caption">
          {s["home.motivation.note"]}
        </Text>
        <MirroredRow dir={dir} className="gap-3">
          <Button
            dir={dir}
            className="flex-1"
            disabled={busy || (answer === null && automaticity === null)}
            onPress={() => void submit()}
            label={s["home.motivation.done"]}
          />
          <Button
            dir={dir}
            variant="outline"
            className="flex-1 border border-warm-300 dark:border-neutral-700"
            disabled={busy}
            onPress={() =>
              void run(async () => {
                await skipMotivationCheck(db);
                return { kind: "closed" };
              })
            }
            label={s["home.motivation.skip"]}
          />
        </MirroredRow>
      </View>
    </Card>
  );
}
