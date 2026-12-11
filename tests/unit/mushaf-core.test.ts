import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as fc from "fast-check";
import { prepareMushafPageData } from "@/components/mushaf/MushafPage";
import { pageLayoutMenuItems } from "@/components/mushaf/PageViewNavigationSheet";
import { loadPageMap, loadSurahNames, loadSurahs } from "@/lib/database/quran-metadata";
import type { DatabaseExecutor } from "@/lib/database/types";
import {
  consumePendingDeepLink,
  peekPendingDeepLink,
  setPendingDeepLink,
  subscribePendingDeepLink,
} from "@/lib/deep-link";
import { strings } from "@/lib/i18n/strings";
import {
  ayahGlyphs,
  glyphsBeforeWord,
  glyphsFromWord,
  glyphsOfMushafWord,
  mushafWordOfGlyph,
  type AyahGlyphs,
} from "@/lib/mushaf/glyph-words";
import {
  buildLayoutOffsets,
  clampPage,
  computeLineWidth,
  computeVerticalLineMaxWidth,
  fitTypographyToPageWidth,
  getRenderedLineCount,
  shouldJustifyMushafLine,
} from "@/lib/mushaf/page-layout";
import {
  estimateAyahLineFraction,
  findJuzForAyah,
  findJuzRangeForAyah,
  juzStartPages,
  positionForMode,
  type MushafIndex,
} from "@/lib/mushaf/position";
import {
  INITIAL_POSITION_SESSION,
  captureReturnToken,
  expireReturnToken,
  mayApplySavedPosition,
  mayPersistPosition,
  parseSavedPosition,
  reducePositionSession,
  serializePosition,
  takeReturnToken,
  type ReaderPositionEvent,
} from "@/lib/navigation/reader-session";

type Geometry = Parameters<typeof buildLayoutOffsets>[0][number];
const layout = (...types: string[]): Geometry => ({ lineLayout: types.map((line_type) => ({ line_type })) });
const fcOpts = (seed: number) => ({ numRuns: 500, seed });

