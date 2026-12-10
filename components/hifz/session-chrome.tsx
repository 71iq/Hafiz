import { useEffect, type MutableRefObject, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { LoadingScreen } from "@/components/LoadingScreen";
import { Button } from "@/components/ui/Button";
import { DatabaseErrorState } from "@/components/ui/DatabaseErrorState";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Skeleton } from "@/components/ui/Skeleton";
import { Text } from "@/components/ui/Text";
import { useDatabaseStatus } from "@/lib/database/provider";
import type { AppDatabase } from "@/lib/database/types";
import { endReviewSession, type ReviewSessionRef } from "@/lib/fsrs/review-sessions";
import type { UIStrings } from "@/lib/i18n/strings";
import { useStrings } from "@/lib/i18n/useStrings";
import { manropeStyle, type Direction } from "@/lib/ui/direction";

/** The shared outline Button has no border; here an outline action needs one to read as a button. */
export const HIFZ_OUTLINE_BORDER = "border border-warm-300 dark:border-neutral-700";

export function HifzCloseButton({
  onPress,
  disabled,
  label,
  iconColor,
}: {
  onPress: () => void;
  disabled: boolean;
  label: string;
  iconColor: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      className={`w-11 h-11 rounded-full bg-surface-low dark:bg-surface-dark-low items-center justify-center ${disabled ? "opacity-50" : ""}`}
    >
      <X size={18} color={iconColor} />
    </Pressable>
  );
}

export function HifzSessionHeaderRow({
  dir,
  title,
  onClose,
  closePending,
  closeLabel,
  iconColor,
  className = "items-center justify-between pt-3 pb-2",
  maxWidth,
}: {
  dir: Direction;
  title: string;
  onClose: () => void;
  closePending: boolean;
  closeLabel: string;
  iconColor: string;
  className?: string;
  maxWidth?: number;
}) {
  return (
    <MirroredRow dir={dir} className={className} style={maxWidth ? { width: "100%", maxWidth } : undefined}>
      <HifzCloseButton onPress={onClose} disabled={closePending} label={closeLabel} iconColor={iconColor} />
      <Text dir={dir} style={manropeStyle(13, "semibold")} className="text-warm-700 dark:text-neutral-400">
        {title}
      </Text>
      <View style={{ width: 44 }} />
    </MirroredRow>
  );
}

export function HifzAlertText({ message, dir }: { message: string | null; dir: Direction }) {
  if (!message) return null;
  return (
    <Text
      dir={dir}
      align="center"
      className="text-red-700 dark:text-red-400"
      accessibilityRole="alert"
      style={manropeStyle(13, "medium", { lineHeight: 20 })}
    >
      {message}
    </Text>
  );
}

export function HifzRetryDoneActions({
  onRetry,
  onDone,
  s,
}: {
  onRetry: () => void;
  onDone: () => void;
  s: Pick<UIStrings, "homeLoadRetry" | "flashcardsSummaryDone">;
}) {
  return (
    <View className="w-full max-w-sm" style={{ gap: 10 }}>
      <Button label={s.homeLoadRetry} onPress={onRetry} />
      <Button variant="outline" className={HIFZ_OUTLINE_BORDER} label={s.flashcardsSummaryDone} onPress={onDone} />
    </View>
  );
}

/** Leaving by any route that ends the screen without exit() still ends the session. */
export function useEndHifzSessionOnUnmount(
  db: AppDatabase,
  sessionRef: MutableRefObject<ReviewSessionRef | null>,
): void {
  useEffect(
    () => () => {
      const session = sessionRef.current;
      if (session) endReviewSession(db, { session }).catch(console.warn);
    },
    [db, sessionRef],
  );
}

export function HifzLoadingSkeleton({
  isDark,
  titleWidth,
  bodyHeight,
}: {
  isDark: boolean;
  titleWidth: `${number}%`;
  bodyHeight: number;
}) {
  return (
    <SafeAreaView className="flex-1 bg-surface dark:bg-surface-dark">
      <View className="px-6 pt-6" style={{ gap: 16 }}>
        <Skeleton isDark={isDark} width={titleWidth} height={14} borderRadius={7} />
        <Skeleton isDark={isDark} width="100%" height={bodyHeight} borderRadius={24} />
      </View>
    </SafeAreaView>
  );
}

/** Opened from a deep link or a reminder, a hifz route waits for the database like the other routes. */
export function HifzDatabaseGate({ children }: { children: ReactNode }) {
  const { isReady, progress, error } = useDatabaseStatus();
  const s = useStrings();
  if (error) return <DatabaseErrorState title={s.databaseError} message={error} />;
  if (!isReady) return <LoadingScreen progress={progress} />;
  return <>{children}</>;
}
