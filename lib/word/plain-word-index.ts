/** A vocative the plain text writes apart from the next word and the Uthmani text joins to it ("يا أيها", "يَٰٓأَيُّهَا"). */
const JOINED_VOCATIVES: ReadonlySet<string> = new Set(["يا", "ويا", "فيا", "ها"]);

/** Longer joins, by ayah: [first plain word, plain words in the one Uthmani word]. */
const JOINED_SPANS: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  "20:94": [[1, 3]], // "يا ابن أم", "يَبْنَؤُمَّ"
  "72:16": [[0, 2]], // "وأن لو", "وَأَلَّوِ"
};

/**
 * For each plain word of an ayah (normalizeArabicWords of `text_clean`, which `text_search` also
 * splits into), the index of the Uthmani word (splitQuranWords) that holds it. The two texts count
 * alike except in 363 ayat, where a vocative and the word after it are one Uthmani word, and in the
 * two JOINED_SPANS ayat. tests/unit/smart-deck-similar-prompt.test.ts checks every ayah.
 */
export function uthmaniIndexOfPlainWords(plainWords: readonly string[], surah?: number, ayah?: number): number[] {
  const spans = surah !== undefined && ayah !== undefined ? (JOINED_SPANS[`${surah}:${ayah}`] ?? []) : [];
  const index: number[] = [];
  let uthmani = 0;
  for (let plain = 0; plain < plainWords.length; uthmani++) {
    const span = spans.find(([start]) => start === plain);
    const joined = span ? span[1] : JOINED_VOCATIVES.has(plainWords[plain]) && plain + 1 < plainWords.length ? 2 : 1;
    for (let k = 0; k < joined && plain < plainWords.length; k++, plain++) index.push(uthmani);
  }
  return index;
}