describe("Mushaf geometry and line spacing contracts", () => {
  it("clamps pages, fits typography, bounds horizontal/vertical line widths, counts lines, and justifies lines", () => {
    for (const [value, expected] of [
      [undefined, 1], [NaN, 1], [Infinity, 1], [-Infinity, 1], [-4, 1], [0, 1], [1.49, 1], [1.5, 2], [603.6, 604], [999, 604],
    ] as const) {
      expect(clampPage(value)).toBe(expected);
    }
    expect(clampPage(8, 4)).toBe(4);
    expect(clampPage(1, 0)).toBe(1);

    for (const [font, line, width, scale, expected] of [
      [30, 40, 0, 10, { fontSize: 30, lineHeight: 40 }],
      [0, 40, 100, 10, { fontSize: 0, lineHeight: 40 }],
      [30, 50, 400, 10, { fontSize: 30, lineHeight: 50 }],
      [40, 60, 400, 10, { fontSize: 40, lineHeight: 60 }],
      [80, 120, 640, 10, { fontSize: 64, lineHeight: 100 }],
      [80, 180, 640, 10, { fontSize: 64, lineHeight: 144 }],
    ] as const) {
      expect(fitTypographyToPageWidth(font, line, width, scale)).toEqual(expected);
    }

    for (const [font, width, max, scale, fill, expected] of [
      [20, -1, 600, 10, true, 0],
      [20, 500, 600, 10, false, 200],
      [20, 500, 600, 10, true, 500],
      [20, 500, 300, 10, true, 300],
      [80, 500, 600, 10, false, 500],
      [-1, 500, 600, 10, false, 0],
      [20, 500, -1, 10, false, 0],
    ] as const) {
      expect(computeLineWidth(font, width, max, scale, fill)).toBe(expected);
    }

    for (const [font, width, compact, expected] of [
      [20, 390, true, 390],
      [20, -1, true, -1],
      [40, 1000, false, 680],
      [100, 1200, false, 1000],
      [40, 500, false, 436],
      [40, 50, false, 0],
    ] as const) {
      expect(computeVerticalLineMaxWidth(font, width, compact, 10)).toBe(expected);
    }

    for (const [, page, expected] of [
      ["missing lines", {}, 15],
      ["empty lines", layout(), 15],
      ["ordinary lines", layout("surah_name", "basmallah", "ayah"), 3],
      ["canonical layout without word override", { ...layout("ayah"), usePageWords: false, pageWordLineNumbers: [1, 2] }, 1],
      ["word mode with no line-number list", { ...layout("ayah"), usePageWords: true }, 1],
      ["empty word list with structural lines", { ...layout("surah_name", "ayah"), usePageWords: true, pageWordLineNumbers: [] }, 1],
      ["unknown structural type is retained", { ...layout("surah_name", "basmallah", "ayah", "other"), usePageWords: true, pageWordLineNumbers: [1, 3] }, 5],
    ] as [string, Geometry, number][]) {
      expect(getRenderedLineCount(page)).toBe(expected);
    }

    for (const [, page, line, centered, words, expected] of [
      ["page 2 third ayah line compact", 2, 5, false, 8, false],
      ["ordinary multi-word ayah line", 3, 5, false, 7, true],
      ["centered line", 2, 4, true, 4, false],
      ["single-word line", 3, 10, false, 1, false],
    ] as const) {
      expect(shouldJustifyMushafLine(page, line, centered, words)).toBe(expected);
    }
  });

  it("builds layout offsets across empty, fallback, structural, word-line, zero-word and fractional cases", () => {
    expect(buildLayoutOffsets([], 20, 2, 3)).toEqual({ heights: [], offsets: [] });
    expect(buildLayoutOffsets([{}], 10, 2, 3)).toEqual({ heights: [155], offsets: [0] });
    expect(buildLayoutOffsets([{}, {}], 10, 2, 3)).toEqual({ heights: [203, 155], offsets: [0, 203] });
    expect(buildLayoutOffsets([layout("surah_name", "basmallah", "ayah"), {}], 20, 2, 3, 2)).toEqual({
      heights: [186, 605],
      offsets: [0, 186],
    });
    expect(
      buildLayoutOffsets(
        [{ ...layout("surah_name", "basmallah", "ayah", "ayah"), usePageWords: true, pageWordLineNumbers: [1, 3, 4] }],
        20,
        2,
        3,
        2,
      ),
    ).toEqual({ heights: [218], offsets: [0] });
    expect(
      buildLayoutOffsets(
        [{ ...layout("surah_name", "basmallah", "ayah"), usePageWords: true, pageWordLineNumbers: [] }],
        20,
        2,
        3,
        2,
      ),
    ).toEqual({ heights: [98], offsets: [0] });
    expect(buildLayoutOffsets([layout("basmallah", "other")], 21, 0, 0, 1.5).heights[0]).toBeCloseTo(
      21 * 0.85 + 8 + 21 * 1.5,
      12,
    );
  });

  it("enforces fast-check invariants on clamping, font fitting and appended-page offsets", () => {
    fc.assert(
      fc.property(fc.double(), fc.integer({ min: 1, max: 604 }), (value, max) => {
        const result = clampPage(value, max);
        expect(Number.isInteger(result)).toBe(true);
        expect(result).toBeGreaterThanOrEqual(1);
        expect(result).toBeLessThanOrEqual(max);
        expect(clampPage(result, max)).toBe(result);
      }),
      fcOpts(170020),
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 2000 }),
        fc.integer({ min: 1, max: 50 }),
        (font, width, scale) => {
          const result = fitTypographyToPageWidth(font, font * 2, width, scale);
          expect(result.fontSize).toBeGreaterThan(0);
          expect(result.fontSize).toBeLessThanOrEqual(font);
          expect(result.fontSize * scale).toBeLessThanOrEqual(width + 1e-8);
          if (result.fontSize < font) {
            expect(result.lineHeight).toBeGreaterThanOrEqual(Math.ceil(result.fontSize * 1.55));
          }
        },
      ),
      fcOpts(170020),
    );
    const pageArb = fc.record({
      lineLayout: fc.array(fc.record({ line_type: fc.constantFrom("ayah", "surah_name", "basmallah", "other") }), {
        maxLength: 8,
      }),
      usePageWords: fc.boolean(),
      pageWordLineNumbers: fc.array(fc.integer({ min: 1, max: 15 }), { maxLength: 8 }),
    });
    fc.assert(
      fc.property(fc.array(pageArb, { minLength: 1, maxLength: 12 }), fc.integer({ min: 1, max: 160 }), (pages, h) => {
        const old = buildLayoutOffsets(pages, h, 3, 5);
        const next = buildLayoutOffsets([...pages, {}], h, 3, 5);
        expect(next.offsets.slice(0, pages.length)).toEqual(old.offsets);
        expect(next.heights.slice(0, -2)).toEqual(old.heights.slice(0, -1));
        expect(next.heights[pages.length - 1]).toBeCloseTo(old.heights[pages.length - 1] + 48, 9);
        expect(next.offsets[pages.length]).toBeCloseTo(old.heights.reduce((sum, v) => sum + v, 0) + 48, 9);
      }),
      fcOpts(170020),
    );
  });
});

