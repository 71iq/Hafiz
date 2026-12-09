import React, { StrictMode, type ReactNode } from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { QueryClient } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import { ProfileModalContent, resetFailedProfileDraftForTests } from "@/components/profile/ProfileModalContent";
import { authCommands } from "@/lib/auth/commands";
import { useAuthStore as mockAuthStore } from "@/lib/auth/store";
import type { Profile } from "@/lib/auth/types";
import { strings } from "@/lib/i18n/strings";
import { deferred } from "../jest/async";
import { makeProfile, makeSession } from "../jest/auth";

type Response = { data: Profile | null; error: Error | null };
let mockQueryClient: QueryClient;
let mockSave: () => void;
let mockCloseEdit: () => void;
let mockRootClose: () => void;
let mockNameChange: (value: string) => void;
let mockRestorePause: "pending_consent" | "cancelled" | null = null;
const mockWrite = jest.fn<Promise<Response>, [unknown]>();
const mockUpload = jest.fn<Promise<string>, [string, unknown]>();
const mockPermission = jest.fn();
const mockPicker = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockNotice = jest.fn();
const mockDb = { getFirstAsync: jest.fn(async () => ({ count: 0 })) };
const mockRouter = { canGoBack: () => true, back: mockBack, replace: mockReplace };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: () => mockPermission(),
  launchImageLibraryAsync: () => mockPicker(),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQuery: () => ({ data: undefined, isLoading: false }),
  useQueryClient: () => mockQueryClient,
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseAnonKey: () => "synthetic-public-key",
  supabase: {
    from: () => {
      let updating = false,
        patch: unknown;
      const chain = {
        select: () => chain,
        eq: () => chain,
        update: (v: unknown) => ((updating = true), (patch = v), chain),
        maybeSingle: async () => ({ data: mockAuthStore.getState().profile, error: null }),
        single: () => (updating ? mockWrite(patch) : Promise.resolve({ data: mockAuthStore.getState().profile, error: null })),
      };
      return chain;
    },
  },
}));
jest.mock("@/lib/auth/oauth", () => ({ startAppOAuth: jest.fn() }));
jest.mock("@/lib/auth/config", () => ({ isEmailAuthFlowsEnabled: () => true }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfSyncEnabled: () => false, isQfLoginEnabled: () => false }));
jest.mock("@/lib/quran-foundation/user", () => ({ connectQfFromSession: jest.fn() }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/i18n/useStrings", () => ({ useStrings: () => jest.requireActual("@/lib/i18n/strings").strings.en }));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({
    isDark: false,
    isRTL: false,
    uiLanguage: "en",
    themeColors: { surfaceLow: "white", surfaceBright: "white", surfaceHigh: "white" },
  }),
}));
jest.mock("@/lib/achievements/queries", () => ({ getRecentUnlocks: async () => [] }));
jest.mock("@/lib/fsrs/queries", () => ({ getReviewStats: async () => ({ activity: [], activeDays: 0, totalReviews: 0 }) }));
jest.mock("@/lib/fsrs/leaderboard-sync", () => ({ updateProfileStats: async () => undefined }));
jest.mock("@/lib/fsrs/review-events", () => ({ subscribeReviewActivity: () => () => undefined }));
jest.mock("@/lib/sync/events", () => ({
  subscribeSyncCompleted: () => () => undefined,
  subscribeSyncQueued: () => () => undefined,
}));
jest.mock("@/lib/leaderboard/api", () => ({
  fetchPublicProfile: async () => null,
  fetchPublicAchievementUnlocks: async () => [],
  fetchPublicSurahProgress: async () => [],
}));
jest.mock("@/lib/profile/privacy", () => ({
  fetchProfileSummary: async () => null,
  fetchProfilePrivacy: async () => ({ boardJoined: false, boardNickname: null, showStreak: false, showJuzCompletions: false }),
  profilePrivacyKeys: {
    summary: (viewer: string | null, target: string) => ["profileSummary", viewer, target],
    mine: (userId: string | null) => ["profilePrivacy", userId ?? "signed-out"],
  },
}));
jest.mock("@/lib/profile/avatar", () => ({
  ...jest.requireActual("@/lib/profile/avatar"),
  uploadProfileAvatar: (id: string, asset: unknown) => mockUpload(id, asset),
}));
jest.mock("@/components/ui/OperationNoticeProvider", () => ({ useOptionalOperationNotice: () => mockNotice }));
jest.mock("@/lib/sync/restore-consent", () => ({
  useSyncRestorePause: (userId: string | null) => ({
    paused: userId !== null && mockRestorePause !== null,
    pause: userId !== null ? mockRestorePause : null,
    resuming: false,
    resume: () => undefined,
  }),
}));
jest.mock("@/lib/profile/progress", () => ({
  attachSurahNames: async () => [],
  getDefaultDeckProgress: async () => [],
  getLocalSurahProgress: async () => [],
  summarizeSurahProgress: () => ({ memorized: 0, totalCards: 0, retentionPct: 0 }),
}));
jest.mock("@/components/ui/Button", () => ({
  Button: ({ children, onPress, disabled }: { children: ReactNode; onPress: () => void; disabled: boolean }) => {
    const { Pressable } = jest.requireActual("react-native");
    mockSave = onPress;
    return (
      <Pressable testID="save" accessibilityRole="button" onPress={onPress} disabled={disabled}>
        {children}
      </Pressable>
    );
  },
}));
jest.mock("@/components/ui/Input", () => ({
  Input: (props: { accessibilityLabel?: string; onChangeText?: (value: string) => void }) => {
    if (props.accessibilityLabel === "Display Name" && props.onChangeText) mockNameChange = props.onChangeText;
    const { TextInput } = jest.requireActual("react-native");
    return <TextInput {...props} />;
  },
}));
jest.mock("@/components/ui/ResponsiveOverlay", () => {
  const { View, Pressable, Text } = jest.requireActual("react-native");
  return {
    ResponsiveSheet: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => (
      (mockRootClose = onClose),
      <View>{children}</View>
    ),
    ResponsiveModal: ({ children, open, onClose, avoidKeyboard }: { children: ReactNode; open: boolean; onClose: () => void; avoidKeyboard?: boolean }) => {
      if (avoidKeyboard) mockCloseEdit = onClose;
      return open ? <View>{children}</View> : null;
    },
    OverlayFooter: ({ children }: { children: ReactNode }) => <View>{children}</View>,
    OverlayFooterLabel: ({ children }: { children: ReactNode }) => <Text>{children}</Text>,
    OverlayButton: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
      <Pressable onPress={onPress}>{children}</Pressable>
    ),
    OverlayBody: ({ children }: { children: ReactNode }) => <View>{children}</View>,
    OverlayHeader: ({ actions }: { actions: ReactNode }) => <View>{actions}</View>,
  };
});
jest.mock("@/components/achievements/PublicBadgesGrid", () => ({ PublicBadgesGrid: () => null }));
jest.mock("@/components/progress/ActivityHeatmap", () => ({ ActivityHeatmap: () => null }));
jest.mock("@/components/progress/DefaultDeckProgressChart", () => ({ DefaultDeckProgressChart: () => null }));
jest.mock("@/components/progress/SurahProgressList", () => ({ SurahProgressList: () => null }));
jest.mock("@/components/ui/Card", () => ({ Card: () => null }));
jest.mock("@/components/ui/EmptyState", () => ({ EmptyState: () => null }));
jest.mock("@/components/profile/ProfileAvatar", () => ({ ProfileAvatar: () => null }));
jest.mock("@/components/profile/ProfileNotesManager", () => ({ ProfileNotesManager: () => null }));
jest.mock("@/components/profile/ProfileStatCard", () => ({ ProfileStatCard: () => null }));

