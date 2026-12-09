import { readFileSync } from "node:fs";
import path from "node:path";
import { splitQuranWords, tailLetters } from "@/lib/fsrs/similar-card-text";
import {
  getDueCardsForReview,
  getSmartCardContent,
  getSmartDeckCandidateCardIds,
  getSmartDeckTodayRows,
  SMART_DECK_IDS,
} from "@/lib/fsrs/smart-decks";
import { recordMemorizedPortion } from "@/lib/hifz/memorized-ayahs";
import { insertRow, makeStudyCardRow, putSetting } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("@/lib/fsrs/similar-card-exclusions", () => ({
  isExcludedSimilarCard: (id: string) => id === "mutashabihat:excluded:1",
}));

const DATA = path.join(__dirname, "..", "..", "assets", "data");
const QURAN_DATA = JSON.parse(readFileSync(path.join(DATA, "quran-data.json"), "utf8")).tables as {
  surahs: { number: number; name_arabic: string; name_english: string; ayah_count: number }[];
  quran_text: { surah: number; ayah: number; text_uthmani: string; text_clean: string }[];
};
const SHIPPED_TAIL_5 = new Map<string, string | null>(
  (
    JSON.parse(readFileSync(path.join(DATA, "mutashabihat", "nourquran_hafiz_rows.json"), "utf8")).refs as [
      string, number, number, number, string | null, string | null,
    ][]
  ).map(([, , surah, ayah, , tail5]) => [`${surah}:${ayah}`, tail5]),
);
const SEARCH_MARKS = /[ً-ٰٟۖ-ۜ۟-۪ۤۧۨ-ۭـ]/g;

const AYAT: [number, number, string, string][] = [
  [15, 87, "وَلَقَدْ ءَاتَيْنَٰكَ سَبْعًا مِّنَ ٱلْمَثَانِى وَٱلْقُرْءَانَ ٱلْعَظِيمَ", "وَلَقَدْ آتَيْنَاكَ سَبْعًا مِّنَ الْمَثَانِي وَالْقُرْآنَ الْعَظِيمَ"],
  [15, 88, "لَا تَمُدَّنَّ عَيْنَيْكَ إِلَىٰ مَا مَتَّعْنَا بِهِۦٓ أَزْوَٰجًا مِّنْهُمْ وَلَا تَحْزَنْ عَلَيْهِمْ وَٱخْفِضْ جَنَاحَكَ لِلْمُؤْمِنِينَ", "لَا تَمُدَّنَّ عَيْنَيْكَ إِلَىٰ مَا مَتَّعْنَا بِهِ أَزْوَاجًا مِّنْهُمْ وَلَا تَحْزَنْ عَلَيْهِمْ وَاخْفِضْ جَنَاحَكَ لِلْمُؤْمِنِينَ"],
  [20, 131, "وَلَا تَمُدَّنَّ عَيْنَيْكَ إِلَىٰ مَا مَتَّعْنَا بِهِۦٓ أَزْوَٰجًا مِّنْهُمْ زَهْرَةَ ٱلْحَيَوٰةِ ٱلدُّنْيَا لِنَفْتِنَهُمْ فِيهِ وَرِزْقُ رَبِّكَ خَيْرٌ وَأَبْقَىٰ", "وَلَا تَمُدَّنَّ عَيْنَيْكَ إِلَىٰ مَا مَتَّعْنَا بِهِ أَزْوَاجًا مِّنْهُمْ زَهْرَةَ الْحَيَاةِ الدُّنْيَا لِنَفْتِنَهُمْ فِيهِ وَرِزْقُ رَبِّكَ خَيْرٌ وَأَبْقَىٰ"],
];
const SIMILAR = "لَا تَمُدَّنَّ عَيْنَيْكَ إِلَىٰ مَا مَتَّعْنَا بِهِۦٓ أَزْوَٰجًا مِّنْهُمْ";

let store: OutboxDatabase;

const quranRow = (key: string) => {
  const [surah, ayah] = key.split(":").map(Number);
  return QURAN_DATA.quran_text.find((i) => i.surah === surah && i.ayah === ayah)!;
};
const uthmani = (key: string) => quranRow(key).text_uthmani;
const plain = (key: string) => quranRow(key).text_clean;

