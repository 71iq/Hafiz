import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";
import { Platform, type View } from "react-native";
import { isReaderTapClaimed, releaseReaderTap } from "@/lib/mushaf/reader-tap-guard";

// How long after a touch drag, wheel or scroll key a scroll still counts as the reader's own,
// long enough to cover a fling's momentum.
const USER_SCROLL_INPUT_WINDOW_MS = 2500;
// Matches the ayah marker delayLongPress in MushafPage, so a press that selects an ayah never also toggles chrome.
const LONG_PRESS_MS = 300;
// Downward scrolling hides the controls only after this much travel, so small adjustments do not flicker them.
const CHROME_HIDE_SCROLL_PX = 24;
// A press that moves less than this is a tap (it clears an arrival wash); more is a scroll.
const TAP_SLOP_PX = 8;
const SCROLL_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);

type ReaderPointerEvent = {
  nativeEvent?: {
    target?: { closest?: (selector: string) => unknown } | null;
    pageX?: number;
    pageY?: number;
    clientX?: number;
    clientY?: number;
    touches?: Array<{ pageX?: number; pageY?: number }>;
    changedTouches?: Array<{ pageX?: number; pageY?: number }>;
  };
};

export type ReaderScrollEvent = {
  nativeEvent?: {
    contentOffset?: { y?: number };
  };
};

function isFromSelector(event: ReaderPointerEvent, selector: string) {
  const target = event?.nativeEvent?.target;
  return Boolean(target && typeof target.closest === "function" && target.closest(selector));
}

