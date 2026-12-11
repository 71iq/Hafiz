import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { BackHandler, Platform } from "react-native";
import { useFocusEffect } from "expo-router";

export function useMushafFocusMode(params: {
  canUseFocusMode: boolean;
  anyOverlayOrSelectionOpen: boolean;
  focusEndReachedLabel: string;
  setFocusScrollSpeed: (speed: number) => void;
  setChromeVisible: (visible: boolean) => void;
  setImmersive: (immersive: boolean) => void;
  onBeforeEnterFocusRef: MutableRefObject<() => void>;
}) {
  const {
    canUseFocusMode,
    anyOverlayOrSelectionOpen,
    focusEndReachedLabel,
    setFocusScrollSpeed,
    setChromeVisible,
    setImmersive,
    onBeforeEnterFocusRef,
  } = params;

  const [focusModeActive, setFocusModeActive] = useState(false);
  const [focusModePlaying, setFocusModePlaying] = useState(false);
  const [focusControlsVisible, setFocusControlsVisible] = useState(false);
  const [focusToastMessage, setFocusToastMessage] = useState<string | null>(null);
  const focusControlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearFocusControlsTimer = useCallback(() => {
    if (focusControlsTimerRef.current) {
      clearTimeout(focusControlsTimerRef.current);
      focusControlsTimerRef.current = null;
    }
  }, []);

  const revealFocusControls = useCallback(() => {
    if (!focusModeActive) return;
    clearFocusControlsTimer();
    setFocusControlsVisible(true);
    if (focusModePlaying) {
      focusControlsTimerRef.current = setTimeout(() => {
        setFocusControlsVisible(false);
        focusControlsTimerRef.current = null;
      }, 2500);
    }
  }, [clearFocusControlsTimer, focusModeActive, focusModePlaying]);

  const pauseFocusAutoScroll = useCallback(() => {
    if (!focusModeActive) return;
    clearFocusControlsTimer();
    setFocusModePlaying(false);
    setFocusControlsVisible(true);
  }, [clearFocusControlsTimer, focusModeActive]);

  const enterFocusMode = useCallback(() => {
    if (!canUseFocusMode) return;
    onBeforeEnterFocusRef.current();
    clearFocusControlsTimer();
    setFocusToastMessage(null);
    setFocusModeActive(true);
    // Focus mode opens paused with its bar shown; scrolling starts on Play.
    setFocusModePlaying(false);
    setFocusControlsVisible(true);
    setImmersive(true);
    setChromeVisible(false);
  }, [canUseFocusMode, clearFocusControlsTimer, onBeforeEnterFocusRef, setChromeVisible, setImmersive]);

  const exitFocusMode = useCallback(() => {
    clearFocusControlsTimer();
    setFocusModeActive(false);
    setFocusModePlaying(false);
    setFocusControlsVisible(false);
    setFocusToastMessage(null);
    setImmersive(false);
    setChromeVisible(true);
  }, [clearFocusControlsTimer, setChromeVisible, setImmersive]);

  // Tab screens stay mounted, so the hidden bar and focus mode must end when the reader loses
  // focus; otherwise every other tab is left without its tab bar.
  const exitFocusModeRef = useRef(exitFocusMode);
  exitFocusModeRef.current = exitFocusMode;
  useFocusEffect(
    useCallback(() => {
      return () => exitFocusModeRef.current();
    }, []),
  );

  // Android Back leaves focus mode before it leaves the reader.
  useEffect(() => {
    if (Platform.OS !== "android" || !focusModeActive) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      exitFocusModeRef.current();
      return true;
    });
    return () => subscription.remove();
  }, [focusModeActive]);

  const handleFocusSpeedChange = useCallback(
    (speed: number) => {
      setFocusScrollSpeed(speed);
      revealFocusControls();
    },
    [revealFocusControls, setFocusScrollSpeed],
  );

  const handleFocusPlayPause = useCallback(() => {
    setFocusModePlaying((playing) => !playing);
    setFocusControlsVisible(true);
  }, []);

  const handleFocusAutoScrollEnd = useCallback(() => {
    clearFocusControlsTimer();
    setFocusModePlaying(false);
    setFocusControlsVisible(true);
    setFocusToastMessage(focusEndReachedLabel);
  }, [clearFocusControlsTimer, focusEndReachedLabel]);

  const dismissFocusToast = useCallback(() => setFocusToastMessage(null), []);

  useEffect(() => {
    clearFocusControlsTimer();
    if (!focusModeActive) {
      setFocusControlsVisible(false);
      return;
    }
    setFocusControlsVisible(true);
    if (focusModePlaying) {
      focusControlsTimerRef.current = setTimeout(() => {
        setFocusControlsVisible(false);
        focusControlsTimerRef.current = null;
      }, 2500);
    }
    return clearFocusControlsTimer;
  }, [clearFocusControlsTimer, focusModeActive, focusModePlaying]);

  useEffect(() => {
    setImmersive(focusModeActive);
    if (focusModeActive) {
      setChromeVisible(false);
    }
  }, [focusModeActive, setChromeVisible, setImmersive]);

  useEffect(() => {
    if (focusModeActive && !canUseFocusMode) {
      exitFocusMode();
    }
  }, [canUseFocusMode, exitFocusMode, focusModeActive]);

  useEffect(() => {
    if (!focusModeActive) return;
    if (anyOverlayOrSelectionOpen) {
      pauseFocusAutoScroll();
    }
  }, [anyOverlayOrSelectionOpen, focusModeActive, pauseFocusAutoScroll]);

  useEffect(() => {
    return () => {
      clearFocusControlsTimer();
      setImmersive(false);
      setChromeVisible(true);
    };
  }, [clearFocusControlsTimer, setChromeVisible, setImmersive]);

  return {
    focusModeActive,
    focusModePlaying,
    focusControlsVisible,
    focusToastMessage,
    revealFocusControls,
    pauseFocusAutoScroll,
    enterFocusMode,
    exitFocusMode,
    handleFocusSpeedChange,
    handleFocusPlayPause,
    handleFocusAutoScrollEnd,
    dismissFocusToast,
  };
}
