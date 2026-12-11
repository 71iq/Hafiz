import * as fc from "fast-check";
import { I18nManager, Platform } from "react-native";
import { DarkTheme, DefaultTheme } from "@react-navigation/native";
import { navigationThemeFor } from "@/components/settings/NavigationTheme";
import { arrowKeysBelongToTarget, detailArrowStep } from "@/components/mushaf/use-detail-arrow-keys";
import { isAccountPromoVisible, type AccountPromoState } from "@/lib/auth/account-promo";
import { addFifo, coalesceInFlight, getLru, setFifo, setLru } from "@/lib/bounded-cache";
import { ensureTafsirSourceImported } from "@/lib/database/init";
import {
  dayIndexFromUtcDateKey,
  formatLocalDateInput,
  formatLocalDateKey,
  normalizeDateDigits,
  parseDueDateInput,
} from "@/lib/date";
import { errorMessage } from "@/lib/error-message";
import { formatOccurrences } from "@/lib/i18n/count";
import { formatRelativeTime } from "@/lib/i18n/relative-time";
import { getStartupLanguage } from "@/lib/i18n/startup-language";
import { fetchPublicAchievementUnlocks } from "@/lib/leaderboard/api";
import { createLatestValueSender } from "@/lib/reflections/latest-value";
import { MUSHAF_PAGE_COUNT, SURAH_AYAH_COUNTS, parseAyahLinkParams, parseReference } from "@/lib/search/reference";
import { matchesSurahQuery } from "@/lib/search/surah-match";
import {
  canonicalAyahLink,
  formatQuranCopy,
  formatQuranReference,
  withAyahNumber,
  type QuranCopyRange,
} from "@/lib/selection/format";
import { parseJsonRecord } from "@/lib/serialization/json-record";
import { ACCOUNT_PROMO_DISMISS_MS, THEME_COLORS, isAccountPromoDismissed } from "@/lib/settings/context";
import { resetUiBootstrapForTests } from "@/lib/settings/ui-bootstrap";
import { importTafsirSource, isTafsirSourceImporting } from "@/lib/tafsir/import";
import { deferred, flushMicrotasks, type Deferred } from "../jest/async";
import { readSource } from "../jest/source-contract";

let mockConfigured = true;
let mockData: unknown = [];
let mockError: unknown = null;
const mockFrom = jest.fn((table: string) => {
  if (table !== "achievement_unlocks") throw new Error(`Unexpected table ${table}`);
  return Object.assign(Promise.resolve({ data: mockData, error: mockError }), {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
  });
});

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => mockConfigured,
  supabase: { from: (table: string) => mockFrom(table) },
}));
jest.mock("@/lib/database/init", () => ({ ensureTafsirSourceImported: jest.fn() }));

describe("date and relative-time utilities", () => {
  it("formats local dates, normalizes Arabic/Eastern digits, rejects invalid/past dates, and indexes UTC days", () => {
    const date = new Date(2026, 5, 15);
    expect(formatLocalDateKey(date)).toBe("2026-06-15");
    expect(formatLocalDateInput(date)).toBe("2026-06-15");
    expect(normalizeDateDigits("٢٠٢٦-۰۶-۱۵")).toBe("2026-06-15");
    expect(parseDueDateInput("٢٠٢٦-۰۶-۱۵", new Date(2026, 5, 14))).toMatchObject({ ok: true, date });
    expect(parseDueDateInput("2026-02-30", new Date(2026, 0, 1))).toEqual({ ok: false, reason: "invalid" });
    expect(parseDueDateInput("2026-06-14", date)).toEqual({ ok: false, reason: "past" });
    expect(dayIndexFromUtcDateKey("1970-01-02")).toBe(1);
  });

  it("formats fresh timestamps and falls back to localized compact labels when Intl.RelativeTimeFormat fails", () => {
    expect(
      formatRelativeTime("2026-06-15T09:00:10.000Z", "Just now", "en", Date.parse("2026-06-15T09:00:30.000Z")),
    ).toBe("Just now");
    const original = Intl.RelativeTimeFormat;
    try {
      (Intl as unknown as { RelativeTimeFormat: typeof Intl.RelativeTimeFormat }).RelativeTimeFormat =
        function RelativeTimeFormat() {
          throw new Error("unavailable");
        } as unknown as typeof Intl.RelativeTimeFormat;
      expect(formatRelativeTime("2026-06-15T09:00:00.000Z", "الآن", "ar", Date.parse("2026-06-15T09:05:00.000Z"))).toBe(
        "5د",
      );
      expect(
        formatRelativeTime("2026-06-15T09:00:00.000Z", "Just now", "en", Date.parse("2026-06-15T11:00:00.000Z")),
      ).toBe("2h");
    } finally {
      (Intl as unknown as { RelativeTimeFormat: typeof Intl.RelativeTimeFormat }).RelativeTimeFormat = original;
    }
  });
});

