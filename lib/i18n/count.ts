import { toArabicNumber } from "@/lib/arabic";

type Language = "en" | "ar";

/**
 * Engagement 8.0: the grammatical case a counted noun takes in its sentence. The nominative is the
 * default; after بلغ, صار, ما زال and أصبح a line asks for the accusative, after a preposition or a
 * construct head the genitive. English has one form.
 */
export type GrammaticalCase = "nom" | "acc" | "gen";

/**
 * The Arabic forms of a counted noun. `one` and `two` are nominative; `oneAcc`, `oneGen` and `twoObl`
 * (accusative and genitive dual) are the other cases. 3 to 10, 11 to 99 and hundreds are written the
 * same in every case without vowel marks.
 */
type ArabicForms = Readonly<{
  one: string;
  two: string;
  few: string;
  many: string;
  oneAcc?: string;
  oneGen?: string;
  twoObl?: string;
}>;

/**
 * Arabic counted nouns: 1 and 2 have their own words, 3 to 10 take the plural, 11 to 99 the singular
 * accusative, and hundreds follow the last two digits (١٠٠ يوم, ١٠٣ أيام, ١١٢ يومًا).
 */
function arabicCount(n: number, forms: ArabicForms, grammaticalCase: GrammaticalCase = "nom"): string {
  if (n === 1) {
    if (grammaticalCase === "acc") return forms.oneAcc ?? forms.one;
    if (grammaticalCase === "gen") return forms.oneGen ?? forms.one;
    return forms.one;
  }
  if (n === 2) return grammaticalCase === "nom" ? forms.two : (forms.twoObl ?? forms.two);
  const lastTwo = n % 100;
  const number = toArabicNumber(n);
  if (lastTwo >= 3 && lastTwo <= 10) return `${number} ${forms.few}`;
  if (lastTwo >= 11 && lastTwo <= 99) return `${number} ${forms.many}`;
  return `${number} ${forms.one.split(" ")[0]}`;
}

const DAYS: ArabicForms = {
  one: "يوم واحد",
  two: "يومان",
  few: "أيام",
  many: "يومًا",
  oneAcc: "يومًا واحدًا",
  oneGen: "يومٍ واحد",
  twoObl: "يومين",
};
const MINUTES: ArabicForms = {
  one: "دقيقة واحدة",
  two: "دقيقتان",
  few: "دقائق",
  many: "دقيقة",
  oneAcc: "دقيقةً واحدة",
  oneGen: "دقيقةٍ واحدة",
  twoObl: "دقيقتين",
};
const PAGES: ArabicForms = {
  one: "صفحة واحدة",
  two: "صفحتان",
  few: "صفحات",
  many: "صفحة",
  oneAcc: "صفحةً واحدة",
  oneGen: "صفحةٍ واحدة",
  twoObl: "صفحتين",
};
const WEEKS: ArabicForms = {
  one: "أسبوع واحد",
  two: "أسبوعان",
  few: "أسابيع",
  many: "أسبوعًا",
  oneAcc: "أسبوعًا واحدًا",
  oneGen: "أسبوعٍ واحد",
  twoObl: "أسبوعين",
};

const SECONDS: ArabicForms = {
  one: "ثانية واحدة",
  two: "ثانيتان",
  few: "ثوانٍ",
  many: "ثانية",
  oneAcc: "ثانيةً واحدة",
  oneGen: "ثانيةٍ واحدة",
  twoObl: "ثانيتين",
};

const EN_NUMBER_FORMAT = new Intl.NumberFormat("en");

function formatEnNumber(n: number): string {
  if (Number.isInteger(n) && n >= 0 && n < 1000) return String(n);
  return EN_NUMBER_FORMAT.format(n);
}

function formatSeconds(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "ar") return arabicCount(n, SECONDS, grammaticalCase);
  return n === 1 ? "1 second" : `${formatEnNumber(n)} seconds`;
}

export function formatDays(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "ar") return arabicCount(n, DAYS, grammaticalCase);
  return n === 1 ? "1 day" : `${formatEnNumber(n)} days`;
}

