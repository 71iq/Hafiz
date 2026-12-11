import type { AndroidRelease } from "./release";

// Web never runs Android in-app APK update checks.
export function installedAndroidVersionCode(): number | null {
  return null;
}

export function useAndroidRelease(): { update: AndroidRelease | null; checkAgain: () => void } {
  return { update: null, checkAgain: () => {} };
}

export function checkAndroidRelease(_force: boolean): Promise<AndroidRelease> {
  return Promise.reject(new Error("Android release checks are not available on web"));
}

export function resetAndroidReleaseCheck() {}
