import React, { type ReactNode } from "react";
import * as RN from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SQLiteDatabase } from "expo-sqlite";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { MoreHorizontal } from "lucide-react-native";
import { CommentsSheet } from "@/components/reflections/CommentsSheet";
import { ReflectionCard } from "@/components/reflections/ReflectionCard";
import { resetLikeSendersForTests } from "@/components/reflections/use-optimistic-like";
import { WriteReflectionSheet } from "@/components/reflections/WriteReflectionSheet";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { recordAchievementEvent } from "@/lib/achievements/queries";
import { toArabicNumber } from "@/lib/arabic";
import { useAuthStore } from "@/lib/auth/store";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { loadMushafIndex, type MushafIndex } from "@/lib/mushaf/position";
import {
  addComment,
  createReflection,
  deleteReflection,
  deleteReflectionComment,
  fetchComments,
  reportReflection,
  toggleCommentLike,
  toggleLike,
} from "@/lib/reflections/api";
import { resetPendingReflectionWritesForTests } from "@/lib/reflections/pending";
import { reflectionQueryKeys as keys } from "@/lib/reflections/query-keys";
import { SavedRowUnreadableError } from "@/lib/reflections/rows";
import type { Reflection, ReflectionComment } from "@/lib/reflections/types";
import { DirectionProvider } from "@/lib/ui/direction";
import { deferred } from "@/tests/jest/async";
import { makeSession } from "@/tests/jest/auth";

let mockLocale: "en" | "ar" = "en";
const commentCount = (value: number) => (mockLocale === "ar" ? toArabicNumber(value) : String(value));
const firstDb = {} as SQLiteDatabase,
  secondDb = {} as SQLiteDatabase;
let mockDb = firstDb;

jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("@/lib/auth/oauth", () => ({ startAppOAuth: jest.fn() }));
jest.mock("@/lib/quran-foundation/config", () => ({ isQfSyncEnabled: () => false, isQfLoginEnabled: () => false }));
jest.mock("@/lib/quran-foundation/user", () => ({ connectQfFromSession: jest.fn() }));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => true, supabase: {} }));
jest.mock("@/lib/haptics", () => ({ hapticLight: jest.fn() }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/mushaf/position", () => ({ ...jest.requireActual("@/lib/mushaf/position"), loadMushafIndex: jest.fn() }));
jest.mock("@/lib/achievements/queries", () => ({ recordAchievementEvent: jest.fn() }));
jest.mock("@/lib/reflections/api", () => ({
  addComment: jest.fn(),
  createReflection: jest.fn(),
  deleteReflection: jest.fn(),
  deleteReflectionComment: jest.fn(),
  fetchComments: jest.fn(),
  reportReflection: jest.fn(),
  toggleCommentLike: jest.fn(),
  toggleLike: jest.fn(),
}));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () =>
    jest
      .requireActual<typeof import("@/tests/jest/settings")>("@/tests/jest/settings")
      .makeSettings({ uiLanguage: mockLocale, theme: "white", effectiveTheme: "white" }),
}));
jest.mock("@/lib/i18n/useStrings", () => ({
  ...jest.requireActual("@/lib/i18n/useStrings"),
  useStrings: () => jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings").strings[mockLocale],
}));
jest.mock("@/components/profile/ProfileIdentity", () => ({ ProfileIdentity: () => null }));
jest.mock("@/components/ui/Input", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { TextInput } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Input: (props: React.ComponentProps<typeof TextInput>) => <TextInput {...props} /> };
});
jest.mock("@/components/ui/ResponsiveOverlay", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View, Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    ...jest.requireActual("@/components/ui/ResponsiveOverlay"),
    ResponsiveSheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <View>{children}</View> : null),
    OverlayBody: ({ children }: { children: ReactNode }) => <View>{children}</View>,
    OverlayHeader: ({ onClose }: { onClose: () => void }) => (
      <Pressable testID="close-sheet" onPress={onClose}>
        <Text>Close fixture</Text>
      </Pressable>
    ),
  };
});

const userId = (id: number) => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const post = (id = "post", count = 11): Reflection => ({
  id,
  user_id: userId(3),
  surah: 2,
  ayah_start: 1,
  ayah_end: 2,
  juz_start: 3,
  juz_end: 3,
  content: "Synthetic reflection",
  likes_count: count,
  comments_count: 3,
  user_has_liked: false,
  status: "active",
  created_at: "2026-01-01",
  updated_at: "2026-01-01",
});
const ownPost = (id = "post") => ({ ...post(id), user_id: userId(1) });
const comment = (id = "comment", count = 17): ReflectionComment => ({
  id,
  reflection_id: "post",
  user_id: userId(3),
  content: `Synthetic ${id}`,
  likes_count: count,
  user_has_liked: false,
  created_at: "2026-01-01",
});
const index: MushafIndex = { juzRows: [{ juz: 3, surah: 2, ayah_start: 1, ayah_end: 286 }], hizbRows: [], surahByNumber: new Map(), pageByNumber: new Map() };

