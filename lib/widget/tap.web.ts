import type { WidgetTap } from "@/lib/widget/types";

/** Web has no home-screen widget; avoid bundling native widget tap routing on web. */
export function parseWidgetTapPath(_path: string): WidgetTap | null {
  return null;
}

export function peekPendingWidgetTap(): WidgetTap | null {
  return null;
}

export function consumePendingWidgetTap(): WidgetTap | null {
  return null;
}

export function redirectWidgetTapPath(_path: string, _initial: boolean): string | null | undefined {
  return undefined;
}

export function resetWidgetTapsForTests(): void {}

export function takeLaunchWidgetTap(_url: string | null): void {}

export function useWidgetTaps(): void {}
