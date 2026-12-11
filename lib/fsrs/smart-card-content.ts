import type { DatabaseExecutor } from "@/lib/database/types";
import { ayahGlyphs, glyphsBeforeWord, glyphsForWords, glyphsFromWord } from "@/lib/mushaf/glyph-words";
import { matchingRecallId } from "./matching-recalls";
import { parseSimilarCardId } from "./similar-card-id";
import { mutashabihatFront, splitQuranWords, tailHiddenWordCount } from "./similar-card-text";
import { SMART_DECK_IDS, type SmartDeckId } from "./smart-deck-filters";

export type SmartCardKind = "mutashabihat" | "similarTail" | "qiraat" | "asbab";

export type SmartDeckRef = {
  groupId: string | null;
  sortOrder: number;
  surah: number;
  ayah: number;
  surahNameAr: string;
  surahNameEn: string;
  tail5: string | null;
  textUthmani: string;
  textClean: string;
  textQcf2: string;
  v2Page: number;
  preText?: string | null;
  similarText?: string | null;
  postText?: string | null;
};

export type SmartCardContent = {
  kind: SmartCardKind;
  cue: string;
  targetRef: SmartDeckRef;
  refs: SmartDeckRef[];
  promptContextQcf2?: string;
  promptContextUthmani?: string;
  promptContextV2Page?: number;
  promptQcf2?: string;
  promptUthmani?: string;
  hiddenAnswerQcf2?: string;
  hiddenAnswerUthmani?: string;
  prefixWordCount?: number;
  needsExplicitRefLabel?: boolean;
  /** What the back answers. "rest": the target ayah after the front (hiddenAnswer*). "nextAyah": the front is
   * the whole ayah; the answer is the ayah after it (nextAyah). "surahEnd": the front is the whole last ayah of
   * its surah; the answer is that the surah ends there. */
  answerKind?: "rest" | "nextAyah" | "surahEnd";
  nextAyah?: { surah: number; ayah: number; textQcf2: string; textUthmani: string; v2Page: number };
  qiraatText?: string;
  qiraatGroup?: string[];
  asbabOccasions?: string[];
  asbabGroup?: string[];
  asbabSource?: string;
};