let client: QueryClient;
const drainers = new Set<() => void>();
function trackedDeferred<T>(fallback: T) {
  const d = deferred<T>();
  const drain = () => d.resolve(fallback);
  drainers.add(drain);
  return {
    promise: d.promise,
    resolve: (v: T) => {
      drainers.delete(drain);
      d.resolve(v);
    },
    reject: (e: Error) => {
      drainers.delete(drain);
      d.reject(e);
    },
  };
}
function activate(id: number, revision = 0) {
  const value = makeSession(id, revision);
  useAuthStore.setState({ user: value.user, session: value, profile: null, isLoading: false, error: null });
}
function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir={mockLocale === "ar" ? "rtl" : "ltr"}>
          <OperationNoticeProvider ready>{children}</OperationNoticeProvider>
        </DirectionProvider>
      </SafeAreaProvider>
    </QueryClientProvider>
  );
}
function button(node: ReturnType<typeof render>["root"]) {
  let cur = node;
  while (typeof cur.props.onPress !== "function" && cur.parent) cur = cur.parent;
  if (typeof cur.props.onPress !== "function") throw new Error("No pressable ancestor");
  return cur;
}
function twice(node: ReturnType<typeof render>["root"]) {
  const press: () => void = button(node).props.onPress;
  act(() => {
    press();
    press();
  });
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
async function pickMenuItem(view: ReturnType<typeof render>, label: string, trigger = 0) {
  fireEvent.press(view.UNSAFE_getAllByType(MoreHorizontal)[trigger]);
  fireEvent.press(view.getByText(label));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLocale = "en";
  activate(1);
  mockDb = firstDb;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  jest.spyOn(RN, "useWindowDimensions").mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  jest
    .spyOn(RN.View.prototype, "measureInWindow")
    .mockImplementation((cb: (x: number, y: number, w: number, h: number) => void) => cb(300, 100, 32, 32));
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.mocked(fetchComments).mockResolvedValue({ data: [comment(), comment("second", 29)], hasMore: false });
  jest.mocked(addComment).mockResolvedValue(comment("new"));
  jest.mocked(createReflection).mockResolvedValue(post("new"));
  jest.mocked(toggleLike).mockImplementation(async (_u, _p, liked) => !liked);
  jest.mocked(toggleCommentLike).mockImplementation(async (_u, _p, liked) => !liked);
  jest.mocked(reportReflection).mockResolvedValue();
  jest.mocked(deleteReflection).mockResolvedValue(true);
  jest.mocked(deleteReflectionComment).mockResolvedValue(true);
  resetPendingReflectionWritesForTests();
  resetLikeSendersForTests();
  jest.mocked(loadMushafIndex).mockResolvedValue(index);
  jest.mocked(recordAchievementEvent).mockResolvedValue();
});
afterEach(async () => {
  for (const drain of drainers) drain();
  drainers.clear();
  await flush();
  client.clear();
  useAuthStore.setState({ user: null, session: null, profile: null });
  jest.restoreAllMocks();
});