const en = strings.en;
let sequence = 0;
const uid = (id: "a" | "b") => makeSession(id === "a" ? 1 : 2).user.id;
const session = (id: "a" | "b"): Session => makeSession(id === "a" ? 1 : 2, ++sequence);
const profile = (id: "a" | "b", name = `Name-${id}`): Profile =>
  makeProfile(uid(id), { username: id, display_name: name }) as Profile;
const activate = (value: Session | null, current: Profile | null) =>
  mockAuthStore.setState({ user: value?.user ?? null, session: value, profile: current });
const flush = () =>
  act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
const saveDisabled = (screen: ReturnType<typeof render>) =>
  screen.getByTestId("save").props.accessibilityState?.disabled ?? screen.getByTestId("save").props.disabled;
const pickAsset = (asset = { uri: "file:synthetic", width: 10, height: 10 }) =>
  mockPicker.mockResolvedValue({ canceled: false, assets: [asset] });
async function open(strict = false) {
  const screen = render(strict ? <StrictMode><ProfileModalContent /></StrictMode> : <ProfileModalContent />);
  await flush();
  fireEvent.press(screen.getByLabelText(en.profileEditAction));
  await flush();
  return screen;
}
const change = (screen: ReturnType<typeof render>, value = "Changed A") =>
  fireEvent.changeText(screen.getByLabelText(en.authDisplayName), value);

