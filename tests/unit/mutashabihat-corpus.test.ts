import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import excludedCardsFile from "@/assets/data/mutashabihat/nourquran_hafiz_excluded_cards.json";
import {
  MUTASHABIHAT_DATA_VERSION,
  MUTASHABIHAT_VERSION_SETTING,
  parseMutashabihatRows,
  refreshMutashabihatRows,
} from "@/lib/database/mutashabihat-rows";
import { EXCLUDED_SIMILAR_CARD_IDS, isExcludedSimilarCard } from "@/lib/fsrs/similar-card-exclusions";
import { BOOK_GROUP, DOUBT_GROUP, similarCardId } from "@/lib/fsrs/similar-card-id";
import {
  excludedSimilarCards,
  mutashabihatFront,
  normalizeArabicWords,
  sameAnswerAsTail,
  splitQuranWords,
  uthmaniIndexOfPlainWords,
} from "@/lib/fsrs/similar-card-text";
import { getSmartCardContent, getSmartDeckCandidateCardIds, SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { similarPair } from "@/lib/hifz/similar";
import { insertRow, makeStudyCardRow, putSetting } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const ROOT = path.join(__dirname, "../..");
const DATA = path.join(ROOT, "assets/data");
const readJson = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as T;

const quranText = readJson<{ tables: { quran_text: { surah: number; ayah: number; text_uthmani: string; text_clean: string }[] } }>(
  "assets/data/quran-data.json",
).tables.quran_text;
const quranByKey = new Map(quranText.map((row) => [`${row.surah}:${row.ayah}`, row]));
const rowsFileData = readJson<{ groups: unknown[][]; refs: unknown[][]; version: string; schema_version: string }>(
  "assets/data/mutashabihat/nourquran_hafiz_rows.json",
);

describe("similar-card text mapping and shipped exclusions", () => {
  it("maps every ayah's plain words onto its Uthmani words in order, and ends vocative fronts on the similar words", () => {
    const wrong: string[] = [];
    for (const row of quranText) {
      const plain = normalizeArabicWords(row.text_clean);
      const index = uthmaniIndexOfPlainWords(plain, row.surah, row.ayah);
      const uthmaniCount = splitQuranWords(row.text_uthmani).length;
      const ordered = index.every((v, i) => i === 0 || v === index[i - 1] || v === index[i - 1] + 1);
      if (index.length !== plain.length || index[0] !== 0 || index.at(-1) !== uthmaniCount - 1 || !ordered) {
        wrong.push(`${row.surah}:${row.ayah}`);
      }
    }
    expect(wrong).toEqual([]);

    const similar = "وَلَا يَجْرِمَنَّكُمْ شَنَـَٔانُ قَوْمٍ";
    const mkRef = (key: string, sortOrder: number) => {
      const r = quranByKey.get(key)!;
      return { sortOrder, surah: r.surah, ayah: r.ayah, textUthmani: r.text_uthmani, textClean: r.text_clean, preText: null, similarText: similar };
    };
    const [first, second] = [mkRef("5:2", 0), mkRef("5:8", 1)];
    for (const ref of [first, second]) {
      const { prefixWordCount } = mutashabihatFront(ref, [first, second]);
      expect(splitQuranWords(ref.textUthmani)[prefixWordCount - 1]).toBe("قَوْمٍ");
    }
  });

  it("matches the committed exclusion list and tail-answer equivalence rule", () => {
    const rows = {
      groups: rowsFileData.groups.map(([id, kind, cue]) => ({ id: id as string, kind: kind as "similar" | "tail", cue: cue as string })),
      refs: rowsFileData.refs.map(([groupId, sortOrder, surah, ayah, , tail5, preText, similarText]) => ({
        groupId: groupId as string, sortOrder: sortOrder as number, surah: surah as number, ayah: ayah as number,
        tail5: tail5 as string | null, preText: preText as string | null, similarText: similarText as string | null,
      })),
    };
    const expected = excludedSimilarCards(rows, (surah, ayah) => {
      const r = quranByKey.get(`${surah}:${ayah}`);
      return r ? { textUthmani: r.text_uthmani, textClean: r.text_clean } : undefined;
    }).map((c) => c.id);

    expect(expected).toEqual(expect.arrayContaining(["mutashabihat:nq-sim-d25e583b7b2163:0", "mutashabihat:nq-sim-d25e583b7b2163:1"]));
    expect(expected).not.toContain("mutashabihat:nq-sim-ad502c90c90ad8:1");
    expect(excludedCardsFile.cards).toEqual(expected);
    expect([...excludedCardsFile.cards].sort()).toEqual(excludedCardsFile.cards);
    expect(EXCLUDED_SIMILAR_CARD_IDS.size).toBe(expected.length);
    for (const id of expected) expect(isExcludedSimilarCard(id)).toBe(true);

    for (const [a, b, ok] of [[3, 3, true], [3, 4, true], [5, 4, true], [4, 2, false], [2, 4, false]] as const) {
      expect(sameAnswerAsTail(a, b)).toBe(ok);
    }
  });
});

describe("mutashabihat alignment script (scripts/mutashabihat-align.mjs)", () => {
  type Rebuilt = {
    status: "rebuilt" | "relabelled" | "kept";
    relabel?: { surah: number; ayah: number };
    segments: { pre: string; similar: string; post: string };
    change?: { gapsLeft: { pre: number; post: number }; cut: number[]; restored: number; added: number };
    words: Record<string, string> | null;
  };
  const SCRIPT = `
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [root, cases] = [process.argv[1], JSON.parse(process.argv[2])];
const { rebuildRef } = await import(root + "/scripts/mutashabihat-align.mjs");
const db = new DatabaseSync(root + "/assets/data/quran.db", { readOnly: true });
const verses = new Map(); const counts = new Map(); const ordered = [];
for (const row of db.prepare("SELECT surah, ayah, text_uthmani FROM quran_text ORDER BY surah, ayah").all()) {
  const list = row.text_uthmani.split(/\\s+/).filter(Boolean);
  verses.set(row.surah + ":" + row.ayah, list);
  counts.set(row.surah, Math.max(counts.get(row.surah) ?? 0, row.ayah));
  ordered.push([row.surah, row.ayah, list]);
}
const quran = { ayahWords: (s, a) => verses.get(s + ":" + a), ayahCount: (s) => counts.get(s), basmala: verses.get("1:1"), allAyat: () => ordered };
const source = JSON.parse(fs.readFileSync(root + "/assets/data/mutashabihat/nourquran_hafiz.json", "utf8"));
const words = (key, from, to) => verses.get(key).slice(from, to).join(" ");
console.log(JSON.stringify(cases.map((c) => {
  let ref = c.ref, siblings = [];
  if (c.source) {
    const refs = source.similar_groups.find((g) => g.id === c.source[0]).refs;
    ref = refs[c.source[1]];
    siblings = refs.filter((other) => other !== ref).map((other) => other.similar_text);
  }
  if (c.made) ref = { surah: c.made.surah, ayah: c.made.ayah, ...Object.fromEntries(Object.entries(c.made.parts).map(([k, v]) => [k + "_text", v.map((p) => words(...p)).join(" ")])) };
  const r = rebuildRef(ref, quran, siblings);
  return { status: r.status, relabel: r.relabel, segments: r.segments, change: r.change, words: c.expect ? Object.fromEntries(Object.entries(c.expect).map(([k, p]) => [k, p.map((q) => words(...q)).join(" ")])) : null };
})));
`;

  it("fills short skips, leaves long join skips open, cuts interior skips, removes foreign text, and relabels misplaced refs", () => {
    const cases = [
      { source: ["nq-sim-052faae2cfb3fd", 1], expect: { pre: [["45:29"]], post: [["45:30", 5], ["45:31", 0, 8]] } },
      { source: ["nq-sim-9da9670d95133e", 2], expect: { pre: [["2:216", -5]], similar: [["2:217", 0, 6]], post: [["2:218", 0, 6]] } },
      { made: { surah: 2, ayah: 255, parts: { pre: [], similar: [["2:255", 0, 4]], post: [["2:255", 4, 9], ["2:255", 25, 31]] } }, expect: { post: [["2:255", 4, 9]] } },
      { source: ["nq-sim-f7544313788ff1", 1], expect: { similar: [["5:41", 0, 8]], post: [["5:41", 8, 16]] } },
      { source: ["nq-sim-6b0cb090bae7db", 1], expect: { pre: [["2:264", 18]], similar: [["2:265", 0, 4]], post: [["2:265", 4, 13]] } },
      { source: ["nq-sim-7d0576c830de2e", 2], expect: { pre: [["101:5"]], similar: [["101:6"], ["101:7"]], post: [["101:8"], ["101:9"]] } },
      { source: ["nq-sim-8e5f9a9baad24c", 0], expect: { similar: [["26:1"], ["26:2"]] } },
    ];
    const results: Rebuilt[] = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", SCRIPT, ROOT, JSON.stringify(cases)], { encoding: "utf8" }),
    );
    expect(results[0]).toMatchObject({ status: "rebuilt", segments: { pre: results[0].words!.pre, post: results[0].words!.post }, change: { restored: 14 } });
    expect(results[1].change!.gapsLeft).toEqual({ pre: 0, post: 51 });
    expect(results[1].segments).toEqual(results[1].words);
    expect(results[2].segments.post).toBe(results[2].words!.post);
    expect(results[2].change!.cut).toHaveLength(6);
    expect(results[2].change!.gapsLeft).toEqual({ pre: 0, post: 0 });
    expect(results[3]).toMatchObject({ segments: { similar: results[3].words!.similar, post: results[3].words!.post }, change: { added: 0 } });
    expect(results[4]).toMatchObject({ status: "relabelled", relabel: { surah: 2, ayah: 265 }, segments: results[4].words });
    expect(results[5]).toMatchObject({ status: "relabelled", relabel: { surah: 101, ayah: 6 }, segments: results[5].words });
    expect(results[6]).toMatchObject({ status: "rebuilt", segments: { similar: results[6].words!.similar } });
  });
});

