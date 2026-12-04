import { useCallback, useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import type { ReliabilityIssue } from "@/lib/engagement/reliability";
import { dismissReliabilityCard, loadReliabilityIssue, openReliabilityFix } from "@/lib/engagement/reliability-load";
import type { UIStringKey, UIStrings } from "@/lib/i18n/strings";

type Props = {
  issue: ReliabilityIssue | null;
  onDismiss: () => void;
  language: "en" | "ar";
  s: UIStrings;
};

const OUTLINE_BORDER = "border border-warm-300 dark:border-neutral-700";

const BODY: Readonly<Record<ReliabilityIssue, UIStringKey>> = {
  blocked: "home.reliable.blocked",
  battery: "home.reliable.battery",
  stopped: "home.reliable.stopped",
  late: "home.reliable.late",
  exact: "home.reliable.exact",
};

/**
 * Engagement 3.13 (REMIND-09): the card's reason for today, or null. Home owns it, so Zayt can stay
 * off Home while the card shows (5.7, D-56). It looks again when Hafiz returns from system settings,
 * and Dismiss keeps the card away for 30 days. Null `today` (the habit not loaded) reads nothing.
 */
export function useReliabilityIssue(
  db: AppDatabase,
  today: string | null,
): Readonly<{ issue: ReliabilityIssue | null; dismiss: () => void }> {
  const [loaded, setLoaded] = useState<Readonly<{ today: string; issue: ReliabilityIssue | null }> | null>(null);

  const load = useCallback(() => {
    if (today === null) return () => undefined;
    let live = true;
    loadReliabilityIssue(db, today)
      .then((issue) => {
        if (live) setLoaded({ today, issue });
      })
      .catch((error) => console.warn("[Reminders] The reliability card failed to load:", error));
    return () => {
      live = false;
    };
  }, [db, today]);

  useEffect(() => {
    let cancel = load();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      cancel();
      cancel = load();
    });
    return () => {
      cancel();
      subscription.remove();
    };
  }, [load]);

  const dismiss = useCallback(() => {
    if (today === null) return;
    setLoaded({ today, issue: null });
    dismissReliabilityCard(db, today).catch((error) => console.warn("[Reminders] Could not dismiss the card:", error));
  }, [db, today]);

  // A reading from another date is not today's.
  return { issue: loaded && loaded.today === today ? loaded.issue : null, dismiss };
}

/**
 * Engagement 3.13 (REMIND-09): when reminders are on but may not arrive, because notifications are
 * off, Android limits Hafiz in the background, something keeps stopping Hafiz, or recent reminders
 * came late, Home says so once in the plain voice with a way to fix it.
 */
export function ReliabilityCard({ issue, onDismiss, language, s }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  if (!issue) return null;

  return (
    <Card elevation="low" className="mt-4 p-5" accessibilityLiveRegion="polite" testID="reliability-card">
      <View style={{ gap: 12 }}>
        <Text
          dir={dir}
          style={{ fontFamily: "Manrope_600SemiBold", fontSize: 15, lineHeight: 22 }}
          className="text-charcoal dark:text-neutral-200"
          accessibilityRole="header"
        >
          {s["home.reliable.title"]}
        </Text>
        <Text dir={dir} variant="body-sm">
          {s[BODY[issue]]}
        </Text>
        <View style={{ gap: 8 }}>
          <Button
            dir={dir}
            variant="outline"
            className={OUTLINE_BORDER}
            onPress={() => {
              openReliabilityFix(issue).catch((error) => console.warn("[Reminders] Could not open settings:", error));
            }}
            label={s["home.reliable.open"]}
          />
          <Button dir={dir} variant="ghost" onPress={onDismiss} label={s.habitDismiss} />
        </View>
      </View>
    </Card>
  );
}