beforeEach(() => {
  resetFailedProfileDraftForTests();
  mockNotice.mockReset();
  mockRestorePause = null;
  mockQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  activate(session("a"), profile("a"));
  mockAuthStore.setState({ isLoading: false, error: null, isInitialized: true });
  mockWrite.mockReset();
  mockUpload.mockReset();
  mockPermission.mockReset().mockResolvedValue({ granted: true });
  mockPicker.mockReset().mockResolvedValue({ canceled: true, assets: [] });
  mockBack.mockClear();
  mockReplace.mockClear();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  mockQueryClient.clear();
  activate(null, null);
  jest.restoreAllMocks();
});

it("saves trimmed profile optimistically, survives concurrent fetchProfile, works in StrictMode, and guards duplicate/stale callbacks", async () => {
  const pending = deferred<Response>();
  mockWrite.mockReturnValue(pending.promise);
  const s1 = await open();
  change(s1, "  Changed A  ");
  const save = mockSave;
  await act(async () => {
    void save();
    void save();
  });
  expect(s1.queryByLabelText(en.authDisplayName)).toBeNull();
  expect(mockNotice).toHaveBeenCalledWith(en.profileSaved);
  expect(mockAuthStore.getState().profile?.display_name).toBe("Changed A");
  await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(1));
  expect(mockWrite).toHaveBeenCalledWith({ display_name: "Changed A" });
  await act(async () => void (await mockAuthStore.getState().fetchProfile()));
  expect(mockAuthStore.getState().profile?.display_name).toBe("Changed A");
  await act(async () => pending.resolve({ data: profile("a", "Changed A"), error: null }));
  await flush();
  expect(mockWrite).toHaveBeenCalledTimes(1);
  expect(mockQueryClient.getQueryData(["publicProfile", uid("a")])).toEqual(profile("a", "Changed A"));
  s1.unmount();

  activate(session("a"), profile("a"));
  mockWrite.mockReset().mockResolvedValue({ data: profile("a", "Changed A"), error: null });
  const sStrict = await open(true);
  change(sStrict);
  fireEvent.press(sStrict.getByTestId("save"));
  await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(1));
  sStrict.unmount();

  mockWrite.mockReset();
  const sStale = await open();
  change(sStale);
  const oldSave = mockSave;
  await act(async () => activate(session("b"), profile("b")));
  await act(async () => oldSave());
  expect(mockWrite).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

it.each(["success", "error", "rejection"] as const)(
  "ignores late profile %s after account replacement",
  async (outcome) => {
    const pending = deferred<Response>();
    mockWrite.mockReturnValue(pending.promise);
    const screen = await open();
    change(screen);
    fireEvent.press(screen.getByTestId("save"));
    await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(1));
    await act(async () => activate(session("b"), profile("b")));
    await act(async () => {
      if (outcome === "rejection") pending.reject(new Error("old-save-error"));
      else
        pending.resolve({
          data: outcome === "success" ? profile("a", "old-a") : null,
          error: outcome === "error" ? new Error("old-save-error") : null,
        });
    });
    expect(mockAuthStore.getState().profile?.id).toBe(uid("b"));
    expect(mockQueryClient.getQueryData(["publicProfile", uid("a")])).toBeUndefined();
    expect(mockNotice).toHaveBeenCalledTimes(1);
    expect(mockNotice).toHaveBeenCalledWith(en.profileSaved);
    expect(screen.queryByText(en.profileSaveFailed)).toBeNull();
  },
);

