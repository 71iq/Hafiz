import { normalizeArabicCore, normalizeArabicWord } from "../arabic";

/**
 * Common Latin transliterations, indexed by surah number - 1. The local database stores the
 * English meaning ("The Cave") in surahs.name_english, but people usually type the transliterated
 * name ("Kahf", "Yaseen"), so surah filters match against both.
 */
const SURAH_TRANSLITERATIONS: readonly string[] = [
  "Al-Fatiha", "Al-Baqara", "Aal-Imran", "An-Nisaa", "Al-Maida", "Al-Anam", "Al-Araf", "Al-Anfal",
  "At-Tawba", "Yunus", "Hud", "Yusuf", "Ar-Rad", "Ibrahim", "Al-Hijr", "An-Nahl", "Al-Israa",
  "Al-Kahf", "Maryam", "Ta-Ha", "Al-Anbiya", "Al-Hajj", "Al-Muminun", "An-Nur", "Al-Furqan",
  "Ash-Shuara", "An-Naml", "Al-Qasas", "Al-Ankabut", "Ar-Rum", "Luqman", "As-Sajda", "Al-Ahzab",
  "Saba", "Fatir", "Yasin", "As-Saffat", "Sad", "Az-Zumar", "Ghafir", "Fussilat", "Ash-Shura",
  "Az-Zukhruf", "Ad-Dukhan", "Al-Jathiya", "Al-Ahqaf", "Muhammad", "Al-Fath", "Al-Hujurat", "Qaf",
  "Adh-Dhariyat", "At-Tur", "An-Najm", "Al-Qamar", "Ar-Rahman", "Al-Waqia", "Al-Hadid",
  "Al-Mujadila", "Al-Hashr", "Al-Mumtahana", "As-Saff", "Al-Jumua", "Al-Munafiqun", "At-Taghabun",
  "At-Talaq", "At-Tahrim", "Al-Mulk", "Al-Qalam", "Al-Haqqa", "Al-Maarij", "Nuh", "Al-Jinn",
  "Al-Muzzammil", "Al-Muddaththir", "Al-Qiyama", "Al-Insan", "Al-Mursalat", "An-Naba", "An-Naziat",
  "Abasa", "At-Takwir", "Al-Infitar", "Al-Mutaffifin", "Al-Inshiqaq", "Al-Buruj", "At-Tariq",
  "Al-Ala", "Al-Ghashiya", "Al-Fajr", "Al-Balad", "Ash-Shams", "Al-Layl", "Ad-Duha", "Ash-Sharh",
  "At-Tin", "Al-Alaq", "Al-Qadr", "Al-Bayyina", "Az-Zalzala", "Al-Adiyat", "Al-Qaria",
  "At-Takathur", "Al-Asr", "Al-Humaza", "Al-Fil", "Quraysh", "Al-Maun", "Al-Kawthar",
  "Al-Kafirun", "An-Nasr", "Al-Masad", "Al-Ikhlas", "Al-Falaq", "An-Nas",
];

export function surahTransliteration(surahNumber: number): string | null {
  return SURAH_TRANSLITERATIONS[surahNumber - 1] ?? null;
}

const FOLD_CACHE = new Map<string, string>();
const FOLD_NO_ARTICLE_CACHE = new Map<string, string>();
const ARABIC_SURAH_CACHE = new Map<string, string>();
const ARABIC_SURAH_FOLDED_CACHE = new Map<string, string>();
const MAX_SURAH_CACHE = 512;

function cachedString(cache: Map<string, string>, key: string, compute: (k: string) => string): string {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (cache.size >= MAX_SURAH_CACHE) cache.clear();
  const value = compute(key);
  cache.set(key, value);
  return value;
}

/** Folds spelling variants so "Yaseen", "Ya-Sin" and "yasin" compare equal. */
function foldLatin(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/(ee|ii)/g, "i")
    .replace(/(oo|uu|ou)/g, "u")
    .replace(/aa/g, "a")
    .replace(/aw/g, "au")
    .replace(/dh/g, "z")
    .replace(/([a-z])\1/g, "$1")
    .replace(/(.{4,})h$/, "$1");
}

/** Drops a leading Arabic article ("Al-", "An-", "Ash-"...) from a transliteration. */
function withoutArticle(name: string): string {
  return name.replace(/^(aal|a[lnrstdz]|ash|adh)[-\s]/i, "");
}

const FOLDED_TRANSLITERATIONS: readonly string[] = SURAH_TRANSLITERATIONS.map(foldLatin);
const FOLDED_TRANSLITERATIONS_NO_ARTICLE: readonly string[] = SURAH_TRANSLITERATIONS.map((name) =>
  foldLatin(withoutArticle(name)),
);

function cachedFoldLatin(text: string): string {
  return cachedString(FOLD_CACHE, text, foldLatin);
}

