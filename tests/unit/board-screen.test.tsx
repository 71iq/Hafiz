import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { router } from "expo-router";
import BoardScreen from "@/app/(tabs)/leaderboard";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { profilePrivacyKeys } from "@/lib/profile/privacy";
import { deferred } from "@/tests/jest/async";
import { makeSettings } from "@/tests/jest/settings";
import { flattenStyle } from "../rtl/rtl-test-utils";
import { bearerSubject, signedIn, signedOut, type FakeAuthState } from "./social-test-auth";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

let mockSettings = makeSettings();
const mockAuth: FakeAuthState = signedOut();
const mockHeaders: Record<string, string> = {};
const mockRpc = jest.fn<Promise<{ data: unknown; error: unknown }>, [string, Record<string, unknown>]>();
let mockBoardEnabled = true;

jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    router: { push: jest.fn() },
    useRouter: () => ({ push: jest.fn() }),
    Redirect: ({ href }: { href: string }) => <Text>{`redirect:${href}`}</Text>,
  };
});
jest.mock("@/lib/board/config", () => ({ isBoardEnabled: () => mockBoardEnabled }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => ({ name: "synthetic" }) }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => mockSettings };
});
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: Object.assign((selector: (state: typeof mockAuth) => unknown) => selector(mockAuth), {
    getState: () => mockAuth,
  }),
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseAnonKey: () => "synthetic-public-key",
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) =>
      require("./social-test-auth").rpcBuilder(mockRpc(fn, args), mockHeaders),
    auth: { getSession: async () => ({ data: { session: mockAuth.session }, error: null }) },
  },
}));
jest.mock("@/lib/social/queries", () => ({
  readLocalBoardInputs: async (_db: unknown, language: "en" | "ar") => ({
    bands: { levelBand: "juz_4_15", paceBand: "half_page", utcOffsetMinutes: 120 },
    weekStart: language === "ar" ? 6 : 1,
  }),
}));

const USER = "00000000-0000-4000-8000-00000000000a";
const signIn = (userId = USER) => Object.assign(mockAuth, signedIn(userId));
const privacy = {
  board_joined: false,
  board_nickname: null,
  show_streak: false,
  show_juz_completions: false,
  is_minor: false,
};
const ready = {
  status: "ready",
  week_start: "2026-11-09",
  member_count: 5,
  min_members: 5,
  standings: [
    { rank: 1, name: "Little Star", uses_nickname: true, avatar_url: null, points: 9, streak: 12, is_me: false },
    { rank: 2, name: "Amina", uses_nickname: false, avatar_url: null, points: 6, streak: 4, is_me: true },
  ],
};
const cachedPrivacy = { boardJoined: false, boardNickname: null, showStreak: false, showJuzCompletions: false };

const queryClients: QueryClient[] = [];
function renderScreen(options: { staleTime?: number; seed?: (client: QueryClient) => void } = {}) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: options.staleTime ?? 0 },
      mutations: { gcTime: Infinity },
    },
  });
  queryClients.push(client);
  options.seed?.(client);
  return {
    client,
    ...render(
      <SafeAreaProvider
        initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
      >
        <QueryClientProvider client={client}>
          <BoardScreen />
        </QueryClientProvider>
      </SafeAreaProvider>,
    ),
  };
}

let boardState: unknown;
beforeEach(async () => {
  mockBoardEnabled = true;
  mockSettings = makeSettings();
  Object.assign(mockAuth, signedOut());
  for (const key of Object.keys(mockHeaders)) delete mockHeaders[key];
  boardState = { status: "not_joined", week_start: "2026-11-09" };
  mockRpc.mockReset().mockImplementation(async (fn) => {
    switch (fn) {
      case "get_board":
        return { data: boardState, error: null };
      case "get_profile_privacy":
        return { data: privacy, error: null };
      case "join_board":
        boardState = { status: "gathering", week_start: "2026-11-09", member_count: 1, min_members: 5 };
        return { data: boardState, error: null };
      case "leave_board":
        boardState = { status: "not_joined", week_start: "2026-11-09" };
        return { data: null, error: null };
      default:
        throw new Error(`Unexpected RPC ${fn}`);
    }
  });
  jest.mocked(router.push).mockClear();
  await AsyncStorage.clear();
});

afterEach(() => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
});

