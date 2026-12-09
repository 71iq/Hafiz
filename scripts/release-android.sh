#!/usr/bin/env bash
# Build, sign and publish the sideloaded Android app at https://hafizquran.app/downloads/android/.
#
# Bump expo.version and expo.android.versionCode in app.json first; the installed app offers an
# update when latest.json carries a higher versionCode. The APK is signed with the private release
# key kept outside the repository (default ~/.local/share/hafiz-android-release). Every release must
# use that same key or Android refuses to install it over the previous one: back the folder up.
# Public Supabase values come from the same GitHub repository variables as the website deploy.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIGNING="${HAFIZ_RELEASE_SIGNING:-$HOME/.local/share/hafiz-android-release/signing.properties}"
SSH_CONFIG="${HAFIZ_SSH_CONFIG:-$HOME/.local/share/elpsy-hetzner-migration/ssh_config}"
SSH_HOST="${HAFIZ_SSH_HOST:-elpsy-hetzner}"
REMOTE_DIR=/opt/hafiz/public/downloads/android
# SHA-256 of the release signing certificate; a different key must never be published.
EXPECTED_CERT="374b11943c7dfb6e51b95e74505eb23736d53e0784e8cf13e71c3faeeec251ac"

export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk-amd64}" ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export HAFIZ_RELEASE_SIGNING="$SIGNING" CI=1 EXPO_NO_DOTENV=1 NODE_ENV=production
scope() { systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 "$@"; }
remote() { ssh -F "$SSH_CONFIG" -o BatchMode=yes "$SSH_HOST" "$@"; }

test -r "$SIGNING" || { echo "Missing release signing properties: $SIGNING" >&2; exit 1; }
cd "$ROOT"
test -z "$(git status --porcelain)" || { echo "Commit or stash changes before releasing." >&2; exit 1; }

VERSION_NAME=$(node -p "require('./app.json').expo.version")
VERSION_CODE=$(node -p "require('./app.json').expo.android.versionCode")
[[ "$VERSION_CODE" =~ ^[0-9]+$ ]] || { echo "app.json expo.android.versionCode must be an integer" >&2; exit 1; }

published=$(remote "cat $REMOTE_DIR/latest.json 2>/dev/null || echo '{}'" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.versionCode??0)})')
if (( VERSION_CODE <= published )); then
  echo "versionCode $VERSION_CODE is not newer than the published $published; bump app.json." >&2
  exit 1
fi

repo_vars=$(gh variable list --json name,value 2>/dev/null || echo '[]')
for name in EXPO_PUBLIC_SUPABASE_URL EXPO_PUBLIC_SUPABASE_ANON_KEY EXPO_PUBLIC_QF_USER_AUTH_ENABLED \
  EXPO_PUBLIC_QF_CONTENT_ENABLED EXPO_PUBLIC_EMAIL_AUTH_FLOWS_ENABLED EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS \
  EXPO_PUBLIC_BOARD_ENABLED; do
  if [ -z "${!name:-}" ]; then
    value=$(node -e 'const v=JSON.parse(process.argv[1]).find((x)=>x.name===process.argv[2]);process.stdout.write(v?v.value:"")' "$repo_vars" "$name")
    [ -n "$value" ] && export "$name=$value"
  fi
done
test -n "${EXPO_PUBLIC_SUPABASE_URL:-}" && test -n "${EXPO_PUBLIC_SUPABASE_ANON_KEY:-}" ||
  { echo "Public Supabase values are missing (gh variable list failed)." >&2; exit 1; }
# Unset means every social provider (the local development default), so a release must name them.
test -n "${EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS+x}" ||
  { echo "Set EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS (a repository variable or the environment; none disables social sign-in)." >&2; exit 1; }

echo "Building Hafiz $VERSION_NAME ($VERSION_CODE)"
# Metro, Hermes and Gradle each get their own 6 GiB scope, as in scripts/android-qa-build.sh.
OUT="$ROOT/android/app/build/hafiz-prebuilt-bundle"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT/assets" "$OUT/res" "$WORK/res"
ENTRY="$(node -e "require('expo/scripts/resolveAppEntry')" "$ROOT" android absolute)"
HERMESC="$(dirname "$(node --print "require.resolve('hermes-compiler/package.json', { paths: [require.resolve('react-native/package.json')] })")")/hermesc/linux64-bin/hermesc"

METRO_EXTRA_ARGS=()
if [ "${HAFIZ_RESET_METRO_CACHE:-0}" = "1" ]; then
  METRO_EXTRA_ARGS+=(--reset-cache)
fi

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

# Native C++ parallelism is bounded in android/build.gradle (one CMake task at a time with capped
# Ninja job pools), so Gradle can parallelize Kotlin, Java, dex and packaging across cores safely.
(cd android && scope ./gradlew :app:assembleRelease \
  -PhafizPrebuiltBundle=true -PreactNativeArchitectures=arm64-v8a,armeabi-v7a \
  --no-daemon --max-workers="${HAFIZ_GRADLE_WORKERS:-4}")
APK="$ROOT/android/app/build/outputs/apk/release/app-release.apk"

APKSIGNER=$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)
# apksigner prints "Signer #1 certificate ..." or, in newer build-tools, "V2 Signer: certificate ...".
cert=$("$APKSIGNER" verify --print-certs "$APK" 2>/dev/null |
  sed -n -E 's/^(Signer #[0-9]+|V[0-9]+ Signer): certificate SHA-256 digest: //p' | sort -u)
[ "$cert" = "$EXPECTED_CERT" ] || { echo "APK is not signed with the release key ($cert)." >&2; exit 1; }

FILE="hafiz-$VERSION_NAME-$VERSION_CODE.apk"
SHA=$(sha256sum "$APK" | cut -d' ' -f1)
# Older installed clients still use MD5. Current clients verify SHA-256 natively.
SIZE=$(stat -c %s "$APK")
MD5=$(md5sum "$APK" | cut -d' ' -f1)
MANIFEST=$(node -e 'const [code, name, file, sha256, size, md5] = process.argv.slice(1);
  console.log(JSON.stringify({versionCode:+code,versionName:name,apk:"/downloads/android/"+file,sha256,size:+size,md5}))' \
  "$VERSION_CODE" "$VERSION_NAME" "$FILE" "$SHA" "$SIZE" "$MD5")

echo "Publishing $FILE ($SHA)"
remote "install -d -m 755 $REMOTE_DIR && cat > $REMOTE_DIR/.$FILE.part" < "$APK"
remote "set -e; cd $REMOTE_DIR
  echo '$SHA  .$FILE.part' | sha256sum -c --quiet
  chmod 644 .$FILE.part && mv .$FILE.part $FILE
  cp $FILE .hafiz.apk.part && mv .hafiz.apk.part hafiz.apk
  printf '%s\n' '$MANIFEST' > .latest.json.part && chmod 644 .latest.json.part && mv .latest.json.part latest.json"
curl -fsS "https://hafizquran.app/downloads/android/latest.json"
echo
