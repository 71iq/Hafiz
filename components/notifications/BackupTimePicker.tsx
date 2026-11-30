import { useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { ReminderTimeStepper } from "@/components/notifications/SittingChips";
import type { UIStrings } from "@/lib/i18n/strings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";

export function BackupTimePicker({
  initialMinutes,
  off,
  onSave,
  language,
  s,
  isDark,
}: {
  off?: boolean;
  initialMinutes: number;
  onSave: (value: number | "off") => Promise<void>;
  language: "ar" | "en";
  s: UIStrings;
  isDark: boolean;
}) {
  const [minutes, setMinutes] = useState(initialMinutes);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const dir = language === "ar" ? "rtl" : "ltr";
  const save = async (value: number | "off") => {
    setBusy(true);
    setError(false);
    try {
      await onSave(value);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View className="gap-3">
      <Text variant="title-sm" dir={dir}>
        {s["later.backup.title"]}
      </Text>
      <Text variant="body-sm" dir={dir}>
        {off ? s["later.backup.off"] : s["later.backup.hint"]}
      </Text>
      <ReminderTimeStepper
        value={formatClockMinutesForDisplay(minutes, language)}
        decreaseLabel={s.notifClockEarlier}
        increaseLabel={s.notifClockLater}
        onDecrease={() => setMinutes(Math.max(0, minutes - 15))}
        onIncrease={() => setMinutes(Math.min(1439, minutes + 15))}
        canDecrease={!busy && minutes > 0}
        canIncrease={!busy && minutes < 1439}
        iconColor={isDark ? "#2dd4bf" : "#0d9488"}
      />
      <Button
        variant="outline"
        dir={dir}
        label={s["later.backup.save"]}
        disabled={busy}
        onPress={() => void save(minutes)}
        className="border border-warm-300 dark:border-neutral-700"
      />
      <Button
        variant="ghost"
        dir={dir}
        label={s["later.backup.none"]}
        disabled={busy}
        onPress={() => void save("off")}
      />
      {error && (
        <Text accessibilityRole="alert" dir={dir}>
          {s.onboardingSaveFailed}
        </Text>
      )}
    </View>
  );
}
