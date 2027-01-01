import { useEffect, useState } from "react";
import { AppState } from "react-native";

/** The app is in front. On the web AppState follows page visibility. */
export function useAppActive(): boolean {
  const [active, setActive] = useState(
    () => AppState.currentState !== "background" && AppState.currentState !== "inactive",
  );
  useEffect(() => {
    // react-native-web returns nothing when the page has no visibility API.
    const subscription: { remove: () => void } | undefined = AppState.addEventListener("change", (state) =>
      setActive(state === "active"),
    );
    return () => subscription?.remove();
  }, []);
  return active;
}
