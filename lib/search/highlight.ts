/**
 * Display-only match highlighting and snippets for Search results. Ranges index the original
 * Unicode string, so highlighted pieces are slices of the stored text: nothing is rewritten,
 * normalized or reordered, and word positions are untouched.
 */

import { isArabicDiacriticCode, stripArabicDiacritics } from "@/lib/arabic";
import { mushafWordTexts } from "@/lib/mushaf/glyph-words";
import type { RootOccurrence } from "@/lib/search/results";
import { uthmaniIndexOfPlainWords } from "@/lib/word/plain-word-index";
import { setFifo } from "@/lib/bounded-cache";

export type HighlightSegment = { text: string; highlight: boolean };
export type MatchRange = readonly [start: number, end: number];

/** The diacritics (and tatweel) Search ignores. */
export function stripSearchDiacritics(text: string): string {
  return stripArabicDiacritics(text);
}

type StrippedIndex = Readonly<{
  stripped: string;
  positions: Int32Array | null;
}>;

const MAX_STRIPPED_CACHE = 128;
const strippedIndexCache = new Map<string, StrippedIndex>();

function getStrippedIndex(original: string): StrippedIndex {
  const hit = strippedIndexCache.get(original);
  if (hit) return hit;

  const len = original.length;
  let stripped = "";
  let runStart = 0;
  let positions: Int32Array | null = null;
  let outLen = 0;

  for (let i = 0; i < len; i += 1) {
    if (isArabicDiacriticCode(original.charCodeAt(i))) {
      if (positions === null) {
        positions = new Int32Array(len);
        for (let k = 0; k < i; k += 1) positions[k] = k;
        outLen = i;
      }
      if (i > runStart) stripped += original.slice(runStart, i);
      runStart = i + 1;
      continue;
    }
    if (positions !== null) positions[outLen++] = i;
  }

  let entry: StrippedIndex;
  if (positions === null) {
    entry = { stripped: original, positions: null };
  } else {
    if (runStart < len) stripped += original.slice(runStart);
    entry = { stripped, positions: positions.subarray(0, outLen) };
  }
  setFifo(strippedIndexCache, original, entry, MAX_STRIPPED_CACHE);
  return entry;
}

/**
 * Every non-overlapping match of `term` in `original`, ignoring Arabic diacritics on both sides.
 * A match keeps the marks that follow its last letter, so the highlight covers whole letters.
 */
export function arabicMatchRanges(
  original: string,
  term: string,
  verse?: { text_search?: string; surah: number; ayah: number },
): MatchRange[] {
  const needle = stripArabicDiacritics(term.trim());
  if (!needle) return [];
  // SQLite searches the plain spelling. Project matching words back onto the
  // original Unicode, including joined vocatives and different alef/ya spellings.
  if (verse?.text_search) {
    const plain = verse.text_search;
    const words = Array.from(plain.matchAll(/\S+/g));
    const displayed = Array.from(original.matchAll(/[^\s۞۩﴿﴾0-9٠-٩]+/g));
    const index = uthmaniIndexOfPlainWords(
      words.map((word) => word[0]),
      verse.surah,
      verse.ayah,
    );
    if (index.length > 0 && index[index.length - 1] === displayed.length - 1) {
      const matches: MatchRange[] = [];
      for (let at = plain.indexOf(needle); at >= 0; at = plain.indexOf(needle, at + needle.length)) {
        const first = words.findIndex((word) => word.index + word[0].length > at);
        const last = words.findIndex((word) => word.index + word[0].length >= at + needle.length);
        const start = displayed[index[first]].index;
        const endWord = displayed[index[last]];
        const end = endWord.index + endWord[0].length;
        const previous = matches.at(-1);
        if (previous && previous[1] > start) matches[matches.length - 1] = [previous[0], end];
        else matches.push([start, end]);
      }
      if (matches.length) return matches;
    }
  }
  const { stripped, positions } = getStrippedIndex(original);
  const len = original.length;
  const ranges: MatchRange[] = [];
  const needleLen = needle.length;
  let from = 0;
  for (;;) {
    const index = stripped.indexOf(needle, from);
    if (index < 0) break;
    const start = positions ? positions[index] : index;
    let end = (positions ? positions[index + needleLen - 1] : index + needleLen - 1) + 1;
    while (end < len && isArabicDiacriticCode(original.charCodeAt(end))) end++;
    ranges.push([start, end]);
    from = index + needleLen;
  }
  return ranges;
}

