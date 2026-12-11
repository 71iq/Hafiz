jest.mock("react-native/Libraries/Animated/NativeAnimatedHelper", () => ({}), {
  virtual: true,
});

// Silence Expo Go's SDK 53 push-token warning triggered at module load whenever expo-notifications
// is imported under Jest (spurious in unit tests and forces expensive code-frame disk reads).
jest.mock("expo-notifications/build/warnOfExpoGoPushUsage", () => ({
  warnOfExpoGoPushUsage: () => {},
}));

// NetInfo has no native module under Jest; use the library's own mock unless a test mocks it itself.
jest.mock("@react-native-community/netinfo", () => require("@react-native-community/netinfo/jest/netinfo-mock.js"));

// Match useReducedMotionPreference's conservative initial value (`true`) by default so rendering
// UI primitives outside reduced-motion tests doesn't emit un-acted microtask transitions.
// Reduced-motion suites override this via `createReducedMotionHarness()`.
{
  const { AccessibilityInfo } = require("react-native");
  if (AccessibilityInfo) {
    AccessibilityInfo.isReduceMotionEnabled = jest.fn(() => Promise.resolve(true));
  }
}

// AsyncStorage has no native module under Jest either; the library's own in-memory mock stands in
// unless a test mocks it itself.
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// @testing-library/react-native's waitFor/findBy* polls every 50ms by default even when mocked
// promises settle on the very next microtask. Using a 5ms poll interval under real timers (while
// preserving the 50ms default under fake timers or explicit options) removes ~10x idle sleep.
jest.mock("@testing-library/react-native/build/wait-for", () => {
  const actual = jest.requireActual("@testing-library/react-native/build/wait-for");
  const { jestFakeTimersAreEnabled } = jest.requireActual("@testing-library/react-native/build/helpers/timers");
  const wrapped = (expectation: unknown, options?: { interval?: number }) => {
    if (options?.interval !== undefined || jestFakeTimersAreEnabled()) {
      return actual.default(expectation, options);
    }
    return actual.default(expectation, { ...options, interval: 5 });
  };
  return { ...actual, __esModule: true, default: wrapped };
});

// lucide-react-native's CJS barrel eagerly requires all 3,378 icon files (~600 MB RAM and several
// seconds of vm.Script compilation per test suite). A cached Proxy keeps stable component identity
// for `UNSAFE_getByType(Icon)` and prop assertions while any test can still override with jest.mock.
jest.mock("lucide-react-native", () => {
  const React = require("react");
  const icons = new Map<string, React.ComponentType<Record<string, unknown>>>();
  return new Proxy(
    { __esModule: true },
    {
      get(target: Record<string, unknown>, prop: string | symbol) {
        if (prop in target) return target[prop as string];
        if (typeof prop !== "string" || prop === "then") return undefined;
        let Icon = icons.get(prop);
        if (!Icon) {
          Icon = function LucideIconMock(props: Record<string, unknown>) {
            return React.createElement("Svg", props);
          };
          Icon.displayName = prop;
          icons.set(prop, Icon);
        }
        return Icon;
      },
    },
  );
});

// Prevent Jest's pretty-format from walking React 19's circular Fiber graph on intermediate
// `waitFor(() => expect(queryBy...).toBeNull())` polls, which otherwise spends seconds and hundreds
// of megabytes serializing the full Fiber tree on every rejected poll.
if ((globalThis as { __HAFIZ_IS_TSX_TEST__?: boolean }).__HAFIZ_IS_TSX_TEST__) {
  try {
    const React = require("react");
    // React 19 dev mode allocates a 100-frame `Error("react-stack-top-frame")` and
    // `console.createTask(...)` on every jsx/jsxs/createElement call up to 10,000 per commit.
    // Engaging React's built-in overflow fast-path preserves all dev warnings, act() checks,
    // and full failure stack traces while eliminating ~20% of TSX test CPU time.
    const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    if (internals && "recentlyCreatedOwnerStacks" in internals) {
      Object.defineProperty(internals, "recentlyCreatedOwnerStacks", {
        configurable: true,
        get: () => 1e4,
        set: () => {},
      });
    }
    const TestRenderer = require("react-test-renderer");
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prevAct = g.IS_REACT_ACT_ENVIRONMENT;
    const prevError = console.error;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    console.error = () => {};
    let renderer: { root: unknown; unmount: () => void } | undefined;
    try {
      TestRenderer.act(() => {
        renderer = TestRenderer.create(React.createElement("View"));
      });
      const proto = renderer ? Object.getPrototypeOf(renderer.root) : null;
      if (proto && typeof proto.toJSON !== "function") {
        Object.defineProperty(proto, "toJSON", {
          configurable: true,
          enumerable: false,
          value(this: { type?: unknown }) {
            const name =
              typeof this.type === "string"
                ? this.type
                : ((this.type as { displayName?: string; name?: string } | null)?.displayName ??
                  (this.type as { name?: string } | null)?.name ??
                  "Component");
            return `ReactTestInstance<${name}>`;
          },
        });
      }
      TestRenderer.act(() => {
        renderer?.unmount();
      });
    } finally {
      console.error = prevError;
      g.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  } catch {
    // Suites without react-test-renderer skip this safely.
  }
}
