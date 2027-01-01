import * as fc from "fast-check";
import {
  arabicMatchRanges,
  highlightSegments,
  plainMatchRanges,
  snippetSegments,
  wordMatchRange,
  rootMatchRanges,
} from "@/lib/search/highlight";
import { planSearchQuery } from "@/lib/search/query-plan";
import { groupRootResults, groupTextResults, type RootOccurrence, type TextResult } from "@/lib/search/results";
import { resolveRootCandidates } from "@/lib/search/root-candidates";

describe("Search result grouping", () => {
  const text = (surah: number, ayah = 1): TextResult => ({
    surah,
    ayah,
    text_uthmani: `fixture ${surah}:${ayah}`,
    text_en: null,
    name_arabic: `سورة ${surah}`,
    name_english: `Surah ${surah}`,
  });
  const root = (lemma: string, ayah = 1, word = "fallback"): RootOccurrence => ({
    ...text(2, ayah),
    root: "root",
    lemma,
    word_text: word,
    word_pos: ayah,
  });

  it("marks whole inflected words at each root position, including repeated stems", () => {
    const text = "إِذْ يَمْكُرُ بِكَ وَيَمْكُرُونَ وَيَمْكُرُ";
    const row = { ...root("مكر"), text_uthmani: text, word_text: "يَمْكُرُ" };
    const ranges = rootMatchRanges(row, [2, 4, 5]);
    expect(ranges.map(([start, end]) => text.slice(start, end))).toEqual(["يَمْكُرُ", "وَيَمْكُرُونَ", "وَيَمْكُرُ"]);
  });

  it("groups consecutive text results while preserving order, references, metadata, and immutability", () => {
    expect(groupTextResults([])).toEqual([]);
    const single = text(2);
    const singleGroup = groupTextResults([single]);
    expect(singleGroup).toEqual([{ surah: 2, nameArabic: "سورة 2", nameEnglish: "Surah 2", results: [single] }]);
    expect(singleGroup[0].results[0]).toBe(single);

    const sameSurah = [text(2, 7), text(2, 1), text(2, 3)];
    expect(groupTextResults(sameSurah)[0].results).toEqual(sameSurah);
    expect(groupTextResults([text(2), text(2, 2), text(3)]).map((g) => [g.surah, g.results.length])).toEqual([
      [2, 2],
      [3, 1],
    ]);
    expect(groupTextResults([text(2), text(3), text(2, 2)]).map((g) => g.surah)).toEqual([2, 3, 2]);

    const first = text(2);
    const second = { ...text(2, 2), name_arabic: "different", name_english: "different" };
    expect(groupTextResults([first, second])[0]).toMatchObject({
      nameArabic: first.name_arabic,
      nameEnglish: first.name_english,
    });
    expect(groupTextResults([single, single])[0].results).toEqual([single, single]);

    const frozen = Object.freeze([Object.freeze(text(3)), Object.freeze(text(2))]);
    const groups = groupTextResults(frozen);
    groups[0].results.pop();
    expect(frozen).toHaveLength(2);
    expect(frozen[0].surah).toBe(3);
  });

  it("conserves text row identities and consecutive-group boundaries (property)", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 114 }), { maxLength: 50 }), (surahs) => {
        const rows = surahs.map((surah, i) => Object.freeze(text(surah, i + 1)));
        const groups = groupTextResults(Object.freeze(rows));
        const flattened = groups.flatMap((g) => g.results);
        expect(flattened).toHaveLength(rows.length);
        flattened.forEach((row, i) => expect(row).toBe(rows[i]));
        expect(groups).toHaveLength(surahs.filter((surah, i) => i === 0 || surah !== surahs[i - 1]).length);
        groups.forEach((group, i) => {
          expect(group.results.every((row) => row.surah === group.surah)).toBe(true);
          if (i > 0) expect(group.surah).not.toBe(groups[i - 1].surah);
          expect(group.nameArabic).toBe(group.results[0].name_arabic);
          expect(group.nameEnglish).toBe(group.results[0].name_english);
        });
      }),
      { seed: 190019, numRuns: 500 },
    );
  });

  it("groups root occurrences by lemma/word fallback with stable descending order and immutability", () => {
    expect(groupRootResults([])).toEqual([]);
    const single = root("lemma");
    expect(groupRootResults([single])).toEqual([{ lemma: "lemma", occurrences: [single] }]);
    expect(groupRootResults([single])[0].occurrences[0]).toBe(single);

    const b = { ...root("lemma", 2, "other word"), root: "other root" };
    expect(groupRootResults([single, b])).toEqual([{ lemma: "lemma", occurrences: [single, b] }]);

    const emptyLemma = root("", 1, "word");
    const wordLemma = root("word", 2, "other");
    expect(groupRootResults([emptyLemma, wordLemma])).toEqual([{ lemma: "word", occurrences: [emptyLemma, wordLemma] }]);
    expect(groupRootResults([root("", 1, "")])[0].lemma).toBe("");

    expect(groupRootResults([root("رحم"), root("رَحِمَ", 2), root(" رحم", 3)]).map((g) => g.lemma)).toEqual([
      "رحم",
      "رَحِمَ",
      " رحم",
    ]);
    expect(
      groupRootResults([root("__proto__"), root("constructor", 2), root("toString", 3)]).map((g) => g.lemma),
    ).toEqual(["__proto__", "constructor", "toString"]);
    expect(
      groupRootResults([
        root("one"),
        root("three", 2),
        root("two", 3),
        root("three", 4),
        root("two", 5),
        root("three", 6),
      ]).map((g) => [g.lemma, g.occurrences.length]),
    ).toEqual([
      ["three", 3],
      ["two", 2],
      ["one", 1],
    ]);
    expect(
      groupRootResults([root("second"), root("first", 2), root("first", 3), root("second", 4)]).map((g) => g.lemma),
    ).toEqual(["second", "first"]);

    const rows = [root("a", 9), root("b", 1), root("a", 3)];
    expect(groupRootResults(rows)[0].occurrences).toEqual([rows[0], rows[2]]);
    const dup = groupRootResults([single, single])[0];
    expect(dup.occurrences).toHaveLength(2);
    expect(dup.occurrences[0]).toBe(single);
    expect(dup.occurrences[1]).toBe(single);

    const frozen = Object.freeze([Object.freeze(root("a")), Object.freeze(root("b", 2))]);
    const groups = groupRootResults(frozen);
    groups[0].occurrences.pop();
    expect(frozen).toHaveLength(2);
    expect(frozen[0].lemma).toBe("a");
  });

  it("conserves root occurrences, per-key order, and stable descending group order (property)", () => {
    const key = fc.constantFrom("", "a", "b", "رحم", "رَحِمَ", "__proto__", "constructor", " ");
    fc.assert(
      fc.property(fc.array(fc.tuple(key, key), { maxLength: 50 }), (entries) => {
        const rows = entries.map(([lemma, word], i) => Object.freeze(root(lemma, i + 1, word)));
        const groups = groupRootResults(Object.freeze(rows));
        expect(groups.reduce((count, g) => count + g.occurrences.length, 0)).toBe(rows.length);
        expect(new Set(groups.map((g) => g.lemma)).size).toBe(groups.length);
        groups.forEach((group, i) => {
          const expected = rows.filter((r) => (r.lemma || r.word_text) === group.lemma);
          expect(group.occurrences).toHaveLength(expected.length);
          group.occurrences.forEach((r, j) => expect(r).toBe(expected[j]));
          if (i > 0) {
            const prev = groups[i - 1];
            expect(prev.occurrences.length).toBeGreaterThanOrEqual(group.occurrences.length);
            if (prev.occurrences.length === group.occurrences.length) {
              expect(rows.findIndex((r) => (r.lemma || r.word_text) === prev.lemma)).toBeLessThan(
                rows.findIndex((r) => (r.lemma || r.word_text) === group.lemma),
              );
            }
          }
        });
      }),
      { seed: 190020, numRuns: 500 },
    );
  });
});

