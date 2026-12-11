import React from "react";
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { User } from "@supabase/supabase-js";
import { ReflectionsSection } from "@/components/reflections/ReflectionsSection";
import { useAuthStore } from "@/lib/auth/store";
import { strings } from "@/lib/i18n/strings";
import { fetchReflections } from "@/lib/reflections/api";
import {
  addPendingComment,
  addPendingPost,
  offerRecoveredDraft,
  pendingId,
  pendingKeys,
  resetPendingReflectionWritesForTests,
  settleListedComments,
  settleListedPosts,
  takeRecoveredDraft,
  usePendingComments,
  usePendingPosts,
} from "@/lib/reflections/pending";
import type { Reflection, ReflectionComment } from "@/lib/reflections/types";
import { deferred } from "@/tests/jest/async";

jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("@/lib/auth/oauth", () => ({ startAppOAuth: jest.fn() }));
jest.mock("@/lib/quran-foundation/user", () => ({ connectQfFromSession: jest.fn() }));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({ isDark: false, themeColors: { surfaceLow: "white" } }),
}));
jest.mock("@/lib/i18n/useStrings", () => ({
  useStrings: () => jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings").strings.en,
}));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => true, supabase: {} }));
jest.mock("@/lib/reflections/api", () => ({ fetchReflections: jest.fn(), fetchReflectionCount: async () => 1 }));
jest.mock("@/components/reflections/WriteReflectionSheet", () => ({ WriteReflectionSheet: () => null }));
jest.mock("@/components/ui/Skeleton", () => ({ ReflectionsSkeleton: () => null }));
jest.mock("@/components/ui/OperationNoticeProvider", () => ({ useOperationNotice: () => jest.fn() }));
jest.mock("@/components/ui/EmptyState", () => ({ EmptyState: () => null }));

let mockUndoComment: (() => void) | null = null;
jest.mock("@/components/reflections/CommentsSheet", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    CommentsSheet: ({
      reflectionId,
      onCommentAdded,
      onCommentRemoved,
    }: {
      reflectionId: string | null;
      onCommentAdded: (id: string) => void;
      onCommentRemoved: (id: string) => void;
    }) =>
      reflectionId ? (
        <Pressable
          testID="add-comment"
          onPress={() => {
            onCommentAdded(reflectionId);
            mockUndoComment = () => onCommentRemoved(reflectionId);
          }}
        >
          <Text>Add</Text>
        </Pressable>
      ) : null,
  };
});
jest.mock("@/components/reflections/ReflectionCard", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text, View, Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    ReflectionCard: ({
      reflection,
      onLikeToggled,
      onCommentsPress,
    }: {
      reflection: Reflection;
      onLikeToggled: (id: string, liked: boolean, delta: number) => void;
      onCommentsPress: (id: string) => void;
    }) => (
      <View>
        <Text testID={reflection.id}>{`${reflection.id}|liked:${reflection.user_has_liked}|comments:${reflection.comments_count}`}</Text>
        <Pressable
          testID={`like-${reflection.id}`}
          onPress={() => onLikeToggled(reflection.id, !reflection.user_has_liked, reflection.user_has_liked ? -1 : 1)}
        >
          <Text>Like</Text>
        </Pressable>
        <Pressable testID={`comments-${reflection.id}`} onPress={() => onCommentsPress(reflection.id)}>
          <Text>Comments</Text>
        </Pressable>
      </View>
    ),
  };
});

