import { useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { BellRing, CalendarCheck2, Info, Sparkles, UserRound, X as XIcon } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/DropdownMenu";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Progress } from "@/components/ui/Progress";
import { Text } from "@/components/ui/Text";
import { StreakRulesSheet } from "@/components/habit/StreakRulesSheet";
import { KhatmMoment } from "@/components/habit/KhatmMoment";
import { Image } from "expo-image";
import { hidden, useZaytTheme, ZaytAnimation } from "@/components/habit/ZaytAnimation";
import type { HomeCardModel, HomeNote, HomeZayt } from "@/lib/engagement/home-card";
import type { OffAppTarget } from "@/lib/habit/off-app";
import type { StepAmount } from "@/lib/engagement/step";
import type { HabitOverview } from "@/lib/habit/queries";
import { rulesOfRun } from "@/lib/habit/rules-date";
import { accountHonorsEngagementSettings } from "@/lib/habit/settings";
import { formatDays, formatMinutes, formatNumber, formatPages, formatWirdDays } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { accentIconColor, mutedIconColor } from "@/lib/ui/theme-icons";
import { zaytGrowth, zaytWidth, type ZaytGrowthTier } from "@/lib/zayt/animations";

export { formatShortDate } from "@/lib/engagement/home-card";

/** Card notes at 13 px in a darker warm tone, readable on the tinted card. */
const CAPTION_CLASS = "text-warm-600 dark:text-neutral-400";
const CAPTION_STYLE = { fontSize: 13, lineHeight: 18 } as const;
const RING = 22;
const RING_STROKE = 3;
/**
 * The scene prop beside Home's still (5.9): its height and its gap from Zayt's box as shares of
 * Zayt's height, and its art's shape. The gap keeps it clear of Zayt's hand, so it never reads as held.
 */
const PROP_SHARE = 0.5;
const PROP_GAP = 0.08;
const PROP_ASPECT = 320 / 272;

type Props = {
  model: HomeCardModel;
  /** The deployed footer: the streak goal and held grace days. */
  overview: Pick<HabitOverview, "goal" | "graceHeld" | "settings" | "streak">;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
  /** Zayt holds this card (5.2: no welcome back or juz notice has it). */
  zaytHere: boolean;
  onDismissGraceNote: () => void;
  onOpenBreak: () => void;
  /** 2.8.1: the Later the model offers. Resolves to whether it was set. */
  onLater?: () => Promise<boolean>;
  /** 6.2: Start a new streak instead. */
  onDeclineEarnBack?: () => Promise<void>;
  /** D-54: the finish-strong answer. */
  onFinishStrong?: (accepted: boolean) => Promise<void>;
  onToast?: (message: string) => void;
  /** D-16: stage an off-app entry; its undo toast is OffAppToast's. */
  onOffApp?: (target: OffAppTarget, listener: boolean) => void;
  /** 8.9 {{minimum}} and {{cutoff}} for the rules sheet. */
  rulesMinimum: StepAmount;
  rulesCutoff: string;
};

export function MonthRing({ progress, accent, track }: { progress: number | null; accent: string; track: string }) {
  const radius = (RING - RING_STROKE) / 2;
  const length = 2 * Math.PI * radius;
  // Count only (D-54): the ring shows as a plain outline with no share to fill.
  const share = progress === null ? 0 : Math.max(0, Math.min(1, progress));
  return (
    <Svg width={RING} height={RING} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Circle cx={RING / 2} cy={RING / 2} r={radius} stroke={track} strokeWidth={RING_STROKE} fill="none" />
      {share > 0 ? (
        <Circle
          cx={RING / 2}
          cy={RING / 2}
          r={radius}
          stroke={accent}
          strokeWidth={RING_STROKE}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${length * share} ${length}`}
          transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
        />
      ) : null}
    </Svg>
  );
}

/**
 * Home holds the engagement pose between idle movements. The celebration plays at session end. From the
 * first lifetime tier the tier's scene prop (5.9) stands on the ground beside Zayt, on the text side,
 * clear of Zayt's hand (4.4: Zayt holds nothing).
 */
function ZaytArt({ zayt, dir }: { zayt: HomeZayt; dir: "ltr" | "rtl" }) {
  const theme = useZaytTheme();
  const prop = zayt.growth >= 1;
  const propHeight = prop ? Math.round(zayt.height * PROP_SHARE) : 0;
  const propWidth = Math.round(propHeight * PROP_ASPECT);
  // MirroredRow pins LTR, so the text side is the right in English and the left in Arabic.
  const textSide = dir === "rtl" ? "left" : "right";
  const zaytSide = dir === "rtl" ? "right" : "left";
  // B3-FIX H1: one tree with or without the prop, so a new tier never remounts Zayt mid-view.
  return (
    <View
      testID={prop ? `zayt-prop-${zayt.growth}` : undefined}
      style={{
        width: zaytWidth("S", zayt.height) + (prop ? Math.round(zayt.height * PROP_GAP) + propWidth : 0),
        height: zayt.height,
      }}
    >
      {prop ? (
        <Image
          {...hidden}
          source={zaytGrowth(zayt.growth as ZaytGrowthTier, theme).prop}
          contentFit="contain"
          transition={null}
          style={{ position: "absolute", bottom: 0, [textSide]: 0, width: propWidth, height: propHeight }}
        />
      ) : null}
      <View style={{ position: "absolute", top: 0, [zaytSide]: 0 }}>
        <ZaytAnimation tier="S" height={zayt.height} animation={zayt.art} presentationId={null} />
      </View>
    </View>
  );
}

/**
 * The Home streak card (8.3, 2.9). One main line for today's state from the engagement model, the
 * notes that go with it, progress toward the minimum, the earn-back dots with a way to start fresh,
 * the month ring, Zayt's still and line, and the overflow with Later and the rules. No sad states,
 * no fear, no countdown.
 */
export function WirdStreakCard({
  model,
  overview,
  language,
  isDark,
  s,
  zaytHere,
  onDismissGraceNote,
  onOpenBreak,
  onLater,
  onDeclineEarnBack,
  onFinishStrong,
  onToast,
  onOffApp,
  rulesMinimum,
  rulesCutoff,
}: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const { effectiveTheme } = useSettings();
  const accent = accentIconColor(effectiveTheme);
  const muted = mutedIconColor(effectiveTheme);
  const track = isDark ? "#3f3f46" : "#e7e1d8";
  const [rulesOpen, setRulesOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // GR2-02: an owed khatm opens its own screen on Home until Done. Done is kept by the moment's keys,
  // since each rebuild of the card (a phase, noon, the cutoff) makes a new moment for the same khatm.
  const [khatmClosed, setKhatmClosed] = useState<string | null>(null);
  const moment = model.moment;
  const momentId = moment ? moment.keys.join("|") : null;
  const khatmOpen = !!moment?.khatm && khatmClosed !== momentId;
  const { goal, graceHeld } = overview;
  const zayt = zaytHere ? model.zayt : null;

  // One action at a time: a second tap while one runs does nothing.
  const running = useRef(false);
  const perform = async <T,>(action: () => Promise<T>, after?: (result: T) => void) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await action();
      after?.(result);
    } catch (error) {
      console.warn("[Habit] The streak card action failed:", error);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const menu: DropdownMenuItem[] = [
    ...(model.later && onLater
      ? [
          {
            key: "later",
            label: model.later.label.text,
            icon: (color: string) => <BellRing size={16} color={color} />,
            onPress: () =>
              void perform(onLater, (set) => {
                if (set) onToast?.(model.later!.done.text);
              }),
          },
        ]
      : []),
    // D-16: only here and in the break sheet, never in a notification or on the widget.
    ...(model.offApp && onOffApp
      ? [
          ...(model.offApp.today
            ? [
                {
                  key: "offapp",
                  label: model.offApp.today.text,
                  icon: (color: string) => <CalendarCheck2 size={16} color={color} />,
                  onPress: () => onOffApp("today", false),
                },
              ]
            : []),
          ...(model.offApp.yesterday
            ? [
                {
                  key: "offapp.yesterday",
                  label: model.offApp.yesterday.text,
                  icon: (color: string) => <CalendarCheck2 size={16} color={color} />,
                  onPress: () => onOffApp("yesterday", false),
                },
              ]
            : []),
          ...(model.offApp.listener
            ? [
                {
                  key: "listener",
                  label: model.offApp.listener.text,
                  icon: (color: string) => <UserRound size={16} color={color} />,
                  onPress: () => onOffApp("today", true),
                },
              ]
            : []),
        ]
      : []),
    {
      key: "info",
      label: model.info.text,
      icon: (color: string) => <Info size={16} color={color} />,
      onPress: () => setRulesOpen(true),
    },
  ];

  const caption = (key: string, text: string) => (
    <Text key={key} dir={dir} variant="caption" className={CAPTION_CLASS} style={CAPTION_STYLE}>
      {text}
    </Text>
  );
  const noteView = (note: HomeNote) =>
    note.dismissible ? (
      <MirroredRow
        key={note.id}
        dir={dir}
        className="items-start gap-2 rounded-2xl bg-surface-high dark:bg-surface-dark-high px-3 py-2"
      >
        <Text
          dir={dir}
          className="flex-1 self-center text-charcoal dark:text-neutral-200"
          style={{ fontFamily: "Manrope_500Medium", fontSize: 13, lineHeight: 18 }}
        >
          {note.text}
        </Text>
        <Pressable
          onPress={onDismissGraceNote}
          accessibilityRole="button"
          accessibilityLabel={s.habitDismiss}
          className="w-11 h-11 -my-1.5 items-center justify-center"
        >
          <XIcon size={14} color={muted} />
        </Pressable>
      </MirroredRow>
    ) : (
      caption(note.id, note.text)
    );

  // 6.10: the streak goal counts streak days, so it leaves with the streak.
  const footer = [
    model.lifetime ? caption("lifetime", model.lifetime.text) : null,
    // GR3: a moment on the card names the count today; the goal's count waits.
    goal && overview.settings.showStreak && !model.quietCounts
      ? caption(
          "goal",
          goal.reached
            ? interpolate(s.habitGoalReached, { days: formatDays(goal.target, language) })
            : interpolate(s.habitGoalProgress, {
                done: formatNumber(goal.done, language),
                target: formatNumber(goal.target, language),
              }),
        )
      : null,
    model.title.key === "home.title" && graceHeld > 0
      ? caption("grace", interpolate(s.habitGraceHeld, { n: formatNumber(graceHeld, language) }))
      : null,
  ].filter((item) => item !== null);

  const label = [model.title.text, model.message.text].join(". ");

  return (
    <View
      className="mt-4 rounded-3xl bg-surface-low dark:bg-surface-dark-low px-4 pt-3 pb-3"
      accessibilityRole="summary"
      accessibilityLabel={label}
    >
      <MirroredRow dir={dir} className="items-start gap-3">
        {zayt ? <ZaytArt zayt={zayt} dir={dir} /> : null}
        {/* The MirroredRow pins LTR, so the hand-mirrored items-end is the start side in Arabic. */}
        <View className={`min-w-0 flex-1 ${dir === "rtl" ? "items-end" : "items-start"}`}>
          <Text
            dir={dir}
            className="text-charcoal dark:text-neutral-100"
            style={{ fontFamily: "Manrope_700Bold", fontSize: 15, lineHeight: 22 }}
          >
            {model.title.text}
          </Text>
          <Text
            dir={dir}
            className="text-warm-600 dark:text-neutral-400"
            style={{ fontFamily: "Manrope_500Medium", fontSize: 13, lineHeight: 18 }}
          >
            {model.message.text}
          </Text>
        </View>
        <DropdownMenu triggerLabel={model.info.text} items={menu} align="end" isRTL={dir === "rtl"} />
      </MirroredRow>

      {moment?.card ? (
        // GR2-02: a moment no surface showed yet, said once on Home.
        <View
          className="mt-3 rounded-2xl bg-surface-high dark:bg-surface-dark-high px-3 py-2.5"
          style={{ gap: 4 }}
          testID="home-moment"
        >
          <MirroredRow dir={dir} className="items-center gap-2">
            <Sparkles size={16} color={accent} />
            <Text
              dir={dir}
              className="flex-shrink text-charcoal dark:text-neutral-100"
              style={{ fontFamily: "Manrope_700Bold", fontSize: 14, lineHeight: 20 }}
            >
              {moment.card.title.text}
            </Text>
          </MirroredRow>
          {moment.card.lines.map((line) => caption(`moment:${line.key}`, line.text))}
        </View>
      ) : null}
      {moment?.khatm ? (
        <KhatmMoment
          open={khatmOpen}
          onClose={() => setKhatmClosed(momentId)}
          title={moment.khatm.title.text}
          dua={moment.khatm.dua?.text ?? null}
          language={language}
          showZayt={overview.settings.showZayt === true}
          zaytSounds={overview.settings.zaytSounds === true}
          lifetimeTier={model.zayt?.growth ?? 0}
          presentationId={`home:${momentId}`}
          canShare={overview.settings.profile !== "child"}
          onCopied={onToast ? () => onToast(s.copied) : undefined}
        />
      ) : null}

      {zayt?.speech ? (
        <Text
          dir={dir}
          className="mt-2 text-charcoal dark:text-neutral-200"
          style={{ fontFamily: "Manrope_500Medium", fontStyle: "italic", fontSize: 13, lineHeight: 18 }}
        >
          {zayt.speech.text}
        </Text>
      ) : null}

      {model.week && (
        <View className="mt-3 gap-2" accessible accessibilityLabel={`${model.week.label.text}. ${formatWirdDays(model.week.kept.filter(Boolean).length, language)}`}>
          <Text dir={dir} variant="caption">{model.week.label.text}</Text>
          <MirroredRow dir={dir} className="gap-1.5" {...hidden}>
            {model.week.kept.map((kept, index) => (
              <View key={index} className={`h-1.5 flex-1 rounded-full ${kept ? "bg-primary-accent" : "bg-surface-high dark:bg-surface-dark-high"}`} />
            ))}
          </MirroredRow>
        </View>
      )}

      {model.earnBack ? (
        <View className="mt-2.5" style={{ gap: 4 }}>
          <MirroredRow dir={dir} className="items-center gap-2">
            {Array.from({ length: model.earnBack.need }, (_, index) => (
              <View
                key={index}
                className={
                  index < model.earnBack!.done
                    ? "bg-primary-accent dark:bg-primary-bright"
                    : "bg-surface-high dark:bg-surface-dark-high"
                }
                style={{ width: 10, height: 10, borderRadius: 5 }}
              />
            ))}
            {caption("dots", model.earnBack.dots.text)}
          </MirroredRow>
          {onDeclineEarnBack ? (
            <Pressable
              onPress={() => void perform(onDeclineEarnBack, () => onToast?.(model.earnBack!.freshDone.text))}
              accessibilityRole="button"
              className={`min-h-[44px] justify-center ${dir === "rtl" ? "items-end" : "items-start"}`}
            >
              <Text
                dir={dir}
                className="text-primary-muted dark:text-primary-bright"
                style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13, lineHeight: 18 }}
              >
                {model.earnBack.fresh.text}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {model.showMinimum ? (
        <View className="mt-3" style={{ gap: 6 }}>
          <Progress value={model.minimumProgress * 100} dir={dir} className="h-1" />
          {caption(
            "minimum",
            // GR3: when today's step is another path (new lines), the minimum is its alternative,
            // so the card names one minimum.
            interpolate(model.minimumOther ? s.habitMinimumOr : s.habitMinimumHint, {
              pages: formatPages(overview.settings.minimum.pages, language),
              minutes: formatMinutes(overview.settings.minimum.minutes, language),
            }),
          )}
        </View>
      ) : null}

      {model.notes.length > 0 ? (
        <View className="mt-3" style={{ gap: 6 }}>
          {model.notes.map(noteView)}
        </View>
      ) : null}

      {model.buddies.length > 0 || model.cheers.length > 0 || model.together.length > 0 ? (
        <View className="mt-3" style={{ gap: 2 }}>
          {model.together.map((line) => caption(`together:${line.text}`, line.text))}
          {model.buddies.map((buddy) => caption(`buddy:${buddy.text}`, buddy.text))}
          {model.cheers.map((cheer) => caption(`cheer:${cheer.text}`, cheer.text))}
        </View>
      ) : null}

      {model.month ? (
        <View className="mt-3" style={{ gap: 6 }}>
          <MirroredRow dir={dir} className="items-center gap-2">
            <MonthRing progress={model.month.progress} accent={accent} track={track} />
            <View className={`min-w-0 flex-1 ${dir === "rtl" ? "items-end" : "items-start"}`}>
              {caption("month", model.month.line.text)}
              {model.month.caption ? caption("monthCaption", model.month.caption.text) : null}
            </View>
          </MirroredRow>
          {model.month.finish && onFinishStrong ? (
            <View style={{ gap: 8 }}>
              <Text
                dir={dir}
                className="text-charcoal dark:text-neutral-200"
                style={{ fontFamily: "Manrope_500Medium", fontSize: 13, lineHeight: 18 }}
              >
                {model.month.finish.question.text}
              </Text>
              <MirroredRow dir={dir} className="flex-wrap gap-2">
                <Button
                  size="sm"
                  dir={dir}
                  label={model.month.finish.yes.text}
                  disabled={busy}
                  onPress={() => void perform(() => onFinishStrong(true))}
                />
                <Button
                  size="sm"
                  variant="outline"
                  dir={dir}
                  label={model.month.finish.no.text}
                  disabled={busy}
                  onPress={() => void perform(() => onFinishStrong(false))}
                />
              </MirroredRow>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* 12 px above, like the blocks above it: the link's 44 px target adds no height. */}
      <MirroredRow dir={dir} className="mt-3 items-center justify-between gap-3">
        <MirroredRow dir={dir} className="flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          {footer}
        </MirroredRow>
        <Pressable onPress={onOpenBreak} accessibilityRole="button" className="min-h-[44px] justify-center -my-[13px]">
          <Text
            dir={dir}
            className="text-primary-muted dark:text-primary-bright"
            style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13, lineHeight: 18 }}
          >
            {s.habitTakeBreak}
          </Text>
        </Pressable>
      </MirroredRow>

      <StreakRulesSheet
        open={rulesOpen}
        onClose={() => setRulesOpen(false)}
        language={language}
        s={s}
        minimum={rulesMinimum}
        cutoff={rulesCutoff}
        hideAvailable={Platform.OS !== "web" || accountHonorsEngagementSettings(overview.settings)}
        oldRun={
          overview.streak.startDay !== null && rulesOfRun(overview.streak.startDay, overview.settings.rules) === "old"
        }
        together={model.hasBuddyLink}
      />
    </View>
  );
}