describe("Mushaf position and juz matching", () => {
  type Range = MushafIndex["juzRows"][number];
  const makeIndex = (juzRows: Range[], pageByNumber: MushafIndex["pageByNumber"] = new Map()): MushafIndex => ({
    juzRows,
    hizbRows: [],
    surahByNumber: new Map(),
    pageByNumber,
  });
  const ranges: Range[] = [
    { juz: 3, surah: 2, ayah_start: 1, ayah_end: 5 },
    { juz: 4, surah: 2, ayah_start: 6, ayah_end: 10 },
    { juz: 5, surah: 3, ayah_start: 1, ayah_end: 3 },
  ];

  it("keeps exact and fallback juz policies across boundaries and non-finite inputs", () => {
    const idx = makeIndex(ranges);
    for (const [surah, ayah, match, reader] of [
      [1, 1, undefined, 1],
      [2, 0, undefined, 1],
      [2, 1, 3, 3],
      [2, 5, 3, 3],
      [2, 6, 4, 4],
      [2, 10, 4, 4],
      [2, 11, undefined, 4],
      [3, 0, undefined, 4],
      [3, 1, 5, 5],
      [3, 3, 5, 5],
      [3, 4, undefined, 5],
      [4, 1, undefined, 5],
      [NaN, 1, undefined, 1],
      [2, NaN, undefined, 1],
      [2, Infinity, undefined, 4],
    ] as const) {
      expect(findJuzRangeForAyah(ranges, surah, ayah)?.juz).toBe(match);
      expect(findJuzForAyah(idx, surah, ayah)).toBe(reader);
    }
  });

  it("handles empty, overlapping, unsorted, zero-juz, and frozen range inputs", () => {
    expect(findJuzRangeForAyah([], 1, 1)).toBeUndefined();
    expect(findJuzForAyah(makeIndex([]), 1, 1)).toBe(1);

    const first: Range = { juz: 9, surah: 2, ayah_start: 1, ayah_end: 10 };
    const second: Range = { juz: 4, surah: 2, ayah_start: 5, ayah_end: 8 };
    expect(findJuzRangeForAyah([first, second], 2, 6)).toBe(first);
    expect(findJuzRangeForAyah([second, first], 2, 6)).toBe(second);
    expect(findJuzForAyah(makeIndex([first, second]), 2, 6)).toBe(9);

    const unsorted = [27, 2, 15].map((juz) => ({ juz, surah: 1, ayah_start: 1, ayah_end: 2 }));
    expect(findJuzForAyah(makeIndex(unsorted), 2, 1)).toBe(15);
    expect(findJuzRangeForAyah(unsorted, 2, 1)).toBeUndefined();

    const zero: Range = { juz: 0, surah: 1, ayah_start: 1, ayah_end: 7 };
    expect(findJuzRangeForAyah([zero], 1, 1)).toBe(zero);
    expect(findJuzForAyah(makeIndex([zero]), 1, 1)).toBe(0);

    const frozen = Object.freeze(ranges.map((r) => Object.freeze({ ...r })));
    expect(findJuzRangeForAyah(frozen, 2, 6)).toBe(frozen[1]);
    expect(frozen).toEqual(ranges);
  });

  it("keeps a first match when later overlapping rows are appended", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 114 }),
        fc.integer({ min: 1, max: 286 }),
        fc.array(fc.integer({ min: 0, max: 30 }), { maxLength: 20 }),
        (surah, ayah, laterJuz) => {
          const first: Range = { juz: 7, surah, ayah_start: ayah, ayah_end: ayah };
          const later = laterJuz.map((juz) => ({ juz, surah, ayah_start: 1, ayah_end: 286 }));
          expect(findJuzRangeForAyah([first, ...later], surah, ayah)).toBe(first);
          expect(findJuzForAyah(makeIndex([first, ...later]), surah, ayah)).toBe(7);
        },
      ),
      fcOpts(170017),
    );
  });

  it("maps juz start pages, mode conversions, and ayah line fractions", () => {
    const full = makeIndex(
      [
        { juz: 1, surah: 1, ayah_start: 1, ayah_end: 7 },
        { juz: 1, surah: 2, ayah_start: 1, ayah_end: 141 },
        { juz: 2, surah: 2, ayah_start: 142, ayah_end: 252 },
        { juz: 3, surah: 2, ayah_start: 253, ayah_end: 286 },
      ],
      new Map([
        [1, { page: 1, surah_start: 1, ayah_start: 1, surah_end: 1, ayah_end: 7 }],
        [2, { page: 2, surah_start: 2, ayah_start: 1, surah_end: 2, ayah_end: 5 }],
        [42, { page: 42, surah_start: 2, ayah_start: 253, surah_end: 2, ayah_end: 256 }],
      ]),
    );
    expect(Array.from(juzStartPages(full)).sort((a, b) => a - b)).toEqual([1, 42]);
    expect(positionForMode(full, { mode: "page", page: 42 }, "verse")).toEqual({ mode: "verse", surah: 2, ayah: 253 });
    expect(positionForMode(full, { mode: "verse", surah: 2, ayah: 255 }, "page")).toEqual({ mode: "page", page: 42 });
    expect(positionForMode(full, { mode: "page", page: 2 }, "page")).toEqual({ mode: "page", page: 2 });
    expect(positionForMode(full, { mode: "page", page: 500 }, "verse")).toBeNull();

    const ayahs = [
      { surah: 1, ayah: 7, glyphCount: 10 },
      { surah: 2, ayah: 1, glyphCount: 2 },
      { surah: 2, ayah: 2, glyphCount: 8 },
    ];
    const lines = [
      { line_number: 1, line_type: "ayah", first_word_id: 101, last_word_id: 110, surah_number: null },
      { line_number: 2, line_type: "surah_name", first_word_id: null, last_word_id: null, surah_number: 2 },
      { line_number: 3, line_type: "basmallah", first_word_id: null, last_word_id: null, surah_number: 2 },
      { line_number: 4, line_type: "ayah", first_word_id: 111, last_word_id: 115, surah_number: null },
      { line_number: 5, line_type: "ayah", first_word_id: 116, last_word_id: 120, surah_number: null },
    ];
    expect(estimateAyahLineFraction(ayahs, { surah: 2, ayah: 1 }, lines, 100)).toBeCloseTo(1 / 5);
    expect(estimateAyahLineFraction(ayahs, { surah: 2, ayah: 2 }, lines, 100)).toBeCloseTo(3 / 5);
    expect(estimateAyahLineFraction(ayahs, { surah: 2, ayah: 2 })).toBeCloseTo(12 / 20);
    expect(estimateAyahLineFraction(ayahs, { surah: 9, ayah: 1 }, lines, 100)).toBeNull();
  });
});