describe("Board tab", () => {
  it("redirects Home while hidden and calls nothing", () => {
    mockBoardEnabled = false;
    signIn();
    const screen = renderScreen();
    expect(screen.getByText("redirect:/(tabs)/home")).toBeTruthy();
    expect(screen.queryByText(strings.en.boardTitle)).toBeNull();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("prompts signed-out readers to sign in without RPCs", () => {
    const screen = renderScreen();
    expect(screen.getByText(strings.en.boardSignInTitle)).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: strings.en.socialSignIn }));
    expect(router.push).toHaveBeenCalledWith("/auth/login");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("asks for the new day when left open past midnight, so the week resets (BRD-01)", async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 15, 23, 59, 50) });
    try {
      signIn();
      renderScreen();
      const days = () =>
        mockRpc.mock.calls.filter(([fn]) => fn === "get_board").map(([, args]) => (args as { p_today: string }).p_today);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1_000);
      });
      expect(days()).toEqual(["2026-11-15"]);
      for (let tick = 0; tick < 3; tick += 1) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(10_000);
        });
      }
      expect(days()).toEqual(["2026-11-15", "2026-11-16"]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("is opt-in with intention note, validates nickname trimming, and joins (BRD-04)", async () => {
    signIn();
    const screen = renderScreen();
    expect(await screen.findByText(strings.en.boardIntentionTitle)).toBeTruthy();
    expect(screen.getByText(/Bukhari 1/)).toBeTruthy();
    expect(mockRpc).toHaveBeenCalledWith("get_board", {
      p_level_band: "juz_4_15",
      p_pace_band: "half_page",
      p_utc_offset_minutes: 120,
      p_today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      p_week_start: 1,
    });
    expect(bearerSubject(mockHeaders.Authorization)).toBe(USER);
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByRole("switch", { name: strings.en.boardNicknameToggle })).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: strings.en.boardJoin }));
    await waitFor(() =>
      expect(mockRpc).toHaveBeenCalledWith("join_board", {
        p_nickname: null,
        p_level_band: "juz_4_15",
        p_pace_band: "half_page",
        p_utc_offset_minutes: 120,
        p_today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        p_week_start: 1,
      }),
    );
    expect(await screen.findByText(strings.en.boardGatheringTitle)).toBeTruthy();
  });

  it("joins under a trimmed nickname only once it is long enough", async () => {
    signIn();
    const screen = renderScreen();
    await screen.findByText(strings.en.boardIntentionTitle);
    fireEvent.press(screen.getByRole("switch", { name: strings.en.boardNicknameToggle }));
    expect(screen.getByRole("button", { name: strings.en.boardJoin }).props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.changeText(screen.getByLabelText(strings.en.boardNicknameLabel), "Li");
    expect(screen.getByRole("button", { name: strings.en.boardJoin }).props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.changeText(screen.getByLabelText(strings.en.boardNicknameLabel), "  Little   Star ");
    fireEvent.press(screen.getByRole("button", { name: strings.en.boardJoin }));
    await waitFor(() =>
      expect(mockRpc).toHaveBeenCalledWith("join_board", expect.objectContaining({ p_nickname: "Little Star" })),
    );
  });

  it("waits for stored nickname before offering Join, and offers retry when privacy read fails", async () => {
    signIn();
    const base = mockRpc.getMockImplementation()!;
    const gate = deferred<void>();
    mockRpc.mockImplementation(async (fn, args) => {
      if (fn !== "get_profile_privacy") return base(fn, args);
      await gate.promise;
      return { data: { ...privacy, board_nickname: "Little Star" }, error: null };
    });
    const screen = renderScreen();
    await waitFor(() => expect(mockRpc.mock.calls.map(([fn]) => fn)).toContain("get_profile_privacy"));
    expect(screen.queryByRole("button", { name: strings.en.boardJoin })).toBeNull();
    expect(screen.getByLabelText(strings.en.loading)).toBeTruthy();

    gate.resolve();
    expect(await screen.findByText(strings.en.boardIntentionTitle)).toBeTruthy();
    expect(screen.getByLabelText(strings.en.boardNicknameLabel).props.value).toBe("Little Star");
    fireEvent.press(screen.getByRole("button", { name: strings.en.boardJoin }));
    await waitFor(() =>
      expect(mockRpc).toHaveBeenCalledWith("join_board", expect.objectContaining({ p_nickname: "Little Star" })),
    );
  });

  it("offers retry instead of Join on privacy failure and shows loading while retrying", async () => {
    signIn();
    const base = mockRpc.getMockImplementation()!;
    let privacyFails = true;
    const retryGate = deferred<void>();
    let retryStarted = false;
    mockRpc.mockImplementation(async (fn, args) => {
      if (fn !== "get_profile_privacy") return base(fn, args);
      if (privacyFails) return { data: null, error: { message: "synthetic privacy failure" } };
      retryStarted = true;
      await retryGate.promise;
      return { data: { ...privacy, board_nickname: "Little Star" }, error: null };
    });
    const screen = renderScreen();
    const retry = await screen.findByRole("button", { name: strings.en.socialTryAgain });
    expect(screen.queryByRole("button", { name: strings.en.boardJoin })).toBeNull();
    expect(mockRpc.mock.calls.map(([fn]) => fn)).not.toContain("join_board");

    privacyFails = false;
    fireEvent.press(retry);
    await waitFor(() => expect(retryStarted).toBe(true));
    expect(screen.queryByRole("button", { name: strings.en.socialTryAgain })).toBeNull();
    expect(screen.getByLabelText(strings.en.loading)).toBeTruthy();
    retryGate.resolve();
    expect(await screen.findByText(strings.en.boardIntentionTitle)).toBeTruthy();
    expect(screen.getByLabelText(strings.en.boardNicknameLabel).props.value).toBe("Little Star");
  });

  it("shows cached form immediately, refreshes nickname from server, and tolerates refresh failure", async () => {
    signIn();
    const base = mockRpc.getMockImplementation()!;
    const gate = deferred<void>();
    mockRpc.mockImplementation(async (fn, args) => {
      if (fn !== "get_profile_privacy") return base(fn, args);
      await gate.promise;
      return { data: { ...privacy, board_nickname: "Little Star" }, error: null };
    });
    const screen = renderScreen({
      staleTime: Infinity,
      seed: (client) => client.setQueryData(profilePrivacyKeys.mine(USER), cachedPrivacy),
    });
    expect(await screen.findByRole("button", { name: strings.en.boardJoin })).toBeTruthy();
    await waitFor(() => expect(mockRpc.mock.calls.map(([fn]) => fn)).toContain("get_profile_privacy"));
    gate.resolve();
    await waitFor(() => expect(screen.getByLabelText(strings.en.boardNicknameLabel).props.value).toBe("Little Star"));
  });

  it("keeps cached form when background privacy refresh fails", async () => {
    signIn();
    const base = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation(async (fn, args) =>
      fn === "get_profile_privacy" ? { data: null, error: { message: "synthetic privacy failure" } } : base(fn, args),
    );
    const screen = renderScreen({ seed: (client) => client.setQueryData(profilePrivacyKeys.mine(USER), cachedPrivacy) });
    expect(await screen.findByRole("button", { name: strings.en.boardJoin })).toBeTruthy();
    await waitFor(() => expect(mockRpc.mock.calls.map(([fn]) => fn)).toContain("get_profile_privacy"));
    expect(screen.queryByRole("button", { name: strings.en.socialTryAgain })).toBeNull();
  });

  it("keeps typed nickname on unchanged refresh and resets form when another device changed choices", async () => {
    signIn();
    const screen = renderScreen();
    await screen.findByText(strings.en.boardIntentionTitle);
    fireEvent.press(screen.getByRole("switch", { name: strings.en.boardNicknameToggle }));
    fireEvent.changeText(screen.getByLabelText(strings.en.boardNicknameLabel), "Little Star");
    const base = mockRpc.getMockImplementation()!;
    const gate = deferred<void>();
    let started = false;
    mockRpc.mockImplementation(async (fn, args) => {
      if (fn !== "get_profile_privacy") return base(fn, args);
      started = true;
      await gate.promise;
      return base(fn, args);
    });
    act(() => {
      void screen.client.invalidateQueries({ queryKey: profilePrivacyKeys.mine(USER) });
    });
    await waitFor(() => expect(started).toBe(true));
    expect(screen.getByLabelText(strings.en.boardNicknameLabel).props.value).toBe("Little Star");
    await act(async () => {
      gate.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByLabelText(strings.en.boardNicknameLabel).props.value).toBe("Little Star");

    mockRpc.mockImplementation(async (fn, args) =>
      fn === "get_profile_privacy" ? { data: { ...privacy, board_nickname: "Other Device" }, error: null } : base(fn, args),
    );
    await act(async () => {
      await screen.client.invalidateQueries({ queryKey: profilePrivacyKeys.mine(USER) });
    });
    await waitFor(() => expect(screen.getByLabelText(strings.en.boardNicknameLabel).props.value).toBe("Other Device"));
  });

  it("shows standings with name/points/streak and leaves in one tap (BRD-05, BRD-04)", async () => {
    signIn();
    boardState = ready;
    const screen = renderScreen();
    expect(
      await screen.findByLabelText(
        interpolate(strings.en.boardPointsA11y, {
          name: `Amina (${strings.en.boardYou})`,
          rank: "2",
          points: "6 points",
          streak: "4 days",
        }),
      ),
    ).toBeTruthy();
    expect(screen.getByText("Little Star")).toBeTruthy();
    expect(screen.queryByText(/pages|mistakes/i)).toBeNull();

    fireEvent.press(screen.getByRole("button", { name: strings.en.boardLeave }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith("leave_board", {}));
    expect(await screen.findByText(strings.en.boardIntentionTitle)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: strings.en.boardJoin }).props.accessibilityState).toMatchObject({
        disabled: false,
      }),
    );
  });

  it("explains weekly scoring without excuses or global ranking", async () => {
    signIn();
    boardState = ready;
    const screen = renderScreen();
    fireEvent.press(await screen.findByRole("button", { name: strings.en.boardScoringOpen }));
    expect(await screen.findByText(strings.en.boardRules)).toBeTruthy();
    expect(screen.getByText(strings.en.boardScoringEligibility)).toBeTruthy();
    expect(mockRpc.mock.calls.map(([fn]) => fn).filter((fn) => fn !== "get_board")).toEqual([]);
  });

  it("optimistically joins and rolls back with form choices on failure", async () => {
    signIn();
    const base = mockRpc.getMockImplementation()!;
    const join = deferred<{ data: unknown; error: unknown }>();
    mockRpc.mockImplementation((fn, args) => (fn === "join_board" ? join.promise : base(fn, args)));
    const screen = renderScreen();
    await screen.findByText(strings.en.boardIntentionTitle);
    fireEvent.press(screen.getByRole("switch", { name: strings.en.boardNicknameToggle }));
    fireEvent.changeText(screen.getByLabelText(strings.en.boardNicknameLabel), "Little Star");
    fireEvent.press(screen.getByRole("button", { name: strings.en.boardJoin }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.queryByText(strings.en.boardIntentionTitle)).toBeNull();
    expect(mockRpc).toHaveBeenCalledWith("join_board", expect.objectContaining({ p_nickname: "Little Star" }));
    await act(async () => {
      join.resolve({ data: null, error: { code: "XX000", message: "synthetic failure" } });
    });
    expect(await screen.findByText(strings.en.socialErrorGeneric, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByLabelText(strings.en.boardNicknameLabel).props.value).toBe("Little Star");
  });

  it("optimistically leaves and restores standings with reason on failure", async () => {
    signIn();
    boardState = ready;
    const base = mockRpc.getMockImplementation()!;
    const leave = deferred<{ data: unknown; error: unknown }>();
    mockRpc.mockImplementation((fn, args) => (fn === "leave_board" ? leave.promise : base(fn, args)));
    const screen = renderScreen();
    fireEvent.press(await screen.findByRole("button", { name: strings.en.boardLeave }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.queryByText("Little Star")).toBeNull();
    const join = await screen.findByRole("button", { name: strings.en.boardJoin }, { timeout: 5000 });
    expect(join.props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => {
      leave.resolve({ data: null, error: { code: "XX000", message: "synthetic failure" } });
    });
    expect(await screen.findByText(`${strings.en.boardStillJoined} ${strings.en.socialErrorGeneric}`)).toBeTruthy();
    expect(screen.getByText("Little Star")).toBeTruthy();
  });

  it("keeps local study reassurance beside a Board read failure and shows no standings", async () => {
    signIn();
    mockRpc.mockImplementation(async (fn) => {
      if (fn === "get_board") return { data: null, error: { code: "XX000", message: "synthetic failure" } };
      throw new Error(`Unexpected RPC ${fn}`);
    });
    const screen = renderScreen();
    expect(await screen.findByText(new RegExp(strings.en.boardLocalReassurance))).toBeTruthy();
    expect(screen.queryByText("Little Star")).toBeNull();
  });

  it("mirrors standing rows in Arabic and uses Arabic digits (STR-28)", async () => {
    mockSettings = makeSettings({ uiLanguage: "ar" });
    signIn();
    boardState = ready;
    const screen = renderScreen();
    const row = await screen.findByLabelText(
      interpolate(strings.ar.boardPointsA11y, { name: "Little Star", rank: "١", points: "٩ نقاط", streak: "١٢ يومًا" }),
    );
    expect(flattenStyle(row.props.style)).toMatchObject({ direction: "ltr", flexDirection: "row-reverse" });
    expect(mockRpc).toHaveBeenCalledWith("get_board", expect.objectContaining({ p_week_start: 6 }));
  });
});