/**
 * Wird days (engagement 8.0 {{lifetime}} and {{needDays}}): "1 wird day", "214 wird days". Arabic
 * lines put the bare number after a label (أيام الوِرد: ٢١٤) or count plain days, so Arabic words it
 * as formatDays.
 */
export function formatWirdDays(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "ar") return arabicCount(n, DAYS, grammaticalCase);
  return n === 1 ? "1 wird day" : `${formatEnNumber(n)} wird days`;
}

export function formatMinutes(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "ar") return arabicCount(n, MINUTES, grammaticalCase);
  return n === 1 ? "1 minute" : `${formatEnNumber(n)} minutes`;
}

/** Whole weeks: "1 week", "6 weeks"; أسبوع واحد، أسبوعان، ٦ أسابيع، ١١ أسبوعًا. */
export function formatWeeks(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "ar") return arabicCount(n, WEEKS, grammaticalCase);
  return n === 1 ? "1 week" : `${formatEnNumber(n)} weeks`;
}

/** Whole pages, or a half and quarter page in words. */
export function formatPages(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (n === 0.5) return language === "ar" ? "نصف صفحة" : "½ page";
  if (n === 0.25) return language === "ar" ? "ربع صفحة" : "¼ page";
  if (!Number.isInteger(n)) {
    const value = Math.round(n * 10) / 10;
    return language === "ar" ? `${toArabicNumber(value)} صفحة` : `${value} pages`;
  }
  if (language === "ar") return arabicCount(n, PAGES, grammaticalCase);
  return n === 1 ? "1 page" : `${formatEnNumber(n)} pages`;
}

/** A plain number in the interface's digits. */
export function formatNumber(n: number, language: Language): string {
  return language === "ar" ? toArabicNumber(n) : formatEnNumber(n);
}

/** Minutes for a compact chip: "5 min" or "٥ د". */
export function formatMinutesShort(n: number, language: Language): string {
  return language === "ar" ? `${toArabicNumber(n)} د` : `${n} min`;
}

const LINES: ArabicForms = {
  one: "سطر واحد",
  two: "سطران",
  few: "أسطر",
  many: "سطرًا",
  oneAcc: "سطرًا واحدًا",
  oneGen: "سطرٍ واحد",
  twoObl: "سطرين",
};

export function formatLines(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "ar") return arabicCount(n, LINES, grammaticalCase);
  return n === 1 ? "1 line" : `${formatEnNumber(n)} lines`;
}

/**
 * New lines of memorization (engagement 2.8, 8.0 {{step}}): "1 new line", "3 new lines"; سطر واحد
 * جديد، سطران جديدان، ٣ أسطر جديدة، ١٢ سطرًا جديدًا، ١٠٠ سطر جديد. The adjective follows the counted
 * noun's form: feminine plural after 3 to 10, accusative after 11 to 99. One and two change with
 * the case (سطرًا واحدًا جديدًا، سطرين جديدين).
 */
export function formatNewLines(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "en") return n === 1 ? "1 new line" : `${formatEnNumber(n)} new lines`;
  if (n === 1) {
    if (grammaticalCase === "acc") return "سطرًا واحدًا جديدًا";
    if (grammaticalCase === "gen") return "سطرٍ واحد جديد";
    return "سطر واحد جديد";
  }
  if (n === 2) return grammaticalCase === "nom" ? "سطران جديدان" : "سطرين جديدين";
  const lastTwo = n % 100;
  const number = toArabicNumber(n);
  if (lastTwo >= 3 && lastTwo <= 10) return `${number} أسطر جديدة`;
  if (lastTwo >= 11 && lastTwo <= 99) return `${number} سطرًا جديدًا`;
  return `${number} سطر جديد`;
}

const OCCURRENCES: ArabicForms = { one: "موضع واحد", two: "موضعان", few: "مواضع", many: "موضعًا" };

/** Places a root occurs in the Quran: "موضعان", "١٢ موضعًا" or "3 occurrences". */
export function formatOccurrences(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, OCCURRENCES);
  return n === 1 ? "1 occurrence" : `${formatEnNumber(n)} occurrences`;
}

