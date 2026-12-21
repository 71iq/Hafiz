// Public references, roots, English glosses, personal meanings and cards keep reader word
// numbers. Only translate a lookup into the bundled MASAQ-derived tables at the read boundary.

// MASAQ uses one record for these pairs and renumbers all following words.
const JOINED: Readonly<Record<string, number>> = {
  "3:75": 19,
  "3:112": 4,
  "5:13": 17,
  "5:24": 7,
  "5:96": 13,
  "5:117": 16,
  "11:107": 3,
  "16:109": 1,
  "23:44": 5,
};
// Other joined pairs leave a vacant slot instead. 20:94:3 has no corresponding
// morphology record, so don't borrow the preceding vocative or shift the next word.
const GAPS: Readonly<Record<string, readonly number[]>> = {
  "2:144": [16],
  "2:148": [8],
  "2:150": [10],
  "4:91": [9],
  "15:7": [2],
  "19:31": [4, 10],
  "26:92": [4],
  "57:4": [31],
};

export function grammarPosition(surah: number, ayah: number, pos: number): number {
  // The call and the noun in 7:61 are separate rows. The noun owns the lexical lookup.
  if (surah === 7 && ayah === 61 && pos >= 2) return pos + 1;
  const key = surah + ":" + ayah;
  if (pos > JOINED[key] || GAPS[key]?.includes(pos)) return pos - 1;
  return pos;
}

// Additional mismatches in the imported Arabic glosses. Each pair is [stored position,
// verified reader position]. Zero withholds an unmatched or conflicting source entry.
// No fuzzy matching at runtime and no changes to a user's own gloss at either position.
const GLOSS_LOCATIONS: Readonly<Record<string, readonly [number, number]>> = {
  "2:139": [8, 9],
  "2:214": [4, 10],
  "2:246": [1, 4],
  "2:249": [42, 0],
  "3:160": [6, 8],
  "3:164": [8, 15],
  "4:60": [1, 0],
  "4:83": [4, 5],
  "4:142": [9, 12],
  "4:144": [9, 11],
  "5:110": [11, 13],
  "7:173": [8, 12],
  "9:47": [6, 7],
  "9:99": [19, 20],
  "10:35": [16, 17],
  "11:88": [24, 25],
  "12:36": [7, 8],
  "17:59": [6, 10],
  "18:70": [2, 0],
  "28:55": [7, 8],
  "37:11": [2, 9],
  "37:103": [1, 2],
  "39:33": [3, 4],
  "42:15": [15, 0],
  "43:3": [1, 3],
  "43:37": [1, 2],
  "46:3": [12, 14],
  "57:29": [10, 13],
  "71:24": [7, 8],
  "88:21": [1, 4],
  "92:15": [3, 4],
};

export function meaningPosition(surah: number, ayah: number, pos: number): number | null {
  const correction = GLOSS_LOCATIONS[surah + ":" + ayah];
  if (correction) {
    if (pos === correction[0]) return null;
    if (pos > 0 && pos === correction[1]) return correction[0];
  }
  if (surah === 20 && ayah === 94 && pos === 3) return 4; // The gloss for "لا تأخذ" covers both words.
  return grammarPosition(surah, ayah, pos);
}