describe("bundled similar-verse corpus integrity", () => {
  type Ref = { group_id: string; sort_order: number; surah: number; ayah: number; surah_name_ar: string | null; tail_5: string | null; pre_text: string | null; similar_text: string | null; post_text: string | null };
  type Group = { id: string; kind: "similar" | "tail"; cue: string; source: string; sort_order: number };
  type SourceGroup = { id: string; refs?: { surah: unknown; ayah: unknown }[] };

  const source = readJson<{ similar_groups: SourceGroup[]; tail_groups: SourceGroup[] }>("assets/data/mutashabihat/nourquran_hafiz.json");
  const sourceRefs = new Map(
    [...source.similar_groups, ...source.tail_groups].map((g) => [
      g.id,
      (g.refs ?? []).filter((r) => Number.isInteger(r.surah) && Number.isInteger(r.ayah)),
    ]),
  );
  const words = (text: string | null) => (text ?? "").split(/\s+/).filter(Boolean);
  const db = new DatabaseSync(path.join(DATA, "quran.db"), { readOnly: true });
  const ayat = db.prepare("SELECT surah, ayah, text_uthmani FROM quran_text ORDER BY surah, ayah").all() as { surah: number; ayah: number; text_uthmani: string }[];
  const groups = db.prepare("SELECT id, kind, cue, source, sort_order FROM mutashabihat_groups ORDER BY sort_order").all() as Group[];
  const refs = db
    .prepare(`SELECT r.group_id, r.sort_order, r.surah, r.ayah, r.surah_name_ar, r.tail_5, r.pre_text, r.similar_text, r.post_text
      FROM mutashabihat_refs r JOIN mutashabihat_groups g ON g.id = r.group_id ORDER BY g.sort_order, r.sort_order`)
    .all() as Ref[];
  db.close();
  const kinds = new Map(groups.map((g) => [g.id, g.kind]));
  const similarRefs = refs.filter((r) => kinds.get(r.group_id) === "similar");

  const startsOf = (run: readonly string[], text: readonly { word: string }[]) => {
    const out: number[] = [];
    for (let at = 0; at + run.length <= text.length; at += 1) {
      if (run.every((w, k) => text[at + k].word === w)) out.push(at);
    }
    return out;
  };
  const allowedSkip = (skip: number) => skip === 0 || skip > 12;

  it("keeps every similar ref as exact Uthmani word runs with skips > 12", () => {
    const basmala = words(ayat[0].text_uthmani);
    const wordsByAyah = new Map(ayat.map((row) => [`${row.surah}:${row.ayah}`, words(row.text_uthmani)]));
    const failures = similarRefs.flatMap((ref) => {
      const [pre, similar, post] = [ref.pre_text, ref.similar_text, ref.post_text].map(words);
      if (!similar.length) return [`${ref.group_id}#${ref.sort_order}: no similar words`];
      const text: { word: string; ayah: number }[] = [];
      if (ref.surah !== 1 && ref.surah !== 9 && ref.ayah - 3 <= 0) for (const word of basmala) text.push({ word, ayah: 0 });
      for (let a = ref.ayah - 3; a <= ref.ayah + 3; a += 1) {
        const list = wordsByAyah.get(`${ref.surah}:${a}`);
        if (!list) continue;
        for (const word of list) text.push({ word, ayah: a });
      }
      const fits = startsOf(similar, text).some((start) => {
        const end = start + similar.length;
        if (!text.slice(start, end).some((w) => w.ayah === ref.ayah)) return false;
        const preFits = !pre.length || startsOf(pre, text).some((at) => at + pre.length <= start && allowedSkip(start - at - pre.length));
        const postFits = !post.length || startsOf(post, text).some((at) => at >= end && allowedSkip(at - end));
        return preFits && postFits;
      });
      return fits ? [] : [`${ref.group_id}#${ref.sort_order} (${ref.surah}:${ref.ayah})`];
    });
    expect(similarRefs).toHaveLength(1738);
    expect(failures).toEqual([]);
  });

  it("preserves sort orders, relabels into new slots, enforces exclusions, retires empty slots, and matches rows JSON", () => {
    const moved: string[] = [];
    const relabelled: string[] = [];
    const versesPerGroup = new Map<string, Set<string>>();
    for (const ref of refs) {
      const list = sourceRefs.get(ref.group_id === BOOK_GROUP ? DOUBT_GROUP : ref.group_id) ?? [];
      const was = list[ref.sort_order];
      if (ref.sort_order >= list.length) relabelled.push(`${ref.group_id}#${ref.sort_order} ${ref.surah}:${ref.ayah}`);
      else if (was.surah !== ref.surah || was.ayah !== ref.ayah) moved.push(`${ref.group_id}#${ref.sort_order}`);
      const set = versesPerGroup.get(ref.group_id) ?? new Set<string>();
      set.add(`${ref.surah}:${ref.ayah}`);
      versesPerGroup.set(ref.group_id, set);
    }
    expect(moved).toEqual([]);
    expect(relabelled).toHaveLength(21);
    expect(relabelled).toEqual(expect.arrayContaining([
      "nq-tail-e3a870147c9f10#7 3:94", "nq-tail-29827878016486#3 11:17", "nq-sim-6b0cb090bae7db#2 2:265",
      "nq-sim-1b532f39044afd#3 11:13", "nq-sim-7d0576c830de2e#3 7:8", "nq-sim-7d0576c830de2e#4 23:102", "nq-sim-7d0576c830de2e#5 101:6",
    ]));
    expect(refs.some((r) => r.group_id === "nq-sim-6b0cb090bae7db" && r.sort_order === 1)).toBe(false);
    expect(refs.some((r) => r.group_id === "nq-sim-7d0576c830de2e" && r.sort_order === 2)).toBe(false);
    expect(groups.filter((g) => (versesPerGroup.get(g.id)?.size ?? 0) < 2)).toEqual([]);

    const exclusions = readJson<{ refs_by_group: Record<string, string[]>; excluded_slots: Record<string, number[]> }>("scripts/mutashabihat-ref-exclusions.json");
    for (const [groupId, excluded] of Object.entries(exclusions.refs_by_group)) {
      const original = (sourceRefs.get(groupId) ?? []).map((ref, slot) => [slot, `${ref.surah}:${ref.ayah}`] as const);
      expect(original.map(([, a]) => a)).toEqual(expect.arrayContaining(excluded));
      const remaining = original.filter(([, a]) => !excluded.includes(a));
      const keepGroup = new Set(remaining.map(([, a]) => a)).size >= 2;
      expect(kinds.has(groupId)).toBe(keepGroup);
      expect(refs.filter((r) => r.group_id === groupId).map((r) => [r.sort_order, `${r.surah}:${r.ayah}`])).toEqual(keepGroup ? remaining : []);
    }

    const retiredArr = readJson<{ cards: string[] }>("assets/data/mutashabihat/nourquran_hafiz_retired_cards.json").cards;
    const retired = new Set(retiredArr);
    for (const [id, slots] of Object.entries(exclusions.excluded_slots)) {
      for (const slot of slots) expect(retiredArr).toContain(similarCardId("similar", id, slot));
    }
    expect(refs.filter((r) => r.group_id === BOOK_GROUP).map((r) => [r.sort_order, r.surah, r.ayah])).toEqual([[0, 2, 2], [5, 10, 37], [9, 32, 2]]);
    expect(refs.filter((r) => r.group_id === DOUBT_GROUP).map((r) => r.sort_order)).toEqual([1, 2, 3, 4, 6, 8, 11]);
    for (const r of refs.filter((r) => r.group_id === BOOK_GROUP || r.group_id === DOUBT_GROUP)) {
      expect(similarCardId("similar", r.group_id, r.sort_order)).toBe(`mutashabihat:${DOUBT_GROUP}:${r.sort_order}`);
    }

    const tailIds = new Set(source.tail_groups.map((g) => g.id));
    const cardId = (groupId: string, sortOrder: number) => similarCardId(tailIds.has(groupId) ? "tail" : "similar", groupId, sortOrder);
    const live = new Map(refs.map((r) => [cardId(r.group_id, r.sort_order), `${r.surah}:${r.ayah}`]));
    const unlisted: string[] = [];
    for (const [groupId, list] of sourceRefs) {
      if (list.length < 2) continue;
      list.forEach((ref, sortOrder) => {
        const id = cardId(groupId, sortOrder);
        if (live.get(id) !== `${ref.surah}:${ref.ayah}` && !retired.has(id)) unlisted.push(id);
      });
    }
    expect(unlisted).toEqual([]);
    expect([...retired].filter((id) => live.has(id))).toEqual([]);
    expect([...retired].filter((id) => !/^(mutashabihat|similar-tail):[^:]+:\d+$/.test(id))).toEqual([]);
    expect([...retired]).toEqual(expect.arrayContaining(["mutashabihat:nq-sim-6b0cb090bae7db:1", "mutashabihat:nq-sim-7d0576c830de2e:2"]));
    expect(retired.size).toBe(238);

    const parsed = parseMutashabihatRows(rowsFileData);
    expect(parsed.version).toBe(MUTASHABIHAT_DATA_VERSION);
    expect(createHash("sha256").update(JSON.stringify({ groups: parsed.groups, refs: parsed.refs })).digest("hex").slice(0, 16)).toBe(parsed.version);
    expect(parsed.groups).toEqual(groups.map((g) => [g.id, g.kind, g.cue, g.source, g.sort_order]));
    const fromFile = new Map(parsed.refs.map((r) => [`${r[0]}#${r[1]}`, r]));
    expect(fromFile.size).toBe(refs.length);
    for (const r of refs) {
      expect(fromFile.get(`${r.group_id}#${r.sort_order}`)).toEqual([
        r.group_id, r.sort_order, r.surah, r.ayah, r.surah_name_ar, r.tail_5, r.pre_text, r.similar_text, r.post_text,
      ]);
    }
  });
});

