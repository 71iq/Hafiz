import type React from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { Check } from "lucide-react-native";
import { Qcf2AyahText } from "@/components/flashcards/Qcf2AyahText";
import { QiraatBlocks } from "@/components/mushaf/QiraatBlocks";
import { cardStateColor, reviewSideColor } from "@/lib/fsrs/review-colors";
import { State } from "@/lib/fsrs/scheduler";
import type { SmartDeckRef } from "@/lib/fsrs/smart-decks";
import { formatAyahs } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { parseQiraatText } from "@/lib/qiraat/parse";
import { useSettings } from "@/lib/settings/context";
import {
  containsArabic,
  endOfSurahText,
  formatAyahKeyArabic,
  getCardAnswerOverride,
  getModeName,
  getSmartPrompt,
  isSmartReviewCard,
  isWordTestMode,
  REVIEW_MODE_TONES,
  type CardData,
  type ReviewMode,
} from "@/lib/study/session-cards";
import { manropeStyle, mirroredRowStyle, rtlTextStyle } from "@/lib/ui/direction";

/** The Arabic reading face on web; native keeps the system Arabic face rather than the Latin UI font. */
const ARABIC_READING_FONT = Platform.OS === "web" ? "IBMPlexSansArabic, NotoSansArabic, system-ui" : undefined;