export async function getSmartCardContent(db: DatabaseExecutor, cardId: string): Promise<SmartCardContent | null> {
  if (cardId.startsWith("mutashabihat:")) {
    const parsed = parseSimilarCardId(cardId);
    if (!parsed) return null;
    const content = await getMutashabihatCardContent(db, parsed.groupId, parsed.sortOrder, "mutashabihat");
    const otherId = matchingRecallId(cardId);
    if (!content || !otherId) return content;
    const other = parseSimilarCardId(otherId);
    if (!other) return content;
    const comparison = await getMutashabihatCardContent(db, other.groupId, other.sortOrder, "mutashabihat");
    if (!comparison) return content;
    // Build each front in its own source group before collecting partners for the back.
    // Start with the selected target, so it occurs once and keeps its original identity.
    const refs = new Map<string, SmartDeckRef>();
    for (const ref of [content.targetRef, ...content.refs, ...comparison.refs]) {
      const key = `${ref.surah}:${ref.ayah}`;
      if (!refs.has(key)) refs.set(key, ref);
    }
    return { ...content, cue: [...new Set([content.cue, comparison.cue])].join("\n"), refs: [...refs.values()] };
  }
  if (cardId.startsWith("similar-tail:")) {
    const parsed = parseSimilarCardId(cardId);
    if (!parsed) return null;
    return getMutashabihatCardContent(db, parsed.groupId, parsed.sortOrder, "similarTail");
  }
  if (cardId.startsWith("qiraat:") || cardId.startsWith("asbab:")) {
    const [prefix, surahRaw, ayahRaw] = cardId.split(":");
    const surah = parseInt(surahRaw, 10);
    const ayah = parseInt(ayahRaw, 10);
    if (!Number.isFinite(surah) || !Number.isFinite(ayah)) return null;
    type SingleAyahRow = {
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      ayah_group: string | null;
    };
    const buildRef = (row: SingleAyahRow): SmartDeckRef => ({
      groupId: null,
      sortOrder: 0,
      surah,
      ayah,
      surahNameAr: row.name_arabic,
      surahNameEn: row.name_english,
      tail5: null,
      textUthmani: row.text_uthmani,
      textClean: row.text_clean,
      textQcf2: row.text_qcf2,
      v2Page: row.v2_page,
    });
    if (prefix === "qiraat") {
      const row = await db.getFirstAsync<SingleAyahRow & { qiraat_text: string }>(
        `SELECT qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page, s.name_arabic, s.name_english,
                qe.text AS qiraat_text, qe.ayah_group
           FROM qiraat_encyclopedia qe
           JOIN quran_text qt ON qt.surah = qe.surah AND qt.ayah = qe.ayah
           JOIN surahs s ON s.number = qe.surah
          WHERE qe.surah = ? AND qe.ayah = ? AND TRIM(COALESCE(qe.text, '')) != ''`,
        [surah, ayah],
      );
      if (!row) return null;
      const ref = buildRef(row);
      return {
        kind: "qiraat",
        cue: `${surah}:${ayah}`,
        targetRef: ref,
        refs: [ref],
        qiraatText: row.qiraat_text,
        qiraatGroup: parseStringArray(row.ayah_group),
      };
    }
    const row = await db.getFirstAsync<SingleAyahRow & { occasions_json: string; source: string | null }>(
      `SELECT qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page, s.name_arabic, s.name_english,
              an.occasions_json, an.ayah_group, an.source
         FROM asbab_al_nuzul an
         JOIN quran_text qt ON qt.surah = an.surah AND qt.ayah = an.ayah
         JOIN surahs s ON s.number = an.surah
        WHERE an.surah = ? AND an.ayah = ? AND TRIM(COALESCE(an.occasions_json, '')) != ''`,
      [surah, ayah],
    );
    if (!row) return null;
    const occasions = parseStringArray(row.occasions_json).filter((text) => text.trim().length > 0);
    if (occasions.length === 0) return null;
    const ref = buildRef(row);
    return {
      kind: "asbab",
      cue: `${surah}:${ayah}`,
      targetRef: ref,
      refs: [ref],
      asbabOccasions: occasions,
      asbabGroup: parseStringArray(row.ayah_group),
      asbabSource: row.source ?? undefined,
    };
  }
  return null;
}

