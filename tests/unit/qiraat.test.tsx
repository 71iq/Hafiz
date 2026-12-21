import fs from "node:fs";
import path from "node:path";
import React from "react";
import { Dimensions, I18nManager } from "react-native";
import * as fc from "fast-check";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react-native";
import { QiraatBlocks } from "@/components/mushaf/QiraatBlocks";
import { QiraatTab, formatQiraatCovers } from "@/components/mushaf/word-tabs/QiraatTab";
import type { DatabaseExecutor } from "@/lib/database/types";
import { strings } from "@/lib/i18n/strings";
import { useHasQiraat } from "@/lib/qiraat/availability";
import { parseQiraatText, type QiraatBlock } from "@/lib/qiraat/parse";
import { fetchQiraat } from "@/lib/word/queries";
import { deferred } from "@/tests/jest/async";
import { makeSettings, type MockSettings } from "@/tests/jest/settings";
import { flattenStyle } from "../rtl/rtl-test-utils";

type Language = "ar" | "en";
type QiraatResult = Awaited<ReturnType<typeof fetchQiraat>>;
const mockDatabase = { fixture: "no SQL or remote calls" };
let mockSettings: MockSettings = makeSettings({ uiLanguage: "en" });
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");

jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/word/queries", () => ({ fetchQiraat: jest.fn() }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => mockSettings };
});

describe("Qira'at parser", () => {
  it.each([
    { name: "blank input", raw: " \n\t", expected: [] },
    { name: "unmarked literal text", raw: "  Plain\nمتن  ", expected: [{ heading: null, body: "Plain\nمتن" }] },
    { name: "one headed reading", raw: "Heading...: قرئ: body", expected: [{ heading: "Heading", body: "body" }] },
    { name: "one unheaded reading", raw: "قرئ: body", expected: [{ heading: null, body: "body" }] },
    {
      name: "two readings keep the final body",
      raw: "Heading قرئ: first وقرئ: second",
      expected: [
        { heading: "Heading", body: "first" },
        { heading: null, body: "second" },
      ],
    },
    {
      name: "all marker spellings retain order",
      raw: "عنوان قرئ: one وقرئ شاذا: two قرئ  شاذا : three وقرئ: four",
      expected: [
        { heading: "عنوان", body: "one" },
        { heading: null, body: "وقرئ شاذا: two" },
        { heading: null, body: "قرئ  شاذا : three" },
        { heading: null, body: "four" },
      ],
    },
    {
      name: "identical bodies remain separate readings",
      raw: "قرئ: repeat وقرئ: repeat",
      expected: [
        { heading: null, body: "repeat" },
        { heading: null, body: "repeat" },
      ],
    },
    {
      name: "empty intervening readings are omitted",
      raw: "عنوان قرئ: first وقرئ: قرئ: last",
      expected: [
        { heading: "عنوان", body: "first" },
        { heading: null, body: "last" },
      ],
    },
    {
      name: "initial heading belongs to first retained body",
      raw: "Heading قرئ: وقرئ: retained",
      expected: [{ heading: "Heading", body: "retained" }],
    },
    { name: "all empty bodies remain empty", raw: "Heading قرئ: وقرئ: ", expected: [] },
    {
      name: "unrecognized diacritized marker remains literal",
      raw: "قُرِئ: untouched",
      expected: [{ heading: null, body: "قُرِئ: untouched" }],
    },
    {
      name: "existing numbered-line formatting stays exact",
      raw: "Head قرئ: note.1 - first.٢ - second",
      expected: [{ heading: "Head", body: "note.\n1 - first.\n٢ - second" }],
    },
    { name: "punctuation-only heading stays absent", raw: "...: قرئ: body", expected: [{ heading: null, body: "body" }] },
  ] satisfies { name: string; raw: string; expected: QiraatBlock[] }[])("$name", ({ raw, expected }) => {
    expect(parseQiraatText(raw)).toEqual(expected);
  });

  it("keeps a reading qualified even when other readings share its heading", () => {
    const blocks = parseQiraatText("عنوان قرئ: أول وقرئ شاذا: ثان");
    expect(blocks[0].body).toBe("أول");
    expect(blocks[1].body).toBe("وقرئ شاذا: ثان");
  });

  it("roundtrips every generated body once and in order", () => {
    const body = fc
      .array(fc.constantFrom("a", "ن", "ص", "١", "2", "\n", " ", ".", "-", "🧪", "\t"), { maxLength: 40 })
      .map((parts) => `x${parts.join("")}y`);
    const marker = fc.constantFrom("قرئ:", "وقرئ:", "قرئ شاذا:", "وقرئ  شاذا :");
    const input = fc.record({
      heading: fc.constantFrom("", "Synthetic heading", "عنوان تجريبي"),
      readings: fc.array(fc.tuple(marker, body), { minLength: 1, maxLength: 12 }),
    });
    fc.assert(
      fc.property(input, ({ heading, readings }) => {
        const raw = `${heading} ${readings.map(([token, text]) => `${token} ${text}`).join(" ")}`;
        const parsed = parseQiraatText(raw);
        const norm = (v: string) => v.replace(/\s+/g, "");
        expect(parsed.map((b) => norm(b.body))).toEqual(
          readings.map(([token, text]) => norm((token.includes("شاذا") ? token : "") + text)),
        );
        expect(parsed.map((b) => b.heading)).toEqual(readings.map((_, i) => (i === 0 ? heading || null : null)));
      }),
      { seed: 506096, numRuns: 500 },
    );
  });

  it("preserves normalized source content without exposing corpus text", () => {
    const dataset: unknown = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "../../assets/data/al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json"), "utf8"),
    );
    if (typeof dataset !== "object" || dataset === null || Array.isArray(dataset)) {
      throw new Error("Expected Qiraat source object");
    }
    const norm = (v: string) => v.replace(/\s+/g, "");
    let checked = 0;
    let bodyMismatches = 0;
    let contentMismatches = 0;
    for (const entry of Object.values(dataset)) {
      if (typeof entry !== "object" || entry === null || !("text" in entry) || typeof entry.text !== "string") continue;
      checked += 1;
      const text = entry.text.replace(/<[^>]*>/g, "").trim();
      const parts = text.split(/((?:و?قرئ)(?:\s*شاذا)?\s*:)/);
      const parsed = parseQiraatText(text);
      let expectedContent = norm(text);
      if (parts.length > 1) {
        const bodies = parts
          .filter((_: string, i: number) => i > 0 && i % 2 === 0)
          .map(
            (b: string, i: number) =>
              b.trim() && (parts[2 * i + 1].includes("شاذا") ? parts[2 * i + 1] : "") + b.trim(),
          )
          .filter(Boolean);
        if (JSON.stringify(parsed.map((b) => norm(b.body))) !== JSON.stringify(bodies.map(norm))) bodyMismatches += 1;
        expectedContent = bodies.length ? norm(parts[0].replace(/[:.\s]+$/, "").trim() + bodies.join("")) : "";
      }
      const rendered = norm(parsed.map((b) => (b.heading || "") + b.body).join(""));
      if (rendered !== expectedContent) contentMismatches += 1;
    }
    expect({ checked, bodyMismatches, contentMismatches }).toEqual({
      checked: 3706,
      bodyMismatches: 0,
      contentMismatches: 0,
    });
  });
});