export function ModeTagsRow({
  activeModes,
  currentSideIndex,
  maxWidth,
}: {
  activeModes: ReviewMode[];
  currentSideIndex: number;
  maxWidth: number;
}) {
  const { isDark, isRTL } = useSettings();
  const s = useStrings();
  return (
    <View className="items-center px-6 pb-3">
      <View className="flex-row flex-wrap gap-2" style={{ width: "100%", maxWidth, flexDirection: isRTL ? "row-reverse" : "row" }}>
        {activeModes.map((mode, i) => {
          const color = reviewSideColor(REVIEW_MODE_TONES[mode], isDark);
          const isActive = i === currentSideIndex;
          const isDone = i < currentSideIndex;
          return (
            <View
              key={mode}
              className="items-center gap-1 px-3 py-1.5 rounded-full"
              style={{
                backgroundColor: isActive ? color.fill : "transparent",
                borderWidth: 1.5,
                borderColor: isActive ? color.fill : color.text,
                ...mirroredRowStyle(isRTL),
              }}
            >
              {/* A finished side keeps full contrast and gains a check instead of fading. */}
              {isDone ? <Check size={12} color={color.text} /> : null}
              <Text
                style={manropeStyle(11, isActive ? "semibold" : "medium", {
                  dir: isRTL,
                  align: "none",
                  color: isActive ? color.onFill : color.text,
                })}
              >
                {getModeName(mode, s)}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

export function QuranCardText({
  textQcf2,
  textUthmani,
  fallbackText,
  v2Page,
  fontSize,
  lineHeight,
  highlightWordPos,
  surah,
  ayah,
  hasAyahMarker,
  colorClassName,
  accessibilityLanguage,
}: {
  textQcf2?: string | null;
  textUthmani?: string | null;
  fallbackText?: string;
  v2Page?: number | null;
  fontSize: number;
  lineHeight: number;
  highlightWordPos?: number;
  surah?: number;
  ayah?: number;
  hasAyahMarker?: boolean;
  colorClassName?: string;
  accessibilityLanguage?: string;
}) {
  if (textQcf2 && textUthmani && v2Page) {
    return (
      <Qcf2AyahText
        textQcf2={textQcf2}
        textUthmani={textUthmani}
        v2Page={v2Page}
        fontSize={fontSize}
        lineHeight={lineHeight}
        highlightWordPos={highlightWordPos}
        surah={surah}
        ayah={ayah}
        hasAyahMarker={hasAyahMarker}
        colorClassName={colorClassName}
      />
    );
  }
  return (
    <Text
      className={`${colorClassName ?? "text-charcoal dark:text-neutral-100"} text-center`}
      accessibilityLanguage={accessibilityLanguage}
      style={{ fontSize, lineHeight, writingDirection: "rtl" }}
    >
      {fallbackText ?? textUthmani ?? "—"}
    </Text>
  );
}

export function TestModePrompt({
  mode,
  card,
  fontSize,
  lineHeight,
}: {
  mode: ReviewMode;
  card: CardData;
  fontSize: number;
  lineHeight: number;
}) {
  return (
    <View>
      {mode === "smartRefs" ? (
        <SmartCueText card={card} fontSize={fontSize} lineHeight={lineHeight} />
      ) : (
        <QuranCardText
          textQcf2={card.textQcf2}
          textUthmani={card.textUthmani}
          v2Page={card.v2Page}
          fontSize={fontSize}
          lineHeight={lineHeight}
          highlightWordPos={isWordTestMode(mode) ? card.wordPos : undefined}
          surah={card.surah}
          ayah={card.ayah}
        />
      )}
    </View>
  );
}

export function TestModeAnswer({
  mode,
  card,
  fontSize,
  lineHeight,
  tafseerSourceLabel,
}: {
  mode: ReviewMode;
  card: CardData;
  fontSize: number;
  lineHeight: number;
  tafseerSourceLabel: string | null;
}) {
  const { isRTL } = useSettings();
  const s = useStrings();
  const customAnswer = getCardAnswerOverride(card, mode);
  if (customAnswer) {
    return <CustomAnswerText text={customAnswer} fontSize={Math.max(15, fontSize * 0.55)} label={s.sessionPersonalAnswer} isRTL={isRTL} />;
  }

  switch (mode) {
    case "nextAyah":
      return <QuranCardText textQcf2={card.nextAyahQcf2} textUthmani={card.nextAyahText} v2Page={card.nextV2Page} fontSize={fontSize} lineHeight={lineHeight} />;
    case "previousAyah":
      return <QuranCardText textQcf2={card.prevAyahQcf2} textUthmani={card.prevAyahText} v2Page={card.prevV2Page} fontSize={fontSize} lineHeight={lineHeight} />;
    case "translation":
      return (
        <View>
          <Text
            className="text-charcoal dark:text-neutral-200"
            // English translation stays LTR in either interface language.
            style={manropeStyle(15, "regular", { dir: false, lineHeight: 24 })}
          >
            {card.translation}
          </Text>
          <SourceLine text={interpolate(s.sessionSourceLabel, { source: s.sessionTranslationSource })} isRTL={isRTL} />
        </View>
      );
    case "tafseer":
      return (
        <View>
          <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled>
            <Text
              className="text-charcoal dark:text-neutral-200"
              style={{ ...manropeStyle(14, "regular", { lineHeight: 22 }), textAlign: "right", writingDirection: "rtl" }}
            >
              {card.tafseer}
            </Text>
          </ScrollView>
          {tafseerSourceLabel ? <SourceLine text={interpolate(s.sessionSourceLabel, { source: tafseerSourceLabel })} isRTL={isRTL} /> : null}
        </View>
      );
    case "surahName":
      return (
        <Text className="text-primary-accent dark:text-primary-bright text-center" style={manropeStyle(22, "bold", { dir: true, align: "center" })}>
          {card.surahName}
        </Text>
      );
    case "wordMeaningArabic":
      // A meaning is prose about the word, so it takes the tafsir answer's face, a little larger
      // because it is short, not the Quran text size.
      return (
        <Text className="text-charcoal dark:text-neutral-100 text-center" style={manropeStyle(17, "medium", { dir: true, align: "center", lineHeight: 28 })}>
          {card.wordMeaningAr ?? "—"}
        </Text>
      );
    case "wordMeaningTranslation":
      return (
        <Text className="text-charcoal dark:text-neutral-200" style={manropeStyle(15, "regular", { lineHeight: 24 })}>
          {card.wordMeaningEn ?? "—"}
        </Text>
      );
    case "smartRefs":
      return <SmartRefsAnswer card={card} fontSize={fontSize * 0.82} lineHeight={lineHeight * 0.82} s={s} isRTL={isRTL} />;
    case "qiraatReading":
      return <QiraatAnswer card={card} s={s} isRTL={isRTL} />;
    case "asbabReading":
      return <AsbabAnswer card={card} s={s} isRTL={isRTL} />;
    default: {
      const unknown: never = mode;
      return unknown;
    }
  }
}

/** The answer's source, small and muted under translation and tafsir answers. */
function SourceLine({ text, isRTL }: { text: string; isRTL: boolean }) {
  return (
    <Text className="mt-3 text-warm-500 dark:text-neutral-400" style={manropeStyle(11, "medium", { dir: isRTL })}>
      {text}
    </Text>
  );
}

/**
 * A personal answer, labeled as the user's own so it is never read as the standard text. Line
 * breaks are kept; Arabic uses the reader's Arabic face instead of the Latin UI font.
 */
function CustomAnswerText({ text, fontSize, label, isRTL }: { text: string; fontSize: number; label: string; isRTL: boolean }) {
  const answerIsRTL = containsArabic(text);
  return (
    <View style={{ gap: 6 }}>
      <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(11, "semibold", { dir: isRTL })}>
        {label}
      </Text>
      <Text
        className="text-charcoal dark:text-neutral-100"
        style={{
          ...(answerIsRTL ? (ARABIC_READING_FONT ? { fontFamily: ARABIC_READING_FONT } : null) : { fontFamily: "Manrope_400Regular" }),
          fontSize,
          lineHeight: Math.round(fontSize * 1.62),
          ...rtlTextStyle(answerIsRTL),
        }}
      >
        {text}
      </Text>
    </View>
  );
}

export function CardFrontView({
  card,
  fontSize,
  lineHeight,
  uiLanguage,
  s,
}: {
  card: CardData;
  fontSize: number;
  lineHeight: number;
  uiLanguage: "en" | "ar";
  s: UIStrings;
}) {
  if (isSmartReviewCard(card)) {
    return <SmartCardFront card={card} fontSize={fontSize} lineHeight={lineHeight} s={s} />;
  }
  if (card.isWordCard && card.textQcf2 && card.v2Page) {
    return (
      <Qcf2AyahText
        textQcf2={card.textQcf2}
        textUthmani={card.textUthmani}
        v2Page={card.v2Page}
        fontSize={fontSize * 0.85}
        lineHeight={lineHeight * 0.85}
        highlightWordPos={card.wordPos}
        surah={card.surah}
        ayah={card.ayah}
      />
    );
  }
  return (
    <>
      {!card.isWordCard && card.uniqueFront.contextCount > 0 && (
        <Text
          className="text-warm-400 dark:text-neutral-500 text-center mb-3"
          style={{ fontFamily: "Manrope_400Regular", fontSize: 11 }}
        >
          {interpolate(s.sessionContextShown, {
            ayahs: formatAyahs(card.uniqueFront.contextCount, uiLanguage),
          })}
        </Text>
      )}
      {/* A repeated ayah shows the ayahs before it, each in its own page font, dimmed like the
          similar-verse context, then the card's own ayah. */}
      {!card.isWordCard &&
      card.textQcf2 &&
      card.v2Page &&
      card.uniqueFront.context.length === card.uniqueFront.contextCount ? (
        <View>
          {card.uniqueFront.context.map((context) => (
            <View key={`${context.surah}:${context.ayah}`} className="mb-2 opacity-80">
              <Qcf2AyahText
                textQcf2={context.textQcf2}
                textUthmani={context.textUthmani}
                v2Page={context.v2Page}
                fontSize={fontSize * 0.82}
                lineHeight={lineHeight * 0.82}
                surah={context.surah}
                ayah={context.ayah}
              />
            </View>
          ))}
          <Qcf2AyahText textQcf2={card.textQcf2} textUthmani={card.textUthmani} v2Page={card.v2Page} fontSize={fontSize} lineHeight={lineHeight} ayah={card.ayah} />
        </View>
      ) : (
        <Text
          className="text-charcoal dark:text-neutral-100 text-center"
          style={{ fontSize, lineHeight, writingDirection: "rtl" }}
        >
          {card.uniqueFront.text}
        </Text>
      )}
    </>
  );
}

function SmartCardFront({ card, fontSize, lineHeight, s }: { card: CardData; fontSize: number; lineHeight: number; s: UIStrings }) {
  return (
    <View className="items-center">
      <Text className="text-primary-accent dark:text-primary-bright text-center mb-2" style={manropeStyle(13, "bold")}>
        {card.smartDeckTitle}
      </Text>
      <Text className="text-warm-500 dark:text-neutral-400 text-center mb-5" style={manropeStyle(13, "medium", { lineHeight: 20 })}>
        {getSmartPrompt(card, s)}
      </Text>
      {(card.kind === "qiraat" || card.kind === "asbab") && card.textQcf2 && card.v2Page ? (
        <Qcf2AyahText textQcf2={card.textQcf2} textUthmani={card.textUthmani} v2Page={card.v2Page} fontSize={fontSize} lineHeight={lineHeight} ayah={card.ayah} />
      ) : (
        <SmartCueText card={card} fontSize={fontSize} lineHeight={lineHeight} />
      )}
    </View>
  );
}

function SmartCueText({ card, fontSize, lineHeight }: { card: CardData; fontSize: number; lineHeight: number }) {
  const smart = card.smart;
  const promptText = smart?.promptUthmani ?? card.uniqueFront.text;
  return (
    <View className="items-center">
      {card.kind === "mutashabihat" && smart?.needsExplicitRefLabel && (
        <Text className="text-warm-500 dark:text-neutral-400 text-center mb-3" style={manropeStyle(12, "bold", { dir: true, align: "center" })}>
          {card.surahName} {card.surah}:{card.ayah}
        </Text>
      )}
      {card.kind === "mutashabihat" && smart?.promptContextUthmani ? (
        <View className="mb-2 opacity-80">
          <QuranCardText
            textQcf2={smart.promptContextQcf2}
            textUthmani={smart.promptContextUthmani}
            v2Page={smart.promptContextV2Page}
            fontSize={fontSize * 0.82}
            lineHeight={lineHeight * 0.82}
            accessibilityLanguage="ar"
          />
        </View>
      ) : null}
      <QuranCardText
        textQcf2={smart?.promptQcf2}
        textUthmani={smart?.promptUthmani}
        fallbackText={promptText}
        v2Page={card.v2Page}
        fontSize={fontSize}
        lineHeight={lineHeight}
        hasAyahMarker={false}
        ayah={card.ayah}
      />
    </View>
  );
}

function SmartRefsAnswer({ card, fontSize, lineHeight, s, isRTL }: { card: CardData; fontSize: number; lineHeight: number; s: UIStrings; isRTL: boolean }) {
  const smart = card.smart;
  const refs = smart?.refs ?? [];
  const target = smart?.targetRef ?? refs[0] ?? null;
  const related = target
    ? refs.filter((ref) => ref.groupId !== target.groupId || ref.sortOrder !== target.sortOrder)
    : refs;
  const title = card.kind === "similarTail" ? s.smartDeckCorrectTail : s.smartDeckTargetAyah;
  const headingStyle = { ...manropeStyle(11, "bold", { dir: isRTL }), letterSpacing: 1.1 } as const;
  return (
    <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 12 }} nestedScrollEnabled>
      {smart?.answerKind === "nextAyah" && smart.nextAyah && (
        <>
          <Text accessibilityRole="header" className="text-warm-400 dark:text-neutral-500 uppercase" style={headingStyle}>
            {s.nextAyah}
          </Text>
          <SmartRefCard refData={{ ...smart.nextAyah, surahNameAr: card.surahName }} fontSize={fontSize} lineHeight={lineHeight} />
        </>
      )}
      {smart?.answerKind === "surahEnd" && (
        <Text
          accessibilityRole="header"
          className="text-primary-accent dark:text-primary-bright"
          style={{ ...headingStyle, fontSize: 15, letterSpacing: 0 }}
        >
          {endOfSurahText(card, s, isRTL)}
        </Text>
      )}
      <Text accessibilityRole="header" className="text-warm-400 dark:text-neutral-500 uppercase" style={headingStyle}>
        {title}
      </Text>
      <View className="gap-3">
        {card.kind === "similarTail" && smart?.hiddenAnswerUthmani && target && (
          <View className="rounded-2xl bg-primary-accent/10 dark:bg-primary-bright/10 p-4">
            <QuranCardText
              textQcf2={smart.hiddenAnswerQcf2}
              textUthmani={smart.hiddenAnswerUthmani}
              v2Page={target.v2Page}
              fontSize={fontSize * 1.08}
              lineHeight={lineHeight * 1.08}
              colorClassName="text-primary-accent dark:text-primary-bright"
              ayah={target.ayah}
            />
          </View>
        )}

        {card.kind !== "similarTail" && target && (
          <SmartRefCard refData={target} fontSize={fontSize} lineHeight={lineHeight} />
        )}

        {card.kind === "mutashabihat" && smart?.cue && (
          <Text
            className="text-warm-500 dark:text-neutral-400"
            style={{ ...manropeStyle(12, "medium", { lineHeight: 20 }), textAlign: "right", writingDirection: "rtl" }}
          >
            {s.smartDeckComparisonCue}: {smart.cue}
          </Text>
        )}

        {card.kind !== "similarTail" && related.length > 0 && (
          <>
            <Text accessibilityRole="header" className="text-warm-400 dark:text-neutral-500 uppercase mt-2" style={headingStyle}>
              {s.smartDeckRelatedAyahs}
            </Text>
            {related.map((ref, index) => (
              <SmartRefCard
                key={`${ref.groupId}:${ref.sortOrder}:${ref.surah}:${ref.ayah}:${index}`}
                refData={ref}
                fontSize={fontSize}
                lineHeight={lineHeight}
              />
            ))}
          </>
        )}
      </View>
    </ScrollView>
  );
}

function SmartRefCard({
  refData,
  fontSize,
  lineHeight,
}: {
  refData: Pick<SmartDeckRef, "surah" | "ayah" | "surahNameAr" | "textQcf2" | "textUthmani" | "v2Page">;
  fontSize: number;
  lineHeight: number;
}) {
  return (
    <View className="rounded-2xl bg-surface-low dark:bg-surface-dark-low p-4">
      <View className="flex-row-reverse items-center justify-between mb-3">
        <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(13, "bold", { dir: true, align: "none" })}>
          {refData.surah}:{refData.ayah}
        </Text>
        <Text
          className="text-warm-500 dark:text-neutral-400 flex-1 mr-3"
          style={{ ...manropeStyle(12, "medium"), textAlign: "right", writingDirection: "rtl" }}
          numberOfLines={1}
        >
          {refData.surahNameAr}
        </Text>
      </View>
      <QuranCardText
        textQcf2={refData.textQcf2}
        textUthmani={refData.textUthmani}
        v2Page={refData.v2Page}
        fontSize={fontSize}
        lineHeight={lineHeight}
        ayah={refData.ayah}
        accessibilityLanguage="ar"
      />
    </View>
  );
}

function ReadingAnswerSection({
  empty,
  emptyLabel,
  header,
  coversPrefix,
  group,
  isRTL,
  children,
}: {
  empty: boolean;
  emptyLabel: string;
  header: string;
  coversPrefix: string;
  group?: string[];
  isRTL: boolean;
  children: React.ReactNode;
}) {
  if (empty) {
    return (
      <Text className="text-warm-500 dark:text-neutral-400 text-center" style={{ writingDirection: "rtl" }}>
        {emptyLabel}
      </Text>
    );
  }
  const coversLabel =
    group && group.length > 1 ? `${coversPrefix}: ${group.map(formatAyahKeyArabic).join("، ")}` : null;
  return (
    <ScrollView style={{ maxHeight: 420 }} nestedScrollEnabled>
      <Text className="text-xs font-medium text-warm-400 dark:text-neutral-500 uppercase tracking-wider mb-3" style={rtlTextStyle(isRTL)}>
        {header}
      </Text>
      {coversLabel && (
        <View className="mb-3 px-3 py-2 rounded-full bg-primary-accent/10 dark:bg-primary-bright/10 self-start">
          <Text className="text-xs text-primary-accent dark:text-primary-bright" style={{ writingDirection: "rtl" }}>
            {coversLabel}
          </Text>
        </View>
      )}
      {children}
    </ScrollView>
  );
}

function QiraatAnswer({ card, s, isRTL }: { card: CardData; s: UIStrings; isRTL: boolean }) {
  const blocks = parseQiraatText(card.smart?.qiraatText ?? "");
  return (
    <ReadingAnswerSection
      empty={blocks.length === 0}
      emptyLabel={s.noQiraatData}
      header={s.qiraatHeader}
      coversPrefix={s.qiraatCoversAyahs}
      group={card.smart?.qiraatGroup}
      isRTL={isRTL}
    >
      <QiraatBlocks blocks={blocks} />
    </ReadingAnswerSection>
  );
}

function AsbabAnswer({ card, s, isRTL }: { card: CardData; s: UIStrings; isRTL: boolean }) {
  const occasions = card.smart?.asbabOccasions ?? [];
  return (
    <ReadingAnswerSection
      empty={occasions.length === 0}
      emptyLabel={s.noAsbabData}
      header={s.asbabHeader}
      coversPrefix={s.asbabCoversAyahs}
      group={card.smart?.asbabGroup}
      isRTL={isRTL}
    >
      <View className="gap-3">
        {occasions.map((occasion, index) => (
          <View key={`${card.surah}:${card.ayah}:${index}`} className="rounded-2xl bg-surface-low dark:bg-surface-dark-low p-4">
            {occasions.length > 1 && (
              <Text
                className="mb-2 text-primary-accent dark:text-primary-bright"
                style={{ ...manropeStyle(12, "bold"), textAlign: "right", writingDirection: "rtl" }}
              >
                {`${s.smartDeckReasonLabel} ${index + 1}`}
              </Text>
            )}
            <Text className="text-base text-charcoal dark:text-neutral-200 leading-8" style={{ writingDirection: "rtl", textAlign: "right" }}>
              {occasion}
            </Text>
          </View>
        ))}
      </View>
    </ReadingAnswerSection>
  );
}

const STATE_LABEL_KEYS: Record<number, keyof UIStrings> = {
  [State.New]: "flashcardsSummaryNew",
  [State.Learning]: "flashcardsSummaryLearning",
  [State.Review]: "flashcardsSummaryReview",
  [State.Relearning]: "flashcardsSummaryRelearning",
};

export function CardStateBadge({ state, isDark, s }: { state: number; isDark: boolean; s: UIStrings }) {
  const token = cardStateColor(state, isDark);
  return (
    <View className="px-3 py-1 rounded-full" style={{ backgroundColor: token.fill }}>
      <Text style={manropeStyle(10, "semibold", { color: token.onFill })}>{s[STATE_LABEL_KEYS[state] ?? "flashcardsSummaryNew"]}</Text>
    </View>
  );
}
