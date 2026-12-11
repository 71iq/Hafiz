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
remote() {
  ssh -F "$SSH_CONFIG" -o BatchMode=yes -o ConnectTimeout=20 \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "$SSH_HOST" "$@"
}

test -r "$SIGNING" || { echo "Missing release signing properties: $SIGNING" >&2; exit 1; }
cd "$ROOT"
test -z "$(git status --porcelain)" || { echo "Commit or stash changes before releasing." >&2; exit 1; }

IFS=$'\t' read -r VERSION_NAME VERSION_CODE < <(
  node -e 'const a = require("./app.json").expo; process.stdout.write(`${a.version}\t${a.android.versionCode}\n`);'
)
[[ "$VERSION_CODE" =~ ^[0-9]+$ ]] || { echo "app.json expo.android.versionCode must be an integer" >&2; exit 1; }

published=$(remote "cat $REMOTE_DIR/latest.json 2>/dev/null || echo '{}'" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.versionCode??0)})')
if (( VERSION_CODE <= published )); then
  echo "versionCode $VERSION_CODE is not newer than the published $published; bump app.json." >&2
  exit 1
fi

repo_vars=$(gh variable list --json name,value 2>/dev/null || echo '[]')
while IFS=$'\t' read -r name value; do
  [ -n "$name" ] && [ -z "${!name:-}" ] && [ -n "$value" ] && export "$name=$value"
done < <(
  node -e '
    const vars = new Map(JSON.parse(process.argv[1]).map((x) => [x.name, x.value]));
    for (const name of process.argv.slice(2)) {
      const value = vars.get(name);
      if (value !== undefined) process.stdout.write(`${name}\t${value}\n`);
    }
  ' "$repo_vars" \
    EXPO_PUBLIC_SUPABASE_URL EXPO_PUBLIC_SUPABASE_ANON_KEY EXPO_PUBLIC_QF_USER_AUTH_ENABLED \
    EXPO_PUBLIC_QF_CONTENT_ENABLED EXPO_PUBLIC_EMAIL_AUTH_FLOWS_ENABLED EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS \
    EXPO_PUBLIC_BOARD_ENABLED
)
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
# Hash SHA-256 and MD5 (for older installed clients) in a single streaming read of the APK.
IFS=$'\t' read -r SHA MANIFEST < <(
  node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const [apk, code, name, file] = process.argv.slice(1);
    const sha256 = crypto.createHash("sha256");
    const md5 = crypto.createHash("md5");
    let size = 0;
    const stream = fs.createReadStream(apk, { highWaterMark: 1024 * 1024 });
    stream.on("data", (chunk) => { size += chunk.length; sha256.update(chunk); md5.update(chunk); });
    stream.on("error", (err) => { console.error(err); process.exit(1); });
    stream.on("end", () => {
      const s = sha256.digest("hex");
      const m = md5.digest("hex");
      const manifest = JSON.stringify({ versionCode: +code, versionName: name, apk: "/downloads/android/" + file, sha256: s, size, md5: m });
      process.stdout.write(`${s}\t${manifest}\n`);
    });
  ' "$APK" "$VERSION_CODE" "$VERSION_NAME" "$FILE"
)

echo "Publishing $FILE ($SHA)"
remote "install -d -m 755 $REMOTE_DIR && cat > $REMOTE_DIR/.$FILE.part" < "$APK"
remote "set -e; cd $REMOTE_DIR
  echo '$SHA  .$FILE.part' | sha256sum -c --quiet
  chmod 644 .$FILE.part && mv -f .$FILE.part $FILE
  ln -f $FILE .hafiz.apk.part && mv -f .hafiz.apk.part hafiz.apk
  printf '%s\n' '$MANIFEST' > .latest.json.part && chmod 644 .latest.json.part && mv -f .latest.json.part latest.json"
curl -fsS --connect-timeout 10 --max-time 20 "https://hafizquran.app/downloads/android/latest.json"
echo
