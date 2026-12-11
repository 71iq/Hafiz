import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { MEANINGS_DECK_ID, MUTASHABIHAT_DECK_ID } from "@/lib/fsrs/queries";
import { computeUniqueFront, type UniqueFrontContextAyah } from "@/lib/fsrs/uniqueness";
import { isMemorizedAyah, readMemorizedAyahs } from "@/lib/hifz/memorized-ayahs";
import type { MeaningLanguage } from "@/lib/meanings/lemma-index";
import type { DeckReviewSettings, StudyCardRow, TestMode, WordTestMode } from "@/lib/fsrs/types";
import type { ReviewSideTone } from "@/lib/fsrs/review-colors";
import { formatLongCardDate } from "@/lib/fsrs/card-dates";
import { TAFSIR_SOURCES } from "@/lib/tafsir/sources";
import { surahTransliteration } from "@/lib/search/surah-match";
import { fetchWordMeaningAr, fetchWordText, fetchWordTranslation } from "@/lib/word/queries";
import {
  getSmartCardContent,
  SMART_DECK_IDS,
  type SmartCardContent,
  type SmartCardKind,
} from "@/lib/fsrs/smart-decks";
import { readUserSetting } from "@/lib/database/setting-reads";
import { formatAyahRef } from "@/lib/arabic";

export type SessionPhase = "loading" | "error" | "front" | "side" | "grading" | "summary";

type SmartTestMode = "smartRefs" | "qiraatReading" | "asbabReading";
export type ReviewMode = TestMode | WordTestMode | SmartTestMode;

export type CardData = {
  kind: "ayah" | "word" | SmartCardKind;
  card: StudyCardRow;
  /** The review settings of the card's own deck, also in Review all. */
  settings: DeckReviewSettings;
  surah: number;
  ayah: number;
  wordPos?: number;
  isWordCard?: boolean;
  wordText?: string;
  wordMeaningAr?: string;
  /** Whether the word has an Arabic meaning of its own; `wordMeaningAr` holds the fallback text when not. */
  hasWordMeaningAr?: boolean;
  wordMeaningEn?: string;
  customAnswers?: Partial<Record<ReviewMode, string>>;
  surahName: string;
  textUthmani: string;
  textQcf2?: string;
  v2Page?: number;
  uniqueFront: {
    text: string;
    context: UniqueFrontContextAyah[];
    surahName: string;
    contextCount: number;
    needsExplicitLabel: boolean;
  };
  translation: string;
  tafseer: string;
  prevAyahText: string | null;
  prevAyahQcf2?: string | null;
  prevV2Page?: number | null;
  nextAyahText: string | null;
  nextAyahQcf2?: string | null;
  nextV2Page?: number | null;
  smart?: SmartCardContent;
  smartDeckTitle?: string;
};

/** Each side's semantic tone; the colors per theme come from review-colors. */
export const REVIEW_MODE_TONES: Record<ReviewMode, ReviewSideTone> = {
  nextAyah: "blue",
  previousAyah: "violet",
  translation: "teal",
  tafseer: "amber",
  surahName: "rose",
  wordMeaningArabic: "teal",
  wordMeaningTranslation: "blue",
  smartRefs: "teal",
  qiraatReading: "violet",
  asbabReading: "amber",
};

const CARD_ANSWER_SETTING_PREFIX = "card_answer_";
const EDITABLE_ANSWER_MODES = Object.keys(REVIEW_MODE_TONES) as ReviewMode[];

export function cardAnswerSettingKey(cardId: string, mode: ReviewMode): string {
  return `${CARD_ANSWER_SETTING_PREFIX}${cardId}:${mode}`;
}

async function readCardAnswerOverrides(db: DatabaseExecutor, cardId: string): Promise<Partial<Record<ReviewMode, string>>> {
  const result: Partial<Record<ReviewMode, string>> = {};
  await Promise.all(
    EDITABLE_ANSWER_MODES.map(async (mode) => {
      const value = await readUserSetting(db, cardAnswerSettingKey(cardId, mode));
      if (value?.trim()) result[mode] = value;
    }),
  );
  return result;
}

export function getCardAnswerOverride(card: CardData, mode: ReviewMode): string | null {
  const value = card.customAnswers?.[mode]?.trim();
  return value ? value : null;
}

export function endOfSurahText(card: CardData, s: UIStrings, isRTL: boolean): string {
  return interpolate(s.smartDeckSurahEnd, {
    surah: isRTL ? card.surahName : (surahTransliteration(card.surah) ?? card.surahName),
  });
}

