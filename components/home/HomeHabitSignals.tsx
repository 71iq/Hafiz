import React from "react";
import { Platform } from "react-native";
import type { AppDatabase } from "@/lib/database/types";
import type { UIStrings } from "@/lib/i18n/strings";
import type { UILanguage } from "@/lib/settings/context";
import type { ExcuseReason } from "@/lib/habit/types";
import type { useHabitOverview } from "@/lib/habit/use-habit-overview";
import type { useHomeCard } from "@/lib/engagement/use-home-card";
import type { useTodayWird } from "@/lib/hifz/use-today-wird";
import type { StudyState } from "@/lib/study/resolve";
import type { useReliabilityIssue } from "@/components/habit/ReliabilityCard";
import { formatClockTime } from "@/lib/engagement/home-card";
import { fullMinimum, lighterStep } from "@/lib/engagement/step";
import {
  lighterChoice,
  lighterWeek,
  welcomeBackFacts,
  welcomeBackStep,
} from "@/lib/engagement/welcome-back";
import { accountHonorsEngagementSettings } from "@/lib/habit/settings";
import { HomeCardSignal } from "@/components/habit/HomeCardSignal";
import { HomeSetupCard } from "@/components/habit/HomeSetupCard";
import { FirstWeekInviteCard } from "@/components/habit/FirstWeekInviteCard";
import { LongTermCard } from "@/components/habit/LongTermCard";
import { MotivationCheckCard } from "@/components/habit/MotivationCheckCard";
import { TimingOfferCard } from "@/components/habit/TimingOfferCard";
import { HijriCheckCard } from "@/components/habit/HijriCheckCard";
import { ReliabilityCard } from "@/components/habit/ReliabilityCard";
import { StudyFormCard } from "@/components/habit/StudyForm";
import { ElsewhereBackCard, WelcomeBackHomeCard } from "@/components/habit/WelcomeBackHomeCard";

type HabitOverview = NonNullable<ReturnType<typeof useHabitOverview>["overview"]>;
type HomeCardData = NonNullable<ReturnType<typeof useHomeCard>["card"]>;
type TodayWird = NonNullable<ReturnType<typeof useTodayWird>["wird"]>;
type StudyStep = StudyState["step"];
type ReliabilityState = ReturnType<typeof useReliabilityIssue>;
type ReturnFacts = ReturnType<typeof welcomeBackFacts>;

/** The conditional habit/engagement signal cards rendered beneath the streak card on Home. */
export function HomeHabitSignals({
  db,
  habit,
  homeCard,
  wird,
  step,
  welcomeBack,
  elsewhereBack,
  setupOfferShown,
  onOfferShown,
  practiceSettingsLocked,
  showZayt,
  uiLanguage,
  isDark,
  s,
  reliability,
  onInvite,
  onToast,
}: {
  db: AppDatabase;
  habit: HabitOverview | null;
  homeCard: HomeCardData | null;
  wird: TodayWird | null | undefined;
  step: StudyStep | null;
  welcomeBack: "engagement" | "plan" | null;
  elsewhereBack: boolean;
  setupOfferShown: boolean;
  onOfferShown: (shown: boolean) => void;
  practiceSettingsLocked: boolean;
  showZayt: boolean;
  uiLanguage: UILanguage;
  isDark: boolean;
  s: UIStrings;
  reliability: ReliabilityState;
  onInvite: (start: "buddy" | "teacher") => void;
  onToast: (message: string) => void;
}) {
  return (
    <>
      {habit && homeCard && step && welcomeBack === null && !elsewhereBack && (
        <HomeCardSignal db={db} card="setup">
          <HomeSetupCard
            key={habit.today}
            db={db}
            overview={habit}
            language={uiLanguage}
            isDark={isDark}
            s={s}
            minimum={fullMinimum(habit.settings.minimum, wird?.plan.unit ?? null)}
            cutoff={formatClockTime(homeCard.times.cutoffTomorrow, uiLanguage)}
            onOfferShown={onOfferShown}
          />
        </HomeCardSignal>
      )}
      {/* GR1-03: the first-week invite, that day's one offer, never beside a welcome back. */}
      {habit && homeCard && welcomeBack === null && !elsewhereBack ? (
        <HomeCardSignal db={db} card="invite">
          <FirstWeekInviteCard
            key={habit.today}
            db={db}
            language={uiLanguage}
            today={habit.today}
            firstWeekDay={homeCard.view.facts.firstWeekDay}
            child={habit.settings.profile === "child"}
            otherOfferShown={setupOfferShown}
            onInvite={onInvite}
          />
        </HomeCardSignal>
      ) : null}
      {/* 6.6, 6.8: the one long-term card due today: Shawwal, the Ramadan plan, the yearly recap,
          the weekly note or the reason echo (WIRD-21). */}
      {habit && homeCard ? (
        <HomeCardSignal db={db} card="longTerm">
          <LongTermCard
            db={db}
            overview={habit}
            lifecycle={homeCard.lifecycle}
            dayState={homeCard.view.dayState}
            practiceLocked={practiceSettingsLocked}
            showZayt={showZayt}
            language={uiLanguage}
            s={s}
            onToast={onToast}
          />
        </HomeCardSignal>
      ) : null}
      {/* 9.3: the 90-day check, on a done day only (WIRD-14). */}
      {habit ? (
        <HomeCardSignal db={db} card="motivation">
          <MotivationCheckCard db={db} overview={habit} language={uiLanguage} s={s} />
        </HomeCardSignal>
      ) : null}
      {/* 3.8: the one timing note or offer due (REMIND-08). */}
      {habit && !practiceSettingsLocked ? (
        <HomeCardSignal db={db} card="timing">
          <TimingOfferCard db={db} overview={habit} language={uiLanguage} s={s} />
        </HomeCardSignal>
      ) : null}
      {/* 6.8, D-32: has the month begun where you are? After Maghrib on the 29th (WIRD-20). */}
      {habit && !practiceSettingsLocked ? (
        <HomeCardSignal db={db} card="hijri">
          <HijriCheckCard db={db} today={habit.today} language={uiLanguage} s={s} />
        </HomeCardSignal>
      ) : null}
      <HomeCardSignal db={db} card="reliability">
        <ReliabilityCard issue={reliability.issue} onDismiss={reliability.dismiss} language={uiLanguage} s={s} />
      </HomeCardSignal>
      {/* 9.4 (GR2-04): a study participant's questionnaire on study days 0, 42 and 84 (WIRD-31). */}
      {habit && homeCard ? (
        <HomeCardSignal db={db} card="studyForm">
          <StudyFormCard
            db={db}
            language={uiLanguage}
            s={s}
            today={habit.today}
            cutoff={formatClockTime(homeCard.times.cutoffTomorrow, uiLanguage)}
          />
        </HomeCardSignal>
      ) : null}
    </>
  );
}

