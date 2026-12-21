// cpfair/quran-tajweed indexes Tanzil Uthmani 1.0.2 (2017), not our display string.
// Derive only the source word boundaries. Never transform what a reader sees or copies.
// Source and full-corpus check: scripts/verify-tajweed-offsets.mjs.
export function tajweedWordSpans(surah: number, ayah: number, text: string): [number, number][] {
  // The source counts a four-word opening plus its separator. Two openings have an extra shadda.
  const hasOpening = ayah === 1 && surah !== 1 && surah !== 9;
  let offset = hasOpening ? (surah === 95 || surah === 97 ? 40 : 39) : 0;
  const words = text.trim().split(/\s+/);
  return words.map((word, index) => {
    // The 2017 text joins these two words in 2:181, 8:6 and 13:37.
    if (
      word === "مَا" &&
      words[index - 1] === "بَعْدَ" &&
      ((surah === 2 && ayah === 181) || (surah === 8 && ayah === 6) || (surah === 13 && ayah === 37))
    )
      offset--;
    const start = offset;
    // A hamza or small letter can occupy two code points here but one in that edition.
    const shorter = /لّ?[َِْ]ـَٔا|ـ[ۧۥۨ]/u.test(word);
    const longer = surah === 12 && (ayah === 39 || ayah === 41) && index === 0;
    const end = start + Array.from(word).length + Number(longer) - Number(shorter);
    offset = end + 1;
    return [start, end];
  });
}
