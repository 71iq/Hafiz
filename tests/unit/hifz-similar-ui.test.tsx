import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { DriftPairPrompt } from "@/components/hifz/DriftPairPrompt";
import { SimilarVerseComparison } from "@/components/hifz/SimilarVerseComparison";
import { SimilarVerseLine } from "@/components/hifz/SimilarVerseLine";
import type { DatabaseExecutor } from "@/lib/database/types";
import { similarGroupsForAyahs, similarPair, type SimilarGroup, type SimilarPair, type SimilarRef } from "@/lib/hifz/similar";
import { ayahSpanIn, continuesIn, differingWords, wordKey } from "@/lib/hifz/word-diff";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const BASMALAH = "بِسْمِ اللّهِ الرَّحْمَنِ الرَّحِيمِ";
const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);
const parseKey = (key: string) => {
  const [surah, ayah] = key.split(":").map(Number);
  return { surah, ayah };
};

const PASSAGE_AYAT: Record<string, string> = {
  "2:177":
    "لَّيْسَ ٱلْبِرَّ أَن تُوَلُّوا۟ وُجُوهَكُمْ قِبَلَ ٱلْمَشْرِقِ وَٱلْمَغْرِبِ وَلَٰكِنَّ ٱلْبِرَّ مَنْ ءَامَنَ بِٱللَّهِ وَٱلْيَوْمِ ٱلْـَٔاخِرِ وَٱلْمَلَٰٓئِكَةِ وَٱلْكِتَٰبِ وَٱلنَّبِيِّـۧنَ وَءَاتَى ٱلْمَالَ عَلَىٰ حُبِّهِۦ ذَوِى ٱلْقُرْبَىٰ وَٱلْيَتَٰمَىٰ وَٱلْمَسَٰكِينَ وَٱبْنَ ٱلسَّبِيلِ وَٱلسَّآئِلِينَ وَفِى ٱلرِّقَابِ وَأَقَامَ ٱلصَّلَوٰةَ وَءَاتَى ٱلزَّكَوٰةَ وَٱلْمُوفُونَ بِعَهْدِهِمْ إِذَا عَٰهَدُوا۟ وَٱلصَّٰبِرِينَ فِى ٱلْبَأْسَآءِ وَٱلضَّرَّآءِ وَحِينَ ٱلْبَأْسِ أُو۟لَٰٓئِكَ ٱلَّذِينَ صَدَقُوا۟ وَأُو۟لَٰٓئِكَ هُمُ ٱلْمُتَّقُونَ",
  "2:178":
    "يَٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُوا۟ كُتِبَ عَلَيْكُمُ ٱلْقِصَاصُ فِى ٱلْقَتْلَى ٱلْحُرُّ بِٱلْحُرِّ وَٱلْعَبْدُ بِٱلْعَبْدِ وَٱلْأُنثَىٰ بِٱلْأُنثَىٰ فَمَنْ عُفِىَ لَهُۥ مِنْ أَخِيهِ شَىْءٌ فَٱتِّبَاعٌۢ بِٱلْمَعْرُوفِ وَأَدَآءٌ إِلَيْهِ بِإِحْسَٰنٍ ذَٰلِكَ تَخْفِيفٌ مِّن رَّبِّكُمْ وَرَحْمَةٌ فَمَنِ ٱعْتَدَىٰ بَعْدَ ذَٰلِكَ فَلَهُۥ عَذَابٌ أَلِيمٌ",
  "2:179": "وَلَكُمْ فِى ٱلْقِصَاصِ حَيَوٰةٌ يَٰٓأُو۟لِى ٱلْأَلْبَٰبِ لَعَلَّكُمْ تَتَّقُونَ",
  "3:131": "وَٱتَّقُوا۟ ٱلنَّارَ ٱلَّتِىٓ أُعِدَّتْ لِلْكَٰفِرِينَ",
  "3:132": "وَأَطِيعُوا۟ ٱللَّهَ وَٱلرَّسُولَ لَعَلَّكُمْ تُرْحَمُونَ",
  "3:133": "وَسَارِعُوٓا۟ إِلَىٰ مَغْفِرَةٍ مِّن رَّبِّكُمْ وَجَنَّةٍ عَرْضُهَا ٱلسَّمَٰوَٰتُ وَٱلْأَرْضُ أُعِدَّتْ لِلْمُتَّقِينَ",
  "26:68": "وَإِنَّ رَبَّكَ لَهُوَ ٱلْعَزِيزُ ٱلرَّحِيمُ",
  "26:69": "وَٱتْلُ عَلَيْهِمْ نَبَأَ إِبْرَٰهِيمَ",
  "26:70": "إِذْ قَالَ لِأَبِيهِ وَقَوْمِهِۦ مَا تَعْبُدُونَ",
  "38:11": "جُندٌ مَّا هُنَالِكَ مَهْزُومٌ مِّنَ ٱلْأَحْزَابِ",
  "38:12": "كَذَّبَتْ قَبْلَهُمْ قَوْمُ نُوحٍ وَعَادٌ وَفِرْعَوْنُ ذُو ٱلْأَوْتَادِ",
  "38:13": "وَثَمُودُ وَقَوْمُ لُوطٍ وَأَصْحَٰبُ لْـَٔيْكَةِ أُو۟لَٰٓئِكَ ٱلْأَحْزَابُ",
  "86:4": "إِن كُلُّ نَفْسٍ لَّمَّا عَلَيْهَا حَافِظٌ",
  "86:5": "فَلْيَنظُرِ ٱلْإِنسَٰنُ مِمَّ خُلِقَ",
  "86:6": "خُلِقَ مِن مَّآءٍ دَافِقٍ",
  "95:5": "ثُمَّ رَدَدْنَٰهُ أَسْفَلَ سَٰفِلِينَ",
  "95:6": "إِلَّا ٱلَّذِينَ ءَامَنُوا۟ وَعَمِلُوا۟ ٱلصَّٰلِحَٰتِ فَلَهُمْ أَجْرٌ غَيْرُ مَمْنُونٍ",
  "95:7": "فَمَا يُكَذِّبُكَ بَعْدُ بِٱلدِّينِ",
};

