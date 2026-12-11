import type { AppDatabase } from "@/lib/database/types";
import type { ThemeMode, ThemePalette } from "@/lib/settings/theme-palettes";
import type { WidgetPlacement } from "@/lib/widget/platform-types";

export type WidgetPublishOptions = Readonly<{
  language: "en" | "ar";
  themeMode: ThemeMode;
  effectiveTheme: ThemePalette;
}>;

export type WidgetPublishResult =
  | Readonly<{ status: "unsupported" }>
  | Readonly<{ status: "waiting" }>
  | Readonly<{ status: "published"; placement: WidgetPlacement }>
  | Readonly<{ status: "failed" }>;

const UNSUPPORTED: WidgetPublishResult = { status: "unsupported" };

/** Web has no home-screen widget; avoid bundling Android widget timeline/copy builders on web. */
export async function publishWidgetInBackground(_db: AppDatabase): Promise<WidgetPublishResult> {
  return UNSUPPORTED;
}

export function setWidgetPublishOptions(_options: WidgetPublishOptions): void {}

export async function publishWidget(_db: AppDatabase, _celebration?: AbortSignal): Promise<WidgetPublishResult> {
  return UNSUPPORTED;
}

export function requestWidgetRefresh(): void {}

export function subscribeWidgetRefresh(_listener: () => void): () => void {
  return () => {};
}