describe("RF-194 errorMessage", () => {
  it("extracts messages from Error and message-bearing objects and returns undefined otherwise", () => {
    for (const [input, expected] of [
      [new Error("Invalid login credentials"), "Invalid login credentials"],
      [{ code: "42501", message: "permission denied", details: null }, "permission denied"],
      [{ message: "" }, ""],
      [null, undefined],
      [undefined, undefined],
      ["offline", undefined],
      [{ message: 5 }, undefined],
    ] as const) {
      expect(errorMessage(input)).toBe(expected);
    }
  });
});

describe("parseJsonRecord and achievement payload consumer", () => {
  const invalid: [string, unknown][] = [
    ["undefined", undefined],
    ["null", null],
    ["false", false],
    ["true", true],
    ["zero", 0],
    ["number", 4],
    ["NaN", NaN],
    ["infinity", Infinity],
    ["bigint", BigInt(2)],
    ["symbol", Symbol("payload")],
    ["function", () => ({ key: 1 })],
    ["array", [1, { key: 2 }]],
    ["empty array", []],
    ["empty text", ""],
    ["whitespace", "   "],
    ["malformed", "{bad}"],
    ["trailing comma", '{"key":1,}'],
    ["JSON null", "null"],
    ["JSON false", "false"],
    ["JSON number", "4"],
    ["JSON string", '"text"'],
    ["JSON array", '[{"key":2}]'],
  ];

  it("returns a fresh empty record for every invalid or non-object value", () => {
    for (const [, value] of invalid) {
      const first = parseJsonRecord(value);
      expect(first).toEqual({});
      expect(parseJsonRecord(value)).not.toBe(first);
    }
  });

  it("decodes nested JSON, preserves direct/frozen/non-plain/circular objects, and avoids prototype pollution", () => {
    expect(parseJsonRecord(' {"deckId":"x","surah":2,"extra":[null,{"arabic":"عربي"}]} ')).toEqual({
      deckId: "x",
      surah: 2,
      extra: [null, { arabic: "عربي" }],
    });

    const nested = Object.freeze([1, 2]);
    const frozen = Object.freeze({ nested, unknownField: undefined });
    expect(parseJsonRecord(frozen)).toBe(frozen);
    expect(parseJsonRecord(frozen).nested).toBe(nested);

    class Payload {
      value = 7;
    }
    for (const input of [new Payload(), new Date(0), new Map([["x", 1]]), Object.create(null)]) {
      expect(parseJsonRecord(input)).toBe(input);
    }

    const circular: { self?: unknown; toJSON: () => never } = {
      toJSON: jest.fn(() => {
        throw new Error("no serialization");
      }),
    };
    circular.self = circular;
    expect(parseJsonRecord(circular)).toBe(circular);
    expect(circular.toJSON).not.toHaveBeenCalled();

    const parsed = parseJsonRecord('{"__proto__":{"rf062":true},"constructor":"payload"}');
    expect(Object.hasOwn(parsed, "__proto__")).toBe(true);
    expect(parsed.__proto__).toEqual({ rf062: true });
    expect(parsed.constructor).toBe("payload");
    expect(Object.hasOwn(Object.prototype, "rf062")).toBe(false);
  });

  it("roundtrips generated JSON records and preserves generated direct record identity", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue()), (record) => {
        expect(parseJsonRecord(JSON.stringify(record))).toEqual(record);
      }),
      { seed: 6201, numRuns: 500 },
    );
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.anything()), (record) => {
        expect(parseJsonRecord(record)).toBe(record);
      }),
      { seed: 6202, numRuns: 500 },
    );
  });

  describe("public achievement payload consumer", () => {
    beforeEach(() => {
      mockConfigured = true;
      mockData = [];
      mockError = null;
      mockFrom.mockClear();
    });

    it("maps rows with fallback payloads, handles absent data, enforces guards, and propagates errors", async () => {
      const direct = Object.freeze({ count: 10 });
      const values = [...invalid.map(([, v]) => v), '{"surah":2}', direct];
      mockData = values.map((value, i) => ({
        achievement_id: `id${i}`,
        unlocked_at: `time${i}`,
        public_payload: value,
      }));
      const result = await fetchPublicAchievementUnlocks("synthetic-user");
      expect(result).toEqual(
        values.map((_, i) => ({
          achievementId: `id${i}`,
          unlockedAt: `time${i}`,
          seenAt: `time${i}`,
          localPayload: {},
          publicPayload: i === values.length - 2 ? { surah: 2 } : i === values.length - 1 ? direct : {},
        })),
      );
      expect(result[result.length - 1].publicPayload).toBe(direct);
      const query = mockFrom.mock.results[0].value;
      expect(query.select).toHaveBeenCalledWith("achievement_id, unlocked_at, public_payload");
      expect(query.eq).toHaveBeenCalledWith("user_id", "synthetic-user");
      expect(query.order).toHaveBeenCalledWith("unlocked_at", { ascending: false });

      for (const absent of [undefined, null]) {
        mockData = absent;
        await expect(fetchPublicAchievementUnlocks("synthetic-user")).resolves.toEqual([]);
      }

      mockFrom.mockClear();
      mockConfigured = false;
      await expect(fetchPublicAchievementUnlocks("synthetic-user")).resolves.toEqual([]);
      mockConfigured = true;
      await expect(fetchPublicAchievementUnlocks("")).resolves.toEqual([]);
      expect(mockFrom).not.toHaveBeenCalled();

      const error = new Error("unavailable");
      mockError = error;
      mockData = [null];
      await expect(fetchPublicAchievementUnlocks("synthetic-user")).rejects.toBe(error);
    });
  });
});

