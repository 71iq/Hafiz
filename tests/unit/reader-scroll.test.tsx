import { renderHook } from "@testing-library/react-native";
import { useMushafChromeGestures } from "@/components/mushaf/useMushafChromeGestures";

it("ignores position corrections and requires sustained upward travel to reveal the toolbar", () => {
  const setChromeVisible = jest.fn();
  const { result } = renderHook(() =>
    useMushafChromeGestures({
      isFocused: true,
      chromeVisible: false,
      setChromeVisible,
      focusModeActive: false,
      focusModePlaying: false,
      focusControlsVisible: false,
      revealFocusControls: jest.fn(),
      pauseFocusAutoScroll: jest.fn(),
      windowHeight: 844,
      tabMushafLabel: "Mushaf",
      readerInteractionSelector: "button",
      lastScrollYRef: { current: 500 },
      touchMovedRef: { current: false },
      tapRevealGuardUntilRef: { current: 0 },
      suspendFollowRef: { current: jest.fn() },
      markDeliberateMovement: jest.fn(),
      clearArrival: jest.fn(),
    }),
  );
  const scroll = (y: number) => result.current.handleScrollChrome({ nativeEvent: { contentOffset: { y } } });
  scroll(450);
  expect(setChromeVisible).not.toHaveBeenCalled();
  const touch = result.current.readerTapProps as Record<string, (event: object) => void>;
  touch.onTouchStart({ nativeEvent: { touches: [{ pageY: 100, pageX: 0 }] } });
  touch.onTouchMove({ nativeEvent: { touches: [{ pageY: 115, pageX: 0 }] } });
  scroll(438);
  expect(setChromeVisible).not.toHaveBeenCalled();
  scroll(425);
  expect(setChromeVisible).toHaveBeenCalledWith(true);
});
