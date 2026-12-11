import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { FlatList } from "react-native";
import { MUSHAF_LINE_COUNT } from "@/lib/mushaf/page-layout";
import { FOCUS_BASE_SECONDS_PER_PAGE } from "./FocusModeControls";

export function usePageAutoScroll(params: {
  verticalAutoScrollEnabled: boolean;
  autoScrollPlaying: boolean;
  autoScrollSpeed: number;
  loading: boolean;
  layoutInfo: { heights: number[]; offsets: number[] } | null;
  effectiveContainerHeight: number;
  pageCount: number;
  verticalLineSlotHeight: number;
  verticalScrollBottomInset: number;
  currentPageRef: MutableRefObject<number>;
  contentHeightRef: MutableRefObject<number>;
  verticalOffsetRef: MutableRefObject<number>;
  flatListRef: MutableRefObject<FlatList | null>;
  onAutoScrollUserPause?: () => void;
  onAutoScrollEnd?: () => void;
}) {
  const {
    verticalAutoScrollEnabled,
    autoScrollPlaying,
    autoScrollSpeed,
    loading,
    layoutInfo,
    effectiveContainerHeight,
    pageCount,
    verticalLineSlotHeight,
    verticalScrollBottomInset,
    currentPageRef,
    contentHeightRef,
    verticalOffsetRef,
    flatListRef,
    onAutoScrollUserPause,
    onAutoScrollEnd,
  } = params;

  const autoScrollFrameRef = useRef<number | null>(null);
  const autoScrollLastTimeRef = useRef<number | null>(null);
  const autoScrollEndedRef = useRef(false);

  const cancelAutoScrollFrame = useCallback(() => {
    if (autoScrollFrameRef.current !== null) {
      cancelAnimationFrame(autoScrollFrameRef.current);
      autoScrollFrameRef.current = null;
    }
    autoScrollLastTimeRef.current = null;
  }, []);

  const pauseAutoScrollForUser = useCallback(() => {
    if (!verticalAutoScrollEnabled || !autoScrollPlaying) return;
    onAutoScrollUserPause?.();
  }, [autoScrollPlaying, onAutoScrollUserPause, verticalAutoScrollEnabled]);

  useEffect(() => {
    if (!verticalAutoScrollEnabled || !autoScrollPlaying || loading || !layoutInfo || effectiveContainerHeight <= 0) {
      cancelAutoScrollFrame();
      autoScrollEndedRef.current = false;
      return;
    }

    autoScrollEndedRef.current = false;

    const tick = (now: number) => {
      const lastIndex = layoutInfo.heights.length - 1;
      const layoutContentHeight =
        lastIndex >= 0 ? layoutInfo.offsets[lastIndex] + layoutInfo.heights[lastIndex] + verticalScrollBottomInset : 0;
      const maxOffset = Math.max(0, Math.max(contentHeightRef.current, layoutContentHeight) - effectiveContainerHeight);
      if (maxOffset <= 0) {
        autoScrollFrameRef.current = requestAnimationFrame(tick);
        return;
      }

      const lastTime = autoScrollLastTimeRef.current ?? now;
      const deltaSeconds = Math.max(0, Math.min(0.05, (now - lastTime) / 1000));
      autoScrollLastTimeRef.current = now;

      const pageIndex = Math.max(0, Math.min(pageCount - 1, currentPageRef.current - 1));
      const pageHeight = layoutInfo.heights[pageIndex] ?? verticalLineSlotHeight * MUSHAF_LINE_COUNT;
      const pixelsPerSecond = (pageHeight / FOCUS_BASE_SECONDS_PER_PAGE) * Math.max(0.1, autoScrollSpeed);
      const nextOffset = Math.min(maxOffset, verticalOffsetRef.current + pixelsPerSecond * deltaSeconds);

      flatListRef.current?.scrollToOffset({ offset: nextOffset, animated: false });
      verticalOffsetRef.current = nextOffset;

      if (nextOffset >= maxOffset - 1) {
        cancelAutoScrollFrame();
        if (!autoScrollEndedRef.current) {
          autoScrollEndedRef.current = true;
          onAutoScrollEnd?.();
        }
        return;
      }

      autoScrollFrameRef.current = requestAnimationFrame(tick);
    };

    autoScrollFrameRef.current = requestAnimationFrame(tick);
    return cancelAutoScrollFrame;
  }, [
    autoScrollPlaying,
    autoScrollSpeed,
    cancelAutoScrollFrame,
    contentHeightRef,
    currentPageRef,
    effectiveContainerHeight,
    flatListRef,
    layoutInfo,
    loading,
    onAutoScrollEnd,
    pageCount,
    verticalAutoScrollEnabled,
    verticalLineSlotHeight,
    verticalOffsetRef,
    verticalScrollBottomInset,
  ]);

  useEffect(() => cancelAutoScrollFrame, [cancelAutoScrollFrame]);

  return { pauseAutoScrollForUser };
}