describe("latest-value sender", () => {
  function harness(confirmed = false) {
    const calls: (Deferred<void> & { value: boolean })[] = [];
    let current = true;
    const settled = jest.fn();
    const failed = jest.fn();
    const sender = createLatestValueSender<boolean>({
      confirmed,
      send: (value) => {
        const d = deferred<void>();
        calls.push({ value, ...d });
        return d.promise;
      },
      isCurrent: () => current,
      onSettled: settled,
      onFailed: failed,
    });
    return {
      sender,
      calls,
      settled,
      failed,
      retire: () => {
        current = false;
      },
    };
  }

  it("folds a burst into one follow-up and skips follow-up when burst ends on accepted value", async () => {
    const a = harness(false);
    for (const v of [true, false, true, false]) a.sender.want(v);
    expect(a.calls.map((c) => c.value)).toEqual([true]);
    expect(a.sender.isBusy()).toBe(true);
    a.calls[0].resolve();
    await flushMicrotasks(6);
    expect(a.calls.map((c) => c.value)).toEqual([true, false]);
    a.calls[1].resolve();
    await flushMicrotasks(6);
    expect(a.settled).toHaveBeenCalledTimes(1);
    expect(a.settled).toHaveBeenCalledWith(false);
    expect(a.sender.isBusy()).toBe(false);

    const b = harness(false);
    for (const v of [true, false, true]) b.sender.want(v);
    b.calls[0].resolve();
    await flushMicrotasks(6);
    expect(b.calls).toHaveLength(1);
    expect(b.settled).toHaveBeenCalledWith(true);
  });

  it("reports last accepted value on failure, restarts from it, and stops when retired", async () => {
    const a = harness(false);
    a.sender.want(true);
    a.sender.want(false);
    a.calls[0].resolve();
    await flushMicrotasks(6);
    a.calls[1].reject(new Error("synthetic failure"));
    await flushMicrotasks(6);
    expect(a.failed).toHaveBeenCalledWith(true, expect.any(Error));
    expect(a.settled).not.toHaveBeenCalled();
    a.sender.want(false);
    expect(a.calls.map((c) => c.value)).toEqual([true, false, false]);

    const b = harness(false);
    b.sender.want(true);
    b.sender.want(false);
    b.retire();
    b.calls[0].resolve();
    await flushMicrotasks(6);
    expect(b.calls).toHaveLength(1);
    expect(b.settled).not.toHaveBeenCalled();
    expect(b.failed).not.toHaveBeenCalled();
  });
});