describe("Reader targets, saved position session, and return token", () => {
  const run = (...events: ReaderPositionEvent[]) => events.reduce(reducePositionSession, INITIAL_POSITION_SESSION);
  afterEach(() => {
    consumePendingDeepLink();
  });

  it("consumes pending deep links once, notifies subscribers on updates, and copies targets defensively", () => {
    setPendingDeepLink({ surah: 2, ayah: 255 });
    expect(peekPendingDeepLink()).toEqual({ surah: 2, ayah: 255 });
    expect(consumePendingDeepLink()).toEqual({ surah: 2, ayah: 255 });
    for (let i = 0; i < 5; i += 1) expect(consumePendingDeepLink()).toBeNull();

    const listener = jest.fn();
    const unsubscribe = subscribePendingDeepLink(listener);
    setPendingDeepLink({ surah: 1, ayah: 1 });
    setPendingDeepLink({ surah: 36, ayah: 1 });
    unsubscribe();
    setPendingDeepLink({ surah: 18, ayah: 10 });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(consumePendingDeepLink()).toEqual({ surah: 18, ayah: 10 });

    const target = { surah: 2, ayah: 255 };
    setPendingDeepLink(target);
    target.ayah = 1;
    expect(consumePendingDeepLink()).toEqual({ surah: 2, ayah: 255 });
  });

  it("guards saved reading position around jumps and validates serialized positions", () => {
    const jumped = run("explicit-jump");
    expect(mayApplySavedPosition(jumped)).toBe(false);
    const settled = reducePositionSession(jumped, "restore-settled");
    expect(mayPersistPosition(settled)).toBe(false);
    expect(mayPersistPosition(reducePositionSession(settled, "deliberate-move"))).toBe(true);

    expect(mayApplySavedPosition(INITIAL_POSITION_SESSION)).toBe(true);
    expect(mayPersistPosition(INITIAL_POSITION_SESSION)).toBe(false);
    expect(mayPersistPosition(run("restore-settled"))).toBe(true);

    const afterLaterJump = run("restore-settled", "deliberate-move", "explicit-jump");
    expect(mayPersistPosition(afterLaterJump)).toBe(false);
    expect(mayApplySavedPosition(afterLaterJump)).toBe(false);

    expect(serializePosition({ mode: "verse", surah: 2, ayah: 255 })).toBe('{"mode":"verse","surah":2,"ayah":255}');
    expect(serializePosition({ mode: "page", page: 42 })).toBe('{"mode":"page","page":42}');
    expect(parseSavedPosition('{"mode":"verse","surah":2,"ayah":255}')).toEqual({ mode: "verse", surah: 2, ayah: 255 });
    expect(parseSavedPosition('{"mode":"verse","surah":2,"ayah":999}')).toBeNull();
    expect(parseSavedPosition('{"mode":"page","page":605}')).toBeNull();
    expect(parseSavedPosition("not json")).toBeNull();
    expect(parseSavedPosition(null)).toBeNull();
  });

  it("restores, replaces, expires, and isolates Back-to-where-I-was tokens", () => {
    const before = { mode: "page" as const, page: 300 };
    const token = captureReturnToken(before, "user-1", 1);
    const first = takeReturnToken(token, 1, "user-1");
    expect(first.position).toEqual(before);
    expect(first.next).toBeNull();
    expect(takeReturnToken(first.next, 1, "user-1").position).toBeNull();

    const t1 = captureReturnToken(before, null, 1);
    const t2 = captureReturnToken({ mode: "verse", surah: 2, ayah: 255 }, null, 2);
    expect(takeReturnToken(t2, 1, null).position).toBeNull();
    expect(takeReturnToken(t2, 2, null).position).toEqual({ mode: "verse", surah: 2, ayah: 255 });
    expect(t1).not.toBe(t2);

    const newer = captureReturnToken(before, null, 2);
    expect(expireReturnToken(newer, 1)).toBe(newer);
    expect(expireReturnToken(newer, 2)).toBeNull();

    expect(captureReturnToken(null, "user-1", 1)).toBeNull();
    expect(takeReturnToken(captureReturnToken(before, "user-1", 1), 1, "user-2")).toEqual({
      position: null,
      next: null,
    });
  });
});

