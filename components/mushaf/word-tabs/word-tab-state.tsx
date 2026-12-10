import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useDelayedLoading } from "./use-delayed-loading";

export type KeyedLoadState<T> =
  | { status: "loading"; showLoading: boolean }
  | { status: "error"; retry: () => void }
  | { status: "ready"; data: T; retry: () => void; setData: (updater: (prev: T) => T) => void };

/**
 * Loads keyed async data for a word-detail tab, discarding stale responses when the key changes,
 * surfacing errors with a retry callback, and delaying the loading label to avoid flashes.
 */
export function useWordTabLoad<T>(key: string, loader: () => Promise<T>, errorLog: string): KeyedLoadState<T> {
  const [attempt, setAttempt] = useState(0);
  const fullKey = `${key}#${attempt}`;
  const [state, setState] = useState<
    { key: string; status: "ready"; data: T } | { key: string; status: "error" } | null
  >(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    let cancelled = false;
    loaderRef.current().then(
      (data) => {
        if (!cancelled) setState({ key: fullKey, status: "ready", data });
      },
      (error) => {
        console.warn(errorLog, error);
        if (!cancelled) setState({ key: fullKey, status: "error" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [fullKey, errorLog]);

  const current = state?.key === fullKey ? state : null;
  const showLoading = useDelayedLoading(current === null);
  const retry = () => setAttempt((value) => value + 1);

  if (!current) return { status: "loading", showLoading };
  if (current.status === "error") return { status: "error", retry };
  return {
    status: "ready",
    data: current.data,
    retry,
    setData: (updater) =>
      setState((prev) =>
        prev && prev.key === fullKey && prev.status === "ready" ? { ...prev, data: updater(prev.data) } : prev,
      ),
  };
}

export function WordTabLoading({ show, label }: { show: boolean; label: string }) {
  return (
    <View className="py-6 items-center">
      {show ? <Text className="text-warm-500 dark:text-neutral-400 text-sm">{label}</Text> : null}
    </View>
  );
}

export function WordTabEmpty({
  label,
  rtl,
  className = "py-6 items-center",
  textClassName = "text-warm-500 dark:text-neutral-400 text-sm",
}: {
  label: string;
  rtl?: boolean;
  className?: string;
  textClassName?: string;
}) {
  return (
    <View className={className}>
      <Text className={textClassName} style={rtl !== undefined ? { writingDirection: rtl ? "rtl" : "ltr" } : undefined}>
        {label}
      </Text>
    </View>
  );
}

export function WordTabError({
  message,
  retryLabel,
  onRetry,
  isRTL,
  containerClassName = "py-6 items-center gap-3",
  textClassName = "text-red-600 dark:text-red-400 text-sm",
  buttonClassName = "min-h-[44px] justify-center rounded-full bg-surface-low px-4 dark:bg-surface-dark-low",
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
  isRTL: boolean;
  containerClassName?: string;
  textClassName?: string;
  buttonClassName?: string;
}) {
  return (
    <View className={containerClassName}>
      <Text className={textClassName} style={{ writingDirection: isRTL ? "rtl" : "ltr" }}>
        {message}
      </Text>
      <Pressable onPress={onRetry} accessibilityRole="button" className={buttonClassName}>
        <Text
          className="text-primary-accent dark:text-primary-bright"
          style={{ fontFamily: "Manrope_600SemiBold", fontSize: 13 }}
        >
          {retryLabel}
        </Text>
      </Pressable>
    </View>
  );
}