export function getDefaultAnswerText(card: CardData, mode: ReviewMode, s: UIStrings, isRTL: boolean): string {
  const smart = card.smart;
  switch (mode) {
    case "nextAyah":
      return card.nextAyahText ?? "";
    case "previousAyah":
      return card.prevAyahText ?? "";
    case "translation":
      return card.translation;
    case "tafseer":
      return card.tafseer;
    case "surahName":
      return card.surahName;
    case "wordMeaningArabic":
      return card.wordMeaningAr ?? s.noWordMeaningFallback;
    case "wordMeaningTranslation":
      return card.wordMeaningEn ?? "";
    case "smartRefs": {
      const texts = smart?.refs.map((ref) => ref.textUthmani) ?? [];
      if (smart?.answerKind === "nextAyah" && smart.nextAyah) texts.unshift(smart.nextAyah.textUthmani);
      if (smart?.answerKind === "surahEnd") texts.unshift(endOfSurahText(card, s, isRTL));
      return texts.join("\n\n");
    }
    case "qiraatReading":
      return smart?.qiraatText ?? smart?.qiraatGroup?.join("\n\n") ?? "";
    case "asbabReading":
      return smart?.asbabOccasions?.join("\n\n") ?? "";
    default: {
      const unknown: never = mode;
      return unknown;
    }
  }
}

export function containsArabic(value: string): boolean {
  return /[\u0600-\u06FF]/.test(value);
}

function localEndOfTodayIso(base = new Date()): string {
  const end = new Date(base);
  end.setHours(23, 59, 59, 999);
  return end.toISOString();
}

export function formatNextReviewDate(value: string | null, s: UIStrings, language: "en" | "ar"): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date <= new Date(localEndOfTodayIso()) ? s.flashcardsToday : formatLongCardDate(date, language);
}

const MODE_NAME_KEYS: Record<ReviewMode, keyof UIStrings> = {
  nextAyah: "flashcardsModeNextAyah",
  previousAyah: "flashcardsModePreviousAyah",
  translation: "flashcardsModeTranslation",
  tafseer: "flashcardsModeTafseer",
  surahName: "flashcardsModeSurahName",
  wordMeaningArabic: "flashcardsModeWordMeaningArabic",
  wordMeaningTranslation: "flashcardsModeWordMeaningTranslation",
  smartRefs: "smartDeckTargetAyah",
  qiraatReading: "smartDeckQiraatAnswerTitle",
  asbabReading: "smartDeckReasonsAnswerTitle",
};

export function getModeName(mode: ReviewMode, s: UIStrings): string {
  return s[MODE_NAME_KEYS[mode]] ?? mode;
}

const DECK_TITLE_KEYS: Record<string, keyof UIStrings> = {
  [MEANINGS_DECK_ID]: "vocabDeckTitle",
  [SMART_DECK_IDS.retention]: "smartDeckRetentionTitle",
  [SMART_DECK_IDS.mutashabihat]: "smartDeckMutashabihatTitle",
  [SMART_DECK_IDS.similarTails]: "smartDeckSimilarTailsTitle",
  [SMART_DECK_IDS.qiraat]: "smartDeckQiraatTitle",
  [SMART_DECK_IDS.reasonsOfRevelation]: "smartDeckReasonsTitle",
};

/** The deck a card belongs to, named during Review all. */
export function deckTitleFor(deckId: string, s: UIStrings): string {
  const key = DECK_TITLE_KEYS[deckId];
  return key ? s[key] : "";
}

export function tafseerSourceLabel(sourceId: string, s: UIStrings): string | null {
  const source = TAFSIR_SOURCES.find((item) => item.id === sourceId);
  return source ? ((s as unknown as Record<string, string | undefined>)[source.labelKey] ?? null) : null;
}

/** "Al-Baqara 2:255" / "البقرة ٢:٢٥٥", or the saved word, for a confirmation title. */
export function sessionCardName(card: CardData | null, language: "en" | "ar"): string {
  if (!card) return "";
  if (card.isWordCard && card.wordText) return card.wordText;
  const name = language === "ar" ? card.surahName : (surahTransliteration(card.surah) ?? "");
  const reference = formatAyahRef(language === "ar", card.surah, card.ayah);
  return name ? `${name} ${reference}` : reference;
}

export function isWordTestMode(mode: ReviewMode): mode is WordTestMode {
  return mode === "wordMeaningArabic" || mode === "wordMeaningTranslation";
}

export function isSmartReviewCard(card: CardData): boolean {
  return card.kind === "mutashabihat" || card.kind === "similarTail" || card.kind === "qiraat" || card.kind === "asbab";
}

const SMART_DECK_TITLE_KEYS: Record<SmartCardKind, keyof UIStrings> = {
  mutashabihat: "smartDeckMutashabihatTitle",
  similarTail: "smartDeckSimilarTailsTitle",
  qiraat: "smartDeckQiraatTitle",
  asbab: "smartDeckReasonsTitle",
};