function addAyat(...keys: string[]) {
  const sStmt = store.sql.prepare("INSERT OR IGNORE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, ?, 'Makkiyah')");
  const aStmt = store.sql.prepare("INSERT OR IGNORE INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page, text_search) VALUES (?, ?, ?, ?, ?, 1, ?)");
  for (const key of keys) {
    const [surah, ayah] = key.split(":").map(Number);
    const info = QURAN_DATA.surahs.find((i) => i.number === surah)!;
    const row = quranRow(key);
    sStmt.run(surah, info.name_arabic, info.name_english, info.ayah_count);
    const glyphs = [...splitQuranWords(row.text_uthmani).map((_, i) => `${key}#${i}`), `${key}#E`].join(" ");
    aStmt.run(surah, ayah, row.text_uthmani, row.text_clean, glyphs, row.text_clean.replace(SEARCH_MARKS, ""));
  }
}

function addGroup(id: string, kind: "similar" | "tail", cue: string, refs: (string | [string, string, string])[]) {
  store.sql.prepare("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES (?, ?, ?, 'test', 9)").run(id, kind, cue);
  const stmt = store.sql.prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, tail_5, pre_text, similar_text) VALUES (?, ?, ?, ?, '', ?, ?, ?)");
  refs.forEach((ref, sortOrder) => {
    const [key, pre, similar] = typeof ref === "string" ? [ref, null, null] : ref;
    addAyat(key);
    const [s, a] = key.split(":").map(Number);
    stmt.run(id, sortOrder, s, a, kind === "tail" ? SHIPPED_TAIL_5.get(key) ?? null : null, pre, similar);
  });
}

beforeEach(async () => {
  store = await openOutboxDatabase();
  const sStmt = store.sql.prepare("INSERT INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, ?, 'Makkiyah')");
  sStmt.run(15, "الحجر", "Al-Hijr", 99);
  sStmt.run(20, "طه", "Ta-Ha", 135);
  const aStmt = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (?, ?, ?, ?, ?, 1)");
  for (const [surah, ayah, u, c] of AYAT) {
    aStmt.run(surah, ayah, u, c, [...u.split(" ").map((_, i) => `G${ayah}-${i}`), `E${ayah}`].join(" "));
  }
  store.sql.exec("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES ('g', 'similar', 'لا - ولا تمدن عينيك', 'test', 0)");
  const rStmt = store.sql.prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, pre_text, similar_text, post_text) VALUES ('g', ?, ?, ?, ?, ?, ?, ?)");
  rStmt.run(0, 15, 88, "الحجر", AYAT[0][2], SIMILAR, "وَلَا تَحْزَنْ عَلَيْهِمْ وَٱخْفِضْ جَنَاحَكَ لِلْمُؤْمِنِينَ");
  rStmt.run(1, 20, 131, "طه", "", `وَ${SIMILAR}`, "زَهْرَةَ ٱلْحَيَوٰةِ ٱلدُّنْيَا");
});

afterEach(async () => { await store.close(); });

