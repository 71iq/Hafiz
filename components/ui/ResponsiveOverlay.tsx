import { OperationNoticeOverlay } from "@/components/ui/OperationNoticeProvider";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import {
  Children,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type Ref,
  type RefObject,
} from "react";
import {
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type ScrollViewProps,
  type TextProps,
  type ViewStyle,
} from "react-native";
import { X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { useUIDirection, type Direction, textStartStyle } from "@/lib/ui/direction";
import { useSettings } from "@/lib/settings/context";
import { useStrings } from "@/lib/i18n/useStrings";
import { useReducedMotionPreference } from "@/lib/ui/reduced-motion";
import { cn } from "@/lib/utils";

type OverlayPresentation = "sheet" | "dialog" | "fullscreen";
type DesktopPresentation = "panel" | "dialog";
type OverlayMaxHeight = number | `${number}%`;

type ResponsiveOverlayProps = {
  open: boolean;
  onClose: () => void;
  phonePresentation: OverlayPresentation;
  desktopPresentation?: DesktopPresentation;
  dismissOnBackdrop?: boolean;
  dismissOnEscape?: boolean;
  maxWidth?: number;
  maxHeight?: OverlayMaxHeight;
  /**
   * Phone sheets take their content height up to maxHeight ("content", the default). "max" keeps
   * the sheet at maxHeight, for bodies laid out with flex: 1 (tabbed detail, pinned composers),
   * which collapse to nothing in a content-sized native container.
   */
  phoneSheetHeight?: "content" | "max";
  surfaceColor?: string;
  dir?: Direction;
  avoidKeyboard?: boolean;
  /** Focus target on open. Without one, focus moves to the header title so it is announced. */
  initialFocusRef?: RefObject<{ focus?: () => void } | null>;
  restoreFocusRef?: RefObject<{ focus?: () => void } | null>;
  children: React.ReactNode;
};

type OverlayHeaderProps = {
  title?: string;
  /** Truncates the title to this many lines, for headers that share their row with several actions. */
  titleNumberOfLines?: number;
  subtitle?: string;
  leading?: React.ReactNode;
  actions?: React.ReactNode;
  onClose?: () => void;
  /** Retired: the grab handle looked draggable but was not. Kept so callers still compile. */
  showHandle?: boolean;
  dir?: Direction;
  isRTL?: boolean;
};

type OverlayBodyProps = {
  children: React.ReactNode;
  scrollRef?: Ref<ScrollView>;
  scrollEnabled?: boolean;
  className?: string;
  contentContainerClassName?: string;
  contentContainerStyle?: ScrollViewProps["contentContainerStyle"];
  /** Direct children that stay pinned to the top while the body scrolls. */
  stickyHeaderIndices?: number[];
};

type OverlayFooterProps = {
  children: React.ReactNode;
  dir?: Direction;
  isRTL?: boolean;
  className?: string;
  /**
   * Forces the stacked layout. Footers also stack below 360px and when an OverlayFooterLabel wraps.
   * Stacked actions keep their order reversed, so the main action (last child) sits on top.
   */
  stacked?: boolean;
};

/** Footers narrower than this stack their actions vertically. */
export const OVERLAY_FOOTER_STACK_WIDTH = 360;
/** Gap kept between a focused field and the top of the on-screen keyboard. */
const KEYBOARD_FIELD_GAP = 16;

let bodyScrollLockCount = 0;
let restoreBodyOverflow = "";
let restoreBodyTouchAction = "";
let restoreBodyPaddingRight = "";
const overlayStack: string[] = [];

function lockBodyScroll() {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  if (bodyScrollLockCount === 0) {
    const body = document.body;
    // Hiding overflow removes a desktop scrollbar; pad by its width so the page does not shift.
    const viewportWidth = document.documentElement.clientWidth;
    const scrollbarWidth =
      typeof window === "undefined" || viewportWidth <= 0 ? 0 : Math.max(0, window.innerWidth - viewportWidth);
    restoreBodyOverflow = body.style.overflow;
    restoreBodyTouchAction = body.style.touchAction;
    restoreBodyPaddingRight = body.style.paddingRight;
    if (scrollbarWidth > 0) {
      const currentPadding = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
      body.style.paddingRight = `${currentPadding + scrollbarWidth}px`;
    }
    body.style.overflow = "hidden";
    body.style.touchAction = "none";
  }
  bodyScrollLockCount += 1;
}

function unlockBodyScroll() {
  if (Platform.OS !== "web" || typeof document === "undefined" || bodyScrollLockCount === 0) return;
  bodyScrollLockCount -= 1;
  if (bodyScrollLockCount === 0) {
    document.body.style.overflow = restoreBodyOverflow;
    document.body.style.touchAction = restoreBodyTouchAction;
    if (restoreBodyPaddingRight) document.body.style.paddingRight = restoreBodyPaddingRight;
    else document.body.style.removeProperty("padding-right");
  }
}

/**
 * Registers a surface (overlay or menu) in the shared keyboard stack. Only the topmost surface
 * handles Escape and other surface keys. Returns the matching unregister function.
 */
export function registerOverlayLayer(id: string): () => void {
  const existing = overlayStack.indexOf(id);
  if (existing >= 0) overlayStack.splice(existing, 1);
  overlayStack.push(id);
  return () => {
    const index = overlayStack.indexOf(id);
    if (index >= 0) overlayStack.splice(index, 1);
  };
}

export function isTopOverlayLayer(id: string): boolean {
  return overlayStack[overlayStack.length - 1] === id;
}

/** True while any overlay or menu is open, for global shortcuts that must yield to it (C07). */
export function hasOpenOverlay(): boolean {
  return overlayStack.length > 0;
}

function createOverlayId(prefix: string) {
  return `${prefix}-${Math.random().toString(36).slice(2)}`;
}

/** Stable id for a surface that registers itself with registerOverlayLayer. */
export function useOverlayLayerId(prefix = "overlay"): string {
  return useRef(createOverlayId(prefix)).current;
}

type OverlayChrome = { titleRef: MutableRefObject<unknown> };
const OverlayChromeContext = createContext<OverlayChrome | null>(null);

function asHTMLElement(node: unknown): HTMLElement | null {
  return typeof HTMLElement !== "undefined" && node instanceof HTMLElement ? node : null;
}

function focusWebElement(node: unknown): boolean {
  const element = asHTMLElement(node);
  if (!element) return false;
  if (!element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

function useWebKeyboardInset(enabled: boolean) {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    if (!enabled || Platform.OS !== "web" || typeof window === "undefined" || !window.visualViewport) return;
    const viewport = window.visualViewport;
    // Mobile browsers overlay the keyboard on the layout viewport; the visual viewport shrinks.
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      setInset(0);
    };
  }, [enabled]);
  return inset;
}

