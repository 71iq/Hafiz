import {
  Fragment,
  cloneElement,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { Text, type GestureResponderEvent, type StyleProp, type TextStyle } from "react-native";
import { useSettings } from "@/lib/settings/context";
import { useWordInteraction } from "@/lib/word/context";
import { WordActionsContext, type WordRef } from "@/lib/word/store";
import { useChromeActions } from "@/lib/ui/chrome";
import { useWordTap } from "./useWordTap";
import { WEAK_SPOT_DARK, WEAK_SPOT_LIGHT } from "./WordToken";

type Props = {
  glyph: string;
  surah: number;
  ayah: number;
  wordPos: number;
  v2Page: number;
  fontSize: number;
  lineHeight: number;
  highlightColor?: string;
  arrivalWash?: string;
  /** ERR-06: nested text cannot hold a separate mark, so a weak spot is a solid underline. */
  weakSpot?: boolean;
  onPressIn?: (wordPos: number) => void;
};

/**
 * One tappable word nested inside an ayah's single Text. On Android each separate Text is clipped
 * to its own box, which cut page-font word glyphs that draw outside their advance; a nested span
 * shares the ayah's text layout and draws completely. The tooltip anchors to the touch point.
 */
function WordSpanInner({
  glyph,
  surah,
  ayah,
  wordPos,
  v2Page,
  fontSize,
  lineHeight,
  highlightColor,
  arrivalWash,
  weakSpot = false,
  onPressIn,
}: Props) {
  const { isTooltipSelected, press, longPress } = useWordTap({ surah, ayah, wordPos, v2Page });
  const { isDark } = useSettings();

  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      const { pageX, pageY } = event.nativeEvent;
      press((done) =>
        done({ x: pageX - fontSize / 2, y: pageY - lineHeight / 2, width: fontSize, height: lineHeight }),
      );
    },
    [press, fontSize, lineHeight],
  );

  const backgroundColor = arrivalWash
    ? arrivalWash
    : highlightColor
      ? highlightColor + "20"
      : isTooltipSelected
        ? "rgba(13, 148, 136, 0.08)"
        : undefined;

  return (
    <Text
      onPress={handlePress}
      onPressIn={onPressIn ? () => onPressIn(wordPos) : undefined}
      onLongPress={longPress}
      suppressHighlighting
      className={isTooltipSelected ? "text-primary-accent dark:text-primary-bright" : undefined}
      style={
        backgroundColor || weakSpot
          ? {
              ...(backgroundColor && { backgroundColor }),
              ...(weakSpot && {
                textDecorationLine: "underline" as const,
                textDecorationStyle: "solid" as const,
                textDecorationColor: isDark ? WEAK_SPOT_DARK : WEAK_SPOT_LIGHT,
              }),
            }
          : undefined
      }
    >
      {glyph}
    </Text>
  );
}

const WordSpan = memo(WordSpanInner);

type AyahWordTextProps = {
  words: string[];
  marker?: ReactNode;
  surah: number;
  ayah: number;
  v2Page: number;
  fontSize: number;
  lineHeight: number;
  className?: string;
  style?: StyleProp<TextStyle>;
  testID?: string;
  wordHighlightColor: (wordPos: number) => string | undefined;
  wordArrivalWash?: (wordPos: number) => string | undefined;
  wordWeakSpot?: (wordPos: number) => boolean;
  /** Long press on the nested end marker selects the ayah (Android delivers it to the ayah Text). */
  onMarkerLongPress?: () => void;
};

const MARKER = "marker" as const;

/**
 * One Text for a whole ayah with nested word spans. Android does not deliver long presses to nested
 * spans, so each span records the word under the finger and the ayah Text opens its detail sheet.
 */
export function AyahWordText(props: AyahWordTextProps) {
  const actions = useContext(WordActionsContext);
  if (actions) {
    return <AyahWordTextContent {...props} openDetail={actions.openDetail} />;
  }
  return <AyahWordTextContextBacked {...props} />;
}

function AyahWordTextContextBacked(props: AyahWordTextProps) {
  const { openDetail } = useWordInteraction();
  return <AyahWordTextContent {...props} openDetail={openDetail} />;
}

function AyahWordTextContent({
  words,
  marker,
  surah,
  ayah,
  v2Page,
  fontSize,
  lineHeight,
  className,
  style,
  testID,
  wordHighlightColor,
  wordArrivalWash,
  wordWeakSpot,
  onMarkerLongPress,
  openDetail,
}: AyahWordTextProps & { openDetail: (word: WordRef) => void }) {
  const { markActivity } = useChromeActions();
  const pressedWordRef = useRef<number | typeof MARKER | null>(null);
  const recordWord = useCallback((wordPos: number) => {
    pressedWordRef.current = wordPos;
  }, []);
  const recordMarker = useCallback(() => {
    pressedWordRef.current = MARKER;
  }, []);
  const handleLongPress = useCallback(() => {
    const wordPos = pressedWordRef.current;
    pressedWordRef.current = null;
    if (wordPos === null) return;
    markActivity();
    if (wordPos === MARKER) {
      onMarkerLongPress?.();
      return;
    }
    openDetail({ surah, ayah, wordPos, v2Page });
  }, [markActivity, onMarkerLongPress, openDetail, surah, ayah, v2Page]);
  // A touch that ends without a long press forgets its word, so a later long press on a gap or
  // the marker never opens a stale word.
  const forgetWord = useCallback(() => {
    pressedWordRef.current = null;
  }, []);

  return (
    <Text
      aria-hidden
      testID={testID}
      className={className}
      style={style}
      onLongPress={handleLongPress}
      onPressOut={forgetWord}
    >
      {words.map((glyph, i) => {
        const wordPos = i + 1;
        return (
          <Fragment key={`${surah}-${ayah}-w${i}`}>
            <WordSpan
              glyph={glyph}
              surah={surah}
              ayah={ayah}
              wordPos={wordPos}
              v2Page={v2Page}
              fontSize={fontSize}
              lineHeight={lineHeight}
              highlightColor={wordHighlightColor(wordPos)}
              arrivalWash={wordArrivalWash?.(wordPos)}
              weakSpot={wordWeakSpot?.(wordPos) ?? false}
              onPressIn={recordWord}
            />{" "}
          </Fragment>
        );
      })}
      {isValidElement(marker)
        ? cloneElement(marker as ReactElement<{ onPressIn?: () => void }>, {
            onPressIn: () => {
              (marker as ReactElement<{ onPressIn?: () => void }>).props.onPressIn?.();
              recordMarker();
            },
          })
        : marker}
    </Text>
  );
}
