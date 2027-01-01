import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { X as XIcon } from "lucide-react-native";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import type { AppDatabase } from "@/lib/database/types";
import type { AddressForm } from "@/lib/engagement/address";
import {
  chooseLighterWeek,
  keepWirdElsewhere,
  readWelcomeBackState,
  recordReturnAnswer,
  turnRemindersBackOn,
} from "@/lib/engagement/return";
import type { StepAmount } from "@/lib/engagement/step";
import {
  welcomeBackModel,
  wbFollowUp,
  type WbAnswer,
  type WbOptionKind,
} from "@/lib/engagement/welcome-back";
import type { LocalDate } from "@/lib/habit/dates";
import type { LighterStart } from "@/lib/habit/minimum";
import type { UIStrings } from "@/lib/i18n/strings";
import { useSettings } from "@/lib/settings/context";
import { mutedIconColor } from "@/lib/ui/theme-icons";

type Props = {
  db: AppDatabase;
  language: "en" | "ar";
  address?: AddressForm;
  s: UIStrings;
  today: LocalDate;
  /** The last wird day before the gap: the return episode. */
  episode: LocalDate;
  gap: number;
  lifetime: number;
  /** The resolver returned welcome_back (8.0 `wb`). */
  wbMode: boolean;
  step: StepAmount;
  lighterStep: StepAmount;
  /** LR-6: whether a lighter week is offered or already on today (welcome-back.ts lighterChoice). */
  lighter: "none" | "offer" | "on";
  /** The lighter week a lighter choice writes, from today (welcome-back.ts lighterWeek). */
  lighterWeek: LighterStart | null;
  showZayt: boolean;
  reminderChangesAllowed?: boolean;
  zaytTalks?: boolean;
  /**
   * "I keep my wird elsewhere now" is offered where every device on the account honors it: on
   * Android 1.0.22 and later, and on web once such an app has run on the account (P-13).
   */
  elsewhereAvailable: boolean;
  /** The return episode's wave, or null once it played (10.3). */
  zaytEventId: string | null;
  onReady?: (episode: LocalDate) => void;
  onZaytPresented?: () => void;
  /** Opens study.step, as the Study button does. */
  onStart: () => void;
  onOpenExcuse: (reason: "travel" | "illness") => void;
  onOpenReminderSettings: () => void;
  onToast: (message: string) => void;
  /**
   * Changes when Home reloads (focus, sync, a new day). Home is a tab that stays mounted, so the
   * reminder prefs and LS-E are read again then, after a change in Settings or on another device.
   */
  refreshKey?: number;
};

const OPTION_CLASS = "min-h-[44px] justify-center rounded-2xl bg-surface-high dark:bg-surface-dark-high px-4 py-2";

function OptionButton({ label, dir, onPress, primary }: { label: string; dir: "ltr" | "rtl"; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className={primary ? "min-h-[44px] justify-center rounded-2xl bg-primary-accent px-4 py-2" : OPTION_CLASS}
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
    >
      <Text
        dir={dir}
        style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14, lineHeight: 20 }}
        className={primary ? "text-white" : "text-charcoal dark:text-neutral-200"}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Engagement 7.4: Home's one welcome back, for every plan (LR-8 fallback). The tier's lines, one
 * start that opens study.step, a lighter week on the 14 and 30 tiers (LR-6 fallback), "Skip to my
 * wird", and once per return episode the "what got in the way" question, whose answer stays on this
 * device. Zayt waves once per episode (A04).
 */