describe("similar-verse prompt construction and glyph alignment", () => {
  test("matches Uthmani similar words, preceding ayah Unicode context, and rest-of-ayah answer", async () => {
    const content = await getSmartCardContent(store.db, "mutashabihat:g:0");
    expect(content).toMatchObject({
      prefixWordCount: 9,
      promptUthmani: SIMILAR,
      promptQcf2: Array.from({ length: 9 }, (_, i) => `G88-${i}`).join(" "),
      answerKind: "rest",
      hiddenAnswerUthmani: AYAT[1][2].split(" ").slice(9).join(" "),
      hiddenAnswerQcf2: [...Array.from({ length: 6 }, (_, i) => `G88-${9 + i}`), "E88"].join(" "),
    });
    expect(content?.nextAyah).toBeUndefined();

    store.sql.exec("UPDATE mutashabihat_refs SET similar_text = NULL");
    store.sql.exec("UPDATE quran_text SET text_clean = (SELECT text_clean FROM quran_text WHERE surah = 15 AND ayah = 88) WHERE surah = 20 AND ayah = 131");
    await expect(getSmartCardContent(store.db, "mutashabihat:g:0")).resolves.toMatchObject({
      promptContextUthmani: AYAT[0][2],
      promptContextQcf2: "G87-0 G87-1 G87-2 G87-3 G87-4 G87-5 G87-6 E87",
      promptUthmani: AYAT[1][2],
      needsExplicitRefLabel: true,
    });
  });

  test("tail card keeps a leading hizb mark with the first word and falls back to Unicode for unknown layouts", async () => {
    store.sql.exec("UPDATE mutashabihat_groups SET kind = 'tail', cue = 'للمؤمنين' WHERE id = 'g'");
    const words = AYAT[1][2].split(" ");
    const prefix = words.slice(0, -1).join(" ");
    const tail = words.at(-1);
    const baseGlyphs = Array.from({ length: words.length - 1 }, (_, i) => `G88-${i}`);
    const hiddenGlyphs = `G88-${words.length - 1} E88`;

    await expect(getSmartCardContent(store.db, "similar-tail:g:0")).resolves.toMatchObject({
      promptUthmani: prefix, promptQcf2: baseGlyphs.join(" "), hiddenAnswerQcf2: hiddenGlyphs, hiddenAnswerUthmani: tail,
    });
    store.sql.exec("UPDATE quran_text SET text_qcf2 = 'mark ' || text_qcf2 WHERE surah = 15 AND ayah = 88");
    await expect(getSmartCardContent(store.db, "similar-tail:g:0")).resolves.toMatchObject({
      promptUthmani: prefix, promptQcf2: ["mark", ...baseGlyphs].join(" "), hiddenAnswerQcf2: hiddenGlyphs, hiddenAnswerUthmani: tail,
    });
    store.sql.exec("UPDATE quran_text SET text_qcf2 = 'mark ' || text_qcf2 WHERE surah = 15 AND ayah = 88");
    await expect(getSmartCardContent(store.db, "similar-tail:g:0")).resolves.toMatchObject({
      promptUthmani: prefix, promptQcf2: undefined, hiddenAnswerQcf2: undefined, hiddenAnswerUthmani: tail,
    });
  });

  test("prompt runs to the ayah's end when its similar words run on into the next ayah (101:6)", async () => {
    store.sql.exec("INSERT INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (7, 'الأعراف', 'Al-A''raf', 206, 'Makkiyah'), (101, 'القارعة', 'Al-Qariah', 11, 'Makkiyah')");
    const aStmt = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (?, ?, ?, ?, ?, 1)");
    for (const [surah, num, u, c] of [
      [101, 6, "فَأَمَّا مَن ثَقُلَتْ مَوَٰزِينُهُۥ", "فَأَمَّا مَن ثَقُلَتْ مَوَازِينُهُ"],
      [7, 8, "وَٱلْوَزْنُ يَوْمَئِذٍ ٱلْحَقُّ فَمَن ثَقُلَتْ مَوَٰزِينُهُۥ فَأُو۟لَٰٓئِكَ هُمُ ٱلْمُفْلِحُونَ", "وَالْوَزْنُ يَوْمَئِذٍ الْحَقُّ فَمَن ثَقُلَتْ مَوَازِينُهُ فَأُولَٰئِكَ هُمُ الْمُفْلِحُونَ"],
    ] as const) {
      aStmt.run(surah, num, u, c, [...u.split(" ").map((_, i) => `G${num}-${i}`), `E${num}`].join(" "));
    }
    store.sql.exec("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES ('w', 'similar', 'ثقلت موازينه', 'test', 1)");
    const rStmt = store.sql.prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, pre_text, similar_text, post_text) VALUES ('w', ?, ?, ?, ?, ?, ?, ?)");
    rStmt.run(3, 7, 8, "الأعراف", "وَٱلْوَزْنُ يَوْمَئِذٍ ٱلْحَقُّ", "فَمَن ثَقُلَتْ مَوَٰزِينُهُۥ فَأُو۟لَٰٓئِكَ هُمُ ٱلْمُفْلِحُونَ", "");
    rStmt.run(5, 101, 6, "القارعة", "وَتَكُونُ ٱلْجِبَالُ كَٱلْعِهْنِ ٱلْمَنفُوشِ", "فَأَمَّا مَن ثَقُلَتْ مَوَٰزِينُهُۥ فَهُوَ فِى عِيشَةٍ رَّاضِيَةٍ", "وَأَمَّا مَنْ خَفَّتْ مَوَٰزِينُهُۥ فَأُمُّهُۥ هَاوِيَةٌ");

    await expect(getSmartCardContent(store.db, "mutashabihat:w:5")).resolves.toMatchObject({
      prefixWordCount: 4, promptUthmani: "فَأَمَّا مَن ثَقُلَتْ مَوَٰزِينُهُۥ", promptQcf2: "G6-0 G6-1 G6-2 G6-3", needsExplicitRefLabel: false,
    });
  });
});