const PASSAGE_REFS: [number, number, string, string, string][] = [
  [2, 178, "وَأُو۟لَٰٓئِكَ هُمُ ٱلْمُتَّقُونَ", "يَٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُوا۟ كُتِبَ", "وَلَكُمْ فِى ٱلْقِصَاصِ حَيَوٰةٌۭ يَٰٓأُو۟لِى ٱلْأَلْبَٰبِ لَعَلَّكُمْ تَتَّقُونَ"],
  [3, 132, "وَٱتَّقُوا۟ ٱلنَّارَ ٱلَّتِىٓ أُعِدَّتْ لِلْكَٰفِرِينَ", "وَأَطِيعُوا۟ ٱللَّهَ وَٱلرَّسُولَ لَعَلَّكُمْ تُرْحَمُونَ", "لَعَلَّكُمْ تُرْحَمُونَ"],
  [26, 69, "وَإِنَّ رَبَّكَ لَهُوَ ٱلْعَزِيزُ ٱلرَّحِيمُ", "وَٱتْلُ عَلَيْهِمْ نَبَأَ إِبْرَٰاهِيمَ*", "إِذْ قَالَ لِأَبِيهِ وَقَوْمِهِۦ مَا تَعْبُدُونَ"],
  [
    38,
    12,
    "جُندٌۭ مَّا هُنَالِكَ مَهْزُومٌۭ مِّنَ ٱلْأَحْزَابِ",
    "كَذَّبَتْ قَبْلَهُمْ قَوْمُ نُوحٍ",
    "وَعَادٌ وَفِرْعَوْنُ ذُو الْأَوْتَادِ ﴿12﴾ وَثَمُودُ وَقَوْمُ لُوطٍ وَأَصْحَابُ الْأَيْكَةِ أُولَـئِكَ الْأَحْزَابُ ﴿13﴾ إِن كُلٌّ إِلَّا كَذَّبَ الرُّسُلَ فَحَقَّ عِقَابِ",
  ],
  [86, 5, "إِن كُلُّ نَفْسٍۢ لَّمَّا عَلَيْهَا حَافِظٌۭ", "فَلْيَنظُرِ ٱلْإِنسَٰانُ مِمَّ خُلِقَ", "خُلِقَ مِن مَّآءٍۢ دَافِقٍۢ"],
  [95, 6, "إِلَّا ٱلَّذِينَ ءَامَنُوا۟ وَعَمِلُوا۟ ٱلصَّٰالِحَٰاتِ", "فَلَهُمْ أَجْرٌ غَيْرُ مَمْنُونٍۢ", BASMALAH],
];

