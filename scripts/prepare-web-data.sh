#!/bin/bash
# Copy data files to public/ for web static serving.
# On web, these are fetched at runtime via fetch() instead of being
# bundled into the JS bundle via require().

set -euo pipefail

echo "Preparing web data files..."

if [ ! -s assets/data/quran.db ]; then
  node scripts/build-quran-db.mjs
fi

mkdir -p public/data/translations public/data/layout public/data/mutashabihat public/data/tafsir-sources

file_size() {
  stat -c %s "$1" 2>/dev/null || stat -f %z "$1"
}

sync_file() {
  local src="$1"
  local dst="$2"
  if [ ! -f "$dst" ] || [ "$src" -nt "$dst" ] || [ "$(file_size "$src")" != "$(file_size "$dst")" ]; then
    cp "$src" "$dst"
  fi
}

# Runtime JSON that is still intentionally lazy on web.
for file in \
  surah-info.json \
  wbw-arabic-meanings.json \
  irab-per-word.json \
  tajweed-rules-ar.json \
  tajweed-rules-en.json \
  al-qira-at-al-mawsoo-ah-al-qur-aniyyah.json \
  asbab-al-nuzul.json; do
  sync_file "assets/data/$file" "public/data/$file"
done

# The generated similar-verse rows; the raw NourQuran JSON is a build input only.
sync_file assets/data/mutashabihat/nourquran_hafiz_rows.json public/data/mutashabihat/nourquran_hafiz_rows.json
sync_file assets/data/layout/page-words.json public/data/layout/page-words.json
sync_file assets/data/layout/page-lines.json public/data/layout/page-lines.json

for file in assets/data/translations/*.json; do
  [ -f "$file" ] || continue
  sync_file "$file" "public/data/translations/${file##*/}"
done

# Gzip stale or missing tafsir sources in parallel across available CPU cores.
JOBS=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)
if [ "$JOBS" -gt 8 ]; then JOBS=8; fi

stale_pairs=()
for source_dir in assets/data/tafsir-sources/*; do
  [ -d "$source_dir" ] || continue
  source_name="${source_dir##*/}"
  target_dir="public/data/tafsir-sources/$source_name"
  mkdir -p "$target_dir"
  for source_file in "$source_dir"/*.json; do
    [ -f "$source_file" ] || continue
    target_file="$target_dir/${source_file##*/}.gz"
    if [ ! -f "$target_file" ] || [ "$source_file" -nt "$target_file" ]; then
      stale_pairs+=("$source_file" "$target_file")
    fi
  done
done

if [ "${#stale_pairs[@]}" -gt 0 ]; then
  printf '%s\0' "${stale_pairs[@]}" | xargs -0 -n 2 -P "$JOBS" sh -c '
    tmp="$2.tmp.$$"
    gzip -c "$1" > "$tmp" && mv "$tmp" "$2"
  ' _
fi

# Engagement D-38: reviewed copy packs and their manifest. A pack without a recorded review stops here.
node scripts/publish-copy-packs.mjs content/copy-packs public/data/copy-packs

echo "Done. Web data files copied to public/data/"