describe("Page layout menu choices", () => {
  it.each(["en", "ar"] as const)("offers Scroll and Swipe radio items with shared handler (%s)", (locale) => {
    const s = strings[locale];
    const vertical = pageLayoutMenuItems(s, "vertical", jest.fn());
    expect(vertical.map((item) => item.label)).toEqual([s.pageScrollVertical, s.pageScrollHorizontal]);
    expect(vertical.map((item) => item.checked)).toEqual([true, false]);
    expect(new Set(vertical.map((item) => item.group))).toEqual(new Set([s.pageLayoutGroup]));

    const setPageScroll = jest.fn();
    const [scroll, swipe] = pageLayoutMenuItems(s, "horizontal", setPageScroll);
    swipe.onPress();
    scroll.onPress();
    expect(setPageScroll.mock.calls).toEqual([["horizontal"], ["vertical"]]);
    expect(swipe.checked).toBe(true);
  });

  it("names the Arabic and English layouts distinctly", () => {
    expect(strings.ar.pageScrollVertical).toBe("تمرير عمودي");
    expect(strings.ar.pageScrollHorizontal).toBe("تقليب الصفحات");
    expect(strings.en.pageScrollVertical).toBe("Scroll");
    expect(strings.en.pageScrollHorizontal).toBe("Swipe");
  });
});

