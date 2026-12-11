import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { ZaytStill } from "@/components/habit/ZaytAnimation";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Switch } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import type { AppDatabase } from "@/lib/database/types";
import { deleteUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import { logEngagement } from "@/lib/engagement/log";
import { clearCopyPacks, refreshCopyPacks } from "@/lib/engagement/copy-packs-load";
import {
  COPY_PACKS_KEY,
  HABIT_SETTING_KEYS,
  ownChoicesOf,
  studyNarrowedToday,
  ZAYT_SOUNDS_KEY,
  ZAYT_TALKS_KEY,
} from "@/lib/habit/settings";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import type { UIStrings } from "@/lib/i18n/strings";
import { useZaytSettings } from "@/lib/zayt/presentation";
import { zaytSoundSupported } from "@/lib/zayt/reward-sound";

export function ZaytSettingsSection({ db, language, s }: { db: AppDatabase; language: "en" | "ar"; s: UIStrings }) {
  const effective = useZaytSettings(db);
  // WP-23: the switches show the person's own choices, not what a study arm narrows today.
  const saved = useMemo(
    () => (effective ? { ...effective, ...ownChoicesOf(effective) } : effective),
    [effective],
  );
  const [pending, setPending] = useState<{ key: string; value: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [writing, setWriting] = useState(false);
  const writingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!pending || !saved || writing) return;
    const stored = pending.key === HABIT_SETTING_KEYS.hideZayt ? saved.showZayt :
      pending.key === ZAYT_TALKS_KEY ? saved.zaytTalks :
      pending.key === COPY_PACKS_KEY ? saved.copyPacks : saved.zaytSounds;
    if (stored === pending.value) setPending(null);
  }, [pending, saved, writing]);
  if (!saved) return null;
  const dir = language === "ar" ? "rtl" : "ltr";
  const showKey = HABIT_SETTING_KEYS.hideZayt;
  const value = (key: string, stored: boolean) => (pending?.key === key ? pending.value : stored);
  const shown = value(showKey, saved.showZayt);
  const change = async (key: string, next: boolean) => {
    if (writingRef.current) return;
    writingRef.current = true;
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
        // D-38: off removes the downloaded lines from the pools and the device at once; on checks now.
        if (key === COPY_PACKS_KEY) {
          if (next) refreshCopyPacks(db).catch(console.warn);
          else await clearCopyPacks(db);
        }
        // M-09: turning off the voice, the sounds or new lines is an opt-out signal, kept on this device.
        const optOut =
          key === ZAYT_TALKS_KEY ? "zayt_talks" :
          key === ZAYT_SOUNDS_KEY ? "zayt_sounds" :
          key === COPY_PACKS_KEY ? "copy_packs" : null;
        if (!next && optOut) await logEngagement(db, { kind: "opt_out", key: optOut }).catch(console.warn);
      }
      emitHabitChanged();
    } catch {
      if (mountedRef.current) {
        setPending(null);
        setFailed(true);
      }
    } finally {
      writingRef.current = false;
      if (mountedRef.current) setWriting(false);
    }
  };
  // WP-23: a switch that today's study arm narrows says so, once, under the switch (GR1-01).
  const narrowed = effective ? studyNarrowedToday(effective) : null;
  const studyKeeps = (key: string) =>
    !!narrowed && pending?.key !== key && ((key === ZAYT_TALKS_KEY && narrowed.zaytTalks) || (key === ZAYT_SOUNDS_KEY && narrowed.zaytSounds));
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
        {studyKeeps(key) ? (
          <Text dir={dir} variant="caption" testID={`study-today-${key}`}>
            {s["set.studyToday"]}
          </Text>
        ) : null}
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
        value(ZAYT_TALKS_KEY, saved.zaytTalks) &&
        row(COPY_PACKS_KEY, s["set.copyPacks"], s["set.copyPacksHint"], value(COPY_PACKS_KEY, saved.copyPacks))}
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