/** Every case-insensitive match of `term` in a translation. */
export function plainMatchRanges(original: string, term: string): MatchRange[] {
  const needle = term.trim().toLowerCase();
  const haystack = original.toLowerCase();
  // Lower-casing a few rare letters changes the length; then offsets would drift, so skip highlighting.
  if (!needle || haystack.length !== original.length) return [];
  const ranges: MatchRange[] = [];
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    ranges.push([index, index + needle.length]);
    from = index + needle.length;
  }
  return ranges;
}

/** Root rows contain stems, often the same stem several times. Word positions
 * identify the actual inflected tokens, even where the word table joins two. */
export function rootMatchRanges(row: RootOccurrence, positions: readonly number[]): MatchRange[] {
  const words = mushafWordTexts(row.surah, row.ayah, row.text_uthmani, row.text_qcf2 ?? "");
  const matches: MatchRange[] = [];
  const selected = new Set(positions);
  let cursor = 0;
  for (const [i, word] of words.entries()) {
    const start = row.text_uthmani.indexOf(word, cursor);
    if (start < 0) break;
    cursor = start + word.length;
    if (selected.has(i + 1)) matches.push([start, cursor]);
  }
  return matches.length ? matches : wordMatchRange(row.text_uthmani, row.word_text);
}

export function wordMatchRange(original: string, wordText: string): MatchRange[] {
  const index = wordText ? original.indexOf(wordText) : -1;
  if (index >= 0) return [[index, index + wordText.length]];
  return arabicMatchRanges(original, wordText).slice(0, 1);
}

/**
 * The span of about `maxWords` words to show for a result: the whole text when it is short,
 * otherwise a window that starts a few words before the first match.
 */
function isWhitespaceCode(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    code === 0x2000 ||
    (code >= 0x2001 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function snippetWindow(text: string, ranges: readonly MatchRange[], maxWords = 15): { start: number; end: number } {
  const starts: number[] = [];
  const ends: number[] = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    while (i < len && isWhitespaceCode(text.charCodeAt(i))) i++;
    if (i >= len) break;
    const wordStart = i;
    while (i < len && !isWhitespaceCode(text.charCodeAt(i))) i++;
    starts.push(wordStart);
    ends.push(i);
  }
  const wordCount = starts.length;
  if (wordCount <= maxWords) return { start: 0, end: len };
  const anchor = ranges[0]?.[0] ?? 0;
  let anchorWord = 0;
  for (let w = 0; w < wordCount; w++) {
    if (ends[w] > anchor) {
      anchorWord = w;
      break;
    }
  }
  const before = Math.min(5, Math.floor(maxWords / 3));
  const first = Math.max(0, Math.min(anchorWord - before, wordCount - maxWords));
  const end = Math.max(ends[first + maxWords - 1], ranges[0]?.[1] ?? 0);
  return { start: starts[first], end };
}

/** Splits `text` into highlighted and plain pieces, limited to a snippet window when one is given. */
export function highlightSegments(
  text: string,
  ranges: readonly MatchRange[],
  window: { start: number; end: number } = { start: 0, end: text.length },
): HighlightSegment[] {
  const segments: HighlightSegment[] = [];
  const push = (piece: string, highlight: boolean) => {
    if (piece) segments.push({ text: piece, highlight });
  };
  if (window.start > 0) push("… ", false);
  let cursor = window.start;
  for (const [rawStart, rawEnd] of ranges) {
    const start = Math.max(rawStart, window.start);
    const end = Math.min(rawEnd, window.end);
    if (end <= start || start < cursor) continue;
    push(text.slice(cursor, start), false);
    push(text.slice(start, end), true);
    cursor = end;
  }
  push(text.slice(cursor, window.end), false);
  if (window.end < text.length) push(" …", false);
  return segments;
}

/** Highlights every match and trims long text to about `maxWords` words around the first one. */
export function snippetSegments(text: string, ranges: readonly MatchRange[], maxWords = 15): HighlightSegment[] {
  return highlightSegments(text, ranges, snippetWindow(text, ranges, maxWords));
}
