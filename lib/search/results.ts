export type TextResult = {
  surah: number;
  ayah: number;
  text_uthmani: string;
  text_search?: string;
  text_en: string | null;
  name_arabic: string;
  name_english: string;
  /** The ayah's canonical Mushaf page; older fixtures may omit it. */
  v2_page?: number | null;
};

export type RootOccurrence = {
  surah: number;
  ayah: number;
  word_pos: number;
  text_qcf2?: string;
  word_text: string;
  root: string;
  lemma: string;
  text_uthmani: string;
  name_arabic: string;
  name_english: string;
};

export type LemmaGroup = {
  lemma: string;
  occurrences: RootOccurrence[];
};

export function groupRootResults(rows: readonly RootOccurrence[]): LemmaGroup[] {
  const lemmaMap = new Map<string, RootOccurrence[]>();
  for (const row of rows) {
    const key = row.lemma || row.word_text;
    const occurrences = lemmaMap.get(key);
    if (occurrences) occurrences.push(row);
    else lemmaMap.set(key, [row]);
  }

  const groups: LemmaGroup[] = [];
  for (const [lemma, occurrences] of lemmaMap) {
    groups.push({ lemma, occurrences });
  }
  groups.sort((a, b) => b.occurrences.length - a.occurrences.length);
  return groups;
}

/** SQL orders each form by verse and word position. Page the verses, count the words. */
export function rootVerses(occurrences: readonly RootOccurrence[]) {
  const verses: { first: RootOccurrence; positions: number[] }[] = [];
  for (const row of occurrences) {
    const last = verses.at(-1);
    if (last && last.first.surah === row.surah && last.first.ayah === row.ayah) {
      last.positions.push(row.word_pos);
    } else {
      verses.push({ first: row, positions: [row.word_pos] });
    }
  }
  return verses;
}

export function groupTextResults(textResults: readonly TextResult[]) {
  const groups: { surah: number; nameArabic: string; nameEnglish: string; results: TextResult[] }[] = [];
  let currentSurah = -1;

  for (const r of textResults) {
    if (r.surah !== currentSurah) {
      currentSurah = r.surah;
      groups.push({
        surah: r.surah,
        nameArabic: r.name_arabic,
        nameEnglish: r.name_english,
        results: [],
      });
    }
    groups[groups.length - 1].results.push(r);
  }

  return groups;
}
