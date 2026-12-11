// Lightweight setup for pure-Node unit tests that transitively import `Platform`, AsyncStorage, or
// NetInfo without rendering React Native UI. Skips the heavy `react-native/jest/setup.js` and
// `jest-expo/src/preset/setup.js` environments.
jest.mock("@react-native-community/netinfo", () => require("@react-native-community/netinfo/jest/netinfo-mock.js"));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("react-native", () => {
  const Platform = {
    OS: "ios",
    Version: "18.0",
    isTV: false,
    select: <T>(specifics: { ios?: T; native?: T; default?: T }): T | undefined =>
      "ios" in specifics ? specifics.ios : "native" in specifics ? specifics.native : specifics.default,
  };
  return {
    Platform,
    NativeModules: {},
    TurboModuleRegistry: { get: () => null, getEnforcing: () => ({}) },
    AppState: { currentState: "active", addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
    Dimensions: {
      get: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
      addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    },
    Linking: { openURL: jest.fn(async () => undefined), canOpenURL: jest.fn(async () => true) },
    StyleSheet: {
      create: <T>(styles: T): T => styles,
      flatten: (style: unknown) =>
        Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : (style ?? {}),
      hairlineWidth: 0.5,
    },
    I18nManager: { isRTL: false, allowRTL: jest.fn(), forceRTL: jest.fn() },
    Appearance: {
      getColorScheme: () => "light",
      addChangeListener: jest.fn(() => ({ remove: jest.fn() })),
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: jest.fn(async () => false),
      addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
  };
});