describe("mutashabihat launch refresh and parser validation", () => {
  const AYAT: Record<number, string> = {
    261: quranByKey.get("2:261")!.text_uthmani,
    264: quranByKey.get("2:264")!.text_uthmani,
    265: quranByKey.get("2:265")!.text_uthmani,
  };
  const words = (ayah: number, from: number, to?: number) => AYAT[ayah].split(" ").slice(from, to).join(" ");
  const GROUP = "nq-sim-6b0cb090bae7db";
  const TAIL = "nq-tail-test";
  const groups = [
    [GROUP, "similar", "وَمَثَلُ ٱلَّذِينَ يُنفِقُونَ أَمْوَٰلَهُمُ", "nourquran:similars", 0],
    [TAIL, "tail", "عَلِيمٌ", "nourquran:tails", 1],
  ] as const;
  const tailRefs = [
    [TAIL, 0, 2, 261, "البقرة", "وٱلله وسع عليم", null, null, null],
    [TAIL, 1, 2, 265, "البقرة", "بما تعملون بصير", null, null, null],
  ] as const;
  const OLD_REFS = [
    [GROUP, 0, 2, 261, "البقرة", "ينفقون", "وَٱعْلَمْ أَنَّ ٱللَّهَ عَزِيزٌ حَكِيمٌۭ", words(261, 0, 3), words(261, 1, 8)],
    [GROUP, 1, 2, 264, "البقرة", "بربوة", words(264, 18), words(265, 0, 4), words(265, 4, 13)],
    ...tailRefs,
  ];
  const NEW_REFS = [
    [GROUP, 0, 2, 261, "البقرة", "ينفقون", "وَٱعْلَمْ أَنَّ ٱللَّهَ عَزِيزٌ حَكِيمٌ", words(261, 0, 3), words(261, 3, 8)],
    [GROUP, 2, 2, 265, "البقرة", "بربوة", words(264, 18), words(265, 0, 4), words(265, 4, 13)],
    ...tailRefs,
  ];
  const rowsFile = (version = MUTASHABIHAT_DATA_VERSION, refs: readonly (readonly unknown[])[] = NEW_REFS) => ({
    schema_version: "1.0", version, groups, refs,
  });

  let store: OutboxDatabase;

  const seedRefs = (rows: readonly (readonly unknown[])[]) => {
    const g = store.sql.prepare("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES (?, ?, ?, ?, ?)");
    for (const row of groups) g.run(...row);
    const r = store.sql.prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, tail_5, pre_text, similar_text, post_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const row of rows) r.run(...(row as never[]));
  };
  const seedCard = (id: string, reps: number) => {
    insertRow(store.sql, "study_cards", makeStudyCardRow(id, {
      deck_id: SMART_DECK_IDS.mutashabihat, due: "2026-11-20T00:00:00.000Z", stability: 9.5, difficulty: 4.2,
      elapsed_days: 3, scheduled_days: 9, reps, last_review: "2026-11-11T00:00:00.000Z", created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-11-11T00:00:00.000Z",
    }));
    const log = store.sql.prepare("INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at) VALUES (?, 3, 2, '2026-11-20T00:00:00.000Z', 9.5, 4.2, 3, 9, ?)");
    for (let k = 0; k < reps; k += 1) log.run(id, `2026-11-0${k + 1}T08:00:00.000Z`);
  };
  const card = (id: string) => store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(id) as Record<string, unknown>;
  const queue = () => store.sql.prepare("SELECT table_name, operation, row_id FROM sync_queue ORDER BY id").all();
  const logCount = (id: string) => (store.sql.prepare("SELECT COUNT(*) AS n FROM study_log WHERE card_id = ?").get(id) as { n: number }).n;
  const refsNow = () => store.sql.prepare("SELECT group_id, sort_order, surah, ayah FROM mutashabihat_refs ORDER BY group_id, sort_order").all();

  beforeEach(async () => {
    store = await openOutboxDatabase();
    store.sql.exec("INSERT INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (2, 'البقرة', 'Al-Baqarah', 286, 'Madaniyah')");
    const ayah = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (2, ?, ?, ?, ?, 44)");
    for (const [number, text] of Object.entries(AYAT)) {
      ayah.run(Number(number), text, text, text.split(" ").map((_, i) => `G${number}-${i}`).join(" "));
    }
  });
  afterEach(async () => { await store.close(); });

  it("replaces old rows, retires orphaned cards, updates drift pairs, handles late arrivals, and is idempotent", async () => {
    seedRefs(OLD_REFS);
    seedCard(`mutashabihat:${GROUP}:0`, 2);
    seedCard(`mutashabihat:${GROUP}:1`, 3);
    seedCard("2:255", 1);

    expect((await getSmartCardContent(store.db, `mutashabihat:${GROUP}:1`))?.targetRef).toMatchObject({ surah: 2, ayah: 264, similarText: words(265, 0, 4) });
    expect((await similarPair(store.db, { surah: 2, ayah: 261 }, { surah: 2, ayah: 264 }))?.sibling).toMatchObject({ ayah: 264, similar: words(265, 0, 4) });
    const kept = card(`mutashabihat:${GROUP}:0`);

    await expect(refreshMutashabihatRows(store.db, async () => rowsFile())).resolves.toEqual({ replaced: true, retiredCards: [`mutashabihat:${GROUP}:1`] });
    expect(refsNow()).toEqual([
      { group_id: GROUP, sort_order: 0, surah: 2, ayah: 261 }, { group_id: GROUP, sort_order: 2, surah: 2, ayah: 265 },
      { group_id: TAIL, sort_order: 0, surah: 2, ayah: 261 }, { group_id: TAIL, sort_order: 1, surah: 2, ayah: 265 },
    ]);
    expect(card(`mutashabihat:${GROUP}:1`).deleted_at).toEqual(expect.any(String));
    expect(queue()).toEqual([{ table_name: "study_cards", operation: "DELETE", row_id: `mutashabihat:${GROUP}:1` }]);
    expect(logCount(`mutashabihat:${GROUP}:1`)).toBe(3);
    expect(card(`mutashabihat:${GROUP}:0`)).toEqual(kept);
    expect(card("2:255").deleted_at).toBeNull();
    await expect(getSmartCardContent(store.db, `mutashabihat:${GROUP}:1`)).resolves.toBeNull();
    expect((await getSmartCardContent(store.db, `mutashabihat:${GROUP}:2`))?.targetRef).toMatchObject({ surah: 2, ayah: 265, similarText: words(265, 0, 4) });
    putSetting(store.sql, "habit_declared_whole_quran", "true", "2026-11-01");
    await expect(getSmartDeckCandidateCardIds(store.db, SMART_DECK_IDS.mutashabihat)).resolves.toEqual([`mutashabihat:${GROUP}:0`, `mutashabihat:${GROUP}:2`]);
    expect(store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(MUTASHABIHAT_VERSION_SETTING)).toEqual({ value: MUTASHABIHAT_DATA_VERSION });

    await expect(similarPair(store.db, { surah: 2, ayah: 261 }, { surah: 2, ayah: 264 })).resolves.toBeNull();
    expect(await similarPair(store.db, { surah: 2, ayah: 261 }, { surah: 2, ayah: 265 })).toMatchObject({ groupId: GROUP, sibling: { ayah: 265, similar: words(265, 0, 4) } });

    // No-op when already current
    const load = jest.fn(async () => rowsFile());
    const queuedBefore = queue().length;
    await expect(refreshMutashabihatRows(store.db, load)).resolves.toEqual({ replaced: false, retiredCards: [] });
    expect(load).not.toHaveBeenCalled();
    expect(queue()).toHaveLength(queuedBefore);

    // Late arrival of retired slot card after version recorded
    store.sql.prepare("DELETE FROM study_cards WHERE id = ?").run(`mutashabihat:${GROUP}:1`);
    seedCard(`mutashabihat:${GROUP}:1`, 0);
    store.sql.exec("DELETE FROM sync_queue");
    await expect(refreshMutashabihatRows(store.db, load)).resolves.toEqual({ replaced: false, retiredCards: [`mutashabihat:${GROUP}:1`] });
    expect(load).not.toHaveBeenCalled();
    expect(card(`mutashabihat:${GROUP}:1`).deleted_at).toEqual(expect.any(String));
    expect(queue()).toEqual([{ table_name: "study_cards", operation: "DELETE", row_id: `mutashabihat:${GROUP}:1` }]);
    expect(logCount(`mutashabihat:${GROUP}:1`)).toBe(3);
    expect(card(`mutashabihat:${GROUP}:0`)).toEqual(kept);
    expect(card("2:255").deleted_at).toBeNull();
  });

  it("refuses stale/malformed files without writing, handles current new installs and empty tables, and validates rows", async () => {
    seedRefs(OLD_REFS);
    seedCard(`mutashabihat:${GROUP}:1`, 3);
    await expect(refreshMutashabihatRows(store.db, async () => rowsFile("0000000000000000"))).rejects.toThrow(/version/);
    const unaligned = NEW_REFS.map((row) => (row[1] === 2 && row[0] === GROUP ? [...row.slice(0, 7), "", row[8]] : row));
    await expect(refreshMutashabihatRows(store.db, async () => rowsFile(undefined, unaligned))).rejects.toThrow(/similar words/);
    expect(refsNow()).toContainEqual({ group_id: GROUP, sort_order: 1, surah: 2, ayah: 264 });
    expect(card(`mutashabihat:${GROUP}:1`).deleted_at).toBeNull();
    expect(queue()).toEqual([]);

    // New install already matching NEW_REFS
    store.sql.exec("DELETE FROM mutashabihat_refs; DELETE FROM mutashabihat_groups; DELETE FROM study_cards;");
    seedRefs(NEW_REFS);
    seedCard(`mutashabihat:${GROUP}:2`, 1);
    await expect(refreshMutashabihatRows(store.db, async () => rowsFile())).resolves.toEqual({ replaced: false, retiredCards: [] });
    expect(queue()).toEqual([]);
    expect(card(`mutashabihat:${GROUP}:2`).deleted_at).toBeNull();

    // Empty tables filled from rows file
    store.sql.exec("DELETE FROM mutashabihat_refs; DELETE FROM mutashabihat_groups; DELETE FROM user_settings;");
    await expect(refreshMutashabihatRows(store.db, async () => rowsFile())).resolves.toMatchObject({ replaced: true });
    expect(refsNow()).toHaveLength(NEW_REFS.length);

    expect(() => parseMutashabihatRows(rowsFile())).not.toThrow();
    expect(() => parseMutashabihatRows(rowsFile(undefined, [[GROUP, 0, 2, 261, null, null, "x", "   ", "y"]]))).toThrow(/similar words/);
    expect(() => parseMutashabihatRows(rowsFile(undefined, [["missing", 0, 2, 261, null, null, null, null, null]]))).toThrow(/no group/);
    expect(() => parseMutashabihatRows({ ...rowsFile(), schema_version: "2.0" })).toThrow(/Unsupported/);
  });
});
