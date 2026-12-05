import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { OverlayBody, OverlayFooter, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { ChoiceChip } from "@/components/notifications/SittingChips";
import type { DatabaseExecutor } from "@/lib/database/types";
import { renderCopy } from "@/lib/engagement/copy";
import { formatShortDate } from "@/lib/engagement/home-card";
import {
  asksRecall,
  AUTONOMY_ITEMS,
  codeRecall,
  emptyAnswers,
  GUILT_ITEMS,
  LIKERT_5,
  LIKERT_7,
  openWave,
  QUESTIONNAIRE_OPEN_DAYS,
  RULE_ITEMS,
  SRBAI_ITEMS,
  type QuestionnaireAnswers,
  type QuestionnaireWave,
} from "@/lib/engagement/questionnaire";
import {
  readStoredForms,
  readStudyState,
  saveQuestionnaire,
  type QuestionnaireSaveResult,
} from "@/lib/engagement/report-load";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";

type Language = "en" | "ar";
type Dir = "rtl" | "ltr";
type Scale = Readonly<{ values: readonly number[]; low: keyof UIStrings; high: keyof UIStrings }>;

const AGREE: Scale = { values: LIKERT_7, low: "study.form.agreeLow", high: "study.form.agreeHigh" };
const TRUE: Scale = { values: LIKERT_7, low: "study.form.trueLow", high: "study.form.trueHigh" };
const MUCH: Scale = { values: LIKERT_5, low: "study.form.muchLow", high: "study.form.muchHigh" };

function Heading({ dir, children }: { dir: Dir; children: string }) {
  return (
    <Text
      dir={dir}
      accessibilityRole="header"
      style={{ fontFamily: "Manrope_700Bold", fontSize: 15, lineHeight: 22 }}
      className="text-charcoal dark:text-neutral-100"
    >
      {children}
    </Text>
  );
}

function ItemText({ dir, children }: { dir: Dir; children: string }) {
  return (
    <Text
      dir={dir}
      style={{ fontFamily: "Manrope_500Medium", fontSize: 14, lineHeight: 20 }}
      className="text-charcoal dark:text-neutral-200"
    >
      {children}
    </Text>
  );
}

/** One item on a numbered scale; the two ends are named on screen and to a screen reader. */
function ScaleItem({
  dir,
  language,
  s,
  label,
  scale,
  value,
  onChange,
}: {
  dir: Dir;
  language: Language;
  s: UIStrings;
  label: string;
  scale: Scale;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const last = scale.values[scale.values.length - 1];
  return (
    <View style={{ gap: 6 }}>
      <ItemText dir={dir}>{label}</ItemText>
      <MirroredRow dir={dir} className="flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
        {scale.values.map((option) => (
          <ChoiceChip
            key={option}
            label={formatNumber(option, language)}
            accessibilityLabel={
              option === 1
                ? `${formatNumber(option, language)}, ${s[scale.low]}`
                : option === last
                  ? `${formatNumber(option, language)}, ${s[scale.high]}`
                  : undefined
            }
            selected={value === option}
            onPress={() => onChange(value === option ? null : option)}
          />
        ))}
      </MirroredRow>
      <MirroredRow dir={dir} className="justify-between gap-2">
        <Text dir={dir} variant="caption" importantForAccessibility="no" accessibilityElementsHidden>
          {`${formatNumber(1, language)} = ${s[scale.low]}`}
        </Text>
        <Text dir={dir} variant="caption" importantForAccessibility="no" accessibilityElementsHidden>
          {`${formatNumber(last, language)} = ${s[scale.high]}`}
        </Text>
      </MirroredRow>
    </View>
  );
}

function setAt<T>(list: readonly T[], index: number, value: T): T[] {
  const next = [...list];
  next[index] = value;
  return next;
}

/**
 * 9.4 (GR2-04): one questionnaire wave in a sheet. Every item can be left out. The recall answer
 * lives only in this component's state; only whether it names Zayt is kept.
 */
export function StudyFormSheet({
  open,
  wave,
  language,
  s,
  cutoff,
  onClose,
  onSubmit,
}: {
  open: boolean;
  wave: QuestionnaireWave;
  language: Language;
  s: UIStrings;
  /** The make-up cutoff, as the rules sheet's quick check names it. */
  cutoff: string;
  onClose: () => void;
  onSubmit: (answers: QuestionnaireAnswers) => void;
}) {
  const dir: Dir = language === "ar" ? "rtl" : "ltr";
  const [answers, setAnswers] = useState<QuestionnaireAnswers>(emptyAnswers);
  const [recallText, setRecallText] = useState("");
  const t = (key: string) => renderCopy(key, { cutoff }, { language }) ?? "";

  const submit = () => {
    onSubmit({ ...answers, recall: asksRecall(wave) ? codeRecall(recallText) : null });
    setRecallText("");
  };

  return (
    <ResponsiveSheet open={open} onClose={onClose} maxWidth={560} maxHeight={860}>
      <OverlayHeader title={s["study.form.title"]} onClose={onClose} isRTL={dir === "rtl"} showHandle />
      <OverlayBody contentContainerClassName="px-5 py-4" contentContainerStyle={{ gap: 20 }}>
        <Text dir={dir} variant="body-sm" testID="study-form">
          {s["study.form.intro"]}
        </Text>
        {asksRecall(wave) ? (
          // Asked first, before any item that could name the character.
          <View style={{ gap: 8 }}>
            <Heading dir={dir}>{s["study.form.recall.q"]}</Heading>
            <Input
              dir={dir}
              value={recallText}
              onChangeText={setRecallText}
              accessibilityLabel={s["study.form.recall.q"]}
              autoCorrect={false}
              autoComplete="off"
              maxLength={200}
              // The sheet is the surface color, so the field takes the low surface and an edge.
              className="border border-warm-300 bg-surface-low dark:border-neutral-700 dark:bg-surface-dark-low"
              testID="study-form-recall"
            />
            <Text dir={dir} variant="caption">
              {s["study.form.recall.note"]}
            </Text>
          </View>
        ) : null}
        <View style={{ gap: 14 }}>
          <Heading dir={dir}>{s["study.form.srbai.lead"]}</Heading>
          {SRBAI_ITEMS.map((key, index) => (
            <ScaleItem
              key={key}
              dir={dir}
              language={language}
              s={s}
              label={s[key]}
              scale={AGREE}
              value={answers.srbai[index] ?? null}
              onChange={(value) => setAnswers((prev) => ({ ...prev, srbai: setAt(prev.srbai, index, value) }))}
            />
          ))}
        </View>
        <View style={{ gap: 14 }}>
          <Heading dir={dir}>{s["study.form.autonomy.lead"]}</Heading>
          {AUTONOMY_ITEMS.map((key, index) => (
            <ScaleItem
              key={key}
              dir={dir}
              language={language}
              s={s}
              label={s[key]}
              scale={TRUE}
              value={answers.autonomy[index] ?? null}
              onChange={(value) => setAnswers((prev) => ({ ...prev, autonomy: setAt(prev.autonomy, index, value) }))}
            />
          ))}
        </View>
        <View style={{ gap: 14 }}>
          <Heading dir={dir}>{s["study.form.guilt.lead"]}</Heading>
          {GUILT_ITEMS.map((key, index) => (
            <ScaleItem
              key={key}
              dir={dir}
              language={language}
              s={s}
              label={s[key]}
              scale={MUCH}
              value={answers.guilt[index] ?? null}
              onChange={(value) => setAnswers((prev) => ({ ...prev, guilt: setAt(prev.guilt, index, value) }))}
            />
          ))}
        </View>
        <View style={{ gap: 14 }}>
          <Heading dir={dir}>{s["study.form.rules.lead"]}</Heading>
          {RULE_ITEMS.map((item, index) => {
            // The right answer is not always first.
            const options = index % 2 === 0 ? [true, false] : [false, true];
            const question = t(item.question);
            return (
              <View key={item.question} style={{ gap: 6 }}>
                <ItemText dir={dir}>{question}</ItemText>
                <View style={{ gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel={question}>
                  {options.map((right) => (
                    <MirroredRow key={String(right)} dir={dir}>
                      <ChoiceChip
                        label={t(right ? item.right : item.wrong)}
                        selected={answers.rules[index] === right}
                        onPress={() =>
                          setAnswers((prev) => ({
                            ...prev,
                            rules: setAt(prev.rules, index, prev.rules[index] === right ? null : right),
                          }))
                        }
                      />
                    </MirroredRow>
                  ))}
                </View>
              </View>
            );
          })}
        </View>
      </OverlayBody>
      <OverlayFooter dir={dir}>
        <Button dir={dir} variant="ghost" onPress={onClose} label={s["study.form.notNow"]} />
        <Button dir={dir} onPress={submit} label={s["study.form.submit"]} testID="study-form-submit" />
      </OverlayFooter>
    </ResponsiveSheet>
  );
}

/** The last date a wave's form is open. */
export function waveClosesOn(enrolledOn: LocalDate, wave: QuestionnaireWave): LocalDate {
  return addDays(enrolledOn, wave + QUESTIONNAIRE_OPEN_DAYS - 1);
}

/**
 * Home's card for an open questionnaire wave, shown only to a study participant (9.4). "Answer"
 * opens the sheet; "Skip this questionnaire" records the wave as skipped. Each is one tap.
 */
export function StudyFormCard({
  db,
  language,
  s,
  today,
  cutoff,
}: {
  db: DatabaseExecutor;
  language: Language;
  s: UIStrings;
  today: LocalDate;
  cutoff: string;
}) {
  const dir: Dir = language === "ar" ? "rtl" : "ltr";
  const [due, setDue] = useState<{ wave: QuestionnaireWave; closes: LocalDate } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<QuestionnaireSaveResult | "skipped" | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([readStudyState(db), readStoredForms(db)])
      .then(([state, forms]) => {
        const wave = openWave(state, today, forms);
        if (live) setDue(state && wave !== null ? { wave, closes: waveClosesOn(state.enrolledOn, wave) } : null);
      })
      .catch((error: unknown) => console.warn("[Study] Questionnaire state failed to load:", error));
    return () => {
      live = false;
    };
  }, [db, today]);

  const save = async (answers: QuestionnaireAnswers | null) => {
    if (!due) return;
    setBusy(true);
    try {
      const outcome = await saveQuestionnaire(db, due.wave, answers, { language });
      setSheet(false);
      setResult(answers === null ? "skipped" : outcome);
    } catch (error) {
      console.warn("[Study] Questionnaire save failed:", error);
    } finally {
      setBusy(false);
    }
  };

  if (!due) return null;
  if (result) {
    if (result === "skipped") return null;
    return (
      <Card elevation="low" className="mt-4 p-5" accessibilityLiveRegion="polite" testID="study-form-done">
        <Text dir={dir} variant="body-sm">
          {s[`study.form.${result}`]}
        </Text>
      </Card>
    );
  }
  return (
    <Card elevation="low" className="mt-4 p-5" testID="study-form-card">
      <View style={{ gap: 10 }}>
        <Heading dir={dir}>{s["study.form.card.title"]}</Heading>
        <Text dir={dir} variant="body-sm">
          {renderCopy("study.form.card.body", { date: formatShortDate(due.closes, language) }, { language }) ?? ""}
        </Text>
        <MirroredRow dir={dir} className="flex-wrap gap-2">
          <Button dir={dir} disabled={busy} onPress={() => setSheet(true)} label={s["study.form.answer"]} />
          <Button
            dir={dir}
            variant="outline"
            className="border border-warm-300 dark:border-neutral-700"
            disabled={busy}
            onPress={() => void save(null)}
            label={s["study.form.skip"]}
          />
        </MirroredRow>
      </View>
      <StudyFormSheet
        open={sheet}
        wave={due.wave}
        language={language}
        s={s}
        cutoff={cutoff}
        onClose={() => setSheet(false)}
        onSubmit={(answers) => void save(answers)}
      />
    </Card>
  );
}
