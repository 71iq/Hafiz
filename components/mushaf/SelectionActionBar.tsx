import { useState, useCallback, type ReactNode } from "react";
import { View, Text, Pressable, ActivityIndicator } from "react-native";
import { formatAyahRef, toArabicNumber } from "@/lib/arabic";
import { Copy, BookMarked, Highlighter, PenLine, StickyNote, Trash2, Check } from "lucide-react-native";
import * as Clipboard from "@/lib/clipboard";
import { systemConfirmsCopy } from "@/lib/clipboard-feedback";
import { OverlayBody, OverlayHeader, ResponsiveOverlay } from "@/components/ui/ResponsiveOverlay";
import { useSelection } from "@/lib/selection/context";
import { useDatabase } from "@/lib/database/provider";
import { useStrings } from "@/lib/i18n/useStrings";
import { useSettings } from "@/lib/settings/context";
import { buildAyahCopyText } from "@/lib/selection/queries";
import { HIGHLIGHT_COLORS, highlightColorNameKey } from "@/lib/selection/types";
import { loadMushafIndex, type MushafIndex } from "@/lib/mushaf/position";
import { WriteReflectionSheet } from "@/components/reflections/WriteReflectionSheet";
import { PrivateNoteSheet } from "@/components/notes/PrivateNoteSheet";
import { manropeStyle, mirroredRowStyle } from "@/lib/ui/direction";
import { useAsyncValue } from "@/lib/ui/use-async-load";

type BusyAction = "copy" | "highlight" | "remove-highlight" | "bookmark";

/** "Al-Baqarah 2:255" / "البقرة ٢:٢٥٥", or a range "2:255-257" in the same surah. */
function selectionTitle(
  index: MushafIndex | null,
  isRTL: boolean,
  surah: number,
  ayahStart: number,
  ayahEnd: number,
): string {
  const meta = index?.surahByNumber.get(surah);
  const name = meta ? (isRTL ? meta.name_arabic : meta.name_english) : "";
  const start = formatAyahRef(isRTL, surah, ayahStart);
  const ref = ayahEnd !== ayahStart ? `${start}-${isRTL ? toArabicNumber(ayahEnd) : ayahEnd}` : start;
  return name ? `${name} ${ref}` : ref;
}

