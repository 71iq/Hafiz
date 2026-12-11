type RelativeTimeUnit = "minute" | "hour" | "day";

const EN_FALLBACK_SUFFIX: Record<RelativeTimeUnit, string> = {
  minute: "m",
  hour: "h",
  day: "d",
};

const AR_FALLBACK_SUFFIX: Record<RelativeTimeUnit, string> = {
  minute: "د",
  hour: "س",
  day: "ي",
};

export function formatRelativeTime(dateStr: string, justNowLabel: string, locale: string, now = Date.now()): string {
  const then = new Date(dateStr).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Math.floor((now - then) / 1000);

  if (diff < 60) return justNowLabel;
  if (diff < 3600) return formatRelative(-Math.floor(diff / 60), "minute", locale);
  if (diff < 86400) return formatRelative(-Math.floor(diff / 3600), "hour", locale);
  if (diff < 604800) return formatRelative(-Math.floor(diff / 86400), "day", locale);
  return new Date(dateStr).toLocaleDateString(locale);
}

const MAX_RTF_CACHE = 8;
const rtfCache = new Map<string, Intl.RelativeTimeFormat | null>();

function formatRelative(value: number, unit: RelativeTimeUnit, locale: string): string {
  let formatter = rtfCache.get(locale);
  if (formatter === undefined) {
    try {
      formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
    } catch {
      formatter = null;
    }
    if (rtfCache.size >= MAX_RTF_CACHE) {
      const oldest = rtfCache.keys().next().value;
      if (oldest !== undefined) rtfCache.delete(oldest);
    }
    rtfCache.set(locale, formatter);
  }
  if (formatter) {
    try {
      return formatter.format(value, unit);
    } catch {
      // Fall through to suffix fallback.
    }
  }
  const suffixes = locale === "ar" ? AR_FALLBACK_SUFFIX : EN_FALLBACK_SUFFIX;
  return `${Math.abs(value)}${suffixes[unit]}`;
}