async function getMutashabihatCardContent(
  db: DatabaseExecutor,
  groupId: string,
  targetSortOrder: number,
  kind: "mutashabihat" | "similarTail",
): Promise<SmartCardContent | null> {
  const rows = await db.getAllAsync<{
    cue: string;
    group_id: string;
    ref_sort_order: number;
    ref_surah: number;
    ref_ayah: number;
    surah_name_ar: string | null;
    tail_5: string | null;
    text_uthmani: string;
    text_clean: string;
    text_qcf2: string;
    text_search: string;
    v2_page: number;
    name_arabic: string;
    name_english: string;
    ayah_count: number;
    pre_text: string | null;
    similar_text: string | null;
    post_text: string | null;
  }>(
    `SELECT g.cue, g.id AS group_id, r.sort_order AS ref_sort_order,
            r.surah AS ref_surah, r.ayah AS ref_ayah, r.surah_name_ar, r.tail_5,
            r.pre_text, r.similar_text, r.post_text,
            qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.text_search, qt.v2_page,
            s.name_arabic, s.name_english, s.ayah_count
       FROM mutashabihat_groups g
       JOIN mutashabihat_refs r ON r.group_id = g.id
       JOIN quran_text qt ON qt.surah = r.surah AND qt.ayah = r.ayah
       JOIN surahs s ON s.number = r.surah
      WHERE g.id = ?
      ORDER BY r.sort_order`,
    [groupId],
  );
  if (rows.length === 0) return null;
  const refs: SmartDeckRef[] = rows.map((row) => ({
    groupId: row.group_id,
    sortOrder: row.ref_sort_order,
    surah: row.ref_surah,
    ayah: row.ref_ayah,
    surahNameAr: row.surah_name_ar ?? row.name_arabic,
    surahNameEn: row.name_english,
    tail5: row.tail_5,
    textUthmani: row.text_uthmani,
    textClean: row.text_clean,
    textQcf2: row.text_qcf2,
    v2Page: row.v2_page,
    preText: row.pre_text,
    similarText: row.similar_text,
    postText: row.post_text,
  }));
  const targetIndex = refs.findIndex((ref) => ref.sortOrder === targetSortOrder);
  if (targetIndex < 0) return null;
  const targetRef = refs[targetIndex];
  const targetRow = rows[targetIndex];

  if (kind === "similarTail") {
    const prompt = buildTailPrompt(rows[0].cue, targetRef);
    if (!prompt) return null;
    return {
      kind,
      cue: rows[0].cue,
      targetRef,
      refs,
      ...prompt,
    };
  }

  const { plainWordCount, previousAyah, ...prompt } = buildMutashabihatPrompt(targetRef, refs, rows[0].cue);
  const wholeAyah = prompt.answerKind !== "rest";
  // A front its group tells apart can still open another ayah elsewhere in the Quran; it is named too.
  // So is a whole first ayah, which has no ayah before it to set the scene: the label names its surah.
  const needsExplicitRefLabel =
    prompt.needsExplicitRefLabel ||
    (wholeAyah && targetRef.ayah === 1) ||
    (await frontOpensAnotherAyah(db, targetRef, targetRow.text_search, plainWordCount));
  const answerKind = wholeAyah && targetRef.ayah >= targetRow.ayah_count ? "surahEnd" : prompt.answerKind;
  const nextAyah = answerKind === "nextAyah" ? await getAyahPromptText(db, targetRef.surah, targetRef.ayah + 1) : null;
  // The ayah before sets the scene for a front that names its ayah or asks what follows it. A surah's
  // first ayah has none: the label names the surah instead.
  const previousAyahContext =
    (previousAyah ?? (wholeAyah || needsExplicitRefLabel)) ? await getPreviousAyahPromptContext(db, targetRef) : null;

  return {
    kind,
    cue: rows[0].cue,
    targetRef,
    refs,
    ...(previousAyahContext
      ? {
          promptContextQcf2: previousAyahContext.textQcf2,
          promptContextUthmani: previousAyahContext.textUthmani,
          promptContextV2Page: previousAyahContext.v2Page,
        }
      : {}),
    ...prompt,
    needsExplicitRefLabel,
    answerKind,
    ...(nextAyah ? { nextAyah: { surah: targetRef.surah, ayah: targetRef.ayah + 1, ...nextAyah } } : {}),
  };
}

/**
 * Whether the front's words (`plainWordCount` of them), in the diacritic-free `text_search` text, open another ayah of the
 * Quran. One lookup on the indexed column: the ayah whose text is the front, or starts with it and a
 * space ("!" is the character after the space). An empty `text_search` (a database not yet
 * migrated) reads as no.
 */
async function frontOpensAnotherAyah(
  db: DatabaseExecutor,
  targetRef: SmartDeckRef,
  textSearch: string | null | undefined,
  plainWordCount: number,
): Promise<boolean> {
  const words = (textSearch ?? "").split(" ").filter(Boolean);
  if (!plainWordCount || words.length === 0) return false;
  const front = words.slice(0, plainWordCount).join(" ");
  const row = await db.getFirstAsync<{ surah: number }>(
    `SELECT surah FROM quran_text
      WHERE (text_search = ? OR (text_search >= ? AND text_search < ?))
        AND NOT (surah = ? AND ayah = ?)
      LIMIT 1`,
    [front, `${front} `, `${front}!`, targetRef.surah, targetRef.ayah],
  );
  return !!row;
}

async function getAyahPromptText(
  db: DatabaseExecutor,
  surah: number,
  ayah: number,
): Promise<Pick<SmartDeckRef, "textQcf2" | "textUthmani" | "v2Page"> | null> {
  const row = await db.getFirstAsync<{ text_qcf2: string; text_uthmani: string; v2_page: number }>(
    "SELECT text_qcf2, text_uthmani, v2_page FROM quran_text WHERE surah = ? AND ayah = ?",
    [surah, ayah],
  );
  // Without page glyphs the ayah still shows in Unicode (empty glyphs and page 0 mean none).
  if (!row?.text_uthmani) return null;
  return {
    textQcf2: row.text_qcf2 ?? "",
    textUthmani: row.text_uthmani,
    v2Page: row.v2_page ?? 0,
  };
}

