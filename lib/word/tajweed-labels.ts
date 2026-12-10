import { qpcV4TajweedPaletteColor } from "@/lib/fonts/loader";
import type { TajweedRow } from "./queries";

export type TajweedRuleInfo = {
  arabic: string;
  english: string;
  color: string;
  description: string;
};

const QPC_V4_TAJWEED_RULE_COLOR_INDEX: Record<string, number> = {
  ghunnah: 6,
  ikhfaa: 6,
  ikhfa: 6,
  idghaam_ghunnah: 6,
  idghaam_shafawi: 6,
  ikhfaa_shafawi: 6,
  ikhfa_shafawi: 6,
  iqlab: 6,
  idghaam_no_ghunnah: 7,
  idghaam_mutamaathilayn: 7,
  idghaam_mutaqaaribayn: 7,
  idghaam_mutaqaribayn: 7,
  idghaam_mutajaanisayn: 7,
  idghaam_mutajanisayn: 7,
  hamzat_wasl: 7,
  lam_shamsiyyah: 7,
  silent: 7,
  qalqalah: 8,
  madd_6: 3,
  madd_246: 4,
  madd_2: 5,
  madd_munfasil: 9,
  madd_muttasil: 9,
  lpieces_spieces: 11,
};

function getTajweedRuleColor(ruleId: string, theme: string): string {
  return qpcV4TajweedPaletteColor(theme, QPC_V4_TAJWEED_RULE_COLOR_INDEX[ruleId] ?? 1);
}

const TAJWEED_RULE_SPECS: Record<string, readonly [arabic: string, english: string, description: string]> = {
  ghunnah: ["غنّة", "Ghunnah", "Nasal sound held for two counts"],
  ikhfaa: ["إخفاء", "Ikhfa", "Hiding of noon sakinah/tanween before specific letters"],
  idghaam_ghunnah: ["إدغام بغنّة", "Idgham with Ghunnah", "Merging with nasal sound into ي ن م و"],
  idghaam_no_ghunnah: ["إدغام بلا غنّة", "Idgham without Ghunnah", "Merging without nasal sound into ل ر"],
  iqlab: ["إقلاب", "Iqlab", "Changing noon sakinah/tanween to meem before ب"],
  qalqalah: ["قلقلة", "Qalqalah", "Echoing sound on sukoon letters ق ط ب ج د"],
  madd_2: ["مد طبيعي", "Natural Madd", "Natural prolongation of 2 counts"],
  madd_6: ["مد لازم", "Obligatory Madd", "Obligatory prolongation of 6 counts"],
  madd_246: ["مد جائز", "Permissible Madd", "Permissible prolongation of 2, 4, or 6 counts"],
  madd_munfasil: ["مد منفصل", "Separated Madd", "Prolongation when hamza is in the next word"],
  madd_muttasil: ["مد متصل", "Connected Madd", "Obligatory prolongation when hamza follows in same word"],
  ikhfaa_shafawi: ["إخفاء شفوي", "Ikhfa Shafawi", "Hiding of meem sakinah before ب"],
  idghaam_shafawi: ["إدغام شفوي", "Idgham Shafawi", "Merging of meem sakinah into meem"],
  idghaam_mutamaathilayn: ["إدغام متماثلين", "Idgham Mutamaathilayn", "Merging of two identical letters"],
  idghaam_mutaqaaribayn: ["إدغام متقاربين", "Idgham Mutaqaaribayn", "Merging of two similar-sounding letters"],
  idghaam_mutaqaribayn: ["إدغام متقاربين", "Idgham Mutaqaribayn", "Merging of two similar-sounding letters"],
  idghaam_mutajaanisayn: ["إدغام متجانسين", "Idgham Mutajaanisayn", "Merging of letters sharing the same articulation point"],
  idghaam_mutajanisayn: ["إدغام متجانسين", "Idgham Mutajanisayn", "Merging of letters sharing the same articulation point"],
  hamzat_wasl: ["همزة وصل", "Hamzat Al-Wasl", "Connecting hamza that is silent when preceded by another word"],
  lam_shamsiyyah: ["اللام الشمسية", "Lam Shamsiyyah", "Sun letter assimilation — the lam of al- is silent before sun letters"],
  lpieces_spieces: ["حروف مقطّعة", "Disconnected Letters", "Letters at the beginning of some surahs"],
  silent: ["حرف ساكن", "Silent", "Silent letter not pronounced"],
};
const TAJWEED_ALIASES: Record<string, string> = { ikhfa: "ikhfaa", ikhfa_shafawi: "ikhfaa_shafawi" };

/**
 * Get tajweed rule info by rule ID.
 * Returns a fallback if the rule is unknown.
 */
export function getTajweedRule(ruleId: string, theme = "white"): TajweedRuleInfo {
  const spec = TAJWEED_RULE_SPECS[TAJWEED_ALIASES[ruleId] ?? ruleId];
  return {
    arabic: spec ? spec[0] : ruleId,
    english: spec ? spec[1] : ruleId,
    color: getTajweedRuleColor(ruleId, theme),
    description: spec ? spec[2] : "",
  };
}

function buildWordBoundaries(text: string): [number, number][] {
  const boundaries: [number, number][] = [];
  let pos = 0;
  for (const word of text.split(" ")) {
    if (word.length > 0) boundaries.push([pos, pos + word.length - 1]);
    pos += word.length + 1;
  }
  return boundaries;
}

/** Map tajweed annotations to a 1-indexed word position in text_uthmani. */
export function mapTajweedToWord(
  textUthmani: string,
  annotations: TajweedRow[],
  wordPos: number,
): TajweedRow[] {
  const boundaries = buildWordBoundaries(textUthmani);
  const wordIndex = wordPos - 1;
  if (wordIndex < 0 || wordIndex >= boundaries.length) return [];
  const [wordStart, wordEnd] = boundaries[wordIndex];
  return annotations.filter((a) => a.start_offset <= wordEnd && a.end_offset >= wordStart);
}
