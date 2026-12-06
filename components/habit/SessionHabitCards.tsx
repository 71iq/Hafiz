import { confirmPace } from "@/lib/engagement/pace";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import {
  CalendarCheck2,
  CalendarPlus,
  Coffee,
  Compass,
  HeartHandshake,
  ShieldCheck,
  Sparkles,
  Sunrise,
  Target,
  UserRound,
} from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import { MonthRing } from "@/components/habit/WirdStreakCard";
import { WidgetOfferCard } from "@/components/habit/WidgetOfferCard";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import { KhatmMoment } from "@/components/habit/KhatmMoment";
import { ReminderPromptCard } from "@/components/notifications/ReminderPromptCard";
import type { AppDatabase } from "@/lib/database/types";
import {
  cardSettledWithoutRemaining,
  emptySessionContext,
  sessionEndModel,
  type SessionEndContext,
  type SessionEndModel,
  type SessionIntention,
  type SessionOfferKind,
  type SessionResult,
} from "@/lib/engagement/session-end";
import {
  loadSessionEndContext,
  postponeGoalOffer,
  recordCelebrations,
  recordIntention,
  recordSessionOffer,
  rememberSessionNotes,
  rememberSessionPoolClip,
  rememberSessionSpeech,
  saveReason,
  type SessionEndLoad,
} from "@/lib/engagement/session-end-load";
import { setStreakGoal, type WirdProgressEvent } from "@/lib/habit/queries";
import { holdBackgroundWork, holdSessionSettle } from "@/lib/engagement/session-end-hold";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { formatDays } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { exportWirdCalendar } from "@/lib/notifications/calendar";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { loadReviewSittingAhead } from "@/lib/notifications/review-today";
import { readReminderPrefs } from "@/lib/notifications/settings";
import { prayerLabel } from "@/lib/notifications/templates";
import type { ReminderAnchor } from "@/lib/notifications/types";
import type { ZaytSmallAnimation } from "@/lib/zayt/animations";
import { zaytResultEventId } from "@/lib/zayt/presentation";

/** What a session screen passes: its strongest wird event, the overview after it, and how it went. */
export type SessionHabitInput = SessionResult;

const EVENT_RANK: Record<Exclude<WirdProgressEvent["kind"], "none">, number> = {
  minimum_met: 1,
  made_up: 2,
  earned_back: 3,
};

/** Keep the most notable event of a session for its summary. */
export function strongerWirdEvent(
  current: SessionHabitInput["event"],
  next: WirdProgressEvent,
): SessionHabitInput["event"] {
  if (next.kind === "none") return current;
  if (!current || EVENT_RANK[next.kind] >= EVENT_RANK[current.kind]) return next;
  return current;
}

/**
 * STR-20's next version is the tomorrow intention, one of the session end's offers (7.2, D-55), so
 * Done keeps its own text. A label on Done said "back tomorrow" after a make-up that left today open.
 */
export function showsCommitment(_input: SessionHabitInput): boolean {
  return false;
}

/**
 * STR-20 (before v4): the label Done carried, naming when the person comes back. Kept for the session
 * screens that still read it; showsCommitment no longer asks for it.
 */
