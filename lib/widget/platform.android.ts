import { NativeEventEmitter, NativeModules, type NativeModule } from "react-native";
import {
  UNSUPPORTED_WIDGET_PLATFORM,
  type WidgetKind,
  type WidgetPlacement,
  type WidgetPlatform,
} from "@/lib/widget/platform-types";

/**
 * The HafizWidget module in android/app (HafizWidgetModule.kt), a legacy React Native module that the
 * new architecture's interop layer exposes. Every method runs on the widget's own native executor.
 */
type HafizWidgetModule = NativeModule & {
  publishTimeline: (json: string) => Promise<WidgetPlacement>;
  publishCelebration?: (json: string) => Promise<WidgetPlacement>;
  /** Engagement 4.10: both timelines in one render. Missing on a native build before the page widget. */
  publishWithPage?: (json: string, pageJson: string | null, celebrate: boolean) => Promise<WidgetPlacement>;
  clearTimeline: () => Promise<void>;
  /** Missing on a native build before the v3 widget, which JS never runs against. */
  refreshNow?: () => Promise<void>;
  getPlacement: () => Promise<WidgetPlacement>;
  canRequestPin: () => Promise<boolean>;
  requestPin: (kind: WidgetKind) => Promise<boolean>;
};

const PLACEMENT_EVENT = "HafizWidgetPlacement";

const native = NativeModules.HafizWidget as HafizWidgetModule | undefined;
if (!native) console.warn("[Widget] The HafizWidget native module is missing, so the widget is off.");

const emitter = native ? new NativeEventEmitter(native) : null;

export const widgetPlatform: WidgetPlatform = native
  ? {
      supported: true,
      publish: (json, celebrate, pageJson = null) => {
        if (native.publishWithPage) return native.publishWithPage(json, pageJson, Boolean(celebrate));
        return celebrate && native.publishCelebration ? native.publishCelebration(json) : native.publishTimeline(json);
      },
      clear: () => native.clearTimeline(),
      refreshNow: () => (native.refreshNow ? native.refreshNow() : Promise.resolve()),
      getPlacement: () => native.getPlacement(),
      canRequestPin: () => native.canRequestPin(),
      requestPin: (kind) => native.requestPin(kind),
      subscribePlacement: (listener) => {
        const subscription = emitter!.addListener(PLACEMENT_EVENT, () => listener());
        return () => subscription.remove();
      },
    }
  : UNSUPPORTED_WIDGET_PLATFORM;
