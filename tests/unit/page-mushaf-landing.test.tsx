import React, { type ComponentProps } from "react";
import { Dimensions, FlatList, Platform, View } from "react-native";
import { act, render } from "@testing-library/react-native";
import { PageMushaf } from "@/components/mushaf/PageMushaf";
import { MushafSlider } from "@/components/mushaf/MushafSlider";

const PAGES = 604;
let mockFont = "qcf2";
const mockLoadFont = jest.fn(async (_style: string, _page: number) => undefined);
const mockDb = {
  getAllAsync: jest.fn(async (sql: string): Promise<unknown[]> => {
    if (sql.includes("FROM page_map")) {
      return Array.from({ length: PAGES }, (_, i) => ({ page: i + 1, surah_start: 1, ayah_start: i + 1, surah_end: 1, ayah_end: i + 1 }));
    }
    if (sql.includes("FROM quran_text")) {
      return Array.from({ length: PAGES }, (_, i) => ({ surah: 1, ayah: i + 1, text_qcf2: "G1 G2", text_uthmani: "x", v2_page: i + 1 }));
    }
    if (sql.includes("FROM surahs")) {
      return [{ number: 1, name_arabic: "سورة", name_english: "Fixture", ayah_count: PAGES, revelation_type: "Meccan" }];
    }
    if (sql.includes("FROM page_lines") || sql.includes("FROM juz_map")) return [];
    throw new Error(`Unexpected read: ${sql}`);
  }),
};

jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return {
    ...actual,
    useSettings: () => ({
      fontSize: actual.FONT_SIZE_STEPS_MOBILE[actual.DEFAULT_FONT_SIZE_INDEX],
      fontSizeIndex: actual.DEFAULT_FONT_SIZE_INDEX,
      lineHeight: actual.FONT_SIZE_LINE_HEIGHTS_MOBILE[actual.DEFAULT_FONT_SIZE_INDEX],
      pageScroll: "vertical",
      isRTL: false,
      isDark: false,
      uiLanguage: "en",
      quranRenderFontStyle: mockFont,
    }),
  };
});
jest.mock("@/components/mushaf/MushafPage", () => ({
  ...jest.requireActual("@/components/mushaf/MushafPage"),
  MushafPage: () => null,
  loadPageWordsData: async () => null,
}));
jest.mock("@/components/mushaf/AyahDetailModal", () => ({ AyahDetailModal: () => null }));
jest.mock("@/components/mushaf/JuzNameText", () => ({ JuzNameText: () => null }));
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));
jest.mock("@/lib/fonts/loader", () => ({
  isSurahNameFontLoaded: () => true,
  loadSurahNameFont: async () => undefined,
  loadQuranPageFont: (style: string, page: number) => mockLoadFont(style, page),
  surahNameFontName: () => "FixtureSurahFont",
  surahNameGlyph: () => undefined,
}));

type Props = ComponentProps<typeof PageMushaf>;
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");
let scrollTo: jest.SpyInstance;

beforeEach(() => {
  mockLoadFont.mockClear();
  mockFont = "qcf2";
  jest.useFakeTimers();
  const dim = { width: 390, height: 844, scale: 1, fontScale: 1 };
  act(() => {
    Dimensions.set({ window: dim, screen: dim });
  });
  scrollTo = jest.spyOn(FlatList.prototype, "scrollToOffset").mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  act(() => {
    Dimensions.set({ window: originalWindow, screen: originalScreen });
  });
});

async function flush(ms = 0) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

function setup(props: Partial<Props>) {
  const onPageChange = jest.fn<void, [number]>();
  const view = render(<PageMushaf currentPage={1} onPageChange={onPageChange} {...props} />);
  const list = () => view.UNSAFE_getByType(FlatList);
  const pageStart = (page: number) => list().props.getItemLayout(null, page - 1).offset as number;
  const offsets = () => scrollTo.mock.calls.map(([params]) => params.offset as number);
  const scrolled = (y: number) =>
    act(() => {
      list().props.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } });
    });
  const contentSized = (height: number) =>
    act(() => {
      list().props.onContentSizeChange(390, height);
    });
  const rerender = (next: Partial<Props>) =>
    view.rerender(<PageMushaf currentPage={1} onPageChange={onPageChange} {...props} {...next} />);
  return { view, list, pageStart, offsets, scrolled, contentSized, rerender, onPageChange };
}