describe("Qira'at availability and block presentation", () => {
  const makeDb = (rows: { surah: number; ayah: number }[] | Error) =>
    ({
      getAllAsync: jest.fn(async () => {
        if (rows instanceof Error) throw rows;
        return rows;
      }),
    }) as unknown as DatabaseExecutor & { getAllAsync: jest.Mock };

  it("knows which ayahs have data, reads the table once per connection, and treats errors as unknown", async () => {
    const conn = makeDb([{ surah: 2, ayah: 255 }]);
    const first = renderHook(() => useHasQiraat(conn, 2, 255));
    await waitFor(() => expect(first.result.current).toBe(true));
    const second = renderHook(() => useHasQiraat(conn, 1, 1));
    await waitFor(() => expect(second.result.current).toBe(false));
    expect(conn.getAllAsync).toHaveBeenCalledTimes(1);

    const failing = makeDb(new Error("no such table"));
    const third = renderHook(() => useHasQiraat(failing, 2, 255));
    await waitFor(() => expect(failing.getAllAsync).toHaveBeenCalled());
    expect(third.result.current).toBeNull();
  });

  it("renders every supplied block literally in order without reparsing or adding a wrapper", () => {
    const blocks: readonly QiraatBlock[] = Object.freeze([
      Object.freeze({ heading: "عنوان تجريبي", body: "سطر أول\n ٢ - قرئ: نص حرفي" }),
      Object.freeze({ heading: null, body: "متن بلا عنوان" }),
      Object.freeze({ heading: "", body: "" }),
    ]);
    const before = JSON.stringify(blocks);
    const view = render(<QiraatBlocks blocks={blocks} />);
    const tree = view.toJSON();
    if (!Array.isArray(tree)) throw new Error("Expected sibling rows without a native wrapper");
    expect(tree.map((row) => row.type)).toEqual(["View", "View", "View"]);
    const separated = "mb-3 pb-3 border-b border-warm-200 dark:border-neutral-800";
    expect(tree.map((row) => row.props.className)).toEqual([separated, separated, "mb-1"]);
    expect(tree.map((row) => row.children?.length)).toEqual([2, 1, 1]);
    expect(flattenStyle(view.getByText("عنوان تجريبي").props.style)).toEqual({
      writingDirection: "rtl",
      textAlign: "right",
      fontWeight: "700",
    });
    const body = view.getByText(blocks[0].body, { normalizer: (v) => v });
    expect(body.props.children).toBe(blocks[0].body);
    expect(flattenStyle(body.props.style)).toEqual({ writingDirection: "rtl", textAlign: "right" });
    expect(view.getByText("متن بلا عنوان").props.children).toBe(blocks[1].body);
    expect(JSON.stringify(blocks)).toBe(before);
  });

  it("returns no native content for no supplied blocks", () => {
    expect(render(<QiraatBlocks blocks={[]} />).toJSON()).toBeNull();
  });
});

