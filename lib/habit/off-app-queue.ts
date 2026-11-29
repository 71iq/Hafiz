import { AppState } from "react-native";
import { createOffAppQueue } from "@/lib/habit/off-app";

/**
 * The app's one off-app queue (D-16). It lives outside any screen, so an entry staged on Home still
 * commits when the user moves to another tab, and it commits at once when the app leaves the
 * foreground, before the system can stop the process.
 */
export const offAppQueue = createOffAppQueue({
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  onBackground: (run) => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") run();
    });
    return () => subscription.remove();
  },
  onError: (error) => console.warn("[Habit] The off-app entry could not be saved:", error),
});