export function SelectionActionBar() {
  const db = useDatabase();
  const s = useStrings();
  const { isDark, isRTL, themeColors, uiLanguage } = useSettings();
  const {
    selection,
    clearSelection,
    addHighlightForSelection,
    removeHighlightForSelection,
    toggleBookmarkForSelection,
    showToast,
    isBookmarked,
    getHighlightColor,
  } = useSelection();
  const [showColors, setShowColors] = useState(false);
  const [showWriteReflection, setShowWriteReflection] = useState(false);
  const [showPrivateNote, setShowPrivateNote] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const index = useAsyncValue<MushafIndex | null>(
    selection ? "loaded" : null,
    () => loadMushafIndex(db),
    null,
    "[SelectionActionBar] Failed to load surah names:",
    db,
  );

  const isOpen = selection !== null;
  const currentHighlight = selection ? getHighlightColor(selection.start.surah, selection.start.ayah) : undefined;
  const currentlyBookmarked = selection ? isBookmarked(selection.start.surah, selection.start.ayah) : false;
  const actionBusy = busyAction !== null;

  const handleClose = useCallback(() => {
    setShowColors(false);
    clearSelection();
  }, [clearSelection]);

  const runAction = useCallback(
    async (action: BusyAction, work: () => Promise<void>, failMessage: string, logLabel: string) => {
      if (actionBusy) return;
      setBusyAction(action);
      try {
        await work();
        handleClose();
      } catch (e) {
        console.warn(`[SelectionActionBar] Failed to ${logLabel}:`, e);
        showToast(failMessage);
      } finally {
        setBusyAction(null);
      }
    },
    [actionBusy, handleClose, showToast],
  );

  const handleCopy = useCallback(
    () =>
      selection
        ? runAction(
            "copy",
            async () => {
              const { start } = selection;
              const text = await buildAyahCopyText(db, start.surah, start.ayah, start.ayah, uiLanguage);
              if (!text) throw new Error("Ayah text is unavailable");
              await Clipboard.setStringAsync(text);
              if (!systemConfirmsCopy()) showToast(s.copied);
            },
            s.copyFailed,
            "copy selection",
          )
        : undefined,
    [db, runAction, s.copied, s.copyFailed, selection, showToast, uiLanguage],
  );

  const handleHighlightColor = useCallback(
    (color: string) =>
      runAction(
        "highlight",
        async () => {
          await addHighlightForSelection(color);
          showToast(s.highlightAdded);
        },
        s.highlightActionFailed,
        "highlight selection",
      ),
    [addHighlightForSelection, runAction, s.highlightActionFailed, s.highlightAdded, showToast],
  );

  const handleRemoveHighlight = useCallback(
    () =>
      runAction(
        "remove-highlight",
        async () => {
          await removeHighlightForSelection();
          showToast(s.highlightRemoved);
        },
        s.highlightActionFailed,
        "remove highlight",
      ),
    [removeHighlightForSelection, runAction, s.highlightActionFailed, s.highlightRemoved, showToast],
  );

  const handleBookmark = useCallback(
    () =>
      runAction(
        "bookmark",
        async () => {
          const result = await toggleBookmarkForSelection();
          if (result === "added") showToast(s.bookmarkAdded);
          else if (result === "removed") showToast(s.bookmarkRemoved);
        },
        s.bookmarkActionFailed,
        "toggle bookmark",
      ),
    [runAction, s.bookmarkActionFailed, s.bookmarkAdded, s.bookmarkRemoved, showToast, toggleBookmarkForSelection],
  );

  const iconColor = isDark ? "#e5e5e5" : "#2D2D2D";
  const mutedColor = isDark ? "#a3a3a3" : "#7A634D";
  const title = selection
    ? selectionTitle(index, isRTL, selection.start.surah, selection.start.ayah, selection.end.ayah)
    : "";
  const ayahPreview = selection
    ? `${formatAyahRef(isRTL, selection.start.surah, selection.start.ayah)}${selection.start.ayah !== selection.end.ayah ? `-${formatAyahRef(isRTL, selection.end.ayah)}` : ""}`
    : "";

  const actions: Array<{
    key: string;
    icon: ReactNode;
    label: string;
    onPress: () => void;
    active?: boolean;
    busy?: boolean;
    dimmed?: boolean;
    expanded?: boolean;
  }> = [
    {
      key: "copy",
      icon: <Copy size={20} color={iconColor} />,
      label: s.copy,
      onPress: handleCopy,
      busy: busyAction === "copy",
      dimmed: actionBusy && busyAction !== "copy",
    },
    {
      key: "reflect",
      icon: <PenLine size={20} color={iconColor} />,
      label: s.shareReflectionAction,
      onPress: () => setShowWriteReflection(true),
      dimmed: actionBusy,
    },
    {
      key: "note",
      icon: <StickyNote size={20} color={iconColor} />,
      label: s.privateNoteAction,
      onPress: () => setShowPrivateNote(true),
      dimmed: actionBusy,
    },
    {
      key: "highlight",
      icon: <Highlighter size={20} color={currentHighlight ?? iconColor} />,
      label: s.highlight,
      onPress: () => setShowColors((v) => !v),
      active: showColors,
      busy: busyAction === "highlight" || busyAction === "remove-highlight",
      dimmed: actionBusy && busyAction !== "highlight" && busyAction !== "remove-highlight",
      expanded: showColors,
    },
    {
      key: "bookmark",
      icon: <BookMarked size={20} color={currentlyBookmarked ? "#B7791F" : iconColor} />,
      label: currentlyBookmarked ? s.removeBookmark : s.bookmark,
      onPress: handleBookmark,
      busy: busyAction === "bookmark",
      dimmed: actionBusy && busyAction !== "bookmark",
    },
  ];

  const renderSwatchTile = (
    key: string,
    label: string,
    role: "radio" | "button",
    circleBg: string,
    onPress: () => void,
    children: ReactNode,
    opts?: { checked?: boolean; dimmed?: boolean; borderWidth?: number; borderColor?: string },
  ) => (
    <Pressable
      key={key}
      onPress={onPress}
      disabled={actionBusy}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={role === "radio" ? { checked: opts?.checked, disabled: actionBusy } : { disabled: actionBusy }}
      style={({ pressed }) => ({
        width: 60,
        minHeight: 64,
        alignItems: "center",
        justifyContent: "flex-start",
        gap: 4,
        paddingTop: 4,
        opacity: (opts?.dimmed ?? actionBusy) ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: 18,
          backgroundColor: circleBg,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: opts?.borderWidth ?? 0,
          borderColor: opts?.borderColor,
        }}
      >
        {children}
      </View>
      <Text numberOfLines={2} style={manropeStyle(11, "medium", { align: "center", lineHeight: 14, color: mutedColor })}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <>
    <ResponsiveOverlay
      open={isOpen}
      onClose={handleClose}
      phonePresentation="sheet"
      desktopPresentation="dialog"
      maxWidth={480}
    >
      <OverlayHeader title={title} onClose={handleClose} isRTL={isRTL} />
      <OverlayBody contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 20 }}>
        {/* Five equal columns with two-line labels fit 320px phones. The row mirrors by hand, so it
            pins LTR coordinates; an inherited "rtl" would flip it back. */}
        <View style={{ ...mirroredRowStyle(isRTL), alignItems: "flex-start", gap: 4, marginBottom: showColors ? 12 : 0 }}>
          {actions.map(({ key, icon, label, onPress, active, busy = false, dimmed = false, expanded }) => {
            const disabled = busy || dimmed;
            return (
              <Pressable
                key={key}
                onPress={onPress}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ disabled, busy, ...(expanded !== undefined ? { expanded } : null) }}
                style={({ pressed }) => ({
                  flex: 1,
                  minWidth: 0,
                  minHeight: 64,
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 2,
                  paddingVertical: 8,
                  borderRadius: 16,
                  opacity: dimmed ? 0.45 : pressed ? 0.7 : 1,
                  backgroundColor: active
                    ? (isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)")
                    : "transparent",
                })}
              >
                <View style={{ height: 20, justifyContent: "center" }}>
                  {busy ? <ActivityIndicator size="small" color={isDark ? "#2dd4bf" : "#0d9488"} /> : icon}
                </View>
                <Text
                  style={manropeStyle(11, "medium", { dir: isRTL, align: "center", lineHeight: 15, color: mutedColor })}
                  numberOfLines={2}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {showColors && (
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={s.highlight}
            style={{
              direction: isRTL ? "rtl" : "ltr",
              flexDirection: "row",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: 4,
              paddingTop: 4,
            }}
          >
            {HIGHLIGHT_COLORS.map((color) => {
              const selected = currentHighlight === color;
              return renderSwatchTile(
                color,
                s[highlightColorNameKey(color)],
                "radio",
                color,
                () => handleHighlightColor(color),
                selected ? <Check size={16} color="#2D2D2D" /> : null,
                { checked: selected, borderWidth: selected ? 3 : 0, borderColor: isDark ? "#fff" : "#2D2D2D" },
              );
            })}
            {currentHighlight &&
              renderSwatchTile(
                "remove",
                s.readerRemoveHighlight,
                "button",
                themeColors.surfaceMid,
                handleRemoveHighlight,
                busyAction === "remove-highlight" ? (
                  <ActivityIndicator size="small" color={mutedColor} />
                ) : (
                  <Trash2 size={16} color={mutedColor} />
                ),
                { dimmed: actionBusy && busyAction !== "remove-highlight" },
              )}
          </View>
        )}
      </OverlayBody>
    </ResponsiveOverlay>

    {selection && (
      <WriteReflectionSheet
        open={showWriteReflection}
        onClose={() => {
          setShowWriteReflection(false);
          handleClose();
        }}
        surah={selection.start.surah}
        ayahStart={selection.start.ayah}
        ayahEnd={selection.end.ayah}
        ayahPreview={ayahPreview}
      />
    )}
    {selection && (
      <PrivateNoteSheet
        open={showPrivateNote}
        onClose={() => {
          setShowPrivateNote(false);
          handleClose();
        }}
        surah={selection.start.surah}
        ayahStart={selection.start.ayah}
        ayahEnd={selection.end.ayah}
        ayahPreview={ayahPreview}
      />
    )}
    </>
  );
}
