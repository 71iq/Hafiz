import { useEffect, useRef, type MutableRefObject } from "react";
import { BackHandler, Platform } from "react-native";
import { Rating, type Grade } from "@/lib/fsrs/scheduler";
import type { SessionPhase } from "@/lib/study/session-cards";

/** Focused controls keep Space/Enter for themselves; review shortcuts skip them. */
const FOCUSED_CONTROL_SELECTOR = [
  "button",
  "a",
  ...["button", "link", "menuitem", "switch", "checkbox", "radio", "tab"].map((name) => `[role="${name}"]`),
].join(", ");

const GRADE_KEYS: Record<string, Grade> = {
  "1": Rating.Again,
  "2": Rating.Hard,
  "3": Rating.Good,
  "4": Rating.Easy,
  "١": Rating.Again,
  "٢": Rating.Hard,
  "٣": Rating.Good,
  "٤": Rating.Easy,
};

/**
 * Keyboard shortcuts on web (Space/Enter to reveal & step, 1-4 to grade) and Android Back
 * routing through the same end-review path as the labeled Close button.
 */
export function useSessionInputShortcuts(params: {
  phase: SessionPhase;
  revealed: boolean;
  isLastSide: boolean;
  gradingVisible: boolean;
  overlayOpen: boolean;
  mutationLockRef: MutableRefObject<boolean>;
  revealFirstSide: () => void;
  handleNext: () => void;
  handleGrade: (grade: Grade) => void;
  handleEndSession: () => void;
}) {
  const {
    phase,
    revealed,
    isLastSide,
    gradingVisible,
    overlayOpen,
    mutationLockRef,
    revealFirstSide,
    handleNext,
    handleGrade,
    handleEndSession,
  } = params;

  const inputRef = useRef({
    phase,
    revealed,
    isLastSide,
    gradingVisible,
    overlayOpen,
    revealFirstSide,
    handleNext,
    handleGrade,
    handleEndSession,
  });
  inputRef.current = {
    phase,
    revealed,
    isLastSide,
    gradingVisible,
    overlayOpen,
    revealFirstSide,
    handleNext,
    handleGrade,
    handleEndSession,
  };

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const state = inputRef.current;
      if (state.overlayOpen || mutationLockRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']")) return;
      const advanceKey = event.key === " " || event.key === "Enter";
      if (advanceKey) {
        // A focused control handles its own Space and Enter.
        if (target?.closest?.(FOCUSED_CONTROL_SELECTOR)) return;
        if (state.phase === "front") {
          event.preventDefault();
          state.revealFirstSide();
        } else if (state.phase === "side" && state.revealed && !state.isLastSide) {
          event.preventDefault();
          state.handleNext();
        }
        return;
      }
      const grade = GRADE_KEYS[event.key];
      if (grade !== undefined && state.gradingVisible) {
        event.preventDefault();
        state.handleGrade(grade);
      }
    };
    const doc = document;
    doc.addEventListener("keydown", onKeyDown);
    return () => doc.removeEventListener("keydown", onKeyDown);
  }, [mutationLockRef]);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (inputRef.current.overlayOpen) return false;
      inputRef.current.handleEndSession();
      return true;
    });
    return () => subscription.remove();
  }, []);
}
