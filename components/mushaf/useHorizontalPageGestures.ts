import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { Animated as RNAnimated, Easing, PanResponder, Platform } from "react-native";

const HORIZONTAL_CANCEL_DURATION = 190;
const HORIZONTAL_PAGE_TURN_MIN_DURATION = 240;
const HORIZONTAL_PAGE_TURN_MAX_DURATION = 320;
const HORIZONTAL_PAN_ACTIVATE_DX = 4;
const HORIZONTAL_PAN_CAPTURE_DX = 6;
const HORIZONTAL_PAN_DIRECTION_RATIO = 0.8;
const HORIZONTAL_FLICK_MIN_DISTANCE = 12;
const HORIZONTAL_FLICK_VELOCITY = 0.26;
const HORIZONTAL_EASING = Easing.out(Easing.cubic);

type WebDragState = {
  active: boolean;
  claimed: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastTime: number;
  vx: number;
};

function hasActiveBrowserSelection(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.rangeCount > 0);
}

export function useHorizontalPageGestures(params: {
  horizontal: boolean;
  pageWidth: number;
  pageCount: number;
  reduceMotion: boolean;
  currentPageRef: MutableRefObject<number>;
  updateCurrentPage: (page: number) => void;
  onHorizontalGesture?: () => void;
}) {
  const { horizontal, pageWidth, pageCount, reduceMotion, currentPageRef, updateCurrentPage, onHorizontalGesture } = params;

  const dragX = useRef(new RNAnimated.Value(0)).current;
  const dragStartPageRef = useRef(1);
  const horizontalAnimatingRef = useRef(false);
  const wheelLockedRef = useRef(false);
  const horizontalDragOffsetRef = useRef(0);
  const wheelUnlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const horizontalSnapFrameRef = useRef<number | null>(null);
  const webDragRef = useRef<WebDragState>({
    active: false,
    claimed: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastTime: 0,
    vx: 0,
  });
  const [webDragging, setWebDragging] = useState(false);

  const resetForJump = useCallback(() => {
    horizontalAnimatingRef.current = false;
    dragX.stopAnimation();
    horizontalDragOffsetRef.current = 0;
    dragX.setValue(0);
  }, [dragX]);

  const resetHorizontalDrag = useCallback(
    (duration = HORIZONTAL_CANCEL_DURATION) => {
      RNAnimated.timing(dragX, {
        toValue: 0,
        duration,
        easing: HORIZONTAL_EASING,
        useNativeDriver: Platform.OS !== "web",
      }).start(() => {
        horizontalDragOffsetRef.current = 0;
        horizontalAnimatingRef.current = false;
      });
    },
    [dragX],
  );

  const animateHorizontalPageChange = useCallback(
    (nextPage: number, direction: 1 | -1) => {
      if (pageWidth <= 0 || nextPage < 1 || nextPage > pageCount) {
        resetHorizontalDrag();
        return;
      }
      if (reduceMotion) {
        dragX.stopAnimation();
        horizontalDragOffsetRef.current = 0;
        dragX.setValue(0);
        horizontalAnimatingRef.current = false;
        updateCurrentPage(nextPage);
        return;
      }
      horizontalAnimatingRef.current = true;
      const targetX = direction === 1 ? pageWidth : -pageWidth;
      const remainingDistance = Math.abs(targetX - horizontalDragOffsetRef.current);
      const remainingRatio = Math.max(0, Math.min(1, remainingDistance / pageWidth));
      const duration = Math.round(
        HORIZONTAL_PAGE_TURN_MIN_DURATION +
          (HORIZONTAL_PAGE_TURN_MAX_DURATION - HORIZONTAL_PAGE_TURN_MIN_DURATION) * remainingRatio,
      );
      RNAnimated.timing(dragX, {
        toValue: targetX,
        duration,
        easing: HORIZONTAL_EASING,
        useNativeDriver: Platform.OS !== "web",
      }).start(({ finished }) => {
        if (!finished) {
          resetHorizontalDrag(0);
          return;
        }
        updateCurrentPage(nextPage);
        if (horizontalSnapFrameRef.current !== null) cancelAnimationFrame(horizontalSnapFrameRef.current);
        horizontalSnapFrameRef.current = requestAnimationFrame(() => {
          horizontalSnapFrameRef.current = null;
          horizontalDragOffsetRef.current = 0;
          dragX.setValue(0);
          horizontalAnimatingRef.current = false;
        });
      });
    },
    [dragX, pageCount, pageWidth, reduceMotion, resetHorizontalDrag, updateCurrentPage],
  );

  const finishHorizontalGesture = useCallback(
    (dx: number, vx: number) => {
      if (horizontalAnimatingRef.current) return;
      const startPage = dragStartPageRef.current;
      const threshold = Math.max(28, pageWidth * 0.1);
      const fastEnough = Math.abs(vx) > HORIZONTAL_FLICK_VELOCITY;
      const farEnough = Math.abs(dx) > threshold;
      const hasIntentionalDistance = Math.abs(dx) > HORIZONTAL_FLICK_MIN_DISTANCE;
      const dragDirection: 1 | -1 = dx > 0 ? 1 : -1;
      const velocityDirection: 1 | -1 = vx > 0 ? 1 : -1;

      const direction: 1 | -1 | null = farEnough
        ? dragDirection
        : fastEnough && (!hasIntentionalDistance || velocityDirection === dragDirection)
          ? velocityDirection
          : null;

      if (direction === null) {
        resetHorizontalDrag();
        return;
      }
      const nextPage = Math.max(1, Math.min(pageCount, startPage + direction));
      if (nextPage === startPage) {
        resetHorizontalDrag();
        return;
      }
      animateHorizontalPageChange(nextPage, direction);
    },
    [animateHorizontalPageChange, pageCount, pageWidth, resetHorizontalDrag],
  );

  const setHorizontalDragFromDelta = useCallback(
    (dx: number) => {
      if (pageWidth <= 0) return;
      const startPage = dragStartPageRef.current;
      const atFirst = startPage === 1 && dx < 0;
      const atLast = startPage === pageCount && dx > 0;
      const boundedDx = Math.max(-pageWidth, Math.min(pageWidth, dx));
      const nextOffset = atFirst || atLast ? boundedDx * 0.25 : boundedDx;
      horizontalDragOffsetRef.current = nextOffset;
      dragX.setValue(nextOffset);
    },
    [dragX, pageCount, pageWidth],
  );

  const horizontalPanResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          horizontal &&
          !horizontalAnimatingRef.current &&
          Math.abs(gesture.dx) > HORIZONTAL_PAN_ACTIVATE_DX &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy) * HORIZONTAL_PAN_DIRECTION_RATIO,
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          horizontal &&
          !horizontalAnimatingRef.current &&
          Math.abs(gesture.dx) > HORIZONTAL_PAN_CAPTURE_DX &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy) * HORIZONTAL_PAN_DIRECTION_RATIO,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          onHorizontalGesture?.();
          dragStartPageRef.current = currentPageRef.current;
          dragX.stopAnimation();
        },
        onPanResponderMove: (_event, gesture) => {
          setHorizontalDragFromDelta(gesture.dx);
        },
        onPanResponderRelease: (_event, gesture) => {
          finishHorizontalGesture(gesture.dx, gesture.vx);
        },
        onPanResponderTerminate: () => {
          resetHorizontalDrag();
        },
      }),
    [currentPageRef, dragX, finishHorizontalGesture, horizontal, onHorizontalGesture, resetHorizontalDrag, setHorizontalDragFromDelta],
  );

  const handleHorizontalPointerDown = useCallback(
    (event: { nativeEvent?: { button?: number; clientX?: number; clientY?: number; pointerType?: string } }) => {
      const nativeEvent = event.nativeEvent;
      if (
        Platform.OS !== "web" ||
        !nativeEvent ||
        horizontalAnimatingRef.current ||
        (nativeEvent.button !== undefined && nativeEvent.button !== 0)
      ) {
        return;
      }
      const pointerType = nativeEvent.pointerType;
      if (pointerType === "mouse" || hasActiveBrowserSelection()) return;
      const x = nativeEvent.clientX ?? 0;
      const y = nativeEvent.clientY ?? 0;
      dragStartPageRef.current = currentPageRef.current;
      dragX.stopAnimation();
      webDragRef.current = {
        active: true,
        claimed: false,
        startX: x,
        startY: y,
        lastX: x,
        lastTime: performance.now(),
        vx: 0,
      };
      setWebDragging(true);
    },
    [currentPageRef, dragX],
  );

  useEffect(() => {
    if (Platform.OS !== "web" || !webDragging) return;

    const handlePointerMove = (event: PointerEvent) => {
      const state = webDragRef.current;
      if (!state.active) return;
      if (hasActiveBrowserSelection()) {
        state.active = false;
        setWebDragging(false);
        resetHorizontalDrag(0);
        return;
      }
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      if (!state.claimed) {
        if (Math.abs(dx) <= 8 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
        state.claimed = true;
        onHorizontalGesture?.();
      }

      event.preventDefault();
      const now = performance.now();
      const dt = Math.max(1, now - state.lastTime);
      state.vx = (event.clientX - state.lastX) / dt;
      state.lastX = event.clientX;
      state.lastTime = now;
      setHorizontalDragFromDelta(dx);
    };

    const handlePointerEnd = (event: PointerEvent) => {
      const state = webDragRef.current;
      if (!state.active) return;
      state.active = false;
      setWebDragging(false);
      const dx = state.lastX - state.startX;
      if (state.claimed) {
        event.preventDefault();
        finishHorizontalGesture(dx, state.vx);
      } else {
        resetHorizontalDrag(0);
      }
    };

    document.addEventListener("pointermove", handlePointerMove, { passive: false });
    document.addEventListener("pointerup", handlePointerEnd, { passive: false });
    document.addEventListener("pointercancel", handlePointerEnd, { passive: false });

    return () => {
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerup", handlePointerEnd);
      document.removeEventListener("pointercancel", handlePointerEnd);
    };
  }, [finishHorizontalGesture, onHorizontalGesture, resetHorizontalDrag, setHorizontalDragFromDelta, webDragging]);

  const handleHorizontalWheel = useCallback(
    (event: { nativeEvent?: { deltaX?: number; deltaY?: number; preventDefault?: () => void } }) => {
      const nativeEvent = event.nativeEvent;
      if (Platform.OS !== "web" || !nativeEvent || wheelLockedRef.current || horizontalAnimatingRef.current) {
        return;
      }
      const deltaX = nativeEvent.deltaX ?? 0;
      const deltaY = nativeEvent.deltaY ?? 0;
      if (hasActiveBrowserSelection()) return;
      if (Math.abs(deltaX) < 36 || Math.abs(deltaX) < Math.abs(deltaY) * 1.25) return;

      onHorizontalGesture?.();
      wheelLockedRef.current = true;
      const direction: 1 | -1 = deltaX > 0 ? -1 : 1;
      const startPage = currentPageRef.current;
      const nextPage = Math.max(1, Math.min(pageCount, startPage + direction));
      if (nextPage !== startPage) {
        animateHorizontalPageChange(nextPage, direction);
      } else {
        resetHorizontalDrag();
      }
      if (wheelUnlockTimerRef.current !== null) clearTimeout(wheelUnlockTimerRef.current);
      wheelUnlockTimerRef.current = setTimeout(() => {
        wheelUnlockTimerRef.current = null;
        wheelLockedRef.current = false;
      }, 320);
    },
    [animateHorizontalPageChange, currentPageRef, onHorizontalGesture, pageCount, resetHorizontalDrag],
  );

  useEffect(() => {
    return () => {
      if (wheelUnlockTimerRef.current !== null) {
        clearTimeout(wheelUnlockTimerRef.current);
        wheelUnlockTimerRef.current = null;
      }
      if (horizontalSnapFrameRef.current !== null) {
        cancelAnimationFrame(horizontalSnapFrameRef.current);
        horizontalSnapFrameRef.current = null;
      }
    };
  }, []);

  const horizontalGestureProps =
    Platform.OS === "web"
      ? ({
          onPointerDown: handleHorizontalPointerDown,
          onWheel: handleHorizontalWheel,
        } as Record<string, unknown>)
      : horizontalPanResponder.panHandlers;

  return {
    dragX,
    resetForJump,
    horizontalGestureProps,
  };
}
