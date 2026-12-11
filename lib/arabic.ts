const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

/** True when `code` is an Arabic tashkeel/diacritic mark or tatweel ignored by search and normalization. */
export function isArabicDiacriticCode(code: number): boolean {
  if (code < 0x0640 || code > 0x06ed) return false;
  return (
    code === 0x0640 ||
    (code >= 0x064b && code <= 0x065f) ||
    code === 0x0670 ||
    (code >= 0x06d6 && code <= 0x06dc) ||
    (code >= 0x06df && code <= 0x06e4) ||
    code === 0x06e7 ||
    code === 0x06e8 ||
    (code >= 0x06ea && code <= 0x06ed)
  );
}

/** Convert a number to Eastern Arabic-Indic numerals (٠١٢…٩) */
export function toArabicNumber(num: number): string {
  if (Number.isInteger(num) && num >= 0) {
    if (num < 10) return ARABIC_DIGITS[num];
    if (num < 100) return ARABIC_DIGITS[(num / 10) | 0] + ARABIC_DIGITS[num % 10];
    if (num < 1000) {
      return ARABIC_DIGITS[(num / 100) | 0] + ARABIC_DIGITS[((num / 10) | 0) % 10] + ARABIC_DIGITS[num % 10];
    }
  }
  const str = String(num);
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out += code >= 48 && code <= 57 ? ARABIC_DIGITS[code - 48] : str[i];
  }
  return out;
}

/** "17:105" in English, "١٧:١٠٥" in Arabic, matching the digits the reader shows. */
export function formatAyahRef(isRTL: boolean, ...parts: number[]): string {
  const len = parts.length;
  if (len === 2) {
    return isRTL
      ? `${toArabicNumber(parts[0])}:${toArabicNumber(parts[1])}`
      : `${parts[0]}:${parts[1]}`;
  }
  if (len === 3) {
    return isRTL
      ? `${toArabicNumber(parts[0])}:${toArabicNumber(parts[1])}:${toArabicNumber(parts[2])}`
      : `${parts[0]}:${parts[1]}:${parts[2]}`;
  }
  let out = "";
  for (let i = 0; i < len; i++) {
    if (i > 0) out += ":";
    out += isRTL ? toArabicNumber(parts[i]) : String(parts[i]);
  }
  return out;
}

/** Drops tashkeel and tatweel only, as Home search does, so "الرَّحْمَٰن" matches "الرحمن". */
export function stripArabicDiacritics(text: string): string {
  const len = text.length;
  let out = "";
  let runStart = 0;
  let changed = false;
  for (let i = 0; i < len; i++) {
    if (isArabicDiacriticCode(text.charCodeAt(i))) {
      if (i > runStart) out += text.slice(runStart, i);
      runStart = i + 1;
      changed = true;
    }
  }
  if (!changed) return text;
  return runStart < len ? out + text.slice(runStart) : out;
}

export function normalizeArabicWord(text: string | null | undefined): string {
  if (!text) return "";
  const str = typeof text === "string" ? text : String(text);
  const len = str.length;
  let out = "";
  let runStart = 0;
  for (let i = 0; i < len; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x0600 || code > 0x06ff || isArabicDiacriticCode(code)) {
      if (i > runStart) out += str.slice(runStart, i);
      runStart = i + 1;
      continue;
    }
    let mapped: string | null = null;
    if (code === 0x0671 || code === 0x0623 || code === 0x0625 || code === 0x0622) mapped = "ا";
    else if (code === 0x0624) mapped = "و";
    else if (code === 0x0626 || code === 0x0649) mapped = "ي";
    else if (code === 0x0629) mapped = "ه";
    if (mapped !== null) {
      if (i > runStart) out += str.slice(runStart, i);
      out += mapped;
      runStart = i + 1;
    }
  }
  if (runStart === 0) return str;
  return runStart < len ? out + str.slice(runStart) : out;
}

export function normalizeArabicCore(text: string | null | undefined): string {
  const normalized = normalizeArabicWord(text);
  const len = normalized.length;
  let start = 0;
  while (len - start > 3) {
    const code = normalized.charCodeAt(start);
    if (code === 0x0648 || code === 0x0641 || code === 0x0628 || code === 0x0643 || code === 0x0633) {
      start += 1;
    } else {
      break;
    }
  }
  while (len - start > 3 && normalized.charCodeAt(start) === 0x0644 && normalized.charCodeAt(start + 1) === 0x0644) {
    start += 1;
  }
  if (len - start > 3 && normalized.charCodeAt(start) === 0x0627 && normalized.charCodeAt(start + 1) === 0x0644) {
    start += 2;
  }
  return start > 0 ? normalized.slice(start) : normalized;
}
