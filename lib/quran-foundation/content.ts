import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { isSafeHttpsUrl } from "@/lib/safe-url";
import { DEFAULT_RECITATION_ID } from "@/lib/quran-foundation/recitations";
import { isQfContentEnabled } from "@/lib/quran-foundation/config";

export type QfContentErrorCode = "bad_request" | "not_configured" | "rate_limited" | "upstream";

export type QfContentError = {
  ok: false;
  code: QfContentErrorCode;
  message: string;
};

type QfAudio = {
  url: string;
  duration?: number;
  format?: string;
  segments?: unknown;
  reciterName?: string;
  recitationStyle?: string;
};

export type QfAudioResponse = {
  ok: true;
  recitationId: number;
  verseKey: string;
  audio: QfAudio;
  fetchedAt: string;
};

export type QfContentReciter = {
  id: number;
  reciterName: string;
  translatedName?: string;
  translatedLanguageName?: string;
  style: string;
};

export type QfRecitersResponse = {
  ok: true;
  language: string;
  reciters: QfContentReciter[];
  fetchedAt: string;
};

type QfContentResponse = QfAudioResponse | QfRecitersResponse | QfContentError;

type AudioRequest = {
  action: "audio-ayah";
  surah: number;
  ayah: number;
  recitationId?: number;
};

type RecitersRequest = {
  action: "audio-reciter-lookup";
  language: "en" | "ar";
};

export const QF_DEFAULT_RECITATION_ID =
  parsePositiveInt(process.env.EXPO_PUBLIC_QF_DEFAULT_RECITATION_ID ?? process.env.QF_DEFAULT_RECITATION_ID) ??
  DEFAULT_RECITATION_ID;

/**
 * Per-ayah recitation files on the public Quran audio CDNs, which need no account or API key.
 * Paths match what the public quran.com v4 API reports for each recitation id (checked 2026-11-12);
 * three recitations are served from the quranicaudio EveryAyah mirror instead.
 */
const VERSES_CDN = "https://verses.quran.foundation";
const EVERYAYAH_MIRROR = "https://mirrors.quranicaudio.com/everyayah";

const RECITATION_FOLDERS: Record<number, string> = {
  1: `${VERSES_CDN}/AbdulBaset/Mujawwad/mp3`,
  2: `${VERSES_CDN}/AbdulBaset/Murattal/mp3`,
  3: `${VERSES_CDN}/Sudais/mp3`,
  4: `${VERSES_CDN}/Shatri/mp3`,
  5: `${VERSES_CDN}/Rifai/mp3`,
  6: `${EVERYAYAH_MIRROR}/Husary_64kbps`,
  7: `${VERSES_CDN}/Alafasy/mp3`,
  8: `${VERSES_CDN}/Minshawi/Mujawwad/mp3`,
  9: `${VERSES_CDN}/Minshawi/Murattal/mp3`,
  10: `${VERSES_CDN}/Shuraym/mp3`,
  11: `${EVERYAYAH_MIRROR}/Mohammad_al_Tablaway_128kbps`,
  12: `${EVERYAYAH_MIRROR}/Husary_Muallim_128kbps`,
};

function publicAyahAudioUrl(recitationId: number, surah: number, ayah: number): string | null {
  const folder = RECITATION_FOLDERS[recitationId];
  if (!folder) return null;
  if (!Number.isInteger(surah) || !Number.isInteger(ayah) || surah < 1 || surah > 114 || ayah < 1) return null;
  return `${folder}/${String(surah).padStart(3, "0")}${String(ayah).padStart(3, "0")}.mp3`;
}

const AUDIO_CACHE_TTL_MS = 30 * 60_000;
const AUDIO_CACHE_MAX_ENTRIES = 256;
const audioCache = new Map<string, { value: QfAudioResponse; expiresAt: number }>();
const inFlightContent = new Map<string, Promise<QfAudioResponse | QfRecitersResponse | QfContentError>>();

