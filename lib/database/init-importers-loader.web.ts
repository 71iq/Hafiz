export type InitImportersModule = typeof import("./init-importers");

let loaded: InitImportersModule | null = null;

export async function loadInitImporters(): Promise<InitImportersModule> {
  if (!loaded) {
    loaded = await import("./init-importers");
  }
  return loaded;
}