/** The ayah before the target in its own surah, or null for a surah's first ayah. */
async function getPreviousAyahPromptContext(
  db: DatabaseExecutor,
  targetRef: SmartDeckRef,
): Promise<Pick<SmartDeckRef, "textQcf2" | "textUthmani" | "v2Page"> | null> {
  if (targetRef.ayah <= 1) return null;
  return getAyahPromptText(db, targetRef.surah, targetRef.ayah - 1);
}

function buildTailPrompt(
  cue: string,
  targetRef: SmartDeckRef,
): Pick<
  SmartCardContent,
  "promptQcf2" | "promptUthmani" | "hiddenAnswerQcf2" | "hiddenAnswerUthmani" | "prefixWordCount"
> | null {
  const uthmaniWords = splitQuranWords(targetRef.textUthmani);
  const hiddenCount = tailHiddenWordCount(cue, targetRef.tail5, targetRef.textClean);
  const prefixWordCount = uthmaniWords.length - hiddenCount;
  if (prefixWordCount <= 0) return null;

  // Mark glyphs and one two-word glyph shift some page-font boundaries (lib/mushaf/glyph-words).
  // Where a boundary cannot be drawn in glyphs, both sides stay Unicode.
  const layout = ayahGlyphs(targetRef.surah, targetRef.ayah, targetRef.textQcf2, uthmaniWords.length);
  const promptQcf2 = layout ? glyphsBeforeWord(layout, prefixWordCount) : null;
  const hiddenAnswerQcf2 = layout ? glyphsFromWord(layout, prefixWordCount) : null;
  const drawable = promptQcf2 !== null && hiddenAnswerQcf2 !== null;
  return {
    promptQcf2: drawable ? promptQcf2 : undefined,
    promptUthmani: uthmaniWords.slice(0, prefixWordCount).join(" "),
    hiddenAnswerQcf2: drawable ? hiddenAnswerQcf2 : undefined,
    hiddenAnswerUthmani: uthmaniWords.slice(prefixWordCount).join(" "),
    prefixWordCount,
  };
}

/**
 * A similar-verse card's front (lib/fsrs/similar-card-text) and what its back answers: the rest of
 * the ayah, or, when the front is the whole ayah, the ayah after it.
 */
function buildMutashabihatPrompt(
  targetRef: SmartDeckRef,
  refs: SmartDeckRef[],
  cue: string,
): Pick<
  SmartCardContent,
  | "promptQcf2"
  | "promptUthmani"
  | "prefixWordCount"
  | "needsExplicitRefLabel"
  | "hiddenAnswerQcf2"
  | "hiddenAnswerUthmani"
> & { answerKind: "rest" | "nextAyah"; plainWordCount: number; previousAyah?: boolean } {
  const front = mutashabihatFront(targetRef, refs, cue);
  const uthmaniWords = splitQuranWords(targetRef.textUthmani);
  const prompt = {
    ...buildPhrasePrompt(targetRef, uthmaniWords, front.skipWords ?? 0, front.prefixWordCount),
    previousAyah: front.previousAyah,
  };
  if (front.prefixWordCount >= uthmaniWords.length) {
    return {
      ...prompt,
      needsExplicitRefLabel: front.needsExplicitRefLabel,
      plainWordCount: front.plainWordCount,
      answerKind: "nextAyah",
    };
  }
  // As on a tail card, the rest of the ayah is drawn in glyphs only when the front is too.
  const layout = ayahGlyphs(targetRef.surah, targetRef.ayah, targetRef.textQcf2, uthmaniWords.length);
  const hiddenAnswerQcf2 =
    layout && prompt.promptQcf2 !== undefined ? glyphsFromWord(layout, front.prefixWordCount) : null;
  return {
    ...prompt,
    needsExplicitRefLabel: front.needsExplicitRefLabel,
    plainWordCount: front.plainWordCount,
    answerKind: "rest",
    hiddenAnswerUthmani: uthmaniWords.slice(front.prefixWordCount).join(" "),
    hiddenAnswerQcf2: hiddenAnswerQcf2 ?? undefined,
  };
}