const TAIL_VERSES: Record<string, [page: number, text: string]> = {
  "8:75": [186, "وَٱلَّذِينَ ءَامَنُوا۟ مِنۢ بَعْدُ وَهَاجَرُوا۟ وَجَٰهَدُوا۟ مَعَكُمْ فَأُو۟لَٰٓئِكَ مِنكُمْ وَأُو۟لُوا۟ ٱلْأَرْحَامِ بَعْضُهُمْ أَوْلَىٰ بِبَعْضٍ فِى كِتَٰبِ ٱللَّهِ إِنَّ ٱللَّهَ بِكُلِّ شَىْءٍ عَلِيمٌۢ"],
  "9:115": [205, "وَمَا كَانَ ٱللَّهُ لِيُضِلَّ قَوْمًۢا بَعْدَ إِذْ هَدَىٰهُمْ حَتَّىٰ يُبَيِّنَ لَهُم مَّا يَتَّقُونَ إِنَّ ٱللَّهَ بِكُلِّ شَىْءٍ عَلِيمٌ"],
  "26:8": [367, "إِنَّ فِى ذَٰلِكَ لَـَٔايَةً وَمَا كَانَ أَكْثَرُهُم مُّؤْمِنِينَ"],
  "26:9": [367, "وَإِنَّ رَبَّكَ لَهُوَ ٱلْعَزِيزُ ٱلرَّحِيمُ"],
  "26:10": [367, "وَإِذْ نَادَىٰ رَبُّكَ مُوسَىٰٓ أَنِ ٱئْتِ ٱلْقَوْمَ ٱلظَّٰلِمِينَ"],
  "26:67": [370, "إِنَّ فِى ذَٰلِكَ لَـَٔايَةً وَمَا كَانَ أَكْثَرُهُم مُّؤْمِنِينَ"],
  "26:68": [370, "وَإِنَّ رَبَّكَ لَهُوَ ٱلْعَزِيزُ ٱلرَّحِيمُ"],
  "26:69": [370, "وَٱتْلُ عَلَيْهِمْ نَبَأَ إِبْرَٰهِيمَ"],
  "26:139": [373, "فَكَذَّبُوهُ فَأَهْلَكْنَٰهُمْ إِنَّ فِى ذَٰلِكَ لَـَٔايَةً وَمَا كَانَ أَكْثَرُهُم مُّؤْمِنِينَ"],
  "26:140": [373, "وَإِنَّ رَبَّكَ لَهُوَ ٱلْعَزِيزُ ٱلرَّحِيمُ"],
  "23:6": [342, "إِلَّا عَلَىٰٓ أَزْوَٰجِهِمْ أَوْ مَا مَلَكَتْ أَيْمَٰنُهُمْ فَإِنَّهُمْ غَيْرُ مَلُومِينَ"],
  "23:7": [342, "فَمَنِ ٱبْتَغَىٰ وَرَآءَ ذَٰلِكَ فَأُو۟لَٰٓئِكَ هُمُ ٱلْعَادُونَ"],
  "23:8": [342, "وَٱلَّذِينَ هُمْ لِأَمَٰنَٰتِهِمْ وَعَهْدِهِمْ رَٰعُونَ"],
  "70:30": [569, "إِلَّا عَلَىٰٓ أَزْوَٰجِهِمْ أَوْ مَا مَلَكَتْ أَيْمَٰنُهُمْ فَإِنَّهُمْ غَيْرُ مَلُومِينَ"],
  "70:31": [569, "فَمَنِ ٱبْتَغَىٰ وَرَآءَ ذَٰلِكَ فَأُو۟لَٰٓئِكَ هُمُ ٱلْعَادُونَ"],
  "70:32": [569, "وَٱلَّذِينَ هُمْ لِأَمَٰنَٰتِهِمْ وَعَهْدِهِمْ رَٰعُونَ"],
};
const SURAH_NAMES: Record<number, string> = { 8: "الأنفال", 9: "التوبة", 23: "المؤمنون", 26: "الشعراء", 70: "المعارج" };
const TAIL_GROUPS: Record<string, string[]> = { "nq-tail-a": ["8:75", "9:115"], "nq-tail-b": ["26:9", "26:68", "26:140"], "nq-tail-c": ["23:7", "70:31"] };
const MEANINGS: Record<string, { en: string; ar: string }> = {
  "8:75": {
    en: "And those who believed after [the initial emigration] and emigrated and fought with you - they are of you. But those of [blood] relationship are more entitled [to inheritance] in the decree of Allah. Indeed, Allah is Knowing of all things",
    ar: "والذين آمنوا مِن بعد هؤلاء المهاجرين والأنصار، وهاجروا وجاهدوا معكم في سبيل الله، فأولئك منكم -أيها المؤمنون- لهم ما لكم وعليهم ما عليكم، وأولو القرابة بعضهم أولى ببعض في التوارث في حكم الله من عامة المسلمين. إن الله بكل شيء عليم يعلم ما يصلح عباده مِن توريث بعضهم من بعض في القرابة والنسب دون التوارث بالحِلْف، وغير ذلك مما كان في أول الإسلام.",
  },
  "9:115": {
    en: "And Allah would not let a people stray after He has guided them until He makes clear to them what they should avoid. Indeed, Allah is Knowing of all things",
    ar: "وما كان الله ليضلَّ قومًا بعد أن مَنَّ عليهم بالهداية والتوفيق حتى يبيِّن لهم ما يتقونه به، وما يحتاجون إليه في أصول الدين وفروعه. إن الله بكل شيء عليم، فقد علَّمكم ما لم تكونوا تعلمون، وبيَّن لكم ما به تنتفعون، وأقام الحجة عليكم بإبلاغكم رسالته.",
  },
};

const QASAS: SimilarRef = {
  surah: 28,
  ayah: 20,
  surahName: "القصص",
  page: 388,
  pre: "",
  similar: "وَجَآءَ رَجُلٌۭ مِّنْ أَقْصَا ٱلْمَدِينَةِ يَسْعَىٰ",
  post: "قَالَ يَٰا مُوسَىٰٓ",
};
const YASIN: SimilarRef = {
  surah: 36,
  ayah: 20,
  surahName: "يس",
  page: 441,
  pre: "",
  similar: "وَجَآءَ مِنْ أقْصَا الْمَدِينَةِ رَجُلٌ يَسْعَى",
  post: "قَالَ يَٰاقَوْمِ ٱتَّبِعُوا۟ ٱلْمُرْسَلِينَ",
};

