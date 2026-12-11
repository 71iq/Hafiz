import { NativeModules, Platform } from "react-native";

export type ZaytSound = "drop" | "glint";
type AudioContext = { ringerMode: number; musicActive: boolean };
type SoundBridge = {
  audioContext: () => Promise<AudioContext>;
  playZaytSound: (id: string, sound: ZaytSound) => Promise<boolean>;
  stopZaytSound: (id: string) => void;
};

const native = NativeModules.HafizWidget as Partial<SoundBridge> | undefined;
const player =
  Platform.OS === "android" && native?.audioContext && native.playZaytSound && native.stopZaytSound
    ? (native as SoundBridge)
    : null;
export const zaytSoundSupported = player !== null;

const MAX_CONSUMED_SOUNDS = 256;
const consumed = new Set<string>();

/** A reward belongs to a single newly presented result. Leaving or starting recitation cancels it, even while the sample loads. */
export function presentRewardSound(id: string, kind: ZaytSound, enabled: boolean): (() => void) | undefined {
  if (!player || consumed.has(id)) return;
  if (consumed.size >= MAX_CONSUMED_SOUNDS) {
    const oldest = consumed.values().next().value;
    if (oldest !== undefined) consumed.delete(oldest);
  }
  consumed.add(id);
  if (!enabled) return;
  let current = true;
  void player
    .audioContext()
    .then((state) => {
      // AudioManager.RINGER_MODE_NORMAL is 2. Native checks again immediately before playback.
      if (current && state.ringerMode === 2 && !state.musicActive) return player.playZaytSound(id, kind);
    })
    .catch((error: unknown) => console.warn("[Zayt] Sound unavailable:", error));
  return () => {
    current = false;
    player.stopZaytSound(id);
  };
}
