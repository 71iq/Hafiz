import { useEffect, useRef, type MutableRefObject } from "react";
import { Platform } from "react-native";
import { hasOpenOverlay } from "@/components/ui/ResponsiveOverlay";

/** C07: shortcuts never act while the reader types, composes text or works a focused control. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

const ACTIVATABLE_ROLES = ["button", "link", "menuitem", "tab", "checkbox", "radio", "switch"];
const ACTIVATABLE_SELECTOR = ["button", "a[href]", "summary", ...ACTIVATABLE_ROLES.map((name) => `[role="${name}"]`)].join(", ");

function isActivatableControl(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return false;
  return Boolean(target.closest(ACTIVATABLE_SELECTOR));
}

function anyModalOpen(): boolean {
  return typeof document !== "undefined" && document.querySelector('[aria-modal="true"]') !== null;
}

/**
 * C07 keyboard priority (web). Editable fields, composition, focused controls, menus and overlays
 * come first; focus scrolling owns Space and Escape while it runs. Otherwise PageDown/Space page
 * forward, PageUp/Shift+Space back, arrows keep their page direction, Ctrl/Cmd+K and "/" open
 * Search, and "?" opens the shortcuts help. Only a handled key prevents the browser default.
 */
export function useMushafKeyboardShortcuts(params: {
  isFocused: boolean;
  readerOverlayOpen: boolean;
  focusModeActive: boolean;
  isPageMode: boolean;
  windowHeight: number;
  currentPageRef: MutableRefObject<number>;
  lastScrollYRef: MutableRefObject<number>;
  goToPageRef: MutableRefObject<((page: number) => void) | null>;
  scrollVerseOffset: (offset: number) => void;
  markDeliberateMovement: () => void;
  suspendFollowRef: MutableRefObject<() => void>;
  onOpenSearch: () => void;
  onOpenHelp: () => void;
}) {
  const {
    isFocused,
    readerOverlayOpen,
    focusModeActive,
    isPageMode,
    windowHeight,
    currentPageRef,
    lastScrollYRef,
    goToPageRef,
    scrollVerseOffset,
    markDeliberateMovement,
    suspendFollowRef,
    onOpenSearch,
    onOpenHelp,
  } = params;

  const stateRef = useRef({ readerOverlayOpen, focusModeActive, isPageMode, windowHeight, scrollVerseOffset });
  stateRef.current = { readerOverlayOpen, focusModeActive, isPageMode, windowHeight, scrollVerseOffset };

  useEffect(() => {
    if (!isFocused || Platform.OS !== "web" || typeof window === "undefined") return;
    const pageBy = (direction: 1 | -1) => {
      const { isPageMode: pageMode, windowHeight: viewportHeight, scrollVerseOffset: scrollOffset } = stateRef.current;
      markDeliberateMovement();
      suspendFollowRef.current();
      if (pageMode) {
        const next = Math.max(1, Math.min(604, currentPageRef.current + direction));
        goToPageRef.current?.(next);
        return;
      }
      const offset = Math.max(0, lastScrollYRef.current + direction * viewportHeight * 0.85);
      scrollOffset(offset);
    };
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (isEditableTarget(e.target)) return;
      const state = stateRef.current;
      if (state.readerOverlayOpen || hasOpenOverlay() || anyModalOpen()) return;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key ?? "").toLowerCase() === "k") {
        e.preventDefault();
        onOpenSearch();
        return;
      }
      if (plain && e.key === "/") {
        e.preventDefault();
        onOpenSearch();
        return;
      }
      if (plain && e.key === "?") {
        e.preventDefault();
        onOpenHelp();
        return;
      }
      if (!plain) return;
      if (state.focusModeActive && (e.key === " " || e.key === "Escape")) return;
      if (e.key === " " && isActivatableControl(e.target)) return;
      if (e.key === "PageDown" || (e.key === " " && !e.shiftKey)) {
        e.preventDefault();
        pageBy(1);
        return;
      }
      if (e.key === "PageUp" || (e.key === " " && e.shiftKey)) {
        e.preventDefault();
        pageBy(-1);
        return;
      }
      if (state.isPageMode && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.shiftKey) {
        // The Mushaf pages right to left in both UI languages: ArrowLeft advances, ArrowRight goes back.
        e.preventDefault();
        pageBy(e.key === "ArrowLeft" ? 1 : -1);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [currentPageRef, goToPageRef, isFocused, lastScrollYRef, markDeliberateMovement, onOpenHelp, onOpenSearch, suspendFollowRef]);
}
