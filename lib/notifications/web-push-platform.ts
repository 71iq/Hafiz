import type { WebPushPlatform } from "@/lib/notifications/web-push";

/**
 * WP-29: the browser's Push API. Android and iOS plan local notifications instead (3.15), so here
 * nothing is supported and nothing is subscribed. The browser version is web-push-platform.web.ts.
 */
export const webPushPlatform: WebPushPlatform = {
  supported: () => false,
  permission: () => "unsupported",
  subscribe: async () => ({ ok: false, reason: "failed" }),
  current: async () => null,
  unsubscribe: async () => {},
  onOpenRequest: () => () => {},
};
