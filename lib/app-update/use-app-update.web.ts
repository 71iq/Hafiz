import type { UpdateView } from "./download-plan";

const NONE_VIEW: UpdateView = { kind: "none" };
const NOOP = () => {};

// Web does not run Android APK downloads or install lifecycle.
export function useAppUpdateView(): { view: UpdateView; checkAgain: () => void } {
  return { view: NONE_VIEW, checkAgain: NOOP };
}

export function useAppUpdateLifecycle(_options: {
  autoDownload: boolean;
  settingsLoaded: boolean;
  readyNotice: unknown;
}): void {}