describe("navigationThemeFor", () => {
  it("paints screen containers with the resolved theme surface instead of React Navigation's gray", () => {
    const dark = navigationThemeFor(true, THEME_COLORS.dark.surface);
    expect(dark.dark).toBe(true);
    expect(dark.colors.background).toBe("#0A0A0A");
    expect(dark.colors.card).toBe("#0A0A0A");
    expect(dark.colors.text).toBe(DarkTheme.colors.text);
    expect(DefaultTheme.colors.background).toBe("rgb(242, 242, 242)");

    for (const palette of ["white", "beige", "amoled"] as const) {
      expect(navigationThemeFor(palette === "amoled", THEME_COLORS[palette].surface).colors.background).toBe(
        THEME_COLORS[palette].surface,
      );
    }
  });
});

describe("account promotion visibility", () => {
  const guest: AccountPromoState = {
    syncConfigured: true,
    authInitialized: true,
    authLoading: false,
    signedIn: false,
    dismissed: false,
    completedReviews: 0,
  };

  it("gates Home/Progress visibility, respects shared dismissal, and lapses after 14 days", () => {
    expect(isAccountPromoVisible("home", guest)).toBe(true);
    expect(isAccountPromoVisible("progress", guest)).toBe(false);
    expect(isAccountPromoVisible("progress", { ...guest, completedReviews: 1 })).toBe(true);

    const dismissed = { ...guest, dismissed: true, completedReviews: 3 };
    expect(isAccountPromoVisible("home", dismissed)).toBe(false);
    expect(isAccountPromoVisible("progress", dismissed)).toBe(false);

    const now = Date.parse("2026-11-15T12:00:00.000Z");
    expect(isAccountPromoDismissed(new Date(now - 1000).toISOString(), now)).toBe(true);
    expect(isAccountPromoDismissed(new Date(now - ACCOUNT_PROMO_DISMISS_MS - 1).toISOString(), now)).toBe(false);
  });

  it("hides while unconfigured, uninitialized, loading, or signed in", () => {
    for (const change of [
      { syncConfigured: false },
      { authInitialized: false },
      { authLoading: true },
      { signedIn: true },
    ]) {
      expect(isAccountPromoVisible("home", { ...guest, ...change })).toBe(false);
    }
  });
});

describe("getStartupLanguage", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const getItem = jest.fn<string | null, [string]>();

  function mockDeviceLocale(locale: string | undefined) {
    const RealDateTimeFormat = Intl.DateTimeFormat;
    jest.spyOn(Intl, "DateTimeFormat").mockImplementation(((
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) => {
      const formatter = new RealDateTimeFormat(...args);
      const resolved = formatter.resolvedOptions();
      return {
        ...formatter,
        resolvedOptions: () => ({ ...resolved, locale: locale as string }),
      } as Intl.DateTimeFormat;
    }) as unknown as typeof Intl.DateTimeFormat);
  }

  afterEach(() => {
    jest.restoreAllMocks();
    resetUiBootstrapForTests();
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });

  describe("on web", () => {
    beforeEach(() => {
      jest.replaceProperty(Platform, "OS", "web");
      getItem.mockReset().mockReturnValue(null);
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: { localStorage: { getItem }, navigator: { language: "ar-SA" } },
      });
    });

    it("prefers valid cached language, falls back to browser language on invalid cache, and maps non-Arabic browsers to English", () => {
      for (const cached of ["en", "ar"]) {
        getItem.mockClear().mockReturnValue(cached);
        expect(getStartupLanguage()).toBe(cached);
        expect(getItem).toHaveBeenCalledWith("hafiz_ui_language");
      }
      for (const cached of [null, "", "fr", "AR", "ar-SA"]) {
        getItem.mockReturnValue(cached);
        expect(getStartupLanguage()).toBe("ar");
      }
      getItem.mockReturnValue(null);
      for (const language of ["en-US", "fr-FR", "he-IL", "arn-CL"]) {
        (window as unknown as { navigator: { language: string } }).navigator.language = language;
        expect(getStartupLanguage()).toBe("en");
      }
    });

    it("propagates storage read errors", () => {
      const error = new Error("Storage read failed");
      getItem.mockImplementation(() => {
        throw error;
      });
      expect(getStartupLanguage).toThrow(error);
    });
  });

  describe.each(["android", "ios"] satisfies (typeof Platform.OS)[])("on %s", (platform) => {
    beforeEach(() => {
      jest.replaceProperty(Platform, "OS", platform);
      jest.replaceProperty(I18nManager, "isRTL", false);
      resetUiBootstrapForTests();
    });

    it("prefers startup mirror over device locale and maps device locales without a mirror", () => {
      for (const language of ["en", "ar"] as const) {
        jest.restoreAllMocks();
        mockDeviceLocale(language === "ar" ? "en-US" : "ar-EG");
        resetUiBootstrapForTests({ version: 1, language, theme: "system" });
        expect(getStartupLanguage()).toBe(language);
      }
      for (const [locale, expected] of [
        ["ar-EG", "ar"],
        ["ar", "ar"],
        ["en-GB", "en"],
        ["fa-IR", "en"],
        ["he-IL", "en"],
      ] as const) {
        jest.restoreAllMocks();
        mockDeviceLocale(locale);
        resetUiBootstrapForTests(null);
        expect(getStartupLanguage()).toBe(expected);
      }
    });

    it("never reads browser storage", () => {
      getItem.mockReset().mockReturnValue("ar");
      Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem } } });
      mockDeviceLocale("en-US");
      expect(getStartupLanguage()).toBe("en");
      expect(getItem).not.toHaveBeenCalled();
    });
  });
});