export function useCommitmentLabel(
  db: AppDatabase,
  s: UIStrings,
  language: "en" | "ar",
  sessionResult?: unknown,
): string {
  const [anchor, setAnchor] = useState<ReminderAnchor | null>(null);
  const [review, setReview] = useState<ReminderAnchor | null>(null);
  useEffect(() => {
    let current = true;
    setReview(null);
    if (sessionResult === null) return;
    loadReviewSittingAhead(db)
      .then((ahead) => {
        if (current) setReview(ahead);
      })
      .catch((error: unknown) => console.warn("[Habit] Could not read the second sitting:", error));
    return () => {
      current = false;
    };
  }, [db, sessionResult]);
  useEffect(() => {
    let current = true;
    readReminderPrefs(db)
      .then((prefs) => {
        if (current) setAnchor(prefs.anchor);
      })
      .catch((error: unknown) => console.warn("[Habit] Could not read the reminder anchor:", error));
    return () => {
      current = false;
    };
  }, [db]);
  if (review) {
    return review.kind === "prayer"
      ? interpolate(s.habitCommitReviewAfter, { prayer: prayerLabel(review.prayer, language) })
      : interpolate(s.habitCommitReviewAt, { time: formatClockMinutesForDisplay(review.minutes, language) });
  }
  if (!anchor) return s.habitCommitTomorrow;
  return anchor.kind === "prayer"
    ? interpolate(s.habitCommitTomorrowAfter, { prayer: prayerLabel(anchor.prayer, language) })
    : interpolate(s.habitCommitTomorrowAt, { time: formatClockMinutesForDisplay(anchor.minutes, language) });
}

/**
 * 5.4: Zayt at the session end, or null when the summary shows none, so a screen with its own hero
 * Zayt shows it only then (one Zayt per screen). The rest suggestion holds it first; otherwise the
 * result card after a wird event. The struggle card never does (D-30).
 */
export function sessionZayt(
  input: SessionHabitInput,
  context?: SessionEndContext,
): Readonly<{ animation: ZaytSmallAnimation; card: "result" | "rest" }> | null {
  const zayt = sessionEndModel(input, context ?? emptySessionContext({ now: new Date(), language: "en" })).zayt;
  return zayt ? { animation: zayt.animation, card: zayt.card } : null;
}

/** D-55: the session end's one offer, as the queue picks it for `input` in `context`. */
export function sessionOffer(input: SessionHabitInput, context: SessionEndContext): SessionOfferKind | null {
  return sessionEndModel(input, context).offer;
}

const OUTLINE = "border border-warm-300 dark:border-neutral-700";
const TITLE_STYLE = { fontFamily: "Manrope_700Bold", fontSize: 15 } as const;
const BODY_STYLE = { fontFamily: "Manrope_500Medium", fontSize: 13, lineHeight: 19 } as const;
const CHOICE_TEXT = { fontFamily: "Manrope_600SemiBold", fontSize: 13 } as const;

function Choice({ label, onPress, dir }: { label: string; onPress: () => void; dir: "ltr" | "rtl" }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="min-h-[44px] justify-center rounded-full bg-primary-accent/10 dark:bg-primary-bright/15 px-4 py-2"
    >
      <Text dir={dir} className="text-primary-muted dark:text-primary-bright" style={CHOICE_TEXT}>
        {label}
      </Text>
    </Pressable>
  );
}

function NotNow({ label, onPress, dir }: { label: string; onPress: () => void; dir: "ltr" | "rtl" }) {
  return (
    <MirroredRow dir={dir}>
      <Pressable accessibilityRole="button" onPress={onPress} className="mt-1 min-h-[44px] justify-center px-1">
        <Text className="text-warm-600 dark:text-neutral-400" style={CHOICE_TEXT}>
          {label}
        </Text>
      </Pressable>
    </MirroredRow>
  );
}

