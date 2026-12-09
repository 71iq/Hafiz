import React, { type ReactNode } from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ReflectionFeedScreen from "@/app/(tabs)/reflection-feed";
import ReflectionJourneyScreen from "@/app/(tabs)/reflection-journey";
import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import { toArabicNumber } from "@/lib/arabic";
import { strings } from "@/lib/i18n/strings";
import {
  completeReflectionJourneyLevel,
  listReflectionJourneyLevels,
  saveReflectionJourneyDraft,
} from "@/lib/reflection-journey/queries";
import type { ReflectionJourneyLevelListItem } from "@/lib/reflection-journey/types";
import { fetchReflectionFeed } from "@/lib/reflections/api";
import { reflectionQueryKeys as keys } from "@/lib/reflections/query-keys";
import type { Reflection, ReflectionJuzRange } from "@/lib/reflections/types";
import { deferred } from "@/tests/jest/async";
import { makeSettings } from "@/tests/jest/settings";
import { flattenStyle } from "../rtl/rtl-test-utils";

let mockLocale: "en" | "ar" = "en";
let mockSettings = makeSettings();
let mockFocus: (() => void) | null = null;
const mockAuth: { user: { id: string } | null } = { user: null };
const mockRouter = { push: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => false) };
const mockDbGetAll = jest.fn(async (..._args: unknown[]) => []);
const mockDb = { getAllAsync: (...args: unknown[]) => mockDbGetAll(...args) };

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), navigate: jest.fn() },
  useRouter: () => mockRouter,
  useNavigation: () => ({ getState: () => ({ type: "tab" }) }),
}));
jest.mock("@react-navigation/native", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useFocusEffect: (callback: () => void) => {
      mockFocus = callback;
      useEffect(callback, [callback]);
    },
  };
});
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => mockSettings };
});
jest.mock("@/lib/i18n/useStrings", () => ({
  ...jest.requireActual<typeof import("@/lib/i18n/useStrings")>("@/lib/i18n/useStrings"),
  useStrings: () => jest.requireActual<typeof import("@/lib/i18n/strings")>("@/lib/i18n/strings").strings[mockLocale],
}));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (selector?: (state: typeof mockAuth) => unknown) => (selector ? selector(mockAuth) : mockAuth.user),
}));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => true }));
jest.mock("@/lib/reflections/api", () => ({ fetchReflectionFeed: jest.fn() }));
jest.mock("@/lib/deep-link", () => ({ setPendingDeepLink: jest.fn() }));
jest.mock("@/components/ui/ScreenContent", () => ({ useScreenContentLayout: () => ({}) }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  return { SafeAreaView: View, useSafeAreaInsets: () => insets };
});
jest.mock("@/components/ui/ResponsiveOverlay", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text, View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    ...jest.requireActual("@/components/ui/ResponsiveOverlay"),
    ResponsiveSheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <View>{children}</View> : null),
    OverlayBody: ({ children }: { children: ReactNode }) => <View>{children}</View>,
    OverlayHeader: ({ title }: { title?: string }) => (title ? <Text>{title}</Text> : null),
  };
});
jest.mock("@/components/ui/Toast", () => ({ Toast: () => null }));
jest.mock("@/components/ui/Skeleton", () => ({ ReflectionsSkeleton: () => null }));
jest.mock("@/components/ui/EmptyState", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text, Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    EmptyState: ({
      title,
      subtitle,
      actionLabel,
      onAction,
    }: {
      title?: string;
      subtitle?: string;
      actionLabel?: string;
      onAction?: () => void;
    }) => (
      <>
        {title ? <Text>{title}</Text> : null}
        {subtitle ? <Text>{subtitle}</Text> : null}
        {actionLabel && onAction ? (
          <Pressable onPress={onAction}>
            <Text>{actionLabel}</Text>
          </Pressable>
        ) : null}
      </>
    ),
  };
});
jest.mock("@/components/reflections/ReflectionCard", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text, Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    ReflectionCard: ({
      reflection,
      referenceLabel,
      onCommentsPress,
    }: {
      reflection: Reflection;
      referenceLabel?: string;
      onCommentsPress: (id: string) => void;
    }) => (
      <Pressable onPress={() => onCommentsPress(reflection.id)}>
        <Text>{`${reflection.id}|${reflection.comments_count}`}</Text>
        <Text testID="reference-label">{referenceLabel}</Text>
      </Pressable>
    ),
  };
});
jest.mock("@/components/reflections/CommentsSheet", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text, Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    CommentsSheet: ({ reflectionId, onCommentAdded }: { reflectionId: string | null; onCommentAdded: (id: string) => void }) =>
      reflectionId ? (
        <Pressable testID="confirmed-comment" onPress={() => onCommentAdded(reflectionId)}>
          <Text>Confirmed fixture comment</Text>
        </Pressable>
      ) : null,
  };
});
jest.mock("@shopify/flash-list", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    FlashList: ({
      data,
      renderItem,
      ListFooterComponent,
    }: {
      data: Reflection[];
      renderItem: (row: { item: Reflection }) => ReactNode;
      ListFooterComponent: ReactNode;
    }) => (
      <>
        {data.map((item) => (
          <React.Fragment key={item.id}>{renderItem({ item })}</React.Fragment>
        ))}
        {ListFooterComponent}
      </>
    ),
  };
});
jest.mock("@/lib/selection/context", () => ({
  SelectionProvider: ({ children }: { children: ReactNode }) => children,
  useSelection: () => ({ showToast: jest.fn() }),
}));
jest.mock("@/components/reflection-journey/JourneyAyahCard", () => ({ JourneyAyahCard: () => null }));
jest.mock("@/lib/zayt/presentation", () => ({
  useZaytSettings: () => ({ showZayt: true, zaytSounds: true }),
  useZaytLifetimeTier: () => 3,
}));
jest.mock("@/components/habit/ZaytAnimation", () => ({ ZaytAnimation: jest.fn(() => null) }));
jest.mock("@/lib/reflection-journey/queries", () => ({
  listReflectionJourneyLevels: jest.fn(),
  saveReflectionJourneyDraft: jest.fn(),
  completeReflectionJourneyLevel: jest.fn(),
}));