describe("Search highlighting and query plan", () => {
  const join = (segments: { text: string }[]) => segments.map((s) => s.text).join("");
  const surahs = [{ number: 18, name_arabic: "الكهف", name_english: "The Cave" }];

  it("shows the matching spelling in context, even for a joined vocative or a long phrase", () => {
    const source = "يَٰٓأَيُّهَا ٱلنَّاسُ فِى ٱلْأَمْثَالِ";
    const ranges = arabicMatchRanges(source, "في الأمثال", {
      surah: 2,
      ayah: 21,
      text_search: "يا أيها الناس في الأمثال",
    });
    expect(
      highlightSegments(source, ranges)
        .filter((x) => x.highlight)
        .map((x) => x.text),
    ).toEqual(["فِى ٱلْأَمْثَالِ"]);
    const phrase = "one two three four five";
    expect(snippetSegments(phrase, [[0, phrase.length]], 3).find((x) => x.highlight)?.text).toBe(phrase);
  });

  it("highlights Arabic, English, root words, and trims long snippets", () => {
    const text = "قُلْ هُوَ اللَّهُ أَحَدٌ اللَّهُ الصَّمَدُ";
    const ranges = arabicMatchRanges(text, "الله");
    expect(ranges).toHaveLength(2);
    const segments = highlightSegments(text, ranges);
    expect(join(segments)).toBe(text);
    expect(segments.filter((s) => s.highlight).map((s) => s.text)).toEqual(["اللَّهُ", "اللَّهُ"]);

    expect(plainMatchRanges("Mercy upon mercy, and more MERCY", "mercy")).toEqual([
      [0, 5],
      [11, 16],
      [27, 32],
    ]);
    expect(wordMatchRange("كَتَبَ كِتَابًا كَتَبَ", "كَتَبَ")).toEqual([[0, 6]]);

    const longText = Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ");
    const snippet = snippetSegments(longText, plainMatchRanges(longText, "w20"));
    const shown = join(snippet);
    expect(shown.startsWith("… ")).toBe(true);
    expect(shown.endsWith(" …")).toBe(true);
    expect(shown.replace(/…/g, "").trim().split(/\s+/)).toHaveLength(15);
    expect(snippet.find((s) => s.highlight)?.text).toBe("w20");
    expect(join(snippetSegments("one two three", []))).toBe("one two three");
  });

  it.each([
    ["2:255", "ayah", false],
    ["2", "surah", false],
    ["page 62", "page", false],
    ["ص ٦٢", "page", false],
    ["2:300", "invalid", false],
    ["Al-Kahf", "surah", true],
  ])("plans %s as %s (runSearch=%s)", (input, kind, runSearch) => {
    const plan = planSearchQuery(input, surahs);
    expect(plan.reference?.kind).toBe(kind);
    expect(plan.runSearch).toBe(runSearch);
  });

  it("keeps ordinary words as searches and flags one letter as too short", () => {
    expect(planSearchQuery("mercy", surahs)).toEqual({ reference: null, runSearch: true, tooShort: false });
    expect(planSearchQuery("m", surahs)).toEqual({ reference: null, runSearch: false, tooShort: true });
  });
});