describe("word-diff, ayah spans and passage continuation (MUT-01, MUT-04)", () => {
  const around = (...keys: string[]) => wordsOf(keys.map((k) => PASSAGE_AYAT[k]).join(" "));

  it("identifies differing words, spelling equivalents, ayah spans and continuation breaks", () => {
    expect(differingWords(QASAS.similar.split(" "), [YASIN.similar.split(" ")])).toEqual([false, true, false, false, false, false]);
    expect(differingWords(YASIN.similar.split(" "), [QASAS.similar.split(" ")])).toEqual([false, false, false, false, true, false]);
    expect(differingWords(["ان", "الله", "الله"], [["ان", "الله"]])).toEqual([false, false, true]);
    expect(differingWords(["ان", "الله"], [["ان", "الله"]])).toEqual([false, false]);
    expect(differingWords(["ان", "الله"], [])).toEqual([false, false]);
    expect(differingWords(["قال", "رب", "اني"], [["قال", "رب", "اني"], ["قال", "اني"]])).toEqual([false, true, false]);

    for (const [u, p] of [
      ["خَٰلِدِينَ", "خَالِدِينَ"],
      ["يَسْعَىٰ", "يَسْعَى"],
      ["ٱلصَّلَوٰةَ", "الصَّلَاةَ"],
      ["ٱلسَّمَٰوَٰتِ", "السَّمَاوَاتِ"],
      ["أُو۟لَٰٓئِكَ", "أُولَـٰئِكَ"],
      ["أَرْسَىٰهَا", "أَرْسَاهَا"],
      ["تَقْوَىٰهُمْ", "تَقْوَاهُمْ"],
    ]) {
      expect(wordKey(u)).toBe(wordKey(p));
    }
    expect(differingWords(["خَالِدِينَ", "فِيهَا"], [["خَٰلِدِينَ", "فِيهِ"]])).toEqual([false, true]);

    const passage = "إِن كُلُّ نَفْسٍۢ لَّمَّا عَلَيْهَا حَافِظٌۭ فَلْيَنظُرِ ٱلْإِنسَٰانُ مِمَّ خُلِقَ خُلِقَ مِن مَّآءٍۢ دَافِقٍۢ".split(" ");
    const ayah = "فَلْيَنظُرِ ٱلْإِنسَٰنُ مِمَّ خُلِقَ".split(" ");
    expect(ayahSpanIn(passage, ayah)).toEqual({ first: 6, last: 9, hasStart: true, hasEnd: true });
    expect(ayahSpanIn(passage.slice(0, 9), ayah)).toEqual({ first: 6, last: 8, hasStart: true, hasEnd: false });
    expect(ayahSpanIn(passage.slice(0, 8), ayah)).toBeNull();
    expect(ayahSpanIn("قال رب".split(" "), "قال رب انك".split(" "))).toBeNull();
    expect(ayahSpanIn(passage, "وَٱلسَّمَآءِ وَٱلطَّارِقِ".split(" "))).toBeNull();

    expect(continuesIn(wordsOf(PASSAGE_REFS[0][3]), wordsOf(PASSAGE_REFS[0][4]), around("2:177", "2:178", "2:179"))).toBe(false);
    expect(continuesIn(wordsOf(PASSAGE_REFS[5][3]), wordsOf(BASMALAH), around("95:5", "95:6", "95:7"))).toBe(false);
    expect(continuesIn(wordsOf("وَأُولَـئِكَ هُمُ الْمُتَّقُونَ"), wordsOf("يَا أَيُّهَا الَّذِينَ آمَنُوا"), around("2:177", "2:178"))).toBe(true);
    expect(continuesIn(wordsOf(PASSAGE_REFS[0][3]), wordsOf("ٱلْقِصَاصُ فِى ٱلْقَتْلَى"), around("2:178"))).toBe(true);
    expect(continuesIn(wordsOf(BASMALAH), wordsOf(PASSAGE_AYAT["95:5"]), around("95:5", "95:6"))).toBeNull();
    expect(continuesIn(wordsOf("قُلْ أَعُوذُ بِرَبِّ"), wordsOf("مَلِكِ ٱلنَّاسِ"), around("95:5", "95:6"))).toBeNull();
  });
});

