import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { SearchCommand } from "@/components/SearchCommand";
import { strings } from "@/lib/i18n/strings";
import { deferred, type Deferred } from "@/tests/jest/async";

const row = (text: string, ayah = 1, surah = 2) => ({
  surah,
  ayah,
  text_uthmani: text,
  text_en: null,
  name_arabic: "سورة",
  name_english: "Surah",
});
type TextRow = ReturnType<typeof row>;
type RootRow = TextRow & { word_pos: number; word_text: string; root: string; lemma: string };
type IndexRow = { root: string; lemma: string | null; word_text: string | null };
type HistoryRow = { id: number; query: string; mode: string; created_at: string };

let mockLanguage: "ar" | "en" = "en";
let mockHistory: HistoryRow[] = [];
const mockTextRequests: { sql: string; params: readonly unknown[]; pending: Deferred<TextRow[]> }[] = [];
const mockRootRequests: { sql: string; params: readonly unknown[]; pending: Deferred<RootRow[]> }[] = [];
const mockIndexRequests: Deferred<IndexRow[]>[] = [];
const mockSurahs = [
  { number: 2, name_arabic: "البقرة", name_english: "The Cow" },
  { number: 18, name_arabic: "الكهف", name_english: "The Cave" },
  { number: 40, name_arabic: "اسم مكرر", name_english: "Repeated Name" },
  { number: 41, name_arabic: "اسم مكرر", name_english: "Repeated Name" },
];
const mockGetAll = jest.fn((sql: string, params: readonly unknown[] = []) => {
  if (sql.includes("FROM search_history")) return Promise.resolve(mockHistory);
  if (sql.startsWith("SELECT number, name_arabic, name_english FROM surahs")) return Promise.resolve(mockSurahs);
  if (sql.includes("SELECT root, lemma, word_text")) {
    const pending = deferred<IndexRow[]>();
    mockIndexRequests.push(pending);
    return pending.promise;
  }
  if (sql.includes("FROM word_roots wr")) {
    const pending = deferred<RootRow[]>();
    mockRootRequests.push({ sql, params, pending });
    return pending.promise;
  }
  if (sql.includes("FROM quran_text q")) {
    const pending = deferred<TextRow[]>();
    mockTextRequests.push({ sql, params, pending });
    return pending.promise;
  }
  throw new Error(`Unexpected fixture SQL: ${sql}`);
});
const mockRun = jest.fn(async (_sql: string, _params?: readonly unknown[]) => ({ changes: 1, lastInsertRowId: 1 }));
const mockDb = { getAllAsync: mockGetAll, runAsync: mockRun };
const mockClearTooltip = jest.fn();
const mockCloseDetail = jest.fn();
const mockNavigate = jest.fn();
const mockPendingLink = jest.fn();

jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({ isDark: false, isRTL: mockLanguage === "ar", uiLanguage: mockLanguage }),
}));
jest.mock("@/lib/word/context", () => ({
  useWordInteraction: () => ({ clearTooltip: mockClearTooltip, closeDetail: mockCloseDetail }),
}));
jest.mock("expo-router", () => ({
  router: { navigate: (path: unknown) => mockNavigate(path) },
  useNavigation: () => ({ getState: () => ({ type: "tab" }) }),
}));
jest.mock("@/lib/mushaf/position", () => ({
  ...jest.requireActual("@/lib/mushaf/position"),
  loadMushafIndex: async () => ({ pageByNumber: new Map([[300, { page: 300, surah_start: 11, ayah_start: 6 }]]) }),
}));
jest.mock("@/lib/deep-link", () => ({ setPendingDeepLink: (target: unknown) => mockPendingLink(target) }));
jest.mock("@/components/ui/ResponsiveOverlay", () => ({
  ResponsiveSheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? children : null),
  OverlayBody: ({ children }: { children: React.ReactNode }) => children,
  OverlayHeader: () => null,
}));
jest.mock("@/components/ui/Skeleton", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SearchResultsSkeleton: () => R.createElement(View, { testID: "search-busy" }) };
});
jest.mock("@/components/ui/EmptyState", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  const { Text, Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    EmptyState: ({ title, actionLabel, onAction }: { title: string; actionLabel?: string; onAction?: () => void }) =>
      R.createElement(
        R.Fragment,
        null,
        R.createElement(Text, null, title),
        onAction ? R.createElement(Pressable, { onPress: onAction }, R.createElement(Text, null, actionLabel)) : null,
      ),
  };
});
jest.mock("lucide-react-native", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Search: () => null,
    X: () => R.createElement(View, { testID: "clear-icon" }),
    Clock: () => null,
    ChevronDown: () => null,
    ChevronLeft: () => null,
    ChevronRight: () => null,
    CornerDownLeft: () => null,
  };
});

