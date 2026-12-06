import { NativeModules } from "react-native";
import { bucketOf, type ReliabilitySignals } from "@/lib/engagement/reliability";

/** The HafizWidget module's reliability methods (HafizWidgetModule.kt). Missing on an older native build. */
type ReliabilityModule = {
  reliability?: () => Promise<{
    notificationsEnabled: boolean;
    exactAlarms: boolean;
    backgroundRestricted: boolean;
    standbyBucket: number | null;
    sdk: number;
    stoppedAt?: unknown;
  }>;
  openExactAlarmSettings?: () => Promise<boolean>;
};

const native = NativeModules.HafizWidget as ReliabilityModule | undefined;

/** Engagement 3.13: the reliability signals, or null when the native build has no such method. */
export async function readReliability(): Promise<ReliabilitySignals | null> {
  if (!native?.reliability) return null;
  const raw = await native.reliability();
  return {
    notificationsEnabled: raw.notificationsEnabled !== false,
    exactAlarms: raw.exactAlarms !== false,
    backgroundRestricted: raw.backgroundRestricted === true,
    standbyBucket: bucketOf(raw.standbyBucket),
    sdk: typeof raw.sdk === "number" ? raw.sdk : 0,
    stoppedAt: Array.isArray(raw.stoppedAt)
      ? raw.stoppedAt.filter((at): at is number => typeof at === "number" && Number.isFinite(at))
      : [],
  };
}

/** Opens Android's "Alarms and reminders" page for Hafiz. False where it does not exist. */
export async function openExactAlarmSettings(): Promise<boolean> {
  if (!native?.openExactAlarmSettings) return false;
  return native.openExactAlarmSettings();
}