const SURAHS: ArabicForms = { one: "سورة واحدة", two: "سورتان", few: "سور", many: "سورة" };
const AYAHS: ArabicForms = { one: "آية واحدة", two: "آيتان", few: "آيات", many: "آية" };
const CARDS: ArabicForms = { one: "بطاقة واحدة", two: "بطاقتان", few: "بطاقات", many: "بطاقة" };

export function formatSurahs(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, SURAHS);
  return n === 1 ? "1 surah" : `${formatEnNumber(n)} surahs`;
}

export function formatAyahs(n: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  if (language === "ar") return arabicCount(n, AYAHS, grammaticalCase);
  return n === 1 ? "1 ayah" : `${formatEnNumber(n)} ayahs`;
}

export function formatCards(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, CARDS);
  return n === 1 ? "1 card" : `${formatEnNumber(n)} cards`;
}

const REVIEWS: ArabicForms = { one: "مراجعة واحدة", two: "مراجعتان", few: "مراجعات", many: "مراجعة" };

/** Reviews on a day or in total, including zero: "0 reviews", "1 review", "٠ مراجعة", "مراجعتان". */
export function formatReviews(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, REVIEWS);
  return n === 1 ? "1 review" : `${formatEnNumber(n)} reviews`;
}

const RESULTS: ArabicForms = { one: "نتيجة واحدة", two: "نتيجتان", few: "نتائج", many: "نتيجة" };
const FORMS: ArabicForms = { one: "صيغة واحدة", two: "صيغتان", few: "صيغ", many: "صيغة" };

/** Search results: "1 result", "نتيجتان", "١٢ نتيجة". */
export function formatResults(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, RESULTS);
  return n === 1 ? "1 result" : `${formatEnNumber(n)} results`;
}

/** Word forms found for a root: "3 forms", "٣ صيغ". */
export function formatForms(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, FORMS);
  return n === 1 ? "1 form" : `${formatEnNumber(n)} forms`;
}

/** Places a root search found: "42 places", "٤٢ موضعًا". */
export function formatPlaces(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, OCCURRENCES);
  return n === 1 ? "1 place" : `${formatEnNumber(n)} places`;
}

const JUZ: ArabicForms = { one: "جزء واحد", two: "جزآن", few: "أجزاء", many: "جزءًا" };

/** Whole juz: "1 juz", "3 juz", "جزآن", "٣ أجزاء". */
export function formatJuz(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, JUZ);
  return `${formatEnNumber(n)} juz`;
}

const POINTS: ArabicForms = { one: "نقطة واحدة", two: "نقطتان", few: "نقاط", many: "نقطة" };
const NOTES: ArabicForms = { one: "ملاحظة واحدة", two: "ملاحظتان", few: "ملاحظات", many: "ملاحظة" };

export function formatNotes(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, NOTES);
  return n === 1 ? "1 note" : `${formatEnNumber(n)} notes`;
}

/** Board points: "1 point", "12 points", "نقطتان", "١٢ نقطة". */
export function formatPoints(n: number, language: Language): string {
  if (language === "ar") return arabicCount(n, POINTS);
  return n === 1 ? "1 point" : `${formatEnNumber(n)} points`;
}

const ARABIC_ORDINALS = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع"] as const;

/**
 * {{dayOrd}} (engagement 8.0): the day of a week as an ordinal word in Arabic for 1 to 7 (اليوم
 * الرابع), and the plain number in English ("Day 4"). Outside 1 to 7 Arabic uses the number.
 */
export function formatOrdinalDay(n: number, language: Language): string {
  if (language === "en") return formatEnNumber(n);
  return Number.isInteger(n) && n >= 1 && n <= 7 ? ARABIC_ORDINALS[n - 1] : toArabicNumber(n);
}

/**
 * Hijri month names, 1 Muharram to 12 Dhul-Hijjah. The two ذو months change in the genitive (ذي
 * القعدة, ذي الحجة); the others are written the same in every case.
 */