const user = (id: string): User => ({ id, aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01" });
const row = (liked: boolean, id = "synthetic-post", userId = "synthetic-author"): Reflection => ({
  id,
  user_id: userId,
  surah: 2,
  ayah_start: 1,
  ayah_end: 1,
  content: "Synthetic",
  likes_count: 1,
  comments_count: 0,
  status: "active",
  created_at: "2026-01-01",
  updated_at: "2026-01-01",
  user_has_liked: liked,
});
type Page = { data: Reflection[]; hasMore: boolean };
const page = (liked: boolean, hasMore = false, id = "synthetic-post"): Page => ({ data: [row(liked, id)], hasMore });
const key = (id?: string, surah = 2, ayah = 1) => ["reflections", surah, ayah, 0, id];

describe("pending reflection writes", () => {
  const VIEWER = "00000000-0000-4000-8000-000000000001";
  const OTHER = "00000000-0000-4000-8000-000000000002";
  const comment = (id: string): ReflectionComment => ({
    id,
    reflection_id: "post",
    user_id: VIEWER,
    content: "Synthetic",
    likes_count: 0,
    created_at: "2026-11-20T00:00:00Z",
  });

  afterEach(() => {
    act(() => {
      resetPendingReflectionWritesForTests();
    });
  });

  it("queues failed drafts FIFO per viewer/target and settles listed posts/comments only for the matching viewer", () => {
    const draftKey = pendingKeys.reflectionDraft(VIEWER, { surah: 2, ayahStart: 1, ayahEnd: 1 });
    expect(offerRecoveredDraft(draftKey, { content: "First draft", failure: "post" })).toBe(false);
    expect(offerRecoveredDraft(draftKey, { content: "Second draft", failure: "post" })).toBe(false);
    expect(takeRecoveredDraft(draftKey)).toEqual({ content: "First draft", failure: "post" });
    expect(takeRecoveredDraft(draftKey)).toEqual({ content: "Second draft", failure: "post" });
    expect(takeRecoveredDraft(draftKey)).toBeNull();
    offerRecoveredDraft(draftKey, { content: "Mine", failure: "post" });
    expect(takeRecoveredDraft(pendingKeys.reflectionDraft(OTHER, { surah: 2, ayahStart: 1, ayahEnd: 1 }))).toBeNull();

    const posts = renderHook(() => usePendingPosts(VIEWER, () => true));
    const comments = renderHook(() => usePendingComments(VIEWER, "post"));
    act(() => {
      addPendingPost({ token: {}, viewerId: VIEWER, status: "saved", reflection: row(false, "listed", VIEWER) });
      addPendingPost({ token: {}, viewerId: VIEWER, status: "saved", reflection: row(false, "unlisted", VIEWER) });
      addPendingPost({ token: {}, viewerId: VIEWER, status: "sending", reflection: row(false, "listed-too", VIEWER) });
      addPendingComment({ token: {}, viewerId: VIEWER, status: "saved", comment: comment("listed") });
      addPendingComment({ token: {}, viewerId: VIEWER, status: "saved", comment: comment("unlisted") });
    });
    expect(posts.result.current.map((r) => r.id)).toEqual(["listed-too", "unlisted", "listed"]);
    act(() => {
      settleListedPosts(VIEWER, new Set(["listed", "listed-too"]));
      settleListedComments(VIEWER, new Set(["listed"]));
    });
    expect(posts.result.current.map((r) => r.id)).toEqual(["listed-too", "unlisted"]);
    expect(comments.result.current.map((r) => r.id)).toEqual(["unlisted"]);
    act(() => {
      settleListedPosts(OTHER, new Set(["unlisted"]));
    });
    expect(posts.result.current.map((r) => r.id)).toEqual(["listed-too", "unlisted"]);
  });
});

describe("reflection state follows active viewer and ayah", () => {
  let client: QueryClient;
  const screen = (surah = 2, ayah = 1, initiallyExpanded = true) => (
    <QueryClientProvider client={client}>
      <ReflectionsSection surah={surah} ayah={ayah} initiallyExpanded={initiallyExpanded} />
    </QueryClientProvider>
  );

  beforeEach(() => {
    jest.clearAllMocks();
    mockUndoComment = null;
    useAuthStore.setState({ user: user("synthetic-a"), session: null, profile: null });
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  });
  afterEach(() => {
    cleanup();
    resetPendingReflectionWritesForTests();
    client.clear();
    useAuthStore.setState({ user: null, session: null, profile: null });
    jest.restoreAllMocks();
  });

  it.each(["synthetic-b", undefined])("renders the fresh active cache after switching to %s", async (id) => {
    client.setQueryData(key(id), page(false));
    jest.mocked(fetchReflections).mockResolvedValue(page(true));
    const view = render(screen());
    await waitFor(() => expect(view.getByText("synthetic-post|liked:true|comments:0")).toBeTruthy());
    act(() => {
      useAuthStore.setState({ user: id ? user(id) : null });
    });
    await waitFor(() => expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy());
    expect(client.getQueryData(key(id))).toEqual(page(false));
    expect(fetchReflections).toHaveBeenCalledTimes(1);
  });

  it("shows pending post first on its ayah with count and hides it on another ayah/account", async () => {
    client.setQueryData(key("synthetic-a"), page(false));
    jest.mocked(fetchReflections).mockResolvedValue(page(false));
    act(() => {
      addPendingPost({
        token: {},
        viewerId: "synthetic-a",
        status: "sending",
        reflection: row(false, pendingId("new"), "synthetic-a"),
      });
    });
    const view = render(screen());
    await waitFor(() => expect(view.getByText("2")).toBeTruthy());
    const tree = JSON.stringify(view.toJSON());
    expect(tree.indexOf("pending:new|")).toBeGreaterThan(-1);
    expect(tree.indexOf("pending:new|")).toBeLessThan(tree.indexOf("synthetic-post|"));
    view.rerender(screen(2, 2));
    await waitFor(() => expect(view.queryByTestId("pending:new") === null).toBe(true));
    view.rerender(screen());
    await waitFor(() => expect(view.getByTestId("pending:new")).toBeTruthy());
    act(() => {
      useAuthStore.setState({ user: user("synthetic-b") });
    });
    await waitFor(() => expect(view.queryByTestId("pending:new") === null).toBe(true));
  });

  it("reverts failed comment count via undo callback and preserves cached rows on local like/comment updates", () => {
    client.setQueryData(key("synthetic-a"), page(true));
    const view = render(screen());
    fireEvent.press(view.getByTestId("like-synthetic-post"));
    expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy();
    fireEvent.press(view.getByTestId("comments-synthetic-post"));
    fireEvent.press(view.getByTestId("add-comment"));
    expect(view.getByText("synthetic-post|liked:false|comments:1")).toBeTruthy();
    expect(client.getQueryData(key("synthetic-a"))).toEqual(page(true));
    act(() => {
      mockUndoComment?.();
    });
    expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy();
  });

  it("isolates late first-page A completion from active B rows", async () => {
    const a = deferred<Page>(),
      b = deferred<Page>();
    jest.mocked(fetchReflections).mockImplementation((_s, _a, _p, id) => (id === "synthetic-a" ? a.promise : b.promise));
    const view = render(screen());
    await waitFor(() => expect(fetchReflections).toHaveBeenCalledWith(2, 1, 0, "synthetic-a"));
    act(() => {
      useAuthStore.setState({ user: user("synthetic-b") });
    });
    await waitFor(() => expect(fetchReflections).toHaveBeenCalledWith(2, 1, 0, "synthetic-b"));
    await act(async () => {
      b.resolve(page(false));
    });
    await waitFor(() => expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy());
    await act(async () => {
      a.resolve(page(true));
    });
    expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy();
    expect(client.getQueryData(key("synthetic-b"))).toEqual(page(false));
  });

  it("appends manual pagination without mutating base cache and deduplicates rapid presses", async () => {
    const pending = deferred<Page>();
    client.setQueryData(key("synthetic-a"), page(true, true));
    jest.mocked(fetchReflections).mockReturnValue(pending.promise);
    const view = render(screen());
    expect(view.getByText("synthetic-post|liked:true|comments:0")).toBeTruthy();
    let target = view.getByText(strings.en.reflectionLoadMore);
    while (typeof target.props.onPress !== "function" && target.parent) target = target.parent;
    const press: () => void = target.props.onPress;
    act(() => {
      press();
      press();
    });
    expect(fetchReflections).toHaveBeenCalledTimes(1);
    expect(fetchReflections).toHaveBeenCalledWith(2, 1, 1, "synthetic-a");
    await act(async () => {
      pending.resolve({ data: [row(true), row(false, "second-page")], hasMore: false });
    });
    expect(view.getAllByTestId("synthetic-post")).toHaveLength(1);
    expect(view.getAllByTestId("second-page")).toHaveLength(1);
    expect(client.getQueryData(key("synthetic-a"))).toEqual(page(true, true));
  });

  it("retires pending manual page on first-page refresh and replaces manual pages on refetch", async () => {
    const pending = deferred<Page>();
    client.setQueryData(key("synthetic-a"), page(true, true));
    jest
      .mocked(fetchReflections)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(page(false, false, "fresh-first"));
    const view = render(screen());
    fireEvent.press(view.getByText(strings.en.reflectionLoadMore));
    await act(async () => {
      await client.invalidateQueries({ queryKey: key("synthetic-a"), exact: true });
    });
    await waitFor(() => expect(view.getByTestId("fresh-first")).toBeTruthy());
    await act(async () => {
      pending.resolve(page(true, false, "obsolete-page"));
    });
    expect(view.queryByTestId("obsolete-page")).toBeNull();
    expect(view.getByTestId("fresh-first")).toBeTruthy();
  });

  it("blocks late manual A pagination after switching to B", async () => {
    const extra = deferred<Page>();
    jest.mocked(fetchReflections).mockImplementation((_s, _a, p, id) =>
      id === "synthetic-a" ? (p === 0 ? Promise.resolve(page(true, true)) : extra.promise) : Promise.resolve(page(false)),
    );
    const view = render(screen());
    await waitFor(() => expect(view.getByText(strings.en.reflectionLoadMore)).toBeTruthy());
    fireEvent.press(view.getByText(strings.en.reflectionLoadMore));
    await waitFor(() => expect(fetchReflections).toHaveBeenCalledWith(2, 1, 1, "synthetic-a"));
    act(() => {
      useAuthStore.setState({ user: user("synthetic-b") });
    });
    await waitFor(() => expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy());
    await act(async () => {
      extra.resolve(page(true, false, "late-a-row"));
    });
    expect(view.queryByTestId("late-a-row")).toBeNull();
    expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy();
  });

  it("switches to next ayah's fresh cache and replaces manual pages on refetch", async () => {
    client.setQueryData(key("synthetic-a", 3, 5), page(false, false, "next-ayah"));
    jest
      .mocked(fetchReflections)
      .mockResolvedValueOnce(page(true, true))
      .mockResolvedValueOnce(page(true, false, "second-page"))
      .mockResolvedValueOnce(page(false));
    const view = render(screen());
    await waitFor(() => expect(view.getByText(strings.en.reflectionLoadMore)).toBeTruthy());
    fireEvent.press(view.getByText(strings.en.reflectionLoadMore));
    await waitFor(() => expect(view.getByTestId("second-page")).toBeTruthy());
    await act(async () => {
      await client.invalidateQueries({ queryKey: key("synthetic-a"), exact: true });
    });
    await waitFor(() => expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy());
    expect(view.queryByTestId("second-page")).toBeNull();

    view.rerender(screen(3, 5));
    await waitFor(() => expect(view.getByTestId("next-ayah")).toBeTruthy());
    expect(view.queryByTestId("synthetic-post")).toBeNull();
  });

  it("retains rows and retries after manual-page failure", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest
      .mocked(fetchReflections)
      .mockResolvedValueOnce(page(true, true))
      .mockRejectedValueOnce(new Error("Synthetic page failure"))
      .mockResolvedValueOnce(page(true, false, "retry-row"));
    const view = render(screen());
    await waitFor(() => expect(view.getByRole("button", { name: strings.en.reflectionLoadMore })).toBeTruthy());
    fireEvent.press(view.getByRole("button", { name: strings.en.reflectionLoadMore }));
    await waitFor(() => expect(view.getByText(strings.en.reflectionLoadFailed)).toBeTruthy());
    expect(view.getByTestId("synthetic-post")).toBeTruthy();
    fireEvent.press(view.getByRole("button", { name: strings.en.reflectionLoadMore }));
    await waitFor(() => expect(view.getByTestId("retry-row")).toBeTruthy());
    expect(view.queryByText(strings.en.reflectionLoadFailed)).toBeNull();
  });

  it("resets expansion and open comments on viewer changes", async () => {
    client.setQueryData(key("synthetic-a"), page(true));
    client.setQueryData(key("synthetic-b"), page(false));
    const view = render(screen(2, 1, false));
    expect(view.queryByTestId("synthetic-post")).toBeNull();
    fireEvent.press(view.getByText(strings.en.reflections));
    expect(view.getByTestId("synthetic-post")).toBeTruthy();
    fireEvent.press(view.getByTestId("comments-synthetic-post"));
    expect(view.getByTestId("add-comment")).toBeTruthy();
    act(() => {
      useAuthStore.setState({ user: user("synthetic-b") });
    });
    expect(view.queryByTestId("add-comment")).toBeNull();
    expect(view.queryByTestId("synthetic-post")).toBeNull();
    fireEvent.press(view.getByText(strings.en.reflections));
    await waitFor(() => expect(view.getByText("synthetic-post|liked:false|comments:0")).toBeTruthy());
  });
});
