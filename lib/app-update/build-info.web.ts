import { useEffect, useState } from "react";
import Constants from "expo-constants";

/** The configured app version of a web export (omits native expo-application on web). */
export function installedAppVersion(): string | null {
  const version = Constants.expoConfig?.version;
  return typeof version === "string" && /^[0-9A-Za-z.+-]{1,32}$/.test(version) ? version : null;
}

const WEB_RELEASE_PATH = "/__release.json";
let webRevision: Promise<string | null> | null = null;

export function parseWebRevision(input: unknown): string | null {
  const commit = (input as { commit?: unknown } | null)?.commit;
  return typeof commit === "string" && /^[0-9a-f]{40}$/.test(commit) ? commit.slice(0, 7) : null;
}

const WEB_REVISION_TIMEOUT_MS = 10_000;

function loadWebRevision(fetchImpl: typeof fetch): Promise<string | null> {
  webRevision ??= (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Web revision timed out")), WEB_REVISION_TIMEOUT_MS);
    });
    try {
      const response = await Promise.race([fetchImpl(WEB_RELEASE_PATH, { cache: "no-store" }), timeout]);
      return response.ok ? parseWebRevision(await response.json()) : null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  })().catch(() => null);
  return webRevision;
}

export function resetWebRevision() {
  webRevision = null;
}

export function useWebRevision(fetchImpl: typeof fetch = fetch): string | null {
  const [revision, setRevision] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    loadWebRevision(fetchImpl).then((value) => {
      if (active) setRevision(value);
    });
    return () => {
      active = false;
    };
  }, [fetchImpl]);
  return revision;
}
