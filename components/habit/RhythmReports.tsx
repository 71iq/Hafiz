import { useCallback, useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import type { DatabaseExecutor } from "@/lib/database/types";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { studyLastDate, type StudyState } from "@/lib/engagement/experiments";
import { formatShortDate } from "@/lib/engagement/home-card";
import type { SummaryPayload } from "@/lib/engagement/report";
import {
  enrollInStudy,
  leaveStudy,
  loadSummaryPreview,
  readStudyState,
  sendSummary,
  type SummaryPreview,
} from "@/lib/engagement/report-load";
import { localDateOf } from "@/lib/habit/dates";
import type { UIStrings } from "@/lib/i18n/strings";
import { manropeStyle } from "@/lib/ui/direction";

type Props = {
  db: DatabaseExecutor;
  language: "en" | "ar";
  s: UIStrings;
};

/** The study's consent screen lists these fields, in this order (9.4, consent version 1). */
export const STUDY_CONSENT_FIELDS = [
  "study.field.date",
  "study.field.app",
  "study.field.stage",
  "study.field.arms",
  "study.field.choices",
  "study.field.day",
  "study.field.evening",
  "study.field.counts",
  "study.field.metrics",
  "study.field.forms",
] as const;

function useCopy(language: "en" | "ar") {
  return useCallback((key: string, values: CopyValues = {}) => renderCopy(key, values, { language }), [language]);
}

function Caption({ dir, children, live }: { dir: "rtl" | "ltr"; children: string | null; live?: boolean }) {
  if (children === null) return null;
  return (
    <Text dir={dir} variant="caption" accessibilityLiveRegion={live ? "polite" : undefined}>
      {children}
    </Text>
  );
}

function Heading({ dir, children }: { dir: "rtl" | "ltr"; children: string }) {
  return (
    <Text dir={dir} accessibilityRole="header" style={manropeStyle(15, "bold", { lineHeight: 21 })} className="text-charcoal dark:text-neutral-100">
      {children}
    </Text>
  );
}

/**
 * 9.5: the opt-in summary. Nothing is sent until the person opens the values, reads them and taps
 * send; then at most once per 30 days. Never prompted by a push or any other surface.
 */
export function SummarySection({ db, language, s }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const t = useCopy(language);
  const [preview, setPreview] = useState<SummaryPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"sent" | "failed" | null>(null);

  const load = useCallback(async () => {
    const next = await loadSummaryPreview(db, { language });
    setPreview(next);
    return next;
  }, [db, language]);

  useEffect(() => {
    let live = true;
    loadSummaryPreview(db, { language })
      .then((next) => {
        if (live) setPreview(next);
      })
      .catch((error: unknown) => console.warn("[Summary] Could not build the summary:", error));
    return () => {
      live = false;
    };
  }, [db, language]);

  const send = async (payload: SummaryPayload) => {
    setBusy(true);
    setResult(null);
    try {
      const outcome = await sendSummary(db, payload);
      setResult(outcome === "sent" ? "sent" : "failed");
      if (outcome === "sent" || outcome === "too_soon") setOpen(false);
      await load();
    } catch (error) {
      console.warn("[Summary] Send failed:", error);
      setResult("failed");
    } finally {
      setBusy(false);
    }
  };

  if (!preview) return null;
  return (
    <View style={{ gap: 8 }} testID="rhythm-summary">
      <Heading dir={dir}>{s["rh.summary.title"]}</Heading>
      <Caption dir={dir}>{s["rh.summary.body"]}</Caption>
      {preview.nextDate ? (
        <Caption dir={dir}>{t("rh.summary.next", { date: formatShortDate(preview.nextDate, language) })}</Caption>
      ) : open ? (
        <View style={{ gap: 8 }}>
          <Caption dir={dir}>{s["rh.summary.values"]}</Caption>
          <View className="rounded-2xl bg-surface-low dark:bg-surface-dark-low px-3 py-3">
            <Text
              dir="ltr"
              selectable
              testID="rhythm-summary-values"
              style={{
                fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
                fontSize: 12,
                lineHeight: 17,
              }}
              className="text-charcoal dark:text-neutral-200"
            >
              {JSON.stringify(preview.payload, null, 2)}
            </Text>
          </View>
          <MirroredRow dir={dir} className="flex-wrap gap-2">
            <Button dir={dir} disabled={busy} onPress={() => void send(preview.payload)} label={s["rh.summary.send"]} />
            <Button
              dir={dir}
              variant="ghost"
              disabled={busy}
              onPress={() => setOpen(false)}
              label={s.flashcardsCancel}
            />
          </MirroredRow>
        </View>
      ) : (
        <MirroredRow dir={dir}>
          <Button
            dir={dir}
            variant="outline"
            className="border border-warm-300 dark:border-neutral-700"
            onPress={() => {
              setResult(null);
              setOpen(true);
            }}
            label={s["set.summary"]}
          />
        </MirroredRow>
      )}
      {result ? (
        <Caption dir={dir} live>
          {result === "sent" ? s["rh.summary.sent"] : s["rh.summary.failed"]}
        </Caption>
      ) : null}
    </View>
  );
}

type StudyStep = "idle" | "code" | "consent";

/**
 * 9.4: study mode, on Android phones only. An enrollment code, then a consent screen that lists
 * every field, then a daily record. Leaving deletes the records; it asks twice.
 */
export function StudySection({ db, language, s }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const t = useCopy(language);
  const [state, setState] = useState<StudyState | null | undefined>(undefined);
  const [step, setStep] = useState<StudyStep>("idle");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  useEffect(() => {
    let live = true;
    readStudyState(db)
      .then((next) => {
        if (live) setState(next);
      })
      .catch(() => {
        if (live) setState(null);
      });
    return () => {
      live = false;
    };
  }, [db]);

  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await enrollInStudy(db, typed);
      if (result.ok) {
        setState(result.state);
        setStep("idle");
        setTyped("");
      } else {
        setError(result.error === "bad_code" ? s["study.badCode"] : s["study.offline"]);
        if (result.error === "bad_code") setStep("code");
      }
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    if (!confirmLeave) {
      setConfirmLeave(true);
      return;
    }
    setBusy(true);
    try {
      const outcome = await leaveStudy(db);
      setState(outcome === "left" ? null : await readStudyState(db));
      setConfirmLeave(false);
    } finally {
      setBusy(false);
    }
  };

  if (state === undefined) return null;
  if (!state && Platform.OS !== "android") return null;
  const today = localDateOf(new Date());
  return (
    <View style={{ gap: 8 }} testID="rhythm-study">
      <Heading dir={dir}>{s["study.title"]}</Heading>
      {state ? (
        <>
          {state.leaving ? (
            <Caption dir={dir} live>
              {s["study.leaving"]}
            </Caption>
          ) : studyLastDate(state) < today ? (
            <Caption dir={dir}>{t("study.ended", { end: formatShortDate(studyLastDate(state), language) })}</Caption>
          ) : (
            <Caption dir={dir}>
              {t("study.member", {
                date: formatShortDate(state.enrolledOn, language),
                end: formatShortDate(studyLastDate(state), language),
              })}
            </Caption>
          )}
          {state.number ? <Caption dir={dir}>{t("study.number", { code: state.number })}</Caption> : null}
          <Caption dir={dir}>{s["study.leaveHint"]}</Caption>
          <MirroredRow dir={dir}>
            <Button
              dir={dir}
              variant="ghost"
              disabled={busy}
              onPress={() => void leave()}
              label={confirmLeave || state.leaving ? s["study.leaveConfirm"] : s["study.leave"]}
            />
          </MirroredRow>
        </>
      ) : step === "consent" ? (
        <View style={{ gap: 8 }} testID="study-consent">
          <Heading dir={dir}>{s["study.consent.title"]}</Heading>
          <Caption dir={dir}>{s["study.consent.body"]}</Caption>
          <Caption dir={dir}>{s["study.consent.arms"]}</Caption>
          <Caption dir={dir}>{s["study.consent.fields"]}</Caption>
          <View style={{ gap: 4 }}>
            {STUDY_CONSENT_FIELDS.map((key) => (
              <MirroredRow key={key} dir={dir} className="gap-2">
                <Text dir={dir} variant="caption" accessibilityElementsHidden importantForAccessibility="no">
                  {"•"}
                </Text>
                <View style={{ flex: 1 }}>
                  <Caption dir={dir}>{s[key]}</Caption>
                </View>
              </MirroredRow>
            ))}
          </View>
          <Caption dir={dir}>{s["study.consent.never"]}</Caption>
          <Caption dir={dir}>{s["study.consent.leave"]}</Caption>
          <MirroredRow dir={dir} className="flex-wrap gap-2">
            <Button dir={dir} disabled={busy} onPress={() => void join()} label={s["study.agree"]} />
            <Button
              dir={dir}
              variant="ghost"
              disabled={busy}
              onPress={() => {
                setStep("idle");
                setError(null);
              }}
              label={s.flashcardsCancel}
            />
          </MirroredRow>
        </View>
      ) : step === "code" ? (
        <MirroredRow dir={dir} className="items-center gap-2">
          <View style={{ flex: 1 }}>
            <Input
              dir="ltr"
              value={typed}
              onChangeText={(text) =>
                setTyped(
                  text
                    .toUpperCase()
                    .replace(/[^A-Z0-9]/g, "")
                    .slice(0, 12),
                )
              }
              placeholder={s["study.code"]}
              accessibilityLabel={s["study.code"]}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={12}
              testID="study-code-input"
            />
          </View>
          <Button
            dir={dir}
            disabled={typed.length < 8}
            onPress={() => {
              setError(null);
              setStep("consent");
            }}
            label={s["study.continue"]}
          />
        </MirroredRow>
      ) : (
        <MirroredRow dir={dir}>
          <Button
            dir={dir}
            variant="outline"
            className="border border-warm-300 dark:border-neutral-700"
            onPress={() => setStep("code")}
            label={s["study.join"]}
          />
        </MirroredRow>
      )}
      {error ? (
        <Caption dir={dir} live>
          {error}
        </Caption>
      ) : null}
    </View>
  );
}
