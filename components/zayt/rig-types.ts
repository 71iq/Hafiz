export type ZaytController = Readonly<{
  setLook: (posture: number, dark: boolean, sparkle: number) => void;
  fire: (trigger: string) => void;
}>;
export type ZaytRigProps = Readonly<{
  onReady: (controller: ZaytController) => void;
  onError: () => void;
}>;
