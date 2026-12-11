export type CopyPacksModule = typeof import("./copy-packs");

let loaded: CopyPacksModule | null = null;

export async function loadCopyPacksModule(): Promise<CopyPacksModule> {
  if (!loaded) {
    loaded = await import("./copy-packs");
  }
  return loaded;
}
