import { createContext } from "react";

export type AyahAudioState = {
  active: boolean;
  playing: boolean;
  loading: boolean;
};

export const IDLE_AYAH_AUDIO_STATE: AyahAudioState = Object.freeze({
  active: false,
  playing: false,
  loading: false,
});

export type AyahAudioStore = {
  subscribe: (listener: () => void) => () => void;
  getAyahState: (surah: number, ayah: number, recitationId?: number) => AyahAudioState;
  toggleAyah: (surah: number, ayah: number, recitationId?: number) => Promise<{
    ok: boolean;
    code?: string;
    failure?: "offline" | "unavailable" | "playback" | "busy";
  }>;
};

export const AyahAudioStoreContext = createContext<AyahAudioStore | null>(null);
