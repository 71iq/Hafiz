import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { KNOWN_WORDS_AT_LEVEL } from "@/lib/meanings/level-check";

/** A level in plain words (SPEC 3.6): "You know the commonest 400 words", or the start for level 0. */
export function meaningsLevelText(level: number, s: UIStrings, language: "en" | "ar"): string {
  const words = KNOWN_WORDS_AT_LEVEL[level] ?? 0;
  return words === 0
    ? s.meaningsLevelStart
    : interpolate(s.meaningsLevelKnown, { words: formatNumber(words, language) });
}
