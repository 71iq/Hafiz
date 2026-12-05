import type { WebPushSubscription } from "@/lib/notifications/web-push";

/**
 * WP-29: the browser's Push API. Android and iOS plan local notifications instead (3.15), so here
 * nothing is supported and nothing is subscribed. The browser version is web-push-platform.web.ts.
 */
export type WebPushPermission = "granted" | "denied" | "default" | "unsupported";

export type WebPushPlatform = Readonly<{
  supported: () => boolean;
  permission: () => WebPushPermission;
  /** Asks for permission when needed, then subscribes with the server's public key. */
  subscribe: (
    vapidPublicKey: string,
  ) => Promise<{ ok: true; subscription: WebPushSubscription } | { ok: false; reason: "denied" | "failed" }>;
  /** The browser's current subscription, or null when there is none. */
  current: () => Promise<WebPushSubscription | null>;
  unsubscribe: () => Promise<void>;
  /**
   * Calls `open` with the path a tapped push asks an open tab to show, and `done` to call once it is
   * acted on, which tells the service worker to drop it (GR2-03). Returns the unsubscribe.
   */
  onOpenRequest: (open: (path: string, done?: () => void) => void) => () => void;
}>;

export const webPushPlatform: WebPushPlatform = {
  supported: () => false,
  permission: () => "unsupported",
  subscribe: async () => ({ ok: false, reason: "failed" }),
  current: async () => null,
  unsubscribe: async () => {},
  onOpenRequest: () => () => {},
};