describe("Quran copy/share format and surah search matching", () => {
  const baqarah = (ayahStart: number, ayahEnd = ayahStart): QuranCopyRange => ({
    surah: 2,
    surahNameArabic: "البقرة",
    surahNameEnglish: "Al-Baqarah",
    ayahStart,
    ayahEnd,
  });

  it("formats ornate Unicode quotes, Arabic/English references, multi-ranges, script fallbacks, and empty text", () => {
    const text = withAyahNumber("  ٱللَّهُ لَآ إِلَٰهَ إِلَّا هُوَ  ", 255);
    expect(formatQuranCopy({ text, ranges: [baqarah(255)], language: "en" })).toBe(
      "﴿ٱللَّهُ لَآ إِلَٰهَ إِلَّا هُوَ ٢٥٥﴾\nAl-Baqarah 2:255\nhttps://hafizquran.app/open?surah=2&ayah=255",
    );

    expect(
      formatQuranCopy({ text: "قُلْ هُوَ ٱللَّهُ أَحَدٌ ١", ranges: [baqarah(255, 257)], language: "ar" }).split("\n"),
    ).toEqual(["﴿قُلْ هُوَ ٱللَّهُ أَحَدٌ ١﴾", "البقرة ٢:٢٥٥-٢٥٧", "https://hafizquran.app/open?surah=2&ayah=255"]);

    const ikhlas: QuranCopyRange = {
      surah: 112,
      surahNameArabic: "الإخلاص",
      surahNameEnglish: "Al-Ikhlas",
      ayahStart: 4,
      ayahEnd: 4,
    };
    const falaq: QuranCopyRange = {
      surah: 113,
      surahNameArabic: "الفلق",
      surahNameEnglish: "Al-Falaq",
      ayahStart: 1,
      ayahEnd: 2,
    };
    const multi = formatQuranCopy({ text: "a ٤ b ١ c ٢", ranges: [ikhlas, falaq], language: "en" });
    expect(multi).toContain("Al-Ikhlas 112:4; Al-Falaq 113:1-2");
    expect(multi.endsWith(canonicalAyahLink(112, 4))).toBe(true);

    expect(formatQuranReference({ ...baqarah(1), surahNameEnglish: "" }, "en")).toBe("البقرة 2:1");
    expect(formatQuranReference({ ...baqarah(1), surahNameArabic: "", surahNameEnglish: "" }, "ar")).toBe("٢:١");
    expect(withAyahNumber("   ", 3)).toBe("");
  });

  const kahf = { number: 18, name_arabic: "الكهف", name_english: "The Cave" };
  const baqara = { number: 2, name_arabic: "البقرة", name_english: "The Cow" };
  const yasin = { number: 36, name_arabic: "يس", name_english: "Ya Sin" };
  const israa = { number: 17, name_arabic: "الإسراء", name_english: "The Night Journey" };
  const nuh = { number: 71, name_arabic: "نوح", name_english: "Noah" };
  const nur = { number: 24, name_arabic: "النور", name_english: "The Light" };

  it("matches surahs by Arabic/English/transliterated name, digits, and blank queries", () => {
    for (const [surah, query, expected] of [
      [kahf, "kahf", true],
      [kahf, "Al-Kahf", true],
      [baqara, "baqarah", true],
      [yasin, "yaseen", true],
      [kahf, "cave", true],
      [kahf, "the cave", true],
      [kahf, "الكهف", true],
      [kahf, "كهف", true],
      [israa, "الاسراء", true],
      [kahf, "18", true],
      [kahf, "1", true],
      [kahf, "8", false],
      [kahf, "١٨", true],
      [nuh, "nuh", true],
      [nur, "nuh", false],
      [kahf, "zzzz", false],
      [kahf, "  ", true],
    ] as const) {
      expect(matchesSurahQuery(surah, query)).toBe(expected);
    }
  });
});

