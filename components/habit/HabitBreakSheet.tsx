import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { ChevronLeft, ChevronRight, X as XIcon } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { OverlayBody, OverlayFooter, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { formatShortDate } from "@/components/habit/WirdStreakCard";
import { useSettings } from "@/lib/settings/context";
import { manropeStyle } from "@/lib/ui/direction";
import { mutedIconColor } from "@/lib/ui/theme-icons";
import type { AppDatabase } from "@/lib/database/types";
import { addDays, localDateOf } from "@/lib/habit/dates";
import {
  clearExcusedDay,
  EXCUSE_DAYS_AHEAD,
  EXCUSE_DAYS_BACK,
  endHabitPause,
  markExcusedDays,
  readExcusedDays,
  setHabitPause,
  type ExcusedDay,
} from "@/lib/habit/queries";
import type { OffAppTarget } from "@/lib/habit/off-app";
import { EXCUSE_REASONS, type ExcuseReason, type HabitPause } from "@/lib/habit/types";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { normalizeDateDigits } from "@/lib/date";
import { formatDays, formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";

type Props = {
  open: boolean;
  onClose: () => void;
  db: AppDatabase;
  pause: HabitPause | null;
  language: "en" | "ar";
  isDark: boolean;
  s: UIStrings;
  /** The reason chosen when the sheet opens, as from the welcome back's travel or illness answer (7.4). */
  initialReason?: ExcuseReason;
  /**
   * D-16: "I did my wird away from Hafiz" for the dates it is open (today, yesterday while make-up is
   * open), as the Home card offers them. A tap stages the entry and closes the sheet.
   */
  offApp?: Readonly<{
    today: string | null;
    yesterday: string | null;
    onPress: (target: OffAppTarget) => void;
  }> | null;
};

type Tab = "excuse" | "pause";

const DATE_PAGE_SIZE = 7;
const PAUSE_LENGTHS = [7, 14, 30, 60] as const;
const EXCUSE_REASON_KEYS: Record<ExcuseReason, keyof UIStrings> = {
  illness: "habitExcuseIllness",
  travel: "habitExcuseTravel",
  menstruation: "habitExcuseMenstruation",
  other: "habitExcuseOther",
};

function Chip({
  label,
  selected,
  onPress,
  disabled,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      aria-pressed={selected}
      onPress={onPress}
      disabled={disabled}
      className={`min-h-[44px] justify-center rounded-full px-3.5 ${selected ? "bg-primary-accent/15 dark:bg-primary-bright/15" : "bg-surface-low dark:bg-surface-dark-low"}`}
    >
      <Text
        className={selected ? "text-primary-muted dark:text-primary-bright" : "text-charcoal dark:text-neutral-200"}
        style={manropeStyle(13, "semibold")}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Excused days and pause (STR-11 to STR-13). Both are free, private and easy to undo. Excused days
 * can be marked 3 days back to 30 ahead; a pause lasts up to 60 days.
 */
export function HabitBreakSheet(props: Props) {
  if (!props.open) return null;
  return <HabitBreakSheetContent {...props} />;
}

function HabitBreakSheetContent({ open, onClose, db, pause, language, isDark, s, initialReason, offApp }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const mutedIcon = mutedIconColor(useSettings().effectiveTheme);
  const [tab, setTab] = useState<Tab>("excuse");
  const [reason, setReason] = useState<ExcuseReason>("illness");
  const [startOffset, setStartOffset] = useState<number>(0);
  const [firstOffset, setFirstOffset] = useState(-EXCUSE_DAYS_BACK);
  const [lengthText, setLengthText] = useState("1");
  const [pauseLength, setPauseLength] = useState<number>(7);
  const [marked, setMarked] = useState<ExcusedDay[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const busyRef = useRef(false);
  const latestLoadRef = useRef(0);
  const mountedRef = useRef(true);
  const today = localDateOf(new Date());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      latestLoadRef.current += 1;
    };
  }, []);

  const loadMarked = useCallback(async () => {
    const request = ++latestLoadRef.current;
    const now = localDateOf(new Date());
    const rows = await readExcusedDays(db, addDays(now, -EXCUSE_DAYS_BACK), addDays(now, EXCUSE_DAYS_AHEAD));
    if (mountedRef.current && request === latestLoadRef.current) setMarked(rows);
  }, [db]);

  useEffect(() => {
    if (!open || !initialReason) return;
    setTab("excuse");
    setReason(initialReason);
  }, [initialReason, open]);

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    loadMarked().catch((error) => console.warn("[Habit] Could not load excused days:", error));
  }, [loadMarked, open]);

  const from = addDays(today, startOffset);
  const lastOffset = Math.min(firstOffset + DATE_PAGE_SIZE - 1, EXCUSE_DAYS_AHEAD);
  const visibleOffsets = Array.from({ length: lastOffset - firstOffset + 1 }, (_, i) => firstOffset + i);
  const maxLength = EXCUSE_DAYS_AHEAD - startOffset + 1;
  const length = Number(lengthText);
  const to = /^\d+$/.test(lengthText) && length >= 1 && length <= maxLength ? addDays(from, length - 1) : null;
  const Previous = dir === "rtl" ? ChevronRight : ChevronLeft;
  const Next = dir === "rtl" ? ChevronLeft : ChevronRight;

  const run = useCallback(
    async (work: () => Promise<void>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setMessage(null);
      try {
        await work();
        emitHabitChanged();
        await loadMarked();
        if (mountedRef.current) setMessage(s.habitBreakSaved);
      } catch (error) {
        console.warn("[Habit] Break change failed:", error);
        if (mountedRef.current) setMessage(s.habitBreakFailed);
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [loadMarked, s.habitBreakFailed, s.habitBreakSaved],
  );

  const startLabel = (offset: number) => {
    if (offset === -1) return s.habitExcuseYesterday;
    if (offset === 0) return s.habitExcuseToday;
    if (offset === 1) return s.habitExcuseTomorrow;
    return formatShortDate(addDays(today, offset), language);
  };

  const pauseActive = pause !== null && pause.end >= today;

  return (
    <ResponsiveSheet open={open} onClose={onClose} maxWidth={480} maxHeight={720} avoidKeyboard>
      <OverlayHeader title={s.habitBreakTitle} subtitle={s.habitBreakSubtitle} onClose={onClose} isRTL={dir === "rtl"} showHandle />
      <OverlayBody contentContainerClassName="px-5 py-4" contentContainerStyle={{ gap: 16 }}>
        {offApp && (offApp.today || offApp.yesterday) ? (
          <View style={{ gap: 8 }}>
            {([
              ["today", offApp.today],
              ["yesterday", offApp.yesterday],
            ] as const).map(([target, label]) =>
              label ? (
                <Button
                  key={target}
                  variant="outline"
                  dir={dir}
                  className="border border-warm-300 dark:border-neutral-700"
                  label={label}
                  disabled={busy}
                  onPress={() => {
                    offApp.onPress(target);
                    onClose();
                  }}
                />
              ) : null,
            )}
          </View>
        ) : null}
        <ToggleGroup<Tab>
          value={tab}
          onValueChange={setTab}
          dir={dir}
          items={[
            { value: "excuse", label: s.habitBreakTabExcuse },
            { value: "pause", label: s.habitBreakTabPause },
          ]}
        />

        {tab === "excuse" ? (
          <View style={{ gap: 14 }}>
            <View style={{ gap: 8 }}>
              <Text dir={dir} variant="label-lg">
                {s.habitExcuseReason}
              </Text>
              <MirroredRow dir={dir} className="flex-wrap gap-2">
                {EXCUSE_REASONS.map((value) => (
                  <Chip key={value} label={s[EXCUSE_REASON_KEYS[value]]} selected={reason === value} onPress={() => setReason(value)} />
                ))}
              </MirroredRow>
              {reason === "menstruation" ? (
                <Text dir={dir} variant="caption" style={{ lineHeight: 18 }}>
                  {s.habitMenstruationNote}
                </Text>
              ) : null}
              {reason === "illness" ? (
                <Text dir={dir} variant="caption">
                  {s.habitExcuseShifa}
                </Text>
              ) : null}
            </View>

            <View style={{ gap: 8 }}>
              <MirroredRow dir={dir} className="items-center justify-between gap-2">
                <Text dir={dir} variant="label-lg" className="flex-1">
                  {s.habitExcuseFrom} · {formatShortDate(from, language)}
                </Text>
                <Button
                  variant="ghost" size="icon" className="h-11 w-11"
                  accessibilityLabel={s.habitExcuseEarlierDates}
                  disabled={firstOffset === -EXCUSE_DAYS_BACK}
                  onPress={() => setFirstOffset(firstOffset - DATE_PAGE_SIZE)}
                >
                  <Previous size={18} color={mutedIcon} />
                </Button>
                <Button
                  variant="ghost" size="icon" className="h-11 w-11"
                  accessibilityLabel={s.habitExcuseLaterDates}
                  disabled={lastOffset === EXCUSE_DAYS_AHEAD}
                  onPress={() => setFirstOffset(firstOffset + DATE_PAGE_SIZE)}
                >
                  <Next size={18} color={mutedIcon} />
                </Button>
              </MirroredRow>
              <MirroredRow dir={dir} className="flex-wrap gap-2">
                {visibleOffsets.map((offset) => (
                  <Chip key={offset} label={startLabel(offset)} selected={startOffset === offset} onPress={() => setStartOffset(offset)} />
                ))}
              </MirroredRow>
            </View>

            <View style={{ gap: 8 }}>
              <Text dir={dir} variant="label-lg">
                {s.habitExcuseDays}
              </Text>
              <MirroredRow dir={dir} className="items-center gap-3">
                <Input
                  accessibilityLabel={s.habitExcuseDays}
                  dir={dir}
                  inputMode="numeric"
                  selectTextOnFocus
                  className="w-20 bg-surface-low"
                  value={language === "ar" ? lengthText.replace(/\d/g, (digit) => formatNumber(Number(digit), language)) : lengthText}
                  onChangeText={(text) => setLengthText(normalizeDateDigits(text))}
                  invalid={to === null}
                />
                <Text dir={dir} variant="caption" className="flex-1" accessibilityLiveRegion="polite">
                  {to
                    ? interpolate(s.habitExcuseThrough, { date: formatShortDate(to, language) })
                    : interpolate(s.habitExcuseDurationRange, { max: formatNumber(maxLength, language) })}
                </Text>
              </MirroredRow>
            </View>

            <Text dir={dir} variant="caption" style={{ lineHeight: 18 }}>
              {s.habitExcuseHint}
            </Text>
            {reason === "illness" || reason === "travel" ? (
              <Text dir={dir} variant="caption" style={{ lineHeight: 18 }}>
                {s.habitExcuseHadith}
              </Text>
            ) : null}

            {marked.length > 0 ? (
              <View style={{ gap: 6 }}>
                <Text dir={dir} variant="label-lg">
                  {s.habitExcuseMarked}
                </Text>
                {marked.map((day) => (
                  <MirroredRow
                    key={day.localDate}
                    dir={dir}
                    className="items-center justify-between rounded-2xl bg-surface-low dark:bg-surface-dark-low px-3 min-h-[44px]"
                  >
                    <Text dir={dir} style={manropeStyle(13, "medium")} className="text-charcoal dark:text-neutral-200">
                      {`${formatShortDate(day.localDate, language)} · ${s[EXCUSE_REASON_KEYS[day.reason]]}`}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={interpolate(s.habitExcuseRemoveLabel, { date: formatShortDate(day.localDate, language) })}
                      onPress={() => run(() => clearExcusedDay(db, { date: day.localDate }))}
                      disabled={busy}
                      className="w-11 h-11 items-center justify-center"
                    >
                      <XIcon size={15} color={mutedIcon} />
                    </Pressable>
                  </MirroredRow>
                ))}
              </View>
            ) : null}
          </View>
        ) : (
          <View style={{ gap: 14 }}>
            {pauseActive ? (
              <Text dir={dir} style={manropeStyle(15, "semibold")} className="text-charcoal dark:text-neutral-100">
                {interpolate(s.habitPauseActive, { date: formatShortDate(pause!.end, language) })}
              </Text>
            ) : (
              <View style={{ gap: 8 }}>
                <Text dir={dir} variant="label-lg">
                  {s.habitPauseLength}
                </Text>
                <MirroredRow dir={dir} className="flex-wrap gap-2">
                  {PAUSE_LENGTHS.map((days) => (
                    <Chip key={days} label={formatDays(days, language)} selected={pauseLength === days} onPress={() => setPauseLength(days)} />
                  ))}
                </MirroredRow>
              </View>
            )}
            <Text dir={dir} variant="caption" style={{ lineHeight: 18 }}>
              {s.habitPauseHint}
            </Text>
          </View>
        )}

        {message ? (
          <Text dir={dir} variant="caption" accessibilityLiveRegion="polite">
            {message}
          </Text>
        ) : null}
      </OverlayBody>
      <OverlayFooter isRTL={dir === "rtl"}>
        {tab === "excuse" ? (
          <Button
            className="flex-1"
            disabled={busy || to === null}
            onPress={() => {
              if (to) void run(() => markExcusedDays(db, { from, to, reason }));
            }}
            label={s.habitExcuseSave}
          />
        ) : pauseActive ? (
          <Button
            className="flex-1 border border-warm-300 dark:border-neutral-700"
            variant="outline"
            disabled={busy}
            onPress={() => run(() => endHabitPause(db))}
            label={s.habitPauseEnd}
          />
        ) : (
          <Button
            className="flex-1"
            disabled={busy}
            onPress={() => run(() => setHabitPause(db, { start: today, end: addDays(today, pauseLength - 1) }))}
            label={s.habitPauseStart}
          />
        )}
      </OverlayFooter>
    </ResponsiveSheet>
  );
}