export function useMushafChromeGestures(params: {
  isFocused: boolean;
  chromeVisible: boolean;
  setChromeVisible: (visible: boolean | ((prev: boolean) => boolean)) => void;
  focusModeActive: boolean;
  focusModePlaying: boolean;
  focusControlsVisible: boolean;
  revealFocusControls: () => void;
  pauseFocusAutoScroll: () => void;
  windowHeight: number;
  tabMushafLabel: string;
  readerInteractionSelector: string;
  lastScrollYRef: MutableRefObject<number>;
  touchMovedRef: MutableRefObject<boolean>;
  tapRevealGuardUntilRef: MutableRefObject<number>;
  suspendFollowRef: MutableRefObject<() => void>;
  markDeliberateMovement: () => void;
  clearArrival: () => void;
}) {
  const {
    isFocused,
    chromeVisible,
    setChromeVisible,
    focusModeActive,
    focusModePlaying,
    focusControlsVisible,
    revealFocusControls,
    pauseFocusAutoScroll,
    windowHeight,
    tabMushafLabel,
    readerInteractionSelector,
    lastScrollYRef,
    touchMovedRef,
    tapRevealGuardUntilRef,
    suspendFollowRef,
    markDeliberateMovement,
    clearArrival,
  } = params;

  const readingAreaRef = useRef<View>(null);
  const touchStartRef = useRef<{ x: number; y: number; at?: number } | null>(null);
  const lastUserScrollInputRef = useRef(0);
  const downwardTravelRef = useRef(0);
  const screenTapStartRef = useRef<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (Platform.OS !== "web" || !isFocused || chromeVisible || typeof document === "undefined") return;
    // Continue from the reading area when the focused control hides, without scrolling the page.
    if (document.activeElement?.closest('[data-reader-chrome="hidden"]') && readingAreaRef.current instanceof HTMLElement) {
      readingAreaRef.current.focus({ preventScroll: true });
    }
  }, [chromeVisible, isFocused]);

  useEffect(() => {
    if (!isFocused || Platform.OS !== "web" || typeof window === "undefined") return;
    const markInput = () => {
      lastUserScrollInputRef.current = Date.now();
    };
    const markKey = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) markInput();
    };
    window.addEventListener("wheel", markInput, { passive: true });
    window.addEventListener("touchmove", markInput, { passive: true });
    window.addEventListener("keydown", markKey);
    return () => {
      window.removeEventListener("wheel", markInput);
      window.removeEventListener("touchmove", markInput);
      window.removeEventListener("keydown", markKey);
    };
  }, [isFocused]);

  const handleScrollChrome = useCallback(
    (e: ReaderScrollEvent) => {
      const y = e?.nativeEvent?.contentOffset?.y;
      if (typeof y !== "number") return;
      if (focusModeActive) {
        lastScrollYRef.current = y;
        return;
      }
      const dy = y - lastScrollYRef.current;
      const now = Date.now();
      if (Math.abs(dy) > 8 && now - lastUserScrollInputRef.current < USER_SCROLL_INPUT_WINDOW_MS) {
        suspendFollowRef.current();
      }
      if (now <= tapRevealGuardUntilRef.current || Math.abs(dy) > windowHeight) {
        lastScrollYRef.current = y;
        downwardTravelRef.current = 0;
        return;
      }
      const ownScroll = now - lastUserScrollInputRef.current < USER_SCROLL_INPUT_WINDOW_MS;
      if (ownScroll && dy !== 0) markDeliberateMovement();
      if (dy < -8) {
        downwardTravelRef.current = 0;
        setChromeVisible(true);
      } else if (dy > 0 && ownScroll) {
        downwardTravelRef.current += dy;
        if (downwardTravelRef.current >= CHROME_HIDE_SCROLL_PX) {
          downwardTravelRef.current = 0;
          setChromeVisible(false);
        }
      } else if (dy < 0) {
        downwardTravelRef.current = 0;
      }
      lastScrollYRef.current = y;
    },
    [focusModeActive, lastScrollYRef, markDeliberateMovement, setChromeVisible, suspendFollowRef, tapRevealGuardUntilRef, windowHeight],
  );

  // A short tap on empty reading space shows or hides the controls at every width.
  const toggleChromeFromReaderTap = useCallback(() => {
    if (isReaderTapClaimed()) {
      releaseReaderTap();
      return;
    }
    if (focusModeActive) {
      if (focusModePlaying && !focusControlsVisible) revealFocusControls();
      else pauseFocusAutoScroll();
      return;
    }
    tapRevealGuardUntilRef.current = Date.now() + 700;
    setChromeVisible((visible) => !visible);
  }, [
    focusControlsVisible,
    focusModeActive,
    focusModePlaying,
    pauseFocusAutoScroll,
    revealFocusControls,
    setChromeVisible,
    tapRevealGuardUntilRef,
  ]);

  const keepChromeVisibleDuringFontChange = useCallback(() => {
    if (focusModeActive) return;
    tapRevealGuardUntilRef.current = Date.now() + 1200;
    setChromeVisible(true);
  }, [focusModeActive, setChromeVisible, tapRevealGuardUntilRef]);

  const isIgnoredTarget = (event: ReaderPointerEvent) =>
    isFromSelector(event, '[data-focus-mode-controls="true"]') || isFromSelector(event, readerInteractionSelector);

  const readerTapProps =
    Platform.OS === "web"
      ? ({
          ref: readingAreaRef,
          role: "region",
          "aria-label": tabMushafLabel,
          tabIndex: -1,
          onPointerDown: (e: ReaderPointerEvent) => {
            if (isIgnoredTarget(e)) {
              touchStartRef.current = null;
              return;
            }
            touchStartRef.current = {
              x: e?.nativeEvent?.pageX ?? e?.nativeEvent?.clientX ?? 0,
              y: e?.nativeEvent?.pageY ?? e?.nativeEvent?.clientY ?? 0,
            };
            touchMovedRef.current = false;
          },
          onPointerMove: (e: ReaderPointerEvent) => {
            if (isIgnoredTarget(e)) return;
            const start = touchStartRef.current;
            if (!start) return;
            const x = e?.nativeEvent?.pageX ?? e?.nativeEvent?.clientX;
            const y = e?.nativeEvent?.pageY ?? e?.nativeEvent?.clientY;
            if (
              typeof x === "number" &&
              typeof y === "number" &&
              (Math.abs(x - start.x) > 8 || Math.abs(y - start.y) > 8)
            ) {
              touchMovedRef.current = true;
            }
          },
          onPointerUp: (e: ReaderPointerEvent) => {
            if (isIgnoredTarget(e)) {
              touchStartRef.current = null;
              return;
            }
            if (touchStartRef.current && !touchMovedRef.current) toggleChromeFromReaderTap();
            touchStartRef.current = null;
          },
        } as Record<string, unknown>)
      : ({
          onTouchStart: (e: ReaderPointerEvent) => {
            const touch = e?.nativeEvent?.touches?.[0];
            touchStartRef.current = touch ? { x: touch.pageX ?? 0, y: touch.pageY ?? 0, at: Date.now() } : null;
            touchMovedRef.current = false;
          },
          onTouchMove: (e: ReaderPointerEvent) => {
            const start = touchStartRef.current;
            const touch = e?.nativeEvent?.touches?.[0];
            if (!start || !touch) return;
            const x = touch.pageX;
            const y = touch.pageY;
            if (
              typeof x === "number" &&
              typeof y === "number" &&
              (Math.abs(x - start.x) > 8 || Math.abs(y - start.y) > 8)
            ) {
              touchMovedRef.current = true;
              lastUserScrollInputRef.current = Date.now();
              markDeliberateMovement();
            }
          },
          onTouchEnd: () => {
            const startedAt = touchStartRef.current?.at;
            const isShortTap = typeof startedAt === "number" && Date.now() - startedAt < LONG_PRESS_MS;
            if (!touchMovedRef.current && isShortTap) toggleChromeFromReaderTap();
            touchStartRef.current = null;
          },
        } as Record<string, unknown>);

  // A deliberate tap anywhere clears the arrival wash; a scroll, even a small one, does not.
  const screenDismissHighlightProps =
    Platform.OS === "web"
      ? ({
          onPointerDown: (e: ReaderPointerEvent) => {
            screenTapStartRef.current = { x: e?.nativeEvent?.clientX ?? 0, y: e?.nativeEvent?.clientY ?? 0 };
          },
          onPointerUp: (e: ReaderPointerEvent) => {
            const start = screenTapStartRef.current;
            screenTapStartRef.current = null;
            if (!start) return;
            const dx = Math.abs((e?.nativeEvent?.clientX ?? start.x) - start.x);
            const dy = Math.abs((e?.nativeEvent?.clientY ?? start.y) - start.y);
            if (dx < TAP_SLOP_PX && dy < TAP_SLOP_PX) clearArrival();
          },
        } as Record<string, unknown>)
      : ({
          onTouchStart: (e: ReaderPointerEvent) => {
            const touch = e?.nativeEvent?.touches?.[0];
            screenTapStartRef.current = touch ? { x: touch.pageX ?? 0, y: touch.pageY ?? 0 } : null;
          },
          onTouchEnd: (e: ReaderPointerEvent) => {
            const start = screenTapStartRef.current;
            screenTapStartRef.current = null;
            const touch = e?.nativeEvent?.changedTouches?.[0];
            if (!start || !touch) return;
            if (
              Math.abs((touch.pageX ?? start.x) - start.x) < TAP_SLOP_PX &&
              Math.abs((touch.pageY ?? start.y) - start.y) < TAP_SLOP_PX
            ) {
              clearArrival();
            }
          },
        } as Record<string, unknown>);

  return {
    handleScrollChrome,
    keepChromeVisibleDuringFontChange,
    readerTapProps,
    screenDismissHighlightProps,
  };
}