describe("detail sheet helpers and tafsir import owner", () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, parentElement: object | null = null) => ({
    tagName,
    isContentEditable: attrs.contenteditable === "true",
    getAttribute: (name: string) => attrs[name] ?? null,
    parentElement,
  });

  it("mirrors Left/Right in Arabic, leaves arrows to interactive inputs, and formats occurrence counts", () => {
    expect(detailArrowStep("ArrowLeft", false)).toBe("previous");
    expect(detailArrowStep("ArrowRight", false)).toBe("next");
    expect(detailArrowStep("ArrowLeft", true)).toBe("next");
    expect(detailArrowStep("ArrowRight", true)).toBe("previous");
    expect(detailArrowStep("ArrowUp", false)).toBeNull();

    for (const target of [
      el("TEXTAREA"),
      el("INPUT"),
      el("DIV", { contenteditable: "true" }),
      el("DIV", { role: "slider" }),
      el("SPAN", {}, el("DIV", { role: "tab" })),
    ]) {
      expect(arrowKeysBelongToTarget(target)).toBe(true);
    }
    expect(arrowKeysBelongToTarget(el("DIV", { role: "button" }))).toBe(false);
    expect(arrowKeysBelongToTarget(null)).toBe(false);

    expect([
      formatOccurrences(1, "ar"),
      formatOccurrences(2, "ar"),
      formatOccurrences(7, "ar"),
      formatOccurrences(25, "ar"),
      formatOccurrences(100, "ar"),
      formatOccurrences(1, "en"),
      formatOccurrences(1200, "en"),
    ]).toEqual(["موضع واحد", "موضعان", "٧ مواضع", "٢٥ موضعًا", "١٠٠ موضع", "1 occurrence", "1,200 occurrences"]);
  });

  describe("tafsir import owner", () => {
    const db = { synthetic: true } as unknown as Parameters<typeof importTafsirSource>[0];
    beforeEach(() => jest.mocked(ensureTafsirSourceImported).mockReset());

    it("deduplicates concurrent imports per source and serializes different sources across failures", async () => {
      const same = deferred<void>();
      jest.mocked(ensureTafsirSourceImported).mockReturnValueOnce(same.promise);
      const a = importTafsirSource(db, "razi");
      const b = importTafsirSource(db, "razi");
      expect(b).toBe(a);
      expect(isTafsirSourceImporting("razi")).toBe(true);
      expect(ensureTafsirSourceImported).toHaveBeenCalledTimes(1);
      same.resolve();
      await a;
      expect(isTafsirSourceImporting("razi")).toBe(false);

      jest.mocked(ensureTafsirSourceImported).mockReset();
      const first = deferred<void>();
      const second = deferred<void>();
      jest.mocked(ensureTafsirSourceImported).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      const p1 = importTafsirSource(db, "razi");
      const p2 = importTafsirSource(db, "alusi");
      await flushMicrotasks();
      expect(ensureTafsirSourceImported).toHaveBeenCalledTimes(1);
      first.reject(new Error("synthetic failure"));
      await expect(p1).rejects.toThrow("synthetic failure");
      await flushMicrotasks();
      expect(ensureTafsirSourceImported).toHaveBeenCalledTimes(2);
      expect(ensureTafsirSourceImported).toHaveBeenLastCalledWith(db, "alusi");
      second.resolve();
      await p2;
    });
  });
});

