import { NativeModules } from "react-native";
import type { LaterPlatform } from "@/lib/notifications/later-platform";

export type { LaterPlatform } from "@/lib/notifications/later-platform";

/** HafizWidgetModule.kt's Later methods. Missing on a native build before WP-27. */
type LaterModule = {
  setLaterOffer?: (json: string | null, readAt: number) => Promise<void>;
  readLaterLog?: () => Promise<string>;
  ackLaterLog?: (logIds: string[]) => Promise<void>;
  setNotificationDayCoverage?: (date: string, until: number, allowMakeUp: boolean) => Promise<void>;
};

const native = NativeModules.HafizWidget as LaterModule | undefined;

export const laterPlatform: LaterPlatform =
  native?.setLaterOffer && native.readLaterLog && native.ackLaterLog && native.setNotificationDayCoverage
    ? {
        supported: true,
        setOffer: (json, readAt) => native.setLaterOffer!(json, readAt),
        readLog: () => native.readLaterLog!(),
        ackLog: (logIds) => native.ackLaterLog!([...logIds]),
        setDayCoverage: (date, until, allowMakeUp) => native.setNotificationDayCoverage!(date, until, allowMakeUp),
      }
    : {
        supported: false,
        setOffer: async () => undefined,
        readLog: async () => "[]",
        ackLog: async () => undefined,
        setDayCoverage: async () => undefined,
      };