describe("Similar tails cue hiding", () => {
  test.each<[string, string, number, string]>([
    ["(و)-(ف)أولئك هم الخاسرون", "2:27", 3, "الأرض"],
    ["(و)-(ف)أولئك هم الخاسرون", "2:121", 3, "به"],
    ["(و)-(ف)أولئك هم الخاسرون", "9:69", 3, "والآخرة"],
    ["(و)-(ف)أولئك هم الظالمون", "24:50", 4, "ورسوله"],
    ["(و)-(ف)أولئك هم الظالمون", "49:11", 3, "يتب"],
    ["(و)لعلهم يتقون", "7:164", 2, "ربكم"],
    ["(و) بما كانوا يصنعون", "16:112", 3, "والخوف"],
    ["إنه كان حليما غفور", "17:44", 4, "تسبيحهم"],
    ["إن الله كان بكل شيء عليما", "33:54", 6, "تخفوه"],
    ["إن كنتم مؤمنين", "11:86", 7, "لكم"],
  ])("%s on %s hides %i words after %s", async (cue, key, hiddenCount, lastFrontWord) => {
    addGroup("t", "tail", cue, [key]);
    const content = await getSmartCardContent(store.db, "similar-tail:t:0");
    const words = splitQuranWords(uthmani(key));
    expect(content).toMatchObject({
      hiddenAnswerUthmani: words.slice(-hiddenCount).join(" "),
      promptUthmani: words.slice(0, -hiddenCount).join(" "),
      prefixWordCount: words.length - hiddenCount,
      hiddenAnswerQcf2: [...Array.from({ length: hiddenCount }, (_, i) => `${key}#${words.length - hiddenCount + i}`), `${key}#E`].join(" "),
    });
    const plainWords = splitQuranWords(plain(key));
    expect(tailLetters(plainWords[plainWords.length - hiddenCount - 1])).toBe(tailLetters(lastFrontWord));
  });

  test("excludes a card whose cue is the whole ayah", async () => {
    addGroup("t", "tail", "أفلا تذكرون", ["37:155", "11:30"]);
    await expect(getSmartDeckCandidateCardIds(store.db, SMART_DECK_IDS.similarTails, { type: "all" })).resolves.toEqual(["similar-tail:t:1"]);
    await expect(getSmartCardContent(store.db, "similar-tail:t:0")).resolves.toBeNull();
  });
});

