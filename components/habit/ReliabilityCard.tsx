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
  db: AppDatabase;
  /** Today's local date, so the card looks again on a new day. */
  today: string;
  language: "en" | "ar";
  s: UIStrings;
};

const OUTLINE_BORDER = "border border-warm-300 dark:border-neutral-700";

const BODY: Readonly<Record<ReliabilityIssue, UIStringKey>> = {
  blocked: "home.reliable.blocked",
  battery: "home.reliable.battery",
  late: "home.reliable.late",
  exact: "home.reliable.exact",
};

/**
 * Engagement 3.13 (REMIND-09): when reminders are on but may not arrive, because notifications are
 * off, Android limits Hafiz in the background, or recent reminders came late, Home says so once in
 * the plain voice with a way to fix it. It looks again when Hafiz returns from system settings, and
 * Dismiss keeps it away for 30 days.
 */
export function ReliabilityCard({ db, today, language, s }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const [issue, setIssue] = useState<ReliabilityIssue | null>(null);

  const load = useCallback(() => {
    let live = true;
    loadReliabilityIssue(db, today)
      .then((next) => {
        if (live) setIssue(next);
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

  if (!issue) return null;

  const dismiss = () => {
    setIssue(null);
    dismissReliabilityCard(db, today).catch((error) => console.warn("[Reminders] Could not dismiss the card:", error));
  };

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
          <Button dir={dir} variant="ghost" onPress={dismiss} label={s.habitDismiss} />
        </View>
      </View>
    </Card>
  );
}
