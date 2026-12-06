/**
 * lib/i18n/count.ts for engagement spec v4 8.0: counted nouns in the nominative, accusative and
 * genitive at the counts the copy bank is reviewed at, wird days, weeks, ordinals 1 to 7, Hijri
 * months, lists and the Arabic tatweel join.
 */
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
import { formatStep } from "@/lib/engagement/step";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";

describe("count formatters (engagement 8.0)", () => {
  it("gives counted nouns their case forms at 0, 1, 2, 3, 11, 100 and 101", () => {
    const counts = [0, 1, 2, 3, 11, 100, 101];
    const forms = (format: (n: number, language: "en" | "ar", grammaticalCase?: GrammaticalCase) => string) =>
      counts.map((n) => [format(n, "ar"), format(n, "ar", "acc"), format(n, "ar", "gen"), format(n, "en")].join(" / "));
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
  });

  it("words ordinals 1 to 7, Hijri months and lists", () => {
    expect([1, 4, 7, 8].map((n) => formatOrdinalDay(n, "ar"))).toEqual(["الأول", "الرابع", "السابع", "٨"]);
    expect(formatOrdinalDay(4, "en")).toBe("4");
    expect(Array.from({ length: 12 }, (_, i) => formatHijriMonth(i + 1, "ar", "gen"))).toEqual([
      "محرم",
      "صفر",
      "ربيع الأول",
      "ربيع الآخر",
      "جمادى الأولى",
      "جمادى الآخرة",
      "رجب",
      "شعبان",
      "رمضان",
      "شوال",
      "ذي القعدة",
      "ذي الحجة",
    ]);
    expect(formatHijriMonth(12, "ar")).toBe("ذو الحجة");
    expect(() => formatHijriMonth(13, "en")).toThrow(RangeError);
    expect(formatList(["al-Mulk", "al-Qalam", "al-Haqqah"], "en")).toBe("al-Mulk, al-Qalam and al-Haqqah");
    expect(formatList(["الملك", "القلم", "الحاقة"], "ar")).toBe("الملك، والقلم، والحاقة");
    expect(formatList(["al-Mulk"], "en")).toBe("al-Mulk");
    expect(joinArabicPrefix("يُحتسب اليوم بـ", "صفحة")).toBe("يُحتسب اليوم بصفحة");
    expect(joinArabicPrefix("يُحتسب اليوم بـ", "٥ دقائق")).toBe("يُحتسب اليوم بـ٥ دقائق");
    expect(joinArabicPrefix("الوِرد: ", "صفحة")).toBe("الوِرد: صفحة");
  });

  it("words a step in the case its line asks for", () => {
    expect(formatStep({ unit: "pages", pages: 2 }, "ar", "gen")).toBe("صفحتين");
    expect(formatStep({ unit: "pages", pages: 1 }, "ar", "gen")).toBe("صفحةٍ واحدة");
    expect(formatStep({ unit: "minutes", minutes: 10 }, "ar", "gen")).toBe("١٠ دقائق");
    expect(formatStep({ unit: "pages", pages: 0.5 }, "ar", "gen")).toBe("نصف صفحة");
    expect(formatStep({ unit: "pages", pages: 2 }, "ar")).toBe("صفحتان");
  });

  it("gives minutes and seconds the form every count takes in Arabic", () => {
    const counts = [1, 2, ...Array.from({ length: 8 }, (_, i) => i + 3), 11, 12, 99, 100, 101, 103, 111, 1000];
    expect(counts.map((n) => formatCounted(n, "minutes", "ar"))).toEqual([
      "دقيقة واحدة",
      "دقيقتان",
      "٣ دقائق",
      "٤ دقائق",
      "٥ دقائق",
      "٦ دقائق",
      "٧ دقائق",
      "٨ دقائق",
      "٩ دقائق",
      "١٠ دقائق",
      "١١ دقيقة",
      "١٢ دقيقة",
      "٩٩ دقيقة",
      "١٠٠ دقيقة",
      "١٠١ دقيقة",
      "١٠٣ دقائق",
      "١١١ دقيقة",
      "١٠٠٠ دقيقة",
    ]);
    expect([1, 2, 3, 10, 11, 100, 101].map((n) => formatCounted(n, "seconds", "ar"))).toEqual([
      "ثانية واحدة",
      "ثانيتان",
      "٣ ثوانٍ",
      "١٠ ثوانٍ",
      "١١ ثانية",
      "١٠٠ ثانية",
      "١٠١ ثانية",
    ]);
    expect([1, 2, 6, 11, 100, 101].map((n) => formatCounted(n, "minutes", "en"))).toEqual([
      "1 minute",
      "2 minutes",
      "6 minutes",
      "11 minutes",
      "100 minutes",
      "101 minutes",
    ]);
    expect(formatCounted("abc", "minutes", "ar")).toBeNull();
    expect(formatCounted(3, "parsecs", "ar")).toBeNull();
  });

  it("reads Arabic-Indic digits and separators in a counted placeholder", () => {
    const ar = strings.ar;
    // The flashcard summary passes the count already in Arabic digits (formatNumber).
    expect(interpolate(ar.flashcardsSummaryMinutes, { n: "٦" })).toBe("٦ دقائق");
    expect(interpolate(ar.flashcardsSummaryMinutes, { n: "١" })).toBe("دقيقة واحدة");
    expect(interpolate(ar.flashcardsSummaryMinutes, { n: "٢" })).toBe("دقيقتان");
    expect(interpolate(ar.flashcardsSummaryMinutes, { n: "١١" })).toBe("١١ دقيقة");
    expect(interpolate(ar.flashcardsSummaryMinutes, { n: "١٠١" })).toBe("١٠١ دقيقة");
    expect(interpolate(ar.flashcardsSummaryMinutes, { n: "١٬٠٠٣" })).toBe("١٠٠٣ دقائق");
    expect(interpolate(ar.sessionSeconds, { n: "٤٠" })).toBe("٤٠ ثانية");
    expect(interpolate(ar.sessionSeconds, { n: "٥" })).toBe("٥ ثوانٍ");
    expect(interpolate(ar.reflectionJourneyMinutes, { n: "٢" })).toBe("نحو دقيقتين");
    expect(interpolate(ar.reflectionJourneyMinutes, { n: "١٥" })).toBe("نحو ١٥ دقيقة");
    // English templates are unchanged, and a plain placeholder still fills as before.
    expect(interpolate(strings.en.flashcardsSummaryMinutes, { n: "6" })).toBe("6 min");
    expect(interpolate("Page {{n}}", { n: 5 })).toBe("Page 5");
    // A counted placeholder in an English template words the English noun.
    expect(interpolate("{{n|minutes}} left", { n: 1 })).toBe("1 minute left");
  });
});
