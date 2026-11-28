/**
 * lib/i18n/count.ts for engagement spec v4 8.0: counted nouns in the nominative, accusative and
 * genitive at the counts the copy bank is reviewed at, wird days, weeks, ordinals 1 to 7, Hijri
 * months, lists and the Arabic tatweel join.
 */
import {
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
});