it.each(["packet", "rejection"] as const)(
  "a failed save (%s) rolls back the name and restores the draft on reopen",
  async (outcome) => {
    const err = new Error("current-save-error"),
      pending = deferred<Response>();
    mockWrite.mockReturnValue(pending.promise);
    const screen = await open();
    change(screen);
    fireEvent.press(screen.getByTestId("save"));
    expect(screen.queryByLabelText(en.authDisplayName)).toBeNull();
    expect(mockAuthStore.getState().profile?.display_name).toBe("Changed A");
    expect(mockNotice).toHaveBeenCalledWith(en.profileSaved);
    await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(1));
    await act(async () => {
      if (outcome === "packet") pending.resolve({ data: null, error: err });
      else pending.reject(err);
    });
    await flush();
    expect(mockAuthStore.getState().profile?.display_name).toBe("Name-a");
    expect(mockNotice).toHaveBeenLastCalledWith(en.profileSaveFailedDraftKept);
    expect(mockQueryClient.getQueryData(["publicProfile", uid("a")])).toBeUndefined();
    fireEvent.press(screen.getByLabelText(en.profileEditAction));
    await flush();
    expect(screen.getByLabelText(en.authDisplayName).props.value).toBe("Changed A");
    expect(screen.getByText(en.profileSaveFailed)).toBeTruthy();
    expect(saveDisabled(screen)).toBe(false);
  },
);