const HIJRI_MONTHS: readonly Readonly<{ en: string; ar: string; arGen?: string }>[] = [
  { en: "Muharram", ar: "محرم" },
  { en: "Safar", ar: "صفر" },
  { en: "Rabi al-Awwal", ar: "ربيع الأول" },
  { en: "Rabi al-Thani", ar: "ربيع الآخر" },
  { en: "Jumada al-Ula", ar: "جمادى الأولى" },
  { en: "Jumada al-Akhirah", ar: "جمادى الآخرة" },
  { en: "Rajab", ar: "رجب" },
  { en: "Sha'ban", ar: "شعبان" },
  { en: "Ramadan", ar: "رمضان" },
  { en: "Shawwal", ar: "شوال" },
  { en: "Dhul-Qadah", ar: "ذو القعدة", arGen: "ذي القعدة" },
  { en: "Dhul-Hijjah", ar: "ذو الحجة", arGen: "ذي الحجة" },
];

/** {{month}} and {{month:gen}} (engagement 8.0): a Hijri month, 1 to 12, by name. */
export function formatHijriMonth(month: number, language: Language, grammaticalCase: GrammaticalCase = "nom"): string {
  const entry = HIJRI_MONTHS[month - 1];
  if (!entry) throw new RangeError(`No Hijri month ${month}`);
  if (language === "en") return entry.en;
  return grammaticalCase === "gen" ? (entry.arGen ?? entry.ar) : entry.ar;
}

/**
 * {{surahList}} and other lists (engagement 8.0): English commas and "and" before the last ("al-Mulk,
 * al-Qalam and al-Haqqah"); Arabic joins with ، and puts و on every item after the first (الملك،
 * والقلم، والحاقة).
 */
export function formatList(items: readonly string[], language: Language): string {
  if (items.length === 0) return "";
  if (language === "ar") return items.map((item, index) => (index === 0 ? item : `و${item}`)).join("، ");
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Engagement 8.0 tatweel join: a template's بـ, لـ or كـ directly before a value drops the tatweel
 * when the value starts with an Arabic letter (بصفحة واحدة) and keeps it before digits or anything
 * else (بـ٥ دقائق). `prefix` is the template text before the value.
 */
export function joinArabicPrefix(prefix: string, value: string): string {
  if (!/(^|[\s\u00A0«(وف])[بلك]ـ$/.test(prefix)) return prefix + value;
  return /^[\u0621-\u064A]/.test(value) ? prefix.slice(0, -1) + value : prefix + value;
}

/** Counted nouns a template can name as `{{n|minutes}}` (interpolate), with their formatters. */
const COUNTED: Readonly<Record<string, (n: number, language: Language, grammaticalCase?: GrammaticalCase) => string>> =
  {
    days: formatDays,
    minutes: formatMinutes,
    seconds: formatSeconds,
    weeks: formatWeeks,
    pages: formatPages,
    lines: formatLines,
  };

const ARABIC_INDIC = /[\u0660-\u0669]/g;

/**
 * A count as a number from what a caller passed to a template: a number, or digits in either script
 * with thousands separators ("1,234", "١٬٢٣٤", "٦"). Null when it is not a finite number.
 */
function parseCount(value: string | number): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const latin = value
    .trim()
    .replace(ARABIC_INDIC, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[,\u066c]/g, "")
    .replace(/\u066b/g, ".");
  if (!/^\d+(\.\d+)?$/.test(latin)) return null;
  return Number(latin);
}

/**
 * `{{n|minutes}}` or `{{n|minutes:gen}}` in a template: the count with its noun in the form the
 * number takes, so Arabic reads دقيقة واحدة، دقيقتان، ٦ دقائق، ١١ دقيقة، ١٠٠ دقيقة for every n.
 * Null for an unknown noun or a value that is not a count.
 */
export function formatCounted(
  value: string | number,
  noun: string,
  language: Language,
  grammaticalCase: GrammaticalCase = "nom",
): string | null {
  const format = COUNTED[noun];
  const n = parseCount(value);
  if (!format || n === null) return null;
  return format(n, language, grammaticalCase);
}
