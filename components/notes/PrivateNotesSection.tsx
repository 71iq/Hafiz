import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Plus, Trash2 } from "lucide-react-native";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useOperationNotice } from "@/components/ui/OperationNoticeProvider";
import { formatAyahRef } from "@/lib/arabic";
import { useDatabase } from "@/lib/database/provider";
import { isSupabaseConfigured } from "@/lib/supabase";
import { useSettings } from "@/lib/settings/context";
import { subscribeSyncCompleted, syncChangedLocalData } from "@/lib/sync/events";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import {
  deletePrivateNote,
  listPrivateNotesForAyah,
  type PrivateNote,
} from "@/lib/notes/queries";
import { PrivateNoteSheet } from "./PrivateNoteSheet";
import { manropeStyle, mirroredRowStyle, textStartStyle } from "@/lib/ui/direction";

type Props = {
  surah: number;
  ayah: number;
};

export function PrivateNotesSection({ surah, ayah }: Props) {
  const db = useDatabase();
  const s = useStrings();
  const { isDark, isRTL } = useSettings();
  const [notes, setNotes] = useState<PrivateNote[]>([]);
  const [editingNote, setEditingNote] = useState<PrivateNote | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PrivateNote | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const showNotice = useOperationNotice();
  const latestLoadRef = useRef(0);
  const deletingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      latestLoadRef.current += 1;
    };
  }, []);

  const loadNotes = useCallback(async () => {
    const request = ++latestLoadRef.current;
    try {
      setLoadFailed(false);
      const rows = await listPrivateNotesForAyah(db, surah, ayah);
      if (!mountedRef.current || request !== latestLoadRef.current) return;
      setNotes(rows);
    } catch (e) {
      console.warn("[PrivateNotesSection] Failed to load notes:", e);
      if (mountedRef.current && request === latestLoadRef.current) setLoadFailed(true);
    }
  }, [ayah, db, surah]);

  useEffect(() => {
    loadNotes().catch(console.warn);
  }, [loadNotes]);

  useEffect(
    () =>
      subscribeSyncCompleted((summary) => {
        if (syncChangedLocalData(summary)) loadNotes().catch(console.warn);
      }),
    [loadNotes],
  );

  // Deleting asks first; a failure keeps the dialog open with its error and the note in place.
  const confirmDelete = useCallback(async () => {
    const note = pendingDelete;
    if (!note || deletingRef.current) return;
    deletingRef.current = true;
    setDeletingNoteId(note.id);
    setDeleteError(null);
    try {
      await deletePrivateNote(db, note.id);
      if (!mountedRef.current) return;
      setPendingDelete(null);
      await loadNotes();
    } catch (e) {
      console.warn("[PrivateNotesSection] Failed to delete note:", e);
      if (mountedRef.current) setDeleteError(s.privateNoteDeleteFailed);
    } finally {
      deletingRef.current = false;
      if (mountedRef.current) setDeletingNoteId(null);
    }
  }, [db, loadNotes, pendingDelete, s.privateNoteDeleteFailed]);

  const handleSaved = useCallback(() => {
    showNotice(s.privateNoteSaved);
    loadNotes().catch(console.warn);
  }, [loadNotes, s.privateNoteSaved, showNotice]);

  const openCreate = useCallback(() => {
    setEditingNote(null);
    setSheetOpen(true);
  }, []);

  const openEdit = useCallback((note: PrivateNote) => {
    setEditingNote(note);
    setSheetOpen(true);
  }, []);

  const mutedColor = isDark ? "#737373" : "#A39B93";

  return (
    <View>
      <View
        className="mb-3 items-center justify-between"
        style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}
      >
        <Text className="text-charcoal dark:text-neutral-100" style={manropeStyle(15, "bold", { dir: isRTL })}>
          {s.privateNotes}
        </Text>
        <Pressable
          onPress={openCreate}
          accessibilityRole="button"
          className="items-center gap-1 rounded-full bg-primary-accent px-3 py-1.5"
          style={{ ...mirroredRowStyle(isRTL), minHeight: 44 }}
        >
          <Plus size={13} color="#FFFFFF" />
          <Text style={manropeStyle(12, "semibold", { color: "#FFFFFF" })}>{s.privateNoteAdd}</Text>
        </Pressable>
      </View>

      {loadFailed ? (
        <View className="gap-2">
          <Text className="text-red-600 dark:text-red-400" style={manropeStyle(13, "medium", { dir: isRTL })}>
            {s.privateNotesLoadFailed}
          </Text>
          <Pressable
            onPress={() => loadNotes().catch(console.warn)}
            accessibilityRole="button"
            className={`min-h-[44px] justify-center rounded-full bg-surface px-4 dark:bg-surface-dark ${isRTL ? "self-end" : "self-start"}`}
          >
            <Text className="text-primary-accent dark:text-primary-bright" style={manropeStyle(13, "semibold")}>
              {s.detailRetry}
            </Text>
          </Pressable>
        </View>
      ) : notes.length === 0 ? (
        <View>
          <Text className="text-warm-500 dark:text-neutral-400" style={manropeStyle(13, "regular", { dir: isRTL, lineHeight: 20 })}>
            {s.privateNotesEmpty}
          </Text>
          <Text className="mt-1 text-warm-500 dark:text-neutral-400" style={manropeStyle(12, "regular", { dir: isRTL, lineHeight: 18 })}>
            {isSupabaseConfigured() ? s.privateNotesSyncHint : s.privateNotesLocalOnly}
          </Text>
        </View>
      ) : (
        <View className="gap-2">
          {notes.map((note) => (
            <Pressable
              key={note.id}
              onPress={() => openEdit(note)}
              className="rounded-2xl bg-surface-low px-3.5 py-3 dark:bg-surface-dark-low"
              style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}
            >
              <View className="items-start gap-3" style={mirroredRowStyle(isRTL)}>
                <View className="min-w-0 flex-1">
                  <Text
                    className="text-charcoal dark:text-neutral-200"
                    style={{ ...manropeStyle(13, "regular", { lineHeight: 20 }), ...textStartStyle(isRTL), writingDirection: isRTL ? "rtl" : "ltr" }}
                    numberOfLines={4}
                  >
                    {note.content}
                  </Text>
                  {note.ayahStart !== note.ayahEnd ? (
                    <Text className="mt-1 text-primary-muted dark:text-primary-bright" style={manropeStyle(11, "semibold", { dir: isRTL })}>
                      {interpolate(s.privateNoteRange, {
                        range: `${formatAyahRef(isRTL, note.surah, note.ayahStart)}-${formatAyahRef(isRTL, note.surah, note.ayahEnd)}`,
                      })}
                    </Text>
                  ) : null}
                  <Text className="mt-2 text-warm-400 dark:text-neutral-500" style={manropeStyle(10, "medium", { dir: isRTL })}>
                    {new Date(note.updatedAt).toLocaleDateString()}
                  </Text>
                </View>
                <Pressable
                  onPress={(event) => {
                    event.stopPropagation?.();
                    setDeleteError(null);
                    setPendingDelete(note);
                  }}
                  disabled={deletingNoteId === note.id}
                  accessibilityRole="button"
                  accessibilityLabel={s.privateNoteDeleteConfirm}
                  className="h-11 w-11 items-center justify-center rounded-full"
                  style={{ opacity: deletingNoteId === note.id ? 0.45 : 1 }}
                >
                  <Trash2 size={14} color={mutedColor} />
                </Pressable>
              </View>
            </Pressable>
          ))}
        </View>
      )}

      <PrivateNoteSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        surah={surah}
        ayahStart={ayah}
        ayahEnd={ayah}
        note={editingNote}
        onSaved={handleSaved}
      />
      <ConfirmDialog
        visible={pendingDelete !== null}
        title={s.privateNoteDeleteTitle}
        message={s.privateNoteDeleteMessage}
        cancelLabel={s.privateNoteDeleteCancel}
        confirmLabel={deletingNoteId ? s.privateNoteDeleting : s.privateNoteDeleteConfirm}
        destructive
        confirmLoading={deletingNoteId !== null}
        error={deleteError}
        isDark={isDark}
        isRTL={isRTL}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          confirmDelete().catch(console.warn);
        }}
      />
    </View>
  );
}