function getSmartDeckTitleForKind(kind: SmartCardKind, s: UIStrings): string {
  return s[SMART_DECK_TITLE_KEYS[kind]];
}

export function getSmartPrompt(card: CardData, s: UIStrings): string {
  if (card.kind === "similarTail") return s.smartDeckTailCompletePrompt;
  if (card.kind === "qiraat") return s.smartDeckQiraatPrompt;
  if (card.kind === "asbab") return s.smartDeckReasonsPrompt;
  if (card.smart?.answerKind === "nextAyah" || card.smart?.answerKind === "surahEnd") return s.smartDeckNextAyahPrompt;
  return s.smartDeckMutashabihatPrefixPrompt;
}

export function formatAyahKeyArabic(key: string): string {
  const [surah, ayah] = key.split(":").map((part) => parseInt(part, 10));
  return Number.isFinite(surah) && Number.isFinite(ayah) ? formatAyahRef(true, surah, ayah) : key;
}

/** Resolves the ordered answer sides shown for a card given its deck settings and meaning language. */
export function resolveActiveReviewModes(
  card: CardData | null,
  meaningLanguage: MeaningLanguage | null,
): ReviewMode[] {
  if (!card) return [];
  if (card.kind === "mutashabihat" || card.kind === "similarTail") return ["smartRefs"];
  if (card.kind === "qiraat") return card.smart?.qiraatText ? ["qiraatReading"] : [];
  if (card.kind === "asbab") return card.smart?.asbabOccasions?.length ? ["asbabReading"] : [];
  if (card.isWordCard) {
    const available = (mode: WordTestMode) =>
      !!getCardAnswerOverride(card, mode) ||
      (mode === "wordMeaningArabic" ? !!card.wordMeaningAr : !!card.wordMeaningEn);
    const deckModes = card.settings.wordTestModes;
    // SPEC 3.6: with the deck's default answer sides (both), a word card answers in the meaning
    // language only, or in the other language when the word has no meaning in it (most words have no
    // Arabic entry). Sides the user chose in the deck settings are kept.
    if (meaningLanguage && deckModes.length === 2) {
      const hasMeaning = (mode: WordTestMode) =>
        !!getCardAnswerOverride(card, mode) ||
        (mode === "wordMeaningArabic" ? !!card.hasWordMeaningAr : !!card.wordMeaningEn);
      const preferred: WordTestMode = meaningLanguage === "ar" ? "wordMeaningArabic" : "wordMeaningTranslation";
      const other: WordTestMode = preferred === "wordMeaningArabic" ? "wordMeaningTranslation" : "wordMeaningArabic";
      if (hasMeaning(preferred)) return [preferred];
      if (hasMeaning(other)) return [other];
    }
    return deckModes.filter(available);
  }
  return card.settings.testModes.filter((mode) => {
    if (mode === "previousAyah" && (!card.prevAyahText || card.uniqueFront.contextCount > 0) && !getCardAnswerOverride(card, mode)) return false;
    if (mode === "nextAyah" && !card.nextAyahText && !getCardAnswerOverride(card, mode)) return false;
    if (mode === "translation" && !card.translation && !getCardAnswerOverride(card, mode)) return false;
    if (mode === "tafseer" && !card.tafseer && !getCardAnswerOverride(card, mode)) return false;
    return true;
  });
}

