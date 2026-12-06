import React from "react";
import * as ReactNative from "react-native";
import { ScrollView, StyleSheet, Text } from "react-native";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { NavigationContainer, NavigationIndependentTree } from "@react-navigation/native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { AppNavigation } from "@/components/ui/AppNavigation";
import { ScreenScrollView } from "@/components/ui/ScreenContent";
import { ChromeProvider } from "@/lib/ui/chrome";

// PHONE-2 G5: on a fresh install, Home's last card rested under the floating tab bar and its title
// read between the tab labels. Home's scroll view now ends at the bar's top.
jest.mock("react-native-reanimated", () => {
  const RN = require("react-native");
  const { ReduceMotion } = jest.requireActual("react-native-reanimated/src/commonTypes");
  return {
    __esModule: true,
    default: { View: RN.View, createAnimatedComponent: (component: unknown) => component },
    ReduceMotion,
    useSharedValue: (initial: number) => ({ value: initial }),
    useAnimatedStyle: (read: () => object) => read(),
    withTiming: (value: number) => value,
    withSpring: (value: number) => value,
  };
});
jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({ isDark: false, isRTL: false, themeSurface: "#fff" }),
  withThemeOpacity: (color: string) => color,
}));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: () => ({ user: null, profile: null }) }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));

const Tabs = createBottomTabNavigator<{ home: undefined; mushaf: undefined }>();

function Home() {
  return (
    <ScreenScrollView testID="home-scroll" clearTabBar>
      <Text>Save your progress to your account</Text>
    </ScreenScrollView>
  );
}

function Mushaf() {
  return <Text>Mushaf screen</Text>;
}

function fixture() {
  return (
    <ChromeProvider>
      <NavigationIndependentTree>
        <NavigationContainer>
          <Tabs.Navigator
            screenOptions={{ headerShown: false, animation: "none" }}
            tabBar={(props) => <AppNavigation {...props} />}
          >
            <Tabs.Screen name="home" component={Home} options={{ title: "Home" }} />
            <Tabs.Screen name="mushaf" component={Mushaf} options={{ title: "Mushaf" }} />
          </Tabs.Navigator>
        </NavigationContainer>
      </NavigationIndependentTree>
    </ChromeProvider>
  );
}

const marginBottom = () => StyleSheet.flatten(screen.UNSAFE_getByType(ScrollView).props.style)?.marginBottom ?? 0;

/** The floating bar: the one view that measures itself and floats with the bar's radius. */
function bottomBar() {
  return screen.UNSAFE_root.findAll(
    (node) => typeof node.props.onLayout === "function" && StyleSheet.flatten(node.props.style)?.borderRadius === 28,
  )[0];
}

let width = 390;
beforeEach(() => {
  width = 390;
  jest
    .spyOn(ReactNative, "useWindowDimensions")
    .mockImplementation(() => ({ width, height: 900, scale: 1, fontScale: 1 }));
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe("tab screens end above the floating bottom bar (PHONE-2 G5)", () => {
  it("ends Home's scroll view at the bar's top, measured with its bottom offset", async () => {
    render(fixture());
    await act(async () => {});
    expect(marginBottom()).toBe(0);
    // The bar is 58 dp tall and floats 10 dp above the bottom edge (no safe area in this fixture).
    await act(async () => {
      fireEvent(bottomBar(), "layout", { nativeEvent: { layout: { x: 12, y: 0, width: 366, height: 58 } } });
    });
    expect(marginBottom()).toBe(68);
    // A taller bar, as at a larger font scale, moves the end with it.
    await act(async () => {
      fireEvent(bottomBar(), "layout", { nativeEvent: { layout: { x: 12, y: 0, width: 366, height: 72.4 } } });
    });
    expect(marginBottom()).toBe(83);
  });

  it("gives back the room once the bar is gone, as under the side panel from 768 px", async () => {
    const phone = render(fixture());
    await act(async () => {});
    await act(async () => {
      fireEvent(bottomBar(), "layout", { nativeEvent: { layout: { x: 12, y: 0, width: 366, height: 58 } } });
    });
    expect(marginBottom()).toBe(68);
    phone.unmount();
    width = 900;
    render(fixture());
    await act(async () => {});
    expect(marginBottom()).toBe(0);
  });
  it("uses the clearance on Home", () => {
    const home = require("node:fs").readFileSync(
      require("node:path").join(process.cwd(), "app/(tabs)/home.tsx"),
      "utf8",
    );
    expect(home).toMatch(/<ScreenScrollView[^>]*\bclearTabBar\b/);
  });
});