it("handles photo upload lifecycle: optimistic close, concurrent second save, reopened failures, retry, removal, permission denial, and validation", async () => {
  const url = "https://synthetic.example.invalid/new.png",
    asset = { uri: "file:synthetic", width: 10, height: 10 };
  const u1 = deferred<string>();
  mockUpload.mockReturnValue(u1.promise);
  mockWrite.mockImplementation(async (patch) => ({
    data: { ...mockAuthStore.getState().profile!, ...(patch as Partial<Profile>) },
    error: null,
  }));
  pickAsset(asset);
  const s1 = await open();
  fireEvent.press(s1.getByText(en.profileChangePhoto));
  await flush();
  fireEvent.press(s1.getByTestId("save"));
  expect(s1.queryByLabelText(en.authDisplayName)).toBeNull();
  expect(mockNotice).toHaveBeenCalledWith(en.profileSaved);
  await waitFor(() => expect(mockUpload).toHaveBeenCalledWith(uid("a"), asset));
  fireEvent.press(s1.getByLabelText(en.profileEditAction));
  await flush();
  change(s1, "New edit");
  fireEvent.press(s1.getByTestId("save"));
  await waitFor(() => expect(mockWrite).toHaveBeenCalledWith({ display_name: "New edit" }));
  expect(mockNotice).toHaveBeenCalledTimes(2);
  await act(async () => u1.resolve(url));
  await flush();
  expect(mockWrite).toHaveBeenCalledWith({ avatar_url: url });
  expect(mockAuthStore.getState().profile).toMatchObject({ display_name: "New edit", avatar_url: url });
  expect(mockQueryClient.getQueryData(["publicProfile", uid("a")])).toMatchObject({ avatar_url: url });
  s1.unmount();

  mockUpload.mockReset();
  mockWrite.mockReset().mockResolvedValue({ data: profile("a"), error: null });
  mockAuthStore.setState({ profile: { ...profile("a"), avatar_url: url } });
  const sRem = await open();
  fireEvent.press(sRem.getByText(en.profileRemovePhoto));
  fireEvent.press(sRem.getByTestId("save"));
  await waitFor(() => expect(mockWrite).toHaveBeenCalledWith({ avatar_url: null }));
  expect(mockUpload).not.toHaveBeenCalled();
  sRem.unmount();

  mockNotice.mockReset();
  mockUpload.mockReset().mockRejectedValueOnce(new Error("upload failed")).mockResolvedValueOnce(url);
  mockWrite.mockReset().mockResolvedValue({ data: { ...profile("a"), avatar_url: url }, error: null });
  const sRetry = await open();
  fireEvent.press(sRetry.getByText(en.profileChangePhoto));
  await flush();
  fireEvent.press(sRetry.getByTestId("save"));
  await waitFor(() => expect(mockNotice).toHaveBeenCalledWith(en.profileSaveFailedDraftKept));
  expect(mockWrite).not.toHaveBeenCalled();
  fireEvent.press(sRetry.getByLabelText(en.profileEditAction));
  await flush();
  expect(sRetry.getByText(en.profilePhotoFailed)).toBeTruthy();
  expect(saveDisabled(sRetry)).toBe(false);
  fireEvent.press(sRetry.getByTestId("save"));
  await flush();
  expect(mockUpload).toHaveBeenCalledTimes(2);
  expect(mockWrite).toHaveBeenCalledWith({ avatar_url: url });
  sRetry.unmount();

  for (const kind of ["photo", "text"] as const) {
    mockNotice.mockReset();
    mockUpload.mockReset();
    mockWrite.mockReset();
    const u = deferred<string>(),
      w = deferred<Response>();
    mockUpload.mockReturnValue(u.promise);
    mockWrite.mockReturnValue(w.promise);
    const sc = await open();
    if (kind === "photo") {
      fireEvent.press(sc.getByText(en.profileChangePhoto));
      await flush();
    } else change(sc);
    fireEvent.press(sc.getByTestId("save"));
    await waitFor(() => expect(kind === "photo" ? mockUpload : mockWrite).toHaveBeenCalledTimes(1));
    fireEvent.press(sc.getByLabelText(en.profileEditAction));
    await flush();
    if (kind === "photo") {
      expect(saveDisabled(sc)).toBe(true);
      await act(async () => u.reject(new Error("upload failed")));
      await flush();
      expect(sc.getByText(en.profilePhotoFailed)).toBeTruthy();
    } else {
      expect(sc.getByLabelText(en.authDisplayName).props.value).toBe("Changed A");
      await act(async () => w.reject(new Error("current-save-error")));
      await flush();
      expect(sc.getByText(en.profileSaveFailed)).toBeTruthy();
      expect(mockNotice).not.toHaveBeenCalledWith(en.profileSaveFailedDraftKept);
    }
    expect(saveDisabled(sc)).toBe(false);
    sc.unmount();
  }

  mockUpload.mockReset();
  mockPermission.mockResolvedValueOnce({ granted: false });
  mockPicker.mockReset();
  const sPerm = await open();
  fireEvent.press(sPerm.getByText(en.profileChangePhoto));
  await flush();
  expect(sPerm.getByText(en.profilePhotoPermissionDenied)).toBeTruthy();
  expect(mockPicker).not.toHaveBeenCalled();
  sPerm.unmount();

  mockPermission.mockResolvedValue({ granted: true });
  const sVal = await open();
  for (const [asset, message] of [
    [{ uri: "file:synthetic.heic", mimeType: "image/heic", width: 10, height: 10 }, en.profilePhotoInvalidType],
    [{ uri: "file:synthetic.png", mimeType: "image/png", width: 0, height: 0 }, en.profilePhotoUnreadable],
    [{ uri: "file:synthetic.png", mimeType: "image/png", width: 10, height: 10, fileSize: 3 * 1024 * 1024 + 1 }, en.profilePhotoTooLarge],
  ] as const) {
    mockPicker.mockResolvedValueOnce({ canceled: false, assets: [asset] });
    fireEvent.press(sVal.getByText(en.profileChangePhoto));
    await flush();
    expect(sVal.getByText(message)).toBeTruthy();
  }
  expect(saveDisabled(sVal)).toBe(true);
  expect(mockUpload).not.toHaveBeenCalled();
});

