import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";

export function portionLabel(
  { page, fromLine, toLine }: { page: number; fromLine: number; toLine: number },
  language: "ar" | "en",
  s: UIStrings,
) {
  const from = formatNumber(fromLine, language);
  const lines =
    fromLine === toLine
      ? interpolate(s.hifzMemorizeLine, { n: from })
      : interpolate(s.hifzMemorizeLines, { from, to: formatNumber(toLine, language) });
  // Beside Arabic-Indic digits a middle dot looks like a zero.
  return [interpolate(s.hifzPageN, { n: formatNumber(page, language) }), lines].join(language === "ar" ? "، " : " · ");
}