export function WelcomeBackHomeCard(props: Props) {
  const { db, language, s, episode, refreshKey } = props;
  const dir = language === "ar" ? "rtl" : "ltr";
  const [state, setState] = useState<{ episode: LocalDate; answered: boolean; remindersStopped: boolean } | null>(null);
  /** The answer just given, whose follow-up shows until Home reloads. */
  const [answer, setAnswer] = useState<WbAnswer | null>(null);
  const [elsewhereDone, setElsewhereDone] = useState(false);

  const savingWeek = useRef(false);
  const load = useCallback(() => {
    let current = true;
    readWelcomeBackState(db, episode)
      .then((next) => {
        if (current) setState({ episode, ...next });
      })
      .catch((error: unknown) => {
        if (!current) return;
        console.warn("[Engagement] Welcome back state failed to load:", error);
        // This card replaces Study. Keep the start available without guessing preferences.
        setState((previous) => previous?.episode === episode ? previous : { episode, answered: true, remindersStopped: false });
      });
    return () => {
      current = false;
    };
  }, [db, episode]);
  // A new refreshKey reads the state again; the last read stays on screen until it lands.
  useEffect(load, [load, refreshKey]);

  // Nothing renders until the episode's state is read, so the question never flashes and leaves.
  const loaded = state !== null && state.episode === episode ? state : null;
  const { onReady } = props;
  useEffect(() => {
    if (loaded) onReady?.(loaded.episode);
  }, [loaded, onReady]);
  if (!loaded) return null;

  const model = welcomeBackModel({
    gap: props.gap,
    lifetime: props.lifetime,
    wbMode: props.wbMode,
    step: props.step,
    lighterStep: props.lighterStep,
    // A child profile's practice settings sit behind the lock, so only an open device may lower them.
    lighter: props.reminderChangesAllowed === false && props.lighter === "offer" ? "none" : props.lighter,
    remindersStopped: props.reminderChangesAllowed !== false && loaded.remindersStopped,
    // The answer just given keeps the question's place for its follow-up.
    answered: loaded.answered && answer === null,
    showZayt: props.showZayt && props.zaytTalks !== false,
    language,
    address: props.address,
  });
  if (!model) return null;

  const start = () => {
    if (!savingWeek.current) props.onStart();
  };
  const choose = (kind: WbOptionKind) => {
    if (savingWeek.current) return;
    if ((kind === "lighter" || kind === "lighterWeek") && props.lighterWeek) {
      // The week is written before the step opens, so the session counts the lighter minimum.
      savingWeek.current = true;
      chooseLighterWeek(db, props.lighterWeek).then(
        () => {
          savingWeek.current = false;
          props.onStart();
        },
        (error: unknown) => {
          savingWeek.current = false;
          console.warn("[Engagement] Lighter week failed to save:", error);
          props.onToast(s.settingSaveFailed);
        },
      );
      return;
    }
    if (kind !== "reminders") {
      props.onStart();
      return;
    }
    turnRemindersBackOn(db)
      .then(({ needsPermission }) => {
        setState((current) => (current ? { ...current, remindersStopped: false } : current));
        if (needsPermission) props.onOpenReminderSettings();
      })
      .catch((error: unknown) => console.warn("[Engagement] Reminders failed to turn back on:", error));
  };

  const answerWith = (next: WbAnswer) => {
    setAnswer(next);
    recordReturnAnswer(db, { answer: next, episode, tier: model.tier }).catch((error: unknown) =>
      console.warn("[Engagement] Return answer failed to save:", error),
    );
  };

  const followUp = answer ? wbFollowUp(answer) : null;
  const keepElsewhere = () => {
    keepWirdElsewhere(db, props.today)
      .then(() => {
        setElsewhereDone(true);
        setState((current) => (current ? { ...current, remindersStopped: true } : current));
        props.onToast(s["toast.elsewhere"]);
      })
      .catch((error: unknown) => console.warn("[Engagement] Elsewhere failed to save:", error));
  };

  return (
    <Card elevation="low" className="mb-6 p-5 rounded-4xl" testID="welcome-back-home">
      <MirroredRow dir={dir} className="items-center gap-3">
        {props.showZayt ? (
          <ZaytAnimation tier="S" animation="A04" height={56} presentationId={props.zaytEventId} onPresented={props.onZaytPresented} />
        ) : null}
        <View className="flex-1" style={{ gap: 4 }}>
          <Text dir={dir} accessibilityRole="header" style={{ fontFamily: "Manrope_700Bold", fontSize: 15, lineHeight: 21 }} className="text-charcoal dark:text-neutral-100">
            {model.title}
          </Text>
          {model.zaytLine ? (
            <Text dir={dir} variant="caption">
              {model.zaytLine}
            </Text>
          ) : null}
        </View>
      </MirroredRow>
      <Text dir={dir} variant="body-sm" className="mt-3">
        {model.body}
      </Text>

      <View className="mt-3" style={{ gap: 8 }}>
        {model.options.map((option, index) => (
          <OptionButton key={option.key} label={option.label} dir={dir} primary={index === 0} onPress={() => choose(option.kind)} />
        ))}
      </View>

      {model.ask && !answer ? (
        <View className="mt-4" style={{ gap: 8 }}>
          <Text dir={dir} variant="caption">
            {model.ask.question}
          </Text>
          <MirroredRow dir={dir} className="flex-wrap gap-2">
            {model.ask.answers.map((item) => (
              <Pressable
                key={item.answer}
                accessibilityRole="button"
                onPress={() => answerWith(item.answer)}
                className="min-h-[44px] justify-center rounded-full bg-surface-low dark:bg-surface-dark-low px-3.5"
              >
                <Text dir={dir} style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }} className="text-charcoal dark:text-neutral-200">
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </MirroredRow>
        </View>
      ) : null}

      {followUp === "excuse" && (answer === "travel" || answer === "illness") ? (
        <View className="mt-4">
          <OptionButton label={s["wb.ask.excuse"]} dir={dir} onPress={() => props.onOpenExcuse(answer)} />
        </View>
      ) : null}
      {followUp === "move" ? (
        <View className="mt-4">
          <OptionButton label={s["wb.ask.move"]} dir={dir} onPress={props.onOpenReminderSettings} />
        </View>
      ) : null}
      {followUp === "elsewhere" && !elsewhereDone ? (
        <View className="mt-4" style={{ gap: 8 }}>
          <Text dir={dir} variant="body-sm">
            {s["wb.elsewhere.body"]}
          </Text>
          <OptionButton label={s["wb.elsewhere.back"]} dir={dir} onPress={() => setElsewhereDone(true)} />
          {props.elsewhereAvailable ? <OptionButton label={s["wb.elsewhere.keep"]} dir={dir} onPress={keepElsewhere} /> : null}
        </View>
      ) : null}

      <Pressable accessibilityRole="link" onPress={start} className="mt-3 min-h-[44px] justify-center">
        <Text dir={dir} style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }} className="text-primary-muted dark:text-primary-bright">
          {model.skip}
        </Text>
      </Pressable>
    </Card>
  );
}