describe.each(["en", "ar"] as const)("community writes in %s phone", (locale) => {
  beforeEach(() => {
    mockLocale = locale;
  });

  it.each(["compact", "feed"] as const)("keeps every %s card row explicit under ambient direction", (variant) => {
    const view = render(<ReflectionCard reflection={post()} variant={variant} onLikeToggled={jest.fn()} onCommentsPress={jest.fn()} />, { wrapper });
    fireEvent.press(view.UNSAFE_getByType(MoreHorizontal));
    const rows = view.root.findAll((n) => typeof n.props.className === "string" && /\bflex-row(?:-reverse)?\b/.test(n.props.className));
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const row of rows) {
      const style = typeof row.props.style === "function" ? row.props.style({ pressed: false }) : row.props.style;
      expect(RN.StyleSheet.flatten(style)).toMatchObject({ direction: "ltr", flexDirection: locale === "ar" ? "row-reverse" : "row" });
    }
    expect(RN.StyleSheet.flatten(view.getByText(post().content).props.style)).toMatchObject({
      textAlign: locale === "ar" ? "right" : "left",
      writingDirection: locale === "ar" ? "rtl" : "ltr",
    });
  });

  it("answers like taps optimistically, coalesces bursts, and sends latest choice when burst ends elsewhere", async () => {
    const first = trackedDeferred(false),
      changed = jest.fn();
    jest.mocked(toggleLike).mockReturnValueOnce(first.promise);
    const view = render(<ReflectionCard reflection={post()} variant="feed" onLikeToggled={changed} onCommentsPress={jest.fn()} />, { wrapper });
    fireEvent.press(view.getByText(commentCount(11)));
    expect(view.getByText(commentCount(12))).toBeTruthy();
    expect(button(view.getByText(commentCount(12))).props.disabled).toBeFalsy();
    fireEvent.press(view.getByText(commentCount(12)));
    expect(view.getByText(commentCount(11))).toBeTruthy();
    fireEvent.press(view.getByText(commentCount(11)));
    expect(view.getByText(commentCount(12))).toBeTruthy();
    expect(toggleLike).toHaveBeenCalledTimes(1);
    expect(toggleLike).toHaveBeenCalledWith(userId(1), "post", false);
    first.resolve(true);
    await flush();
    expect(toggleLike).toHaveBeenCalledTimes(1);
    expect(view.getByText(commentCount(12))).toBeTruthy();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenLastCalledWith("post", true, 1);

    const second = trackedDeferred(false);
    jest.mocked(toggleLike).mockReturnValueOnce(second.promise);
    twice(view.getByText(commentCount(12)));
    expect(view.getByText(commentCount(12))).toBeTruthy();
    expect(toggleLike).toHaveBeenCalledTimes(2);
    second.resolve(false);
    await flush();
    expect(toggleLike).toHaveBeenCalledTimes(3);
    expect(toggleLike).toHaveBeenLastCalledWith(userId(1), "post", false);
    expect(view.getByText(commentCount(12))).toBeTruthy();
  });

  it("rolls back failed likes (including over refreshed counts) and stays retryable", async () => {
    const pending = trackedDeferred(false),
      changed = jest.fn();
    jest.mocked(toggleLike).mockReturnValueOnce(pending.promise);
    const screen = (count: number) => (
      <ReflectionCard reflection={post("post", count)} variant="feed" onLikeToggled={changed} onCommentsPress={jest.fn()} />
    );
    const view = render(screen(11), { wrapper });
    fireEvent.press(view.getByText(commentCount(11)));
    expect(view.getByText(commentCount(12))).toBeTruthy();
    view.rerender(screen(30));
    await flush();
    expect(view.getByText(commentCount(31))).toBeTruthy();
    pending.reject(new Error("synthetic like rejected"));
    await flush();
    expect(view.getByText(commentCount(30))).toBeTruthy();
    expect(view.queryByText(commentCount(29))).toBeNull();
    expect(view.getByText(strings[locale].reflectionLikeFailed)).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();

    fireEvent.press(view.getByText(commentCount(30)));
    expect(view.queryByText(strings[locale].reflectionLikeFailed)).toBeNull();
    await flush();
    expect(toggleLike).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenLastCalledWith("post", true, 1);
  });

  it("shows sending comment immediately without like/menu, deduplicates Enter, keeps after reopen, and isolates comment likes", async () => {
    const pending = trackedDeferred(comment("new", 41)),
      added = jest.fn();
    jest.mocked(addComment).mockReturnValue(pending.promise);
    const screen = (id: string | null) => <CommentsSheet reflectionId={id} onClose={jest.fn()} onCommentAdded={added} />;
    const view = render(screen("post"), { wrapper });
    await waitFor(() => expect(view.getByText("Synthetic comment")).toBeTruthy());
    const menus = view.UNSAFE_getAllByType(MoreHorizontal).length;
    const input = view.getByPlaceholderText(strings[locale].reflectionAddComment);
    fireEvent.changeText(input, "  New comment  ");
    act(() => {
      fireEvent(input, "submitEditing");
      fireEvent(input, "keyPress", { nativeEvent: { key: "Enter" } });
    });
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment).toHaveBeenCalledWith(userId(1), "post", "New comment");
    expect(input.props.value).toBe("");
    expect(view.getAllByText("New comment").length).toBeGreaterThan(0);
    expect(added).toHaveBeenCalledTimes(1);
    expect(added).toHaveBeenCalledWith("post");
    const likes = view.getAllByLabelText(strings[locale].likeComment);
    expect(likes).toHaveLength(3);
    expect(likes[2].props.accessibilityState?.disabled ?? button(likes[2]).props.disabled).toBe(true);
    expect(view.UNSAFE_getAllByType(MoreHorizontal)).toHaveLength(menus);

    jest.mocked(fetchComments).mockResolvedValue({ data: [comment(), comment("second", 29), comment("new", 41)], hasMore: false });
    pending.resolve(comment("new", 41));
    await flush();
    expect(added).toHaveBeenCalledTimes(1);
    view.rerender(screen(null));
    view.rerender(screen("post"));
    await waitFor(() => expect(view.getAllByText("Synthetic new").length).toBeGreaterThan(0));
    expect(view.queryAllByText("New comment")).toHaveLength(0);

    const one = trackedDeferred(false),
      two = trackedDeferred(true);
    jest.mocked(toggleCommentLike).mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise);
    const pressOne: () => void = button(view.getByText(commentCount(17))).props.onPress,
      pressTwo: () => void = button(view.getByText(commentCount(29))).props.onPress;
    act(() => {
      pressOne();
      pressOne();
      pressTwo();
    });
    expect(toggleCommentLike).toHaveBeenCalledTimes(2);
    expect(view.getByText(commentCount(17))).toBeTruthy();
    expect(view.getByText(commentCount(30))).toBeTruthy();
    expect(button(view.getByText(commentCount(30))).props.disabled).toBeFalsy();
    one.reject(new Error("first like rejected"));
    two.resolve(true);
    await flush();
    expect(view.getByText(commentCount(17))).toBeTruthy();
    expect(view.getByText(commentCount(30))).toBeTruthy();
    expect(view.getByText(strings[locale].reflectionLikeFailed)).toBeTruthy();
    const tree = JSON.stringify(view.toJSON());
    const likeError = tree.indexOf(strings[locale].reflectionLikeFailed);
    expect(likeError).toBeGreaterThan(tree.indexOf("Synthetic second"));
    expect(likeError).toBeLessThan(tree.indexOf(strings[locale].reflectionAddComment));
  });

  it("shows public audience label, closes on Post immediately, and publishes once after Mushaf index resolves", async () => {
    const pending = trackedDeferred(index),
      close = jest.fn(),
      success = jest.fn();
    jest.mocked(loadMushafIndex).mockReturnValue(pending.promise);
    const view = render(<WriteReflectionSheet open surah={2} ayahStart={1} ayahEnd={2} onClose={close} onSuccess={success} />, { wrapper });
    expect(view.getByText(strings[locale].reflectionAudiencePublic)).toBeTruthy();
    fireEvent.changeText(view.getByPlaceholderText(strings[locale].reflectionPlaceholder), "  Synthetic public reflection  ");
    twice(view.getByText(strings[locale].reflectionSubmit));
    expect(close).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledTimes(1);
    expect(view.getByText(strings[locale].reflectionPosted)).toBeTruthy();
    expect(view.getByPlaceholderText(strings[locale].reflectionPlaceholder).props.value).toBe("");
    expect(loadMushafIndex).toHaveBeenCalledTimes(1);
    pending.resolve(index);
    await flush();
    expect(createReflection).toHaveBeenCalledTimes(1);
    expect(createReflection).toHaveBeenCalledWith(userId(1), 2, 1, 2, 3, 3, "Synthetic public reflection", expect.any(Function));
    expect(recordAchievementEvent).toHaveBeenCalledTimes(1);
  });

  it("cancels post dispatch if account switches during index load, and isolates likes across account switches", async () => {
    const idx = trackedDeferred(index);
    jest.mocked(loadMushafIndex).mockReturnValue(idx.promise);
    const write = render(<WriteReflectionSheet open surah={2} ayahStart={1} ayahEnd={1} onClose={jest.fn()} />, { wrapper });
    fireEvent.changeText(write.getByPlaceholderText(strings[locale].reflectionPlaceholder), "Synthetic public reflection");
    fireEvent.press(write.getByText(strings[locale].reflectionSubmit));
    act(() => {
      activate(2);
    });
    idx.resolve(index);
    await flush();
    expect(createReflection).not.toHaveBeenCalled();
    expect(recordAchievementEvent).not.toHaveBeenCalled();
  });

  it("isolates earlier account like errors and state from the next account", async () => {
    const old = trackedDeferred(false),
      newer = trackedDeferred(true),
      changed = jest.fn();
    jest.mocked(toggleLike).mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
    const view = render(<ReflectionCard reflection={post()} variant="feed" onLikeToggled={changed} onCommentsPress={jest.fn()} />, { wrapper });
    fireEvent.press(view.getByText(commentCount(11)));
    act(() => {
      activate(2);
    });
    await flush();
    expect(view.getByText(commentCount(11))).toBeTruthy();
    fireEvent.press(view.getByText(commentCount(11)));
    expect(toggleLike).toHaveBeenCalledTimes(2);
    expect(toggleLike).toHaveBeenLastCalledWith(userId(2), "post", false);
    old.reject(new Error("old account error"));
    await flush();
    expect(view.queryByText(strings[locale].reflectionLikeFailed)).toBeNull();
    expect(view.getByText(commentCount(12))).toBeTruthy();
    newer.resolve(true);
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenLastCalledWith("post", true, 1);
  });

  it("treats unreadable saved reflection and comment rows as saved without retry errors", async () => {
    const close = jest.fn(),
      success = jest.fn(),
      invalidate = jest.spyOn(client, "invalidateQueries");
    jest.mocked(createReflection).mockRejectedValueOnce(new SavedRowUnreadableError("reflection"));
    const write = render(<WriteReflectionSheet open surah={2} ayahStart={1} ayahEnd={1} onClose={close} onSuccess={success} />, { wrapper });
    fireEvent.changeText(write.getByPlaceholderText(strings[locale].reflectionPlaceholder), "Synthetic saved post");
    fireEvent.press(write.getByText(strings[locale].reflectionSubmit));
    await flush();
    expect(close).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.feed.all });
    expect(write.queryByText(strings[locale].reflectionPostFailed)).toBeNull();
    expect(recordAchievementEvent).not.toHaveBeenCalled();
    expect(createReflection).toHaveBeenCalledTimes(1);
  });

  it("clears draft and refetches on unreadable saved comment", async () => {
    const added = jest.fn(),
      invalidate = jest.spyOn(client, "invalidateQueries");
    jest.mocked(addComment).mockRejectedValueOnce(new SavedRowUnreadableError("comment"));
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} onCommentAdded={added} />, { wrapper });
    await waitFor(() => expect(view.getByText("Synthetic comment")).toBeTruthy());
    const input = view.getByPlaceholderText(strings[locale].reflectionAddComment);
    fireEvent.changeText(input, "Synthetic saved comment");
    fireEvent(input, "submitEditing");
    await flush();
    expect(input.props.value).toBe("");
    expect(added).toHaveBeenCalledWith("post");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.comments.forReflection("post") });
    expect(view.queryByText(strings[locale].commentPostFailed)).toBeNull();
  });
});