const setLocale = (locale: "en" | "ar") => {
  mockLocale = locale;
  mockSettings = makeSettings({ uiLanguage: locale, theme: "white", effectiveTheme: "white" });
};

const feedRow = (id = "post", count = 3, overrides: Partial<Reflection> = {}): Reflection => ({
  id,
  user_id: "author",
  surah: 2,
  ayah_start: 1,
  ayah_end: 1,
  juz_start: null,
  juz_end: null,
  content: "Synthetic",
  likes_count: 0,
  comments_count: count,
  status: "active",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...overrides,
});
type FeedPage = { data: Reflection[]; hasMore: boolean };
const feedPage = (id = "post", count = 3, hasMore = false): FeedPage => ({ data: [feedRow(id, count)], hasMore });

async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("ReflectionFeedScreen juz policy, pagination, comment deltas, and search row", () => {
  let client: QueryClient;
  let drain: (() => void) | undefined;
  const deferPage = () => {
    const d = deferred<FeedPage>();
    drain = () => d.resolve(feedPage());
    return d;
  };
  const renderFeed = () =>
    render(
      <QueryClientProvider client={client}>
        <ReflectionFeedScreen />
      </QueryClientProvider>,
    );
  const juzRow = (juz: number, start = 1, end = 10): ReflectionJuzRange => ({ juz, surah: 2, ayah_start: start, ayah_end: end });

  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.user = null;
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    jest.mocked(fetchReflectionFeed).mockResolvedValue(feedPage());
  });
  afterEach(async () => {
    drain?.();
    drain = undefined;
    await flush();
    client.clear();
  });

  describe.each(["en", "ar"] as const)("juz labels in %s", (language) => {
    beforeEach(() => setLocale(language));
    const num = (juz: number) => (language === "ar" ? toArabicNumber(juz) : String(juz));
    const ref = (text: string) => `\u2066${text.replace(/\d/g, (d) => num(Number(d)))}\u2069`;
    const renderLabel = (groups: { juz: number; ranges: ReflectionJuzRange[] }[], overrides: Partial<Reflection> = {}) => {
      client.setQueryData(["reflectionFeedOptions", language], { surahs: [], juz: groups });
      client.setQueryData(keys.feed.list({ filter: { type: "all" }, sort: "newest", searchTerm: "" }), {
        pages: [{ data: [feedRow("isolated-juz-policy", 0, overrides)], hasMore: false }],
        pageParams: [0],
      });
      const text = renderFeed().getByTestId("reference-label").props.children;
      expect(mockDbGetAll).not.toHaveBeenCalled();
      expect(fetchReflectionFeed).not.toHaveBeenCalled();
      return text;
    };

    it("omits juz when no range matches", () => {
      expect(renderLabel([])).toBe(`${strings[language].tabSurah} ${ref("2:1")}`);
    });
    it("uses first matching parent group even with row juz 0", () => {
      expect(renderLabel([{ juz: 22, ranges: [juzRow(0)] }, { juz: 7, ranges: [juzRow(9)] }])).toBe(
        `${strings[language].tabSurah} ${ref("2:1")} · ${strings[language].tabJuz} ${num(22)}`,
      );
    });
    it("preserves reordered overlap precedence", () => {
      expect(renderLabel([{ juz: 7, ranges: [juzRow(9)] }, { juz: 22, ranges: [juzRow(0)] }])).toBe(
        `${strings[language].tabSurah} ${ref("2:1")} · ${strings[language].tabJuz} ${num(7)}`,
      );
    });
    it("resolves start and end inclusively across separate groups", () => {
      expect(
        renderLabel(
          [
            { juz: 4, ranges: [juzRow(4, 1, 5)] },
            { juz: 5, ranges: [juzRow(5, 6, 10)] },
          ],
          { ayah_end: 6 },
        ),
      ).toBe(`${strings[language].tabSurah} ${ref("2:1-6")} · ${strings[language].tabJuz} ${ref("4-5")}`);
    });
    it("prefers stored finite juz labels over lookup", () => {
      expect(renderLabel([{ juz: 22, ranges: [juzRow(0)] }], { juz_start: 8, juz_end: 8 })).toBe(
        `${strings[language].tabSurah} ${ref("2:1")} · ${strings[language].tabJuz} ${num(8)}`,
      );
    });
    it("retains omission for matching parent zero label", () => {
      expect(renderLabel([{ juz: 0, ranges: [juzRow(9)] }])).toBe(`${strings[language].tabSurah} ${ref("2:1")}`);
    });
  });

  describe.each(["en", "ar"] as const)("feed recovery & search row in %s", (locale) => {
    beforeEach(() => setLocale(locale));

    async function laterRefresh() {
      expect(fetchReflectionFeed).toHaveBeenCalledTimes(1);
      expect(
        client.getQueryState(keys.feed.list({ filter: { type: "all" }, sort: "newest", searchTerm: "" }))?.isInvalidated,
      ).toBe(true);
      await act(async () => {
        void client.refetchQueries({ queryKey: keys.feed.all });
      });
    }

    it("deduplicates next page, retains rows through page error and retry, and mirrors search row", async () => {
      const pending = deferPage();
      jest
        .mocked(fetchReflectionFeed)
        .mockResolvedValueOnce(feedPage("post", 3, true))
        .mockReturnValueOnce(pending.promise)
        .mockReturnValueOnce(pending.promise);
      const view = renderFeed();
      await waitFor(() => expect(view.getByText("post|3")).toBeTruthy());

      let searchRow = view.getByPlaceholderText(strings[locale].reflectionFeedSearchPlaceholder).parent;
      while (searchRow && !flattenStyle(searchRow.props.style).flexDirection) searchRow = searchRow.parent;
      expect(flattenStyle(searchRow?.props.style)).toMatchObject({
        direction: "ltr",
        flexDirection: locale === "ar" ? "row-reverse" : "row",
      });

      let node = view.getByText(strings[locale].reflectionLoadMore);
      while (typeof node.props.onPress !== "function" && node.parent) node = node.parent;
      const press: () => void = node.props.onPress;
      act(() => {
        press();
        press();
      });
      expect(fetchReflectionFeed).toHaveBeenCalledTimes(2);
      pending.reject(new Error("synthetic page rejected"));
      await flush();
      await waitFor(() => expect(view.getByText(strings[locale].reflectionFeedRetry)).toBeTruthy());
      expect(view.getByText("post|3")).toBeTruthy();
      jest.mocked(fetchReflectionFeed).mockReset().mockResolvedValue(feedPage("next"));
      fireEvent.press(view.getByText(strings[locale].reflectionFeedRetry));
      await waitFor(() => expect(view.getByText("next|3")).toBeTruthy());
      expect(view.getByText("post|3")).toBeTruthy();
      expect(fetchReflectionFeed).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }));
    });

    it("admits one retry after a retained-data background refetch error", async () => {
      const pending = deferPage();
      jest
        .mocked(fetchReflectionFeed)
        .mockReset()
        .mockResolvedValueOnce(feedPage())
        .mockRejectedValueOnce(new Error("synthetic background refetch rejected"))
        .mockReturnValue(pending.promise);
      const view = renderFeed();
      await waitFor(() => expect(view.getByText("post|3")).toBeTruthy());
      await act(async () => {
        await client.invalidateQueries({ queryKey: keys.feed.all });
      });
      await flush();
      let node = view.getByText(strings[locale].reflectionFeedRetry);
      expect(view.getByText("post|3")).toBeTruthy();
      while (typeof node.props.onPress !== "function" && node.parent) node = node.parent;
      const press: () => void = node.props.onPress;
      act(() => {
        press();
        press();
      });
      expect(fetchReflectionFeed).toHaveBeenCalledTimes(3);
      pending.resolve(feedPage());
      await flush();
      expect(view.queryByText(strings[locale].reflectionFeedRetry)).toBeNull();
      expect(view.getByText("post|3")).toBeTruthy();
    });

    it("retires confirmed comment delta without double-adding and drops it when server reverts to old count", async () => {
      const pending = deferPage();
      jest.mocked(fetchReflectionFeed).mockResolvedValueOnce(feedPage()).mockReturnValueOnce(pending.promise);
      const view = renderFeed();
      await waitFor(() => expect(view.getByText("post|3")).toBeTruthy());
      fireEvent.press(view.getByText("post|3"));
      fireEvent.press(view.getByTestId("confirmed-comment"));
      await waitFor(() => expect(view.getByText("post|4")).toBeTruthy());
      await laterRefresh();
      pending.resolve(feedPage("post", 4));
      await flush();
      await waitFor(() =>
        expect(client.getQueryData(keys.feed.list({ filter: { type: "all" }, sort: "newest", searchTerm: "" }))).toMatchObject({
          pages: [{ data: [{ comments_count: 4 }] }],
        }),
      );
      expect(view.getByText("post|4")).toBeTruthy();
      expect(view.queryByText("post|5")).toBeNull();

      jest.mocked(fetchReflectionFeed).mockResolvedValue(feedPage("post", 3));
      await act(async () => {
        await client.invalidateQueries({ queryKey: keys.feed.all });
      });
      await flush();
      expect(view.getByText("post|3")).toBeTruthy();
      expect(view.queryByText("post|4")).toBeNull();
    });

    it("retires local comment delta after a successful unchanged-count reply", async () => {
      const pending = deferPage();
      jest.mocked(fetchReflectionFeed).mockResolvedValueOnce(feedPage()).mockReturnValueOnce(pending.promise);
      const view = renderFeed();
      await waitFor(() => expect(view.getByText("post|3")).toBeTruthy());
      fireEvent.press(view.getByText("post|3"));
      fireEvent.press(view.getByTestId("confirmed-comment"));
      await waitFor(() => expect(view.getByText("post|4")).toBeTruthy());
      await laterRefresh();
      pending.resolve(feedPage("post", 3));
      await flush();
      expect(view.getByText("post|3")).toBeTruthy();
      expect(view.queryByText("post|4")).toBeNull();
    });

    it("does not carry a count delta into a different feed key with the same revision", async () => {
      const pending = deferPage();
      jest
        .mocked(fetchReflectionFeed)
        .mockResolvedValueOnce(feedPage())
        .mockImplementation((input) => (input.sort === "popular" ? Promise.resolve(feedPage()) : pending.promise));
      const view = renderFeed();
      await waitFor(() => expect(view.getByText("post|3")).toBeTruthy());
      fireEvent.press(view.getByText("post|3"));
      fireEvent.press(view.getByTestId("confirmed-comment"));
      await waitFor(() => expect(view.getByText("post|4")).toBeTruthy());
      act(() => {
        client.setQueryData(keys.feed.list({ filter: { type: "all" }, sort: "popular", searchTerm: "" }), {
          pages: [feedPage()],
          pageParams: [0],
        });
      });
      fireEvent.press(view.getByLabelText(strings[locale].reflectionFeedSortBy));
      fireEvent.press(view.getByText(strings[locale].reflectionFeedSortPopular));
      await flush();
      expect(view.getByText(`${strings[locale].reflectionFeedSortBy}: ${strings[locale].reflectionFeedSortPopular}`)).toBeTruthy();
      expect(view.getByText("post|3")).toBeTruthy();
      expect(view.queryByText("post|4")).toBeNull();
    });
  });
});