function cachedFoldLatinNoArticle(text: string): string {
  return cachedString(FOLD_NO_ARTICLE_CACHE, text, (s) => foldLatin(withoutArticle(s)));
}

export type SurahSearchFields = {
  number: number;
  name_arabic: string;
  name_english: string;
};

const ARABIC_DIGIT_RE = /[٠-٩]/g;
const DIGITS_ONLY_RE = /^\d+$/;
const HAS_ARABIC_RE = /[\u0600-\u06FF]/;

function toAsciiDigits(text: string): string {
  let hasArabicDigit = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x0660 && code <= 0x0669) {
      hasArabicDigit = true;
      break;
    }
  }
  if (!hasArabicDigit) return text;
  return text.replace(ARABIC_DIGIT_RE, (d) => String(d.charCodeAt(0) - 0x0660));
}

/** Shared surah filter: number prefix, Arabic name, English meaning or transliteration. */
export function matchesSurahQuery(surah: SurahSearchFields, rawQuery: string): boolean {
  const query = rawQuery.trim();
  if (!query) return true;

  const digits = toAsciiDigits(query);
  if (DIGITS_ONLY_RE.test(digits)) return String(surah.number).startsWith(digits);

  const arabicQuery = normalizeArabicWord(query);
  if (arabicQuery) {
    const name = cachedString(ARABIC_SURAH_CACHE, surah.name_arabic, normalizeArabicWord);
    if (name.includes(arabicQuery)) return true;
    const core = normalizeArabicCore(query);
    return core.length > 0 && name.includes(core);
  }

  const latinQuery = cachedFoldLatinNoArticle(query);
  if (!latinQuery) return false;
  const idx = surah.number - 1;
  if (idx >= 0 && idx < FOLDED_TRANSLITERATIONS.length) {
    if (FOLDED_TRANSLITERATIONS[idx].includes(latinQuery) || FOLDED_TRANSLITERATIONS_NO_ARTICLE[idx].includes(latinQuery)) {
      return true;
    }
  }
  return Boolean(surah.name_english && cachedFoldLatin(surah.name_english).includes(latinQuery));
}

function foldArabicSurahName(text: string): string {
  return normalizeArabicWord(text.replace(/^\s*سورة\s+/u, ""));
}

type SurahAliasIndex = Readonly<{
  arabic: ReadonlyMap<string, readonly number[]>;
  latin: ReadonlyMap<string, readonly number[]>;
}>;

const aliasIndexBySurahs = new WeakMap<readonly SurahSearchFields[], SurahAliasIndex>();

function addAlias(map: Map<string, number[]>, key: string, surahNumber: number): void {
  if (!key) return;
  let list = map.get(key);
  if (!list) {
    list = [surahNumber];
    map.set(key, list);
  } else if (list[list.length - 1] !== surahNumber) {
    list.push(surahNumber);
  }
}

function getSurahAliasIndex(surahs: readonly SurahSearchFields[]): SurahAliasIndex {
  let index = aliasIndexBySurahs.get(surahs);
  if (index) return index;
  const arabic = new Map<string, number[]>();
  const latin = new Map<string, number[]>();
  for (let i = 0; i < surahs.length; i += 1) {
    const surah = surahs[i];
    const arKey = cachedString(ARABIC_SURAH_FOLDED_CACHE, surah.name_arabic, foldArabicSurahName);
    addAlias(arabic, arKey, surah.number);
    const idx = surah.number - 1;
    if (idx >= 0 && idx < FOLDED_TRANSLITERATIONS_NO_ARTICLE.length) {
      addAlias(latin, FOLDED_TRANSLITERATIONS_NO_ARTICLE[idx], surah.number);
    }
    if (surah.name_english) {
      addAlias(latin, cachedFoldLatinNoArticle(surah.name_english), surah.number);
    }
  }
  index = { arabic, latin };
  aliasIndexBySurahs.set(surahs, index);
  return index;
}

const SURAH_PREFIX_RE = /^(surah|sura|surat)\s+/i;

/**
 * Exact alias matching for the shared reference parser (C06): the full English meaning, the
 * transliteration with or without its article, or the Arabic name with or without "سورة". Returns
 * every matching surah number so callers can offer choices when a name is ambiguous.
 */
export function exactSurahAliasMatches(surahs: readonly SurahSearchFields[], rawQuery: string): number[] {
  if (surahs.length === 0) return [];
  const query = rawQuery.trim().replace(SURAH_PREFIX_RE, "");
  if (!query) return [];
  const index = getSurahAliasIndex(surahs);
  if (HAS_ARABIC_RE.test(query)) {
    const arabicQuery = foldArabicSurahName(query);
    if (!arabicQuery) return [];
    const hit = index.arabic.get(arabicQuery);
    return hit ? hit.slice() : [];
  }
  const latinQuery = cachedFoldLatinNoArticle(query);
  if (!latinQuery) return [];
  const hit = index.latin.get(latinQuery);
  return hit ? hit.slice() : [];
}