describe("answer kinds, context rules, memorization gating and exclusions", () => {
  test("handles nextAyah, surahEnd, first-ayah boundaries, shared headings, and cross-ayah front collisions", async () => {
    addAyat("56:73", "56:75", "69:51");
    addGroup("s", "similar", "فسبح باسم ربك العظيم", ["56:74", "56:96", "69:52"]);
    const next = await getSmartCardContent(store.db, "mutashabihat:s:0");
    expect(next).toMatchObject({
      answerKind: "nextAyah",
      promptUthmani: uthmani("56:74"),
      promptContextUthmani: uthmani("56:73"),
      promptContextQcf2: [...splitQuranWords(uthmani("56:73")).map((_, i) => `56:73#${i}`), "56:73#E"].join(" "),
      nextAyah: { surah: 56, ayah: 75, textUthmani: uthmani("56:75"), textQcf2: [...splitQuranWords(uthmani("56:75")).map((_, i) => `56:75#${i}`), "56:75#E"].join(" "), v2Page: 1 },
    });
    expect(next?.hiddenAnswerUthmani).toBeUndefined();

    const end = await getSmartCardContent(store.db, "mutashabihat:s:2");
    expect(end).toMatchObject({ answerKind: "surahEnd", promptContextUthmani: uthmani("69:51") });
    expect(end?.nextAyah).toBeUndefined();

    addAyat("1:7", "2:2");
    addGroup("a", "similar", "الم .. أول السورة", ["2:1", "3:1"]);
    const firstAyah = await getSmartCardContent(store.db, "mutashabihat:a:0");
    expect(firstAyah).toMatchObject({ answerKind: "nextAyah", needsExplicitRefLabel: true, nextAyah: { surah: 2, ayah: 2, textUthmani: uthmani("2:2") } });
    expect(firstAyah?.promptContextUthmani).toBeUndefined();
    expect(firstAyah?.promptContextQcf2).toBeUndefined();

    addAyat("89:5", "105:2");
    addGroup("f", "similar", "ألم تر كيف فعل ربك", [
      ["89:6", "هَلْ فِى ذَٰلِكَ قَسَمٌ لِّذِى حِجْرٍ", "أَلَمْ تَرَ كَيْفَ فَعَلَ رَبُّكَ بِعَادٍ"],
      ["105:1", "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ", "أَلَمْ تَرَ كَيْفَ فَعَلَ رَبُّكَ بِأَصْحَٰبِ ٱلْفِيلِ"],
    ]);
    const w105 = splitQuranWords(uthmani("105:1"));
    const sharedHeading = await getSmartCardContent(store.db, "mutashabihat:f:1");
    expect(sharedHeading).toMatchObject({
      answerKind: "rest", needsExplicitRefLabel: true, promptUthmani: w105.slice(0, 5).join(" "), hiddenAnswerUthmani: w105.slice(5).join(" "),
    });
    expect(sharedHeading?.promptContextUthmani).toBeUndefined();

    const front922 = splitQuranWords(uthmani("9:22")).slice(0, 3).join(" ");
    addAyat("9:21");
    addGroup("k", "similar", "خالدين (فيها-فيه)", [["3:88", "", uthmani("3:88")], ["9:22", "", front922]]);
    await expect(getSmartCardContent(store.db, "mutashabihat:k:1")).resolves.toMatchObject({ promptUthmani: front922, needsExplicitRefLabel: false, answerKind: "rest" });
    addAyat("33:65");
    await expect(getSmartCardContent(store.db, "mutashabihat:k:1")).resolves.toMatchObject({ promptUthmani: front922, needsExplicitRefLabel: true, promptContextUthmani: uthmani("9:21"), answerKind: "rest" });
  });

  test("gates offers by memorized partner and exclusion list", async () => {
    const deck = SMART_DECK_IDS.mutashabihat;
    addGroup("pair", "similar", "shared", ["2:1", "3:1", "3:2"]);
    addGroup("same", "similar", "shared", ["2:1", "2:2"]);
    const candidates = () => getSmartDeckCandidateCardIds(store.db, deck, { type: "surah", surahs: [2] });
    const saved = "mutashabihat:pair:0";
    insertRow(store.sql, "study_cards", makeStudyCardRow(saved, { deck_id: deck, due: "2025-01-01", stability: 4, difficulty: 2, elapsed_days: 0, reps: 3, created_at: "2025-01-01", updated_at: "2025-01-01" }));
    expect(await candidates()).toEqual([]);
    await recordMemorizedPortion(store.db, [2], []);
    expect(await candidates()).toEqual(["mutashabihat:same:0", "mutashabihat:same:1"]);
    const today = await getSmartDeckTodayRows(store.db, deck, 5);
    expect(today.dueRows).toEqual([]);
    expect(today.virtualNew.map((r) => r.id)).toEqual(["mutashabihat:same:0", "mutashabihat:same:1"]);
    expect(await getDueCardsForReview(store.db, deck)).toEqual([]);
    await recordMemorizedPortion(store.db, [2, 3], []);
    expect(await candidates()).toContain(saved);
    expect(await candidates()).not.toContain("mutashabihat:pair:1");
    expect(await getDueCardsForReview(store.db, deck)).toEqual([expect.objectContaining({ id: saved, reps: 3, stability: 4 })]);

    addGroup("excluded", "similar", "فسبح باسم ربك العظيم", ["56:74", "56:96", "69:52"]);
    putSetting(store.sql, "habit_declared_whole_quran", "true", "2026-11-01");
    const ids = await getSmartDeckCandidateCardIds(store.db, deck, { type: "all" });
    expect(ids).toEqual(expect.arrayContaining(["mutashabihat:excluded:0", "mutashabihat:excluded:2"]));
    expect(ids).not.toContain("mutashabihat:excluded:1");
  });
});