describe.each(["en", "ar"] as const)("ReflectionJourneyScreen in %s", (language) => {
  const ORDER: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4 };
  const level = (
    id: string,
    status: ReflectionJourneyLevelListItem["status"],
    responseText = status === "available" ? "" : "a saved reflection",
  ): ReflectionJourneyLevelListItem => ({
    id,
    slug: id,
    order: ORDER[id] ?? 9,
    title: { en: `Title ${id}`, ar: `عنوان ${id}` },
    summary: { en: `Summary ${id}`, ar: `ملخص ${id}` },
    responsePrompt: { en: "Prompt", ar: "سؤال" },
    blocks: [],
    status,
    entry:
      status === "available"
        ? null
        : {
            levelId: id,
            status,
            responseText,
            createdAt: "2026-11-01T00:00:00.000Z",
            updatedAt: "2026-11-01T00:00:00.000Z",
            completedAt: status === "completed" ? "2026-11-01T00:00:00.000Z" : null,
          },
  });
  const baseLevels = [level("first", "completed"), level("second", "available")];
  type Node = { props: Record<string, unknown>; children: (Node | string)[] };
  const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));
  const s = strings[language];
  const summary = (id: string) => (language === "ar" ? `ملخص ${id}` : `Summary ${id}`);
  const title = (id: string) => (language === "ar" ? `عنوان ${id}` : `Title ${id}`);
  const pill = (view: ReturnType<typeof render>, id: string) =>
    view.getAllByRole("button").find((n) => String(n.props.accessibilityLabel ?? "").includes(title(id)))!;
  const btn = (view: ReturnType<typeof render>, label: string) =>
    view.getAllByRole("button").find((n) => n.props.accessibilityLabel === label || textOf(n as unknown as Node).includes(label))!;

  beforeEach(() => {
    jest.mocked(listReflectionJourneyLevels).mockReset();
    jest.mocked(saveReflectionJourneyDraft).mockReset();
    jest.mocked(completeReflectionJourneyLevel).mockReset();
    jest.mocked(ZaytAnimation).mockClear();
    mockAuth.user = null;
    setLocale(language);
  });
  afterEach(() => jest.restoreAllMocks());

  it("shows loading state, selects default level, and preserves selection across focus refresh", async () => {
    const load = deferred<ReflectionJourneyLevelListItem[]>();
    jest.mocked(listReflectionJourneyLevels).mockReturnValueOnce(load.promise).mockResolvedValue(baseLevels);
    const view = render(<ReflectionJourneyScreen />);
    expect(view.getByLabelText(s.reflectionJourneyLoading)).toBeTruthy();
    expect(view.queryByText(s.reflectionJourneyEmptyTitle)).toBeNull();
    await act(async () => {
      load.resolve(baseLevels);
    });
    expect(view.getByText(summary("second"))).toBeTruthy();
    expect(view.getByText(s.reflectionJourneyTitle)).toBeTruthy();
    expect(s.reflectionJourneyTitle).toBe(language === "ar" ? "رحلة التدبر" : "Reflection Journey");

    await act(async () => {
      fireEvent.press(pill(view, "first"));
    });
    expect(view.getByText(summary("first"))).toBeTruthy();
    await act(async () => {
      mockFocus?.();
    });
    expect(listReflectionJourneyLevels).toHaveBeenCalledTimes(2);
    expect(view.getByText(summary("first"))).toBeTruthy();
  });

  it("offers retry after a failed load", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.mocked(listReflectionJourneyLevels).mockRejectedValueOnce(new Error("synthetic failure")).mockResolvedValueOnce(baseLevels);
    const view = render(<ReflectionJourneyScreen />);
    await act(async () => {});
    expect(view.getByText(s.reflectionJourneyLoadFailed)).toBeTruthy();
    expect(view.queryByText(s.reflectionJourneyEmptyTitle)).toBeNull();
    await act(async () => {
      fireEvent.press(view.getByText(s.reflectionJourneyRetry));
    });
    expect(view.getByText(summary("second"))).toBeTruthy();
  });

  it("opens first draft by default without Next marker or locks", async () => {
    jest
      .mocked(listReflectionJourneyLevels)
      .mockResolvedValue([level("first", "available"), level("second", "available"), level("third", "draft")]);
    const view = render(<ReflectionJourneyScreen />);
    await act(async () => {});
    expect(view.getByText(summary("third"))).toBeTruthy();
    expect(view.getAllByText(s.reflectionJourneyStatusDraft).length).toBeGreaterThan(0);
    expect(view.queryByText(s.journeyNextMarker)).toBeNull();
    expect(view.queryByText("Locked")).toBeNull();
  });

  it("marks first unfinished as Next, enforces min length on complete, allows short draft, and completes later level", async () => {
    jest
      .mocked(listReflectionJourneyLevels)
      .mockResolvedValue([level("first", "available"), level("second", "available"), level("third", "available")]);
    const view = render(<ReflectionJourneyScreen />);
    await act(async () => {});
    expect(view.getByText(summary("first"))).toBeTruthy();
    expect(view.getAllByText(s.journeyNextMarker).length).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.press(pill(view, "third"));
    });
    expect(view.getByText(summary("third"))).toBeTruthy();
    const input = view.getByLabelText(s.reflectionJourneyResponseLabel);
    await act(async () => {
      fireEvent.changeText(input, "too short");
    });
    expect(btn(view, s.reflectionJourneySaveComplete).props.accessibilityState?.disabled).toBe(true);
    expect(view.getByText(s.journeyMoreToComplete.replace("{{n}}", language === "ar" ? "١" : "1"))).toBeTruthy();

    jest.mocked(saveReflectionJourneyDraft).mockResolvedValue(level("third", "draft", "too short").entry!);
    await act(async () => {
      fireEvent.press(btn(view, s.reflectionJourneySaveDraft));
    });
    expect(saveReflectionJourneyDraft).toHaveBeenCalledWith(mockDb, "third", "too short");

    await act(async () => {
      fireEvent.changeText(input, "long enough reflection");
    });
    expect(btn(view, s.reflectionJourneySaveComplete).props.accessibilityState?.disabled).toBe(false);
    jest.mocked(completeReflectionJourneyLevel).mockResolvedValue(level("third", "completed", "long enough reflection").entry!);
    jest
      .mocked(listReflectionJourneyLevels)
      .mockResolvedValue([level("first", "available"), level("second", "available"), level("third", "completed", "long enough reflection")]);
    await act(async () => {
      fireEvent.press(btn(view, s.reflectionJourneySaveComplete));
    });
    expect(completeReflectionJourneyLevel).toHaveBeenCalledWith(mockDb, "third", "long enough reflection");
    expect(completeReflectionJourneyLevel).toHaveBeenCalledTimes(1);
    expect(view.getByText(s.reflectionJourneyCompletedToast)).toBeTruthy();
    expect(view.queryByText(s.journeyFinished)).toBeNull();
    expect(view.getByText(s.journeyOpenUnfinished)).toBeTruthy();
  });

  it("shows finished state on revisit without celebrating and enables Save changes only when edited", async () => {
    jest.mocked(listReflectionJourneyLevels).mockResolvedValue([level("first", "completed"), level("second", "completed")]);
    const view = render(<ReflectionJourneyScreen />);
    await act(async () => {});
    expect(view.getByText(summary("second"))).toBeTruthy();
    expect(view.getByText(s.journeyFinished)).toBeTruthy();
    expect(jest.mocked(ZaytAnimation).mock.lastCall?.[0]).toMatchObject({ presentationId: null });
    expect(view.queryByText(s.journeyNextMarker)).toBeNull();
    expect(btn(view, s.journeySaveChanges).props.accessibilityState?.disabled).toBe(true);
    await act(async () => {
      fireEvent.changeText(view.getByLabelText(s.reflectionJourneyResponseLabel), "an edited reflection");
    });
    expect(btn(view, s.journeySaveChanges).props.accessibilityState?.disabled).toBe(false);
    expect(btn(view, s.journeyNextLevel).props.accessibilityState?.disabled).toBe(true);
  });

  it("celebrates finish on the last outstanding response when completed out of order", async () => {
    let items = ["first", "second", "third", "fourth"].map((id) => level(id, "available"));
    jest.mocked(listReflectionJourneyLevels).mockImplementation(async () => items);
    jest.mocked(completeReflectionJourneyLevel).mockImplementation(async (_db, id, text) => {
      const completed = level(id, "completed", text);
      items = items.map((item) => (item.id === id ? completed : item));
      return completed.entry!;
    });
    const view = render(<ReflectionJourneyScreen />);
    await act(async () => {});
    for (const id of ["second", "fourth", "first", "third"]) {
      expect(view.queryByText(s.journeyFinished)).toBeNull();
      fireEvent.press(pill(view, id));
      fireEvent.changeText(view.getByLabelText(s.reflectionJourneyResponseLabel), "a private reflection");
      await act(async () => {
        fireEvent.press(btn(view, s.reflectionJourneySaveComplete));
      });
    }
    expect(view.getByText(summary("third"))).toBeTruthy();
    expect(view.getByText(s.journeyFinished)).toBeTruthy();
    expect(view.queryByText(s.reflectionJourneyOpenNext)).toBeNull();
    expect(jest.mocked(ZaytAnimation).mock.lastCall?.[0]).toMatchObject({
      animation: "A15",
      lifetimeTier: 3,
      presentationId: `journey:third:${items[2].entry!.updatedAt}`,
    });
    fireEvent.press(btn(view, s.journeyNextLevel));
    expect(view.getByText(summary("fourth"))).toBeTruthy();
  });

  it("retains text and retries failed save, prompts before discarding unsaved edits, and clears on account switch", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.mocked(listReflectionJourneyLevels).mockResolvedValue([level("first", "available"), level("second", "available")]);
    const view = render(<ReflectionJourneyScreen />);
    await act(async () => {});
    await act(async () => {
      fireEvent.changeText(view.getByLabelText(s.reflectionJourneyResponseLabel), "kept words");
    });
    jest.mocked(saveReflectionJourneyDraft).mockRejectedValueOnce(new Error("synthetic failure"));
    await act(async () => {
      fireEvent.press(btn(view, s.reflectionJourneySaveDraft));
    });
    expect(view.getByText(s.reflectionJourneySaveFailed)).toBeTruthy();
    expect(view.getByLabelText(s.reflectionJourneyResponseLabel).props.value).toBe("kept words");

    jest.mocked(saveReflectionJourneyDraft).mockResolvedValueOnce(level("first", "draft", "kept words").entry!);
    await act(async () => {
      fireEvent.press(btn(view, s.reflectionJourneyRetry));
    });
    expect(saveReflectionJourneyDraft).toHaveBeenCalledTimes(2);
    expect(saveReflectionJourneyDraft).toHaveBeenLastCalledWith(mockDb, "first", "kept words");
    expect(view.queryByText(s.reflectionJourneySaveFailed)).toBeNull();

    await act(async () => {
      fireEvent.changeText(view.getByLabelText(s.reflectionJourneyResponseLabel), "unsaved");
    });
    await act(async () => {
      fireEvent.press(pill(view, "second"));
    });
    expect(view.getByText(s.journeyDiscardTitle)).toBeTruthy();
    expect(view.getByText(summary("first"))).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByText(s.discardChangesConfirm));
    });
    expect(view.getByText(summary("second"))).toBeTruthy();
    expect(view.getByLabelText(s.reflectionJourneyResponseLabel).props.value).toBe("");

    await act(async () => {
      fireEvent.changeText(view.getByLabelText(s.reflectionJourneyResponseLabel), "private words");
    });
    const pendingSave = deferred<NonNullable<ReflectionJourneyLevelListItem["entry"]>>();
    jest.mocked(saveReflectionJourneyDraft).mockReturnValue(pendingSave.promise);
    await act(async () => {
      fireEvent.press(btn(view, s.reflectionJourneySaveDraft));
    });
    mockAuth.user = { id: "other-account" };
    view.rerender(<ReflectionJourneyScreen />);
    await act(async () => {});
    expect(view.getByLabelText(s.reflectionJourneyResponseLabel).props.value).toBe("");
    await act(async () => {
      pendingSave.resolve(level("second", "draft", "private words").entry!);
    });
    expect(view.getByLabelText(s.reflectionJourneyResponseLabel).props.value).toBe("");
    expect(view.queryByText(s.reflectionJourneyStatusDraft)).toBeNull();
  });
});