/** Enriches a queued list of study cards with Quran text, smart-deck content, word meanings, and overrides. */
export async function loadSessionCards(
  db: AppDatabase,
  queue: readonly { card: StudyCardRow; settings: DeckReviewSettings }[],
  tafseerSource: string,
  s: UIStrings,
  isCancelled: () => boolean,
): Promise<CardData[] | null> {
  const loaded: CardData[] = [];
  const memorizedAyahs = queue.some(({ card }) => card.id.startsWith("mutashabihat:"))
    ? await readMemorizedAyahs(db)
    : null;
  for (const { card: row, settings } of queue) {
    if (isCancelled()) return null;
    const smartContent = await getSmartCardContent(db, row.id);
    if (smartContent?.targetRef) {
      const targetRef = smartContent.targetRef;
      let refs = smartContent.refs;
      if (smartContent.kind === "mutashabihat") {
        refs = refs.filter((ref) => isMemorizedAyah(memorizedAyahs, ref));
        const hasPartner = refs.some((ref) => ref.surah !== targetRef.surah || ref.ayah !== targetRef.ayah);
        if (!hasPartner || !isMemorizedAyah(memorizedAyahs, targetRef)) continue;
      }
      loaded.push({
        kind: smartContent.kind,
        card: row,
        settings,
        surah: targetRef.surah,
        ayah: targetRef.ayah,
        surahName: targetRef.surahNameAr,
        textUthmani: targetRef.textUthmani,
        textQcf2: targetRef.textQcf2,
        v2Page: targetRef.v2Page,
        uniqueFront: {
          text: smartContent.promptUthmani ?? smartContent.cue,
          context: [],
          surahName: targetRef.surahNameAr,
          contextCount: 0,
          needsExplicitLabel: true,
        },
        translation: "",
        tafseer: "",
        prevAyahText: null,
        nextAyahText: null,
        smart: { ...smartContent, refs },
        smartDeckTitle: getSmartDeckTitleForKind(smartContent.kind, s),
      });
      continue;
    }

    const parts = row.id.split(":");
    const isWordCard = parts[0] === "word" && parts.length >= 4;
    const isMutashabihatCard = parts[0] === MUTASHABIHAT_DECK_ID && parts.length >= 3;
    const surah = parseInt(isWordCard || isMutashabihatCard ? parts[1] : parts[0], 10);
    const ayah = parseInt(isWordCard ? parts[2] : isMutashabihatCard ? parts[2] : parts[1], 10);
    const wordPos = isWordCard ? parseInt(parts[3]) : undefined;
    if (!Number.isFinite(surah) || !Number.isFinite(ayah)) continue;

    const fetchAyah = (a: number) =>
      db.getFirstAsync<{ text_uthmani: string; text_qcf2: string; v2_page: number }>(
        "SELECT text_uthmani, text_qcf2, v2_page FROM quran_text WHERE surah = ? AND ayah = ?",
        [surah, a],
      );
    const [
      ayahRow,
      surahRow,
      translationRow,
      tafseerRow,
      prevRow,
      nextRow,
      uniqueFront,
      wordMeaningArRow,
      canonicalWordText,
      wordTranslation,
    ] = await Promise.all([
      fetchAyah(ayah),
      db.getFirstAsync<{ name_arabic: string }>("SELECT name_arabic FROM surahs WHERE number = ?", [surah]),
      db.getFirstAsync<{ text_en: string }>("SELECT text_en FROM translations WHERE surah = ? AND ayah = ?", [surah, ayah]),
      db.getFirstAsync<{ text: string }>("SELECT text FROM tafseer WHERE surah = ? AND ayah = ? AND source = ?", [surah, ayah, tafseerSource]),
      ayah > 1 ? fetchAyah(ayah - 1) : null,
      fetchAyah(ayah + 1),
      computeUniqueFront(db, surah, ayah),
      isWordCard && wordPos ? fetchWordMeaningAr(db, surah, ayah, wordPos) : Promise.resolve(null),
      isWordCard && wordPos ? fetchWordText(db, surah, ayah, wordPos) : Promise.resolve(null),
      isWordCard && wordPos ? fetchWordTranslation(db, surah, ayah, wordPos) : Promise.resolve(null),
    ]);
    if (isCancelled()) return null;

    const wordMeaningAr = isWordCard && wordPos
      ? (wordMeaningArRow?.meaning?.trim() || s.noWordMeaningFallback)
      : null;
    const wordText = isWordCard && wordPos
      ? (canonicalWordText ?? wordTranslation?.word_arabic ?? null)
      : null;
    const wordMeaningEn = isWordCard ? (wordTranslation?.translation_en ?? null) : null;
    const frontText = isWordCard ? (wordText ?? uniqueFront.text) : uniqueFront.text;
    const customAnswers = await readCardAnswerOverrides(db, row.id);
    if (isCancelled()) return null;

    loaded.push({
      kind: isWordCard ? "word" : "ayah",
      card: row,
      settings,
      surah,
      ayah,
      wordPos,
      isWordCard,
      wordText: wordText ?? undefined,
      wordMeaningAr: wordMeaningAr ?? undefined,
      hasWordMeaningAr: !!wordMeaningArRow?.meaning?.trim(),
      wordMeaningEn: wordMeaningEn ?? undefined,
      customAnswers,
      surahName: surahRow?.name_arabic ?? "",
      textUthmani: ayahRow?.text_uthmani ?? "",
      textQcf2: ayahRow?.text_qcf2,
      v2Page: ayahRow?.v2_page,
      uniqueFront: { ...uniqueFront, text: frontText },
      translation: translationRow?.text_en ?? "",
      tafseer: tafseerRow?.text ?? "",
      prevAyahText: prevRow?.text_uthmani ?? null,
      prevAyahQcf2: prevRow?.text_qcf2 ?? null,
      prevV2Page: prevRow?.v2_page ?? null,
      nextAyahText: nextRow?.text_uthmani ?? null,
      nextAyahQcf2: nextRow?.text_qcf2 ?? null,
      nextV2Page: nextRow?.v2_page ?? null,
    });
  }
  return loaded;
}
