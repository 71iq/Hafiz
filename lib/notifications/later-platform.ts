/**
 * Engagement 2.8.1, D-40: the native Later (HafizLaterReceiver) exists on Android only. Elsewhere the
 * notification action and Home's Later run in JavaScript, and nothing native holds an offer, a log
 * or a presentation gate.
 */
export type LaterPlatform = Readonly<{
  supported: boolean;
  /** Today's offer as JSON, or null for none; `readAt` is when the run read the receiver's log. */
  setOffer: (json: string | null, readAt: number) => Promise<void>;
  /** The receiver's log as JSON, oldest first. */
  readLog: () => Promise<string>;
  ackLog: (logIds: readonly string[]) => Promise<void>;
  /** Replace today's coverage on each replan. An open day has no cutoff. */
  setDayCoverage: (date: string, until: number, allowMakeUp: boolean) => Promise<void>;
}>;

export const laterPlatform: LaterPlatform = {
  supported: false,
  setOffer: async () => undefined,
  readLog: async () => "[]",
  ackLog: async () => undefined,
  setDayCoverage: async () => undefined,
};
