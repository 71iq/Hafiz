export const nativeRequires: Record<string, () => Promise<unknown>> = {};
export const nativeTafseerRequires: Record<number, () => Promise<unknown> | null> = {};

export function nativeTafsirSourceLoader(
  _source: string,
  _surahNumber: number,
): (() => Promise<unknown> | null) | null {
  return null;
}

export const loadNativeData = (name: string): Promise<unknown> | null => nativeRequires[name]?.() ?? null;
export const loadNativeTafseer = (surah: number): Promise<unknown> | null => nativeTafseerRequires[surah]?.() ?? null;
