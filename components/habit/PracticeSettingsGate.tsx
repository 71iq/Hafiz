import { useCallback, useRef, useState, type ReactNode, type Ref } from "react";
import { AppState, Platform, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { useDatabase } from "@/lib/database/provider";
import { confirmDeviceCredential, readSettingsLock, writeSettingsLock } from "@/lib/engagement/settings-lock";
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
      const refresh = (relock: boolean) => {
        const request = ++read;
        if (relock) {
          visit.current++;
          requesting.current = false;
          setBusy(false);
          setStatus("loading");
          setUnavailable(false);
        }
        void Promise.all([readSettingsLock(db), configure ? readHabitSettings(db) : null])
          .then(([locked, settings]) => {
            if (request !== read) return;
            setChild(settings?.profile === "child");
            setStatus((previous) => (!locked ? "open" : !relock && previous === "granted" ? "granted" : "locked"));
          })
          .catch(() => {
            if (request === read) setStatus("failed");
          });
      };
      retry.current = () => refresh(true);
      refresh(true);
      const unsubscribe = subscribeHabitChanged(() => refresh(false));
      const restored = subscribeSyncCompleted((result) => {
        if (result.accountRestored || result.localDataReplaced) refresh(true);
      });
      const app = AppState.addEventListener("change", (state) => {
        if (state === "active") refresh(false);
        else setStatus((previous) => (previous === "granted" ? "locked" : previous));
      });
      return () => {
        visit.current++;
        read++;
        requesting.current = false;
        setBusy(false);
        setStatus("loading");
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
      if (AppState.currentState !== "active") return;
      if (change !== undefined) await writeSettingsLock(db, change);
      if (current !== visit.current || AppState.currentState !== "active") return;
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