describe("curated front, back and membership in the shipped corpus", () => {
  beforeEach(() => {
    store.sql.prepare("ATTACH DATABASE ? AS bundled").run(path.join(DATA, "quran.db"));
    for (const table of ["quran_text", "surahs", "mutashabihat_groups", "mutashabihat_refs"]) {
      store.sql.exec(`DELETE FROM main.${table}; INSERT INTO main.${table} SELECT * FROM bundled.${table}`);
    }
  });

  test.each([
    ["04af8dbcf57426:1", "2:161", 3, false], ["52a774622a14c7:0", "2:13", 4, true],
    ["52a774622a14c7:1", "2:91", 4, true], ["9680fab8f6040e:1", "7:19", 5, false],
    ["3be4b1d17fc85e:5", "27:26", 5, true], ["4ec8a9a74bb1c8:0", "3:21", 3, true],
    ["4cbb4e99e1706f:0", "3:55", 4, false], ["579498bed0ca65:1", "3:98", 3, true],
    ["29c8f7a40df2d2:3", "4:171", 2, true], ["86bab0a3a3c5f4:1", "4:109", 2, true],
  ] as const)("shows the requested shared opening and context for %s", async (slot, key, count, previous) => {
    const card = await getSmartCardContent(store.db, `mutashabihat:nq-sim-${slot}`);
    const words = splitQuranWords(uthmani(key));
    expect(card).toMatchObject({ answerKind: "rest", prefixWordCount: count, promptUthmani: words.slice(0, count).join(" "), hiddenAnswerUthmani: words.slice(count).join(" ") });
    expect(Boolean(card?.promptQcf2)).toBe(true);
    expect(Boolean(card?.promptContextUthmani)).toBe(previous);
    expect(card?.nextAyah).toBeUndefined();
  });

  test.each([["132571eddfe5e2:6", "rest"], ["a19a5c2177427c:2", "nextAyah"]] as const)(
    "omits the previous ayah without changing the recall task for %s",
    async (slot, answerKind) => {
      const card = await getSmartCardContent(store.db, `mutashabihat:nq-sim-${slot}`);
      expect(card?.answerKind).toBe(answerKind);
      expect(card?.promptContextUthmani).toBeUndefined();
    },
  );

  test.each([
    ["45e74e120101a0:0", "21:76", 5, 7], ["574b0ced1d711f:1", "40:73", 3, 6], ["574b0ced1d711f:2", "26:92", 2, 5],
  ] as const)("shows only the interior cue in Unicode and page glyphs on %s", async (slot, key, start, end) => {
    const card = await getSmartCardContent(store.db, `mutashabihat:nq-sim-${slot}`);
    const words = splitQuranWords(uthmani(key));
    expect(card).toMatchObject({ answerKind: "rest", needsExplicitRefLabel: true, promptUthmani: words.slice(start, end).join(" "), hiddenAnswerUthmani: words.slice(end).join(" ") });
    expect(card?.promptContextUthmani).toBeUndefined();
    const glyphs = card!.targetRef.textQcf2.split(/\s+/);
    expect(glyphs).toHaveLength(words.length + 1);
    expect(card?.promptQcf2).toBe(glyphs.slice(start, end).join(" "));
    expect(card?.hiddenAnswerQcf2).toBe(glyphs.slice(end).join(" "));
  });

  test("saved Book card finds its Book peers via the old ID and requires a memorized Book partner", async () => {
    const id = "mutashabihat:nq-sim-f0eff098a17d5a:0";
    const card = await getSmartCardContent(store.db, id);
    expect(card?.targetRef).toMatchObject({ surah: 2, ayah: 2 });
    expect(card?.refs.map((r) => r.surah)).toEqual([2, 10, 32]);
    await recordMemorizedPortion(store.db, [2, 3], []);
    expect(await getSmartDeckCandidateCardIds(store.db, SMART_DECK_IDS.mutashabihat)).not.toContain(id);
    await recordMemorizedPortion(store.db, [2, 10], []);
    expect(await getSmartDeckCandidateCardIds(store.db, SMART_DECK_IDS.mutashabihat)).toContain(id);
  });
});