describe("shared reference parser (C06)", () => {
  const surahs = (
    JSON.parse(readSource("assets/data/quran-data.json")) as {
      tables: { surahs: { number: number; name_arabic: string; name_english: string; ayah_count: number }[] };
    }
  ).tables.surahs;
  const toArabicIndic = (text: string) => text.replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
  const toPersian = (text: string) => text.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);

  it("embeds canonical ayah counts, parses page context, surah names, and strict deep-link params", () => {
    expect(SURAH_AYAH_COUNTS).toEqual(surahs.map((s) => s.ayah_count));
    expect(SURAH_AYAH_COUNTS.reduce((sum, c) => sum + c, 0)).toBe(6236);

    expect(parseReference("2", { context: "page" })).toEqual({ kind: "page", page: 2 });
    expect(parseReference("605", { context: "page" })).toEqual({ kind: "invalid", reason: "page-range" });

    expect(parseReference("Al-Kahf", { surahs })).toEqual({ kind: "surah", surah: 18 });
    expect(parseReference("kahf", { surahs })).toEqual({ kind: "surah", surah: 18 });
    expect(parseReference("سورة الكهف", { surahs })).toEqual({ kind: "surah", surah: 18 });
    expect(parseReference("Yaseen", { surahs })).toEqual({ kind: "surah", surah: 36 });
    expect(parseReference("patience", { surahs })).toEqual({ kind: "text", text: "patience" });

    expect(parseAyahLinkParams({ surah: "2", ayah: "255" })).toEqual({ kind: "ayah", surah: 2, ayah: 255 });
    expect(parseAyahLinkParams({ surah: "2", ayah: "255", word: "3" })).toEqual({
      kind: "ayah",
      surah: 2,
      ayah: 255,
      wordPos: 3,
    });
    expect(parseAyahLinkParams({ surah: "2", ayah: "999" })).toEqual({ kind: "invalid", reason: "ayah-range" });
    expect(parseAyahLinkParams({ surah: "2" })).toEqual({ kind: "invalid", reason: "malformed" });
    expect(parseAyahLinkParams({ surah: "2x", ayah: "1" })).toEqual({ kind: "invalid", reason: "malformed" });
    expect(parseAyahLinkParams({ surah: ["2", "3"], ayah: "1" })).toEqual({ kind: "invalid", reason: "malformed" });
  });

  it("parses ayah, surah, page, invalid, and text queries in search", () => {
    for (const [input, expected] of [
      ["2:255", { kind: "ayah", surah: 2, ayah: 255 }],
      [" ٢:٢٥٥ ", { kind: "ayah", surah: 2, ayah: 255 }],
      ["۲:۲۵۵", { kind: "ayah", surah: 2, ayah: 255 }],
      ["2:999", { kind: "invalid", reason: "ayah-range" }],
      ["115:1", { kind: "invalid", reason: "surah-range" }],
      ["0:1", { kind: "invalid", reason: "surah-range" }],
      ["2:255abc", { kind: "invalid", reason: "malformed" }],
      ["2:2.5", { kind: "invalid", reason: "malformed" }],
      ["-2", { kind: "invalid", reason: "malformed" }],
      ["+2", { kind: "invalid", reason: "malformed" }],
      ["2.5", { kind: "invalid", reason: "malformed" }],
      ["2", { kind: "surah", surah: 2 }],
      ["115", { kind: "invalid", reason: "surah-range" }],
      ["page 2", { kind: "page", page: 2 }],
      ["P 604", { kind: "page", page: 604 }],
      ["p12", { kind: "page", page: 12 }],
      ["صفحة ٥٠", { kind: "page", page: 50 }],
      ["ص ٣", { kind: "page", page: 3 }],
      ["page 605", { kind: "invalid", reason: "page-range" }],
      ["page 2.5", { kind: "invalid", reason: "malformed" }],
      ["peace", { kind: "text", text: "peace" }],
      ["صبر", { kind: "text", text: "صبر" }],
      ["mercy", { kind: "text", text: "mercy" }],
    ] as const) {
      expect(parseReference(input)).toEqual(expected);
    }
  });

  it("property-checks all canonical ayahs in all digit systems and all pages", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 114 }), fc.integer({ min: 1, max: 286 }), (surah, rawAyah) => {
        const ayah = ((rawAyah - 1) % SURAH_AYAH_COUNTS[surah - 1]) + 1;
        const ref = `${surah}:${ayah}`;
        for (const form of [ref, toArabicIndic(ref), toPersian(ref)]) {
          expect(parseReference(form)).toEqual({ kind: "ayah", surah, ayah });
        }
        expect(parseReference(`${surah}:${SURAH_AYAH_COUNTS[surah - 1] + 1}`)).toEqual({
          kind: "invalid",
          reason: "ayah-range",
        });
      }),
    );
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MUSHAF_PAGE_COUNT }), (page) => {
        expect(parseReference(String(page), { context: "page" })).toEqual({ kind: "page", page });
        expect(parseReference(`صفحة ${toArabicIndic(String(page))}`)).toEqual({ kind: "page", page });
      }),
    );
  });
});

