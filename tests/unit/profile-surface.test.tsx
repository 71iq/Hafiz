import React from "react";
import { Image } from "react-native";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ProfileAvatar } from "@/components/profile/ProfileAvatar";
import { sortNotes } from "@/components/profile/ProfileNotesManager";
import { ProfilePrivacySheet } from "@/components/settings/ProfilePrivacySheet";
import { strings } from "@/lib/i18n/strings";
import type { PrivateNoteSearchResult } from "@/lib/notes/queries";
import { trustedAvatarUrl } from "@/lib/profile/avatar";
import { profilePrivacyKeys } from "@/lib/profile/privacy";
import { makeSettings } from "../jest/settings";
import { signedIn, type FakeAuthState } from "./social-test-auth";

const USER = "00000000-0000-4000-8000-00000000000a";
const mockSettings = makeSettings();
const mockAuth: FakeAuthState & { fetchProfile: jest.Mock } = { ...signedIn(USER), fetchProfile: jest.fn() };
const mockHeaders: Record<string, string> = {};
const mockRpc = jest.fn<Promise<{ data: unknown; error: unknown }>, [string, Record<string, unknown>]>();

jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));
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
    storage: {
      from: (bucket: string) => ({
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `https://api.synthetic.example/storage/v1/object/public/${bucket}/${path}` },
        }),
      }),
    },
    rpc: (fn: string, args: Record<string, unknown>) =>
      require("./social-test-auth").rpcBuilder(mockRpc(fn, args), mockHeaders),
    auth: { getSession: async () => ({ data: { session: mockAuth.session }, error: null }) },
  },
}));

describe("profile photos load only from the app's avatars bucket", () => {
  const BUCKET = "https://api.synthetic.example/storage/v1/object/public/avatars/";
  const OWNER = "3f2b8c1e-5d4a-4b6f-9a70-1c2d3e4f5a6b";
  const STORED = `${BUCKET}${OWNER}/1763000000000.webp`;

  it("accepts app bucket URLs and renders initial vs stored vs local preview", () => {
    expect(trustedAvatarUrl(STORED)).toBe(STORED);
    expect(trustedAvatarUrl(`${BUCKET}${OWNER.toUpperCase()}/1.JPG`)).toBe(`${BUCKET}${OWNER.toUpperCase()}/1.JPG`);

    const untrusted = render(<ProfileAvatar avatarUrl="https://tracker.example/pixel.png" name="Synthetic Reader" />);
    expect(untrusted.UNSAFE_queryAllByType(Image)).toHaveLength(0);
    expect(untrusted.getByText("S", { includeHiddenElements: true })).toBeTruthy();
    untrusted.unmount();

    const stored = render(<ProfileAvatar avatarUrl={STORED} name="Synthetic Reader" />);
    expect(stored.UNSAFE_getByType(Image).props.source).toEqual({ uri: STORED });
    stored.unmount();

    const picked = render(
      <ProfileAvatar avatarUrl={STORED} localPreviewUri="blob:synthetic-pick" name="Synthetic Reader" />,
    );
    expect(picked.UNSAFE_getByType(Image).props.source).toEqual({ uri: "blob:synthetic-pick" });
  });

  it.each([
    ["another server", "https://tracker.example/pixel.png"],
    ["another server repeating bucket path", `https://tracker.example/storage/v1/object/public/avatars/${OWNER}/1.png`],
    ["host prefix spoof", STORED.replace("api.synthetic.example", "api.synthetic.example.evil.test")],
    ["http", STORED.replace("https://", "http://")],
    ["another bucket", STORED.replace("/avatars/", "/private/")],
    ["outside account folder", `${BUCKET}1763000000000.webp`],
    ["path traversal", `${BUCKET}${OWNER}/../../../../auth/v1/logout`],
    ["nested path", `${BUCKET}${OWNER}/more/1.png`],
    ["query string", `${STORED}?redirect=https://tracker.example`],
    ["fragment", `${STORED}#x`],
    ["disallowed svg", `${BUCKET}${OWNER}/1.svg`],
    ["data URI", "data:image/png;base64,AAAA"],
    ["file URI", "file:///data/user/0/com.anonymous.hafiz/files/secret.png"],
    ["javascript URI", "javascript:alert(1)"],
    ["empty", ""],
    ["null", null],
  ])("rejects %s", (_name, url) => expect(trustedAvatarUrl(url)).toBeNull());
});