describe("Mushaf page-token and glyph-word datasets", () => {
  const DATA_DIR = path.resolve(__dirname, "../../assets/data");
  const readJson = <T,>(relPath: string): T => JSON.parse(fs.readFileSync(path.join(DATA_DIR, relPath), "utf8")) as T;
  const qcf2 = readJson<Array<{ code_v2: string }>>("quran-qcf2.json");
  const quranData = readJson<{ tables: { quran_text: Array<{ surah: number; ayah: number; text_uthmani: string }> } }>(
    "quran-data.json",
  );
  const wbw = readJson<Array<{ surah_number: number; ayah_number: number; word_number: number }>>("wbw/wbw.json");
  const unicodeWords = (text: string) => text.replace(/[۞۩﴿﴾0-9٠-٩]/g, " ").split(/\s+/).filter(Boolean);
  const ayat = quranData.tables.quran_text.map((row, index) => ({
    surah: row.surah,
    ayah: row.ayah,
    words: unicodeWords(row.text_uthmani),
    textQcf2: qcf2[index].code_v2,
  }));
  const layoutOf = (surah: number, ayah: number): { layout: AyahGlyphs; words: string[] } => {
    const row = ayat.find((entry) => entry.surah === surah && entry.ayah === ayah)!;
    return { layout: ayahGlyphs(surah, ayah, row.textQcf2, row.words.length)!, words: row.words };
  };

  it("keeps page-word rendering tokens aligned with canonical QCF2 page data", () => {
    const result = spawnSync(process.execPath, ["scripts/verify-mushaf-page-tokens.js"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Verified 604 pages");
  });

  it("validates glyph layouts, wbw counts, and full coverage across all 6,236 ayat", () => {
    const wordsPerAyah = new Map<string, number>();
    for (const row of wbw) {
      const key = `${row.surah_number}:${row.ayah_number}`;
      wordsPerAyah.set(key, Math.max(wordsPerAyah.get(key) ?? 0, row.word_number));
    }
    const shapes = { aligned: 0, markFirst: 0, markInside: 0, merged: 0 };
    const failures: string[] = [];
    for (const row of ayat) {
      const key = `${row.surah}:${row.ayah}`;
      const g = ayahGlyphs(row.surah, row.ayah, row.textQcf2, row.words.length);
      if (g === null) {
        failures.push(`${key}: null layout`);
        continue;
      }
      const extra = g.glyphs.length - row.words.length;
      if (extra === 0) shapes.aligned += 1;
      else if (extra === -1) shapes.merged += 1;
      else if (g.unicodeWords[0].to === 1) shapes.markFirst += 1;
      else shapes.markInside += 1;

      const expectedWbw = wordsPerAyah.get(key);
      if (g.mushafWords.length !== expectedWbw) {
        failures.push(`${key}: mushafWords=${g.mushafWords.length} != wbw=${expectedWbw}`);
      }
      const n = g.glyphs.length;
      for (const ranges of [g.unicodeWords, g.mushafWords]) {
        const covered = new Set<number>();
        for (let idx = 0; idx < ranges.length; idx += 1) {
          const r = ranges[idx];
          for (let i = r.from; i <= r.to; i += 1) covered.add(i);
        }
        if (covered.size !== n || ranges[0].from !== 0 || ranges[ranges.length - 1].to !== n - 1) {
          failures.push(`${key}: bad range coverage`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(shapes).toEqual({ aligned: 6038, markFirst: 195, markInside: 1, merged: 2 });
  });

  it("slices ayahs around hizb marks, pause marks, merged glyphs, prefixes, and unknown layouts", () => {
    const q = layoutOf(2, 26);
    const [mark, first, second] = q.layout.glyphs;
    expect(glyphsBeforeWord(q.layout, 1)).toBe(`${mark} ${first}`);
    expect(glyphsBeforeWord(q.layout, 2)).toBe(`${mark} ${first} ${second}`);
    expect(glyphsFromWord(q.layout, 1)).toBe([...q.layout.glyphs.slice(2), q.layout.marker].join(" "));
    expect(glyphsBeforeWord(q.layout, q.words.length)).toBe(q.layout.glyphs.join(" "));
    expect(glyphsBeforeWord(q.layout, 0)).toBeNull();
    expect(glyphsFromWord(q.layout, 0)).toBeNull();

    const pause = layoutOf(36, 52);
    expect(pause.words).toHaveLength(12);
    expect(pause.layout.glyphs).toHaveLength(13);
    expect(glyphsBeforeWord(pause.layout, 6)).toBe(pause.layout.glyphs.slice(0, 7).join(" "));
    expect(glyphsFromWord(pause.layout, 6)).toBe([...pause.layout.glyphs.slice(7), pause.layout.marker].join(" "));

    const merged = layoutOf(2, 181);
    expect(merged.words.slice(2, 4)).toEqual(["بَعْدَ", "مَا"]);
    expect(glyphsBeforeWord(merged.layout, 3)).toBeNull();
    expect(glyphsFromWord(merged.layout, 3)).toBeNull();
    expect(glyphsBeforeWord(merged.layout, 4)).toBe(merged.layout.glyphs.slice(0, 3).join(" "));
    expect(glyphsFromWord(merged.layout, 4)).toBe([...merged.layout.glyphs.slice(3), merged.layout.marker].join(" "));

    expect(ayahGlyphs(1, 1, "a b c", 5)).toBeNull();
    expect(ayahGlyphs(1, 1, "a b c d e", 2)).toBeNull();
    expect(ayahGlyphs(1, 1, "a b c", 3)).toBeNull();
    expect(ayahGlyphs(1, 1, "", 0)).toBeNull();
  });

  it("maps word table positions past hizb marks, merges, and past the last word", () => {
    const q = layoutOf(2, 26).layout;
    expect(glyphsOfMushafWord(q, 1)).toEqual({ from: 0, to: 1 });
    expect(glyphsOfMushafWord(q, 2)).toEqual({ from: 2, to: 2 });
    expect(mushafWordOfGlyph(q, 0)).toBe(1);
    expect(mushafWordOfGlyph(q, 1)).toBe(1);
    expect(mushafWordOfGlyph(q, 2)).toBe(2);

    const sixth = layoutOf(8, 6).layout;
    expect(sixth.mushafWords).toHaveLength(11);
    expect(glyphsOfMushafWord(sixth, 4)).toEqual({ from: 3, to: 4 });
    expect(mushafWordOfGlyph(sixth, 4)).toBe(4);
    expect(mushafWordOfGlyph(sixth, 5)).toBe(5);
    expect(glyphsOfMushafWord(layoutOf(37, 130).layout, 3)).toEqual({ from: 2, to: 3 });

    const f = layoutOf(1, 1).layout;
    expect(glyphsOfMushafWord(f, f.mushafWords.length + 1)).toBeNull();
    expect(mushafWordOfGlyph(f, f.glyphs.length)).toBeNull();
  });
});

describe("Immutable Quran metadata WeakMap cache & MushafPage layout LRU", () => {
  it("caches complete 114-surah / 604-page DBs per handle while never caching partial test DBs", async () => {
    const fullSurahs = Array.from({ length: 114 }, (_, i) => ({
      number: i + 1,
      name_arabic: `سورة ${i + 1}`,
      name_english: `Surah ${i + 1}`,
      ayah_count: 7,
      revelation_type: "Meccan",
    }));
    const fullPages = Array.from({ length: 604 }, (_, i) => ({
      page: i + 1,
      surah_start: 1,
      ayah_start: 1,
      surah_end: 1,
      ayah_end: 7,
    }));

    const fullCalls = { surahs: 0, pages: 0 };
    const fullDb = {
      getAllAsync: jest.fn(async (sql: string) => {
        if (sql.includes("FROM surahs")) {
          fullCalls.surahs += 1;
          return fullSurahs;
        }
        if (sql.includes("FROM page_map")) {
          fullCalls.pages += 1;
          return fullPages;
        }
        return [];
      }),
    } as unknown as DatabaseExecutor;

    expect(await loadSurahs(fullDb)).toHaveLength(114);
    expect(await loadSurahNames(fullDb)).toHaveLength(114);
    expect(await loadSurahs(fullDb)).toHaveLength(114);
    expect(fullCalls.surahs).toBe(1);

    expect(await loadPageMap(fullDb)).toHaveLength(604);
    expect(await loadPageMap(fullDb)).toHaveLength(604);
    expect(fullCalls.pages).toBe(1);

    // Partial synthetic DBs must NEVER be cached so test fixtures stay isolated.
    let partialCount = 0;
    const partialDb = {
      getAllAsync: jest.fn(async () => {
        partialCount += 1;
        return [{ number: 1, name_arabic: "الفاتحة", name_english: "Al-Fatiha", ayah_count: 7, revelation_type: "Meccan" }];
      }),
    } as unknown as DatabaseExecutor;

    await loadSurahs(partialDb);
    await loadSurahs(partialDb);
    expect(partialCount).toBe(2);
  });

  it("reuses prepared MushafPage data on reference match and invalidates when any input changes", () => {
    const ayahs = [{ surah: 1, ayah: 1, textQcf2: "g1 g2 g3", textUthmani: "بِسْمِ اللَّهِ" }];
    const lineLayout = [{ line_number: 1, line_type: "ayah", is_centered: 0, first_word_id: 1, last_word_id: 3, surah_number: null }];
    const lineWords = { "1": "g1 g2 g3" };

    const first = prepareMushafPageData(1, ayahs, lineLayout, lineWords, undefined, undefined);
    const second = prepareMushafPageData(1, ayahs, lineLayout, lineWords, undefined, undefined);
    expect(second).toBe(first);

    const updatedAyahs = [{ surah: 1, ayah: 1, textQcf2: "g1 g2 g3 g4", textUthmani: "بِسْمِ اللَّهِ" }];
    const third = prepareMushafPageData(1, updatedAyahs, lineLayout, lineWords, undefined, undefined);
    expect(third).not.toBe(first);
    expect(third.pageGlyphs).toHaveLength(4);
  });
});