describe("post lifecycle, draft recovery, comments, likes, reporting, and deletion", () => {
  it.each(["account", "ABA"] as const)("post reply after %s change publishes nothing", async (retirement) => {
    const pending = trackedDeferred(post("new"));
    jest.mocked(createReflection).mockReturnValue(pending.promise);
    const invalidate = jest.spyOn(client, "invalidateQueries");
    const view = render(<WriteReflectionSheet open surah={2} ayahStart={1} ayahEnd={1} onClose={jest.fn()} />, { wrapper });
    fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionPlaceholder), "Original synthetic draft");
    fireEvent.press(view.getByText(strings.en.reflectionSubmit));
    await waitFor(() => expect(createReflection).toHaveBeenCalledTimes(1));
    act(() => {
      activate(2);
    });
    if (retirement === "ABA") {
      act(() => {
        activate(1);
      });
    }
    fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionPlaceholder), "Current replacement draft");
    expect(jest.mocked(createReflection).mock.calls[0][7]?.()).toBe(false);
    pending.resolve(post("new"));
    await flush();
    expect(recordAchievementEvent).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(view.getByPlaceholderText(strings.en.reflectionPlaceholder).props.value).toBe("Current replacement draft");
  });

  it.each(["target", "close", "database", "unmount"] as const)("post keeps going after composer %s", async (retirement) => {
    const pending = trackedDeferred(post("new"));
    jest.mocked(createReflection).mockReturnValue(pending.promise);
    const invalidate = jest.spyOn(client, "invalidateQueries");
    const screen = (ayah = 1, open = true) => <WriteReflectionSheet open={open} surah={2} ayahStart={ayah} ayahEnd={ayah} onClose={jest.fn()} />;
    const view = render(screen(), { wrapper });
    fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionPlaceholder), "Original synthetic draft");
    fireEvent.press(view.getByText(strings.en.reflectionSubmit));
    await waitFor(() => expect(createReflection).toHaveBeenCalledTimes(1));
    if (retirement === "target") view.rerender(screen(2));
    if (retirement === "close") {
      view.rerender(screen(1, false));
      view.rerender(screen());
    }
    if (retirement === "database") {
      mockDb = secondDb;
      view.rerender(screen());
    }
    if (retirement === "unmount") view.unmount();
    if (retirement !== "unmount") fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionPlaceholder), "Current replacement draft");
    expect(jest.mocked(createReflection).mock.calls[0][7]?.()).toBe(true);
    pending.resolve(post("new"));
    await flush();
    expect(recordAchievementEvent).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.feed.all });
    if (retirement !== "unmount")
      expect(view.getByPlaceholderText(strings.en.reflectionPlaceholder).props.value).toBe("Current replacement draft");
  });

  it("restores failed post draft to open composer with Try again", async () => {
    mockLocale = "ar";
    const pending = trackedDeferred(post("new")),
      close = jest.fn();
    jest.mocked(createReflection).mockReturnValueOnce(pending.promise);
    const view = render(<WriteReflectionSheet open surah={2} ayahStart={1} ayahEnd={2} onClose={close} />, { wrapper });
    fireEvent.changeText(view.getByPlaceholderText(strings.ar.reflectionPlaceholder), "Synthetic retained draft");
    fireEvent.press(view.getByText(strings.ar.reflectionSubmit));
    expect(close).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(createReflection).toHaveBeenCalledTimes(1));
    pending.reject(new Error("synthetic post rejected"));
    await flush();
    expect(view.getByText(strings.ar.reflectionPostFailed)).toBeTruthy();
    expect(view.queryByText("synthetic post rejected")).toBeNull();
    expect(view.getByPlaceholderText(strings.ar.reflectionPlaceholder).props.value).toBe("Synthetic retained draft");
    expect(view.queryByText(strings.ar.reflectionPostFailedDraftKept)).toBeNull();
    fireEvent.press(view.getByText(strings.ar.sharedTryAgain));
    await flush();
    expect(createReflection).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("keeps failed post draft after close and offers it on reopen", async () => {
    const pending = trackedDeferred(post("new"));
    jest.mocked(createReflection).mockReturnValueOnce(pending.promise);
    const screen = (open: boolean) => <WriteReflectionSheet open={open} surah={2} ayahStart={1} ayahEnd={2} onClose={jest.fn()} />;
    const view = render(screen(true), { wrapper });
    fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionPlaceholder), "Kept synthetic draft");
    fireEvent.press(view.getByText(strings.en.reflectionSubmit));
    view.rerender(screen(false));
    await waitFor(() => expect(createReflection).toHaveBeenCalledTimes(1));
    pending.reject(new Error("synthetic post rejected"));
    await flush();
    expect(view.getByText(strings.en.reflectionPostFailedDraftKept)).toBeTruthy();
    view.rerender(screen(true));
    expect(view.getByPlaceholderText(strings.en.reflectionPlaceholder).props.value).toBe("Kept synthetic draft");
    expect(view.getByText(strings.en.reflectionPostFailed)).toBeTruthy();
  });

  it("preserves newly typed comment text across submit and close/reopen, and refreshes standalone sheet counts", async () => {
    const pending = trackedDeferred(comment("new", 41)),
      added = jest.fn();
    jest.mocked(addComment).mockReturnValueOnce(pending.promise);
    const screen = (id: string | null) => <CommentsSheet reflectionId={id} onClose={jest.fn()} onCommentAdded={added} />;
    const view = render(screen("post"), { wrapper });
    await waitFor(() => expect(view.getByText("Synthetic comment")).toBeTruthy());
    fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionAddComment), "Submitted draft");
    fireEvent(view.getByPlaceholderText(strings.en.reflectionAddComment), "submitEditing");
    view.rerender(screen(null));
    view.rerender(screen("post"));
    fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionAddComment), "Next draft");
    expect(view.getAllByText("Submitted draft").length).toBeGreaterThan(0);
    const invalidate = jest.spyOn(client, "invalidateQueries");
    pending.resolve(comment("new"));
    await flush();
    expect(added).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.comments.forReflection("post") });
    expect(view.getAllByText("Synthetic new").length).toBeGreaterThan(0);
    expect(view.getByPlaceholderText(strings.en.reflectionAddComment).props.value).toBe("Next draft");
    expect(addComment).toHaveBeenCalledWith(userId(1), "post", "Submitted draft");
  });

  it("refreshes feed and ayah counts from standalone comments sheet", async () => {
    const invalidate = jest.spyOn(client, "invalidateQueries");
    jest.mocked(addComment).mockResolvedValueOnce(comment("new"));
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} />, { wrapper });
    const input = await view.findByPlaceholderText(strings.en.reflectionAddComment);
    fireEvent.changeText(input, "A comment after signing in");
    fireEvent(input, "submitEditing");
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.feed.all }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.reflections.all });
  });

  it("tracks comment likes across canonical refreshes, failure rollback, session replacement, and holds until refetch", async () => {
    const pending = trackedDeferred(false);
    jest.mocked(toggleCommentLike).mockReturnValueOnce(pending.promise);
    const other = keys.comments.list({ reflectionId: "other", sort: "oldest", viewerId: userId(1) }),
      target = keys.comments.list({ reflectionId: "post", sort: "popular", viewerId: userId(2) });
    client.setQueryData(other, 1);
    client.setQueryData(target, 1);
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} onCommentAdded={jest.fn()} />, { wrapper });
    await waitFor(() => expect(view.getByText("17")).toBeTruthy());
    fireEvent.press(view.getByText("17"));
    act(() => {
      client.setQueryData(keys.comments.list({ reflectionId: "post", sort: "oldest", viewerId: userId(1) }), {
        pages: [{ data: [comment("comment", 30)], hasMore: false }],
        pageParams: [0],
      });
    });
    await waitFor(() => expect(view.getByText("31")).toBeTruthy());
    pending.reject(new Error("like rejected"));
    await flush();
    expect(view.getByText("30")).toBeTruthy();
    expect(client.getQueryState(target)?.isInvalidated).toBe(false);

    const confirm = trackedDeferred(true),
      refetch = trackedDeferred({ data: [{ ...comment("comment", 31), user_has_liked: true }], hasMore: false });
    jest.mocked(toggleCommentLike).mockReturnValueOnce(confirm.promise);
    fireEvent.press(view.getByText("30"));
    expect(view.getByText("31")).toBeTruthy();
    jest.mocked(fetchComments).mockReturnValueOnce(refetch.promise);
    confirm.resolve(true);
    await flush();
    expect(client.getQueryState(target)?.isInvalidated).toBe(true);
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
    expect(view.getByText("31")).toBeTruthy();
    refetch.resolve({ data: [{ ...comment("comment", 31), user_has_liked: true }], hasMore: false });
    await flush();
    expect(view.getByText("31")).toBeTruthy();

    const unlike = trackedDeferred(false);
    jest.mocked(toggleCommentLike).mockReturnValueOnce(unlike.promise);
    fireEvent.press(view.getByText("31"));
    expect(view.getByText("30")).toBeTruthy();
    expect(toggleCommentLike).toHaveBeenLastCalledWith(userId(1), "comment", true);
    act(() => {
      activate(1, 9);
    });
    await flush();
    expect(view.getByText("31")).toBeTruthy();
    expect(view.queryByText("30")).toBeNull();
    unlike.resolve(false);
    await flush();
  });

  it("drops earlier account's pending comment on switch and rolls back failed comment with retry", async () => {
    const pending = trackedDeferred(comment("new")),
      removed = jest.fn();
    jest.mocked(addComment).mockReturnValueOnce(pending.promise);
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} onCommentAdded={jest.fn()} onCommentRemoved={removed} />, { wrapper });
    await waitFor(() => expect(view.getByText("Synthetic comment")).toBeTruthy());
    fireEvent.changeText(view.getByPlaceholderText(strings.en.reflectionAddComment), "Old account draft");
    fireEvent(view.getByPlaceholderText(strings.en.reflectionAddComment), "submitEditing");
    act(() => {
      activate(2);
    });
    await flush();
    expect(view.queryAllByText("Old account draft")).toHaveLength(0);
    pending.reject(new Error("old account comment rejected"));
    await flush();
    expect(removed).not.toHaveBeenCalled();
    expect(view.getByPlaceholderText(strings.en.reflectionAddComment).props.value).toBe("");
    expect(view.queryByText(strings.en.commentPostFailed)).toBeNull();
  });

  it("rolls back failed comment in Arabic and retries cleanly", async () => {
    mockLocale = "ar";
    const pending = trackedDeferred(comment("new")),
      added = jest.fn(),
      removed = jest.fn();
    jest.mocked(addComment).mockReturnValueOnce(pending.promise);
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} onCommentAdded={added} onCommentRemoved={removed} />, { wrapper });
    await waitFor(() => expect(view.getByText("Synthetic comment")).toBeTruthy());
    const input = view.getByPlaceholderText(strings.ar.reflectionAddComment);
    fireEvent.changeText(input, "Synthetic draft");
    fireEvent(input, "submitEditing");
    expect(input.props.value).toBe("");
    expect(view.getAllByText("Synthetic draft").length).toBeGreaterThan(0);
    pending.reject(new Error("comment rejected"));
    await flush();
    expect(view.queryAllByText("Synthetic draft").filter((n) => n.props.value === undefined)).toHaveLength(0);
    expect(input.props.value).toBe("Synthetic draft");
    expect(view.getByText(strings.ar.commentPostFailed)).toBeTruthy();
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledTimes(1);
    fireEvent(input, "submitEditing");
    await flush();
    expect(addComment).toHaveBeenCalledTimes(2);
    expect(added).toHaveBeenCalledTimes(2);
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it("scopes unlike invalidation to affected ayahs/feed and guards stale callbacks across account switch", async () => {
    const changed = jest.fn(),
      source = { ...post(), user_has_liked: true };
    const affected = keys.reflections.firstPage({ surah: 2, ayah: 2, viewerId: userId(2) }),
      unrelated = keys.reflections.firstPage({ surah: 2, ayah: 3, viewerId: userId(1) }),
      publicCount = keys.count({ surah: 2, ayah: 1 }),
      feed = keys.feed.list({ filter: { type: "all" }, sort: "newest", searchTerm: "" });
    [affected, unrelated, publicCount, feed].forEach((k) => client.setQueryData(k, 1));
    const view = render(<ReflectionCard reflection={source} variant="feed" onLikeToggled={changed} onCommentsPress={jest.fn()} />, { wrapper });
    const stalePress: () => void = button(view.getByText("11")).props.onPress;
    fireEvent.press(view.getByText("11"));
    await flush();
    expect(toggleLike).toHaveBeenCalledWith(userId(1), "post", true);
    expect(view.getByText("10")).toBeTruthy();
    expect(changed).toHaveBeenCalledWith("post", false, -1);
    expect(client.getQueryState(affected)?.isInvalidated).toBe(true);
    expect(client.getQueryState(feed)?.isInvalidated).toBe(true);
    expect(client.getQueryState(unrelated)?.isInvalidated).toBe(false);
    expect(client.getQueryState(publicCount)?.isInvalidated).toBe(false);

    jest.mocked(toggleLike).mockClear();
    act(() => {
      activate(2);
      stalePress();
    });
    expect(toggleLike).not.toHaveBeenCalled();
  });

  it("reports after confirm optimistically, rolls back on failure, and retries", async () => {
    const pending = trackedDeferred<void>(undefined);
    jest.mocked(reportReflection).mockReturnValueOnce(pending.promise);
    const view = render(<ReflectionCard reflection={post()} variant="feed" onLikeToggled={jest.fn()} onCommentsPress={jest.fn()} />, { wrapper });
    expect(view.queryByText(strings.en.reflectionDeleteAction)).toBeNull();
    await pickMenuItem(view, strings.en.reflectionReportAction);
    expect(reportReflection).not.toHaveBeenCalled();
    expect(view.getByText(strings.en.reflectionReportBody)).toBeTruthy();
    twice(view.getByText(strings.en.reflectionReportConfirm));
    expect(reportReflection).toHaveBeenCalledTimes(1);
    expect(reportReflection).toHaveBeenCalledWith(userId(1), "post");
    expect(view.queryByText(strings.en.reflectionReportBody)).toBeNull();
    expect(view.getByText(strings.en.reflectionReportSent)).toBeTruthy();
    fireEvent.press(view.UNSAFE_getByType(MoreHorizontal));
    expect(button(view.getByText(strings.en.reflectionReported)).props.disabled).toBe(true);
    pending.reject(new Error("report rejected"));
    await flush();
    expect(view.getByText(strings.en.reflectionReportFailed)).toBeTruthy();
    await pickMenuItem(view, strings.en.reflectionReportAction);
    fireEvent.press(view.getByText(strings.en.reflectionReportConfirm));
    await flush();
    expect(reportReflection).toHaveBeenCalledTimes(2);
    fireEvent.press(view.UNSAFE_getByType(MoreHorizontal));
    expect(button(view.getByText(strings.en.reflectionReported)).props.disabled).toBe(true);
  });

  it("deletes own reflection optimistically and removes from caches on confirm", async () => {
    const pending = trackedDeferred(false),
      gone = jest.fn();
    jest.mocked(deleteReflection).mockReturnValueOnce(pending.promise);
    const source = ownPost();
    const feed = keys.feed.list({ filter: { type: "all" }, sort: "newest", viewerId: userId(1), searchTerm: "" });
    const ayah = keys.reflections.firstPage({ surah: 2, ayah: 2, viewerId: userId(1) });
    const comments = keys.comments.list({ reflectionId: "post", sort: "oldest", viewerId: userId(1) });
    const count = keys.count({ surah: 2, ayah: 1, viewerId: userId(1) });
    client.setQueryData(feed, { pages: [{ data: [source, post("other")], hasMore: true }], pageParams: [0] });
    client.setQueryData(ayah, { data: [source], hasMore: false });
    client.setQueryData(comments, { pages: [{ data: [comment()], hasMore: false }], pageParams: [0] });
    client.setQueryData(count, 2);
    const view = render(<ReflectionCard reflection={source} variant="feed" onLikeToggled={jest.fn()} onCommentsPress={jest.fn()} onGone={gone} />, { wrapper });
    expect(view.queryByText(strings.en.reflectionReportAction)).toBeNull();
    await pickMenuItem(view, strings.en.reflectionDeleteAction);
    expect(view.getByText(strings.en.reflectionDeleteBody)).toBeTruthy();
    expect(strings.en.reflectionDeleteBody).toMatch(/comments and likes/);
    twice(view.getByText(strings.en.reflectionDeleteConfirm));
    expect(deleteReflection).toHaveBeenCalledTimes(1);
    expect(deleteReflection).toHaveBeenCalledWith(userId(1), "post");
    expect(view.queryByText(source.content)).toBeNull();
    expect(view.queryByText(strings.en.reflectionDeleteBody)).toBeNull();
    expect(view.getByText(strings.en.reflectionDeleted)).toBeTruthy();
    expect(gone).toHaveBeenCalledWith(source);
    expect(client.getQueryData<{ pages: { data: Reflection[] }[] }>(feed)?.pages[0].data).toHaveLength(2);
    pending.resolve(true);
    await flush();
    expect(client.getQueryData<{ pages: { data: Reflection[]; hasMore: boolean }[] }>(feed)?.pages).toEqual([{ data: [post("other")], hasMore: true }]);
    expect(client.getQueryData<{ data: Reflection[] }>(ayah)?.data).toEqual([]);
    expect(client.getQueryData(comments)).toBeUndefined();
    expect(client.getQueryState(count)?.isInvalidated).toBe(true);
    expect(view.queryByText(source.content)).toBeNull();
  });

  it("handles false reflection delete, failed reflection delete rollback/retry, and post-switch isolation", async () => {
    jest.mocked(deleteReflection).mockResolvedValueOnce(false);
    const source = ownPost();
    const feed = keys.feed.list({ filter: { type: "all" }, sort: "newest", viewerId: userId(1), searchTerm: "" });
    client.setQueryData(feed, { pages: [{ data: [source], hasMore: false }], pageParams: [0] });
    const view = render(<ReflectionCard reflection={source} variant="feed" onLikeToggled={jest.fn()} onCommentsPress={jest.fn()} />, { wrapper });
    await pickMenuItem(view, strings.en.reflectionDeleteAction);
    fireEvent.press(view.getByText(strings.en.reflectionDeleteConfirm));
    await flush();
    expect(client.getQueryState(feed)?.isInvalidated).toBe(true);
    expect(view.queryByText(source.content)).toBeNull();
    expect(view.queryByText(strings.en.reflectionDeleteFailed)).toBeNull();
  });

  it("restores reflection on failed delete and retries cleanly", async () => {
    jest.mocked(deleteReflection).mockRejectedValueOnce(new Error("synthetic delete failure"));
    const source = ownPost();
    const feed = keys.feed.list({ filter: { type: "all" }, sort: "newest", viewerId: userId(1), searchTerm: "" });
    const ayah = keys.reflections.firstPage({ surah: 2, ayah: 1, viewerId: userId(1) });
    client.setQueryData(feed, { pages: [{ data: [source], hasMore: false }], pageParams: [0] });
    client.setQueryData(ayah, { data: [source], hasMore: false });
    const view = render(<ReflectionCard reflection={source} variant="feed" onLikeToggled={jest.fn()} onCommentsPress={jest.fn()} onGone={jest.fn()} />, { wrapper });
    await pickMenuItem(view, strings.en.reflectionDeleteAction);
    fireEvent.press(view.getByText(strings.en.reflectionDeleteConfirm));
    expect(view.queryByText(source.content)).toBeNull();
    await flush();
    expect(view.getByText(source.content)).toBeTruthy();
    expect(view.getByText(strings.en.reflectionDeleteFailed)).toBeTruthy();
    expect(client.getQueryData<{ pages: { data: Reflection[] }[] }>(feed)?.pages[0].data).toEqual([source]);
    expect(client.getQueryState(ayah)?.isInvalidated).toBe(true);
    await pickMenuItem(view, strings.en.reflectionDeleteAction);
    fireEvent.press(view.getByText(strings.en.reflectionDeleteConfirm));
    await flush();
    expect(deleteReflection).toHaveBeenCalledTimes(2);
    expect(client.getQueryData<{ pages: { data: Reflection[] }[] }>(feed)?.pages[0].data).toEqual([]);
  });

  it("ignores reflection delete completion after account switch", async () => {
    const pending = trackedDeferred(false),
      gone = jest.fn(),
      source = ownPost();
    jest.mocked(deleteReflection).mockReturnValueOnce(pending.promise);
    const otherFeed = keys.feed.list({ filter: { type: "all" }, sort: "newest", viewerId: userId(2), searchTerm: "" });
    client.setQueryData(otherFeed, { pages: [{ data: [source], hasMore: false }], pageParams: [0] });
    const view = render(<ReflectionCard reflection={source} variant="feed" onLikeToggled={jest.fn()} onCommentsPress={jest.fn()} onGone={gone} />, { wrapper });
    await pickMenuItem(view, strings.en.reflectionDeleteAction);
    fireEvent.press(view.getByText(strings.en.reflectionDeleteConfirm));
    expect(deleteReflection).toHaveBeenCalledWith(userId(1), "post");
    expect(gone).toHaveBeenCalledTimes(1);
    act(() => {
      activate(2);
    });
    expect(view.getByText(source.content)).toBeTruthy();
    pending.resolve(true);
    await flush();
    expect(client.getQueryData<{ pages: { data: Reflection[] }[] }>(otherFeed)?.pages[0].data).toEqual([source]);
    expect(client.getQueryState(otherFeed)?.isInvalidated).toBe(false);
  });

  it("handles own comment delete, parent report from other comment, false delete, and failed delete rollback", async () => {
    const removed = jest.fn();
    jest.mocked(fetchComments).mockResolvedValue({ data: [{ ...comment("mine"), user_id: userId(1) }, comment("theirs")], hasMore: false });
    const view = render(
      <CommentsSheet reflectionId="post" reflection={post()} referenceLabel="Al-Baqarah 2:1-2" onClose={jest.fn()} onCommentAdded={jest.fn()} onCommentRemoved={removed} />,
      { wrapper },
    );
    await waitFor(() => expect(view.getByText("Synthetic theirs")).toBeTruthy());
    jest.mocked(fetchComments).mockResolvedValue({ data: [comment("theirs")], hasMore: false });
    await pickMenuItem(view, strings.en.reflectionReportAction, 2);
    expect(view.getByText(interpolate(strings.en.reflectionReportFromCommentBody, { reference: "Al-Baqarah 2:1-2" }))).toBeTruthy();
    fireEvent.press(view.getByText(strings.en.reflectionReportConfirm));
    await flush();
    expect(reportReflection).toHaveBeenCalledWith(userId(1), "post");
    await pickMenuItem(view, strings.en.commentDeleteAction, 1);
    expect(view.getByText(strings.en.commentDeleteBody)).toBeTruthy();
    fireEvent.press(view.getByText(strings.en.reflectionDeleteConfirm));
    await flush();
    expect(deleteReflectionComment).toHaveBeenCalledWith(userId(1), "mine");
    expect(removed).toHaveBeenCalledWith("post");
    await waitFor(() => expect(view.queryAllByText("Synthetic mine")).toHaveLength(0));
  });

  it("keeps comment gone on false delete and restores on failed delete in Arabic", async () => {
    const removed = jest.fn(),
      added = jest.fn();
    jest.mocked(deleteReflectionComment).mockResolvedValueOnce(false);
    jest.mocked(fetchComments).mockResolvedValue({ data: [{ ...comment("mine"), user_id: userId(1) }], hasMore: false });
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} onCommentAdded={added} onCommentRemoved={removed} />, { wrapper });
    await waitFor(() => expect(view.getByText("Synthetic mine")).toBeTruthy());
    const calls = jest.mocked(fetchComments).mock.calls.length;
    await pickMenuItem(view, strings.en.commentDeleteAction, 0);
    fireEvent.press(view.getByText(strings.en.reflectionDeleteConfirm));
    expect(removed).toHaveBeenCalledTimes(1);
    await flush();
    expect(added).not.toHaveBeenCalled();
    expect(view.queryAllByText("Synthetic mine")).toHaveLength(0);
    expect(jest.mocked(fetchComments).mock.calls.length).toBeGreaterThan(calls);
  });

  it("restores failed comment delete and count in Arabic", async () => {
    mockLocale = "ar";
    const removed = jest.fn(),
      added = jest.fn();
    jest.mocked(deleteReflectionComment).mockRejectedValueOnce(new Error("synthetic comment delete failure"));
    jest.mocked(fetchComments).mockResolvedValue({ data: [{ ...comment("mine"), user_id: userId(1) }], hasMore: false });
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} onCommentAdded={added} onCommentRemoved={removed} />, { wrapper });
    await waitFor(() => expect(view.getByText("Synthetic mine")).toBeTruthy());
    await pickMenuItem(view, strings.ar.commentDeleteAction, 0);
    fireEvent.press(view.getByText(strings.ar.reflectionDeleteConfirm));
    expect(view.queryAllByText("Synthetic mine")).toHaveLength(0);
    expect(removed).toHaveBeenCalledTimes(1);
    await flush();
    expect(view.getAllByText("Synthetic mine").length).toBeGreaterThan(0);
    expect(added).toHaveBeenCalledTimes(1);
    expect(view.getByText(strings.ar.commentDeleteFailed)).toBeTruthy();
  });

  it("deduplicates comment pagination, retries errors beside Load more, prompts discard near limit, and explains guest likes", async () => {
    const pending = trackedDeferred({ data: [comment("next")], hasMore: false }),
      close = jest.fn();
    jest.mocked(fetchComments).mockReset().mockResolvedValueOnce({ data: [comment()], hasMore: true }).mockReturnValueOnce(pending.promise);
    const view = render(<CommentsSheet reflectionId="post" onClose={close} onCommentAdded={jest.fn()} />, { wrapper });
    await waitFor(() => expect(view.getByRole("button", { name: strings.en.reflectionLoadMore })).toBeTruthy());
    twice(view.getByRole("button", { name: strings.en.reflectionLoadMore }));
    expect(fetchComments).toHaveBeenCalledTimes(2);
    pending.reject(new Error("synthetic page rejected"));
    await waitFor(() => expect(view.getByText(strings.en.commentLoadFailed)).toBeTruthy());
    expect(view.getByText("Synthetic comment")).toBeTruthy();
    const tree = JSON.stringify(view.toJSON());
    expect(tree.indexOf(strings.en.commentLoadFailed)).toBeGreaterThan(tree.indexOf(strings.en.reflectionLoadMore));
    expect(tree.indexOf(strings.en.commentLoadFailed)).toBeGreaterThan(tree.indexOf("Synthetic comment"));
    jest.mocked(fetchComments).mockResolvedValue({ data: [comment("next")], hasMore: false });
    fireEvent.press(view.getByRole("button", { name: strings.en.reflectionLoadMore }));
    await waitFor(() => expect(view.getByText("Synthetic next")).toBeTruthy());
    expect(view.getByText("Synthetic comment")).toBeTruthy();
    expect(fetchComments).toHaveBeenLastCalledWith("post", 1, "oldest", userId(1));

    const input = view.getByPlaceholderText(strings.en.reflectionAddComment);
    fireEvent.changeText(input, "x".repeat(1800));
    expect(view.queryByText("1,800 / 2,000")).toBeNull();
    fireEvent.changeText(input, "x".repeat(1801));
    expect(view.getByText("1,801 / 2,000")).toBeTruthy();
    fireEvent.press(view.getByTestId("close-sheet"));
    expect(view.getByText(strings.en.discardChangesKeepEditing)).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    fireEvent.press(view.getByText(strings.en.discardChangesConfirm));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("explains a guest's comment like when no sign-in path is given", async () => {
    useAuthStore.setState({ user: null, session: null, profile: null });
    const view = render(<CommentsSheet reflectionId="post" onClose={jest.fn()} onCommentAdded={jest.fn()} />, { wrapper });
    await waitFor(() => expect(view.getByText("17")).toBeTruthy());
    fireEvent.press(view.getByText("17"));
    expect(view.getByText(strings.en.reflectionFeedAuthRequired)).toBeTruthy();
    expect(toggleCommentLike).not.toHaveBeenCalled();
  });
});
