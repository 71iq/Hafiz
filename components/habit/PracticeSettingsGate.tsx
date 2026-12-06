import { useCallback, useRef, useState, type ReactNode, type Ref } from "react";
import { AppState, Platform, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { useDatabase } from "@/lib/database/provider";
import {
  confirmDeviceCredential,
  endSettingsGrant,
  enterSettingsGate,
  grantSettings,
  leaveSettingsGate,
  readSettingsLock,
  settingsGrantActive,
  writeSettingsLock,
} from "@/lib/engagement/settings-lock";
import { readHabitSettings } from "@/lib/habit/settings";
import { emitHabitChanged, subscribeHabitChanged } from "@/lib/habit/use-habit-overview";
import { subscribeSyncCompleted } from "@/lib/sync/events";
import { useStrings } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";

type Props = { children: ReactNode; configure?: boolean; lockedRef?: Ref<View>; onLockedLayout?: () => void };

export function PracticeSettingsGate(props: Props) {
  if (Platform.OS === "web") return <>{props.children}</>;
  return <NativeGate {...props} />;
}

function NativeGate({ children, configure = false, lockedRef, onLockedLayout }: Props) {
  const db = useDatabase();
  const s = useStrings();
  const { isRTL } = useSettings();
  const dir = isRTL ? "rtl" : "ltr";
  const [status, setStatus] = useState<"loading" | "open" | "locked" | "granted" | "failed">("loading");
  const [child, setChild] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const retry = useRef<() => void>(() => {});
  const visit = useRef(0);
  const requesting = useRef(false);

  useFocusEffect(
    useCallback(() => {
      let read = 0;
      // A grant from another gated screen carries over; otherwise a locked block stays locked.
      const refresh = () => {
        const request = ++read;
        void Promise.all([readSettingsLock(db), configure ? readHabitSettings(db) : null])
          .then(([locked, settings]) => {
            if (request !== read) return;
            setChild(settings?.profile === "child");
            setStatus(!locked ? "open" : settingsGrantActive() ? "granted" : "locked");
          })
          .catch(() => {
            if (request === read) setStatus("failed");
          });
      };
      // Drops a prompt in flight and this screen's unlock, without hiding a block that was open.
      const relock = () => {
        visit.current++;
        requesting.current = false;
        setBusy(false);
        setUnavailable(false);
        setStatus((previous) => (previous === "granted" ? "locked" : previous));
      };
      enterSettingsGate();
      relock();
      retry.current = () => {
        setStatus("loading");
        refresh();
      };
      refresh();
      const unsubscribe = subscribeHabitChanged(refresh);
      const restored = subscribeSyncCompleted((result) => {
        if (!result.accountRestored && !result.localDataReplaced) return;
        endSettingsGrant();
        relock();
        refresh();
      });
      const app = AppState.addEventListener("change", (state) => {
        if (state === "active") return refresh();
        endSettingsGrant();
        setStatus((previous) => (previous === "granted" ? "locked" : previous));
      });
      return () => {
        read++;
        relock();
        leaveSettingsGate();
        unsubscribe();
        restored();
        app.remove();
      };
    }, [configure, db]),
  );

  const authenticate = async (change?: boolean) => {
    if (requesting.current) return;
    const current = visit.current;
    requesting.current = true;
    setBusy(true);
    setUnavailable(false);
    try {
      const result = await confirmDeviceCredential(s["set.lock.unlock"], s.flashcardsCancel);
      if (current !== visit.current) return;
      if (result !== "confirmed") {
        setUnavailable(result === "unavailable");
        return;
      }
      // Android 10 and older confirm a PIN in a separate activity, so the result arrives while this
      // one is still in the background, just before it resumes. Apply it once the app is active.
      await untilActive();
      if (current !== visit.current) return;
      if (change !== undefined) await writeSettingsLock(db, change);
      if (current !== visit.current || AppState.currentState !== "active") return;
      if (change === false) endSettingsGrant();
      else grantSettings();
      setStatus(change === false ? "open" : "granted");
      if (change !== undefined) emitHabitChanged();
    } catch {
      if (current === visit.current) setUnavailable(true);
    } finally {
      if (current === visit.current) {
        requesting.current = false;
        setBusy(false);
      }
    }
  };

  if (status === "loading") return null;
  if (status === "failed" || status === "locked") {
    return (
      <View ref={lockedRef} onLayout={onLockedLayout} collapsable={false}>
        <Card className="gap-3 p-5">
          <Text variant="title-sm" dir={dir}>
            {status === "failed" ? s["set.lock.failed"] : s["set.lock.scope"]}
          </Text>
          {unavailable && (
            <Text accessibilityRole="alert" dir={dir}>
              {s["set.lock.unavailable"]}
            </Text>
          )}
          <Button
            dir={dir}
            disabled={busy}
            label={status === "failed" ? s.setupRetry : s["set.lock.unlock"]}
            onPress={() => (status === "failed" ? retry.current() : void authenticate())}
          />
        </Card>
      </View>
    );
  }
  return (
    <>
      {configure && (child || status === "granted") && (
        <View className="gap-2 py-3">
          <Button
            dir={dir}
            variant="outline"
            disabled={busy}
            label={status === "granted" ? s["set.lock.disable"] : s["set.lock"]}
            onPress={() => void authenticate(status !== "granted")}
          />
          <Text dir={dir} variant="caption">
            {s["set.lock.note"]}
          </Text>
          {unavailable && (
            <Text accessibilityRole="alert" dir={dir}>
              {s["set.lock.unavailable"]}
            </Text>
          )}
        </View>
      )}
      {children}
    </>
  );
}

function untilActive(): Promise<void> {
  if (AppState.currentState === "active") return Promise.resolve();
  return new Promise((resolve) => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      subscription.remove();
      resolve();
    });
  });
}