it("guards avatar/picker/upload/intent/unmount races across account switches and explicit intents", async () => {
  const u1 = deferred<string>();
  mockUpload.mockReturnValue(u1.promise);
  pickAsset();
  const s1 = await open();
  fireEvent.press(s1.getByText(en.profileChangePhoto));
  await flush();
  change(s1);
  fireEvent.press(s1.getByTestId("save"));
  await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
  await act(async () => activate(session("b"), profile("b")));
  await act(async () => u1.resolve("https://synthetic.example.invalid/old-a.png"));
  expect(mockWrite).not.toHaveBeenCalled();
  expect(mockNotice).toHaveBeenCalledTimes(1);
  expect(mockAuthStore.getState().profile).toEqual(profile("b"));
  s1.unmount();

  activate(session("a"), profile("a"));
  const perm = deferred<{ granted: boolean }>();
  mockPermission.mockReturnValueOnce(perm.promise);
  mockPicker.mockReset();
  const sPerm = await open();
  fireEvent.press(sPerm.getByText(en.profileChangePhoto));
  await act(async () => activate(session("b"), profile("b")));
  await act(async () => perm.resolve({ granted: true }));
  expect(mockPicker).not.toHaveBeenCalled();
  sPerm.unmount();

  activate(session("a"), profile("a"));
  mockUpload.mockReset();
  mockPermission.mockResolvedValue({ granted: true });
  const picker = deferred<{ canceled: boolean; assets: { uri: string; width: number; height: number }[] }>();
  mockPicker.mockReturnValueOnce(picker.promise);
  const sPick = await open();
  fireEvent.press(sPick.getByText(en.profileChangePhoto));
  await waitFor(() => expect(mockPicker).toHaveBeenCalledTimes(1));
  await act(async () => activate(session("b"), profile("b")));
  fireEvent.press(sPick.getByLabelText(en.profileEditAction));
  await flush();
  await act(async () => picker.resolve({ canceled: false, assets: [{ uri: "file:private-a", width: 10, height: 10 }] }));
  expect(sPick.getByLabelText(en.authDisplayName).props.value).toBe("Name-b");
  expect(saveDisabled(sPick)).toBe(true);
  expect(mockUpload).not.toHaveBeenCalled();
  sPick.unmount();

  activate(session("a"), profile("a"));
  mockUpload.mockReset();
  pickAsset();
  const uUn = deferred<string>();
  mockUpload.mockReturnValue(uUn.promise);
  const old = await open();
  fireEvent.press(old.getByText(en.profileChangePhoto));
  await flush();
  fireEvent.press(old.getByTestId("save"));
  await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
  old.unmount();
  activate(session("b"), profile("b"));
  const cur = await open();
  change(cur, "Draft B");
  await act(async () => uUn.resolve("https://synthetic.example.invalid/old.png"));
  expect(mockWrite).not.toHaveBeenCalled();
  expect(cur.getByLabelText(en.authDisplayName).props.value).toBe("Draft B");
  cur.unmount();

  activate(session("a"), profile("a"));
  mockUpload.mockReset();
  mockNotice.mockReset();
  const uInt = deferred<string>();
  mockUpload.mockReturnValue(uInt.promise);
  const sInt = await open();
  fireEvent.press(sInt.getByText(en.profileChangePhoto));
  await flush();
  fireEvent.press(sInt.getByTestId("save"));
  await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
  await act(async () => authCommands.transition(async () => undefined));
  await act(async () => uInt.resolve("https://synthetic.example.invalid/old.png"));
  await flush();
  expect(mockWrite).not.toHaveBeenCalled();
  expect(sInt.queryByLabelText(en.authDisplayName)).toBeNull();
  expect(mockNotice).not.toHaveBeenCalledWith(en.profileSaveFailedDraftKept);
  fireEvent.press(sInt.getByLabelText(en.profileEditAction));
  await flush();
  expect(saveDisabled(sInt)).toBe(true);
  change(sInt, "New intent draft");
  expect(saveDisabled(sInt)).toBe(false);
});

