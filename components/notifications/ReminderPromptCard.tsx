import { useState } from "react";
import { Pressable, View } from "react-native";
import { BellRing } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { answerPermissionPrompt, type PermissionPrompt } from "@/lib/notifications/permission";
import { prayerLabel } from "@/lib/notifications/templates";
import type { ReminderAnchor } from "@/lib/notifications/types";

/**
 * The contextual permission card (5.8.2, ONB-02): says when the reminder comes before the system
 * prompt appears. Allow and Not now each count as one of the 4 prompts.
 */
export function ReminderPromptCard({
  db,
  anchor,
  body,
  prompt,
  onAnswered,
  language,
  isDark,
  s,
}: {
  db: AppDatabase;
  prompt: PermissionPrompt;
  onAnswered?: () => void | Promise<void>;
  anchor: ReminderAnchor;
  /** The session end's own ask (8.6 se.prompt.permission), in place of the reason line. */
  body?: string | null;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
}) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const accent = isDark ? "#2dd4bf" : "#0d9488";
  const [answered, setAnswered] = useState(false);
  const [failed, setFailed] = useState(false);
  const reason =
    body ??
    (anchor.kind === "prayer"
      ? interpolate(s.notifPermissionReasonPrayer, { prayer: prayerLabel(anchor.prayer, language) })
      : interpolate(s.notifPermissionReasonClock, { time: formatClockMinutesForDisplay(anchor.minutes, language) }));

  if (answered) return null;

  const answer = async (allow: boolean) => {
    setAnswered(true);
    setFailed(false);
    try {
      await answerPermissionPrompt(db, prompt, allow);
      await onAnswered?.();
    } catch (error) {
      setAnswered(false);
      setFailed(true);
      console.warn("[Reminders] Could not finish the permission request:", error);
    }
  };

  return (
    <Card elevation="low" className="px-5 py-4">
      <MirroredRow dir={dir} className="items-center gap-2">
        <BellRing size={16} color={accent} />
        <Text dir={dir} className="text-charcoal dark:text-neutral-100" style={{ fontFamily: "Manrope_700Bold", fontSize: 15 }}>
          {s.notifPromptTitle}
        </Text>
      </MirroredRow>
      <Text dir={dir} variant="body-sm" className="mt-1.5 text-warm-700 dark:text-neutral-300">
        {reason}
      </Text>
      {failed && <Text dir={dir} accessibilityRole="alert">{s.onboardingSaveFailed}</Text>}
      {/* Outline, so the session's own filled commit button stays the one primary action on screen. */}
      <View className="mt-3" style={{ gap: 6 }}>
        <Button
          variant="outline"
          dir={dir}
          className="border border-warm-300 dark:border-neutral-700"
          label={prompt.action === "settings" ? s.notifOpenSystemSettings : s.notifAllowButton}
          onPress={() => void answer(true)}
        />
        <Pressable accessibilityRole="button" onPress={() => void answer(false)} className="min-h-[44px] items-center justify-center">
          <Text className="text-warm-500 dark:text-neutral-400" style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}>
            {s.notifSkip}
          </Text>
        </Pressable>
      </View>
    </Card>
  );
}
