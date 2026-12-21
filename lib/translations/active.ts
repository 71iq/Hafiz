import type { DatabaseExecutor } from "@/lib/database/types";

// A failed restore or a second tab can leave a different translation in the shared table.
// Read its identity in the very same statement. An unavailable verse must never borrow another source.
export async function readActiveTranslations(
  db: DatabaseExecutor,
  language: string,
  surah: number,
  first: number,
  last: number,
) {
  const rows = await db.getAllAsync<{ surah: number; ayah: number; text: string }>(
    `SELECT surah, ayah, text FROM translation_active WHERE surah = ? AND ayah BETWEEN ? AND ?
      AND (SELECT value FROM user_settings WHERE key = 'translation_active_lang' AND deleted_at IS NULL) = ?
      ORDER BY ayah ASC`,
    [surah, first, last, language],
  );
  // U+FFFD means part of the supplied wording was lost during decoding.
  return rows.filter((row) => row.text.trim() && !row.text.includes("\uFFFD"));
}
