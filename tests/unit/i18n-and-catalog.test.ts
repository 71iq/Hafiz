import fs from "node:fs";
import path from "node:path";
import { formatStep } from "@/lib/engagement/step";
import {
  formatCounted,
  formatDays,
  formatHijriMonth,
  formatList,
  formatMinutes,
  formatNewLines,
  formatOrdinalDay,
  formatPages,
  formatWeeks,
  formatWirdDays,
  joinArabicPrefix,
  type GrammaticalCase,
} from "@/lib/i18n/count";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import {
  DEFAULT_RECITATION_ID,
  formatReciterLabel,
  getReciterById,
  normalizeRecitationId,
  QF_HUSARY_MURATTAL_RECITATION_ID,
  RECITERS,
} from "@/lib/quran-foundation/recitations";
import {
  DEFAULT_LANGUAGE,
  DEFAULT_TRANSLATION_LANGUAGE,
  getLanguageByCode,
  TRANSLATION_LANGUAGES,
} from "@/lib/translations/languages";
import { translationRequires } from "@/lib/translations/translation-requires";

const root = process.cwd();

describe("i18n strings, count formatters, and translation/recitation catalogs", () => {
  it("keeps bilingual UI strings in parity, non-empty, and free of accidental Arabic in English", () => {
    const enKeys = Object.keys(strings.en).sort();
    const arKeys = Object.keys(strings.ar);
    expect(arKeys.filter((k) => !k.endsWith("__f")).sort()).toEqual(enKeys);
    expect(arKeys.filter((k) => k.endsWith("__f") && !(k.slice(0, -3) in strings.en))).toEqual([]);
    const emptyKeys: string[] = [];
    for (const [locale, map] of Object.entries(strings)) {
      for (const [key, value] of Object.entries(map)) {
        if (!value.trim()) emptyKeys.push(`${locale}.${key}`);
      }
    }
    expect(emptyKeys).toEqual([]);
    const allowedArabicInEnglish = new Set([
      "progressHadith",
      "flashcardsLearningStepsInfo",
      "flashcardsRelearningStepsInfo",
      "homeSearchPlaceholderRoot",
      "homeSearchExamplesRoot",
    ]);
    expect(
      Object.entries(strings.en)
        .filter(([k, v]) => !allowedArabicInEnglish.has(k) && /[\u0600-\u06FF]/.test(v))
        .map(([k]) => k),
    ).toEqual([]);
  });

  it("formats counted nouns, cases, ordinals, Hijri months, lists, steps, and counted placeholders", () => {
    const counts = [0, 1, 2, 3, 11, 100, 101];
    const forms = (fn: (n: number, lang: "en" | "ar", c?: GrammaticalCase) => string) =>
      counts.map((n) => [fn(n, "ar"), fn(n, "ar", "acc"), fn(n, "ar", "gen"), fn(n, "en")].join(" / "));
    expect(forms(formatDays)).toEqual([
      "٠ يوم / ٠ يوم / ٠ يوم / 0 days",
      "يوم واحد / يومًا واحدًا / يومٍ واحد / 1 day",
      "يومان / يومين / يومين / 2 days",
      "٣ أيام / ٣ أيام / ٣ أيام / 3 days",
      "١١ يومًا / ١١ يومًا / ١١ يومًا / 11 days",
      "١٠٠ يوم / ١٠٠ يوم / ١٠٠ يوم / 100 days",
      "١٠١ يوم / ١٠١ يوم / ١٠١ يوم / 101 days",
    ]);
    expect(forms(formatWeeks)).toEqual([
      "٠ أسبوع / ٠ أسبوع / ٠ أسبوع / 0 weeks",
      "أسبوع واحد / أسبوعًا واحدًا / أسبوعٍ واحد / 1 week",
      "أسبوعان / أسبوعين / أسبوعين / 2 weeks",
      "٣ أسابيع / ٣ أسابيع / ٣ أسابيع / 3 weeks",
      "١١ أسبوعًا / ١١ أسبوعًا / ١١ أسبوعًا / 11 weeks",
      "١٠٠ أسبوع / ١٠٠ أسبوع / ١٠٠ أسبوع / 100 weeks",
      "١٠١ أسبوع / ١٠١ أسبوع / ١٠١ أسبوع / 101 weeks",
    ]);
    expect(counts.map((n) => formatWirdDays(n, "en"))).toEqual([
      "0 wird days",
      "1 wird day",
      "2 wird days",
      "3 wird days",
      "11 wird days",
      "100 wird days",
      "101 wird days",
    ]);
    expect([
      formatMinutes(2, "ar", "gen"),
      formatPages(2, "ar", "acc"),
      formatNewLines(1, "ar", "acc"),
      formatNewLines(2, "ar", "gen"),
    ]).toEqual(["دقيقتين", "صفحتين", "سطرًا واحدًا جديدًا", "سطرين جديدين"]);

    expect([1, 4, 7, 8].map((n) => formatOrdinalDay(n, "ar"))).toEqual(["الأول", "الرابع", "السابع", "٨"]);
    expect(formatOrdinalDay(4, "en")).toBe("4");
    expect(Array.from({ length: 12 }, (_, i) => formatHijriMonth(i + 1, "ar", "gen"))).toEqual([
      "محرم", "صفر", "ربيع الأول", "ربيع الآخر", "جمادى الأولى", "جمادى الآخرة",
      "رجب", "شعبان", "رمضان", "شوال", "ذي القعدة", "ذي الحجة",
    ]);
    expect(formatHijriMonth(12, "ar")).toBe("ذو الحجة");
    expect(() => formatHijriMonth(13, "en")).toThrow(RangeError);
    expect([
      formatList(["al-Mulk", "al-Qalam", "al-Haqqah"], "en"),
      formatList(["الملك", "القلم", "الحاقة"], "ar"),
      formatList(["al-Mulk"], "en"),
      joinArabicPrefix("يُحتسب اليوم بـ", "صفحة"),
      joinArabicPrefix("يُحتسب اليوم بـ", "٥ دقائق"),
      joinArabicPrefix("الوِرد: ", "صفحة"),
    ]).toEqual([
      "al-Mulk, al-Qalam and al-Haqqah",
      "الملك، والقلم، والحاقة",
      "al-Mulk",
      "يُحتسب اليوم بصفحة",
      "يُحتسب اليوم بـ٥ دقائق",
      "الوِرد: صفحة",
    ]);

    expect([
      formatStep({ unit: "pages", pages: 2 }, "ar", "gen"),
      formatStep({ unit: "pages", pages: 1 }, "ar", "gen"),
      formatStep({ unit: "minutes", minutes: 10 }, "ar", "gen"),
      formatStep({ unit: "pages", pages: 0.5 }, "ar", "gen"),
      formatStep({ unit: "pages", pages: 2 }, "ar"),
    ]).toEqual(["صفحتين", "صفحةٍ واحدة", "١٠ دقائق", "نصف صفحة", "صفحتان"]);

    const minCounts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 99, 100, 101, 103, 111, 1000];
    expect(minCounts.map((n) => formatCounted(n, "minutes", "ar"))).toEqual([
      "دقيقة واحدة", "دقيقتان", "٣ دقائق", "٤ دقائق", "٥ دقائق", "٦ دقائق", "٧ دقائق", "٨ دقائق", "٩ دقائق",
      "١٠ دقائق", "١١ دقيقة", "١٢ دقيقة", "٩٩ دقيقة", "١٠٠ دقيقة", "١٠١ دقيقة", "١٠٣ دقائق", "١١١ دقيقة", "١٠٠٠ دقيقة",
    ]);
    expect([1, 2, 3, 10, 11, 100, 101].map((n) => formatCounted(n, "seconds", "ar"))).toEqual([
      "ثانية واحدة", "ثانيتان", "٣ ثوانٍ", "١٠ ثوانٍ", "١١ ثانية", "١٠٠ ثانية", "١٠١ ثانية",
    ]);
    expect([1, 2, 6, 11, 100, 101].map((n) => formatCounted(n, "minutes", "en"))).toEqual([
      "1 minute", "2 minutes", "6 minutes", "11 minutes", "100 minutes", "101 minutes",
    ]);
    expect([formatCounted("abc", "minutes", "ar"), formatCounted(3, "parsecs", "ar")]).toEqual([null, null]);

    const ar = strings.ar;
    expect([
      interpolate(ar.flashcardsSummaryMinutes, { n: "٦" }),
      interpolate(ar.flashcardsSummaryMinutes, { n: "١" }),
      interpolate(ar.flashcardsSummaryMinutes, { n: "٢" }),
      interpolate(ar.flashcardsSummaryMinutes, { n: "١١" }),
      interpolate(ar.flashcardsSummaryMinutes, { n: "١٠١" }),
      interpolate(ar.flashcardsSummaryMinutes, { n: "١٬٠٠٣" }),
      interpolate(ar.sessionSeconds, { n: "٤٠" }),
      interpolate(ar.sessionSeconds, { n: "٥" }),
      interpolate(ar.reflectionJourneyMinutes, { n: "٢" }),
      interpolate(ar.reflectionJourneyMinutes, { n: "١٥" }),
      interpolate(strings.en.flashcardsSummaryMinutes, { n: "6" }),
      interpolate("Page {{n}}", { n: 5 }),
      interpolate("{{n|minutes}} left", { n: 1 }),
    ]).toEqual([
      "٦ دقائق", "دقيقة واحدة", "دقيقتان", "١١ دقيقة", "١٠١ دقيقة", "١٠٠٣ دقائق",
      "٤٠ ثانية", "٥ ثوانٍ", "نحو دقيقتين", "نحو ١٥ دقيقة", "6 min", "Page 5", "1 minute left",
    ]);
  });

  it("keeps translation languages, RTL flags, require map, and asset files consistent", () => {
    expect(DEFAULT_LANGUAGE).toBe("en");
    expect(getLanguageByCode(DEFAULT_LANGUAGE)).toBeTruthy();
    expect(DEFAULT_TRANSLATION_LANGUAGE).toBe("en-bridges");
    expect(getLanguageByCode(DEFAULT_TRANSLATION_LANGUAGE)).toBeTruthy();

    const codes = TRANSLATION_LANGUAGES.map((l) => l.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(TRANSLATION_LANGUAGES).toHaveLength(22);
    expect(Object.keys(translationRequires)).toHaveLength(21);
    expect(TRANSLATION_LANGUAGES.filter((l) => l.direction === "rtl").map((l) => l.code).sort()).toEqual([
      "fa", "ku", "ps", "sd", "ur",
    ]);
    expect(Object.keys(translationRequires).sort()).toEqual(codes.filter((c) => c !== "en").sort());
    for (const code of Object.keys(translationRequires)) {
      expect(fs.existsSync(path.join(root, `assets/data/translations/${code}.json`))).toBe(true);
    }
  });

  it("keeps reciter defaults, metadata, normalization, overrides, and fallback stable", () => {
    expect(QF_HUSARY_MURATTAL_RECITATION_ID).toBe(6);
    expect(DEFAULT_RECITATION_ID).toBe(6);
    expect(getReciterById(DEFAULT_RECITATION_ID)).toMatchObject({ nameEn: "Mahmoud Khalil Al-Husary", styleEn: "Murattal" });
    expect(RECITERS.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const r of RECITERS) {
      expect([r.nameEn, r.nameAr, r.styleEn, r.styleAr].every((v) => v.trim().length > 0)).toBe(true);
      expect(formatReciterLabel(r, "en")).toBe(`${r.nameEn} (${r.styleEn})`);
      expect(formatReciterLabel(r, "ar")).toBe(`${r.nameAr} (${r.styleAr})`);
    }
    for (const [val, expected] of [
      [6, 6], ["6", 6], ["06", 6], [" 7 ", 7],
      [1.5, 6], [0, 6], [-1, 6], ["", 6], ["abc", 6], [null, 6], [undefined, 6],
    ] as const) {
      expect(normalizeRecitationId(val)).toBe(expected);
    }
    const custom = getReciterById(6, [{ id: 6, nameEn: "Custom", nameAr: "مخصص", styleEn: "Test", styleAr: "اختبار" }]);
    expect([formatReciterLabel(custom, "en"), formatReciterLabel(custom, "ar")]).toEqual(["Custom (Test)", "مخصص (اختبار)"]);
    expect(getReciterById(99, [])).toEqual({ id: 99, nameEn: "Recitation 99", nameAr: "التلاوة 99", styleEn: "QF", styleAr: "QF" });
  });
});