describe("all-notes sort", () => {
  const note = (id: string, surah: number, ayahStart: number, updatedAt: string) =>
    ({
      id,
      surah,
      ayahStart,
      ayahEnd: ayahStart,
      content: `Synthetic ${id}`,
      updatedAt,
      surahNameArabic: "",
      surahNameEnglish: "",
    }) as PrivateNoteSearchResult;

  it("sorts by recent or Quran order without mutating caller list", () => {
    const notes = [
      note("a", 2, 255, "2026-01-02T00:00:00.000Z"),
      note("b", 1, 1, "2026-01-01T00:00:00.000Z"),
      note("c", 2, 1, "2026-01-03T00:00:00.000Z"),
    ];
    expect(sortNotes(notes, "recent").map((r) => r.id)).toEqual(["c", "a", "b"]);
    expect(sortNotes(notes, "surah").map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(notes.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});

describe("Privacy and sharing (SET-20)", () => {
  const en = strings.en;
  const publicStreak = {
    board_joined: false,
    board_nickname: null,
    show_streak: true,
    show_juz_completions: true,
    is_minor: false,
  };
  const queryClients: QueryClient[] = [];

  beforeEach(() => {
    mockRpc.mockReset().mockImplementation(async (fn, args) => {
      if (fn === "get_profile_privacy") return { data: publicStreak, error: null };
      if (fn === "set_profile_privacy")
        return {
          data: { ...publicStreak, show_streak: args.p_show_streak, show_juz_completions: args.p_show_juz_completions },
          error: null,
        };
      throw new Error(`unexpected ${fn}`);
    });
  });
  afterEach(() => {
    cleanup();
    for (const c of queryClients.splice(0)) c.clear();
  });

  function renderSheet() {
    const onClose = jest.fn(),
      onNotice = jest.fn(),
      client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    queryClients.push(client);
    const view = render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <QueryClientProvider client={client}>
          <ProfilePrivacySheet userId={USER} onClose={onClose} onNotice={onNotice} />
        </QueryClientProvider>
      </SafeAreaProvider>,
    );
    return { ...view, onClose, onNotice, client };
  }

  it("renders only the two profile switches, saves optimistically, and rolls back on server refusal", async () => {
    const v1 = renderSheet();
    await waitFor(() => expect(v1.getByText(en.profileShowStreak)).toBeTruthy(), { timeout: 5000 });
    expect(new Set(mockRpc.mock.calls.map(([fn]) => fn))).toEqual(new Set(["get_profile_privacy"]));
    expect(v1.getAllByRole("switch")).toHaveLength(2);
    fireEvent.press(v1.getByRole("switch", { name: en.profileShowStreak }));
    fireEvent.press(v1.getByRole("switch", { name: en.profileShowJuz }));
    fireEvent.press(v1.getByRole("button", { name: en.socialSave }));
    expect(v1.onNotice).toHaveBeenCalledWith(en.socialSaved);
    expect(v1.onClose).toHaveBeenCalledTimes(1);
    expect(v1.client.getQueryData(profilePrivacyKeys.mine(USER))).toMatchObject({
      showStreak: false,
      showJuzCompletions: false,
    });
    await waitFor(() =>
      expect(mockRpc).toHaveBeenCalledWith("set_profile_privacy", {
        p_show_streak: false,
        p_show_juz_completions: false,
      }),
    );
    v1.unmount();

    const base = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation(async (fn, args) =>
      fn === "set_profile_privacy" ? { data: null, error: { code: "XX000", message: "synthetic failure" } } : base(fn, args),
    );
    const v2 = renderSheet();
    await waitFor(() => expect(v2.getByText(en.profileShowStreak)).toBeTruthy(), { timeout: 5000 });
    fireEvent.press(v2.getByRole("switch", { name: en.profileShowStreak }));
    fireEvent.press(v2.getByRole("button", { name: en.socialSave }));
    expect(v2.onClose).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(v2.onNotice).toHaveBeenLastCalledWith(`${en.privacyNotSaved} ${en.socialErrorGeneric}`),
    );
    await waitFor(() =>
      expect(v2.client.getQueryData(profilePrivacyKeys.mine(USER))).toMatchObject({ showStreak: true }),
    );
  });
});
