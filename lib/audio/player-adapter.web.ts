import { useEffect, useRef, useState } from "react";

export type AudioPlaybackUpdate = {
  playbackState?: "playing" | "paused" | "ended" | "failed" | "idle";
  playing: boolean;
  isLoaded: boolean;
  didJustFinish: boolean;
};

type PlaybackListener = (update: AudioPlaybackUpdate) => void;

export interface AudioPlayer {
  replace(source: { uri: string }): void;
  play(): void;
  pause(): void;
  seekTo(seconds: number): Promise<void>;
  setActiveForLockScreen(active: boolean, metadata?: unknown): void;
  addListener(event: "playbackStatusUpdate", listener: PlaybackListener): { remove(): void };
}

class WebHtmlAudioPlayer implements AudioPlayer {
  private audio: HTMLAudioElement | null = null;
  private listeners = new Set<PlaybackListener>();
  private state: AudioPlaybackUpdate = {
    playbackState: "idle",
    playing: false,
    isLoaded: false,
    didJustFinish: false,
  };

  private ensureAudio(): HTMLAudioElement | null {
    if (this.audio) return this.audio;
    if (typeof window === "undefined" || typeof window.Audio === "undefined") return null;
    const el = new window.Audio();
    el.preload = "auto";
    el.addEventListener("loadeddata", () => {
      this.emit({ isLoaded: true, didJustFinish: false });
    });
    el.addEventListener("playing", () => {
      this.emit({ playbackState: "playing", playing: true, isLoaded: true, didJustFinish: false });
    });
    el.addEventListener("pause", () => {
      this.emit({ playbackState: "paused", playing: false });
    });
    el.addEventListener("ended", () => {
      this.emit({ playbackState: "ended", playing: false, isLoaded: true, didJustFinish: true });
    });
    el.addEventListener("error", () => {
      this.emit({ playbackState: "failed", playing: false, isLoaded: false, didJustFinish: false });
    });
    this.audio = el;
    return el;
  }

  private emit(patch: Partial<AudioPlaybackUpdate>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  getSnapshot(): AudioPlaybackUpdate {
    return this.state;
  }

  replace(source: { uri: string }): void {
    const el = this.ensureAudio();
    if (!el) return;
    this.emit({ playbackState: "idle", playing: false, isLoaded: false, didJustFinish: false });
    el.src = source.uri;
    el.load();
  }

  play(): void {
    const el = this.ensureAudio();
    if (!el) return;
    const promise = el.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch(() => {
        this.emit({ playbackState: "failed", playing: false });
      });
    }
  }

  pause(): void {
    this.audio?.pause();
  }

  seekTo(seconds: number): Promise<void> {
    if (this.audio) {
      try {
        this.audio.currentTime = seconds;
      } catch {
        // Ignore invalid seek before metadata loads.
      }
    }
    return Promise.resolve();
  }

  setActiveForLockScreen(_active: boolean, _metadata?: unknown): void {}

  addListener(_event: "playbackStatusUpdate", listener: PlaybackListener): { remove(): void } {
    this.listeners.add(listener);
    return {
      remove: () => {
        this.listeners.delete(listener);
      },
    };
  }

  dispose(): void {
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
      this.audio = null;
    }
    this.listeners.clear();
  }
}

export async function setAudioModeAsync(_options: unknown): Promise<void> {}

export async function setIsAudioActiveAsync(_active: boolean): Promise<void> {}

export function useAudioPlayer(_source: unknown, _options?: unknown): AudioPlayer {
  const ref = useRef<WebHtmlAudioPlayer | null>(null);
  if (!ref.current) {
    ref.current = new WebHtmlAudioPlayer();
  }
  useEffect(() => {
    const instance = ref.current;
    return () => {
      instance?.dispose();
    };
  }, []);
  return ref.current;
}

export function useAudioPlayerStatus(player: AudioPlayer): AudioPlaybackUpdate {
  const webPlayer = player as WebHtmlAudioPlayer;
  const [status, setStatus] = useState<AudioPlaybackUpdate>(() => webPlayer.getSnapshot());
  useEffect(() => {
    setStatus(webPlayer.getSnapshot());
    const sub = player.addListener("playbackStatusUpdate", (update) => {
      setStatus({ ...update });
    });
    return () => sub.remove();
  }, [player, webPlayer]);
  return status;
}