it("stays on the requested page when the target arrives after the pages loaded and resized", async () => {
  const reader = setup({ currentPage: 1 });
  await flush();
  const before = reader.pageStart(303);
  const container = reader.view.UNSAFE_getAllByType(View).find((node) => typeof node.props.onLayout === "function");
  await act(async () => {
    container?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 700 } } });
  });
  expect(reader.pageStart(303)).not.toBe(before);

  scrollTo.mockClear();
  reader.rerender({ currentPage: 303 });
  const target = reader.pageStart(303);
  expect(reader.offsets()).toEqual([target]);
  reader.scrolled(target);
  reader.contentSized(target + 50_000);
  await flush(1600);

  expect(reader.offsets().every((offset) => offset === target)).toBe(true);
  expect(reader.onPageChange.mock.calls.map(([page]) => page)).toEqual([303]);
});

it("ignores a late copy of a page it reported and still follows a new request", async () => {
  const reader = setup({ currentPage: 1 });
  await flush();
  reader.scrolled(0);
  reader.scrolled(reader.pageStart(5));
  reader.scrolled(reader.pageStart(6));
  expect(reader.onPageChange.mock.calls.map(([page]) => page)).toEqual([5, 6]);

  scrollTo.mockClear();
  reader.rerender({ currentPage: 5 });
  reader.rerender({ currentPage: 6 });
  await flush();
  expect(reader.offsets()).toEqual([]);

  reader.rerender({ currentPage: 42 });
  expect(reader.offsets()).toEqual([reader.pageStart(42)]);
});

it("does not commit a page for a scroll the rail made itself", async () => {
  const onCommit = jest.fn();
  const view = render(<MushafSlider currentPage={42} onCommit={onCommit} onExpand={() => undefined} index={null} />);
  const rail = view.UNSAFE_getByType(FlatList);
  const host = view.UNSAFE_getAllByType(View).find((node) => typeof node.props.onLayout === "function");
  await act(async () => {
    host?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 30 } } });
  });
  view.rerender(<MushafSlider currentPage={43} onCommit={onCommit} onExpand={() => undefined} index={null} />);
  await flush(200);
  const page42 = (604 - 42) * 26;
  act(() => {
    rail.props.onScroll({ nativeEvent: { contentOffset: { x: page42, y: 0 } } });
  });
  await flush(400);
  expect(onCommit).not.toHaveBeenCalled();
});

it("shares a single Quran read between simultaneous page readers", async () => {
  mockDb.getAllAsync.mockClear();
  const one = setup({ currentPage: 300 });
  const two = setup({ currentPage: 301 });
  await flush();
  expect(mockDb.getAllAsync.mock.calls.filter(([sql]) => sql.includes("FROM quran_text"))).toHaveLength(1);
  expect(one.list().props.initialScrollIndex).toBe(299);
  expect(two.list().props.initialScrollIndex).toBe(300);
});

it("prepares only one settled Android viewport, cancelling a page scrolled past", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  mockFont = "v4-tajweed";
  const reader = setup({ currentPage: 300 });
  await flush();
  const alternate = () =>
    mockLoadFont.mock.calls.filter(([style]) => style === "v4-tajweed-dark").map(([, page]) => page);
  await flush(600);
  reader.scrolled(reader.pageStart(303));
  await flush(600);
  expect(alternate()).toEqual([]);
  await flush(500);
  expect(alternate()).toEqual([303, 304, 302]);
  reader.scrolled(reader.pageStart(305));
  await flush(1500);
  expect(alternate()).toHaveLength(3);
});