function readCachedAudio(key: string): QfAudioResponse | null {
  const entry = audioCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    audioCache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCachedAudio(key: string, value: QfAudioResponse): void {
  if (!audioCache.has(key) && audioCache.size >= AUDIO_CACHE_MAX_ENTRIES) {
    const oldest = audioCache.keys().next().value;
    if (oldest !== undefined) audioCache.delete(oldest);
  }
  audioCache.set(key, { value, expiresAt: Date.now() + AUDIO_CACHE_TTL_MS });
}

function coalesceContentRequest<T extends QfAudioResponse | QfRecitersResponse>(
  key: string,
  run: () => Promise<T | QfContentError>,
): Promise<T | QfContentError> {
  const existing = inFlightContent.get(key) as Promise<T | QfContentError> | undefined;
  if (existing) return existing;
  const promise = run().finally(() => {
    if (inFlightContent.get(key) === promise) inFlightContent.delete(key);
  });
  inFlightContent.set(key, promise);
  return promise;
}

export async function fetchQfAyahAudio(
  surah: number,
  ayah: number,
  recitationId = QF_DEFAULT_RECITATION_ID,
): Promise<QfAudioResponse | QfContentError> {
  // Known recitations play straight from the public audio CDNs, so recitation works without the
  // Quran Foundation API credentials the content function needs.
  const publicUrl = publicAyahAudioUrl(recitationId, surah, ayah);
  if (publicUrl) {
    return {
      ok: true,
      recitationId,
      verseKey: `${surah}:${ayah}`,
      audio: { url: publicUrl, format: "mp3" },
      fetchedAt: new Date().toISOString(),
    };
  }
  const cacheKey = `audio:${recitationId}:${surah}:${ayah}`;
  const cached = readCachedAudio(cacheKey);
  if (cached) return cached;
  return coalesceContentRequest<QfAudioResponse>(cacheKey, async () => {
    const result = await invokeQfContent<QfAudioResponse>({
      action: "audio-ayah",
      surah,
      ayah,
      recitationId,
    });
    if (result.ok) writeCachedAudio(cacheKey, result);
    return result;
  });
}

export async function fetchQfReciters(language: "en" | "ar"): Promise<QfRecitersResponse | QfContentError> {
  return coalesceContentRequest<QfRecitersResponse>(`reciters:${language}`, () =>
    invokeQfContent<QfRecitersResponse>({
      action: "audio-reciter-lookup",
      language,
    }),
  );
}

async function invokeQfContent<T extends QfAudioResponse | QfRecitersResponse>(
  body: AudioRequest | RecitersRequest,
): Promise<T | QfContentError> {
  if (!isQfContentEnabled() || !isSupabaseConfigured()) {
    return {
      ok: false,
      code: "not_configured",
      message: "Cloud content is not configured.",
    };
  }

  const { data, error } = await supabase.functions.invoke<QfContentResponse>("qf-content", {
    body,
  });

  if (data?.ok === true) {
    if (body.action === "audio-ayah") {
      const audioUrl = (data as QfAudioResponse).audio?.url;
      if (!isSafeHttpsUrl(audioUrl)) {
        return {
          ok: false,
          code: "upstream",
          message: "Quran Foundation content is unavailable.",
        };
      }
    }
    return data as T;
  }
  if (data?.ok === false) return data;

  if (error) {
    const errorBody = await readFunctionError(error);
    if (errorBody) return errorBody;
    return {
      ok: false,
      code: "upstream",
      message: "Quran Foundation content is unavailable.",
    };
  }

  return {
    ok: false,
    code: "upstream",
    message: "Quran Foundation content is unavailable.",
  };
}

async function readFunctionError(error: unknown): Promise<QfContentError | null> {
  const context = (error as { context?: unknown }).context;
  if (!context || typeof (context as Response).json !== "function") return null;
  try {
    const body = await (context as Response).json();
    if (
      body &&
      body.ok === false &&
      (body.code === "bad_request" ||
        body.code === "not_configured" ||
        body.code === "rate_limited" ||
        body.code === "upstream") &&
      typeof body.message === "string"
    ) {
      return body;
    }
  } catch {}
  return null;
}

function parsePositiveInt(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}