describe("SimilarVerseLine and SimilarVerseComparison rendering", () => {
  const mkRef = (pre: string, similar: string, post: string, surah = 19, extra: Partial<SimilarRef> = {}): SimilarRef => ({
    surah,
    ayah: 4,
    surahName: "مريم",
    page: 305,
    pre,
    similar,
    post,
    ...extra,
  });
  const styleOf = (word: string, opts?: { exact?: boolean; first?: boolean }) =>
    StyleSheet.flatten((opts?.first ? screen.getAllByText(word)[0] : screen.getByText(word, { exact: opts?.exact })).props.style) ?? {};

  it("underlines moved/differing/parting words, keeps accent on shared words, and keeps gaps off words", () => {
    const view = render(<SimilarVerseLine reference={QASAS} isRTL={false} accent="#0d9488" compareWith={[YASIN]} />);
    const qWords = wordsOf([QASAS.pre, QASAS.similar, QASAS.post].join(" "));
    expect(styleOf(qWords[1], { exact: false })).toMatchObject({ textDecorationLine: "underline" });
    expect(styleOf(qWords[0], { exact: false })).toMatchObject({ color: "#0d9488", fontWeight: "700" });
    expect(styleOf(qWords[2], { exact: false })).toMatchObject({ color: "#0d9488" });

    const own = mkRef("فقال قال رب اني", "وهن العظم", "مني شيئا حقا ابدا");
    const other = mkRef("ثم قال رب انك", "وهن الجسم", "مني كثيرا حقا دوما", 20, { gaps: [] });
    view.rerender(<SimilarVerseLine reference={own} isRTL={false} accent="#0f766e" compareWith={[other]} />);
    for (const w of ["العظم", "اني", "شيئا"]) expect(styleOf(w)).toMatchObject({ textDecorationLine: "underline" });
    expect(styleOf("وهن")).toMatchObject({ color: "#0f766e", fontWeight: "700" });
    expect([styleOf("فقال").textDecorationLine, styleOf("ابدا").textDecorationLine]).toEqual([undefined, undefined]);

    // With a gap after the ayah end: same underlines, muted mark and EN/AR labels.
    const withGap: SimilarRef = { ...own, ayahEnds: [{ after: 5, ayah: 4 }], gaps: [5] };
    view.rerender(<SimilarVerseLine reference={withGap} isRTL={false} accent="#0f766e" compareWith={[other]} />);
    expect(screen.getByText("\u00A0…").props.className).toContain("text-warm-700");
    expect(screen.getByLabelText("فقال قال رب اني وهن العظم (٤), words left out, مني شيئا حقا ابدا")).toBeTruthy();
    for (const w of ["العظم", "اني", "شيئا"]) expect(styleOf(w)).toMatchObject({ textDecorationLine: "underline" });
    expect(styleOf("وهن")).toMatchObject({ color: "#0f766e", fontWeight: "700" });
    expect(styleOf("ابدا").textDecorationLine).toBeUndefined();

    view.rerender(<SimilarVerseLine reference={withGap} isRTL accent="#0f766e" />);
    expect(screen.getByLabelText("فقال قال رب اني وهن العظم (٤)، كلمات لم تُعرض، مني شيئا حقا ابدا")).toBeTruthy();

    // Run-on passage keeps shared opening highlighted instead of underlined.
    const runOwn = mkRef(
      "وَٱللَّهُ عَلِيمٌ حَكِيمٌ",
      "وَمِنَ ٱلْأَعْرَابِ مَن يَتَّخِذُ مَا يُنفِقُ مَغْرَمًا",
      "وَيَتَرَبَّصُ بِكُمُ ٱلدَّوَآئِرَ عَلَيْهِمْ دَآئِرَةُ ٱلسَّوْءِ وَٱللَّهُ سَمِيعٌ عَلِيمٌ وَمِنَ ٱلْأَعْرَابِ مَن يُؤْمِنُ بِٱللَّهِ وَٱلْيَوْمِ ٱلْـَٔاخِرِ",
    );
    const runOther = mkRef(
      "وَٱللَّهُ سَمِيعٌ عَلِيمٌ",
      "وَمِنَ ٱلْأَعْرَابِ مَن يُؤْمِنُ بِٱللَّهِ وَٱلْيَوْمِ ٱلْـَٔاخِرِ",
      "وَٱلسَّٰبِقُونَ ٱلْأَوَّلُونَ مِنَ ٱلْمُهَٰجِرِينَ وَٱلْأَنصَارِ",
      20,
    );
    view.rerender(<SimilarVerseLine reference={runOwn} isRTL={false} accent="#0f766e" compareWith={[runOther]} />);
    expect(styleOf("وَمِنَ", { first: true })).toMatchObject({ color: "#0f766e", fontWeight: "700" });
    expect(styleOf("ٱلْأَعْرَابِ", { first: true })).toMatchObject({ color: "#0f766e", fontWeight: "700" });
    expect(styleOf("يَتَّخِذُ", { first: true })).toMatchObject({ textDecorationLine: "underline" });

    // Ayah numbers stay glued via NBSP and render between verses.
    const glued: SimilarRef = {
      surah: 79,
      ayah: 33,
      surahName: "النازعات",
      page: 584,
      pre: "والجبال ارساها",
      similar: "متاعا لكم ولانعامكم",
      post: "فاذا جاءت الطامة الكبرى",
      ayahEnds: [{ after: 1, ayah: 32 }, { after: 4, ayah: 33 }],
    };
    view.rerender(<SimilarVerseLine reference={glued} isRTL accent="#0f766e" />);
    const raw = { normalizer: (text: string) => text };
    expect(screen.getByText("\u00A0(٣٣)", raw)).toBeTruthy();
    expect(screen.queryByText(" (٣٣)", raw)).toBeNull();
    expect(screen.getByText("\u00A0(٣٢)", raw)).toBeTruthy();
  });

  it("names the gap mark in place on web while hiding the ellipsis symbol", () => {
    const os = jest.replaceProperty(Platform, "OS", "web");
    try {
      const ref = mkRef("فقال قال رب اني", "وهن العظم", "مني شيئا حقا ابدا", 19, { ayahEnds: [{ after: 5, ayah: 4 }], gaps: [5] });
      render(<SimilarVerseLine reference={ref} isRTL={false} accent="#0f766e" />);
      expect(screen.getByText("\u00A0…", { includeHiddenElements: true }).props["aria-hidden"]).toBe(true);
      expect(screen.getByText(" words left out ")).toBeTruthy();
    } finally {
      os.restore();
    }
  });

  it("shows three siblings in comparison, expands the rest, and reveals sibling meanings on request", async () => {
    const siblings = [1, 2, 3, 4, 5].map((n) => mkRef("", "اخ", `ساق${n}`, 20 + n));
    const group: SimilarGroup = { groupId: "g", kind: "similar", self: mkRef("", "اخ", "اصل"), siblings };
    const db = {
      getAllAsync: async () => siblings.concat(group.self).map((r) => ({ surah: r.surah, ayah: r.ayah, text: `meaning ${r.surah}` })),
    } as unknown as DatabaseExecutor;
    render(<SimilarVerseComparison db={db} groups={[group]} language="en" isRTL={false} accent="#0f766e" s={strings.en} width={358} />);
    await act(async () => {});
    expect(screen.queryByText("ساق4")).toBeNull();
    expect(screen.getByText("meaning 19")).toBeTruthy();
    expect(screen.queryByText("meaning 21")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Show 2 more" }));
    expect(screen.getByText("ساق5")).toBeTruthy();
    fireEvent.press(screen.getAllByRole("button", { name: strings.en.hifzSimilarShowMeaning })[0]);
    expect(screen.getByText("meaning 21")).toBeTruthy();
  });
});

describe("SQLite-backed passages, tail-only pairs, DriftPairPrompt and meaning anchor (MUT-01, MUT-04, MUT-05)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
    const insQuran = store.sql.prepare("INSERT OR REPLACE INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (?, ?, ?, 'x', 'x', ?)");
    for (const [key, text] of Object.entries(PASSAGE_AYAT)) {
      const { surah, ayah } = parseKey(key);
      insQuran.run(surah, ayah, text, 1);
    }
    insQuran.run(114, 1, "قُلْ أَعُوذُ بِرَبِّ ٱلنَّاسِ", 604);
    for (const [key, [page, text]] of Object.entries(TAIL_VERSES)) {
      const { surah, ayah } = parseKey(key);
      insQuran.run(surah, ayah, text, page);
    }
    const insGroup = store.sql.prepare("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES (?, ?, 'cue', 'test', ?)");
    const insRef = store.sql.prepare(
      "INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, pre_text, similar_text, post_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const [surah, ayah, pre, similar, post] of PASSAGE_REFS) {
      const id = `${surah}:${ayah}`;
      insGroup.run(id, "similar", 0);
      insRef.run(id, 0, surah, ayah, "سورة", pre, similar, post);
      insRef.run(id, 1, 114, 1, "سورة", null, null, null);
    }
    Object.entries(TAIL_GROUPS).forEach(([id, refs], order) => {
      insGroup.run(id, "tail", order);
      refs.forEach((ref, idx) => {
        const { surah, ayah } = parseKey(ref);
        insRef.run(id, idx, surah, ayah, SURAH_NAMES[surah], null, null, null);
      });
    });
    for (const [key, meaning] of Object.entries(MEANINGS)) {
      const { surah, ayah } = parseKey(key);
      store.sql.prepare("INSERT INTO translations (surah, ayah, text_en) VALUES (?, ?, ?)").run(surah, ayah, meaning.en);
      store.sql.prepare("INSERT INTO tafseer (surah, ayah, source, text) VALUES (?, ?, 'muyassar', ?)").run(surah, ayah, meaning.ar);
    }
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
  });

  const shown = async (surah: number, ayah: number) => (await similarGroupsForAyahs(store.db, [{ surah, ayah }]))[0].self;
  const pairOf = async (self: string, sibling: string): Promise<SimilarPair> => {
    const p = await similarPair(store.db, parseKey(self), parseKey(sibling));
    if (!p) throw new Error(`No pair for ${self} and ${sibling}`);
    return p;
  };
  const renderPrompt = (pair: SimilarPair, language: "en" | "ar", meanings: ReadonlyMap<string, string> = new Map()) =>
    render(
      <DriftPairPrompt
        pair={pair}
        target="self"
        dir={language === "ar" ? "rtl" : "ltr"}
        s={strings[language]}
        accent="#0d9488"
        accentText="#0f766e"
        busy={false}
        error={null}
        meanings={meanings}
        onNext={() => undefined}
      />,
    );

  it("formats bundled and rebuilt passages with gaps, deduplicated repeats, stripped marks and certain ayah ends only", async () => {
    expect((await shown(2, 178)).gaps).toEqual([6]);
    const tin = await shown(95, 6);
    expect([tin.gaps, tin.ayahEnds]).toEqual([[8], [{ after: 8, ayah: 6 }]]);

    const imran = await shown(3, 132);
    expect([imran.post, imran.gaps, imran.ayahEnds]).toEqual(["", [], [{ after: 4, ayah: 131 }]]);
    const tariq = await shown(86, 5);
    expect([tariq.post, tariq.gaps]).toEqual(["خُلِقَ مِن مَّآءٍۢ دَافِقٍۢ", []]);

    const sad = await shown(38, 12);
    expect(sad.post).not.toMatch(/[﴿﴾0-9]/);
    const post = wordsOf(sad.post);
    const at = (w: string) => wordsOf(`${sad.pre} ${sad.similar}`).length + post.indexOf(w);
    expect(sad.ayahEnds).toEqual([{ after: 5, ayah: 11 }, { after: at("الْأَوْتَادِ"), ayah: 12 }, { after: at("الْأَحْزَابُ"), ayah: 13 }]);
    expect((await shown(26, 69)).similar).toBe("وَٱتْلُ عَلَيْهِمْ نَبَأَ إِبْرَٰاهِيمَ");

    // Rebuilt Uthmani passages (38:12 without marks, 2:178 with long skip).
    const insGroup = store.sql.prepare("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES (?, 'similar', 'cue', 'test', 1)");
    const insRef = store.sql.prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, pre_text, similar_text, post_text) VALUES (?, ?, ?, ?, 'سورة', ?, ?, ?)");
    insGroup.run("rebuilt-38");
    insRef.run("rebuilt-38", 0, 38, 12, PASSAGE_AYAT["38:11"], "كَذَّبَتْ قَبْلَهُمْ قَوْمُ نُوحٍ", `وَعَادٌ وَفِرْعَوْنُ ذُو ٱلْأَوْتَادِ ${PASSAGE_AYAT["38:13"]} إِن كُلٌّ`);
    insRef.run("rebuilt-38", 1, 114, 1, null, null, null);
    const reb38 = (await similarGroupsForAyahs(store.db, [{ surah: 38, ayah: 12 }])).find((g) => g.groupId === "rebuilt-38")!.self;
    const p38 = wordsOf(`${reb38.pre} ${reb38.similar} ${reb38.post}`);
    expect(reb38.gaps).toEqual([]);
    expect(reb38.ayahEnds).toEqual([
      { after: p38.indexOf("ٱلْأَحْزَابِ"), ayah: 11 },
      { after: p38.indexOf("ٱلْأَوْتَادِ"), ayah: 12 },
      { after: p38.indexOf("ٱلْأَحْزَابُ"), ayah: 13 },
    ]);

    insGroup.run("rebuilt-2");
    insRef.run("rebuilt-2", 0, 2, 178, wordsOf(PASSAGE_AYAT["2:177"]).slice(-3).join(" "), wordsOf(PASSAGE_AYAT["2:178"]).slice(0, 4).join(" "), PASSAGE_AYAT["2:179"]);
    insRef.run("rebuilt-2", 1, 114, 1, null, null, null);
    const reb2 = (await similarGroupsForAyahs(store.db, [{ surah: 2, ayah: 178 }])).find((g) => g.groupId === "rebuilt-2")!.self;
    expect([reb2.gaps, reb2.ayahEnds]).toEqual([[6], [{ after: 2, ayah: 177 }]]);

    // Uncertain ayah numbers: unrelated preceding surah and pause-cut ayah are not numbered.
    const insQ = store.sql.prepare("INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, text_qcf2, v2_page) VALUES (?, ?, ?, 'x', 'x', 1)");
    for (const [s, a, t] of [
      [5, 1, "قال ربي اني دعوت قومي ليلا ونهارا"],
      [5, 2, "فلم يزدهم دعائي الا فرارا"],
      [5, 3, "واني كلما دعوتهم لتغفر لهم جعلوا اصابعهم في اذانهم"],
      [7, 4, "ثم توفى كل نفس ما كسبت وهم لا يظلمون"],
    ] as const) {
      insQ.run(s, a, t);
    }
    insGroup.run("uncertain");
    insRef.run("uncertain", 0, 5, 2, "ثم توفى كل نفس ما كسبت وهم لا يظلمون", "فلم يزدهم دعائي", "الا فرارا");
    insRef.run("uncertain", 1, 5, 3, "فلم يزدهم دعائي الا فرارا", "واني كلما دعوتهم", "لتغفر لهم ۗ");
    const [unc] = await similarGroupsForAyahs(store.db, [{ surah: 5, ayah: 2 }]);
    expect(unc.self.ayahEnds).toEqual([]);
    expect(unc.siblings[0].ayahEnds).toEqual([{ after: 4, ayah: 2 }]);
  });

  it("splits tail-only verses and distinguishes identical pairs by before, after, or surah name", async () => {
    const tail = await pairOf("8:75", "9:115");
    expect(`${tail.self.pre} ${tail.self.similar}`).toBe(TAIL_VERSES["8:75"][1]);
    expect(`${tail.sibling.pre} ${tail.sibling.similar}`).toBe(TAIL_VERSES["9:115"][1]);
    expect([tail.self.similar, tail.sibling.similar, tail.self.context]).toEqual(["إِنَّ ٱللَّهَ بِكُلِّ شَىْءٍ عَلِيمٌۢ", "إِنَّ ٱللَّهَ بِكُلِّ شَىْءٍ عَلِيمٌ", undefined]);
    const [g8] = await similarGroupsForAyahs(store.db, [parseKey("8:75")]);
    expect(g8.self.pre).not.toBe("");
    expect(g8.siblings[0].similar).toBe("إِنَّ ٱللَّهَ بِكُلِّ شَىْءٍ عَلِيمٌ");

    const beforePair = await pairOf("26:9", "26:140");
    expect(beforePair.self.context).toEqual({ before: TAIL_VERSES["26:8"][1], after: null, surahName: false });
    expect(beforePair.sibling.context?.before).toBe("فَأَهْلَكْنَٰهُمْ إِنَّ فِى ذَٰلِكَ لَـَٔايَةً وَمَا كَانَ أَكْثَرُهُم مُّؤْمِنِينَ");

    renderPrompt(await pairOf("23:7", "70:31"), "en");
    const opts = screen.getAllByRole("radio");
    expect(within(opts[0]).getByText("المؤمنون")).toBeTruthy();
    expect(within(opts[1]).getByText("المعارج")).toBeTruthy();
    expect(screen.queryByText("\u200Eالمعارج\u200E 70:31")).toBeNull();
  });

  it.each(["en", "ar"] as const)("renders tail-only prompt, after-context, and meaning anchors in prompt and comparison (%s)", async (language) => {
    const s = strings[language];
    const meaningMap = new Map(Object.entries(MEANINGS).map(([k, m]) => [k, m[language]]));

    // Tail-only prompt hides refs and meanings until answered.
    const tailView = renderPrompt(await pairOf("8:75", "9:115"), language, meaningMap);
    const tailOpts = screen.getAllByRole("radio");
    expect(tailOpts).toHaveLength(2);
    expect(within(tailOpts[0]).getByText(TAIL_VERSES["8:75"][1])).toBeTruthy();
    expect(within(tailOpts[1]).getByText(TAIL_VERSES["9:115"][1])).toBeTruthy();
    expect(screen.queryByText(/التوبة \S+/)).toBeNull();
    expect(screen.queryByText(MEANINGS["8:75"][language])).toBeNull();
    expect(screen.queryByText(/^Translation of ayah|^تفسير الآية/)).toBeNull();
    fireEvent.press(tailOpts[1]);
    expect(screen.getByText(MEANINGS["8:75"][language])).toBeTruthy();
    expect(screen.getByText(MEANINGS["9:115"][language])).toBeTruthy();
    expect(screen.getByText(interpolate(s.hifzSimilarMeaning, { ref: language === "ar" ? "٨:٧٥" : "8:75" }))).toBeTruthy();
    expect(screen.getByText(interpolate(s.hifzSimilarMeaning, { ref: language === "ar" ? "٩:١١٥" : "9:115" }))).toBeTruthy();
    tailView.unmount();

    // Identical verses with identical preceding ayahs show following ayah context without surah name.
    const afterPair = await pairOf("26:9", "26:68");
    expect(afterPair.self.context).toEqual({ before: null, after: "وَإِذْ نَادَىٰ رَبُّكَ مُوسَىٰٓ", surahName: false });
    const afterView = renderPrompt(afterPair, language);
    const afterOpts = screen.getAllByRole("radio");
    expect(within(afterOpts[0]).getByText("وَإِذْ نَادَىٰ رَبُّكَ مُوسَىٰٓ …")).toBeTruthy();
    expect(within(afterOpts[1]).getByText("وَٱتْلُ عَلَيْهِمْ نَبَأَ إِبْرَٰهِيمَ …")).toBeTruthy();
    expect(screen.queryByText("الشعراء")).toBeNull();
    afterView.unmount();

    // Comparison loads translation (EN) or Muyassar tafsir (AR) once and reveals sibling meaning on press.
    const groups = await similarGroupsForAyahs(store.db, [parseKey("8:75")]);
    const reads = jest.spyOn(store.db, "getAllAsync");
    const mkView = (list: typeof groups) => (
      <SimilarVerseComparison db={store.db} groups={list} language={language} isRTL={language === "ar"} accent="#0f766e" s={s} width={358} />
    );
    const comp = render(mkView(groups));
    expect(await screen.findByText(MEANINGS["8:75"][language])).toBeTruthy();
    expect(screen.queryByText(MEANINGS["9:115"][language])).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: s.hifzSimilarShowMeaning }));
    expect(screen.getByText(MEANINGS["9:115"][language])).toBeTruthy();
    expect(screen.queryByRole("button", { name: s.hifzSimilarShowMeaning })).toBeNull();
    expect(screen.queryByText(MEANINGS["8:75"][language === "ar" ? "en" : "ar"])).toBeNull();
    comp.rerender(mkView([...groups]));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(reads.mock.calls.filter(([src]) => /FROM (translations|tafseer)/.test(String(src)))).toHaveLength(1);
    reads.mockRestore();
  });
});
