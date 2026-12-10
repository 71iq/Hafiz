import type { LaterPlatform } from "@/lib/notifications/platform-types";

/**
 * Engagement 2.8.1, D-40: the native Later (HafizLaterReceiver) exists on Android only. Elsewhere the
 * notification action and Home's Later run in JavaScript, and nothing native holds an offer, a log
 * or a presentation gate.
 */
export const laterPlatform: LaterPlatform = {
  supported: false,
  setOffer: async () => undefined,
  readLog: async () => "[]",
  ackLog: async () => undefined,
  setDayCoverage: async () => undefined,
};