/** Welcome-back and elsewhere-return cards rendered between the hero card and the wird plan card. */
export function HomeReturnCards({
  db,
  habit,
  wird,
  step,
  welcomeBack,
  elsewhereBack,
  returnFacts,
  practiceSettingsLocked,
  showZayt,
  returnZaytEventId,
  uiLanguage,
  s,
  loadVersion,
  onWelcomeReady,
  onZaytPresented,
  onStart,
  onOpenExcuse,
  onOpenReminderSettings,
  onCloseElsewhereBack,
  onToast,
}: {
  db: AppDatabase;
  habit: HabitOverview | null;
  wird: TodayWird | null | undefined;
  step: StudyStep | null;
  welcomeBack: "engagement" | "plan" | null;
  elsewhereBack: boolean;
  returnFacts: ReturnFacts | null;
  practiceSettingsLocked: boolean;
  showZayt: boolean;
  returnZaytEventId: string | null;
  uiLanguage: UILanguage;
  s: UIStrings;
  loadVersion: number;
  onWelcomeReady: (episode: string) => void;
  onZaytPresented: () => void;
  onStart: () => void;
  onOpenExcuse: (reason?: ExcuseReason) => void;
  onOpenReminderSettings: () => void;
  onCloseElsewhereBack: () => void;
  onToast: (message: string) => void;
}) {
  // A cards-only session counts minutes even on a page plan.
  const lighterUnit = step?.kind === "cards" ? "ayah" : (wird?.plan.unit ?? null);
  return (
    <>
      {welcomeBack === "engagement" && habit && wird && step && returnFacts?.lastWirdDay && returnFacts.gap !== null ? (
        <HomeCardSignal db={db} card="welcomeBack">
          <WelcomeBackHomeCard
            key={returnFacts.lastWirdDay}
            db={db}
            language={uiLanguage}
            s={s}
            today={habit.today}
            episode={returnFacts.lastWirdDay}
            gap={returnFacts.gap}
            lifetime={returnFacts.lifetime}
            wbMode={step.kind === "welcome_back"}
            // What the tap opens (2.8): new lines, the minimum's minutes for cards, or the minimum.
            step={welcomeBackStep({
              step,
              minimum: habit.settings.minimum,
              unit: wird.plan.unit,
              newLinesLeft: Math.max(0, wird.newLines - wird.memorizeLinesToday),
            })}
            lighterStep={lighterStep(habit.settings.storedMinimum, lighterUnit)}
            lighter={lighterChoice({
              stored: habit.settings.storedMinimum,
              lighter: habit.settings.lighter,
              today: habit.today,
              unit: lighterUnit,
              stepKind: step.kind,
            })}
            lighterWeek={lighterWeek(habit.settings.storedMinimum, habit.today)}
            showZayt={showZayt}
            zaytTalks={habit.settings.zaytTalks}
            reminderChangesAllowed={!practiceSettingsLocked}
            elsewhereAvailable={!practiceSettingsLocked && (Platform.OS !== "web" || accountHonorsEngagementSettings(habit.settings))}
            zaytEventId={returnZaytEventId}
            onReady={onWelcomeReady}
            onZaytPresented={onZaytPresented}
            onStart={onStart}
            onOpenExcuse={onOpenExcuse}
            onOpenReminderSettings={onOpenReminderSettings}
            onToast={onToast}
            refreshKey={loadVersion}
          />
        </HomeCardSignal>
      ) : null}

      {elsewhereBack && !practiceSettingsLocked ? (
        <HomeCardSignal db={db} card="elsewhere">
          <ElsewhereBackCard
            db={db}
            language={uiLanguage}
            s={s}
            onClose={onCloseElsewhereBack}
            onOpenReminderSettings={onOpenReminderSettings}
          />
        </HomeCardSignal>
      ) : null}
    </>
  );
}