describe("Ordered search root candidates", () => {
  type Index = Parameters<typeof resolveRootCandidates>[0]["index"];
  const rootIndex = (lemmas: [string, string[]][] = [], words: [string, string[]][] = []): Index => ({
    lemmaMap: new Map(lemmas.map(([k, r]) => [k, new Set(r)])),
    wordMap: new Map(words.map(([k, r]) => [k, new Set(r)])),
  });
  const resolve = (trimmedTerm: string, strippedTerm = trimmedTerm, index = rootIndex()) =>
    resolveRootCandidates({ trimmedTerm, strippedTerm, index });
  const snapshot = (index: Index) => [
    Array.from(index.lemmaMap, ([k, r]) => [k, Array.from(r)]),
    Array.from(index.wordMap, ([k, r]) => [k, Array.from(r)]),
  ];

  it("ranks direct, exact lemma, exact word, lemma prefix, word prefix, and edge cases", () => {
    expect(resolve("جيأ")).toEqual(["جيأ"]);
    expect(resolve("جَاءَ", "جاء")).toEqual(["جَاءَ", "جاء"]);
    expect(resolve("جَاءَ", "جاء", rootIndex([["جاء", ["جيأ", "جيء"]]], [["جاء", ["جيء", "جأي"]]]))).toEqual([
      "جَاءَ",
      "جاء",
      "جيأ",
      "جيء",
      "جأي",
    ]);
    expect(
      resolve(
        "رح",
        "رح",
        rootIndex([["رحم", ["prefix"]], ["رح", ["lemma"]]], [["رحمة", ["prefix-word"]], ["رح", ["word"]]]),
      ),
    ).toEqual(["رح", "lemma", "word"]);
    expect(
      resolve(
        "رحم",
        "رحم",
        rootIndex(
          [["رحمن", ["l-first"]], ["رحم", ["l-exact"]], ["رحمة", ["l-last"]]],
          [["رحمة", ["w-first"]], ["رحم", ["w-exact"]]],
        ),
      ),
    ).toEqual(["رحم", "l-exact", "w-exact", "l-first", "l-last", "w-first"]);
    expect(
      resolve("رحم", "رحم", rootIndex([["برحمة", ["contains"]], ["ارحم", ["suffix"]]], [["يرحم", ["word-suffix"]]])),
    ).toEqual(["رحم"]);
    expect(
      resolve(
        "abc",
        "abc",
        rootIndex([["abc", ["z", "abc", "a"]], ["abc-more", ["a", "y"]]], [["abc", ["z", "b"]], ["abc-last", ["y", "c"]]]),
      ),
    ).toEqual(["abc", "z", "a", "b", "y", "c"]);
    expect(resolve("", "", rootIndex([["", ["", " ", "root"]]], [["", ["root", "other"]]]))).toEqual([" ", "root", "other"]);
    expect(resolve("")).toEqual([]);
    expect(resolve("Ab!", "Ab!", rootIndex([["ab!", ["folded"]], ["Ab!x", ["exact-case-prefix"]]]))).toEqual([
      "Ab!",
      "exact-case-prefix",
    ]);
    expect(resolve("a😀", "a😀", rootIndex([["a😀b", ["prefix"]]]))).toEqual(["a😀", "prefix"]);
    expect(resolve("😀", "😀", rootIndex([["😀b", ["prefix"]]]))).toEqual(["😀"]);

    const index = rootIndex([["abc", ["x", "y"]], ["abcd", ["z"]]], [["abc", ["w"]]]);
    const before = snapshot(index);
    const result = resolve("abc", "abc", index);
    result.push("caller-only");
    expect(snapshot(index)).toEqual(before);
    expect(resolve("abc", "abc", index)).toEqual(["abc", "x", "y", "w", "z"]);
  });

  it.each([
    ["أبج", "ابج"],
    ["ٱبج", "ابج"],
    ["ؤمن", "ومن"],
    ["ئمن", "يمن"],
    ["فتى", "فتي"],
    ["رحمة", "رحمه"],
  ])("keeps search letter semantics for %s rather than folding it to %s", (term, folded) => {
    expect(resolve(term, term, rootIndex([[folded, ["folded-root"]], [term, ["literal-root"]]]))).toEqual([
      term,
      "literal-root",
    ]);
  });

  it("preserves priority and first occurrence for generated overlapping sources (property)", () => {
    const roots = fc.array(fc.constantFrom("", "z", "a", "root", "رحم", "جيأ", " "), { maxLength: 12 });
    fc.assert(
      fc.property(
        fc.constantFrom("رحم", "جاء", "abc", "أبج", "a😀"),
        roots,
        roots,
        roots,
        roots,
        (term, lemmaExact, wordExact, lemmaPrefix, wordPrefix) => {
          const index = rootIndex(
            [[term + "suffix", lemmaPrefix], [term, lemmaExact]],
            [[term + "suffix", wordPrefix], [term, wordExact]],
          );
          const before = snapshot(index);
          const ranked = [term + "َ", term, ...lemmaExact, ...wordExact, ...lemmaPrefix, ...wordPrefix];
          const expected = ranked.filter((r, i) => r !== "" && ranked.indexOf(r) === i);
          expect(resolve(term + "َ", term, index)).toEqual(expected);
          expect(snapshot(index)).toEqual(before);
        },
      ),
      { numRuns: 500, seed: 101 },
    );
  });
});