export function ResponsiveOverlay({
  open,
  onClose,
  phonePresentation,
  desktopPresentation = "panel",
  dismissOnBackdrop = true,
  dismissOnEscape = dismissOnBackdrop,
  maxWidth,
  maxHeight,
  phoneSheetHeight = "content",
  surfaceColor,
  dir: explicitDir,
  avoidKeyboard = true,
  initialFocusRef,
  restoreFocusRef,
  children,
}: ResponsiveOverlayProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { themeSurface } = useSettings();
  const dir = useUIDirection(explicitDir);
  const reduceMotion = useReducedMotionPreference();
  const animation = useRef(new Animated.Value(0)).current;
  const overlayId = useOverlayLayerId();
  const [webModalShown, setWebModalShown] = useState(false);
  const markWebModalShown = useCallback(() => setWebModalShown(true), []);
  const markWebModalDismissed = useCallback(() => setWebModalShown(false), []);
  const contentRef = useRef<View>(null);
  const titleRef = useRef<unknown>(null);
  const chrome = useMemo<OverlayChrome>(() => ({ titleRef }), []);
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  const isPhone = width < SIDEBAR_BREAKPOINT;
  const activePresentation = isPhone ? phonePresentation : desktopPresentation === "dialog" ? "dialog" : "panel";
  const resolvedSurfaceColor = surfaceColor ?? themeSurface;

  useEffect(() => {
    if (!open) return;
    const unregister = registerOverlayLayer(overlayId);
    lockBodyScroll();
    return () => {
      unregister();
      unlockBodyScroll();
    };
  }, [open, overlayId]);

  useEffect(() => {
    if (reduceMotion) {
      animation.setValue(open ? 1 : 0);
      return;
    }
    Animated.timing(animation, {
      toValue: open ? 1 : 0,
      duration: open ? 220 : 180,
      useNativeDriver: true,
    }).start();
  }, [animation, open, reduceMotion]);

  // Escape belongs to the topmost surface only. It is consumed even when this overlay does not
  // dismiss on Escape, so it cannot reach a lower sheet or the reader. The Modal's own focus trap
  // (react-native-web) keeps Tab and Shift+Tab cycling inside the topmost overlay.
  useEffect(() => {
    if (!open || Platform.OS !== "web" || typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !isTopOverlayLayer(overlayId)) return;
      event.preventDefault();
      event.stopPropagation();
      if (dismissOnEscape) latestClose.current();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [dismissOnEscape, open, overlayId]);

  useEffect(() => {
    // RNW transfers the parent's focus trap in the update it schedules with Modal.onShow.
    // Focusing a nested sheet before that update lets its parent take focus back.
    if (!open || (Platform.OS === "web" && !webModalShown)) return;
    const focusTimer = requestAnimationFrame(() => {
      if (!isTopOverlayLayer(overlayId)) return;
      if (initialFocusRef?.current?.focus) {
        initialFocusRef.current.focus();
        return;
      }
      // Web: move focus to the title so screen readers announce what opened, or to the surface
      // itself when there is no title.
      if (Platform.OS === "web" && !focusWebElement(titleRef.current)) focusWebElement(contentRef.current);
    });
    return () => cancelAnimationFrame(focusTimer);
  }, [initialFocusRef, open, overlayId, webModalShown]);

  // Capture the opener before the trap activates. Restore it after RNW releases the trap on dismiss.
  const modalPresent = open || webModalShown;
  useEffect(() => {
    if (!modalPresent) return;
    const activeElement = Platform.OS === "web" && typeof document !== "undefined" ? document.activeElement : null;
    return () => {
      if (!restoreFocusRef && !activeElement) return;
      requestAnimationFrame(() => {
        const target = restoreFocusRef?.current ?? asHTMLElement(activeElement);
        const element = asHTMLElement(target);
        // A replacement dialog owns focus while its predecessor's opener is behind it.
        const dialog = element?.ownerDocument.querySelector('[role="dialog"][aria-modal="true"]');
        if (dialog && element && !dialog.contains(element)) return;
        target?.focus?.();
      });
    };
  }, [modalPresent, restoreFocusRef]);

  // Edge-to-edge Android ignores adjustResize, and KeyboardAvoidingView kept a navigation-bar-sized
  // padding after the keyboard hid, leaving every sheet lifted off the bottom. Android pads from the
  // keyboard events directly and clears the padding when the keyboard hides.
  const androidAvoidsKeyboard = Platform.OS === "android" && avoidKeyboard && open;
  const [androidKeyboardInset, setAndroidKeyboardInset] = useState(0);
  const containerHeightRef = useRef(0);
  useEffect(() => {
    if (!androidAvoidsKeyboard) return;
    const show = Keyboard.addListener("keyboardDidShow", (event) => {
      const { height: keyboardHeight, screenY } = event.endCoordinates;
      const overlap = containerHeightRef.current > 0 ? containerHeightRef.current - screenY : keyboardHeight;
      setAndroidKeyboardInset(Math.max(0, overlap));
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => setAndroidKeyboardInset(0));
    return () => {
      show.remove();
      hide.remove();
      setAndroidKeyboardInset(0);
    };
  }, [androidAvoidsKeyboard]);

  // Mobile web: shrink the sheet to the visual viewport and keep the focused field above the keyboard.
  const webKeyboardInset = useWebKeyboardInset(Platform.OS === "web" && avoidKeyboard && open);
  useEffect(() => {
    if (webKeyboardInset <= 0 || typeof document === "undefined") return;
    const frame = requestAnimationFrame(() => {
      const focused = asHTMLElement(document.activeElement);
      const surface = asHTMLElement(contentRef.current);
      if (!focused || !surface?.contains(focused)) return;
      const tag = focused.tagName.toLowerCase();
      if (tag !== "input" && tag !== "textarea" && !focused.isContentEditable) return;
      focused.style.scrollMarginBottom = `${KEYBOARD_FIELD_GAP}px`;
      focused.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [webKeyboardInset]);
  const keyboardInset = androidAvoidsKeyboard ? androidKeyboardInset : webKeyboardInset;

  const computedMaxHeight = useMemo(() => {
    if (maxHeight != null) return maxHeight;
    if (activePresentation === "fullscreen") return "100%" as const;
    // The modal draws under the translucent status bar, so phone sheets stop below its inset.
    return Math.min(height - (isPhone ? insets.top + 8 : 48), isPhone ? height * 0.92 : 720);
  }, [activePresentation, height, insets.top, isPhone, maxHeight]);

  const contentWidth = useMemo(() => {
    if (activePresentation === "fullscreen") return width;
    if (activePresentation === "sheet") return width;
    const widthCap = maxWidth ?? (desktopPresentation === "dialog" ? 420 : 720);
    return Math.min(width - (isPhone ? 24 : 32), widthCap);
  }, [activePresentation, desktopPresentation, isPhone, maxWidth, width]);

  const isPhoneSheet = activePresentation === "sheet" && isPhone;
  const contentStyle = useMemo<ViewStyle>(
    () => ({
      width: contentWidth,
      maxWidth: activePresentation === "sheet" ? "100%" : contentWidth,
      maxHeight: computedMaxHeight,
      // Short phone sheets fit their content up to maxHeight; long bodies scroll between a fixed
      // header and footer. "max" keeps the former fixed height for flex-laid-out bodies.
      height: isPhoneSheet && phoneSheetHeight === "max" ? computedMaxHeight : undefined,
      // Lets a phone sheet shrink above the keyboard instead of being pushed off screen.
      // Content-sized dialogs and panels must not shrink: their flex-1 bodies would collapse to zero.
      ...(isPhoneSheet ? { flexShrink: 1, minHeight: 0 } : null),
      backgroundColor: resolvedSurfaceColor,
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      borderBottomLeftRadius: activePresentation === "sheet" ? 0 : 28,
      borderBottomRightRadius: activePresentation === "sheet" ? 0 : 28,
      overflow: "hidden",
      transform:
        activePresentation === "sheet"
          ? [
              {
                translateY: animation.interpolate({
                  inputRange: [0, 1],
                  outputRange: [48, 0],
                }),
              },
            ]
          : [{ scale: animation.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) }],
      opacity: animation,
    }),
    [
      activePresentation,
      animation,
      computedMaxHeight,
      contentWidth,
      isPhoneSheet,
      phoneSheetHeight,
      resolvedSurfaceColor,
    ],
  );

  const overlayAlignment = activePresentation === "sheet" ? "items-stretch justify-end" : "items-center justify-center";
  const Container = avoidKeyboard && Platform.OS === "ios" ? KeyboardAvoidingView : View;
  // Android Back reaches only the topmost modal, even while its keyboard is open; the first press
  // only hides the keyboard, as elsewhere in Android, so a typed query or note is not closed with
  // it. The next press goes to onClose, which editors guard with the discard prompt.
  // RNW also handles Escape on keyup, so only native gets the Modal close handler.
  const handleRequestClose = () => {
    if (Platform.OS === "android" && Keyboard.isVisible()) {
      Keyboard.dismiss();
      return;
    }
    onClose();
  };

  return (
    <Modal
      visible={open}
      transparent
      animationType="none"
      onShow={Platform.OS === "web" ? markWebModalShown : undefined}
      onDismiss={Platform.OS === "web" ? markWebModalDismissed : undefined}
      statusBarTranslucent
      onRequestClose={Platform.OS === "web" ? undefined : handleRequestClose}
    >
      <Container
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        className={cn("flex-1 px-0", overlayAlignment)}
        onLayout={(event) => {
          containerHeightRef.current = event.nativeEvent.layout.height;
        }}
        // The modal covers the translucent status bar; a sheet that shrinks above the keyboard must
        // still stop below it.
        style={{
          backgroundColor: "rgba(0,0,0,0.55)",
          direction: dir,
          paddingTop: insets.top,
          ...(keyboardInset > 0 ? { paddingBottom: keyboardInset } : null),
        }}
      >
        <Pressable
          className="absolute inset-0"
          disabled={!dismissOnBackdrop}
          onPress={dismissOnBackdrop ? onClose : undefined}
        />
        <Animated.View
          ref={contentRef}
          className={cn(
            "overflow-hidden bg-surface dark:bg-surface-dark shadow-2xl",
            activePresentation === "sheet" ? "rounded-t-[28px]" : "rounded-[28px]",
          )}
          style={[contentStyle, { direction: dir }]}
        >
          <OverlayChromeContext.Provider value={chrome}>
            {/* A crashing sheet shows the fallback inside the sheet; backdrop, Back and Escape still close it. */}
            <ErrorBoundary section="overlay" variant="section" showHome={false}>
              {children}
            </ErrorBoundary>
          </OverlayChromeContext.Provider>
        </Animated.View>
      </Container>
      <OperationNoticeOverlay overlayId={overlayId} open={open} />
    </Modal>
  );
}

export function ResponsiveSheet(props: Omit<ResponsiveOverlayProps, "phonePresentation" | "desktopPresentation">) {
  return <ResponsiveOverlay phonePresentation="sheet" desktopPresentation="panel" {...props} />;
}

export function ResponsiveModal(props: Omit<ResponsiveOverlayProps, "phonePresentation" | "desktopPresentation">) {
  return <ResponsiveOverlay phonePresentation="dialog" desktopPresentation="dialog" {...props} />;
}

export function OverlayHeader({
  title,
  titleNumberOfLines,
  subtitle,
  leading,
  actions,
  onClose,
  dir: explicitDir,
  isRTL: explicitIsRTL,
}: OverlayHeaderProps) {
  const dir = useUIDirection(explicitDir);
  const { effectiveTheme, isDark } = useSettings();
  const s = useStrings();
  const chrome = useContext(OverlayChromeContext);
  const isRTL = explicitIsRTL ?? dir === "rtl";
  const rowClassName = isRTL ? "flex-row-reverse" : "flex-row";
  const closeIconColor = isDark ? "#a3a3a3" : effectiveTheme === "white" ? "#71717A" : "#8B8178";
  const attachTitle = useCallback(
    (node: unknown) => {
      if (!chrome) return;
      if (node) chrome.titleRef.current = node;
      else if (chrome.titleRef.current) chrome.titleRef.current = null;
    },
    [chrome],
  );

  return (
    <View className="px-5 pt-3 pb-4 border-b border-warm-200 dark:border-neutral-800">
      <View className={cn("items-center justify-between gap-3", rowClassName)} style={{ direction: "ltr" }}>
        <View
          className={cn("min-w-0 flex-1 items-start gap-3", rowClassName, isRTL ? "items-end" : "items-start")}
          style={{ direction: "ltr" }}
        >
          {leading ? <View>{leading}</View> : null}
          {title || subtitle ? (
            <View className={cn("min-w-0 flex-1", isRTL ? "items-end" : "items-start")}>
              {title ? (
                <Text
                  ref={attachTitle as Ref<Text>}
                  accessibilityRole="header"
                  numberOfLines={titleNumberOfLines}
                  className="text-charcoal dark:text-neutral-100"
                  style={{
                    fontFamily: "Manrope_700Bold",
                    fontSize: 18,
                    ...textStartStyle(isRTL),
                    writingDirection: isRTL ? "rtl" : "ltr",
                    ...(Platform.OS === "web" ? { outlineStyle: "none" as never } : null),
                  }}
                >
                  {title}
                </Text>
              ) : null}
              {subtitle ? (
                <Text
                  className="mt-1 text-warm-500 dark:text-neutral-400"
                  style={{
                    fontFamily: "Manrope_400Regular",
                    fontSize: 13,
                    lineHeight: 20,
                    ...textStartStyle(isRTL),
                    writingDirection: isRTL ? "rtl" : "ltr",
                  }}
                >
                  {subtitle}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <View className={cn("items-center gap-2", rowClassName)} style={{ direction: "ltr" }}>
          {actions}
          {onClose ? (
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={s.genericClose}
              className="h-11 w-11 items-center justify-center rounded-full bg-surface-low dark:bg-surface-dark-low"
              style={{ cursor: Platform.OS === "web" ? "pointer" : undefined }}
            >
              <X size={18} color={closeIconColor} />
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

// The body starts from its content height and grows or shrinks from there. With flex: 1 (basis 0)
// it filled fixed-height sheets but collapsed to nothing in content-sized dialogs on native, where
// Reading Settings showed only its header; web sized it from content and hid the bug.
const OVERLAY_BODY_FLEX = { flexGrow: 1, flexShrink: 1, flexBasis: "auto" } as const;

function assignRef<T>(target: Ref<T> | undefined, value: T | null) {
  if (typeof target === "function") target(value);
  else if (target && typeof target === "object") (target as MutableRefObject<T | null>).current = value;
}

export function OverlayBody({
  children,
  scrollRef,
  scrollEnabled = true,
  className,
  contentContainerClassName,
  contentContainerStyle,
  stickyHeaderIndices,
}: OverlayBodyProps) {
  const insets = useSafeAreaInsets();
  const ownScrollRef = useRef<ScrollView | null>(null);
  const attachScroll = useCallback(
    (node: ScrollView | null) => {
      ownScrollRef.current = node;
      assignRef(scrollRef, node);
    },
    [scrollRef],
  );

  // Native: once the keyboard is up, scroll the focused field to sit 16px above it.
  useEffect(() => {
    if (!scrollEnabled || Platform.OS === "web") return;
    const subscription = Keyboard.addListener("keyboardDidShow", () => {
      const focused = TextInput.State.currentlyFocusedInput?.();
      const scroll = ownScrollRef.current;
      if (!focused || !scroll?.scrollResponderScrollNativeHandleToKeyboard) return;
      requestAnimationFrame(() => {
        try {
          scroll.scrollResponderScrollNativeHandleToKeyboard(focused, KEYBOARD_FIELD_GAP, true);
        } catch {
          // The field may belong to another scroll container; leaving the position is harmless.
        }
      });
    });
    return () => subscription.remove();
  }, [scrollEnabled]);

  if (!scrollEnabled) {
    // The content container's padding applies here too; dropping it left fixed bodies edge to edge.
    const hasContentContainer = contentContainerClassName != null || contentContainerStyle != null;
    return (
      <View className={cn("min-h-0", className)} style={OVERLAY_BODY_FLEX}>
        {hasContentContainer ? (
          // Basis auto, not flex-1: a content-sized sheet would otherwise collapse this container.
          <View className={cn("min-h-0", contentContainerClassName)} style={[OVERLAY_BODY_FLEX, contentContainerStyle]}>
            {children}
          </View>
        ) : (
          children
        )}
      </View>
    );
  }

  return (
    <ScrollView
      ref={attachScroll}
      className={cn("min-h-0", className)}
      style={OVERLAY_BODY_FLEX}
      // Web shows its scrollbar so a long sheet reads as scrollable.
      showsVerticalScrollIndicator={Platform.OS === "web"}
      // The first tap on a button must act, not only dismiss the keyboard.
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={contentContainerStyle}
      contentContainerClassName={contentContainerClassName}
      stickyHeaderIndices={stickyHeaderIndices}
    >
      {/* A crash in the body keeps the overlay header and its Close button. */}
      <ErrorBoundary section="overlay-body" variant="section" showHome={false}>
        {children}
      </ErrorBoundary>
      {/* Keeps the last lines above the Android navigation bar without overriding sheet padding. */}
      {insets.bottom > 0 ? <View style={{ height: insets.bottom }} /> : null}
    </ScrollView>
  );
}

type FooterLayout = { reportWrapped: () => void };
const OverlayFooterContext = createContext<FooterLayout | null>(null);

/**
 * A footer action label that reports when it wraps, so the footer stacks its actions full width
 * instead of squeezing them (common with Arabic labels).
 */
export function OverlayFooterLabel({ onLayout, style, ...props }: TextProps) {
  const footer = useContext(OverlayFooterContext);
  const lineHeight = 20;
  return (
    <Text
      {...props}
      style={[{ lineHeight, textAlign: "center" }, style]}
      onLayout={(event: LayoutChangeEvent) => {
        onLayout?.(event);
        if (event.nativeEvent.layout.height > lineHeight * 1.5) footer?.reportWrapped();
      }}
    />
  );
}

export function OverlayFooter({
  children,
  dir: explicitDir,
  isRTL: explicitIsRTL,
  className,
  stacked: forceStacked = false,
}: OverlayFooterProps) {
  const insets = useSafeAreaInsets();
  const dir = useUIDirection(explicitDir);
  const isRTL = explicitIsRTL ?? dir === "rtl";
  const [rowWidth, setRowWidth] = useState(0);
  // The widest row at which a side-by-side label wrapped. Stacking gives labels room so they stop
  // wrapping; keeping the threshold avoids flipping back and forth. A wider footer tries the row again.
  const [wrapThreshold, setWrapThreshold] = useState(0);
  const rowWidthRef = useRef(0);
  const stackedRef = useRef(false);
  const pendingWrap = useRef(false);
  const footerLayout = useMemo<FooterLayout>(
    () => ({
      reportWrapped: () => {
        if (stackedRef.current) return;
        const width = rowWidthRef.current;
        if (width === 0) {
          pendingWrap.current = true;
          return;
        }
        setWrapThreshold((current) => Math.max(current, width));
      },
    }),
    [],
  );
  const stacked =
    forceStacked || (rowWidth > 0 && (rowWidth < OVERLAY_FOOTER_STACK_WIDTH || rowWidth <= wrapThreshold));
  stackedRef.current = stacked;
  const handleRowLayout = (event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next === rowWidthRef.current) return;
    rowWidthRef.current = next;
    setRowWidth(next);
    if (pendingWrap.current) {
      pendingWrap.current = false;
      setWrapThreshold((current) => Math.max(current, next));
    }
  };

  return (
    <View
      className={cn(
        "border-t border-warm-200 dark:border-neutral-800 px-5 pt-4",
        isRTL ? "items-end" : "items-start",
        className,
      )}
      style={{ paddingBottom: Math.max(insets.bottom, 12) }}
    >
      <OverlayFooterContext.Provider value={footerLayout}>
        {stacked ? (
          // Each action sits in its own full-width row, so a flex-1 button fills the width instead of
          // collapsing in the column. Reversed, the main (last) action comes first. A button that does
          // not fill its row sits on the start side: the right in Arabic (GR1-01).
          <View className="w-full gap-3" style={{ flexDirection: "column-reverse" }} onLayout={handleRowLayout}>
            {Children.toArray(children).map((child, index) => (
              <View
                key={index}
                className="w-full"
                style={{ flexDirection: isRTL ? "row-reverse" : "row", direction: "ltr" }}
              >
                {child}
              </View>
            ))}
          </View>
        ) : (
          <View
            className={cn("w-full gap-3", isRTL ? "flex-row-reverse" : "flex-row")}
            style={{ direction: "ltr" }}
            onLayout={handleRowLayout}
          >
            {children}
          </View>
        )}
      </OverlayFooterContext.Provider>
    </View>
  );
}
