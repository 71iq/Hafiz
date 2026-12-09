#!/usr/bin/env bash
# Build an isolated Android QA APK (com.anonymous.hafiz.qa). HAFIZ_QA_ABI defaults to arm64-v8a.
# Set it to x86_64 for the agent emulator. The APK installs beside any
# real Hafiz install and uses synthetic public Supabase values, so it never contacts a live backend.
# The JS bundle is built outside Gradle so Metro, Hermes and Gradle each run in their own 6 GiB scope.
# Quran datasets ship as .hafizdata assets (scripts/native-data-mirror.cjs), not inside the bundle.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/android/app/build/hafiz-prebuilt-bundle"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export CI=1 EXPO_NO_DOTENV=1 NODE_ENV=production
export EXPO_PUBLIC_SUPABASE_URL=https://synthetic.example.invalid EXPO_PUBLIC_SUPABASE_ANON_KEY=public-synthetic-key
export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk-amd64}" ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
scope() { systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 "$@"; }

mkdir -p "$OUT/assets" "$OUT/res" "$WORK/res"
ENTRY="$(node -e "require('expo/scripts/resolveAppEntry')" "$ROOT" android absolute)"
HERMESC="$(dirname "$(node --print "require.resolve('hermes-compiler/package.json', { paths: [require.resolve('react-native/package.json')] })")")/hermesc/linux64-bin/hermesc"

METRO_EXTRA_ARGS=()
if [ "${HAFIZ_RESET_METRO_CACHE:-0}" = "1" ]; then
  METRO_EXTRA_ARGS+=(--reset-cache)
fi

cd "$ROOT"
NODE_OPTIONS=--max-old-space-size=4096 scope npx expo export:embed --platform android --dev false --minify true \
  --entry-file "$ENTRY" --bundle-output "$WORK/index.android.bundle.js" --assets-dest "$WORK/res" \
  --max-workers "${HAFIZ_METRO_WORKERS:-4}" "${METRO_EXTRA_ARGS[@]}"
scope "$HERMESC" -emit-binary -O -w -out "$WORK/index.android.bundle" "$WORK/index.android.bundle.js"

# Preserve unchanged bundle/resource mtimes so Gradle's mergeReleaseResources stays incremental.
if [ ! -f "$OUT/assets/index.android.bundle" ] || ! cmp -s "$WORK/index.android.bundle" "$OUT/assets/index.android.bundle"; then
  mv "$WORK/index.android.bundle" "$OUT/assets/index.android.bundle"
fi
if command -v rsync >/dev/null 2>&1; then
  rsync -rc --delete "$WORK/res/" "$OUT/res/"
else
  rm -rf "$OUT/res" && mv "$WORK/res" "$OUT/res"
fi

export CCACHE_BASEDIR="${CCACHE_BASEDIR:-$ROOT}"
export CCACHE_NOHASHDIR="${CCACHE_NOHASHDIR:-1}"
export CCACHE_SLOPPINESS="${CCACHE_SLOPPINESS:-pch_defines,time_macros,include_file_mtime,include_file_ctime}"

cd "$ROOT/android"
# Native C++ parallelism is bounded in android/build.gradle (one CMake task at a time with capped
# Ninja job pools), so Gradle can parallelize Kotlin, Java, dex and packaging across cores safely.
scope ./gradlew :app:assembleRelease -PhafizQa=true "-PreactNativeArchitectures=${HAFIZ_QA_ABI:-arm64-v8a}" \
  --no-daemon --max-workers="${HAFIZ_GRADLE_WORKERS:-4}"
ls -la "$ROOT/android/app/build/outputs/apk/release/"