/**
 * The prompt's selected words in the page font through lib/mushaf/glyph-words, which keeps a hizb mark
 * with the first word. A whole ayah is all of its word glyphs even when its layout is unknown.
 */
function buildPhrasePrompt(targetRef: SmartDeckRef, uthmaniWords: string[], start: number, prefixWordCount: number) {
  const layout = ayahGlyphs(targetRef.surah, targetRef.ayah, targetRef.textQcf2, uthmaniWords.length);
  const wholeAyah = start === 0 && prefixWordCount === uthmaniWords.length;
  const promptQcf2 = layout
    ? glyphsForWords(layout, start, prefixWordCount)
    : wholeAyah
      ? splitQcf2Words(targetRef.textQcf2).slice(0, -1).join(" ")
      : null;
  return {
    promptQcf2: promptQcf2 ?? undefined,
    promptUthmani: uthmaniWords.slice(start, prefixWordCount).join(" "),
    prefixWordCount,
  };
}

function splitQcf2Words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/**
 * Batch-load SmartCardContent for a deck's cards using 1-2 bulk SQL queries instead of O(N)
 * point lookups. Returns null for decks that do not use SmartCardContent (e.g. retention).
 */
export async function loadSmartCardContentBatch(
  db: DatabaseExecutor,
  deckId: SmartDeckId,
  cardIds: readonly string[],
): Promise<Map<string, SmartCardContent> | null> {
  if (deckId === SMART_DECK_IDS.retention || cardIds.length === 0) return null;
  const result = new Map<string, SmartCardContent>();
  const wanted = new Set(cardIds);

  if (deckId === SMART_DECK_IDS.qiraat) {
    const rows = await db.getAllAsync<{
      surah: number;
      ayah: number;
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      qiraat_text: string;
      ayah_group: string | null;
    }>(
      `SELECT qe.surah, qe.ayah, qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page,
              s.name_arabic, s.name_english, qe.text AS qiraat_text, qe.ayah_group
         FROM qiraat_encyclopedia qe
         JOIN quran_text qt ON qt.surah = qe.surah AND qt.ayah = qe.ayah
         JOIN surahs s ON s.number = qe.surah
        WHERE TRIM(COALESCE(qe.text, '')) != ''`,
    );
    for (const row of rows) {
      const id = `qiraat:${row.surah}:${row.ayah}`;
      if (!wanted.has(id)) continue;
      const ref: SmartDeckRef = {
        groupId: null,
        sortOrder: 0,
        surah: row.surah,
        ayah: row.ayah,
        surahNameAr: row.name_arabic,
        surahNameEn: row.name_english,
        tail5: null,
        textUthmani: row.text_uthmani,
        textClean: row.text_clean,
        textQcf2: row.text_qcf2,
        v2Page: row.v2_page,
      };
      result.set(id, {
        kind: "qiraat",
        cue: `${row.surah}:${row.ayah}`,
        targetRef: ref,
        refs: [ref],
        qiraatText: row.qiraat_text,
        qiraatGroup: parseStringArray(row.ayah_group),
      });
    }
    return result;
  }

  if (deckId === SMART_DECK_IDS.reasonsOfRevelation) {
    const rows = await db.getAllAsync<{
      surah: number;
      ayah: number;
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      occasions_json: string;
      ayah_group: string | null;
      source: string | null;
    }>(
      `SELECT an.surah, an.ayah, qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.v2_page,
              s.name_arabic, s.name_english, an.occasions_json, an.ayah_group, an.source
         FROM asbab_al_nuzul an
         JOIN quran_text qt ON qt.surah = an.surah AND qt.ayah = an.ayah
         JOIN surahs s ON s.number = an.surah
        WHERE TRIM(COALESCE(an.occasions_json, '')) != ''`,
    );
    for (const row of rows) {
      const id = `asbab:${row.surah}:${row.ayah}`;
      if (!wanted.has(id)) continue;
      const occasions = parseStringArray(row.occasions_json).filter((text) => text.trim().length > 0);
      if (occasions.length === 0) continue;
      const ref: SmartDeckRef = {
        groupId: null,
        sortOrder: 0,
        surah: row.surah,
        ayah: row.ayah,
        surahNameAr: row.name_arabic,
        surahNameEn: row.name_english,
        tail5: null,
        textUthmani: row.text_uthmani,
        textClean: row.text_clean,
        textQcf2: row.text_qcf2,
        v2Page: row.v2_page,
      };
      result.set(id, {
        kind: "asbab",
        cue: `${row.surah}:${row.ayah}`,
        targetRef: ref,
        refs: [ref],
        asbabOccasions: occasions,
        asbabGroup: parseStringArray(row.ayah_group),
        asbabSource: row.source ?? undefined,
      });
    }
    return result;
  }

  if (deckId === SMART_DECK_IDS.similarTails || deckId === SMART_DECK_IDS.mutashabihat) {
    const dbKind = deckId === SMART_DECK_IDS.similarTails ? "tail" : "similar";
    const cardKind: "similarTail" | "mutashabihat" = deckId === SMART_DECK_IDS.similarTails ? "similarTail" : "mutashabihat";
    type GroupRow = {
      cue: string;
      group_id: string;
      ref_sort_order: number;
      ref_surah: number;
      ref_ayah: number;
      surah_name_ar: string | null;
      tail_5: string | null;
      text_uthmani: string;
      text_clean: string;
      text_qcf2: string;
      text_search: string;
      v2_page: number;
      name_arabic: string;
      name_english: string;
      ayah_count: number;
      pre_text: string | null;
      similar_text: string | null;
      post_text: string | null;
    };
    const [groupRows, allQuranRows] = await Promise.all([
      db.getAllAsync<GroupRow>(
        `SELECT g.cue, g.id AS group_id, r.sort_order AS ref_sort_order,
                r.surah AS ref_surah, r.ayah AS ref_ayah, r.surah_name_ar, r.tail_5,
                r.pre_text, r.similar_text, r.post_text,
                qt.text_uthmani, qt.text_clean, qt.text_qcf2, qt.text_search, qt.v2_page,
                s.name_arabic, s.name_english, s.ayah_count
           FROM mutashabihat_groups g
           JOIN mutashabihat_refs r ON r.group_id = g.id
           JOIN quran_text qt ON qt.surah = r.surah AND qt.ayah = r.ayah
           JOIN surahs s ON s.number = r.surah
          WHERE g.kind = ?
          ORDER BY g.id, r.sort_order`,
        [dbKind],
      ),
      cardKind === "mutashabihat"
        ? db.getAllAsync<{
            surah: number;
            ayah: number;
            text_search: string;
            text_qcf2: string;
            text_uthmani: string;
            v2_page: number;
          }>("SELECT surah, ayah, text_search, text_qcf2, text_uthmani, v2_page FROM quran_text ORDER BY text_search")
        : Promise.resolve([]),
    ]);

    const byGroup = new Map<string, { cue: string; refs: SmartDeckRef[]; rows: GroupRow[] }>();
    for (const row of groupRows) {
      let entry = byGroup.get(row.group_id);
      if (!entry) {
        entry = { cue: row.cue, refs: [], rows: [] };
        byGroup.set(row.group_id, entry);
      }
      entry.rows.push(row);
      entry.refs.push({
        groupId: row.group_id,
        sortOrder: row.ref_sort_order,
        surah: row.ref_surah,
        ayah: row.ref_ayah,
        surahNameAr: row.surah_name_ar ?? row.name_arabic,
        surahNameEn: row.name_english,
        tail5: row.tail_5,
        textUthmani: row.text_uthmani,
        textClean: row.text_clean,
        textQcf2: row.text_qcf2,
        v2Page: row.v2_page,
        preText: row.pre_text,
        similarText: row.similar_text,
        postText: row.post_text,
      });
    }

    if (cardKind === "similarTail") {
      for (const id of cardIds) {
        const parsed = parseSimilarCardId(id);
        if (!parsed) continue;
        const group = byGroup.get(parsed.groupId);
        if (!group) continue;
        const targetRef = group.refs.find((ref) => ref.sortOrder === parsed.sortOrder);
        if (!targetRef) continue;
        const prompt = buildTailPrompt(group.cue, targetRef);
        if (!prompt) continue;
        result.set(id, { kind: "similarTail", cue: group.cue, targetRef, refs: group.refs, ...prompt });
      }
      return result;
    }

    const ayahByKey = new Map<string, { textQcf2: string; textUthmani: string; v2Page: number }>();
    for (const row of allQuranRows) {
      if (row.text_uthmani) {
        ayahByKey.set(`${row.surah}:${row.ayah}`, {
          textQcf2: row.text_qcf2 ?? "",
          textUthmani: row.text_uthmani,
          v2Page: row.v2_page ?? 0,
        });
      }
    }
    const frontOpensAnotherInMem = (
      targetRef: SmartDeckRef,
      textSearch: string | null | undefined,
      plainWordCount: number,
    ): boolean => {
      const words = (textSearch ?? "").split(" ").filter(Boolean);
      if (!plainWordCount || words.length === 0) return false;
      const front = words.slice(0, plainWordCount).join(" ");
      const lowPrefix = `${front} `;
      const highPrefix = `${front}!`;
      let lo = 0;
      let hi = allQuranRows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (allQuranRows[mid].text_search < front) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < allQuranRows.length; i++) {
        const ts = allQuranRows[i].text_search;
        if (ts >= highPrefix) break;
        if (ts === front || (ts >= lowPrefix && ts < highPrefix)) {
          if (allQuranRows[i].surah !== targetRef.surah || allQuranRows[i].ayah !== targetRef.ayah) return true;
        }
      }
      return false;
    };

    const buildOne = (groupId: string, targetSortOrder: number): SmartCardContent | null => {
      const group = byGroup.get(groupId);
      if (!group) return null;
      const targetIndex = group.refs.findIndex((ref) => ref.sortOrder === targetSortOrder);
      if (targetIndex < 0) return null;
      const targetRef = group.refs[targetIndex];
      const targetRow = group.rows[targetIndex];
      const { plainWordCount, previousAyah, ...prompt } = buildMutashabihatPrompt(targetRef, group.refs, group.cue);
      const wholeAyah = prompt.answerKind !== "rest";
      const needsExplicitRefLabel =
        prompt.needsExplicitRefLabel ||
        (wholeAyah && targetRef.ayah === 1) ||
        frontOpensAnotherInMem(targetRef, targetRow.text_search, plainWordCount);
      const answerKind = wholeAyah && targetRef.ayah >= targetRow.ayah_count ? "surahEnd" : prompt.answerKind;
      const nextAyah = answerKind === "nextAyah" ? (ayahByKey.get(`${targetRef.surah}:${targetRef.ayah + 1}`) ?? null) : null;
      const previousAyahContext =
        (previousAyah ?? (wholeAyah || needsExplicitRefLabel)) && targetRef.ayah > 1
          ? (ayahByKey.get(`${targetRef.surah}:${targetRef.ayah - 1}`) ?? null)
          : null;
      return {
        kind: "mutashabihat",
        cue: group.cue,
        targetRef,
        refs: group.refs,
        ...(previousAyahContext
          ? {
              promptContextQcf2: previousAyahContext.textQcf2,
              promptContextUthmani: previousAyahContext.textUthmani,
              promptContextV2Page: previousAyahContext.v2Page,
            }
          : {}),
        ...prompt,
        needsExplicitRefLabel,
        answerKind,
        ...(nextAyah ? { nextAyah: { surah: targetRef.surah, ayah: targetRef.ayah + 1, ...nextAyah } } : {}),
      };
    };

    for (const id of cardIds) {
      const parsed = parseSimilarCardId(id);
      if (!parsed) continue;
      const content = buildOne(parsed.groupId, parsed.sortOrder);
      if (!content) continue;
      const otherId = matchingRecallId(id);
      const other = otherId ? parseSimilarCardId(otherId) : null;
      const comparison = other ? buildOne(other.groupId, other.sortOrder) : null;
      if (!comparison) {
        result.set(id, content);
        continue;
      }
      const refs = new Map<string, SmartDeckRef>();
      for (const ref of [content.targetRef, ...content.refs, ...comparison.refs]) {
        const key = `${ref.surah}:${ref.ayah}`;
        if (!refs.has(key)) refs.set(key, ref);
      }
      result.set(id, { ...content, cue: [...new Set([content.cue, comparison.cue])].join("\n"), refs: [...refs.values()] });
    }
    return result;
  }

  return null;
}

function parseStringArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
