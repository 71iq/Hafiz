import { useEffect, useState } from "react";
import { View } from "react-native";
import { ZaytStill } from "@/components/habit/ZaytAnimation";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Switch } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import { deleteUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { logEngagement } from "@/lib/engagement/log";
import { HABIT_SETTING_KEYS, ZAYT_SOUNDS_KEY, ZAYT_TALKS_KEY } from "@/lib/habit/settings";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import type { UIStrings } from "@/lib/i18n/strings";
import { useZaytSettings } from "@/lib/zayt/presentation";
import { zaytSoundSupported } from "@/lib/zayt/reward-sound";

export function ZaytSettingsSection({ db, language, s }: { db: AppDatabase; language: "en" | "ar"; s: UIStrings }) {
  const saved = useZaytSettings(db);
  const [pending, setPending] = useState<{ key: string; value: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [writing, setWriting] = useState(false);
  useEffect(() => {
    if (!pending || !saved || writing) return;
    const stored = pending.key === HABIT_SETTING_KEYS.hideZayt ? saved.showZayt :
      pending.key === ZAYT_TALKS_KEY ? saved.zaytTalks : saved.zaytSounds;
    if (stored === pending.value) setPending(null);
  }, [pending, saved, writing]);
  if (!saved) return null;
  const dir = language === "ar" ? "rtl" : "ltr";
  const showKey = HABIT_SETTING_KEYS.hideZayt;
  const value = (key: string, stored: boolean) => (pending?.key === key ? pending.value : stored);
  const shown = value(showKey, saved.showZayt);
  const change = async (key: string, next: boolean) => {
    setWriting(true);
    setPending({ key, value: next });
    setFailed(false);
    try {
      if (key === showKey) {
        if (next) await deleteUserSetting(db, key);
        else {
          await writeUserSetting(db, key, "true");
          await logEngagement(db, { kind: "opt_out", key: "show_zayt" }).catch(console.warn);
        }
      } else {
        await writeUserSetting(db, key, String(next));
        // M-09: turning off the voice or the sounds is an opt-out signal, kept on this device.
        const optOut = key === ZAYT_TALKS_KEY ? "zayt_talks" : key === ZAYT_SOUNDS_KEY ? "zayt_sounds" : null;
        if (!next && optOut) await logEngagement(db, { kind: "opt_out", key: optOut }).catch(console.warn);
      }
      emitHabitChanged();
    } catch {
      setPending(null);
      setFailed(true);
    } finally {
      setWriting(false);
    }
  };
  const row = (key: string, title: string, hint: string, active: boolean) => (
    <MirroredRow dir={dir} className="items-center justify-between gap-3">
      {key === showKey && shown && <ZaytStill tier="S" height={40} />}
      <View className="flex-1">
        <Text dir={dir} variant="title-sm">
          {title}
        </Text>
        <Text dir={dir} variant="caption">
          {hint}
        </Text>
      </View>
      <Switch
        accessibilityLabel={title}
        value={active}
        disabled={writing}
        onValueChange={(next) => void change(key, next)}
      />
    </MirroredRow>
  );
  return (
    <Card elevation="low" className="gap-4 p-5">
      {row(showKey, s.habitSettingsZayt, s["set.zayt.hint"], shown)}
      {shown &&
        row(ZAYT_TALKS_KEY, s["set.zayt.talks"], s["set.zayt.talksHint"], value(ZAYT_TALKS_KEY, saved.zaytTalks))}
      {shown &&
        zaytSoundSupported &&
        row(ZAYT_SOUNDS_KEY, s["set.zayt.sounds"], s["set.zayt.soundsHint"], value(ZAYT_SOUNDS_KEY, saved.zaytSounds))}
      {failed && (
        <Text dir={dir} accessibilityRole="alert">
          {s.onboardingSaveFailed}
        </Text>
      )}
    </Card>
  );
}