describe("bounded-cache primitives", () => {
  it("promotes accessed entries and evicts the least recently used entry with getLru/setLru", () => {
    const cache = new Map<string, number | null>();
    setLru(cache, "a", 1, 2);
    setLru(cache, "b", null, 2);
    // Stored null is a cache hit (distinct from undefined miss) and promotes "b".
    expect(getLru(cache, "missing")).toBeUndefined();
    expect(getLru(cache, "a")).toBe(1); // "a" is now most recent; "b" is oldest
    setLru(cache, "c", 3, 2);
    expect(cache.has("b")).toBe(false);
    expect(Array.from(cache.keys())).toEqual(["a", "c"]);
    // Overwriting an existing key refreshes its recency without shrinking capacity.
    setLru(cache, "a", 10, 2);
    setLru(cache, "d", 4, 2);
    expect(Array.from(cache.entries())).toEqual([
      ["a", 10],
      ["d", 4],
    ]);
    // Stored null hit returns null and promotes the key.
    setLru(cache, "n", null, 2);
    expect(getLru(cache, "n")).toBeNull();
    setLru(cache, "e", 5, 2);
    expect(Array.from(cache.entries())).toEqual([
      ["n", null],
      ["e", 5],
    ]);
  });

  it("evicts oldest insertions with setFifo and addFifo without reordering existing entries", () => {
    const map = new Map<string, number>();
    setFifo(map, "a", 1, 2);
    setFifo(map, "b", 2, 2);
    // Updating an existing key keeps capacity and FIFO order intact.
    setFifo(map, "a", 10, 2);
    expect(Array.from(map.entries())).toEqual([
      ["a", 10],
      ["b", 2],
    ]);
    setFifo(map, "c", 3, 2);
    expect(Array.from(map.entries())).toEqual([
      ["b", 2],
      ["c", 3],
    ]);

    const set = new Set<string>();
    addFifo(set, "x", 2);
    addFifo(set, "y", 2);
    addFifo(set, "x", 2); // duplicate does not reorder or evict
    expect(Array.from(set)).toEqual(["x", "y"]);
    addFifo(set, "z", 2);
    expect(Array.from(set)).toEqual(["y", "z"]);
  });

  it("deduplicates concurrent calls per key and clears slots after resolution, rejection, or sync throw", async () => {
    const inFlight = new Map<string, Promise<string>>();
    const first = deferred<string>();
    let runs = 0;

    const p1 = coalesceInFlight(inFlight, "k1", () => {
      runs += 1;
      return first.promise;
    });
    const p2 = coalesceInFlight(inFlight, "k1", () => {
      runs += 1;
      return Promise.resolve("duplicate");
    });
    expect(p1).toBe(p2);
    expect(runs).toBe(1);
    expect(inFlight.has("k1")).toBe(true);

    first.resolve("ok");
    await expect(Promise.all([p1, p2])).resolves.toEqual(["ok", "ok"]);
    expect(inFlight.has("k1")).toBe(false);

    // Rejected calls clear the slot so subsequent retries run fresh.
    const failing = deferred<string>();
    const p3 = coalesceInFlight(inFlight, "k1", () => failing.promise);
    failing.reject(new Error("boom"));
    await expect(p3).rejects.toThrow("boom");
    expect(inFlight.has("k1")).toBe(false);

    await expect(coalesceInFlight(inFlight, "k1", () => Promise.resolve("recovered"))).resolves.toBe("recovered");
    expect(inFlight.has("k1")).toBe(false);

    // Synchronous throw inside run() rejects cleanly without leaking a slot.
    await expect(
      coalesceInFlight(inFlight, "k2", () => {
        throw new Error("sync-fail");
      }),
    ).rejects.toThrow("sync-fail");
    expect(inFlight.has("k2")).toBe(false);
  });
});