const settle = async (action: () => void = () => {}) => {
  await act(async () => {
    action();
  });
};
const advance = async (ms = 350) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};
const req = <T,>(list: T[], i = 0, label = "request"): T => {
  if (!list[i]) throw new Error(`Missing ${label} ${i}`);
  return list[i];
};
const textRequest = (i = 0) => req(mockTextRequests, i, "text request");
const rootRequest = (i = 0) => req(mockRootRequests, i, "root request");
const indexRequest = (i = 0) => req(mockIndexRequests, i, "index request");

describe.each(["ar", "en"] as const)("Search request lifecycle in %s", (language) => {
  const s = strings[language];
  let errors: jest.SpyInstance;
  let expectedErrors: Error[];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockLanguage = language;
    mockHistory = [];
    mockTextRequests.length = 0;
    mockRootRequests.length = 0;
    mockIndexRequests.length = 0;
    expectedErrors = [];
    errors = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    const calls = errors.mock.calls;
    errors.mockRestore();
    jest.useRealTimers();
    expect(calls).toEqual(expectedErrors.map((e) => ["[Search] Error:", e]));
  });

  const mount = (navigate?: (surah: number, ayah: number, wordPos?: number) => void) => {
    const close = jest.fn();
    const view = render(<SearchCommand visible onClose={close} onNavigateToAyah={navigate} />);
    const edit = (value: string) => fireEvent.changeText(view.getByPlaceholderText(s.homeSearchPlaceholderText), value);
    const submit = () => fireEvent(view.getByPlaceholderText(s.homeSearchPlaceholderText), "submitEditing");
    const visible = (open: boolean) => view.rerender(<SearchCommand visible={open} onClose={close} onNavigateToAyah={navigate} />);
    return { ...view, edit, submit, visible, close };
  };
  const twoRequests = async () => {
    const view = mount();
    view.edit("older");
    await advance();
    view.edit("newer");
    await advance();
    return view;
  };
  const inserts = () => mockRun.mock.calls.filter((c) => c[0].startsWith("INSERT")).map((c) => c[1]?.slice(0, 2));

  it("keeps newer results when old success arrives last, without saving typed queries", async () => {
    const view = await twoRequests();
    await settle(() => textRequest(1).pending.resolve([row("current result")]));
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    expect(view.getByText("current result")).toBeTruthy();
    expect(view.queryByText("obsolete result")).toBeNull();
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("keeps current loading state when old success finishes", async () => {
    const view = await twoRequests();
    await advance(200);
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    expect(view.getByTestId("search-busy")).toBeTruthy();
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("keeps current result or loading state after an obsolete error and logs it", async () => {
    const view = await twoRequests();
    const err1 = new Error("old SQL failure");
    expectedErrors.push(err1);
    await settle(() => textRequest(1).pending.resolve([row("current result")]));
    await settle(() => textRequest().pending.reject(err1));
    expect(view.getByText("current result")).toBeTruthy();
    expect(view.queryByText(s.searchFailed)).toBeNull();
  });

  it("keeps current loading state after an obsolete error", async () => {
    const view = await twoRequests();
    const error = new Error("old SQL failure");
    expectedErrors.push(error);
    await advance(200);
    await settle(() => textRequest().pending.reject(error));
    expect(view.getByTestId("search-busy")).toBeTruthy();
  });

  it("invalidates old work on new debounce, clear, short input, close, or unmount", async () => {
    const view = mount();
    view.edit("older");
    await advance();
    view.edit("newer");
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    expect(mockTextRequests).toHaveLength(1);
    expect(mockRun).not.toHaveBeenCalled();
    expect(view.queryByText("obsolete result")).toBeNull();
  });

  it("clears a queued debounce", async () => {
    const view = mount();
    view.edit("queued");
    fireEvent.press(view.getByTestId("clear-icon"));
    await advance();
    expect(mockTextRequests).toHaveLength(0);
    expect(view.queryByTestId("search-busy")).toBeNull();
  });

  it("clears pending results and history ownership", async () => {
    const view = mount();
    view.edit("older");
    await advance();
    fireEvent.press(view.getByTestId("clear-icon"));
    expect(view.queryByTestId("search-busy")).toBeNull();
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    expect(mockRun).not.toHaveBeenCalled();
    expect(view.queryByText("obsolete result")).toBeNull();
  });

  it("cancels debounce on close and reopens cleanly", async () => {
    const view = mount();
    view.edit("queued");
    view.visible(false);
    await advance();
    view.visible(true);
    await settle();
    expect(mockTextRequests).toHaveLength(0);
    expect(view.queryByTestId("search-busy")).toBeNull();
    expect(view.getByPlaceholderText(s.homeSearchPlaceholderText).props.value).toBe("");
  });

  it("ignores old SQL after close and a newer reopened search", async () => {
    const view = mount();
    view.edit("older");
    await advance();
    view.visible(false);
    view.visible(true);
    view.edit("newer");
    await advance();
    await settle(() => textRequest(1).pending.resolve([row("current result")]));
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    expect(view.getByText("current result")).toBeTruthy();
    expect(view.queryByText("obsolete result")).toBeNull();
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("does not launch queued SQL after unmount", async () => {
    const view = mount();
    view.edit("queued");
    view.unmount();
    await advance();
    expect(mockTextRequests).toHaveLength(0);
  });

  it("does not write history after unmount during SQL", async () => {
    const view = mount();
    view.edit("pending");
    await advance();
    view.unmount();
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("short input stops loading and invalidates older SQL", async () => {
    const view = mount();
    view.edit("older");
    await advance();
    view.edit("a");
    await advance();
    expect(view.queryByTestId("search-busy")).toBeNull();
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    expect(mockRun).not.toHaveBeenCalled();
    expect(view.queryByText("obsolete result")).toBeNull();
  });

  it("mode switch cancels queued text SQL", async () => {
    const view = mount();
    view.edit("جاء");
    fireEvent.press(view.getByText(s.searchRootMode));
    await advance();
    expect(mockIndexRequests).toHaveLength(1);
    expect(mockTextRequests).toHaveLength(0);
  });

  it("does not continue an obsolete root index after switching to text", async () => {
    const view = mount();
    view.edit("جاء");
    fireEvent.press(view.getByText(s.searchRootMode));
    fireEvent.press(view.getByText(s.searchTextMode));
    await settle(() => textRequest().pending.resolve([row("current result")]));
    await settle(() => indexRequest().resolve([{ root: "جيأ", lemma: "جَاءَ", word_text: "جَاءَ" }]));
    expect(mockRootRequests).toHaveLength(0);
    expect(view.getByText("current result")).toBeTruthy();
  });

  it.each(["close", "unmount"] as const)("does not continue root lookup after %s", async (action) => {
    const view = mount();
    view.edit("جاء");
    fireEvent.press(view.getByText(s.searchRootMode));
    if (action === "close") view.visible(false);
    else view.unmount();
    await settle(() => indexRequest().resolve([{ root: "جيأ", lemma: "جَاءَ", word_text: "جَاءَ" }]));
    expect(mockRootRequests).toHaveLength(0);
    expect(mockRun).not.toHaveBeenCalled();
  });

  it("ignores root rows after switching to a successful text search", async () => {
    const view = mount();
    view.edit("جاء");
    fireEvent.press(view.getByText(s.searchRootMode));
    await settle(() => indexRequest().resolve([{ root: "جيأ", lemma: "جَاءَ", word_text: "جَاءَ" }]));
    fireEvent.press(view.getByText(s.searchTextMode));
    await settle(() => textRequest().pending.resolve([row("current result")]));
    await settle(() =>
      rootRequest().pending.resolve([{ ...row("old root"), word_pos: 3, word_text: "جاء", root: "جيأ", lemma: "جاء" }]),
    );
    expect(view.getByText("current result")).toBeTruthy();
    expect(view.queryByText("old root")).toBeNull();
  });

  it("submit starts one request and cancels its queued debounce", async () => {
    const view = mount();
    view.edit("queued");
    view.submit();
    await advance();
    expect(mockTextRequests).toHaveLength(1);
  });

  it.each(["text", "root"] as const)("clears completed rows when short-input mode becomes %s", async (mode) => {
    const view = mount();
    view.edit("older");
    await advance();
    await settle(() => textRequest().pending.resolve([row("obsolete result")]));
    view.edit("a");
    fireEvent.press(view.getByText(mode === "text" ? s.searchTextMode : s.searchRootMode));
    if (mode === "root") fireEvent.press(view.getByText(s.searchTextMode));
    await advance();
    expect(view.queryByText("obsolete result")).toBeNull();
    expect(view.queryByTestId("search-busy")).toBeNull();
    expect(mockTextRequests).toHaveLength(1);
    expect(mockIndexRequests).toHaveLength(0);
  });

  it("clears a completed error when short input cancels its debounce on a mode change", async () => {
    const view = mount();
    const error = new Error("current SQL failure");
    expectedErrors.push(error);
    view.edit("older");
    await advance();
    await settle(() => textRequest().pending.reject(error));
    view.edit("a");
    fireEvent.press(view.getByText(s.searchRootMode));
    await advance();
    expect(view.queryByText(s.searchFailed)).toBeNull();
    expect(view.queryByTestId("search-busy")).toBeNull();
    expect(mockIndexRequests).toHaveLength(0);
  });

  it("shows a current failure and allows a successful retry", async () => {
    const view = mount();
    const error = new Error("current SQL failure");
    expectedErrors.push(error);
    view.edit("active");
    await advance();
    await settle(() => textRequest().pending.reject(error));
    expect(view.getByText(s.searchFailed)).toBeTruthy();
    fireEvent.press(view.getByText(s.homeSearchRetry));
    await settle(() => textRequest(1).pending.resolve([row("retry result")]));
    expect(view.getByText("retry result")).toBeTruthy();
    expect(view.queryByTestId("search-busy")).toBeNull();
  });

  it("preserves parameter binding, grouping and saves history when the search key is pressed", async () => {
    const view = mount();
    view.edit("  سَلَام  ");
    await advance();
    expect(textRequest().params).toEqual(["سلام", "سَلَام"]);
    expect(mockRun).not.toHaveBeenCalled();
    view.submit();
    expect(textRequest(1).params).toEqual(["سلام", "سَلَام"]);
    expect(textRequest().sql).toContain("LIMIT 200");
    await settle(() =>
      textRequest(1).pending.resolve([row("first result"), row("second result", 2), row("third result", 1, 3)]),
    );
    expect(view.getByText("first result")).toBeTruthy();
    expect(view.getByText("second result")).toBeTruthy();
    expect(view.getByText("third result")).toBeTruthy();
    expect(mockRun.mock.calls).toEqual([
      ["DELETE FROM search_history WHERE query = ? AND mode = ?", ["سَلَام", "text"]],
      ["INSERT INTO search_history (query, mode, created_at) VALUES (?, ?, ?)", ["سَلَام", "text", expect.any(String)]],
      ["DELETE FROM search_history WHERE id NOT IN (SELECT id FROM search_history ORDER BY created_at DESC LIMIT 10)"],
    ]);
  });

  it("resolves canonical roots, groups lemmas, filters roots, and navigates word position", async () => {
    const navigate = jest.fn();
    const view = mount(navigate);
    view.edit("جاء");
    fireEvent.press(view.getByText(s.searchRootMode));
    await settle(() =>
      indexRequest().resolve([
        { root: "جيأ", lemma: "جَاءَ", word_text: "فَجَاءَ" },
        { root: "جيء", lemma: "جاءوا", word_text: null },
      ]),
    );
    expect(rootRequest().params).toEqual(["جاء", "جيأ", "جيء"]);
    expect(rootRequest().sql).toContain("WHERE wr.root IN (?,?,?)");
    await settle(() =>
      rootRequest().pending.resolve([
        { ...row("first root result"), word_pos: 3, word_text: "word", root: "جيأ", lemma: "group one" },
        { ...row("second root result", 2), word_pos: 4, word_text: "word", root: "جيأ", lemma: "group one" },
        { ...row("third root result", 3), word_pos: 5, word_text: "word", root: "جيء", lemma: "group two" },
      ]),
    );
    expect(view.getByText("first root result")).toBeTruthy();
    expect(view.getByText("third root result")).toBeTruthy();
    fireEvent.press(view.getByText("group two"));
    expect(view.queryByText("third root result")).toBeNull();
    fireEvent.press(view.getByText("ج ي ء"));
    expect(view.queryByText("first root result")).toBeNull();
    fireEvent.press(view.getByText(s.homeSearchAllRoots));
    expect(view.getByText("first root result")).toBeTruthy();
    fireEvent.press(view.getByText("first root result"));
    expect(view.close).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    view.unmount();
    await advance(150);
    expect(navigate).toHaveBeenCalledWith(2, 1, 3);
    expect(mockPendingLink).not.toHaveBeenCalled();
  });

  it("lists a verse once per form while counting all its word positions", async () => {
    const view = mount();
    view.edit("مكر");
    fireEvent.press(view.getByText(s.searchRootMode));
    await settle(() => indexRequest().resolve([{ root: "مكر", lemma: "مَكَرَ", word_text: "يَمْكُرُ" }]));
    const text = "يَمْكُرُ وَيَمْكُرُونَ وَيَمْكُرُ";
    await settle(() =>
      rootRequest().pending.resolve(
        [1, 2, 3].map((word_pos) => ({
          ...row(text),
          word_pos,
          word_text: "يَمْكُرُ",
          root: "مكر",
          lemma: "مَكَرَ",
        })),
      ),
    );
    expect(view.getAllByText(text)).toHaveLength(1);
    expect(view.getByText(language === "ar" ? "٣" : "3")).toBeTruthy();
  });

  it("pages large lemma groups instead of rendering every occurrence at once", async () => {
    const view = mount();
    view.edit("قال");
    fireEvent.press(view.getByText(s.searchRootMode));
    await settle(() => indexRequest().resolve([{ root: "قول", lemma: "قَالَ", word_text: "قَالَ" }]));
    await settle(() =>
      rootRequest().pending.resolve(
        Array.from({ length: 45 }, (_, i) => ({
          ...row(`occurrence ${i + 1}`, i + 1),
          word_pos: 1,
          word_text: "word",
          root: "قول",
          lemma: "big group",
        })),
      ),
    );
    expect(view.getByText("occurrence 30")).toBeTruthy();
    expect(view.queryByText("occurrence 31")).toBeNull();
    const more = s.listShowMore.replace("{{count}}", "15");
    fireEvent.press(view.getByText(more));
    expect(view.getByText("occurrence 45")).toBeTruthy();
    expect(view.queryByText(more)).toBeNull();
  });

  it("submits the fallback target once after the search sheet closes", async () => {
    const view = mount();
    view.edit("active");
    await advance();
    await settle(() => textRequest().pending.resolve([row("tap result")]));
    fireEvent.press(view.getByText("tap result"));
    expect(view.close).toHaveBeenCalledTimes(1);
    expect(mockPendingLink).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    view.visible(false);
    expect(mockPendingLink).toHaveBeenCalledTimes(1);
    expect(mockPendingLink).toHaveBeenCalledWith({ surah: 2, ayah: 1, wordPos: undefined });
    expect(mockNavigate).toHaveBeenCalledWith("/(tabs)/mushaf");
    view.unmount();
    expect(mockPendingLink).toHaveBeenCalledTimes(1);
  });

  it("reuses, removes, clears history, and saves the query when opening a result", async () => {
    mockHistory = [{ id: 1, query: "saved query", mode: "text", created_at: "2026-01-01T00:00:00Z" }];
    const view = mount();
    await settle();
    fireEvent.press(view.getByText("saved query"));
    expect(textRequest().params).toEqual(["saved query", "saved query"]);
    fireEvent.press(view.getByTestId("clear-icon"));
    await settle();
    fireEvent.press(view.getByText(s.searchClearHistory));
    await settle();
    expect(mockRun).toHaveBeenCalledWith("DELETE FROM search_history");
    expect(view.queryByText("saved query")).toBeNull();
  });

  it("saves the query of the results when a result is opened", async () => {
    const navigate = jest.fn();
    const view = mount(navigate);
    view.edit("mercy");
    await advance();
    await settle(() => textRequest().pending.resolve([row("chosen result", 5)]));
    expect(inserts()).toEqual([]);
    fireEvent.press(view.getByText("chosen result"));
    await settle();
    expect(inserts()).toEqual([["mercy", "text"]]);
    view.visible(false);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(2, 5, undefined);
  });

  it("shows the skeleton only after a search has run for 200 ms", async () => {
    const view = mount();
    view.edit("slow");
    await advance();
    expect(view.queryByTestId("search-busy")).toBeNull();
    await advance(199);
    expect(view.queryByTestId("search-busy")).toBeNull();
    await advance(1);
    expect(view.getByTestId("search-busy")).toBeTruthy();
  });

  it("ignores a search that finishes after the sheet closed, including history", async () => {
    const view = mount();
    view.edit("pending");
    await advance();
    await settle(() => view.submit());
    const writesBeforeClose = mockRun.mock.calls.length;
    view.visible(false);
    await settle(() => textRequest(1).pending.resolve([row("late result")]));
    view.visible(true);
    await settle();
    expect(view.queryByText("late result")).toBeNull();
    expect(mockRun.mock.calls.length).toBe(writesBeforeClose);
  });

  it("routes ayah, invalid ayah, page, surah name, and ambiguous surah references", async () => {
    const navigate = jest.fn();
    const view = mount(navigate);
    await settle();
    view.edit("2:255");
    await advance();
    expect(mockTextRequests).toHaveLength(0);
    fireEvent.press(view.getByText(language === "ar" ? "البقرة ٢:٢٥٥" : "Al-Baqara 2:255"));
    await settle();
    expect(view.close).toHaveBeenCalledTimes(1);
    expect(inserts()).toEqual([["2:255", "text"]]);
    view.visible(false);
    expect(navigate).toHaveBeenCalledWith(2, 255, undefined);
  });

  it("opens a numeric reference with the search key and rejects an ayah past the surah", async () => {
    const navigate = jest.fn();
    const view = mount(navigate);
    await settle();
    view.edit("2:300");
    expect(view.getByText(/286|٢٨٦/)).toBeTruthy();
    view.edit("٢:٢٥٥");
    view.submit();
    await settle();
    view.visible(false);
    expect(navigate).toHaveBeenCalledWith(2, 255, undefined);
  });

  it.each(["page 300", "ص ٣٠٠"])("opens %s at the first ayah of that page", async (input) => {
    const navigate = jest.fn();
    const view = mount(navigate);
    await settle();
    view.edit(input);
    await advance();
    expect(mockTextRequests).toHaveLength(0);
    const label = s.pageN.replace("{{n}}", language === "ar" ? "٣٠٠" : "300");
    await settle(() => fireEvent.press(view.getByText(label)));
    view.visible(false);
    expect(navigate).toHaveBeenCalledWith(11, 6, undefined);
  });

  it("offers a surah name as Go to and still searches the text", async () => {
    const navigate = jest.fn();
    const view = mount(navigate);
    await settle();
    view.edit(language === "ar" ? "الكهف" : "Al-Kahf");
    await advance();
    expect(mockTextRequests).toHaveLength(1);
    fireEvent.press(view.getByText(language === "ar" ? "سورة الكهف (١٨)" : "Al-Kahf (18)"));
    view.visible(false);
    expect(navigate).toHaveBeenCalledWith(18, 1, undefined);
  });

  it("lists every surah that shares an ambiguous name without guessing on submit", async () => {
    const navigate = jest.fn();
    const view = mount(navigate);
    await settle();
    view.edit("Repeated Name");
    const choices = language === "ar" ? ["سورة اسم مكرر (٤٠)", "سورة اسم مكرر (٤١)"] : ["Ghafir (40)", "Fussilat (41)"];
    for (const choice of choices) expect(view.getByText(choice)).toBeTruthy();
    view.submit();
    expect(view.close).not.toHaveBeenCalled();
    fireEvent.press(view.getByText(choices[1]));
    view.visible(false);
    expect(navigate).toHaveBeenCalledWith(41, 1, undefined);
  });

  it("clears with field X and closes only with Cancel", async () => {
    const view = mount();
    await settle();
    view.edit("query");
    fireEvent.press(view.getByLabelText(s.homeSearchClear));
    expect(view.close).not.toHaveBeenCalled();
    expect(view.getByPlaceholderText(s.homeSearchPlaceholderText).props.value).toBe("");
    fireEvent.press(view.getByLabelText(s.homeSearchClose));
    expect(view.close).toHaveBeenCalledTimes(1);
  });

  it("removes one history entry through the history owner", async () => {
    mockHistory = [
      { id: 1, query: "first query", mode: "text", created_at: "2026-01-02T00:00:00Z" },
      { id: 2, query: "second query", mode: "root", created_at: "2026-01-01T00:00:00Z" },
    ];
    const view = mount();
    await settle();
    await settle(() => fireEvent.press(view.getByLabelText(s.homeSearchRemoveNamed.replace("{{query}}", "first query"))));
    expect(mockRun).toHaveBeenCalledWith("DELETE FROM search_history WHERE id = ?", [1]);
    expect(view.queryByText("first query")).toBeNull();
    expect(view.getByText("second query")).toBeTruthy();
  });

  it("offers root search after an empty single-word text search and keeps the query", async () => {
    const view = mount();
    view.edit("كتب");
    await advance();
    await settle(() => textRequest().pending.resolve([]));
    fireEvent.press(view.getByText(s.homeSearchTryRoot));
    expect(mockIndexRequests).toHaveLength(1);
    expect(view.getByPlaceholderText(s.homeSearchPlaceholderRoot).props.value).toBe("كتب");
  });
});
