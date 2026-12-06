export type ZaytScene = Readonly<{
  source: number;
  rasterHeight: number;
  timeline: "Zayt" | "arrive" | "leave" | "S" | "M";
  duration: number;
  fps: number;
  tint: number;
  idle: boolean;
  token: string;
}>;

export type ZaytRigProps = Readonly<{
  scene: ZaytScene;
  playing: boolean;
  onPaint: (token: string) => void;
  onEnd: (token: string) => void;
  onError: () => void;
}>;
