import { useState } from "react";
import { Pressable, View } from "react-native";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { renderCopy } from "@/lib/engagement/copy";
import type { StepAmount } from "@/lib/engagement/step";
import type { UIStrings } from "@/lib/i18n/strings";

type Props = {
  open: boolean;
  onClose: () => void;
  language: "en" | "ar";
  s: UIStrings;
  /** {{minimum}}: the minimum in the unit the tally uses. */
  minimum: StepAmount;
  /** {{cutoff}}: the make-up cutoff as a clock time. */
  cutoff: string;
  /** rules.hide names the Show my streak switch, so it shows only where that switch does. */
  hideAvailable?: boolean;
  /**
   * The current streak began under the earlier rules (WP-01), where grace days still add to it, so
   * rules.keep is not yet true for it: up.rules says so among the first lines.
   */
  oldRun?: boolean;
  /** rules.together names days kept together, so it shows only while a buddy link exists (6.9). */
  together?: boolean;
};

/**
 * 6.4 and 8.9: the four lines and why the streak exists first, then "More" for the rest. rules.why
 * leads outside More (GR1-03), so someone anxious about a miss reads it without looking for it.
 */
const FIRST = ["rules.minimum", "rules.streak", "rules.makeup", "rules.lifetime", "rules.why"] as const;
/** rules.together shows only with a buddy link, so the sheet names nothing the app cannot do. */
const MORE = [
  "rules.grace",
  "rules.keep",
  "rules.earnback",
  "rules.month",
  "rules.offapp",
  "rules.together",
  "rules.hide",
] as const;

export function streakRuleLines(
  input: Pick<Props, "language" | "minimum" | "cutoff" | "hideAvailable" | "oldRun" | "together">,
  expanded: boolean,
): readonly { key: string; text: string }[] {
  const more = MORE.filter(
    (key) => (key !== "rules.hide" || input.hideAvailable !== false) && (key !== "rules.together" || input.together === true),
  );
  const first: readonly string[] = input.oldRun ? [...FIRST.slice(0, 2), "up.rules", ...FIRST.slice(2)] : FIRST;
  const keys = expanded ? [...first, ...more] : first;
  return keys.flatMap((key) => {
    const text = renderCopy(key, { minimum: input.minimum, cutoff: input.cutoff }, { language: input.language });
    return text === null ? [] : [{ key, text }];
  });
}

/** "How your streak works" (8.9), opened from the Home streak card. */
export function StreakRulesSheet({ open, onClose, language, s, minimum, cutoff, hideAvailable, oldRun, together }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const [expanded, setExpanded] = useState(false);
  const close = () => {
    setExpanded(false);
    onClose();
  };
  return (
    <ResponsiveSheet open={open} onClose={close} maxWidth={480} maxHeight={620}>
      <OverlayHeader title={s["rules.title"]} onClose={close} isRTL={dir === "rtl"} showHandle />
      <OverlayBody contentContainerClassName="px-5 py-4" contentContainerStyle={{ gap: 12 }}>
        {streakRuleLines({ language, minimum, cutoff, hideAvailable, oldRun, together }, expanded).map((line) => (
          <View key={line.key} className="rounded-2xl bg-surface-low dark:bg-surface-dark-low px-4 py-3">
            <Text
              dir={dir}
              style={{ fontFamily: "Manrope_500Medium", fontSize: 14, lineHeight: 21 }}
              className="text-charcoal dark:text-neutral-200"
            >
              {line.text}
            </Text>
          </View>
        ))}
        {expanded ? null : (
          <Pressable
            onPress={() => setExpanded(true)}
            accessibilityRole="button"
            className={`min-h-[44px] justify-center ${dir === "rtl" ? "items-end" : "items-start"}`}
          >
            <Text
              dir={dir}
              className="text-primary-muted dark:text-primary-bright"
              style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14, lineHeight: 20 }}
            >
              {s["rules.more"]}
            </Text>
          </Pressable>
        )}
      </OverlayBody>
    </ResponsiveSheet>
  );
}
