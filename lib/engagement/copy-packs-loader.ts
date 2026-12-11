import * as copyPacks from "./copy-packs";

export type CopyPacksModule = typeof copyPacks;

export async function loadCopyPacksModule(): Promise<CopyPacksModule> {
  return copyPacks;
}
