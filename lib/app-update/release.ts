import { z } from "zod";

// Sideloaded Android releases are published next to the website (scripts/release-android.sh).
// latest.json names the newest APK; the app compares its own version code against it.
const DOWNLOADS_ORIGIN = "https://hafizquran.app";
export const ANDROID_RELEASE_MANIFEST_URL = `${DOWNLOADS_ORIGIN}/downloads/android/latest.json`;
export const ANDROID_LATEST_APK_URL = `${DOWNLOADS_ORIGIN}/downloads/android/hafiz.apk`;

const androidReleaseSchema = z.object({
  versionCode: z.number().int().positive(),
  versionName: z.string().min(1),
  // Same-origin path only, so a tampered manifest cannot send users elsewhere.
  apk: z
    .string()
    .regex(/^\/downloads\/android\/[A-Za-z0-9._-]+\.apk$/)
    .refine((value) => !value.includes(".."), "Invalid APK path"),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  // Older manifests omit the size. MD5 remains in the release format for older clients.
  size: z.number().int().positive().optional(),
  md5: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
});

export type AndroidRelease = z.infer<typeof androidReleaseSchema>;

export function parseAndroidRelease(input: unknown): AndroidRelease {
  return androidReleaseSchema.parse(input);
}

export function androidReleaseApkUrl(release: AndroidRelease): string {
  return `${DOWNLOADS_ORIGIN}${release.apk}`;
}

/** The newer release, or null when the installed build is current or its version is unknown. */
export function newerAndroidRelease(
  release: AndroidRelease,
  installedVersionCode: number | null,
): AndroidRelease | null {
  if (installedVersionCode === null || !Number.isInteger(installedVersionCode)) return null;
  return release.versionCode > installedVersionCode ? release : null;
}

const RELEASE_FETCH_TIMEOUT_MS = 15_000;
const MAX_RELEASE_MANIFEST_CHARS = 65_536;

export async function fetchAndroidRelease(fetchImpl: typeof fetch = fetch): Promise<AndroidRelease> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new Error("Release manifest timed out"));
    }, RELEASE_FETCH_TIMEOUT_MS);
  });
  try {
    const response = await Promise.race([
      fetchImpl(ANDROID_RELEASE_MANIFEST_URL, {
        cache: "no-store",
        ...(controller ? { signal: controller.signal } : {}),
      }),
      timeout,
    ]);
    if (!response.ok) throw new Error(`Release manifest unavailable: HTTP ${response.status}`);
    const contentLength = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_RELEASE_MANIFEST_CHARS) {
      throw new Error("Release manifest exceeds maximum size");
    }
    if (typeof response.text === "function") {
      const text = await response.text();
      if (text.length > MAX_RELEASE_MANIFEST_CHARS) {
        throw new Error("Release manifest exceeds maximum size");
      }
      return parseAndroidRelease(JSON.parse(text));
    }
    return parseAndroidRelease(await response.json());
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
