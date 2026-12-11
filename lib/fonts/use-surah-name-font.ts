import { useEffect, useState } from "react";
import { isSurahNameFontLoaded, loadSurahNameFont } from "@/lib/fonts/loader";

export function useSurahNameFont(needed: boolean): boolean {
  const [ready, setReady] = useState(() => isSurahNameFontLoaded());

  useEffect(() => {
    if (!needed) return;
    if (isSurahNameFontLoaded()) {
      setReady(true);
      return;
    }
    setReady(false);
    let cancelled = false;
    let frame: number | null = null;
    loadSurahNameFont()
      .then(() => {
        if (!cancelled) {
          frame = requestAnimationFrame(() => {
            frame = null;
            if (!cancelled) setReady(true);
          });
        }
      })
      .catch(console.warn);
    return () => {
      cancelled = true;
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [needed]);

  return ready;
}