it("handles draft retention, stale close/input/ABA callbacks, missing profile wait, invalidation stops, discard prompt, and restore pause banner", async () => {
  for (const kind of ["metadata", "token-refresh"] as const) {
    activate(session("a"), profile("a"));
    const sc = await open();
    change(sc, "Unsaved A");
    const orig = mockAuthStore.getState().session!;
    await act(async () => {
      if (kind === "metadata")
        mockAuthStore.setState({ user: { ...orig.user, user_metadata: { name: "refreshed" } }, profile: profile("a", "New remote name") });
      else activate({ ...orig, access_token: orig.access_token.replace(/[^.]+$/, "c2lnMg") }, profile("a", "New remote name"));
    });
    expect(sc.getByLabelText(en.authDisplayName).props.value).toBe("Unsaved A");
    sc.unmount();
  }

  activate(session("a"), profile("a"));
  const sDraft = await open();
  const oldClose = mockCloseEdit,
    oldChange = mockNameChange;
  await act(async () => oldClose());
  fireEvent.press(sDraft.getByLabelText(en.profileEditAction));
  await flush();
  change(sDraft, "Reopened draft");
  await act(async () => oldClose());
  expect(sDraft.getByLabelText(en.authDisplayName).props.value).toBe("Reopened draft");
  if (!sDraft.queryByText(en.discardChangesMessage)) act(() => mockCloseEdit());
  expect(sDraft.getByText(en.discardChangesMessage)).toBeTruthy();
  fireEvent.press(sDraft.getByText(en.discardChangesKeepEditing));
  expect(sDraft.getByLabelText(en.authDisplayName).props.value).toBe("Reopened draft");
  act(() => mockCloseEdit());
  fireEvent.press(sDraft.getByText(en.discardChangesConfirm));
  await flush();
  expect(sDraft.queryByLabelText(en.authDisplayName)).toBeNull();
  expect(mockWrite).not.toHaveBeenCalled();

  fireEvent.press(sDraft.getByLabelText(en.profileEditAction));
  await flush();
  act(() => mockCloseEdit());
  await flush();
  expect(sDraft.queryByText(en.discardChangesMessage)).toBeNull();
  expect(sDraft.queryByLabelText(en.authDisplayName)).toBeNull();

  fireEvent.press(sDraft.getByLabelText(en.profileEditAction));
  await flush();
  change(sDraft, "Private old draft");
  await act(async () => activate(session("a"), profile("a", "Replacement name")));
  expect(sDraft.queryByLabelText(en.authDisplayName)).toBeNull();
  fireEvent.press(sDraft.getByLabelText(en.profileEditAction));
  await flush();
  expect(sDraft.getByLabelText(en.authDisplayName).props.value).toBe("Replacement name");

  await act(async () => activate(session("b"), profile("b")));
  fireEvent.press(sDraft.getByLabelText(en.profileEditAction));
  await flush();
  change(sDraft, "Draft B");
  await act(async () => oldChange("Private A"));
  expect(sDraft.getByLabelText(en.authDisplayName).props.value).toBe("Draft B");
  sDraft.unmount();

  activate(session("a"), null);
  const sWait = render(<ProfileModalContent />);
  await flush();
  const edit = sWait.queryByLabelText(en.profileEditAction);
  if (edit) fireEvent.press(edit);
  expect(sWait.queryByLabelText(en.authDisplayName)).toBeNull();
  await act(async () => mockAuthStore.setState({ profile: { ...profile("a"), bio: "Existing bio", country: "PS" } }));
  fireEvent.press(sWait.getByLabelText(en.profileEditAction));
  await flush();
  expect(sWait.getByLabelText(en.authDisplayName).props.value).toBe("Name-a");
  expect(saveDisabled(sWait)).toBe(true);
  await act(async () => mockSave());
  expect(mockWrite).not.toHaveBeenCalled();
  sWait.unmount();

  activate(session("a"), profile("a"));
  const origA = mockAuthStore.getState().session!;
  const sAba = render(<ProfileModalContent />);
  await flush();
  let btn: typeof sAba.root | null = sAba.getByLabelText(en.profileEditAction);
  while (btn && typeof btn.props.onPress !== "function") btn = btn.parent;
  const oldOpen: () => void = btn!.props.onPress,
    oldRoot = mockRootClose;
  await act(async () => {
    activate(session("b"), profile("b"));
    activate(origA, profile("a"));
  });
  await act(async () => {
    oldOpen();
    oldRoot();
  });
  expect(sAba.queryByLabelText(en.authDisplayName)).toBeNull();
  expect(mockBack).not.toHaveBeenCalled();
  fireEvent.press(sAba.getByLabelText(en.profileEditAction));
  await flush();
  expect(sAba.getByLabelText(en.authDisplayName).props.value).toBe("Name-a");
  fireEvent.press(sAba.getByLabelText(en.genericClose));
  await act(async () => mockRootClose());
  expect(mockBack).toHaveBeenCalledTimes(1);
  sAba.unmount();

  for (const stopAt of ["cache-subscriber", "first-invalidation"] as const) {
    activate(session("a"), profile("a"));
    mockNotice.mockReset();
    mockWrite.mockReset().mockResolvedValue({ data: profile("a", "Changed A"), error: null });
    const realInv = mockQueryClient.invalidateQueries.bind(mockQueryClient);
    const invSpy =
      stopAt === "first-invalidation"
        ? jest.spyOn(mockQueryClient, "invalidateQueries").mockImplementation((f, o) => {
            const r = realInv(f, o);
            activate(session("b"), profile("b"));
            return r;
          })
        : jest.spyOn(mockQueryClient, "invalidateQueries");
    const unsub =
      stopAt === "cache-subscriber"
        ? mockQueryClient.getQueryCache().subscribe((e) => {
            if (e.type === "updated" && e.query.queryKey[0] === "publicProfile") activate(session("b"), profile("b"));
          })
        : () => {};
    const sc = await open();
    change(sc);
    fireEvent.press(sc.getByTestId("save"));
    await flush();
    expect(mockAuthStore.getState().user?.id).toBe(uid("b"));
    expect(invSpy).toHaveBeenCalledTimes(stopAt === "cache-subscriber" ? 0 : 1);
    expect(mockNotice).toHaveBeenCalledTimes(1);
    unsub();
    invSpy.mockRestore();
    sc.unmount();
  }

  for (const kind of ["name", "remove-avatar", "sync-notify"] as const) {
    activate(session("a"), kind === "remove-avatar" ? { ...profile("a"), avatar_url: "https://synthetic.example.invalid/old.png" } : profile("a"));
    mockNotice.mockReset();
    const pending = deferred<Response>();
    mockWrite.mockReset().mockImplementation(() =>
      kind === "sync-notify" ? Promise.resolve({ data: profile("a", "Changed A"), error: null }) : pending.promise,
    );
    const sc = await open();
    if (kind === "remove-avatar") fireEvent.press(sc.getByText(en.profileRemovePhoto));
    else change(sc);
    let observed = false;
    const unsub =
      kind === "sync-notify"
        ? mockAuthStore.subscribe((st, prev) => {
            if (!observed && st.profile !== prev.profile && st.profile?.display_name === "Changed A") {
              observed = true;
              mockAuthStore.setState({ profile: { ...st.profile } });
            }
          })
        : () => {};
    fireEvent.press(sc.getByTestId("save"));
    if (kind !== "sync-notify") {
      await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(1));
      await act(async () => mockAuthStore.setState({ profile: { ...mockAuthStore.getState().profile! } }));
      await act(async () => pending.resolve({ data: profile("a", kind === "name" ? "Changed A" : "a"), error: null }));
    }
    await waitFor(() => expect(mockNotice).toHaveBeenCalledWith(en.profileSaved));
    if (kind === "sync-notify") expect(observed).toBe(true);
    const accepted = mockAuthStore.getState().profile;
    expect(mockQueryClient.getQueryData<Profile>(["publicProfile", uid("a")])).toEqual(accepted);
    expect(mockWrite).toHaveBeenCalledWith(kind === "remove-avatar" ? { avatar_url: null } : { display_name: "Changed A" });
    unsub();
    sc.unmount();
  }

  activate(session("a"), profile("a"));
  mockRestorePause = "pending_consent";
  const sPause = render(<ProfileModalContent />);
  await flush();
  expect(sPause.getByText(en.profileStatsAwaitingSync)).toBeTruthy();
  mockRestorePause = null;
  sPause.rerender(<ProfileModalContent />);
  expect(sPause.queryByText(en.profileStatsAwaitingSync)).toBeNull();
});