/**
 * Engagement 2.6 LS-E exit: on a wird day in Hafiz after the user chose to keep the wird elsewhere,
 * home.elsewhere.back offers the reminders again. Closing it keeps LS-E.
 */
export function ElsewhereBackCard({
  db,
  language,
  s,
  onClose,
  onOpenReminderSettings,
}: {
  db: AppDatabase;
  language: "en" | "ar";
  s: UIStrings;
  onClose: () => void;
  onOpenReminderSettings: () => void;
}) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const mutedIcon = mutedIconColor(useSettings().effectiveTheme);
  const turnOn = () => {
    turnRemindersBackOn(db)
      .then(({ needsPermission }) => {
        if (needsPermission) onOpenReminderSettings();
      })
      .catch((error: unknown) => console.warn("[Engagement] Reminders failed to turn back on:", error));
  };
  return (
    <Card elevation="low" className="mb-6 p-5 rounded-4xl" testID="elsewhere-back">
      <MirroredRow dir={dir} className="items-start gap-2">
        <Text dir={dir} variant="body-sm" className="flex-1">
          {s["home.elsewhere.back"]}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={s.habitDismiss}
          onPress={onClose}
          className="h-11 w-11 items-center justify-center rounded-full"
        >
          <XIcon size={16} color={mutedIcon} />
        </Pressable>
      </MirroredRow>
      <View className="mt-3">
        <OptionButton label={s["wb.reminders"]} dir={dir} primary onPress={turnOn} />
      </View>
    </Card>
  );
}