/** STR-20 next version (7.2): the tomorrow intention, answered once. */
function IntentionCard({
  intention,
  onChoose,
  dir,
  accent,
}: {
  intention: SessionIntention;
  onChoose: (id: string) => void;
  dir: "ltr" | "rtl";
  accent: string;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  if (chosen !== null) {
    const confirm = intention.confirm[chosen];
    if (!confirm) return null;
    return (
      <Card elevation="low" className="px-5 py-4">
        <MirroredRow dir={dir} className="items-center gap-2">
          <Sunrise size={16} color={accent} />
          <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-100" style={TITLE_STYLE}>
            {confirm.text}
          </Text>
        </MirroredRow>
      </Card>
    );
  }
  return (
    <Card elevation="low" className="px-5 py-4">
      {intention.title ? (
        <MirroredRow dir={dir} className="items-center gap-2">
          <Sunrise size={16} color={accent} />
          <Text dir={dir} className="text-charcoal dark:text-neutral-100" style={TITLE_STYLE}>
            {intention.title.text}
          </Text>
        </MirroredRow>
      ) : null}
      <View className={intention.title ? "mt-3" : undefined} style={{ gap: 8 }}>
        {intention.options.map((option) => (
          <Choice
            key={option.id}
            dir={dir}
            label={option.line.text}
            onPress={() => {
              setChosen(option.id);
              onChoose(option.id);
            }}
          />
        ))}
      </View>
    </Card>
  );
}

/** 7.1: a few words on why this matters, kept on this device. A starter fills the field. The setup step (GR1-05) shows it too. */
const REASON_MAX_LENGTH = 80;

export function ReasonCard({
  reason,
  onSave,
  onSkip,
  dir,
  accent,
  saveLabel,
}: {
  reason: NonNullable<SessionEndModel["reason"]>;
  onSave: (text: string) => void;
  onSkip: () => void;
  dir: "ltr" | "rtl";
  accent: string;
  saveLabel: string;
}) {
  const [text, setText] = useState("");
  return (
    <Card elevation="low" className="px-5 py-4">
      <MirroredRow dir={dir} className="items-center gap-2">
        <Compass size={16} color={accent} />
        <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-100" style={TITLE_STYLE}>
          {reason.title.text}
        </Text>
      </MirroredRow>
      <Text dir={dir} variant="caption" className="mt-1.5">
        {reason.hint.text}
      </Text>
      <MirroredRow dir={dir} className="mt-3 flex-wrap gap-2">
        {reason.starters.map((starter) => (
          <Choice key={starter.key} dir={dir} label={starter.text} onPress={() => setText(starter.text)} />
        ))}
      </MirroredRow>
      <Input
        dir={dir}
        containerClassName="mt-3"
        accessibilityLabel={reason.title.text}
        value={text}
        maxLength={REASON_MAX_LENGTH}
        onChangeText={setText}
      />
      <View className="mt-3" style={{ gap: 6 }}>
        <Button
          variant="outline"
          dir={dir}
          className={OUTLINE}
          label={saveLabel}
          disabled={!text.trim()}
          onPress={() => onSave(text)}
        />
        <NotNow dir={dir} label={reason.skip.text} onPress={onSkip} />
      </View>
    </Card>
  );
}

type LoadState = Readonly<{
  for: SessionHabitInput;
  value: SessionEndLoad | null;
  /** The offers are read too; false while only the card's stage has arrived (GR2-03). */
  final: boolean;
}>;

/**
 * The device context for `input`, read once per result, in two stages (GR2-03): the card's reads,
 * then what is left today (the resolver) and the offer's. A card that does not depend on what is
 * left, a celebration among them, shows at the first stage. The reminder replan and the widget
 * publish a grade sets off wait until the card has rendered (lib/engagement/session-end-hold.ts).
 */
function useSessionEndLoad(
  db: AppDatabase,
  input: SessionHabitInput,
  language: "en" | "ar",
): Readonly<{ load: SessionEndLoad | null | undefined; final: boolean }> {
  const [state, setState] = useState<LoadState | null>(null);
  const release = useRef<(() => void) | null>(null);
  useEffect(() => {
    const done = holdBackgroundWork();
    release.current = done;
    return done;
  }, [input]);
  useEffect(() => {
    let live = true;
    let card: SessionEndLoad | null = null;
    loadSessionEndContext(db, input, {
      language,
      onCard: (value) => {
        card = value;
        // The card shows now when it does not depend on what is left today; else with the rest.
        let settled = false;
        try {
          settled = cardSettledWithoutRemaining(input, value.context);
        } catch {
          settled = false;
        }
        if (live && settled) setState({ for: input, value, final: false });
      },
    })
      .then((value) => {
        if (live) setState({ for: input, value, final: true });
      })
      .catch((error: unknown) => {
        console.warn("[Habit] The session end could not read its context:", error);
        // A failed second stage leaves the card as the first stage read it, with no offer.
        if (live) setState({ for: input, value: card, final: true });
      });
    return () => {
      live = false;
    };
  }, [db, input, language]);
  const current = state?.for === input ? state : null;
  // Released after the commit that rendered the card (or the plain result after a failed read).
  useEffect(() => {
    if (current) release.current?.();
  }, [current]);
  // undefined while loading; null when the read failed, so the result still shows.
  return { load: current ? current.value : undefined, final: current?.final === true };
}

/**
 * The session end (8.6, 5.4, D-55): the result card with what the session did, the celebration it
 * earned, wird days, the month ring and the next milestone, Zayt's clip and line beside that text,
 * then the rest suggestion or the encouragement after a hard session, or at most one offer. Quiet,
 * with no points (STR-23, ETH-05, FB-04). It waits for the card's context so nothing on it moves; the
 * offer, read second, only ever appears below it (GR2-03).
 */
export function SessionHabitCards({
  input,
  db,
  language,
  isDark,
  s,
}: {
  input: SessionHabitInput;
  db: AppDatabase;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
}) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const accent = isDark ? "#2dd4bf" : "#0d9488";
  const track = isDark ? "#3f3f46" : "#e7e1d8";
  const { load, final } = useSessionEndLoad(db, input, language);
  const context = useMemo(
    () => (load === undefined ? null : (load?.context ?? emptySessionContext({ now: new Date(), language }))),
    [load, language],
  );
  const model: SessionEndModel | null = useMemo(() => {
    if (!context) return null;
    try {
      return sessionEndModel(input, context);
    } catch (error) {
      console.warn("[Habit] The session end could not be built:", error);
      return null;
    }
  }, [input, context]);
  const today = input.overview?.today ?? null;
  const [paceError, setPaceError] = useState(false);
  const [savingPace, setSavingPace] = useState(false);
  const [goalChoice, setGoalChoice] = useState<number | null>(null);
  const [answered, setAnswered] = useState<SessionOfferKind | null>(null);
  const [calendarFailed, setCalendarFailed] = useState(false);
  // GR2-02: the khatm opens on its own screen over the session end until Done.
  const [khatmClosedFor, setKhatmClosedFor] = useState<SessionHabitInput | null>(null);
  const khatmOpen = !!model?.khatm && khatmClosedFor !== input;

  // What this session end showed: its Zayt line (D-10), its celebrations (6.5), its once-lines and
  // its offer (D-55), each recorded once per result. This runs after the commit that rendered the
  // model's cards, so a celebration key is written only once its card (or the khatm's screen) is on
  // screen. A session end closed before its context loaded records nothing, and the moment stays
  // owed for the next session end or Home (GR2-02, lib/engagement/missed-moments.ts).
  // GR2-03: the card's records are written once the card shows; the offer's once the second stage
  // has chosen it (the first stage holds every offer back).
  const recorded = useRef<SessionHabitInput | null>(null);
  const offerRecorded = useRef<SessionHabitInput | null>(null);
  // B3-FIX H1: a second hold, until this result's celebration keys are written. Home refreshes behind
  // the session end once nothing holds (noteSessionEnded), so it reads them as shown and never brings
  // the same milestone back as a moment of its own. A result that records nothing counts as written
  // once its context is known. B3-FIX D: the hold also lasts until the final stage (what is left
  // today and the offer) has rendered, so Home's refresh does not queue ahead of those reads. It holds
  // only that refresh (holdSessionSettle): the replan and the widget still start once the card shows.
  const recordHold = useRef<{ for: SessionHabitInput; written: boolean; final: boolean; release: () => void } | null>(null);
  const settleRecordHold = useCallback(
    (part: "written" | "final") => {
      const hold = recordHold.current;
      if (!hold || hold.for !== input) return;
      hold[part] = true;
      if (hold.written && hold.final) hold.release();
    },
    [input],
  );
  useEffect(() => {
    const release = holdSessionSettle();
    recordHold.current = { for: input, written: false, final: false, release };
    return release;
  }, [input]);
  const records = !!model && !!context && !!today;
  useEffect(() => {
    if (load !== undefined && !records) settleRecordHold("written");
  }, [load, records, settleRecordHold]);
  // After the commit that rendered the final stage.
  useEffect(() => {
    if (final) settleRecordHold("final");
  }, [final, settleRecordHold]);
  useEffect(() => {
    if (!model || !context || !today) return;
    if (recorded.current !== input) {
      recorded.current = input;
      const speech = model.speech;
      if (speech && context.speech.today[speech.slot] !== speech.line.key) {
        rememberSessionSpeech(db, { date: today, slot: speech.slot, key: speech.line.key }).catch(console.warn);
      }
      if (model.poolClip && context.poolClip?.today !== model.poolClip) {
        rememberSessionPoolClip(db, { date: today, clip: model.poolClip }).catch(console.warn);
      }
      const written = model.celebrations.length > 0 ? recordCelebrations(db, model.celebrations) : Promise.resolve();
      written.catch(console.warn).finally(() => settleRecordHold("written"));
      if (model.firstShown.length > 0) rememberSessionNotes(db, model.firstShown, today).catch(console.warn);
    }
    if (!final || offerRecorded.current === input) return;
    offerRecorded.current = input;
    if (model.offer === "pace" && context.offers.pace) void confirmPace(db, context.offers.pace, false).catch(console.warn);
    if (model.offer) recordSessionOffer(db, model.offer, "shown", today).catch(console.warn);
  }, [db, input, model, context, today, final, settleRecordHold]);

  if (!model) return null;
  const card = model.card;
  const zayt = model.zayt;
  // One Zayt at a time: the card's waits under the khatm's screen, so its clip and sound play after Done.
  const zaytView = (place: "result" | "rest") =>
    zayt && zayt.card === place && !khatmOpen ? (
      <View className="flex-shrink-0">
        <ZaytAnimation
          tier="S"
          animation={zayt.animation}
          firstWeekDay={zayt.firstWeekDay ?? undefined}
          lifetimeTier={zayt.lifetimeTier}
          height={64}
          presentationId={zaytResultEventId(input)}
          reward={place === "result" && zayt.sound && (input.event || zayt.clip === "A07") ? {
            kind: zayt.sound,
            enabled: input.overview?.settings.zaytSounds === true,
          } : undefined}
        />
      </View>
    ) : null;
  const answer = (kind: SessionOfferKind, choice: string) => {
    if (today) recordSessionOffer(db, kind, choice, today).catch(console.warn);
  };
  const close = (kind: SessionOfferKind, choice: string) => {
    setAnswered(kind);
    answer(kind, choice);
  };
  const offer = model.offer && answered !== model.offer ? model.offer : null;

  const choosePace = async (smaller: boolean) => {
    if (!context?.offers.pace || savingPace) return;
    setSavingPace(true);
    setPaceError(false);
    try {
      const saved = await confirmPace(db, context.offers.pace, smaller);
      if (!saved) { setPaceError(true); return; }
      if (smaller) emitHabitChanged();
      close("pace", smaller ? "smaller" : "current");
    } catch {
      setPaceError(true);
    } finally {
      setSavingPace(false);
    }
  };

  const chooseGoal = (target: number) => {
    setGoalChoice(target);
    answer("goal", `goal:${target}`);
    setStreakGoal(db, { target })
      .then(emitHabitChanged)
      .catch((error) => {
        console.warn("[Habit] Could not save the streak goal:", error);
        setGoalChoice(null);
      });
  };

  return (
    <View className="w-full max-w-sm" style={{ gap: 10 }}>
      {card ? (
        <Card elevation="low" className="px-5 py-4" accessibilityRole="summary">
          <MirroredRow dir={dir} className="items-center gap-3">
            {zaytView("result")}
            <View className="flex-1">
              {card.eyebrow ? (
                <Text dir={dir} variant="caption" className="mb-0.5">
                  {card.eyebrow.text}
                </Text>
              ) : null}
              <MirroredRow dir={dir} className="items-center gap-2">
                {card.celebration ? <Sparkles size={16} color={accent} /> : <CalendarCheck2 size={16} color={accent} />}
                <Text dir={dir} className="flex-shrink text-charcoal dark:text-neutral-100" style={TITLE_STYLE}>
                  {card.title.text}
                </Text>
              </MirroredRow>
              {zayt?.card === "result" && zayt.speech ? (
                <Text
                  dir={dir}
                  className="mt-1.5 text-charcoal dark:text-neutral-200"
                  style={{ ...BODY_STYLE, fontStyle: "italic" }}
                >
                  {zayt.speech.text}
                </Text>
              ) : null}
              {card.grace ? (
                <MirroredRow dir={dir} className="mt-1.5 items-center gap-2">
                  <ShieldCheck size={16} color={accent} />
                  <Text dir={dir} className="flex-shrink text-charcoal dark:text-neutral-100" style={BODY_STYLE}>
                    {card.grace.text}
                  </Text>
                </MirroredRow>
              ) : null}
              {card.lines.map((entry) => (
                <Text
                  key={entry.key}
                  dir={dir}
                  className="mt-1.5 text-warm-600 dark:text-neutral-400"
                  style={BODY_STYLE}
                >
                  {entry.text}
                </Text>
              ))}
            </View>
          </MirroredRow>
          {card.month ? (
            <MirroredRow dir={dir} className="mt-3 items-center gap-2">
              <MonthRing progress={card.month.progress} accent={accent} track={track} />
              <Text dir={dir} variant="caption" className="flex-1">
                {card.month.line.text}
              </Text>
            </MirroredRow>
          ) : null}
        </Card>
      ) : null}

      {model.khatm ? (
        // 6.5, D-23: the khatm on its own screen, with the du'a in a card of its own.
        <KhatmMoment
          open={khatmOpen}
          onClose={() => setKhatmClosedFor(input)}
          title={model.khatm.title.text}
          dua={model.khatm.dua?.text ?? null}
          language={language}
          showZayt={input.overview?.settings.showZayt === true}
          zaytSounds={input.overview?.settings.zaytSounds === true}
          lifetimeTier={zayt?.lifetimeTier ?? 0}
          presentationId={`${zaytResultEventId(input)}:khatm`}
          canShare={input.overview?.settings.profile !== "child"}
        />
      ) : null}

      {model.rest ? (
        <Card elevation="low" className="px-5 py-4">
          <MirroredRow dir={dir} className="items-center gap-2">
            {zaytView("rest")}
            <Coffee size={16} color={accent} />
            <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-200" style={BODY_STYLE}>
              {s.habitRestSuggestion}
            </Text>
          </MirroredRow>
        </Card>
      ) : null}

      {model.struggle ? (
        // D-23, D-30: the deployed note stays and Zayt never sits beside it.
        <Card elevation="low" className="px-5 py-4">
          <MirroredRow dir={dir} className="items-center gap-2">
            <HeartHandshake size={16} color={accent} />
            <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-200" style={BODY_STYLE}>
              {s.habitStruggleReward}
            </Text>
          </MirroredRow>
        </Card>
      ) : null}

      {offer === "permission" && context?.offers.permission ? (
        <ReminderPromptCard
          db={db}
          anchor={context.offers.permission.anchor}
          prompt={context.offers.permission}
          body={model.permission?.text ?? null}
          language={language}
          isDark={isDark}
          s={s}
        />
      ) : null}

      {offer === "pace" && context?.offers.pace && (
        <Card elevation="low" className="gap-2 px-5 py-4">
          <Text variant="body-sm" dir={dir}>{s["se.goal.capacity"]}</Text>
          <Button dir={dir} label={s["ob.pace.keepSmall"]} disabled={savingPace} onPress={() => void choosePace(true)} />
          <Button variant="outline" dir={dir} label={s["ob.pace.useNew"]} disabled={savingPace} onPress={() => void choosePace(false)} />
          {paceError && <Text dir={dir} accessibilityRole="alert">{s["ob.pace.changed"]}</Text>}
        </Card>
      )}

      {offer === "intention" && model.intention ? (
        <IntentionCard
          intention={model.intention}
          dir={dir}
          accent={accent}
          onChoose={(id) => {
            answer("intention", id);
            recordIntention(db, { choice: id, forDate: model.intention!.forDate }).catch(console.warn);
          }}
        />
      ) : null}

      {offer === "reason" && model.reason ? (
        <ReasonCard
          reason={model.reason}
          dir={dir}
          accent={accent}
          saveLabel={s.reasonSave}
          onSave={(text) => {
            close("reason", "saved");
            saveReason(db, text).catch(console.warn);
          }}
          onSkip={() => {
            close("reason", "later");
            saveReason(db, "").catch(console.warn);
          }}
        />
      ) : null}

      {offer === "widget" && load?.widgetRung && today ? (
        <WidgetOfferCard db={db} rung={load.widgetRung} today={today} language={language} isDark={isDark} s={s} />
      ) : null}

      {offer === "calendar" && model.calendar ? (
        <Card elevation="low" className="px-5 py-4">
          <MirroredRow dir={dir} className="items-center gap-2">
            <CalendarPlus size={16} color={accent} />
            <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-100" style={TITLE_STYLE}>
              {model.calendar.text}
            </Text>
          </MirroredRow>
          {calendarFailed ? (
            <Text dir={dir} variant="caption" className="mt-1.5">
              {s.notifCalendarFailed}
            </Text>
          ) : null}
          <View className="mt-3" style={{ gap: 6 }}>
            <Button
              variant="outline"
              dir={dir}
              className={OUTLINE}
              label={s.notifCalendarButton}
              onPress={() => {
                setCalendarFailed(false);
                exportWirdCalendar(db, { language })
                  .then(() => close("calendar", "added"))
                  .catch(() => setCalendarFailed(true));
              }}
            />
            <NotNow dir={dir} label={s.notifSkip} onPress={() => close("calendar", "later")} />
          </View>
        </Card>
      ) : null}

      {offer === "goal" && model.goal ? (
        <Card elevation="low" className="px-5 py-4">
          <MirroredRow dir={dir} className="items-center gap-2">
            <Target size={16} color={accent} />
            <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-100" style={TITLE_STYLE}>
              {goalChoice
                ? interpolate(s.habitGoalSet, { days: formatDays(goalChoice, language) })
                : model.goal.title.text}
            </Text>
          </MirroredRow>
          {goalChoice === null ? (
            <>
              {/* 6.5: no preselection; each goal is the user's own intention. */}
              <View className="mt-3" style={{ gap: 8 }}>
                {model.goal.options.map((option) => (
                  <Choice key={option.days} dir={dir} label={option.text} onPress={() => chooseGoal(option.days)} />
                ))}
              </View>
              <NotNow
                dir={dir}
                label={model.goal.later.text}
                onPress={() => {
                  close("goal", "later");
                  if (today) postponeGoalOffer(db, today).catch(console.warn);
                }}
              />
            </>
          ) : null}
        </Card>
      ) : null}

      {offer === "listener" && model.listener ? (
        <Card elevation="low" className="px-5 py-4">
          <MirroredRow dir={dir} className="items-center gap-2">
            <UserRound size={16} color={accent} />
            <Text dir={dir} className="flex-1 text-charcoal dark:text-neutral-100" style={BODY_STYLE}>
              {model.listener.text}
            </Text>
          </MirroredRow>
          <View className="mt-3" style={{ gap: 6 }}>
            <Choice dir={dir} label={s.listenerPromptYes} onPress={() => close("listener", "yes")} />
            <NotNow dir={dir} label={s.notifSkip} onPress={() => close("listener", "later")} />
          </View>
        </Card>
      ) : null}
    </View>
  );
}
