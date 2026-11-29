import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Platform } from "react-native";

// The bars stay mounted for their exit animations. Pointer events alone leave their children tabbable.
export const hiddenChromeProps = Platform.OS === "web"
  ? { inert: true, dataSet: { readerChrome: "hidden" } }
  : undefined;

type ChromeState = {
  visible: boolean;
  immersive: boolean;
};

type ChromeActions = {
  setVisible: Dispatch<SetStateAction<boolean>>;
  setImmersive: Dispatch<SetStateAction<boolean>>;
  markActivity: () => void;
};

type ChromeContextType = ChromeState & ChromeActions;

const noop = () => {};
const ChromeStateContext = createContext<ChromeState>({ visible: true, immersive: false });
const ChromeActionsContext = createContext<ChromeActions>({
  setVisible: noop,
  setImmersive: noop,
  markActivity: noop,
});

/** Chrome state and actions. Re-renders whenever the bar shows or hides. */
export function useChrome(): ChromeContextType {
  const state = useContext(ChromeStateContext);
  const actions = useContext(ChromeActionsContext);
  return useMemo(() => ({ ...state, ...actions }), [state, actions]);
}

/**
 * Stable chrome actions only. Word tokens use this: the bar hides and shows on every change of
 * scroll direction, and subscribing hundreds of tokens to that state re-rendered a whole page.
 */
export function useChromeActions(): ChromeActions {
  return useContext(ChromeActionsContext);
}

/** Provider for in-app chrome (top header + bottom tab bar) visibility. */
export function ChromeProvider({ children }: { children: React.ReactNode }) {
  const [visible, setVisible] = useState(true);
  const [immersive, setImmersive] = useState(false);
  const immersiveRef = useRef(immersive);
  immersiveRef.current = immersive;

  const markActivity = useCallback(() => {
    if (immersiveRef.current) return;
    setVisible(true);
  }, []);

  const state = useMemo(() => ({ visible, immersive }), [visible, immersive]);
  const actions = useMemo(() => ({ setVisible, setImmersive, markActivity }), [markActivity]);

  return (
    <ChromeActionsContext.Provider value={actions}>
      <ChromeStateContext.Provider value={state}>{children}</ChromeStateContext.Provider>
    </ChromeActionsContext.Provider>
  );
}

// PHONE-2 G5: how far the floating bottom bar's top sits above the screen's bottom edge, in dp, or 0
// while no bottom bar is shown. The bar measures itself; ScreenScrollView's clearTabBar reads it.
let tabBarClearance = 0;
const clearanceListeners = new Set<() => void>();

export function setTabBarClearance(value: number) {
  if (value === tabBarClearance) return;
  tabBarClearance = value;
  for (const listener of clearanceListeners) listener();
}

function subscribeTabBarClearance(listener: () => void) {
  clearanceListeners.add(listener);
  return () => {
    clearanceListeners.delete(listener);
  };
}

const readTabBarClearance = () => tabBarClearance;

export function useTabBarClearance(): number {
  return useSyncExternalStore(subscribeTabBarClearance, readTabBarClearance, readTabBarClearance);
}