describe("QiraatTab behavior, failure, and covered ayahs", () => {
  const heading = "عنوان تجريبي";
  const firstBody = "سطر أول\nسطر ثانٍ";
  const row = { text: `${heading} قرئ: ${firstBody}`, ayah_group: '["2:3","2:4"]' };
  const isBlockRow = (className: unknown) => typeof className === "string" && /^(mb-1$|mb-3 pb-3 border-b)/.test(className);
  const coversRange = (language: Language) => (language === "ar" ? "يشمل الآيات ٢:٣-٢:٤" : "Covers ayahs 2:3-2:4");

  describe.each([
    { language: "ar", width: 390 },
    { language: "en", width: 1280 },
  ] satisfies { language: Language; width: number }[])("in $language at $width", ({ language, width }) => {
    beforeEach(() => {
      jest.mocked(fetchQiraat).mockReset();
      mockSettings = makeSettings({ uiLanguage: language });
      jest.replaceProperty(I18nManager, "isRTL", language === "ar");
      const dim = { width, height: 844, scale: 1, fontScale: 1 };
      act(() => {
        Dimensions.set({ window: dim, screen: dim });
      });
    });
    afterEach(() => {
      act(() => {
        Dimensions.set({ window: originalWindow, screen: originalScreen });
      });
      jest.restoreAllMocks();
    });

    it.each([true, false])("preserves literal block rows with showHeader=%s", async (showHeader) => {
      jest.mocked(fetchQiraat).mockResolvedValue({ ...row, text: showHeader ? row.text : `قرئ: ${firstBody}` });
      const view = render(<QiraatTab surah={2} ayah={3} showHeader={showHeader} />);
      expect(view.queryByText(strings[language].loading)).toBeNull();
      const first = await view.findByText(firstBody, { normalizer: (v) => v });
      const title = view.queryByText(heading);
      expect(Boolean(title)).toBe(showHeader);
      if (title) {
        expect(title.props.children).toBe(heading);
        expect(flattenStyle(title.props.style)).toEqual({ writingDirection: "rtl", textAlign: "right", fontWeight: "700" });
        expect(title.props.className).toBe("text-lg text-primary-accent dark:text-primary-bright mb-1.5");
      }
      expect(first.props.children).toBe(firstBody);
      expect(first.props.className).toBe("text-base text-charcoal dark:text-neutral-200 leading-8");
      expect(flattenStyle(first.props.style)).toEqual({ writingDirection: "rtl", textAlign: "right" });
      expect(view.getByText(strings[language].qiraatHeader)).toBeTruthy();
      expect(view.getByText(coversRange(language))).toBeTruthy();
      const tree = view.toJSON();
      if (!tree || Array.isArray(tree)) throw new Error("Expected original single Qiraat root");
      expect(tree.type).toBe("View");
      expect(tree.props.className).toBe("py-4 px-1");
      const rows = tree.children?.filter((c) => typeof c !== "string" && isBlockRow(c.props.className));
      expect(rows).toHaveLength(1);
      expect(rows?.map((c) => (typeof c === "string" ? null : c.children?.length))).toEqual([showHeader ? 2 : 1]);
      expect(tree.children).toHaveLength(3);
      expect(fetchQiraat).toHaveBeenCalledTimes(1);
      expect(fetchQiraat).toHaveBeenCalledWith(mockDatabase, 2, 3);
    });

    it.each([null, { text: " \n ", ayah_group: null }])("keeps the no-data state for %j", async (result) => {
      jest.mocked(fetchQiraat).mockResolvedValue(result);
      const view = render(<QiraatTab surah={2} ayah={3} />);
      const empty = await view.findByText(strings[language].noQiraatData);
      expect(flattenStyle(empty.props.style)).toEqual({ writingDirection: language === "ar" ? "rtl" : "ltr" });
      expect(view.queryByText(strings[language].qiraatHeader)).toBeNull();
      expect(view.queryByText(heading)).toBeNull();
    });

    it("renders every reading after consecutive markers", async () => {
      const secondBody = "متن تجريبي ثان";
      jest
        .mocked(fetchQiraat)
        .mockResolvedValue({ text: `${heading} قرئ: ${firstBody} وقرئ: ${secondBody}`, ayah_group: row.ayah_group });
      const view = render(<QiraatTab surah={2} ayah={3} />);
      expect(await view.findByText(heading)).toBeTruthy();
      expect(view.getByText(firstBody, { normalizer: (v) => v }).props.children).toBe(firstBody);
      expect(view.getByText(secondBody).props.children).toBe(secondBody);
      expect(view.getAllByText(heading)).toHaveLength(1);
      const tree = view.toJSON();
      if (!tree || Array.isArray(tree)) throw new Error("Expected original Qiraat root");
      const rows = tree.children?.filter((c) => typeof c !== "string" && isBlockRow(c.props.className));
      expect(rows).toHaveLength(2);
      expect(rows?.map((c) => (typeof c === "string" ? null : c.children?.length))).toEqual([2, 1]);
      expect(view.getByText(coversRange(language))).toBeTruthy();
    });

    it("ignores an old result after changing the selected ayah", async () => {
      const old = deferred<QiraatResult>();
      jest
        .mocked(fetchQiraat)
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce({ text: "قرئ: محتوى جديد", ayah_group: null });
      const view = render(<QiraatTab surah={2} ayah={3} />);
      view.rerender(<QiraatTab surah={2} ayah={4} />);
      expect(await view.findByText("محتوى جديد")).toBeTruthy();
      await act(async () => {
        old.resolve({ text: "قرئ: محتوى قديم", ayah_group: null });
      });
      expect(view.queryByText("محتوى قديم")).toBeNull();
      expect(view.getByText("محتوى جديد")).toBeTruthy();
      expect(fetchQiraat).toHaveBeenNthCalledWith(2, mockDatabase, 2, 4);
    });
  });

  it("shows a failed read as an error with Retry and formats separated/ranged covered ayahs", async () => {
    mockSettings = makeSettings({ uiLanguage: "en" });
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest
      .mocked(fetchQiraat)
      .mockReset()
      .mockRejectedValueOnce(new Error("synthetic read failure"))
      .mockResolvedValueOnce({ text: "قرئ: محتوى بعد المحاولة", ayah_group: null });
    const view = render(<QiraatTab surah={2} ayah={3} />);
    expect(await view.findByText(strings.en.qiraatLoadFailed)).toBeTruthy();
    expect(view.queryByText(strings.en.noQiraatData)).toBeNull();
    fireEvent.press(view.getByText(strings.en.detailRetry));
    expect(await view.findByText("محتوى بعد المحاولة")).toBeTruthy();
    jest.restoreAllMocks();

    const labels = { list: "Covers ayahs", range: "Covers ayahs {{from}}-{{to}}" };
    const group = [{ surah: 2, ayah: 5 }, { surah: 2, ayah: 9 }];
    expect(formatQiraatCovers(group, false, labels)).toBe("Covers ayahs: 2:5, 2:9");
    expect(formatQiraatCovers(group, true, { list: "يشمل الآيات", range: "" })).toBe("يشمل الآيات: ٢:٥، ٢:٩");
    expect(formatQiraatCovers([{ surah: 2, ayah: 5 }, { surah: 2, ayah: 6 }, { surah: 2, ayah: 7 }], false, labels)).toBe(
      "Covers ayahs 2:5-2:7",
    );
    expect(formatQiraatCovers([{ surah: 2, ayah: 5 }], false, labels)).toBeNull();
  });
});
